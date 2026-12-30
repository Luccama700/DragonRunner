// What the bot remembers of its own things: the drops of a death and how long they last, the chests it opened, and
// the way back. A stand-in bot, no server.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { Vec3 } from 'vec3';
import { BLOCKED } from '../../src/agent/library/sandbox.js';
import { lessThan } from '../../src/agent/library/recover.js';
import { watchBelongings, timePasses, secondsLeft, judgeDeath, describeDeath, chestsOf, treasureHint, belongingsLines, wayBack, stillNeeded, huntFor, noteFrames } from '../../src/agent/library/belongings.js';

const RODS = { blaze_rod: 7, ender_pearl: 6, diamond_sword: 1 };
const newFile = () => path.join(mkdtempSync(path.join(os.tmpdir(), 'mindcraft-belongings-')), 'belongings.json');

function makeBot({ file = null, items = {}, dimension = 'overworld', position = new Vec3(0, 64, 0), seed = 'a', simulation = 6, age = 1000 } = {}) {
    const bot = new EventEmitter();
    bot._client = new EventEmitter();
    bot.entity = { position, onGround: true, isInWater: false };
    bot.entities = {};
    bot.health = 20;
    bot.game = { dimension, gameMode: 'survival', minY: -64 };
    bot.time = { age, timeOfDay: 1000 };
    bot.spawnPoint = new Vec3(5000, 64, 5000);
    bot.blocks = {};
    bot.blockAt = (p) => ({ name: bot.blocks[`${p.x},${p.y},${p.z}`] ?? 'air', position: p });
    bot.hold = (counts) => { bot.inventory = { slots: [null, ...Object.entries(counts).map(([name, count]) => ({ name, count }))] }; }; // slot 0 is what a craft would give
    bot.hold(items);
    bot.pass = (ticks) => { for (let i = 0; i < ticks; i += 20) { bot.time.age += 20; bot.emit('time'); } };
    watchBelongings(bot, file);
    bot.openContainer = () => Promise.resolve(bot.window); // mineflayer adds its functions later than this, and before the login
    bot.emit('login');
    bot._client.emit('login', { simulationDistance: simulation, worldState: { hashedSeed: seed } });
    bot.emit('time');
    return bot;
}

function die(bot, respawn = new Vec3(0, 64, 0), dimension = 'overworld') {
    bot.emit('death');
    bot.hold({});
    bot.entity.position = respawn;
    bot.game.dimension = dimension;
    return bot.belongings.deaths.at(-1);
}

test('dropped items get older only while the bot is near them', () => {
    const bot = makeBot({ items: RODS, position: new Vec3(500, 40, 0) });
    const death = die(bot);
    assert.equal(timePasses(bot, death), false);
    bot.pass(20 * 60 * 30); // half an hour far away
    assert.equal(secondsLeft(death), 290, 'only the ten seconds a chunk goes on for when it is left');
    bot.entity.position = new Vec3(450, 64, 0);
    bot.pass(20 * 60);
    assert.equal(Math.round(secondsLeft(death)), 230);
    bot.pass(20 * 60 * 5);
    assert.equal(bot.belongings.deaths.length, 0, 'vanished after five minutes near them');
});

test('what is picked up where the things lie is struck off the record, whoever picked it up', () => {
    const bot = makeBot({ items: { blaze_rod: 7, dirt: 30 } });
    const death = die(bot);
    const collect = (name, count) => bot.emit('playerCollect', bot.entity, { getDroppedItem: () => ({ name, count }) });
    collect('blaze_rod', 5);
    assert.deepEqual([death.items, death.back], [{ blaze_rod: 2, dirt: 30 }, { blaze_rod: 5 }]);
    bot.entity.position = new Vec3(200, 64, 0);
    collect('blaze_rod', 2); // rods from somewhere else
    bot.entity.position = new Vec3(20, 64, 0);
    collect('blaze_rod', 2); // a fresh kill near by, and the heap still lies there
    bot.emit('playerCollect', { username: 'somebody' }, { getDroppedItem: () => ({ name: 'dirt', count: 30 }) });
    assert.deepEqual(death.items, { blaze_rod: 2, dirt: 30 });
    bot.entity.position = new Vec3(3, 64, 0);
    collect('blaze_rod', 2);
    collect('dirt', 30);
    assert.equal(bot.belongings.deaths.length, 0, 'all of it is back');
});

