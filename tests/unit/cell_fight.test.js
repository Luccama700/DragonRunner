// The attack command from a cell with several enemies about (src/agent/library/cell_fight.js), on a made-up world.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import Vec3 from 'vec3';
import { fightsFromCell, fightFromCell } from '../../src/agent/library/cell_fight.js';

const registry = createRequire(import.meta.url)('minecraft-data')('1.21.6');
const key = (p) => [p.x, p.y, p.z].map(Math.floor).join();
/** Walls round the cell 0,0,0 and a roof on an open floor, but for the cells left out. */
const cell = (...open) => [[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([x, z]) => [[x, 0, z], [x, 1, z], [x, 2, z]]).concat([[0, 2, 0]]).filter(b => !open.some(o => String(o) === String(b)));
const item = (name, count = 64) => ({ name, count, type: registry.itemsByName[name].id });
const mob = (id, x, z, name = 'zombie', more = {}) => ({ id, name, type: 'hostile', position: new Vec3(x, 0, z), height: registry.entitiesByName[name].height, width: registry.entitiesByName[name].width, isValid: true, metadata: {}, left: 3, ...more });
function makeBot(blocks, mobs, { items = [item('iron_sword', 1), item('nether_bricks', 45)], health = 20, dimension = 'the_nether' } = {}) {
    const set = new Set(blocks.map(String)), bot = new EventEmitter();
    const blockAt = (p) => { const on = p.y < 0 || set.has(key(p)); return { name: on ? 'nether_bricks' : 'air', boundingBox: on ? 'block' : 'empty', position: p.floored(), diggable: on }; };
    Object.assign(bot, {
        set, health, food: 20, registry, blockAt, game: { gameMode: 'survival', dimension }, output: '', hits: 0, most_open: 0, dug: [], interrupt_code: false, heldItem: null,
        entity: { id: 0, position: new Vec3(0.5, 0, 0.5), height: 1.8, onGround: true, effects: {} }, entities: Object.fromEntries(mobs.map(m => [m.id, m])),
        inventory: { items: () => items.filter(i => i.count > 0), slots: [] }, pathfinder: { setGoal() {} }, modes: { pause() {} }, tool: { equipForBlock: async () => {} },
        equip: async (i) => { bot.heldItem = i; }, lookAt: async () => {}, clearControlStates() {}, setControlState() {}, digTime: () => 300,
        dig: async (block) => { set.delete(key(block.position)); bot.dug.push(key(block.position)); },
        placeBlock: async (block, face) => { set.add(key(block.position.plus(face))); bot.heldItem.count--; },
        attack: (target) => { bot.hits++; if (--target.left <= 0) { delete bot.entities[target.id]; target.isValid = false; bot.emit('entityDead', target); } },
    });
    return bot;
}
const two = () => [mob(1, 2.4, 0.5), mob(2, 2.4, 1.2)];

test('it is for a cell with two walkers or more about, and not for the open, one enemy, archers, a far target or the End', () => {
    const asked = (blocks, mobs, more) => fightsFromCell(makeBot(blocks, mobs, more), mobs[0]);
    assert.ok(asked(cell(), two()), 'closed');
    assert.ok(asked(cell([1, 0, 0], [1, 1, 0]), two()), 'one side open');
    assert.ok(!asked([], two()), 'in the open');
    assert.ok(!asked(cell(), [mob(1, 2.4, 0.5)]), 'one enemy');
    assert.ok(!asked(cell(), [mob(1, 2.4, 0.5, 'skeleton'), mob(2, 2.4, 1.2)]), 'an archer');
    assert.ok(!asked(cell(), [mob(1, 12, 0.5), ...two()]), 'far off');
    assert.ok(!asked(cell(), two(), { dimension: 'the_end' }), 'the End');
    assert.ok(!asked(cell(), two(), { items: [item('iron_sword', 1)] }), 'nothing to close it with');
    const rock = [];
    for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) for (let y = 0; y < 3; y++) if (x || z || y === 2) rock.push([x, y, z]);
    assert.ok(!asked(rock, [mob(1, 0.5, 3.4), mob(2, 1.2, 3.4)]), 'rock all round: nobody can stand at a slit');
});

test('from a closed cell it opens one block at head height toward them and kills them through it', { timeout: 20000 }, async () => {
    const bot = makeBot(cell(), two());
    assert.equal(await fightFromCell(bot), 'few');
    assert.deepEqual(bot.dug, ['1,1,0']);
    assert.equal(bot.hits, 6);
    assert.match(bot.output, /2 killed, nobody left near/);
});

test('a side that is open is closed first, but for the slit', { timeout: 20000 }, async () => {
    const bot = makeBot(cell([1, 0, 0], [1, 1, 0]), two());
    let struck_open = 0;
    const attack = bot.attack;
    bot.attack = (target) => { if (!bot.set.has('1,0,0')) struck_open++; attack(target); };
    assert.equal(await fightFromCell(bot), 'few');
    assert.ok(bot.set.has('1,0,0'), 'closed at the feet');
    assert.ok(struck_open <= 1, `${struck_open}`);
});

test('nobody comes to the slit: it says so and ends closed in', { timeout: 30000 }, async () => {
    const bot = makeBot(cell(), [mob(1, 6.5, 0.5), mob(2, 6.5, 1.5)]);
    assert.equal(await fightFromCell(bot), 'held');
    assert.equal(bot.hits, 0);
    assert.ok(cell().every(b => bot.set.has(String(b))));
    assert.match(bot.output, /0 killed, 2 still within 8 blocks \(zombie\)\. None of them comes.*Closed in\./);
});

test('hurt, it closes the slit, and without food it says that it is too hurt', { timeout: 20000 }, async () => {
    const bot = makeBot(cell(), two().map(m => ({ ...m, left: 50 })));
    bot.food = 10;
    setTimeout(() => { bot.health = 8; }, 900);
    assert.equal(await fightFromCell(bot), 'hurt');
    assert.ok(cell().every(b => bot.set.has(String(b))));
    assert.match(bot.output, /too hurt to go on\. Closed in\./);
});

test('a creeper near has it closed, and a stop ends it at once', { timeout: 20000 }, async () => {
    const bot = makeBot(cell(), [...two().map(m => ({ ...m, left: 50 })), mob(3, 3.5, 0.5, 'creeper')]);
    setTimeout(() => { bot.interrupt_code = true; }, 1200);
    assert.equal(await fightFromCell(bot), 'interrupted');
    assert.equal(bot.hits, 0);
});
