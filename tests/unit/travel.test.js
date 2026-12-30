// Long ways over land (src/agent/library/travel.js) and over water (boat.js), on small made-up worlds.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import { Vec3 } from 'vec3';
import { LegGoal, buried, walkFar } from '../../src/agent/library/travel.js';
import { launchCell, waterTop, waterWay, watchSeat } from '../../src/agent/library/boat.js';

const require = createRequire(import.meta.url);
const VERSION = '1.21.6';
const registry = require('prismarine-registry')(VERSION), Block = require('prismarine-block')(registry);
const { Physics, PlayerState } = require('prismarine-physics');
const { pathfinder } = require('mineflayer-pathfinder');

/** A bot in a world given by a function to block names, that sees `view` blocks far. tick() is one of the game's. */
function makeBot(nameAt, start, { view = 80, items = [] } = {}) {
    const bot = new EventEmitter();
    bot.setMaxListeners(50);
    const seen = (p) => Math.abs(p.x - bot.entity.position.x) <= view && Math.abs(p.z - bot.entity.position.z) <= view;
    Object.assign(bot, {
        username: 'test', registry, version: VERSION, majorVersion: '1.21', supportFeature: f => registry.supportFeature(f), output: '', interrupt_code: false, dug: 0,
        game: { minY: -64, height: 384, gameMode: 'survival', dimension: 'overworld' }, food: 20, health: 20, oxygenLevel: 20, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
        entity: { position: start.clone(), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false,
            isCollidedVertically: false, yaw: 0, pitch: 0, effects: {}, attributes: {}, height: 1.8, width: 0.6 },
        entities: {}, inventory: { items: () => items, slots: [] }, controlState: Object.fromEntries(['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'].map(k => [k, false])),
        blockAt: (at) => { const p = at.floored(); if (!seen(p)) return null; const b = Block.fromStateId(registry.blocksByName[nameAt(p.x, p.y, p.z)].defaultState, 0); b.position = p; return b; },
        getEquipmentDestSlot: () => 0, stopDigging() {}, look: async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; }, lookAt: async () => {}, equip: async () => {},
        dig: async () => { bot.dug++; throw new Error('nothing is dug here'); },
        setControlState: (k, v) => { bot.controlState[k] = v; }, getControlState: k => bot.controlState[k], clearControlStates: () => { for (const k in bot.controlState) bot.controlState[k] = false; },
    });
    bot.world = { getBlock: bot.blockAt, getBlockType: (p) => seen(p) ? registry.blocksByName[nameAt(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))].id : 0, getColumnAt: (p) => seen(p) ? {} : null };
    const physics = bot.physics = Physics(registry, bot.world);
    pathfinder(bot);
    bot.tick = () => { const state = new PlayerState(bot, bot.controlState); physics.simulatePlayer(state, bot.world); state.apply(bot); bot.emit('physicsTick'); };
    return bot;
}

test('a leg ends on a ring round the goal, and knows the one after it', () => {
    const next = (ring) => ring > 32 ? new LegGoal(500, 0, Math.max(32, ring - 40), next) : null;
    const leg = new LegGoal(500, 0, 80, next);
    assert.equal(leg.isEnd({ x: 419, z: 0 }), false);
    assert.equal(leg.isEnd({ x: 420, z: 0 }), true);
    assert.equal(leg.heuristic({ x: 425, z: 0 }), 0);
    assert.equal(leg.following().ring, 40);
    assert.equal(leg.following().following().ring, 32);
    assert.equal(leg.following().following().following(), null);
});

test('it walks far beyond what is loaded, round a hill it could dig through, without a stop and without a dig', async () => {
    // a ridge of rock across the way with a gap to one side, and a pickaxe that would go through it
    const land = (x, y, z) => y < 64 || (x >= 60 && x <= 66 && z < 14 && z > -60 && y < 72) ? 'stone' : 'air';
    const items = [{ name: 'iron_pickaxe', type: registry.itemsByName.iron_pickaxe.id, count: 1, maxDurability: 250, durabilityUsed: 0, slot: 36 }];
    const bot = makeBot(land, new Vec3(0.5, 64, 0.5), { items });
    let ticks = 0, still = 0;
    const timer = setInterval(() => {
        // four times the speed of the game
        for (let i = 0; i < 4; i++, ticks++) { const was = bot.entity.position.clone(); bot.tick(); if (ticks > 20 && bot.entity.position.distanceTo(was) < 0.02) still++; }
    }, 50);
    try {
        assert.equal(await walkFar(bot, 240, 0, { stop_within: 32 }), true);
    } finally { clearInterval(timer); }
    assert.ok(Math.hypot(bot.entity.position.x - 240, bot.entity.position.z) <= 33);
    assert.equal(bot.dug, 0);
    assert.ok(still < 60, `it stood for ${still} of ${ticks} ticks`);
    assert.equal(bot.pathfinder.hopOverLand, false, 'the jumps over land are left on');
});

