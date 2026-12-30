// The route search given to programs of the model (src/agent/library/route.js), on a small world of real chunks.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { Vec3 } from 'vec3';
import { findRoute } from '../../src/agent/library/skills.js';
import { makeCompartment, lockdown } from '../../src/agent/library/lockdown.js';
import { makeSandbox } from '../../src/agent/library/sandbox.js';

const require = createRequire(import.meta.url);
const VERSION = '1.21.1';
const registry = require('prismarine-registry')(VERSION);
const Chunk = require('prismarine-chunk')(registry);
const World = require('prismarine-world')(registry);
const stateId = (name) => registry.blocksByName[name].defaultState;

/** 64 by 64 blocks of rock from y 0 to 79 with air above, unloaded beyond, and a bot in a closed cell at 8, 40, 8. */
function makeBot(items = ['iron_pickaxe']) {
    const world = new World(null).sync;
    const fill = (x1, y1, z1, x2, y2, z2, name) => {
        for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++)
            world.getColumn(x >> 4, z >> 4).setBlockStateId(new Vec3(x & 15, y, z & 15), stateId(name));
    };
    for (let cx = 0; cx < 4; cx++) for (let cz = 0; cz < 4; cz++) world.setColumn(cx, cz, new Chunk({ minY: -64, worldHeight: 384 }), false);
    fill(0, 0, 0, 63, 79, 63, 'stone');
    fill(8, 40, 8, 8, 41, 8, 'air');
    const bot = {
        version: VERSION, registry, world, output: '', interrupt_code: false, game: { minY: -64, height: 384 },
        entity: { position: new Vec3(8.5, 40, 8.5) },
        inventory: { items: () => items.map(name => ({ name, type: registry.itemsByName[name].id })) },
        on() {}, once() {},
    };
    return { bot, fill, name: (x, y, z) => registry.blocksByStateId[world.getBlockStateId(new Vec3(x, y, z))].name };
}

/** Follows a route on paper: every step beside the last, every cell of it opened, a floor under it, nothing deadly near. */
function follow(route, name, from = [8, 40, 8]) {
    const open = new Set(), floors = new Set();
    let [x, y, z] = from;
    const isOpen = (...c) => open.has(String(c)) || name(...c) === 'air';
    for (const step of route.steps) {
        assert.equal(Math.abs(step.x - x) + Math.abs(step.z - z), 1);
        assert.ok(Math.abs(step.y - y) <= 1);
        for (const b of step.dig) {
            assert.equal(name(b.x, b.y, b.z), b.name);
            for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]])
                // water does not rise and gravel only falls: from below neither comes in
                assert.ok(!(dy === -1 ? /lava/ : dy === 1 ? /lava|water|gravel/ : /lava|water/).test(name(b.x + dx, b.y + dy, b.z + dz)), `opens onto ${name(b.x + dx, b.y + dy, b.z + dz)}`);
            open.add(String([b.x, b.y, b.z]));
        }
        for (const p of step.place) floors.add(String([p.x, p.y, p.z]));
        assert.ok(isOpen(step.x, step.y, step.z) && isOpen(step.x, step.y + 1, step.z), `no room at ${step.x}, ${step.y}, ${step.z}`);
        if (step.y > y) assert.ok(isOpen(x, y + 2, z), 'no headroom to step up');
        if (step.y < y) assert.ok(isOpen(step.x, step.y + 2, step.z), 'no headroom to step down');
        const under = [step.x, step.y - 1, step.z];
        assert.ok(floors.has(String(under)) || !isOpen(...under), `no floor at ${under}`);
        [x, y, z] = [step.x, step.y, step.z];
    }
    return { x, y, z };
}

