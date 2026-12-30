// The jump over a gap (src/agent/library/jump.js): which jumps there are, over made-up land.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { findJumpIn, findJump } from '../../src/agent/library/jump.js';

/** Land from a function of place to block name; the bot stands at 0, 64, 0 on a floor at y 63. */
const world = (land) => (x, y, z) => { const name = land(x, y, z); return name === null ? null : { name, boundingBox: /^(air|lava|fire)$/.test(name) ? 'empty' : 'block' }; };
/** A floor at y 63 from x -5 to 0, then a gap of `gap` blocks, then `ground` at y 63 - drop for 3 blocks; `deep` fills under the gap at y 50. */
const ledge = (gap, { drop = 0, ground = 'netherrack', deep = 'air', roof = false } = {}) => world((x, y, z) => {
    if (roof && y === 66) return 'netherrack';
    if (y === 50) return deep;
    if (z !== 0) return 'air';
    if (y === 63 && x >= -5 && x <= 0) return 'netherrack';
    if (y === 63 - drop && x > gap && x <= gap + 3) return ground;
    return 'air';
});
const feet = [0, 64, 0];

test('a gap of 1, 2 or 3 is jumped, with a run-up of 0, 1 and 2; a gap of 4 is not', () => {
    for (const [gap, runup] of [[1, 0], [2, 1], [3, 2]]) {
        const jump = findJumpIn(ledge(gap), feet);
        assert.deepEqual(jump && [jump.to, jump.gap, jump.drop, jump.runup, jump.hop, jump.dir], [[gap + 1, 64, 0], gap, 0, runup, true, [1, 0]]);
    }
    assert.equal(findJumpIn(ledge(4), feet), null);
});

test('down at most 3, and soul sand is ground', () => {
    const jump = findJumpIn(ledge(2, { drop: 3, ground: 'soul_sand' }), feet);
    assert.deepEqual(jump && [jump.to, jump.drop], [[3, 61, 0], 3]);
    assert.equal(findJumpIn(ledge(2, { drop: 4 }), feet), null);
});

test('a step off a ledge with no gap is given without a hop', () => {
    const jump = findJumpIn(ledge(0, { drop: 2 }), feet);
    assert.deepEqual(jump && [jump.to, jump.gap, jump.hop, jump.runup], [[1, 62, 0], 0, false, 0]);
});

test('no landing with lava in it or beside it; lava far under the gap is said', () => {
    const lava_by = ledge(2);
    const at = (x, y, z) => (x === 3 && y === 63 && z === 1) ? { name: 'lava', boundingBox: 'empty' } : lava_by(x, y, z);
    assert.equal(findJumpIn(at, feet), null);
    assert.equal(findJumpIn(ledge(2, { deep: 'lava' }), feet)?.under, 'lava');
});

test('only onto ground it has seen', () => {
    assert.equal(findJumpIn(ledge(2), feet, { known: (x) => x < 2 }), null);
    assert.ok(findJumpIn(ledge(2), feet, { known: () => true }));
});

test('no ground behind for the run-up, or a low roof: no jump', () => {
    const short = ledge(3), at = (x, y, z) => (x < 0 ? { name: 'air', boundingBox: 'empty' } : short(x, y, z));
    assert.equal(findJumpIn(at, feet), null);
    assert.equal(findJumpIn(ledge(2, { roof: true }), feet), null);
});

test('only toward the goal, and only to the side of the next step', () => {
    assert.ok(findJumpIn(ledge(2), feet, { goal: { x: 10, y: 64, z: 0 } }));
    assert.equal(findJumpIn(ledge(2), feet, { goal: { x: -10, y: 64, z: 0 } }), null);
    assert.ok(findJumpIn(ledge(2), feet, { goal: { heuristic: (n) => Math.abs(10 - n.x) } }));
    assert.ok(findJumpIn(ledge(2), feet, { toward: [1, 64, 0] }));
    assert.equal(findJumpIn(ledge(2), feet, { toward: [0, 64, 1] }), null);
    assert.equal(findJumpIn(ledge(2), feet, { toward: [1, 65, 0] }), null);
});

test('findJump: none with a mob that strikes within 8 blocks, none in the air', () => {
    const at = ledge(2), entity = { position: new Vec3(0.5, 64, 0.5), onGround: true };
    const bot = { entity, entities: { 1: entity } };
    assert.ok(findJump(bot, null, { blockAt: at, known: () => true }));
    bot.entities[2] = { position: new Vec3(-4.5, 64, 0.5), name: 'wither_skeleton', type: 'hostile' };
    assert.equal(findJump(bot, null, { blockAt: at, known: () => true }), null);
    bot.entities[2].position = new Vec3(-20, 64, 0.5);
    assert.ok(findJump(bot, null, { blockAt: at, known: () => true }));
    entity.onGround = false;
    assert.equal(findJump(bot, null, { blockAt: at, known: () => true }), null);
});

