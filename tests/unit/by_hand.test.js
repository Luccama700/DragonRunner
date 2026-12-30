// Small jobs done where the bot stands: where a table goes, whether it is left for the next craft, which armour is put
// on, what counts as thrown away. A stand-in bot in a world of cells, no server.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import { useVersion } from '../../src/utils/mcdata.js';
import { freshPickaxe } from '../../src/agent/library/digging.js';
import { pickaxeForHunt, HUNT_USES } from '../../src/agent/library/nether.js';
import { aim, tableCells, craftsAgain, wearIfBetter, thrownAway, throwAway, flintFromGravel } from '../../src/agent/library/by_hand.js';

useVersion('1.21.1');

/** A bot in a world where blockAt gives what `rock` says of a cell: a name, or nothing for air. */
function makeBot({ rock, items = [], slots = {}, dimension = 'overworld', position = new Vec3(0.5, 64, 0.5) }) {
    const bot = {
        output: '', interrupt_code: false, entities: {}, game: { dimension }, worn: [], tossed: [],
        entity: { position, width: 0.6, height: 1.8 },
        blockAt: (p) => {
            const name = rock(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) ?? 'air';
            return { name, position: p.floored(), boundingBox: name === 'air' ? 'empty' : 'block', diggable: true, hardness: 1.5 };
        },
        world: { raycast: () => null },
        inventory: { slots, items: () => items, findInventoryItem: (name) => items.find(item => item.name === name) ?? null },
        equip: (item, place) => { bot.worn.push([item.name, place]); return Promise.resolve(); },
        lookAt: () => Promise.resolve(),
        tossStack: (stack) => { bot.tossed.push([stack.name, stack.count]); items.splice(items.indexOf(stack), 1); return Promise.resolve(); },
        toss: (type, _, count) => { const stack = items.find(item => item.type === type); stack.count -= count; bot.tossed.push([stack.name, count]); return Promise.resolve(); },
    };
    return bot;
}
const ground = (x, y) => y < 64 ? 'stone' : null;

test('a table goes beside the bot on the floor, and never into the bot or another creature', () => {
    const bot = makeBot({ rock: ground, position: new Vec3(0.9, 64, 0.5) }); // half in the cell to the east
    const cells = tableCells(bot).map(({ cell }) => `${cell.x},${cell.y},${cell.z}`);
    assert.ok(!cells.includes('0,64,0') && !cells.includes('1,64,0') && !cells.includes('0,65,0'), 'the body is there');
    assert.equal(tableCells(bot)[0].cell.y, 64);
    bot.entities = { 5: { name: 'cow', position: new Vec3(0.5, 64, 1.5), width: 0.9, height: 1.4 } };
    assert.ok(!tableCells(bot).some(({ cell }) => cell.x === 0 && cell.y === 64 && cell.z === 1), 'a cow is there');
});

test('in a tunnel with the bot in its only cell there is no free one', () => {
    const bot = makeBot({ rock: (x, y, z) => x === 0 && z === 0 && (y === 64 || y === 65) ? null : 'stone' });
    assert.deepEqual(tableCells(bot), []);
});

test('the table is left standing only when the next commands craft at one', () => {
    const craft = (recipe_name) => ({ commandName: '!craftRecipe', params: { recipe_name } });
    const after = (...coming_steps) => craftsAgain({ coming_steps, recipesAll: () => [] });
    assert.equal(after(craft('bucket')), true);
    assert.equal(after({ commandName: '!equip', params: {} }, craft('bucket')), true);
    assert.equal(after({ commandName: '!goTo', params: {} }, craft('bucket')), false, 'it leaves the place first');
    assert.equal(after(), false);
    assert.equal(craftsAgain({ coming_steps: null }), false, 'a list still being written');
    assert.equal(craftsAgain({}), false);
    assert.equal(craftsAgain({ coming_steps: [craft('stick')], recipesAll: () => [{}] }), false, 'made without a table');
});

test('armour just made goes on when it is better, and gold stays on in the Nether', async () => {
    const worn = async (name, on, dimension) => {
        const bot = makeBot({ rock: ground, items: [{ name }], slots: { 8: on && { name: on } }, dimension });
        await wearIfBetter(bot, name);
        return bot.worn.length === 1;
    };
    assert.equal(await worn('iron_boots', null, 'overworld'), true);
    assert.equal(await worn('iron_boots', 'golden_boots', 'overworld'), true);
    assert.equal(await worn('iron_boots', 'golden_boots', 'the_nether'), false);
    assert.equal(await worn('iron_boots', 'diamond_boots', 'overworld'), false);
    assert.equal(await worn('iron_pickaxe', null, 'overworld'), false);
});

