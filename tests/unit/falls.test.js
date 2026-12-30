import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { watchFalls, landingUnder, betterLanding } from '../../src/agent/falls.js';

/** A bot over a floor at y 60 that falls by the game's rule, with a stone in the hand and the bucket next to it. */
function fallingBot(height, { bucket = 'water_bucket', dimension = 'overworld', late = [] } = {}) {
    const items = [{ name: 'stone', slot: 36 }, { name: bucket, slot: 37 }];
    const bot = {
        health: 20, game: { gameMode: 'survival', dimension }, quickBarSlot: 0, tick_handlers: { early: [], late: [] }, poured_at: [],
        entity: { position: new Vec3(0.5, 60 + height, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: false, isInWater: false },
        inventory: { hotbarStart: 36, items: () => items },
        get heldItem() { return items.find(i => i.slot === 36 + this.quickBarSlot); },
        setQuickBarSlot(slot) { this.quickBarSlot = slot; },
        look(yaw, pitch) { this.entity.pitch = pitch; },
        blockAt: (p) => ({ name: p.y < 60 ? 'stone' : 'air', boundingBox: p.y < 60 ? 'block' : 'empty' }),
        activateItem() { this.poured_at.push(this.server_y); assert.ok(this.entity.pitch < -1.5, 'not looking down'); },
    };
    watchFalls(bot);
    const { now } = performance, entity = bot.entity;
    let clock = 1000;
    performance.now = () => clock;
    for (let t = 0; t < 300 && !entity.onGround; t++) {
        const in_one_go = late.includes(t);
        clock += in_one_go ? 1 : 50;
        // the server hears of a tick after it, and not in time when the next comes in the same go
        if (!in_one_go) bot.server_y = entity.position.y;
        entity.velocity.y = (entity.velocity.y - 0.08) * 0.98;
        entity.position.y = Math.max(60, entity.position.y + entity.velocity.y);
        entity.onGround = entity.position.y === 60;
        for (const handler of bot.tick_handlers.late) handler.fn();
    }
    performance.now = now;
    return bot;
}

test('the water is poured once, within reach of the ground and before the bot is on it, from any height', () => {
    for (let height = 8; height < 60; height += 0.7) {
        const { poured_at } = fallingBot(height);
        assert.equal(poured_at.length, 1, `${poured_at.length} times from ${height}`);
        assert.ok(poured_at[0] > 60 && poured_at[0] <= 62.88, `from ${poured_at[0] - 60} over the ground, falling ${height}`);
    }
});

test('it is in reach for the server also when ticks come two and three in one go', () => {
    for (const height of [12, 20, 45]) for (let t = 5; t < 70; t++) for (const late of [[t], [t, t + 1], [t, t + 1, t + 2]]) {
        const { poured_at } = fallingBot(height, { late });
        assert.equal(poured_at.length, 1);
        assert.ok(poured_at[0] <= 62.88, `from ${poured_at[0] - 60} over the ground, falling ${height}, ticks ${late} late`);
    }
});

test('no water for a short fall, with an empty bucket, or in the nether', () => {
    assert.equal(fallingBot(5).poured_at.length, 0);
    assert.equal(fallingBot(30, { bucket: 'bucket' }).poured_at.length, 0);
    assert.equal(fallingBot(30, { dimension: 'the_nether' }).poured_at.length, 0);
});

test('a bot that is teleported up pours nothing where it was, and still lands in water', (t) => {
    const bot = fallingBot(3);
    let clock = 1e9;
    t.mock.method(performance, 'now', () => (clock += 25)); // asked twice a tick
    const tick = (y) => { bot.server_y = bot.entity.position.y; bot.entity.position.y = y; bot.entity.onGround = y === 60; for (const handler of bot.tick_handlers.late) handler.fn(); };
    tick(85);
    assert.equal(bot.poured_at.length, 0);
    for (const y of [84, 80, 76, 72, 68, 65, 62]) tick(y);
    assert.equal(bot.poured_at.length, 0);
    clock += 50;
    tick(60);
    assert.deepEqual(bot.poured_at, [62]);
});

test('lava, water and the void are no place to land', () => {
    const world = (name) => (p) => (p.y < 10 ? { name, boundingBox: name === 'stone' ? 'block' : 'empty' } : { name: 'air', boundingBox: 'empty' });
    assert.equal(landingUnder(world('stone'), { x: 0, y: 40, z: 0 }), 10);
    assert.equal(landingUnder((p) => (p.y < 10 ? { name: 'stone', boundingBox: 'block' } : { name: 'water', boundingBox: 'empty', getProperties: () => ({ level: 3 }) }), { x: 0, y: 12, z: 0 }), 10);
    for (const name of ['lava', 'water', 'air']) assert.equal(landingUnder(world(name), { x: 0, y: 40, z: 0 }), null);
});

test('a climb down a ladder or vines pours nothing and leaves the hands alone', () => {
    for (const name of ['ladder', 'vine']) {
        const items = [{ name: 'stone', slot: 36 }, { name: 'water_bucket', slot: 37 }];
        let poured = 0;
        const bot = {
            health: 20, game: { gameMode: 'survival', dimension: 'overworld' }, quickBarSlot: 0, tick_handlers: { early: [], late: [] },
            entity: { position: new Vec3(0.5, 80, 0.5), velocity: new Vec3(0, -0.15, 0), yaw: 0, pitch: 0, onGround: false, isInWater: false },
            inventory: { hotbarStart: 36, items: () => items }, get heldItem() { return items.find(i => i.slot === 36 + this.quickBarSlot); },
            setQuickBarSlot(slot) { this.quickBarSlot = slot; }, look(yaw, pitch) { this.entity.pitch = pitch; },
            blockAt: (p) => p.y < 60 ? { name: 'stone', boundingBox: 'block' } : { name, boundingBox: name === 'ladder' ? 'block' : 'empty' },
            activateItem() { poured++; },
        };
        watchFalls(bot);
        for (; bot.entity.position.y > 60; bot.entity.position.y -= 0.15) for (const handler of bot.tick_handlers.late) handler.fn();
        assert.equal(poured, 0, name);
        assert.equal(bot.quickBarSlot, 0, name);
        assert.equal(bot.entity.pitch, 0, name);
    }
});

// ---- what a body lands on that its middle does not (r4) ----

/** A fall over made-up blocks, { 'x,y,z': name }, over a stone floor at y 40: where the bucket and the blocks went. */
function fallOnto(blocks, at, { items = ['water_bucket', 'cobblestone'], dimension = 'the_end', height = 40 } = {}) {
    const SHAPES = { iron_bars: [[0, 0, 0.4375, 1, 1, 0.5625]], stone_slab: [[0, 0, 0, 1, 0.5, 1]] };
    const pack = items.map((name, i) => ({ name, slot: 37 + i, count: 1 }));
    const world = { ...blocks }, did = { poured: [], placed: [] };
    const blockAt = (p) => {
        const name = world[`${p.x},${p.y},${p.z}`] ?? (p.y < 40 ? 'stone' : 'air');
        return { name, position: p, boundingBox: name === 'air' ? 'empty' : 'block', shapes: name === 'air' ? [] : SHAPES[name] ?? [[0, 0, 0, 1, 1, 1]], getProperties: () => (SHAPES[name] ? { waterlogged: false } : {}) };
    };
    const bot = {
        health: 20, game: { gameMode: 'survival', dimension }, quickBarSlot: 0, tick_handlers: { early: [], late: [] },
        entity: { position: new Vec3(at.x, at.y + height, at.z), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: false, isInWater: false },
        inventory: { hotbarStart: 36, items: () => pack }, get heldItem() { return pack.find(i => i.slot === 36 + this.quickBarSlot); },
        setQuickBarSlot(slot) { this.quickBarSlot = slot; }, look(yaw, pitch) { this.entity.pitch = pitch; this.entity.yaw = yaw; }, blockAt,
        keys: {}, setControlState(key, on) { this.keys[key] = on; },
        _genericPlace: async (block, face) => { const to = block.position.plus(face); world[`${to.x},${to.y},${to.z}`] = bot.heldItem.name; did.placed.push([to.x, to.y, to.z]); },
        activateItem() { did.poured.push(+(bot.entity.position.y).toFixed(2)); },
    };
    watchFalls(bot);
    const { now } = performance, { entity } = bot;
    let clock = 1000;
    performance.now = () => clock;
    try {
        for (let t = 0; t < 300 && !entity.onGround && !did.poured.length; t++) {
            clock += 50;
            entity.velocity.y = (entity.velocity.y - 0.08) * 0.98;
            // the air control of the game: 0.02 a tick toward where it faces, and nine tenths of the speed kept
            entity.velocity.x = entity.velocity.x * 0.91 - (bot.keys.forward ? 0.02 * Math.sin(entity.yaw) : 0);
            entity.velocity.z = entity.velocity.z * 0.91 - (bot.keys.forward ? 0.02 * Math.cos(entity.yaw) : 0);
            entity.position.x += entity.velocity.x; entity.position.z += entity.velocity.z;
            const under = landingUnder(blockAt, entity.position);
            entity.position.y = Math.max(under, entity.position.y + entity.velocity.y);
            entity.onGround = entity.position.y === under;
            if (entity.onGround) did.fell = at.y + height - under;
            for (const handler of bot.tick_handlers.late) handler.fn();
        }
    } finally { performance.now = now; }
    did.x = entity.position.x; did.z = entity.position.z;
    return did;
}

test('at the edge of a pillar the water goes on the pillar and not to the ground beside it', () => {
    const pillar = {};
    for (let y = 40; y < 60; y++) pillar[`1,${y},0`] = 'obsidian';
    for (let height = 12; height < 50; height += 1.3) {
        const { poured, placed, x } = fallOnto(pillar, { x: 0.8, y: 60, z: 0.5 }, { height });
        assert.equal(poured.length, 1, `from ${height}`);
        assert.ok(x > 1.1 && x < 1.9, `from ${height} its middle is at ${x}, the pillar goes from 1 to 2`);
        assert.deepEqual(placed, []);
    }
    assert.equal(landingUnder((p) => ({ name: 'air', boundingBox: 'empty', ...(p.x === 1 && p.y < 60 && { name: 'obsidian', boundingBox: 'block' }) }), { x: 0.8, y: 90, z: 0.5 }), 60);
});

test('over bars, beside their plate or not, and over a slab, it steers to the full block beside them and pours there', () => {
    for (const [name, z] of [['iron_bars', 0.3], ['iron_bars', 0.5], ['stone_slab', 0.5]]) for (let height = 14; height < 50; height += 1.3) {
        const top = {};
        for (let x = -3; x <= 3; x++) for (let zz = -3; zz <= 3; zz++) top[`${x},58,${zz}`] = 'obsidian';
        const { poured, placed, x, z: at } = fallOnto({ ...top, '0,59,0': name, '1,59,0': name, '-1,59,0': name }, { x: 0.5, y: 60, z }, { height });
        assert.deepEqual(placed, []);
        assert.equal(poured.length, 1, `${name} from ${height}`);
        assert.ok(poured[0] < 59 + 2.9 && (at > 1 || at < 0), `${name} from ${height}: it is at ${x}, ${at}`);
    }
});

test('a landing that can not be reached in time is not steered for', () => {
    const stone = (p) => ({ name: p.x === 4 || p.y < 0 ? 'stone' : 'air', boundingBox: p.y < 0 ? 'block' : 'empty', shapes: [[0, 0, 0, 1, p.x === 4 ? 1 : 0.5, 1]] });
    assert.equal(betterLanding(stone, { x: 0.5, y: 6, z: 0.5 }, -0.5), null);
    assert.equal(betterLanding(stone, { x: 0.5, y: 60, z: 0.5 }, -0.5)?.x, 4);
});

test('thrown a block or two clear of the wall it drifts back to it and catches itself there, before the fall costs its life', () => {
    for (const [out, x] of [[2, 0.2], [2, 0.5], [2, 0.8], [3, 0.8]]) {
        const wall = {};
        for (let y = 40; y < 95; y++) wall[`${out},${y},0`] = 'obsidian';
        const { placed, fell } = fallOnto(wall, { x, y: 40, z: 0.5 }, { items: ['cobblestone'], height: 50 });
        assert.ok(placed.length >= 1 && fell < 20, `wall at ${out}, it at ${x}: ${placed.length} blocks, it fell ${fell}`);
    }
    const far = {};
    for (let y = 40; y < 95; y++) far[`9,${y},0`] = 'obsidian';
    assert.deepEqual(fallOnto(far, { x: 0.5, y: 40, z: 0.5 }, { items: ['cobblestone'], height: 50 }).placed, []);
});

test('with no water it catches itself on a block against the wall it falls along, also in the Nether', () => {
    const wall = {};
    for (let y = 40; y < 95; y++) wall[`1,${y},0`] = 'obsidian';
    for (const options of [{ items: ['cobblestone'] }, { items: ['cobblestone', 'water_bucket'], dimension: 'the_nether' }]) {
        const { placed, fell } = fallOnto(wall, { x: 0.5, y: 40, z: 0.5 }, { ...options, height: 50 });
        assert.ok(placed.length >= 1);
        assert.ok(fell < 14, `it fell ${fell}`);
    }
    assert.deepEqual(fallOnto(wall, { x: 0.5, y: 40, z: 0.5 }, { items: ['cobblestone'], height: 8 }).placed, [], 'a short fall is taken');
});