test('a thing of the same kind that fell later is not taken for one of the death\'s', () => {
    const bot = makeBot({ items: { blaze_rod: 7 } });
    bot.emit('death');
    bot.emit('entitySpawn', { id: 41, name: 'item', position: new Vec3(1, 64, 0) });
    bot.hold({});
    const death = bot.belongings.deaths.at(-1);
    const collect = (id) => bot.emit('playerCollect', bot.entity, { id, position: new Vec3(1, 64, 0), getDroppedItem: () => ({ name: 'blaze_rod', count: 1 }) });
    collect(90);
    assert.equal(death.items.blaze_rod, 7, 'from a blaze killed beside them');
    collect(41);
    assert.equal(death.items.blaze_rod, 6);
});

test('room is made with junk, and never with the last blocks, a boat, or what beds are made of', () => {
    const out = (counts, wanted = { name: 'blaze_rod', count: 6 }) => lessThan({ inventory: { items: () => counts.map(([name, count]) => ({ name, count })) } }, wanted)?.name ?? null;
    assert.equal(out([['cobblestone', 64], ['rotten_flesh', 20]]), 'rotten_flesh');
    assert.equal(out([['cobblestone', 64], ['white_wool', 3], ['shears', 1], ['oak_boat', 1], ['oak_planks', 24], ['white_bed', 1]]), null);
    assert.equal(out([['cobblestone', 64], ['netherrack', 64]]), 'cobblestone', 'one stack of the two is left');
    assert.equal(out([['oak_planks', 64], ['birch_planks', 30]]), 'birch_planks');
    assert.equal(out([['rotten_flesh', 1]], { name: 'netherrack', count: 64 }), null, 'no room is made for blocks');
});

test('the edge of the simulation distance is where the clock stops, and the world spawn is always ticked', () => {
    const bot = makeBot({ items: RODS, position: new Vec3(8, 64, 8), simulation: 6 });
    const death = die(bot, new Vec3(6 * 16 + 8, 64, 8));
    assert.equal(timePasses(bot, death), true);
    bot.entity.position = new Vec3(7 * 16 + 8, 64, 8);
    assert.equal(timePasses(bot, death), false);
    bot.spawnPoint = new Vec3(0, 64, 0);
    assert.equal(timePasses(bot, death), true);
});

test('a death in another dimension waits, and says so', () => {
    const bot = makeBot({ items: RODS, position: new Vec3(-291, 60, -299), dimension: 'the_nether' });
    const death = die(bot);
    bot.pass(20 * 60 * 60);
    assert.equal(secondsLeft(death), 290);
    const verdict = judgeDeath(bot, death);
    assert.equal(verdict.go, false);
    assert.match(describeDeath(bot, death), /7 blaze_rod.*stands still.*another dimension.*4:50 left/);
    bot.game.dimension = 'the_nether';
    bot.entity.position = new Vec3(50, 64, -200);
    bot.pass(200);
    assert.equal(judgeDeath(bot, death).go, true, 'back in the nether, 350 blocks off, it is worth going');
});

test('the drops are known when the server emptied the inventory before it said the bot was dead', async () => {
    const bot = makeBot({ items: RODS });
    await new Promise(resolve => setTimeout(resolve, 600));
    bot.hold({});
    bot.emit('death');
    assert.deepEqual(bot.belongings.deaths[0].items, RODS);
});