test('what is thrown away is said, and its kind is left lying for a while', async () => {
    const items = [{ name: 'dirt', type: 1, count: 64 }, { name: 'dirt', type: 1, count: 30 }, { name: 'bread', type: 2, count: 5 }];
    const bot = makeBot({ rock: ground, items });
    assert.equal(await throwAway(bot, { dirt: 70 }), true);
    assert.deepEqual(bot.tossed, [['dirt', 64], ['dirt', 6]]);
    assert.match(bot.output, /Threw away 70 dirt/);
    assert.deepEqual([thrownAway(bot, 'dirt'), thrownAway(bot, 'bread')], [true, false]);
    bot.output = '';
    assert.equal(await throwAway(bot, { bread: 1, granite: 3 }), true, 'what is not there need not go');
    assert.match(bot.output, /do not have any granite[^]*Threw away 1 bread/);
});

test('in a cell with thin walls nothing is thrown at the own feet, and it says so', async () => {
    const thin = (x, y, z) => { const far = Math.max(Math.abs(x), Math.abs(z)); return far > 1 || y < 63 || y > 66 || (far === 0 && (y === 64 || y === 65)) ? null : 'stone'; };
    const bot = makeBot({ rock: thin, items: [{ name: 'dirt', type: 1, count: 64 }] });
    assert.equal(await throwAway(bot, { dirt: 64 }), false);
    assert.deepEqual([bot.tossed.length, thrownAway(bot, 'dirt')], [0, false]);
    assert.match(bot.output, /Nothing was thrown away/);
});

test('a table does not go where the bot can not see', () => {
    const bot = makeBot({ rock: ground });
    bot.world.raycast = () => ({}); // a wall before every cell
    assert.deepEqual(tableCells(bot), []);
});

test('a block is only put against a side that is in sight', () => {
    const open = makeBot({ rock: ground });
    assert.deepEqual(aim(open, new Vec3(1, 64, 0)).face, new Vec3(0, 1, 0), 'the top of the floor');
    // behind a wall two high there is a floor, and none of its sides can be seen
    const walled = makeBot({ rock: (x, y) => y < 64 || (x === 1 && y < 67) ? 'stone' : null });
    assert.equal(aim(walled, new Vec3(2, 64, 0)), null);
    assert.equal(aim(open, new Vec3(1, 66, 0)), null, 'nothing beside it');
});

test('without gravel there is no flint to be had, and it says so', async () => {
    const bot = makeBot({ rock: ground });
    assert.equal(await flintFromGravel(bot, 2), false);
    assert.match(bot.output, /no gravel/);
});

test('what no recipe makes is said, not thrown', async () => {
    const { craftRecipe } = await import('../../src/agent/library/skills.js');
    for (const name of ['netherite_sword', 'no_such_thing']) {
        const bot = { output: '' };
        assert.equal(await craftRecipe(bot, name), false);
        assert.match(bot.output, /does not have a crafting recipe/);
    }
});

