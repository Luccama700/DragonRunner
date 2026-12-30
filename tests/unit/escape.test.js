// The breath reflex (reflexes.js) and the geometry of breaking off (library/escape.js), on fake worlds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { installReflexes } from '../../src/agent/reflexes.js';
import { cloudOver, inCloud, highUp, openings, isClosed } from '../../src/agent/library/escape.js';

const OPEN = new Set(['air', 'water', 'lava']);
const world = (nameAt) => (pos) => {
    const name = nameAt(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
    return { name, position: pos.floored ? pos.floored() : pos, boundingBox: OPEN.has(name) ? 'empty' : 'block', diggable: name !== 'bedrock' };
};
const flat = world((x, y) => y < 0 ? 'end_stone' : 'air');
// a tunnel along x, one wide and two high, under two blocks of end stone, with a slit to the sky over x = 8
const tunnel = world((x, y, z) => {
    if (y < 0 || y > 3) return y > 3 ? 'air' : 'end_stone';
    if (z === 0 && x >= 0 && x <= 8 && y <= 1) return 'air';
    if (z === 0 && x === 8 && y >= 2) return 'air';
    return 'end_stone';
});

function fakeBot({ blockAt = flat, at = new Vec3(0.5, 0, 0.5), items = [] } = {}) {
    const did = { keys: {}, yaw: null, placed: [], held: 0 };
    const bot = {
        did, health: 20, entities: {}, tick_handlers: { early: [], late: [] },
        entity: { position: at, velocity: new Vec3(0, 0, 0), onGround: true, pitch: 0, yaw: 0, effects: {} },
        game: { gameMode: 'survival', dimension: 'the_end' }, registry: { blocksByName: { lava: { id: 99 } } },
        modes: { isOn: () => true },
        inventory: { slots: [], items: () => items },
        pathfinder: {}, targetDigBlock: null, heldItem: null,
        world: { getBlockType: () => 0, raycast: () => null },
        blockAt, on: () => {}, once: () => {},
        activateItem: () => {}, deactivateItem: () => {}, consume: async () => {},
        equip: async (item) => { bot.heldItem = item; },
        placeBlock: async (block, face) => { did.placed.push(block.position.plus(face)); },
        attack: () => {}, stopDigging: () => {}, dig: async () => {}, waitForTicks: async () => {},
        look: async (yaw) => { did.yaw = yaw; }, lookAt: async () => {},
        setControlState: (key, on) => { did.keys[key] = on; }, getControlState: (key) => !!did.keys[key],
    };
    installReflexes(bot);
    return bot;
}
const tick = (bot, times = 1) => { for (let i = 0; i < times; i++) for (const handler of bot.tick_handlers.late) handler.fn(); };
const cloud = (x, y, z, radius = 3) => ({ id: 40, name: 'area_effect_cloud', position: new Vec3(x, y, z), metadata: { 8: radius } });
const ahead = (yaw) => ({ x: -Math.sin(yaw), z: -Math.cos(yaw) });

test('a cloud is a disc half a block high: a block over it is out of it, beside its radius too', () => {
    const c = cloud(0, 10, 0, 3);
    assert.ok(cloudOver(c, new Vec3(1, 10, 1)));
    assert.ok(!cloudOver(c, new Vec3(1, 11, 1)), 'feet a block over the disc');
    assert.ok(!cloudOver(c, new Vec3(3.6, 10, 0)), 'out of its radius and margin');
    assert.ok(cloudOver(c, new Vec3(0, 9, 0)), 'a block under it the body still reaches into it');
});

test('in a cloud on open ground the bot runs out of it at once, and lets go when out', () => {
    const bot = fakeBot();
    bot.entities[40] = cloud(1.0, 0, 0.5);
    tick(bot, 2);
    assert.ok(bot.did.keys.forward && bot.did.keys.sprint, 'it did not run');
    assert.ok(bot.pathfinder.holdUntil > 0, 'whoever walks it was not held');
    assert.ok(bot.escaping, 'the others are not told');
    assert.ok(ahead(bot.did.yaw).x < -0.5, 'it ran into the cloud, not away from its middle');
    bot.entity.position = new Vec3(-4, 0, 0.5);
    tick(bot, 4);
    assert.ok(!bot.did.keys.forward, 'it ran on');
    assert.equal(bot.escaping, null);
});

test('in its tunnel it runs back along the tunnel, and closes the slit the breath came in by', async () => {
    const bot = fakeBot({ blockAt: tunnel, at: new Vec3(8.5, 0, 0.5), items: [{ name: 'end_stone', type: 5, count: 64 }] });
    bot.entities[40] = cloud(8.5, 0, 0.5);
    tick(bot, 2);
    assert.ok(bot.did.keys.forward);
    assert.ok(ahead(bot.did.yaw).x < -0.9, `it did not go along the tunnel: ${JSON.stringify(ahead(bot.did.yaw))}`);
    bot.entity.position = new Vec3(4.5, 0, 0.5);
    tick(bot, 4);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(bot.did.placed.some(p => p.x === 8 && p.y === 2 && p.z === 0), `the slit is open: ${JSON.stringify(bot.did.placed)}`);
});

test('between two clouds it leaves both by the shortest way, not from one into the other, and not over lava', () => {
    const run = (blockAt) => {
        const bot = fakeBot({ blockAt });
        bot.entities[40] = cloud(-1.5, 0, 0.5); bot.entities[41] = { ...cloud(4.5, 0, 0.5), id: 41 };
        tick(bot, 2);
        for (let i = 0; i < 80; i++) {
            tick(bot, 1);
            if (!bot.escaping) break;
            const way = ahead(bot.did.yaw);
            if (bot.did.keys.forward) bot.entity.position = bot.entity.position.offset(way.x * 0.28, 0, way.z * 0.28);
        }
        return bot;
    };
    const bot = run(flat);
    assert.equal(bot.escaping, null);
    assert.ok(Math.abs(bot.entity.position.z - 0.5) > 2, `it is at ${bot.entity.position}`);
    const lava = run(world((x, y, z) => y < 0 ? 'end_stone' : (y === 0 && z > 1 ? 'lava' : 'air')));
    assert.ok(lava.entity.position.z < -1, `lava on the one side, and it is at ${lava.entity.position}`);
});

test('no cloud, nothing done', () => {
    const bot = fakeBot();
    bot.entities[40] = cloud(10, 0, 10);
    tick(bot, 6);
    assert.ok(!bot.did.keys.forward);
    assert.ok(!inCloud(bot));
});

test('high up is a drop of more than four beside the feet; closed is walls, roof and floor', () => {
    const pillar = world((x, y, z) => (x === 0 && z === 0 && y < 20) ? 'obsidian' : (y < 0 ? 'end_stone' : 'air'));
    assert.ok(highUp(fakeBot({ blockAt: pillar, at: new Vec3(0.5, 20, 0.5) })));
    assert.ok(!highUp(fakeBot()));
    const box = world((x, y, z) => (x === 0 && z === 0 && (y === 0 || y === 1)) ? 'air' : 'stone');
    const boxed = fakeBot({ blockAt: box, at: new Vec3(0.5, 0, 0.5) });
    assert.equal(openings(boxed).length, 0);
    assert.ok(isClosed(boxed));
    const open = fakeBot({ blockAt: tunnel, at: new Vec3(8.5, 0, 0.5) });
    assert.ok(openings(open).some(o => o.sky && !o.side), 'the slit over the head');
});
