// The gate on bot.attack (src/agent/library/blows.js): what a player could not hit is not hit. Made-up worlds, no server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import Vec3 from 'vec3';
import { gateBlows } from '../../src/agent/library/blows.js';

const registry = createRequire(import.meta.url)('minecraft-data')('1.21.6');
const key = (x, y, z) => `${x},${y},${z}`;
/** A bot in the cell 0,0,0 on an open floor, with these blocks round it, and what it hit. */
function makeBot(blocks = [], more = {}) {
    const set = new Set(blocks.map(b => key(...b))), hits = [];
    const bot = {
        entity: { position: new Vec3(0.5, 0, 0.5) }, hits,
        blockAt: (p) => { const [x, y, z] = [p.x, p.y, p.z].map(Math.floor), on = y < 0 || set.has(key(x, y, z)); return { name: on ? 'stone' : 'air', boundingBox: on ? 'block' : 'empty' }; },
        attack: (target, swing = true) => { hits.push([target.name ?? target.id, swing]); }, ...more,
    };
    gateBlows(bot);
    return bot;
}
const mob = (name, x, y, z, metadata = []) => { const { type, height, width } = registry.entitiesByName[name]; return { name, type, height, width, position: new Vec3(x, y, z), metadata }; };
const hit = (bot, ...target) => { const before = bot.hits.length; bot.attack(...target); return bot.hits.length > before; };
const wall = [[1, 0, 0], [1, 1, 0], [1, 2, 0]].flatMap(([x, y]) => [-1, 0, 1].map(z => [x, y, z]));

test('nobody is hit through a full wall, without an error, and it is counted by who asked', () => {
    const bot = makeBot(wall);
    assert.equal(hit(bot, mob('zombie', 2.31, 0, 0.5)), false);
    assert.equal(hit(bot, mob('zombie', 2.31, 0, 0.5)), false);
    assert.equal(bot.blows_held.count, 2);
    assert.match(Object.keys(bot.blows_held.by).join(), /^blows\.test\.js:\d+$/);
});

test('through a slit of one block it is hit', () => {
    assert.ok(hit(makeBot(wall.filter(b => key(...b) !== '1,1,0')), mob('zombie', 2.31, 0, 0.5)));
});

test('over a block as high as a slab lies, or a whole one, it is hit, and between two walls that touch at a corner it is not', () => {
    assert.ok(hit(makeBot([[1, 0, 0]]), mob('zombie', 2.31, 0, 0.5)));
    const corner = [[1, 0, 0], [1, 1, 0], [1, 2, 0], [0, 0, 1], [0, 1, 1], [0, 2, 1]];
    assert.equal(hit(makeBot(corner), mob('zombie', 1.5, 0, 1.5)), false);
    assert.ok(hit(makeBot(corner.slice(0, 3)), mob('zombie', 1.5, 0, 1.5)), 'past one wall');
});

test('what is small is hit: a baby zombie, a slime of size 1', () => {
    assert.ok(hit(makeBot(), mob('zombie', 1.9, 0, 0.5, { 16: true })));
    assert.ok(hit(makeBot(), mob('slime', 1.9, 0, 0.5, { 16: 1 })));
});

test('three blocks from the eyes to the body and no more, for animals and players too', () => {
    for (const name of ['zombie', 'cow', 'villager', 'player', 'squid']) {
        const half = registry.entitiesByName[name].width / 2, y = name === 'squid' ? 1 : 0;
        assert.ok(hit(makeBot(), mob(name, 0.5 + half + 2.7, y, 0.5)), name);
        assert.equal(hit(makeBot(), mob(name, 0.5 + half + 3.1, y, 0.5)), false, name);
    }
});

test('a boat, a crystal, a fireball and a part of the dragon pass, and what is given besides the target as well', () => {
    const bot = makeBot(wall);
    for (const name of ['oak_boat', 'end_crystal', 'fireball', 'ender_dragon']) assert.ok(hit(bot, mob(name, 4, 0, 0.5)), name);
    assert.ok(hit(bot, { id: 77 }));
    assert.ok(hit(makeBot(), mob('zombie', 1.9, 0, 0.5), false));
    assert.deepEqual(bot.hits.at(-1), [77, true]);
});

test('it is put on once', () => {
    const bot = makeBot(), { attack } = bot;
    gateBlows(bot);
    assert.equal(bot.attack, attack);
});