/** A bot shut in by two cells of rock in the Nether, with real recipes and a bag that what it makes, places and digs goes through. */
function shutIn(items, { cut_at = null, soft = () => false, world = null } = {}) {
    const require = createRequire(import.meta.url), registry = require('prismarine-registry')('1.21.1'), { Recipe } = require('prismarine-recipe')(registry);
    const put = new Map(), bag = [], id = (name) => registry.itemsByName[name].id, name_of = (type) => registry.items[type].name;
    const at = (p) => put.get(`${p.x},${p.y},${p.z}`) ?? (world ? world(p) : p.x === 0 && p.z === 0 && (p.y === 64 || p.y === 65) ? 'air' : soft(p) ? 'lava' : 'netherrack');
    const add = (name, n, used = 0) => {
        const tool = /_pickaxe$/.test(name), old = !tool && bag.find(i => i.name === name);
        if (old) old.count += n; else if (n > 0) bag.push({ name, type: id(name), count: n, metadata: null, ...(tool ? { maxDurability: 131, durabilityUsed: used } : {}) });
        for (let i = bag.length; i--;) if (bag[i].count < 1) bag.splice(i, 1);
    };
    for (const [name, n, used] of items) add(name, n, used);
    const can = (r) => r.delta.every(d => d.count >= 0 || (bag.find(i => i.type === d.id)?.count ?? 0) >= -d.count);
    const bot = Object.assign(new EventEmitter(), makeBot({ rock: () => 'netherrack', dimension: 'the_nether' }), {
        registry, supportFeature: () => false, closeWindow: () => {}, currentWindow: null, modes: { isOn: () => false, pause: () => {}, unpause: () => {} }, tool: { equipForBlock: async () => {} },
        blockAt: (p) => { const cell = p.floored(), name = at(cell); return { name, type: registry.blocksByName[name].id, position: cell, boundingBox: /air|lava/.test(name) ? 'empty' : 'block', diggable: true, hardness: 0.4 }; },
        recipesFor: (type, _, n, table) => Recipe.find(type, null).filter(r => (table || !r.requiresTable) && can(r)),
        recipesAll: (type, _, table) => Recipe.find(type, null).filter(r => table || !r.requiresTable),
        craft: async (r) => { if (name_of(r.result.id) === cut_at) { bot.interrupt_code = true; return; } assert.ok(can(r)); for (const d of r.delta) add(name_of(d.id), d.count); },
        equip: async (item) => { bot.heldItem = item; },
        _placeBlockWithOptions: async (against, face) => { const p = against.position.plus(face); assert.equal(at(p), 'air'); put.set(`${p.x},${p.y},${p.z}`, bot.heldItem.name); add(bot.heldItem.name, -1); },
        dig: async (block) => { const p = block.position; if (block.name === 'crafting_table') add('crafting_table', 1); put.set(`${p.x},${p.y},${p.z}`, 'air'); },
    });
    bot.findBlocks = ({ matching }) => [...put].filter(([, name]) => [].concat(matching).includes(registry.blocksByName[name].id)).map(([key]) => new Vec3(...key.split(',').map(Number)));
    Object.assign(bot.inventory, { items: () => [...bag], firstEmptySlotRange: () => 40, emptySlotCount: () => 20, findInventoryItem: (name) => bag.find(i => i.name === name || i.type === name) ?? null });
    Object.defineProperty(bot.inventory, 'slots', { get: () => Object.assign(Array(46).fill(null), Object.fromEntries(bag.map((item, i) => [9 + i, item]))) });
    // every open cell the bot can get to, and whether something stands in one of them that is not rock or air
    bot.reach = () => { const seen = [new Vec3(0, 64, 0)]; for (const c of seen) for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) { const n = c.offset(x, y, z); if (at(n) !== 'netherrack' && seen.length < 50 && !seen.some(o => o.equals(n))) seen.push(n); } return seen; };
    bot.has = (name) => bag.filter(i => i.name === name).reduce((n, i) => n + i.count, 0);
    return bot;
}

test('in a closed cell in the Nether a new stone pickaxe is made of logs and blackstone, the table goes into the wall and comes back', async () => {
    const bot = shutIn([['oak_log', 2], ['blackstone', 12], ['stone_pickaxe', 1, 129]]);
    bot.entities = { 5: { id: 5, name: 'blaze', type: 'hostile', position: new Vec3(3.5, 64, 0.5) } };
    assert.equal(await freshPickaxe(bot), false, 'not with an enemy about');
    assert.equal(await freshPickaxe(bot, { shut: true }), true, bot.output);
    assert.deepEqual([bot.has('stone_pickaxe'), bot.has('blackstone'), bot.has('crafting_table'), bot.has('stick')], [3, 6, 1, 0], 'two of them: one alone would leave fewer than 150 uses in all');
    assert.equal(bot.reach().length, 4, 'its two cells and a hole for each of the two times, with rock all round');
    assert.equal(await freshPickaxe(bot, { shut: true }), false, 'one with uses left does');
});

