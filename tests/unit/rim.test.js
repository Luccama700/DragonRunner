// The stop before a rim (src/agent/library/rim.js), with the pathfinder itself and the game's physics over made-up land.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { guardRims } from '../../src/agent/library/rim.js';

const require = createRequire(import.meta.url);
const registry = require('prismarine-registry')('1.21.6'), Block = require('prismarine-block')(registry);
const { Physics, PlayerState } = require('prismarine-physics');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');

/**
 * Walks from 0.5, 64, 0.5 to a goal over land given as a function of place to block name.
 * @param {(tick: object) => boolean} replan - asked in each tick in the air: true takes its goal away for 12 ticks, as a walk
 *   does that ends and is begun again with a search in between. The pathfinder then lets go of all keys.
 */
async function walk(land, goal, { replan = () => false, brake = true, dimension = 'the_nether', most = 400 } = {}) {
    const bot = new EventEmitter();
    bot.setMaxListeners(100);
    Object.assign(bot, { registry, version: '1.21.6', majorVersion: '1.21', supportFeature: (f) => registry.supportFeature(f),
        entity: { position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false,
            isCollidedHorizontally: false, isCollidedVertically: false, yaw: 0, pitch: 0, effects: {}, attributes: {}, height: 1.8, width: 0.6 },
        game: { minY: 0, gameMode: 'survival', dimension }, food: 20, oxygenLevel: 20, health: 20, inventory: { items: () => [], slots: [] },
        jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0, getEquipmentDestSlot: () => 0, lookAt: async () => {}, stopDigging() {},
        controlState: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false } });
    bot.entities = { 0: bot.entity };
    const make = (at) => { const block = Block.fromStateId(registry.blocksByName[land(at.x, at.y, at.z)].defaultState, 0); block.position = at; return block; };
    bot.blockAt = (pos) => make(pos.floored());
    bot.world = Object.assign(new EventEmitter(), { getBlock: bot.blockAt, getBlockType: (pos) => bot.blockAt(pos).type });
    bot.physics = Physics(registry, bot.world);
    bot.setControlState = (key, on) => { bot.controlState[key] = on; };
    bot.getControlState = (key) => bot.controlState[key];
    bot.clearControlStates = () => { for (const key in bot.controlState) bot.controlState[key] = false; };
    bot.look = (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; };
    pathfinder(bot);
    if (brake) guardRims(bot);
    let again = -1, there = false, replans = 0, airborne = 0, ticks = 0, lowest = 64;
    bot.on('goal_reached', () => { there = true; });
    const movements = new Movements(bot);
    movements.canDig = false;
    bot.pathfinder.setMovements(movements);
    bot.pathfinder.setGoal(goal);
    for (; ticks < most && !there && bot.entity.position.y > 50; ticks++) {
        const state = new PlayerState(bot, bot.controlState);
        bot.physics.simulatePlayer(state, bot.world);
        state.apply(bot);
        bot.emit('physicsTick');
        const p = bot.entity.position;
        lowest = Math.min(lowest, p.y);
        airborne = bot.entity.onGround ? 0 : airborne + 1;
        if (airborne && again < ticks && replan({ airborne, p, v: bot.entity.velocity })) { replans++; bot.pathfinder.setGoal(null); again = ticks + 12; }
        if (ticks === again) bot.pathfinder.setGoal(goal);
        if (ticks % 5 === 0) await new Promise(resolve => setImmediate(resolve));
    }
    return { there, replans, fell: bot.entity.position.y <= 50 || lowest < 60, end: bot.entity.position, brakes: bot.rim_guard?.times ?? 0, ticks };
}