test('nothing is on record when the inventory was kept or empty', async () => {
    const bot = makeBot({ items: RODS });
    bot.emit('death');
    bot.emit('spawn');
    await new Promise(resolve => setTimeout(resolve, 1700));
    assert.equal(bot.belongings.deaths.length, 0);
    die(makeBot()); // holds nothing
});

test('whether it is worth it: rods yes, dirt far away no, lava and the void no, too late no', () => {
    const judge = (options, change = () => {}, respawn = new Vec3(0, 64, 0)) => {
        const bot = makeBot(options);
        change(bot);
        const death = die(bot, respawn);
        return { ...judgeDeath(bot, death), bot, death };
    };
    const far = new Vec3(300, 64, 0);
    assert.equal(judge({ items: RODS, position: far }).go, true);
    assert.equal(judge({ items: { dirt: 60, cobblestone: 30 }, position: far }).go, false);
    assert.match(judge({ items: RODS, position: far }, bot => { bot.blocks['300,64,0'] = 'lava'; }).why, /lava/);
    assert.match(judge({ items: RODS, position: new Vec3(300, -80, 0) }).why, /void/);
    const { bot, death } = judge({ items: RODS, position: new Vec3(80, 64, 0) });
    death.aged = 5900; // 5 seconds left, 26 seconds of way
    assert.equal(judgeDeath(bot, death).go, false);
    assert.match(judgeDeath(bot, death).why, /vanish/);
});

test('the record survives a restart, and not another world', async () => {
    const file = newFile();
    const bot = makeBot({ file, items: RODS, position: new Vec3(500, 40, 0) });
    bot.window = Object.assign(new EventEmitter(), { stacks: [{ name: 'diamond', count: 9 }], containerItems() { return this.stacks; } });
    bot.blocks['3,64,0'] = 'chest';
    await bot.openContainer({ name: 'chest', position: new Vec3(3, 64, 0) });
    bot.window.stacks = [{ name: 'diamond', count: 4 }, { name: 'blaze_rod', count: 5 }];
    bot.window.emit('close');
    die(bot);

    const again = makeBot({ file, age: 9000 });
    assert.equal(again.belongings.deaths.length, 1);
    assert.equal(secondsLeft(again.belongings.deaths[0]), 290, 'nobody was there while it was down: only the ten seconds a chunk goes on for');
    assert.deepEqual(chestsOf({ ...again, blockAt: () => null })[0].items, { diamond: 4, blaze_rod: 5 });
    assert.equal(makeBot({ file, age: 9000, seed: 'b' }).belongings.deaths.length, 0, 'another seed');
    assert.equal(makeBot({ file, age: 100 }).belongings.deaths.length, 0, 'the same seed begun again');
});

test('dying on the way back makes the next try dearer, being interrupted does not', () => {
    const bot = makeBot({ items: { iron_pickaxe: 1, iron_sword: 1, bucket: 1 }, position: new Vec3(60, 64, 0) });
    const death = die(bot);
    assert.equal(judgeDeath(bot, death).go, true);
    death.going = Date.now();
    bot.hold({ dirt: 1 });
    die(bot);
    assert.equal(death.tries, 1);
    bot.hold({ dirt: 1 });
    die(bot);
    assert.equal(death.tries, 1, 'that death had nothing to do with it');
    death.tries = 2;
    assert.equal(judgeDeath(bot, death).go, false);
    assert.match(judgeDeath(bot, death).why, /died 2 times on the way/);
});

test('what is on the bot does not say which file is written', () => {
    const elsewhere = newFile();
    const bot = makeBot({ file: newFile(), items: RODS });
    bot.belongings.file = elsewhere;
    die(bot);
    assert.equal(existsSync(elsewhere), false);
    assert.ok(BLOCKED.includes('belongings'), 'nor is the record itself handed to written code: one bad entry would stop the agent at every look at it');
});

