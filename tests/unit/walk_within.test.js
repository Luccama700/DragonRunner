// Walks that end (src/agent/library/walk_within.js), and the two of the throws of the eyes that use it: fetching an eye that fell, and the
// step to the side (end.js). Run 4's rehearsal swam against the water in its own tunnel for 17 minutes, after an eye in a flooded cave.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import { Vec3 } from 'vec3';
import { walkWithin } from '../../src/agent/library/walk_within.js';
import { fetchEye, stepAside } from '../../src/agent/library/end.js';
import { afloat } from '../../src/agent/library/afloat.js';

const require = createRequire(import.meta.url), registry = require('prismarine-registry')('1.21.6');
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/** A bot on flat land at y 64 whose goto is `go(goal)`: it resolves when that does and rejects when the goal is taken away. */
function makeBot(go, { rock = () => false, eyes = 13 } = {}) {
    const bot = new EventEmitter();
    let cut = null;
    Object.assign(bot, {
        username: 'test', registry, version: '1.21.6', output: '', interrupt_code: false, health: 20, food: 20, goals: [], stops: 0,
        game: { dimension: 'overworld', gameMode: 'survival', minY: -64, height: 384 }, entities: {}, walk_care: null, modes: { isOn: () => false, pause() {}, unpause() {}, isPaused: () => false },
        entity: { position: new Vec3(0.5, 64, 0.5), onGround: true, isInWater: false, effects: {} },
        inventory: { items: () => (eyes ? [{ name: 'ender_eye', count: eyes }] : []), slots: [] },
        blockAt: (p) => { const on = p.y < 64 && !rock(p) || rock(p); return { name: on ? 'stone' : 'air', type: registry.blocksByName[on ? 'stone' : 'air'].id, boundingBox: on ? 'block' : 'empty', position: p.floored() }; },
        pathfinder: { setMovements() {}, setGoal: (goal) => { if (!goal) { bot.stops++; cut?.(Object.assign(new Error('The goal was changed'), { name: 'GoalChanged' })); } }, goto: (goal) => { bot.goals.push(goal); return new Promise((resolve, reject) => { cut = reject; Promise.resolve(go(bot, goal)).then(resolve, reject); }); } },
    });
    return bot;
}
const never = () => new Promise(() => {});
const walk = (bot, goal = {}) => () => bot.pathfinder.goto(goal);

test('a walk that moves and gets no nearer is ended, one that gets nearer is not, and one that arrives has no reason', async () => {
    const bot = makeBot(never);
    const swim = setInterval(() => { bot.entity.position.z = 10 + 4 * Math.sin(Date.now() / 100); }, 20); // to and fro, as in the current
    try { assert.match(await walkWithin(bot, () => 30 - bot.entity.position.z, walk(bot), { ms: 5000, stall: 900 }), /no nearer/); } finally { clearInterval(swim); }
    const on = makeBot(never), go = setInterval(() => { on.entity.position.x += 1; }, 50);
    try { assert.match(await walkWithin(on, () => 100 - on.entity.position.x, walk(on), { ms: 2000, stall: 900 }), /more than 2 s/); } finally { clearInterval(go); }
    assert.equal(await walkWithin(makeBot(() => sleep(300)), () => 5, walk(makeBot(() => sleep(300))), { stall: 1000 }), null);
});

test('its care ends a walk that goes on in hops, and the care of a walk round it is given back unbroken', async () => {
    const bot = makeBot(never), hops = async () => { bot.walk_care = { broke_off: null }; const mine = bot.walk_care; while (!mine.broke_off) await bot.pathfinder.goto({}).catch(() => {}); bot.walk_care = null; };
    assert.match(await walkWithin(bot, () => 50, hops, { ms: 500 }), /more than/);
    const outer = bot.walk_care = { broke_off: null };
    assert.match(await walkWithin(bot, () => 50, async () => { while (!outer.broke_off) await bot.pathfinder.goto({}).catch(() => {}); }, { ms: 500 }), /more than/);
    assert.equal(outer.broke_off, null);
});

test('too deep counts under rock only, and in the air it waits for the ground', async () => {
    const hill = makeBot(never); hill.entity.position.y = 80;
    const down = setInterval(() => { hill.entity.position.y -= 1; }, 40);
    setTimeout(() => clearInterval(down), 500);
    assert.match(await walkWithin(hill, () => 50, walk(hill), { ms: 1200, deep: 6 }), /more than 1 s/);
    const cave = makeBot(never); cave.entity.position.y = 63; cave.entity.onGround = false;
    setTimeout(() => { cave.entity.position.y = 40; }, 200);
    setTimeout(() => { cave.entity.onGround = true; }, 900);
    const began = Date.now();
    assert.match(await walkWithin(cave, () => 50, walk(cave), { ms: 5000, deep: 6 }), /into the ground/);
    assert.ok(Date.now() - began >= 850 && Date.now() - began < 2500);
});

