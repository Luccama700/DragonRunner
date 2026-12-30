// No fight by hand beside lava in the Nether (src/agent/library/lava_fight.js, and where combat.js and skills.js ask it), on
// made-up ground. A bot died of it: a magma cube at the end of a bridge beside lava, fought with the sword.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import Vec3 from 'vec3';
import '../../src/agent/commands/index.js';
import { useVersion } from '../../src/utils/mcdata.js';
import * as skills from '../../src/agent/library/skills.js';
import { combat } from '../../src/agent/combat.js';
import { noMeleeHere, hotNear, dropBeside, insteadOfMelee, burntByLava } from '../../src/agent/library/lava_fight.js';

useVersion('1.21.6');
const registry = createRequire(import.meta.url)('minecraft-data')('1.21.6');
for (const method of ['log', 'error', 'warn']) console[method] = () => {};
const item = (name, count = 1) => ({ name, count, type: registry.itemsByName[name].id });
const mob = (id, name, x, z = 0.5) => ({ id, name, type: 'hostile', position: new Vec3(x, 0, z), height: registry.entitiesByName[name].height, width: registry.entitiesByName[name].width, isValid: true, metadata: {} });

/**
 * A bot on a floor of netherrack with its feet at y 0. `cells` are the blocks that are something else, by "x,y,z":
 * 'lava', 'fire', or 'air' for a hole in the floor.
 */
function makeBot(mobs, { dimension = 'the_nether', cells = {}, health = 20 } = {}) {
    const bot = new EventEmitter(), items = [item('iron_sword'), item('cobblestone', 64)];
    const blockAt = (p) => {
        const [x, y, z] = [p.x, p.y, p.z].map(Math.floor), name = cells[`${x},${y},${z}`] ?? (y < 0 ? 'netherrack' : 'air'), solid = name === 'netherrack';
        return { name, type: solid ? 1 : 0, boundingBox: solid ? 'block' : 'empty', position: new Vec3(x, y, z), shapes: solid ? [[0, 0, 0, 1, 1, 1]] : [], getProperties: () => ({}) };
    };
    Object.assign(bot, {
        health, food: 20, registry, output: '', game: { gameMode: 'survival', dimension }, lastDamageTime: 0, interrupt_code: false, blockAt, log: [],
        entity: { id: 0, position: new Vec3(0.5, 0, 0.5), height: 1.8, onGround: true, effects: {}, metadata: {} }, entities: Object.fromEntries(mobs.map(m => [m.id, m])),
        inventory: { items: () => items, slots: [] }, heldItem: items[0], targetDigBlock: null,
        equip: async (i) => { bot.heldItem = i; }, lookAt: async () => {}, activateItem() {}, deactivateItem() {},
        pathfinder: { isBuilding: () => false, getPathTo: async () => ({ status: 'noPath', path: [] }) }, world: { raycast: () => null },
        nearestEntity: (fits = () => true) => Object.values(bot.entities).filter(fits).sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0] ?? null,
        attack: (target) => { bot.log.push(target.name); },
        modes: { round: 0, behavior_log: '', isPaused: () => false, isOn: (m) => m !== 'cowardice', pause() {}, unpause() {} },
    });
    combat.strike_at = 0;
    return bot;
}
/** A lake of lava from x = `from` on, in the floor. */
const lake = (from, to = from + 6) => Object.fromEntries([...Array(to - from + 1).keys()].flatMap(i => [-3, -2, -1, 0, 1, 2, 3].map(z => [`${from + i},-1,${z}`, 'lava'])));
/** A bridge one wide along x, with nothing under or beside it. */
const bridge = () => { const cells = {}; for (let x = -8; x <= 8; x++) for (let z = -4; z <= 4; z++) for (let y = -6; y < 0; y++) if (z !== 0 || y !== -1) cells[`${x},${y},${z}`] = 'air'; return cells; };
/** One round of the modes for an idle bot that goes to its enemies. */
async function round(bot) {
    const agent = { bot, isIdle: () => true, actions: { currentActionLabel: '' } };
    Object.assign(combat, { action: '', action_since: Date.now() - 9000, strike_at: 0, seen_at: [], cornered_until: 0 });
    return await combat.work(agent);
}

