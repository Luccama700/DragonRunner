// Who can get at the bot, the blocks it closes itself in with, and when the last resort takes over
// (src/agent/library/escape.js), on made-up worlds. The alarm that uses the first is in wake.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import Vec3 from 'vec3';
import { threats, blocksToClose, lastResortReason, lastResort, takeWater, faceFor, watchLosses, canClose, LAST_RESORT_HEALTH } from '../../src/agent/library/escape.js';

const registry = createRequire(import.meta.url)('minecraft-data')('1.21.6');
const key = (x, y, z) => `${x},${y},${z}`;
/** An open floor at y < 0 with these blocks put on it. */
function world(blocks = []) {
    const set = new Set(blocks.map(b => key(...b)));
    return { set, blockAt: (p) => { const [x, y, z] = [p.x, p.y, p.z].map(Math.floor); const on = y < 0 || set.has(key(x, y, z)); return { name: on ? 'stone' : 'air', boundingBox: on ? 'block' : 'empty', position: new Vec3(x, y, z), diggable: false }; } };
}
/** Walls round the cell 0,0,0 and a roof, but for the cells left out. */
const cell = (...open) => [[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([x, z]) => [[x, 0, z], [x, 1, z], [x, 2, z]]).concat([[0, 2, 0]]).filter(b => !open.some(o => key(...o) === key(...b)));
const mob = (id, name, x, y, z, more = {}) => ({ id, name, type: 'hostile', position: new Vec3(x, y, z), height: registry.entitiesByName[name].height, width: registry.entitiesByName[name].width, isValid: true, metadata: name === 'enderman' ? { 17: true } : {}, ...more });
function makeBot(blocks, mobs = [], items = [], health = 20) {
    const w = world(blocks), bot = new EventEmitter();
    Object.assign(bot, {
        w, health, food: 20, registry, game: { gameMode: 'survival', dimension: 'the_nether' }, blockAt: w.blockAt,
        entity: { id: 0, position: new Vec3(0.5, 0, 0.5), height: 1.8, onGround: true, effects: {} }, entities: Object.fromEntries(mobs.map(m => [m.id, m])),
        inventory: { items: () => items.filter(i => i.count > 0), slots: [] }, heldItem: null, interrupt_code: false, hits: 0, output: '',
        equip: async (item) => { bot.heldItem = item; }, lookAt: async () => {}, clearControlStates() {}, keys: {}, setControlState(key, on) { bot.keys[key] = on; }, pathfinder: { setGoal() {} },
        placeBlock: async (block, face) => { const p = block.position.plus(face); w.set.add(key(p.x, p.y, p.z)); bot.heldItem.count--; },
        attack: (target) => { bot.hits++; target.left = (target.left ?? 3) - 1; if (target.left <= 0) delete bot.entities[target.id]; },
    });
    watchLosses(bot);
    bot.hurt = (n) => { bot.health -= n; bot.emit('health'); };
    return bot;
}
const item = (name, count = 64) => ({ name, count, type: registry.itemsByName[name].id });

test('nothing gets at a bot in a closed cell, however near and however many', () => {
    const t = threats(makeBot(cell(), [mob(1, 'zombie', 2.5, 0, 0.5), mob(2, 'enderman', -1.5, 0, 0.5), mob(3, 'blaze', 0.5, 0, 2.5)]));
    assert.deepEqual([t.reach.length, t.shoot.length, t.closed], [0, 0, true]);
});

test('through a slit at head height a blaze has a line and a zombie a corner to strike from, and only a silverfish gets in', () => {
    const slit = cell([1, 1, 0]);
    const t = threats(makeBot(slit, [mob(1, 'blaze', 4.5, 0.6, 0.5), mob(2, 'zombie', 2.5, 0, 0.5)]));
    assert.deepEqual([t.reach.length, t.shoot.map(m => m.name)], [0, ['zombie', 'blaze']]);
    const small = threats(makeBot(slit, [mob(1, 'silverfish', 2.5, 0, 0.5)]));
    assert.equal(small.reach.length, 1);
});

test('an open side lets walkers in, and an enderman only where there is room for its height', () => {
    const two_high = [...cell([1, 0, 0], [1, 1, 0]), [2, 2, 0], [2, 2, 1], [2, 2, -1]];
    const mobs = [mob(1, 'zombie', 5.5, 0, 0.5), mob(2, 'enderman', 5.5, 0, 0.5)];
    assert.deepEqual(threats(makeBot(two_high.concat([[2, 1, 1], [2, 1, -1], [1, 2, 1], [1, 2, -1], [1, 1, 1], [1, 1, -1]]), mobs)).reach.map(m => m.name), ['zombie']);
    assert.equal(threats(makeBot(cell([1, 0, 0], [1, 1, 0], [1, 2, 0]), mobs)).reach.length, 2);
});

test('a mob in the bot\'s own closed space is inside, and in the open none is', () => {
    const tunnel = []; // two cells long
    for (let x = -1; x <= 2; x++) for (let y = 0; y <= 2; y++) for (let z = -1; z <= 1; z++) if (!(z === 0 && y < 2 && (x === 0 || x === 1))) tunnel.push([x, y, z]);
    assert.equal(threats(makeBot(tunnel, [mob(1, 'blaze', 1.5, 0, 0.5)])).inside.length, 1);
    const open = threats(makeBot([], [mob(1, 'blaze', 1.5, 0, 0.5)]));
    assert.deepEqual([open.inside.length, open.reach.length, open.at_arm.length], [0, 1, 1]);
});

test('any solid block will do to close in with, what lasts first, never tnt and nothing with holes', () => {
    const end = makeBot([], [], [item('cobblestone', 60), item('netherrack', 64), item('end_stone', 3), item('crafting_table', 1), item('nether_bricks', 9), item('oak_slab'), item('tnt'), item('chest'), item('diamond_sword', 1)]);
    end.game.dimension = 'the_end';
    assert.deepEqual(blocksToClose(end).map(i => i.name), ['end_stone', 'cobblestone', 'nether_bricks', 'netherrack', 'crafting_table']);
    for (const name of ['cobblestone', 'netherrack', 'nether_bricks', 'warped_nylium', 'oak_leaves', 'glass', 'sand']) assert.ok(canClose(makeBot([], [], [item(name)])), name);
    assert.ok(!canClose(makeBot([], [], [item('oak_slab'), item('torch')])));
});

// (r4, 29 Dec) one shut itself in with 8 of the 10 obsidian of its portal home, in the Nether, when its other blocks had run out
test('obsidian goes into no wall outside the End, not even as the last block there is; in the End it is the best', () => {
    const only = (dimension, ...items) => { const bot = makeBot([], [], items); bot.game.dimension = dimension; return bot; };
    for (const dimension of ['the_nether', 'overworld']) {
        const bot = only(dimension, item('obsidian', 10), item('crying_obsidian', 2));
        assert.deepEqual(blocksToClose(bot), [], dimension);
        assert.equal(canClose(bot), false, `${dimension}: nothing to close in with, so it fights or runs`);
        assert.deepEqual(blocksToClose(only(dimension, item('obsidian', 10), item('netherrack', 3))).map(i => i.name), ['netherrack']);
    }
    const end = only('the_end', item('obsidian', 10), item('cobblestone', 30));
    assert.deepEqual(blocksToClose(end).map(i => i.name), ['obsidian', 'cobblestone']);
    assert.equal(canClose(only('the_end', item('obsidian', 10))), true);
});

test('the last resort asks for damage that comes in, and for somebody there who does it', () => {
    const zombie = mob(1, 'zombie', 1.8, 0, 0.5);
    const bot = makeBot([], [zombie], [], LAST_RESORT_HEALTH);
    assert.equal(lastResortReason(bot), null, 'low, but nothing hurts it');
    bot.hurt(1);
    assert.match(lastResortReason(bot), /health 7 .* 1 zombie/);
    assert.equal(lastResortReason(bot, { cared: true }), null, 'a fight that was asked for');
    bot.hurt(3);
    assert.match(lastResortReason(bot, { cared: true }), /health 4/);
    bot.entities = {};
    assert.equal(lastResortReason(bot), null, 'a fall or hunger');
});

test('it does not wait for low health when it falls fast, and a scratch in a fight is nothing', () => {
    const bot = makeBot([], [mob(1, 'enderman', 1.8, 0, 0.5)]);
    bot.hurt(4);
    assert.equal(lastResortReason(bot), null);
    bot.hurt(5);
    assert.match(lastResortReason(bot), /9 health lost in 3 s/);
});

test('with nothing running: a mob shut in with it at any health, a crowd when nothing defends it, and no lone zombie', () => {
    const idle = { idle_ms: 1000 };
    const shut = makeBot([...cell(), [2, 0, 0], [2, 1, 0]].filter(b => !(b[0] === 1 && b[1] < 2 && b[2] === 0)).concat([[1, 0, 1], [1, 1, 1], [1, 0, -1], [1, 1, -1], [1, 2, 0]]), [mob(1, 'blaze', 1.5, 0, 0.5)]);
    assert.match(lastResortReason(shut, idle), /1 blaze shut in with you/);
    assert.equal(lastResortReason(shut), null, 'while a program runs the alarm tells the model');
    assert.equal(lastResortReason(shut, { idle_ms: 100 }), null, 'between two commands');
    const crowd = makeBot([], [mob(1, 'zombie', 4.5, 0, 0.5), mob(2, 'zombie', 5.5, 0, 0.5), mob(3, 'zombie', 0.5, 0, 5.5)]);
    assert.equal(lastResortReason(crowd, idle), null, 'healthy, and self_defense is on');
    assert.match(lastResortReason(crowd, { ...idle, defended: false }), /3 zombie coming/);
    assert.equal(lastResortReason(makeBot([], [mob(1, 'zombie', 1.8, 0, 0.5)]), { ...idle, defended: false }), null);
});

test('it closes in in the open with whatever it carries, and kills what is shut in with it', async () => {
    const bot = makeBot([], [mob(1, 'zombie', 6.5, 0, 0.5)], [item('nether_bricks', 20)]);
    const { closed } = await lastResort(bot, { why: 'test', heal_to: 5 });
    assert.ok(closed);
    assert.equal(threats(bot).reach.length, 0);
    const sword = item('diamond_sword', 1);
    const shut = makeBot(cell(), [mob(1, 'silverfish', 0.6, 0, 0.6)], [sword]);
    assert.ok((await lastResort(shut, { why: 'test', heal_to: 5 })).closed);
    assert.equal(shut.hits, 3);
    assert.equal(shut.heldItem, sword);
});

test('it builds no cell where it swims', async () => {
    const bot = makeBot([], [mob(1, 'zombie', 1.8, 0, 0.5)], [item('cobblestone')], 9), dry = bot.blockAt;
    bot.hurt(3);
    assert.match(lastResortReason(bot), /health 6/);
    bot.blockAt = (p) => { const block = dry(p); return block.name === 'air' ? { ...block, name: 'water' } : block; };
    assert.equal(lastResortReason(bot), null);
    assert.equal((await lastResort(bot, { why: 'test' })).closed, false);
    assert.ok(bot.w.set.size === 0 && bot.keys.jump);
});

test('with a zombie on its head in a shaft it takes the blows with its shield and hits back right after each', async () => {
    const zombie = mob(1, 'zombie', 0.8, 1.8, 0.5, { left: 5 }), bot = makeBot(cell([0, 2, 0]), [zombie], [item('stone_sword', 1), item('cobblestone')], 8);
    bot.inventory.slots[45] = { name: 'shield' };
    let up = false, open = 0;
    Object.assign(bot, { look: async () => {}, activateItem: () => { up = true; }, deactivateItem: () => { up = false; } });
    const blows = setInterval(() => { if (!bot.entities[1]) return; if (!up) open++; bot.emit('entitySwingArm', zombie); }, 1000), began = Date.now();
    try { assert.ok((await lastResort(bot, { why: 'test', heal_to: 5 })).closed); } finally { clearInterval(blows); }
    assert.equal(bot.hits, 5);
    assert.equal(open, 0, 'blows with the shield down');
    assert.ok(Date.now() - began < 5500, `it took ${Date.now() - began} ms`);
    assert.equal(bot.listenerCount('entitySwingArm'), 0);
});

test('with a fuse burning beside it and a shield in the off hand it keeps its hands off until the blast is over', async () => {
    const creeper = mob(1, 'creeper', 0.6, 0, 0.5, { metadata: { 16: 1 } }), bot = makeBot([], [creeper, mob(2, 'zombie', 6.5, 0, 0.5)], [item('stone_sword', 1), item('cobblestone')], 8);
    bot.inventory.slots[45] = { name: 'shield' };
    let busy = 0;
    for (const name of ['equip', 'placeBlock', 'attack']) { const old = bot[name]; bot[name] = (...args) => { if (bot.entities[1]) busy++; return old(...args); }; }
    setTimeout(() => { delete bot.entities[1]; }, 1000);
    assert.ok((await lastResort(bot, { why: 'test', heal_to: 5 })).closed);
    assert.equal(busy, 0);
});

test('it hits nobody through a wall', () => {
    const walled = [[1, 0, 0], [1, 1, 0], [1, 2, 0]], zombie = () => [mob(1, 'zombie', 1.75, 0, 0.5)];
    assert.equal(threats(makeBot([], zombie())).at_arm.length, 1);
    assert.equal(threats(makeBot(walled, [mob(1, 'zombie', 2.05, 0, 0.5)])).at_arm.length, 0);
    const gap = walled.filter(b => b[1] !== 1); // at head height: it is seen there
    assert.equal(threats(makeBot(gap, [mob(1, 'zombie', 2.05, 0, 0.5)])).at_arm.length, 1);
});

test('a block goes against a side in sight, a hidden one only when there is none, and nothing out of reach', () => {
    const bot = makeBot([[1, 0, 0]]), seen = (pos) => { const f = faceFor(bot, new Vec3(...pos)); return f && [String(f.block.position), String(f.face)]; };
    assert.deepEqual(seen([1, 1, 0]), ['(1, 0, 0)', '(0, 1, 0)']);
    bot.w.set.add(key(1, 1, 0));
    assert.deepEqual(seen([1, 2, 0]), ['(1, 1, 0)', '(0, 1, 0)'], 'the top of a wall higher than the eyes');
    assert.equal(seen([6, 0, 0]), null);
});

test('its own water over it is taken back when there is one source in sight, and a pool is not touched', async () => {
    const wet = (...sources) => {
        const bot = makeBot(cell([0, 2, 0]), [], [item('bucket', 1)]), dry = bot.blockAt, left = new Set(sources.map(s => key(...s)));
        bot.blockAt = (p) => { const [x, y, z] = [p.x, p.y, p.z].map(Math.floor), block = dry(p); return block.name !== 'air' || !(left.has(key(x, y, z)) || (left.size && x === 0 && z === 0 && y < 4)) ? block : { ...block, name: 'water', getProperties: () => ({ level: left.has(key(x, y, z)) ? 0 : 8 }) }; };
        bot.activateItem = () => { bot.clicked = (bot.clicked ?? 0) + 1; left.delete(key(...sources[0])); };
        return bot;
    };
    assert.equal(await takeWater(wet([0, 3, 0])), true);
    for (const bot of [wet([0, 3, 0], [0, 4, 0]), wet([3, 3, 0])]) { assert.equal(await takeWater(bot), false); assert.ok(!bot.clicked); }
});

test('it builds while what ran before is still ending, and ends when it is called off', async () => {
    const bot = makeBot([], [mob(1, 'zombie', 6.5, 0, 0.5)], [item('cobblestone', 20)]);
    bot.interrupt_code = true; bot.health = 5;
    let ready = false, off = false;
    const work = lastResort(bot, { why: 'test', ready: () => ready, stopped: () => off || (ready && bot.interrupt_code) });
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.equal(threats(bot).reach.length, 0, 'it waited for the program');
    assert.ok(bot.breaking_off);
    off = true;
    await work;
    assert.equal(bot.breaking_off, false);
});

test('shot at in the overworld it begins at ten health, and puts the walls toward the archers first', async () => {
    const make = (dimension, health, items = [item('cobblestone')]) => {
        const bot = makeBot([], [mob(1, 'skeleton', 7.5, 0, 0.5), mob(2, 'skeleton', 8.5, 0, 1.5)], items, health + 1);
        bot.game.dimension = dimension; bot.hurt(1);
        return bot;
    };
    assert.match(lastResortReason(make('overworld', 10)), /health 10 and shot at by 2 skeleton/);
    assert.equal(lastResortReason(make('overworld', 11)), null);
    assert.equal(lastResortReason(make('overworld', 10, [])), null, 'nothing to build with');
    assert.equal(lastResortReason(make('overworld', 10), { cared: true }), null, 'a fight that was asked for');
    for (const dimension of ['the_nether', 'the_end']) assert.equal(lastResortReason(make(dimension, 10)), null, dimension);

    const bot = make('overworld', 10), put = [], place = bot.placeBlock;
    bot.placeBlock = async (block, face) => { const p = block.position.plus(face); put.push(key(p.x, p.y, p.z)); await new Promise(resolve => setTimeout(resolve, 200)); await place(block, face); };
    let digs = 0;
    bot.dig = async () => { digs++; throw new Error('no time for that'); };
    const { closed } = await lastResort(bot, { why: 'test', heal_to: 5 });
    assert.deepEqual([closed, digs], [true, 0], 'it does not dig while the walls are not done');
    assert.deepEqual(put.slice(0, 2), ['1,0,0', '1,1,0']);
});

test('with a creeper right beside it in the overworld its hands stay with the shield, lit or not, for three seconds at most', async () => {
    const first = async (dimension) => {
        const bot = makeBot([], [mob(1, 'creeper', 1.8, 0, 0.5, { metadata: { 16: -1 } })], [item('cobblestone')]), start = Date.now(), place = bot.placeBlock;
        bot.game.dimension = dimension; bot.inventory.slots[45] = item('shield', 1); bot.activateItem = () => {}; bot.deactivateItem = () => {}; bot.look = async () => {};
        setTimeout(() => { delete bot.entities[1]; }, 700);
        let at = null; bot.placeBlock = async (...how) => { at ??= Date.now() - start; await place(...how); };
        await lastResort(bot, { why: 'test', heal_to: 5 });
        return at;
    };
    assert.ok(await first('overworld') >= 650);
    assert.ok(await first('the_nether') < 400, 'as before');
});