test('a route through rock is found, with what to dig, and can be walked', async () => {
    const { bot, name } = makeBot();
    const route = await findRoute(bot, 40, 30, 20);
    assert.equal(route.status, 'found', bot.output);
    assert.deepEqual(follow(route, name), { x: 40, y: 30, z: 20 });
    assert.equal(route.steps.length, 44); // as straight as steps to the side can be
    assert.equal(route.places, 0);
    assert.equal(route.digs, route.steps.reduce((n, s) => n + s.dig.length, 0));
    assert.match(bot.output, /Route to 40, 30, 20: 44 steps, \d+ blocks to dig/);
});

test('a route goes round lava, water, gravel and what is to be kept', async () => {
    for (const block of ['lava', 'water', 'gravel', 'diamond_ore', 'chest']) {
        const { bot, fill, name } = makeBot();
        fill(20, 36, 0, 20, 45, 30, block);
        const route = await findRoute(bot, 32, 40, 8, { keep: ['diamond_ore'] });
        assert.equal(route.status, 'found', `${block}: ${bot.output}`);
        assert.deepEqual(follow(route, name), { x: 32, y: 40, z: 8 });
        // a wall of gravel can be gone under or beside, never through the bottom of it
        assert.ok(!route.steps.some(step => step.dig.some(b => b.name === block)) || block === 'gravel', block);
    }
});

test('a drop is bridged, or gone round when nothing may be placed', async () => {
    const { bot, fill, name } = makeBot();
    fill(14, 20, 0, 18, 50, 40, 'air');
    const over = await findRoute(bot, 30, 40, 8);
    assert.equal(over.status, 'found');
    assert.equal(over.places, 5);
    follow(over, name);
    const round = await findRoute(bot, 30, 40, 8, { place: false });
    assert.equal(round.status, 'found', bot.output);
    assert.equal(round.places, 0);
    follow(round, name);
});

test('a sealed route closes every open cell beside it', async () => {
    const { bot, fill, name } = makeBot();
    fill(14, 39, 8, 16, 42, 8, 'air');
    fill(14, 39, 0, 16, 42, 63, 'air');
    const route = await findRoute(bot, 24, 40, 8, { sealed: true, avoid: [{ x1: 0, y1: 0, z1: 9, x2: 63, y2: 79, z2: 63 }] });
    assert.equal(route.status, 'found', bot.output);
    const own = new Set(['8,40,8', '8,41,8']), closed = new Set();
    let last = { x: 8, y: 40, z: 8 };
    for (const step of route.steps) {
        for (const c of [[step.x, step.y, step.z], [step.x, step.y + 1, step.z]]) own.add(String(c));
        if (step.y > last.y) own.add(String([last.x, last.y + 2, last.z]));
        if (step.y < last.y) own.add(String([step.x, step.y + 2, step.z]));
        for (const c of [...step.close, ...step.place]) closed.add(String([c.x, c.y, c.z]));
        last = step;
    }
    for (const c of own) for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]) {
        const [x, y, z] = c.split(',').map(Number), beside = [x + dx, y + dy, z + dz];
        assert.ok(name(...beside) !== 'air' || own.has(String(beside)) || closed.has(String(beside)), `${beside} is left open`);
    }
});