test('a stop by the way: the leg ends on the ground, the errand is run once, and the walk goes on to the end', async () => {
    const walk = async (errand) => {
        const bot = makeBot((x, y) => y < 64 ? 'stone' : 'air', new Vec3(0.5, 64, 0.5));
        let ticks = 0;
        const timer = setInterval(() => { for (let i = 0; i < 4; i++, ticks++) bot.tick(); }, 50);
        try { assert.equal(await walkFar(bot, 200, 0, { stop_within: 32, ...(errand ? { errand: errand(bot) } : {}) }), true); } finally { clearInterval(timer); }
        assert.ok(Math.hypot(bot.entity.position.x - 200, bot.entity.position.z) <= 33);
        assert.equal(bot.pathfinder.hopOverLand, false);
        return ticks;
    };
    const runs = [], never = [];
    await walk((bot) => ({ due: () => !runs.length && bot.entity.position.x > 60, run: async () => { runs.push({ x: bot.entity.position.x, ground: bot.entity.onGround, hop: bot.pathfinder.hopOverLand }); } }));
    assert.equal(runs.length, 1);
    assert.ok(runs[0].x > 60 && runs[0].x < 110 && runs[0].ground && runs[0].hop === false, JSON.stringify(runs));
    // and without one, or with one that is never due, it is the walk it was
    const bare = await walk(), idle = await walk(() => ({ due: () => false, run: async () => never.push(1) }));
    assert.equal(never.length, 0);
    assert.ok(Math.abs(bare - idle) <= Math.max(bare, idle) * 0.2, `${bare} and ${idle} ticks`);
});

test('an interrupt ends a long walk', async () => {
    const bot = makeBot((x, y) => y < 64 ? 'stone' : 'air', new Vec3(0.5, 64, 0.5));
    const timer = setInterval(() => bot.tick(), 50);
    setTimeout(() => { bot.interrupt_code = true; bot.pathfinder.stop(); }, 500);
    try { await assert.rejects(walkFar(bot, 1000, 0)); } finally { clearInterval(timer); }
});

test('a hill over the bot counts as under the ground, the roof of a house does not', () => {
    const under = (roof) => makeBot((x, y) => y < 64 || (y >= 67 && y < 67 + roof) ? 'stone' : 'air', new Vec3(0.5, 64, 0.5));
    assert.equal(buried(under(1)), false);
    assert.equal(buried(under(8)), true);
});

/** A sea with its top block at y 62, and an island in the way. */
const sea = (x, y, z) => y < 50 ? 'stone' : (x < 0 || (x >= 40 && x <= 50 && z > -12 && z < 60)) && y < 64 ? 'dirt' : y <= 62 ? 'water' : 'air';

test('the way for a boat keeps a block off the shore and goes round an island', async () => {
    const bot = makeBot(sea, new Vec3(-0.5, 64, 0.5), { view: 100 });
    assert.equal(waterTop(bot, 5, 64, 0), 62);
    assert.equal(waterTop(bot, -5, 64, 0), null);
    const cell = launchCell(bot);
    assert.ok(cell && cell.x >= 1 && cell.y === 62, `launched at ${cell}`);
    const { path, won, edge } = await waterWay(bot, cell, 500, 0, 3000);
    assert.ok(won > 80, `only ${won} blocks nearer`);
    assert.equal(edge, true); // the sea goes on where nothing is loaded
    for (const p of path) for (const dx of [-1, 0, 1]) for (const dz of [-1, 0, 1])
        assert.equal(sea(Math.floor(p.x) + dx, 63, Math.floor(p.z) + dz), 'air', `the boat touches land at ${p}`);
});

test('out of the boat the bot no longer counts as in it, though the server only names who is left', () => {
    const me = { id: 7 }, boat = { id: 9, passengers: [me] };
    me.vehicle = boat;
    const bot = Object.assign(new EventEmitter(), { entity: me, vehicle: boat, _client: new EventEmitter() });
    const end = watchSeat(bot, boat);
    bot._client.emit('set_passengers', { entityId: 9, passengers: [7] });
    assert.equal(bot.vehicle, boat);
    bot._client.emit('set_passengers', { entityId: 9, passengers: [] });
    assert.equal(bot.vehicle, null);
    assert.deepEqual(boat.passengers, []);
    end();
    assert.equal(bot._client.listenerCount('set_passengers'), 0);
});
