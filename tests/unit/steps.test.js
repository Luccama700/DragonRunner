// How fast the pathfinder gets over uneven ground, with the installed (patched) mineflayer-pathfinder on the real
// player physics, in land made up here. No server: turning is instant and nothing lags, so these are best cases.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { readFileSync } from 'fs';
import { EventEmitter } from 'events';
import { Vec3 } from 'vec3';

const require = createRequire(import.meta.url);
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const { Physics, PlayerState } = require('prismarine-physics');
const registry = require('prismarine-registry')('1.21.6');
const Block = require('prismarine-block')(registry);

before(() => assert.match(readFileSync(require.resolve('mineflayer-pathfinder'), 'utf8'), /runUpToStep/,
    'the installed mineflayer-pathfinder is without patches/mineflayer-pathfinder+2.4.5.patch as it is now: install it again'));

/** Walks from 0 to `far` along x, and to z, over land given as a function of place to block name, and watches the bot for `after` ticks more. */
async function walk(land, far, y = 64, z = 0, after = 0) {
    const bot = new EventEmitter();
    bot.setMaxListeners(100);
    Object.assign(bot, { registry, version: '1.21.6', majorVersion: '1.21', supportFeature: (f) => registry.supportFeature(f),
        entity: { position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false,
            isCollidedHorizontally: false, isCollidedVertically: false, yaw: 0, pitch: 0, effects: {}, attributes: {}, height: 1.8, width: 0.6 },
        game: { minY: -64, gameMode: 'survival' }, food: 20, oxygenLevel: 20, health: 20, inventory: { items: () => [], slots: [] },
        jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0, getEquipmentDestSlot: () => 0, lookAt: async () => {}, stopDigging() {},
        controlState: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false } });
    bot.entities = { 0: bot.entity };
    bot.blockAt = (pos) => {
        const at = pos.floored();
        const block = Block.fromStateId(registry.blocksByName[land(at.x, at.y, at.z)].defaultState, 0);
        block.position = at;
        return block;
    };
    bot.world = { getBlock: bot.blockAt, getBlockType: (pos) => bot.blockAt(pos).type };
    bot.physics = Physics(registry, bot.world);
    bot.setControlState = (key, on) => { bot.controlState[key] = on; };
    bot.getControlState = (key) => bot.controlState[key];
    bot.clearControlStates = () => { for (const key in bot.controlState) bot.controlState[key] = false; };
    bot.look = (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; };
    pathfinder(bot);
    let there = false, lava = 0, ticks = 0;
    bot.on('goal_reached', () => { there = true; });
    const movements = new Movements(bot);
    movements.canDig = false;
    bot.pathfinder.setMovements(movements);
    bot.pathfinder.setGoal(new goals.GoalBlock(far, y, z));
    for (; ticks < 3000 && !(there && after-- <= 0); ticks++) {
        const state = new PlayerState(bot, bot.controlState);
        bot.physics.simulatePlayer(state, bot.world);
        state.apply(bot);
        bot.emit('physicsTick');
        if (bot.entity.isInLava) lava++;
        if (ticks % 20 === 0) await new Promise(resolve => setImmediate(resolve));
    }
    return { there, lava, speed: far / ticks * 20 };
}

const ground = (height) => (x, y) => y < height(x) ? 'stone' : 'air';
const odd = (x, every) => ((Math.floor(x / every) % 2) + 2) % 2;

for (const [what, land, far, y, least] of [ // blocks a second before nodes run past counted and steps were jumped early
    ['level ground', ground(() => 64), 120, 64, 6.8], // 6.9
    ['a block up or down every 4', ground(x => 64 + odd(x, 4)), 120, 64, 5], // 3.6
    ['a block up every 8', ground(x => 64 + Math.floor(Math.max(0, x) / 8)), 120, 79, 6], // 4.8
    ['a block down every 8', ground(x => 64 - Math.floor(Math.max(0, x) / 8)), 120, 49, 5], // 3.6
]) {
    test(`the way over ${what} is run at ${least} blocks a second or more`, async () => {
        const walked = await walk(land, far, y);
        assert.ok(walked.there, 'it did not get there');
        assert.ok(walked.speed >= least, `it went ${walked.speed.toFixed(2)} blocks a second`);
    });
}

test('steps beside, before and over lava are taken without touching it', async () => {
    const lands = {
        'a way one block wide, up and down': [(x, y, z) => z === 0 && y < 64 + odd(x, 6) ? 'stone' : y < 62 ? 'lava' : 'air', 96],
        'a step with a lava gap right behind it': [(x, y) => { const k = ((x % 12) + 12) % 12; return k === 8 ? (y < 64 ? 'lava' : 'air') : y < 64 + (k === 7 ? 1 : 0) ? 'stone' : 'air'; }, 97],
        'a lava gap right before a step': [(x, y) => { const k = ((x % 12) + 12) % 12; return k === 6 ? (y < 64 ? 'lava' : 'air') : y < 64 + (k > 6 && k < 11 ? 1 : 0) ? 'stone' : 'air'; }, 97],
        'a step with a bend behind it, on a narrow way': [(x, y, z) => { const k = Math.floor(x / 6); return (z === odd(x, 6) || (x === k * 6 && z >= 0 && z <= 1)) && y < 64 + odd(x, 6) ? 'stone' : y < 62 ? 'lava' : 'air'; }, 96],
    };
    for (const [what, [land, far]] of Object.entries(lands)) {
        const walked = await walk(land, far);
        assert.ok(walked.there, `${what}: it did not get there`);
        assert.equal(walked.lava, 0, `${what}: ${walked.lava} ticks in lava`);
    }
});

/** A way one or two blocks wide over lava, that turns and goes up and down at random and ends at once. The same for the same seed. */
function windingWay(seed) {
    let state = seed * 7919 + 1;
    const random = () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let i = 0; i < 10; i++) random();
    const tops = new Map();
    let x = 0, z = 0, y = 64, turn = 0;
    const put = () => { for (let w = 0; w <= seed % 2; w++) if (!tops.has(`${x},${z + w}`)) tops.set(`${x},${z + w}`, y); };
    for (x = -2; x < 2; x++) put();
    put();
    for (let left = 8 + Math.floor(random() * 25); left > 0; left--) {
        if (random() < 0.2) turn = turn !== 0 ? 0 : random() < 0.5 ? 1 : -1;
        if (turn === 0) x++; else z += turn;
        const height = random();
        if (height < 0.25) y++; else if (height < 0.45 && y > 60) y--;
        y = tops.get(`${x},${z}`) ?? y;
        put();
    }
    return { land: (at_x, at_y, at_z) => at_y < (tops.get(`${at_x},${at_z}`) ?? -99) ? 'stone' : at_y < 56 ? 'lava' : 'air', x, y: tops.get(`${x},${z}`), z };
}

test('narrow ways that wind up and down over lava are walked without falling off', async () => {
    // the first five are ones it ran off when it jumped at a step early while it still turned, with nothing behind the
    // step, or took a node for passed while it was in the air
    for (const seed of [14, 92, 162, 245, 259, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
        const way = windingWay(seed);
        const walked = await walk(way.land, way.x, way.y, way.z, 30);
        assert.ok(walked.there, `way ${seed}: it did not get there`);
        assert.equal(walked.lava, 0, `way ${seed}: it fell into the lava`);
    }
});