// ---- doJump with the game's physics ----
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { doJump } from '../../src/agent/library/jump.js';
import { guardRims } from '../../src/agent/library/rim.js';
const require = createRequire(import.meta.url);
const registry = require('prismarine-registry')('1.21.6'), Block = require('prismarine-block')(registry);
const { Physics, PlayerState } = require('prismarine-physics');

const TICK_MS = 50; // one tick of the physics is so long on doJump's clock, as in the game
/**
 * A bot at 0.3, 64, 0.62 over land of block names. No clock of the machine is in it: `clock` is handed to doJump and counts ticks of
 * the physics, and run(promise) makes one tick after another, each when all that the last one woke has run, until the promise ends.
 */
function body(land, at = new Vec3(0.3, 64, 0.62)) {
    const bot = new EventEmitter();
    Object.assign(bot, { registry, version: '1.21.6', majorVersion: '1.21', supportFeature: (f) => registry.supportFeature(f),
        entity: { position: at, velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false,
            isCollidedHorizontally: false, isCollidedVertically: false, yaw: 0, pitch: 0, effects: {}, attributes: {}, height: 1.8, width: 0.6 },
        game: { minY: 0, gameMode: 'survival', dimension: 'the_nether' }, food: 20, inventory: { items: () => [], slots: [] },
        jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0, getEquipmentDestSlot: () => 0,
        controlState: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false } });
    bot.entities = { 0: bot.entity };
    const make = (p) => { const block = Block.fromStateId(registry.blocksByName[land(p.x, p.y, p.z)].defaultState, 0); block.position = p; return block; };
    bot.blockAt = (pos) => make(pos.floored());
    bot.world = Object.assign(new EventEmitter(), { getBlock: bot.blockAt, getBlockType: (pos) => bot.blockAt(pos).type });
    bot.physics = Physics(registry, bot.world);
    bot.setControlState = (key, on) => { bot.controlState[key] = on; };
    bot.clearControlStates = () => { for (const key in bot.controlState) bot.controlState[key] = false; };
    bot.lookAt = async (p) => { const d = p.minus(bot.entity.position); bot.entity.yaw = Math.atan2(-d.x, -d.z); };
    guardRims(bot); // as on every walk: it stops a body in the air that holds no key and would not land well
    let lowest = 64, time = 0, waiting = [];
    const later = (fn, ms) => { const one = { at: time + ms, fn }; waiting.push(one); return one; };
    const clock = { now: () => time, wait: (ms) => new Promise(resolve => later(resolve, ms)), after: (fn, ms) => { const one = later(fn, ms); return () => { one.fn = null; }; } };
    const tick = () => {
        const state = new PlayerState(bot, bot.controlState);
        bot.physics.simulatePlayer(state, bot.world);
        state.apply(bot);
        lowest = Math.min(lowest, bot.entity.position.y);
        bot.emit('physicsTick');
        time += TICK_MS;
        const due = waiting.filter(one => one.at <= time);
        waiting = waiting.filter(one => one.at > time);
        for (const one of due) one.fn?.();
    };
    const run = async (promise) => {
        let over = false;
        promise.then(() => { over = true; }, () => { over = true; });
        for (let ticks = 0; !over; ticks++) {
            assert.ok(ticks < 2000, 'doJump did not end in 2000 ticks');
            tick();
            await new Promise(resolve => setImmediate(resolve));
        }
        return promise;
    };
    return { bot, clock, run, lowest: () => lowest };
}
/** As ledge above, in the game's blocks, and with a landing `wide` blocks long. */
const course = (gap, drop = 0, wide = 1, ground = 'netherrack') => (x, y, z) =>
    z === 0 && ((y === 63 && x >= -5 && x <= 0) || (y === 63 - drop && x > gap && x <= gap + wide)) ? (x > 0 ? ground : 'netherrack') : 'air';

for (const [gap, drop, wide, ground] of [[1, 0, 1], [2, 0, 1], [3, 0, 1], [3, 0, 3], [1, 2, 1], [2, 3, 1], [3, 3, 1], [0, 2, 1], [0, 3, 1], [3, 0, 1, 'soul_sand'], [2, 1, 1, 'soul_sand']]) {
    test(`doJump lands: a gap of ${gap}, down ${drop}, a landing ${wide} long${ground ? ' of ' + ground : ''}`, async () => {
        const land = course(gap, drop, wide, ground), { bot, clock, run, lowest: low } = body(land);
        const at = (x, y, z) => { const b = bot.blockAt(new Vec3(x, y, z)); return { name: b.name, boundingBox: b.boundingBox }; };
        const jump = findJump(bot, null, { blockAt: at, known: () => true, foe: false });
        assert.deepEqual(jump?.to, [gap + 1, 64 - drop, 0]);
        const landed = await run(doJump(bot, jump, { clock }));
        const lowest = low();
        assert.equal(landed, true, `it stands at ${bot.entity.position}`);
        assert.ok(lowest > 63 - drop - 0.2, `lowest ${lowest}`);
        assert.equal(bot.jumping_gap, false);
    });
}