/** A body in the air with the speed it has and no key held, until it lands: over land as above. Physics alone, no pathfinder. */
function flight(land, from, speed, brake, dimension = 'the_nether', before = () => {}) {
    const bot = new EventEmitter(), make = (at) => { const block = Block.fromStateId(registry.blocksByName[land(at.x, at.y, at.z)].defaultState, 0); block.position = at; return block; };
    Object.assign(bot, { _client: new EventEmitter(), registry, version: '1.21.6', inventory: { slots: [] }, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0, game: { gameMode: 'survival', dimension },
        entity: { id: 7, position: from.clone(), velocity: speed.clone(), onGround: false, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: false,
            yaw: 0, pitch: 0, effects: {}, attributes: {}, height: 1.8, width: 0.6 }, blockAt: (pos) => make(pos.floored()),
        controlState: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false } });
    bot.setControlState = (key, on) => { bot.controlState[key] = on; };
    const world = { getBlock: bot.blockAt }, physics = Physics(registry, world);
    if (brake) guardRims(bot);
    before(bot);
    bot.emit('physicsTick');
    for (let i = 0; i < 80 && !bot.entity.onGround && bot.entity.position.y > 45; i++) { physics.simulatePlayer(new PlayerState(bot, bot.controlState), world).apply(bot); bot.emit('physicsTick'); }
    return { fell: bot.entity.position.y < 60, times: bot.rim_guard?.times ?? 0, z: bot.entity.position.z };
}
// the place one fell from: up a step at a run, the keys gone in the air, and behind the step a drop to the lava
const place = (x, y, z) => x === 0 && z === 0 && y <= 62 || x === 0 && z === -1 && y <= 63 ? 'netherrack' : y <= 31 ? 'lava' : 'air';

test('the keys gone in the middle of a jump up a step at a rim: it went over the rim, and with the brake it lands on the step', () => {
    const jump = [new Vec3(0.5, 64.9, -0.3), new Vec3(0, 0.2, -0.25)];
    assert.equal(flight(place, ...jump, false).fell, true, 'this place does not show the fault');
    const now = flight(place, ...jump, true);
    assert.equal(now.fell, false);
    assert.ok(now.times >= 1 && now.z > -1.3 && now.z < 0.3, `stands at ${now.z}`);
});

test('no brake where the flight comes down well by itself, also over a gap, and none in the End', () => {
    const long_step = (x, y, z) => x === 0 && z <= 0 && y <= 63 ? 'netherrack' : y <= 31 ? 'lava' : 'air';
    assert.equal(flight(long_step, new Vec3(0.5, 65, 0.2), new Vec3(0, 0.05, -0.2), true).times, 0);
    const gap = (x, y, z) => x === 0 && (z >= 0 || z <= -2) && y <= 63 ? 'netherrack' : y <= 31 ? 'lava' : 'air';
    const over = flight(gap, new Vec3(0.5, 65.1, 0.1), new Vec3(0, 0.2, -0.3), true);
    assert.deepEqual([over.fell, over.times], [false, 0], 'the gap is flown over');
    // along the face of a block it touches, down onto the middle of its own: what is only touched is in nobody's way
    const beside = (x, y, z) => z === 0 && (x === 0 && y <= 63 || x === 1 && y <= 65) ? 'netherrack' : y <= 31 ? 'lava' : 'air';
    const along = flight(beside, new Vec3(0.7, 64.75, 0.56), new Vec3(0, 0.248, -0.0375), true);
    assert.deepEqual([along.fell, along.times], [false, 0], 'beside a wall');
    assert.equal(flight(place, new Vec3(0.5, 64.9, -0.3), new Vec3(0, 0.2, -0.25), true, 'the_end').times, 0);
});