test('a chest that is seen to be gone is forgotten', async () => {
    const bot = makeBot();
    bot.window = Object.assign(new EventEmitter(), { containerItems: () => [] });
    bot.blocks['3,64,0'] = 'chest';
    await bot.openContainer({ name: 'chest', position: new Vec3(3, 64, 0) });
    assert.equal(chestsOf(bot).length, 1);
    delete bot.blocks['3,64,0'];
    assert.equal(chestsOf(bot).length, 0);
});

test('the two halves of a double chest are one chest', async () => {
    const bot = makeBot();
    bot.window = Object.assign(new EventEmitter(), { containerItems: () => [] });
    bot.blocks['3,64,0'] = bot.blocks['4,64,0'] = 'chest';
    await bot.openContainer({ name: 'chest', position: new Vec3(3, 64, 0), getProperties: () => ({ facing: 'north', type: 'left' }) });
    await bot.openContainer({ name: 'chest', position: new Vec3(4, 64, 0), getProperties: () => ({ facing: 'north', type: 'right' }) });
    assert.equal(chestsOf(bot).length, 1);
});

test('the hint comes when hard to replace things are carried into danger, and only then', () => {
    const nether = makeBot({ items: RODS, dimension: 'the_nether' });
    assert.equal(treasureHint(nether), null, 'in the nether they stay on the body');
    nether.belongings.chests.push({ at: { x: 60, y: 64, z: 0 }, dimension: 'the_nether', kind: 'chest', items: {}, time: 0 });
    nether.blocks['60,64,0'] = 'chest';
    assert.equal(treasureHint(nether), null, 'and are not taken back to a chest far off');
    nether.entity.position = new Vec3(45, 64, 0);
    assert.match(treasureHint(nether), /7 blaze_rod.*in the nether.*bankItems/);
    assert.match(belongingsLines(nether).join('\n'), /bankItems/);
    assert.equal(treasureHint(makeBot({ items: RODS })), null, 'by day at the surface');
    assert.equal(treasureHint(makeBot({ items: { cobblestone: 64 }, dimension: 'the_nether' })), null);
    assert.equal(treasureHint(makeBot({ items: { ender_eye: 12 }, position: new Vec3(0, 20, 0) })), null, 'eyes on the way to the stronghold');
});

test('the way back follows the stair it dug, not the straight line through rock', () => {
    // a walk of 40 blocks over the ground, then a stair of 40 down and back under where it began
    const trail = [];
    for (let x = 0; x <= 40; x += 4) trail.push([x, 64, 0, 'overworld', x ? 1 : 0]);
    for (let i = 4; i <= 40; i += 4) trail.push([40 - i, 64 - i, 0, 'overworld', 1]);
    const from = new Vec3(0, 64, 3), to = new Vec3(0, 24, 0);
    const { points } = wayBack(trail, from, to, 'overworld', 6);
    assert.ok(points.length > 15, `goes round by the stair, in ${points.length} points`);
    assert.deepEqual(points.at(-1), { x: 0, y: 24, z: 0 });
    // over the ground it stays up there, and a trail of another dimension is no use
    assert.ok(wayBack(trail, from, new Vec3(40, 64, 0), 'overworld', 6).points.every(p => p.y === 64));
    assert.equal(wayBack(trail, from, to, 'the_nether', 6).points.length, 1);
});

test('a way that crosses itself is cut short', () => {
    const trail = [];
    for (let x = 0; x <= 40; x += 4) trail.push([x, 64, 0, 'overworld', x ? 1 : 0]);
    for (let z = 4; z <= 60; z += 4) trail.push([40, 64, z, 'overworld', 1]);
    for (let z = 56; z >= 0; z -= 4) trail.push([40, 64, z, 'overworld', 1]);
    for (let y = 60; y >= 20; y -= 4) trail.push([44 + (60 - y), y, 0, 'overworld', 1]);
    const { points } = wayBack(trail, new Vec3(0, 64, 0), new Vec3(84, 20, 0), 'overworld', 6);
    assert.ok(points.every(p => p.z < 8), 'the walk south and back is left out');
});