test('what counts: lava or fire within four blocks, a drop beside, and only in the Nether', () => {
    const open = makeBot([]);
    assert.equal(hotNear(open, new Vec3(0.5, 0, 0.5)), false);
    assert.equal(dropBeside(open, new Vec3(0.5, 0, 0.5)), false);
    assert.equal(noMeleeHere(open, mob(1, 'wither_skeleton', 2.5)), null, 'open safe ground');

    const by_lava = makeBot([], { cells: lake(4) });
    assert.equal(hotNear(by_lava, new Vec3(0.5, 0, 0.5)), true);
    assert.match(noMeleeHere(by_lava, mob(1, 'wither_skeleton', 2.5)), /lava or fire within 4 blocks of you/);
    const far_lava = makeBot([], { cells: lake(6) }); // five and more from the bot, three from the mob
    assert.match(noMeleeHere(far_lava, mob(1, 'wither_skeleton', 2.5)), /lava or fire within 4 blocks of the wither_skeleton/);
    assert.equal(noMeleeHere(makeBot([], { cells: lake(9) }), mob(1, 'wither_skeleton', 2.5)), null, 'the lava is far from both');
    assert.match(noMeleeHere(makeBot([], { cells: { '3,0,1': 'fire' } }), mob(1, 'wither_skeleton', 2.5)), /lava or fire/);

    const on_bridge = makeBot([], { cells: bridge() });
    assert.equal(dropBeside(on_bridge, new Vec3(0.5, 0, 0.5)), true);
    assert.match(noMeleeHere(on_bridge, mob(1, 'wither_skeleton', 2.5)), /a drop beside you/);
    // a step down of one or two is no edge
    assert.equal(dropBeside(makeBot([], { cells: { '1,-1,0': 'air', '1,-2,0': 'air' } }), new Vec3(0.5, 0, 0.5)), false);

    assert.equal(noMeleeHere(makeBot([], { cells: lake(2), dimension: 'overworld' }), mob(1, 'zombie', 1.5)), null, 'the overworld has its own rules');
});

test('a magma cube is never fought by hand in the Nether, and elsewhere as before', () => {
    assert.match(noMeleeHere(makeBot([]), mob(1, 'magma_cube', 2.5)), /never fought by hand/);
    assert.equal(noMeleeHere(makeBot([], { dimension: 'overworld' }), mob(1, 'magma_cube', 2.5)), null);
});

test('attackEntity leaves a magma cube beside lava alone and says what to do, and strikes a mob on open safe ground', async () => {
    const cube = mob(1, 'magma_cube', 2.5), bot = makeBot([cube], { cells: lake(4) });
    assert.equal(await skills.attackEntity(bot, cube, false), false);
    assert.deepEqual(bot.log, [], 'no blow');
    assert.match(bot.output, /Did not attack the magma_cube by hand: .*Step back to safe ground, wall it off or go round it/);

    const piglin = mob(2, 'piglin_brute', 2.5), by_lava = makeBot([piglin], { cells: lake(4) });
    assert.equal(await skills.attackEntity(by_lava, piglin, false), false);
    assert.deepEqual(by_lava.log, []);
    assert.match(by_lava.output, /lava or fire within 4 blocks/);

    const safe = makeBot([piglin]);
    await skills.attackEntity(safe, piglin, false);
    assert.deepEqual(safe.log, ['piglin_brute'], safe.output);
});

test('the modes do not go for a magma cube beside lava: the bot steps back', async () => {
    const cube = mob(1, 'magma_cube', 2.5), bot = makeBot([cube], { cells: lake(4) });
    bot.lastDamageTime = Date.now();
    const plan = await round(bot);
    assert.deepEqual(bot.log, [], 'not a blow in passing either');
    assert.equal(plan?.owner, 'self_preservation', JSON.stringify(plan));
    assert.match(plan.message, /No fight by hand with the magma_cube here .*stepping back/);
    // and one that is not near and has not hurt it is left to the walk, which goes round
    const far = mob(2, 'wither_skeleton', 7.5), calm = makeBot([far], { cells: lake(9) });
    const none = await round(calm);
    assert.ok(!none || !/No fight by hand/.test(none.message));
});

test('in place of the fight: back to safe ground first, then walled off, then round', async () => {
    const calls = [];
    const ways = (back, can, walled) => ({
        stepBack: async () => { calls.push('back'); return back; }, canWall: () => can, wallOff: async () => { calls.push('wall'); return walled; },
    });
    assert.equal(await insteadOfMelee(ways(true, true, true)), 'back');
    assert.deepEqual(calls, ['back'], 'nothing is walled when there was ground to step back to');
    assert.equal(await insteadOfMelee(ways(false, true, true)), 'walled');
    assert.equal(await insteadOfMelee(ways(false, false, true)), 'round');
    assert.equal(await insteadOfMelee(ways(false, true, false)), 'round');
});

test('burning beside lava it moves away before it closes in and eats', async () => {
    const did = [];
    const order = await burntByLava({ away: async () => { did.push('away'); }, canClose: () => true, closeIn: async () => { did.push('close'); }, eat: async () => { did.push('eat'); } });
    assert.deepEqual(did, ['away', 'close', 'eat']);
    assert.deepEqual(order, ['away', 'closed', 'ate']);
    did.length = 0;
    await burntByLava({ away: async () => { did.push('away'); }, canClose: () => false, closeIn: async () => { did.push('close'); }, eat: async () => { did.push('eat'); } });
    assert.deepEqual(did, ['away', 'eat'], 'with nothing to close in with it still gets away first');
});

test('blazes are left as they were: at the spawner, beside lava, they may be struck', async () => {
    const blaze = mob(1, 'blaze', 2.5), bot = makeBot([blaze], { cells: lake(3) });
    assert.equal(noMeleeHere(bot, blaze), null);
    await skills.attackEntity(bot, blaze, false);
    assert.deepEqual(bot.log, ['blaze']);
});