test('an eye that lies deep in the ground is left there when there are enough without it', async () => {
    const drop = { id: 7, name: 'item', position: new Vec3(-2, 36, 22) }, bot = makeBot(never);
    bot.entities[7] = drop;
    const began = Date.now();
    await fetchEye(bot, drop);
    assert.equal(bot.goals.length, 0);
    assert.ok(Date.now() - began < 200);
    // one near by on the land is picked up
    const near = { id: 8, name: 'item', position: new Vec3(9, 64, 3) }, picker = makeBot((b) => { delete b.entities[8]; });
    picker.entities[8] = near;
    await fetchEye(picker, near);
    assert.equal(picker.goals.length, 1);
});

test('to the side: the first side that can be walked, else the other, and no walk back once it is far enough', async () => {
    const there = (bot, goal) => { bot.entity.position.x = goal.x; bot.entity.position.z = goal.z; };
    const bot = makeBot(there);
    assert.ok(await stepAside(bot, { dx: 1, dz: 0 }) >= 39);
    assert.equal(bot.goals.length, 1);
    const one = makeBot((b, goal) => { if (goal.z > 0) throw Object.assign(new Error('no'), { name: 'NoPath' }); there(b, goal); });
    assert.ok(await stepAside(one, { dx: 1, dz: 0 }) >= 38);
    assert.ok(one.entity.position.z < 0);
    assert.equal(one.goals.length, 2);
});

/** The same bot at sea: water from y 40 to 62. It rises with the jump key, sinks without it, and swims where it looks with the forward key. */
function swimmer(go = never) {
    const bot = makeBot(go), keys = {};
    bot.blockAt = (p) => { const name = p.y < 40 ? 'stone' : p.y < 63 ? 'water' : 'air'; return { name, type: registry.blocksByName[name].id, boundingBox: p.y < 40 ? 'block' : 'empty', position: p.floored() }; };
    Object.assign(bot.entity, { position: new Vec3(0.5, 61.6, 0.5), isInWater: true, onGround: false, yaw: 0, velocity: new Vec3(0, 0, 0) });
    Object.assign(bot, { keys, low: 99, setControlState: (k, v) => { keys[k] = v; }, getControlState: k => keys[k], look: async (yaw) => { bot.entity.yaw = yaw; }, lookAt: async () => {} });
    bot.sea = setInterval(() => {
        const e = bot.entity, p = e.position;
        p.y = keys.jump ? Math.min(61.6, p.y + 0.3) : Math.max(40, p.y - 0.15);
        if (keys.forward) { p.x -= Math.sin(e.yaw) * 0.4; p.z -= Math.cos(e.yaw) * 0.4; } // four times as fast as in the game
        bot.low = Math.min(bot.low, p.y);
    }, 50);
    return bot;
}

test('at sea it swims to the side at the top of the water, and does not walk along the bottom', async () => {
    const bot = swimmer();
    try {
        const began = Date.now();
        assert.ok(await stepAside(bot, { dx: 1, dz: 0 }) >= 18);
        assert.ok(Date.now() - began < 8000 && bot.low > 60, `${Date.now() - began} ms, lowest ${bot.low}`);
        assert.equal(bot.goals.length, 0);
        assert.deepEqual([bot.keys.jump, bot.keys.forward], [false, false]);
    } finally { clearInterval(bot.sea); }
});

test('an eye that floats is swum to, and one is thrown with the head kept over the water', async () => {
    const bot = swimmer(), drop = { id: 9, name: 'item', position: new Vec3(8, 62, 6) };
    bot.entities[9] = drop;
    const take = setInterval(() => { if (drop.position.distanceTo(bot.entity.position) < 1.6) delete bot.entities[9]; }, 20);
    try {
        await fetchEye(bot, drop);
        assert.equal(bot.entities[9], undefined);
        assert.ok(bot.low > 60);
        await afloat(bot, () => sleep(1500));
        assert.ok(bot.low > 60, `sank to ${bot.low}`);
        assert.equal(bot.keys.jump, false);
    } finally { clearInterval(take); clearInterval(bot.sea); }
    const land = makeBot(never); land.setControlState = () => assert.fail('no key on land');
    assert.equal(await afloat(land, async () => 5), 5);
});

test('a walk that leads under water is ended after two seconds', async () => {
    const bot = swimmer();
    try { assert.match(await walkWithin(bot, () => 50, walk(bot), { ms: 9000, dry: true }), /under water/); } finally { clearInterval(bot.sea); }
});