test('what fell into the void or burned in lava is not told for ever from another dimension', () => {
    const bot = makeBot({ items: RODS, dimension: 'the_nether', position: new Vec3(0, 40, 0) });
    bot.blocks['0,40,0'] = 'lava';
    const death = die(bot);
    assert.match(belongingsLines(bot).join('\n'), /7 blaze_rod.*burns/, 'said at first');
    death.time -= 600000;
    assert.deepEqual(belongingsLines(bot), []);
    death.lava = false;
    assert.match(belongingsLines(bot).join('\n'), /7 blaze_rod/, 'what waits there is told on');
});

test('many small deaths do not push out the one with the rods, on record or in the stats', () => {
    const bot = makeBot({ items: RODS, dimension: 'the_nether' });
    const rods = die(bot);
    for (let i = 0; i < 8; i++) {
        bot.hold({ iron_pickaxe: 1 });
        die(bot, new Vec3(200 + i, 64, 0));
    }
    assert.ok(bot.belongings.deaths.includes(rods));
    assert.equal(bot.belongings.deaths.length, 6);
    assert.match(belongingsLines(bot).join('\n'), /7 blaze_rod/);
});

test('what lies ready in the output of the crafting grid is not held', () => {
    const bot = makeBot();
    bot.inventory = { slots: [{ name: 'diamond_sword', count: 1 }, null, { name: 'diamond', count: 1 }] };
    assert.deepEqual(die(bot).items, { diamond: 1 });
});

test('hours of to and fro in one place do not make the way back slow to find', () => {
    const trail = Array.from({ length: 1500 }, (_, i) => [(i % 2) * 4, 64, 0, 'overworld', 1]);
    const start = performance.now();
    for (let i = 0; i < 5; i++) wayBack(trail, new Vec3(0, 64, 0), new Vec3(300, 20, 0), 'overworld', 2);
    assert.ok(performance.now() - start < 250, `${Math.round((performance.now() - start) / 5)} ms each`);
});

test('a damaged record is passed over and not a reason to crash', () => {
    const file = newFile();
    const bot = makeBot({ file, items: RODS, position: new Vec3(500, 40, 0) });
    die(bot);
    const kept = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...kept, deaths: ['x', { items: {} }, null, ...kept.deaths], chests: [{}], trail: 5 }));
    const again = makeBot({ file, age: 9000 });
    again.pass(100);
    assert.equal(again.belongings.deaths.length, 1);
    assert.equal(chestsOf(again).length, 0);
});

const look = () => new Promise(resolve => setTimeout(resolve, 600)); // the record looks twice a second

test('a hunt stops at 7 blaze rods and 14 pearls, whatever number it is given', () => {
    const want = (items, what, asked) => huntFor(makeBot({ items }), what, asked).want;
    assert.equal(want({ blaze_rod: 6 }, 'rods', 9), 1);
    assert.equal(want({ blaze_rod: 3, blaze_powder: 8 }, 'rods', 9), 0);
    assert.equal(want({ ender_pearl: 10, ender_eye: 4 }, 'pearls', 6), 0);
    assert.equal(want({}, 'rods', 9), 7);
    assert.equal(want({}, 'pearls', 16), 14);
    assert.equal(want({ ender_eye: 13 }, 'rods', 1), 1, 'half a rod is a rod to be got');
    assert.equal(want({ blaze_rod: 8 }, 'rods', 1), 0, 'the last blaze may have brought one more');
    assert.equal(want({ blaze_rod: 2 }, 'rods', 3), 3, 'fewer than needed may be asked for');
    assert.equal(huntFor(makeBot({ items: { blaze_rod: 2 } }), 'rods', 3).line, '');
    assert.match(huntFor(makeBot({ items: { blaze_rod: 6 } }), 'rods', 9).line, /^1 more blaze rod and it is enough, with 6 blaze_rod carried/);
    assert.match(huntFor(makeBot({ items: { ender_pearl: 14 } }), 'pearls', 9).line, /^No hunt: you have all the ender pearls you need/);
    assert.equal(huntFor({}, 'rods', 9).want, 7, 'a bot without a record');
});