test('when there is no route it says what is in the way, and time and interrupts end it', async () => {
    const { bot, fill } = makeBot();
    fill(4, 36, 4, 12, 45, 12, 'lava');
    fill(6, 38, 6, 10, 43, 10, 'stone');
    fill(8, 40, 8, 8, 41, 8, 'air');
    const shut_in = await findRoute(bot, 40, 40, 40);
    assert.equal(shut_in.status, 'blocked');
    assert.match(shut_in.reason, /lava/);
    assert.match(bot.output, /No whole route to 40, 40, 40 \(no route: in the way are lava or fire/);
    const open = makeBot().bot;
    const outside = await findRoute(open, 500, 40, 8, { max_seconds: 0.2 });
    assert.ok(['partial', 'blocked'].includes(outside.status), outside.status);
    assert.ok(outside.steps.length > 30 && outside.end.x > 50, 'it leads to the nearest cell there is');
    open.interrupt_code = true;
    assert.equal((await findRoute(open, 500, 40, 8)).status, 'interrupted');
    assert.equal((await findRoute(open, undefined, 40, 8)).status, 'blocked');
});

test('a long way through rock with lava and holes in it is found within a second', async () => {
    const { bot, fill, name } = makeBot(['stone_pickaxe']);
    for (let i = 0; i < 6000; i++) { // the same places every time
        const [x, y, z] = [(i * 7919) % 64, (i * 104729 + 13) % 80, (i * 1299709 + 5) % 64];
        if (Math.abs(x - 8) + Math.abs(y - 40) + Math.abs(z - 8) > 5 && Math.abs(x - 60) + Math.abs(y - 12) + Math.abs(z - 58) > 5)
            fill(x, y, z, x, y, z, i % 3 === 0 ? 'lava' : 'air');
    }
    const began = Date.now();
    const route = await findRoute(bot, 60, 12, 58);
    assert.equal(route.status, 'found', bot.output);
    assert.ok(Date.now() - began < 1000, `took ${Date.now() - began} ms`);
    assert.deepEqual(follow(route, name), { x: 60, y: 12, z: 58 });
});

test('a goal nobody can stand in is said at once, with the way to the nearest cell', async () => {
    for (const [block, why] of [['lava', /lava or fire/], ['bedrock', /not to be dug/]]) {
        const { bot, fill, name } = makeBot();
        fill(31, 30, 30, 31, 31, 30, block); // the cell for the feet, or beside it
        const began = Date.now();
        const route = await findRoute(bot, block === 'lava' ? 30 : 31, 30, 30, { max_seconds: 10 });
        assert.equal(route.status, 'blocked');
        assert.match(route.reason, /nobody can stand at the goal/);
        assert.match(route.reason, why);
        assert.ok(Date.now() - began < 1500, `took ${Date.now() - began} ms`);
        assert.ok(route.steps.length > 30, `${route.steps.length} steps`);
        follow(route, name);
        // and with some room for where to stop there is a way
        assert.equal((await findRoute(bot, block === 'lava' ? 30 : 31, 30, 30, { near: 3 })).status, 'found');
    }
});

test('a search for a place that can not be reached ends before it fills the memory', async () => {
    const { bot, fill } = makeBot();
    fill(38, 28, 38, 46, 36, 46, 'bedrock');
    fill(42, 32, 42, 42, 33, 42, 'air'); // a room nothing can get into
    const route = await findRoute(bot, 42, 32, 42, { max_seconds: 20 });
    assert.equal(route.status, 'partial');
    assert.match(route.reason, /in the 100000 cells searched/);
});

test('a fence is no floor', async () => {
    const { bot, fill, name } = makeBot();
    fill(9, 40, 0, 20, 43, 20, 'air');
    fill(12, 39, 0, 12, 39, 20, 'nether_brick_fence');
    const route = await findRoute(bot, 16, 40, 8);
    assert.equal(route.status, 'found', bot.output);
    follow(route, name);
    assert.ok(!route.steps.some(step => step.x === 12 && step.y === 40));
});

test('generated code can call it, and gets what it can use', async () => {
    lockdown();
    const { bot } = makeBot();
    const sandbox = makeSandbox(bot);
    const main = makeCompartment(sandbox.endowments).evaluate(`(async (bot) => {
        const route = await skills.findRoute(bot, 20, 44, 14, { keep: ['diamond_ore'], avoid: [new Vec3(12, 40, 8)], from: bot.entity.position });
        let digs = 0;
        for (const step of route.steps) for (const b of step.dig) digs += b.name === 'stone' ? 1 : 0;
        return [route.status, digs === route.digs, route.steps.at(-1).x, route.steps.map(s => s.y).join().length > 0].join();
    })`);
    assert.equal(await main(sandbox.bot), 'found,true,20,true', bot.output);
});