test('who was pushed by the server is left to fly: a blow, an explosion, a speed given, in this flight or the second before it', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1e6 });
    const jump = [new Vec3(0.5, 64.9, -0.3), new Vec3(0, 0.2, -0.25)], velocity = { x: 0, y: 0, z: 0 };
    const fly = (before) => { const { fell, times } = flight(place, ...jump, true, 'the_nether', before); return [fell, times]; };
    // so many ticks of 50 ms on the ground or in the air, with nothing else going on
    const ticks = (bot, count, onGround) => {
        const { entity } = bot, speed = entity.velocity;
        entity.velocity = new Vec3(0, 0, 0);
        entity.onGround = onGround;
        for (let i = 0; i < count; i++) { t.mock.timers.tick(50); bot.emit('physicsTick'); }
        entity.velocity = speed;
        entity.onGround = false;
    };
    const left = [true, 0], stopped = [false, 1];
    assert.deepEqual(fly(() => {}), stopped);
    for (const [name, packet] of [['entity_velocity', { entityId: 7, velocity }], ['damage_event', { entityId: 7 }], ['sync_entity_position', { entityId: 7 }],
        ['explosion', { playerKnockback: { x: 0, y: 0.1, z: -0.2 } }], ['explosion', { playerMotionX: 0, playerMotionY: 0.1, playerMotionZ: 0 }], ['position', {}]]) {
        assert.deepEqual(fly((bot) => bot._client.emit(name, packet)), left, `${name} in the air`);
        assert.deepEqual(fly((bot) => { bot._client.emit(name, packet); ticks(bot, 10, true); }), left, `${name} half a second before the jump`);
        assert.deepEqual(fly((bot) => { bot._client.emit(name, packet); ticks(bot, 40, false); }), left, `${name} two seconds ago in this very flight`);
        assert.deepEqual(fly((bot) => { bot._client.emit(name, packet); ticks(bot, 5, true); ticks(bot, 40, false); }), left, `${name} just before a long flight`);
        assert.deepEqual(fly((bot) => { bot._client.emit(name, packet); ticks(bot, 25, true); }), stopped, `${name} long before the jump`);
    }
    // ticks made up for after a lag are no second
    assert.deepEqual(fly((bot) => { bot._client.emit('damage_event', { entityId: 7 }); bot.entity.onGround = true; for (let i = 0; i < 30; i++) bot.emit('physicsTick'); bot.entity.onGround = false; }), left);
    // hurt just before the watch began
    for (const [ago, pushed] of [[500, true], [5000, false]]) {
        const bot = Object.assign(new EventEmitter(), { lastDamageTime: Date.now() - ago });
        guardRims(bot);
        assert.equal(bot.rim_guard.pushed, pushed);
    }
    // what befalls others, or an explosion that does not reach it
    assert.deepEqual(fly((bot) => { bot._client.emit('entity_velocity', { entityId: 8, velocity }); bot._client.emit('damage_event', { entityId: 8 }); bot._client.emit('explosion', {}); }), stopped);
});

test('the key for backing up left down on a walk: it stops at the edge crouched, and in the air the key is let go', () => {
    const ledge = (x, y, z) => z <= 0 && y <= 63 ? 'netherrack' : y <= 40 ? 'lava' : 'air';
    // yaw 0 looks along -z: backing up goes along +z, over the edge at z 1
    const back = (brake, { land = ledge, dimension = 'the_nether', walks = true, z = 0.2, onGround = true, y = 64 } = {}) => {
        const bot = new EventEmitter(), make = (at) => { const block = Block.fromStateId(registry.blocksByName[land(at.x, at.y, at.z)].defaultState, 0); block.position = at; return block; };
        Object.assign(bot, { registry, version: '1.21.6', inventory: { slots: [] }, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0, game: { gameMode: 'survival', dimension }, pathfinder: { isMoving: () => walks },
            entity: { position: new Vec3(0.5, y, z), velocity: new Vec3(0, -0.0784, 0), onGround, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: false,
                yaw: 0, pitch: 0, effects: {}, attributes: {}, height: 1.8, width: 0.6 }, blockAt: (pos) => make(pos.floored()),
            controlState: { forward: false, back: true, left: false, right: false, jump: false, sprint: false, sneak: false } });
        bot.setControlState = (key, on) => { bot.controlState[key] = on; };
        const world = { getBlock: bot.blockAt }, physics = Physics(registry, world);
        if (brake) guardRims(bot);
        let crouched = 0;
        for (let i = 0; i < 60 && bot.entity.position.y > 45; i++) { physics.simulatePlayer(new PlayerState(bot, bot.controlState), world).apply(bot); bot.emit('physicsTick'); if (bot.controlState.sneak) crouched++; }
        return { fell: bot.entity.position.y < 60, crouched, bot, z: bot.entity.position.z };
    };
    assert.equal(back(false).fell, true, 'this does not show the fault');
    const now = back(true);
    assert.equal(now.fell, false);
    assert.ok(now.z > 1 && now.z < 1.31, `leans out to build, at ${now.z}`);
    // the walk goes on: the crouch goes with the key, once there is ground behind it
    now.bot.controlState.back = false;
    now.bot.entity.position.z = 0.4;
    now.bot.emit('physicsTick');
    assert.equal(now.bot.controlState.sneak, false);
    assert.equal(back(true, { z: 1.9, onGround: false }).bot.controlState.back, false, 'in the air');
    assert.equal(back(true, { land: (x, y) => y <= 63 ? 'netherrack' : 'air' }).crouched, 0, 'on level ground');
    assert.equal(back(true, { land: (x, y, z) => y <= (z <= 0 ? 63 : 61) ? 'netherrack' : 'air' }).crouched, 0, 'two down is no edge');
    assert.equal(back(true, { walks: false }).crouched, 0, 'a fight that backs off has its own rules');
    assert.equal(back(true, { dimension: 'the_end' }).crouched, 0, 'nothing in the End');
});

