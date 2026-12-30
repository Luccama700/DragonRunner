// The run comes before the cell (src/agent/modes.js: canRun, foeSees, breakOffReason), on made-up land.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import Vec3 from 'vec3';
import { canRun, foeSees, breakOffReason } from '../../src/agent/modes.js';
import { watchLosses } from '../../src/agent/library/escape.js';

const registry = createRequire(import.meta.url)('minecraft-data')('1.21.6');
/** Netherrack up to y 63 where floor(x, z) says so, else nothing down to the lava at 55; `put` adds blocks. */
function makeBot(floor, mobs = [], health = 20, items = [{ name: 'netherrack', count: 64, type: registry.itemsByName.netherrack.id }]) {
    const put = new Set(), bot = new EventEmitter();
    const blockAt = (p) => {
        const [x, y, z] = [p.x, p.y, p.z].map(Math.floor);
        const name = put.has(`${x},${y},${z}`) || (y <= 63 && y > 55 && floor(x, z)) ? 'netherrack' : y <= 55 ? 'lava' : 'air';
        return { name, type: registry.blocksByName[name].id, boundingBox: name === 'netherrack' ? 'block' : 'empty', position: new Vec3(x, y, z), diggable: true };
    };
    Object.assign(bot, {
        put, health, food: 20, registry, game: { gameMode: 'survival', dimension: 'the_nether' }, blockAt, lastDamageTime: 0,
        entity: { id: 0, position: new Vec3(0.5, 64, 0.5), height: 1.8, onGround: true, effects: {}, velocity: new Vec3(0, 0, 0) },
        entities: Object.fromEntries(mobs.map(m => [m.id, m])), inventory: { items: () => items, slots: [] }, heldItem: null,
    });
    watchLosses(bot);
    bot.hurt = (n) => { bot.health -= n; bot.lastDamageTime = Date.now(); bot.emit('health'); };
    return bot;
}
const mob = (id, name, x, z) => ({ id, name, type: 'hostile', position: new Vec3(x, 64, z), height: registry.entitiesByName[name].height, width: registry.entitiesByName[name].width, isValid: true, metadata: {} });
const agentOf = (bot) => ({ bot, actions: { executing: false, currentActionLabel: '' } });
const open = () => true, bridge = (x, z) => z === 0;
const seen = { sees: () => true }, unseen = { sees: () => false };

test('one hit with nobody about walls nothing in; the second hit does, and so does one hit with a mob about', () => {
    const bot = makeBot(open);
    bot.hurt(13);
    assert.equal(breakOffReason(agentOf(bot), {}), null);
    bot.hurt(1);
    assert.match(breakOffReason(agentOf(bot), {}), /health 6/);
    const shot = makeBot(open, [mob(1, 'skeleton', 12.5, 0.5)]);
    shot.hurt(13);
    assert.match(breakOffReason(agentOf(shot), {}), /health 7/);
});

test('where nobody keeps count of the hits, a hit is harm as before', () => {
    const bot = makeBot(open);
    const bare = Object.assign(new EventEmitter(), bot, { health: 7, lastDamageTime: Date.now() });
    assert.match(breakOffReason(agentOf(bare), {}), /health 7/);
});

test('hurt with a wither skeleton in sight on open ground: there is a way, so the run comes first', () => {
    const bot = makeBot(open, [mob(1, 'wither_skeleton', 10.5, 0.5)]);
    bot.hurt(13);
    const why = breakOffReason(agentOf(bot), {});
    assert.match(why, /health 7/);
    assert.equal(foeSees(bot, seen.sees), true);
    assert.equal(canRun(bot, { why, ...seen }), why, 'the break-off hands its reason to the run');
    assert.equal(foeSees(bot, unseen.sees), false, 'out of its sight the cell is for eating');
});

test('on a one block bridge over lava there is no way: the cell is left', () => {
    const bot = makeBot(bridge, [mob(1, 'wither_skeleton', 4.5, 0.5)], 7);
    assert.equal(canRun(bot, seen), null);
    assert.equal(canRun(bot, { why: 'health 7', ...seen }), null);
});

test('canRun: a piglin and no gold is a reason at full health; none shut in, none under arrows, none with nobody there', () => {
    assert.match(canRun(makeBot(open, [mob(1, 'piglin', 5.5, 0.5)]), seen), /piglin/);
    assert.equal(canRun(makeBot(open, [mob(1, 'piglin', 5.5, 0.5)]), unseen), null);
    assert.equal(canRun(makeBot(open), { why: 'health 7', ...seen }), null);
    assert.equal(canRun(makeBot(open, [mob(1, 'piglin', 5.5, 0.5), mob(2, 'skeleton', 9.5, 3.5)]), seen), null);
    const shut = makeBot(open, [mob(1, 'piglin', 5.5, 0.5)]);
    for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const y of [64, 65]) shut.put.add(`${x},${y},${z}`);
    shut.put.add('0,66,0');
    assert.equal(canRun(shut, seen), null);
});