test('nothing for a pickaxe, no safe place for the table, or cut: no pickaxe, and the table is not left behind', async () => {
    for (const items of [[['stick', 4], ['crafting_table', 1], ['netherrack', 64]], [['blackstone', 12], ['crafting_table', 1]], [['blackstone', 12], ['stick', 4]]])
        assert.equal(await freshPickaxe(shutIn(items), { shut: true }), false, JSON.stringify(items));
    const kit = [['blackstone', 12], ['stick', 4], ['crafting_table', 1]];
    const wet = shutIn(kit, { soft: (p) => Math.abs(p.x) + Math.abs(p.z) === 2 });
    assert.equal(await freshPickaxe(wet, { shut: true }), false, 'lava behind every wall');
    assert.deepEqual([wet.has('crafting_table'), wet.reach().length], [1, 2]);
    const cut = shutIn(kit, { cut_at: 'stone_pickaxe' });
    assert.equal(await freshPickaxe(cut, { shut: true }), false);
    assert.equal(cut.has('crafting_table'), 1, 'taken up all the same');
    const there = shutIn(kit), cell = new Vec3(0, 65, 1);
    await there.dig(there.blockAt(cell));
    const place = there._placeBlockWithOptions, cells = [];
    there._placeBlockWithOptions = async (against, face) => { cells.push(against.position.plus(face)); await place(against, face); };
    assert.equal(await freshPickaxe(there, { table_at: cell }), true, there.output);
    assert.deepEqual(cells, [cell, cell], 'once for each of the two it makes');
    const home = shutIn(kit);
    home.game.dimension = 'overworld';
    assert.equal(await freshPickaxe(home, { shut: true }), false, 'only in the Nether');
});

// ---- (r4) a practice run: a hunt with 32 uses, 3 cobblestone, 2 sticks and a table was turned away hundreds of times and made no pickaxe ----

/** The warped forest: nylium under y 64, air over it. closed: the bot's two cells walled round with cobblestone one thick, as a cell built in the open is. */
const forest = (closed) => (p) => {
    if (p.y < 64) return 'warped_nylium';
    const beside = Math.abs(p.x) + Math.abs(p.z) === 1 && (p.y === 64 || p.y === 65), roof = p.x === 0 && p.z === 0 && p.y === 66;
    return closed && (beside || roof) ? 'cobblestone' : 'air';
};
const HUNT_BAG = [['stone_pickaxe', 1, 96], ['cobblestone', 3], ['stick', 2], ['crafting_table', 1]]; // 35 uses
function hunter(closed) {
    const bot = shutIn(HUNT_BAG, { world: forest(closed) });
    bot.entities = { 7: { id: 7, name: 'enderman', type: 'hostile', position: new Vec3(5.5, 64, 0.5), width: 0.6, height: 2.9, metadata: [], isValid: true } };
    // what a step out of a cell takes: a dig with a time, and keys that move the body to where it looks
    let aim_at = null;
    Object.assign(bot, { digTime: () => 100, stopDigging: () => {}, pathfinder: { setGoal: () => {} }, clearControlStates: () => {}, lookAt: async (to) => { aim_at = to; },
        setControlState: (key, on) => { if (key === 'forward' && on && aim_at) bot.entity.position = new Vec3(aim_at.x, bot.entity.position.y, aim_at.z); } });
    bot.entity.onGround = true;
    return bot;
}

for (const [where, closed, again] of [['in the open', false, false], ['in a closed cell it built in the open', true, false], ['after a try that failed 5 s ago', false, true]])
    test(`a hunt short of pickaxe uses makes one ${where}, with a calm enderman 5 blocks off`, { timeout: 30000 }, async () => {
        const bot = hunter(closed);
        if (again) bot.pick_again = Date.now() + 15000;
        assert.ok(35 < HUNT_USES);
        assert.equal(await pickaxeForHunt(bot), true, `${bot.pick_why} / ${bot.output}`);
        assert.deepEqual([bot.has('stone_pickaxe'), bot.has('cobblestone'), bot.has('crafting_table')], [2, 0, 1], bot.output);
    });

test('where no pickaxe can be made the hunt is told why: an enemy near, nothing to make it of', { timeout: 30000 }, async () => {
    const foe = hunter(false);
    foe.entities[8] = { id: 8, name: 'wither_skeleton', type: 'hostile', position: new Vec3(4.5, 64, 0.5), width: 0.7, height: 2.4, metadata: [], isValid: true };
    assert.equal(await pickaxeForHunt(foe), false);
    assert.match(foe.pick_why, /a wither_skeleton 4 blocks off/);
    const bare = shutIn([['stone_pickaxe', 1, 96], ['stick', 2], ['crafting_table', 1]], { world: forest(false) });
    assert.equal(await pickaxeForHunt(bare), false);
    assert.match(bare.pick_why, /3 cobblestone, cobbled deepslate or blackstone/);
    const angry = hunter(false);
    angry.entities[7].metadata[17] = true;
    assert.equal(await pickaxeForHunt(angry), false);
    assert.match(angry.pick_why, /angry enderman/);
});