/** Nine steps up with nothing beside them, and turns: straight on is the rim. */
function stairs(along) {
    const cells = [[0, 63, 0]];
    for (let i = 0, x = 0, z = 0; i < 9; i++) { if (along(i)) z--; else x++; cells.push([x, 64 + i, z]); }
    const top = cells.at(-1);
    return [(a, b, c) => cells.some(([x, y, z]) => a === x && c === z && b <= y && b > y - 2) ? 'netherrack' : b <= 40 ? 'lava' : 'air', new goals.GoalBlock(top[0], top[1] + 1, top[2])];
}

test('walks up steps over lava whose goal is taken away in the air: some fell, with the brake none', async () => {
    const fell = { false: 0, true: 0 };
    for (const along of [(i) => i % 2 === 0, (i) => i % 4 !== 3]) for (const brake of [false, true]) for (let tick = 1; tick <= 12; tick++) for (let each = 1; each <= 4; each++) {
        const [land, goal] = stairs(along);
        let count = 0;
        if ((await walk(land, goal, { brake, replan: ({ airborne }) => airborne === tick && ++count % each === 0 })).fell) fell[brake]++;
    }
    assert.ok(fell.false > 0, 'these steps do not show the fault');
    assert.equal(fell.true, 0);
});

test('a jump over a gap whose goal is taken away in the air fares no worse', async () => {
    const gaps = (x, y, z) => z === 0 && y <= 63 && y > 60 && x % 3 !== 2 ? 'netherrack' : y <= 40 ? 'lava' : 'air', fell = { false: 0, true: 0 };
    for (const brake of [false, true]) for (let tick = 1; tick <= 12; tick++) for (let each = 1; each <= 3; each++) {
        let count = 0;
        if ((await walk(gaps, new goals.GoalBlock(24, 64, 0), { brake, replan: ({ airborne }) => airborne === tick && ++count % each === 0 })).fell) fell[brake]++;
    }
    assert.ok(fell.true <= fell.false, JSON.stringify(fell));
});

test('on ordinary walks with jumps, gaps and drops the brake never steps in', async () => {
    const [land, goal] = stairs((i) => i % 2 === 0);
    const gaps = (x, y, z) => z === 0 && y <= 63 && y > 60 && x % 3 !== 2 ? 'netherrack' : y <= 40 ? 'lava' : 'air';
    const down = (x, y, z) => z === 0 && x >= 0 && y <= 63 - 3 * Math.floor(x / 4) && y > 40 ? 'netherrack' : y <= 40 ? 'lava' : 'air';
    for (const [on, to] of [[land, goal], [gaps, new goals.GoalBlock(24, 64, 0)], [down, new goals.GoalBlock(9, 58, 0)]]) {
        const { there, brakes } = await walk(on, to);
        assert.equal(there, true);
        assert.equal(brakes, 0);
    }
});