test('rods and pearls in known chests of any dimension count, and what a death dropped does not', () => {
    const bot = makeBot({ items: { blaze_rod: 4, ender_pearl: 5 } });
    bot.belongings.chests.push({ at: { x: 900, y: 60, z: 0 }, dimension: 'the_nether', kind: 'chest', items: { blaze_rod: 2, ender_pearl: 3 }, time: 0 });
    assert.deepEqual([stillNeeded(bot).rods, stillNeeded(bot).pearls], [1, 6]);
    die(bot);
    assert.deepEqual([stillNeeded(bot).rods, stillNeeded(bot).pearls], [5, 11]);
});

test('an eye that broke starts no new hunt while there are 12, and a death does', async () => {
    const bot = makeBot({ items: { ender_eye: 12 } });
    assert.deepEqual([stillNeeded(bot).rods, stillNeeded(bot).pearls], [1, 2], 'never had more than these');
    bot.hold({ ender_eye: 14 });
    await look();
    bot.hold({ ender_eye: 12 });
    assert.deepEqual([stillNeeded(bot).rods, stillNeeded(bot).pearls], [0, 0], 'two broke');
    bot.hold({ ender_eye: 11 });
    assert.deepEqual([stillNeeded(bot).rods, stillNeeded(bot).pearls], [1, 1]);
    die(bot);
    assert.deepEqual([stillNeeded(bot).rods, stillNeeded(bot).pearls], [7, 14], 'all of it again');
    bot.emit('end');
});

test('what is taken out of an open chest is not counted twice', async () => {
    const bot = makeBot({ items: { blaze_rod: 3 } });
    bot.belongings.chests.push({ at: { x: 1, y: 64, z: 0 }, dimension: 'overworld', kind: 'chest', items: { blaze_rod: 4 }, time: 0 });
    bot.blocks['1,64,0'] = 'chest';
    bot.currentWindow = {};
    await look();
    assert.equal(bot.belongings.eyes.rods, false);
    bot.currentWindow = null;
    await look();
    assert.equal(bot.belongings.eyes.rods, true);
    bot.emit('end');
});

test('with eyes in the frames only what they still lack is needed, also after a restart', () => {
    const file = newFile();
    const bot = makeBot({ file, items: { ender_eye: 3 } });
    noteFrames(bot, 5);
    assert.deepEqual([stillNeeded(bot).rods, stillNeeded(bot).pearls], [2, 4]);
    bot.emit('end');
    const again = makeBot({ file, items: { ender_eye: 7 }, age: 2000 });
    assert.deepEqual([stillNeeded(again).rods, stillNeeded(again).pearls], [0, 0]);
    again.emit('end');
    const other = makeBot({ file, items: {}, seed: 'b', age: 3000 });
    assert.equal(stillNeeded(other).pearls, 14, 'another world');
    other.emit('end');
});

test('(r4) no room is made with the lighter, a bucket, the table, the furnace, rods, powder, pearls, eyes or obsidian', () => {
    const out = (counts, wanted = { name: 'diamond', count: 64 }) => lessThan({ inventory: { items: () => counts.map(([name, count]) => ({ name, count })) } }, wanted)?.name ?? null;
    const dear = ['flint_and_steel', 'bucket', 'water_bucket', 'lava_bucket', 'crafting_table', 'furnace', 'blaze_rod', 'blaze_powder', 'ender_pearl', 'ender_eye', 'obsidian'];
    assert.equal(out(dear.map(name => [name, 1])), null);
    assert.equal(out([...dear.map(name => [name, 1]), ['rotten_flesh', 2]]), 'rotten_flesh');
});
