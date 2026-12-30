// By the frames of an end portal (src/agent/library/by_the_portal.js): clear of the lava, on a room drawn here as the game builds it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import '../../src/agent/commands/index.js'; // before the library: the two import each other
import { clickOn, edgesToLook, lavaCost, lavaOnFloor, placeForFrames } from '../../src/agent/library/by_the_portal.js';
import { kindOf, wayOutOfCell } from '../../src/agent/library/portal_room.js';
import { enterEndPortal } from '../../src/agent/library/end.js';

const block = (name, top) => ({ name, boundingBox: top ? 'block' : 'empty', shapes: top ? [[0, 0, 0, 1, top, 1]] : [], getProperties: () => ({}) });
const AIR = block('cave_air', 0), BRICK = block('stone_bricks', 1), FRAME = block('end_portal_frame', 0.8125), LAVA = block('lava', 0);
const M = new Vec3(0, 20, 0); // the middle, at the height of the frames; the door is to the south
/** The room: floor at 17, pool with its wall at 18, frames at 20, the platform before them at z 3 with steps up to it. */
function room(changes = {}) {
    return (x, y, z) => {
        const own = changes[`${x},${y},${z}`];
        if (own) return own;
        const ring = Math.max(Math.abs(x), Math.abs(z)), corner = Math.abs(x) === 2 && Math.abs(z) === 2;
        if (Math.abs(x) > 4 || z < -4 || z > 9 || y <= 17 || y >= 25) return BRICK;
        if (y === 18 && ring === 2) return BRICK;
        if (y === 18 && ring < 2) return LAVA;
        if (y === 20 && ring === 2 && !corner) return FRAME;
        if (Math.abs(x) <= 1 && z >= 3 && z <= 6 && y <= 20 - Math.max(0, z - 4)) return BRICK; // the platform at z 3 and 4, then the steps
        return AIR;
    };
}
const mapOf = (look) => ({ at: (x, y, z) => { const b = look(x, y, z); return { kind: kindOf(b), brick: /brick/.test(b.name), name: b.name }; } });
const FRAMES = [-1, 0, 1].flatMap(i => [new Vec3(i, 20, -2), new Vec3(i, 20, 2), new Vec3(-2, 20, i), new Vec3(2, 20, i)]);

test('all twelve frames are in reach from places clear of the lava', () => {
    const look = room(), map = mapOf(look), cost = lavaCost(look, M);
    let here = { x: 0, y: 21, z: 3 }, left = FRAMES, stops = 0;
    while (left.length && stops++ < 6) {
        const best = placeForFrames(map, look, here, left, M);
        assert.ok(best, `nothing for ${left.length} frames`);
        here = { x: best.cell.x, y: best.cell.y, z: best.cell.z };
        assert.ok(cost(here.x, here.y, here.z) < Infinity);
        assert.ok(Math.max(Math.abs(here.x), Math.abs(here.z)) > 2, 'not over the pool or on the frames');
        left = left.filter(f => !clickOn(look, new Vec3(here.x + 0.5, here.y + 1.62, here.z + 0.5), f));
    }
    assert.equal(left.length, 0);
    assert.ok(stops <= 4);
});

test('no walk leads beside lava that has run out over the floor', () => {
    const look = room({ '3,18,0': LAVA }), cost = lavaCost(look, M); // the wall of the pool was open there
    assert.equal(cost(4, 18, 0), Infinity);
    assert.equal(cost(3, 18, 1), Infinity);
    assert.ok(cost(0, 21, 3) < Infinity, 'the platform is above it');
    assert.ok(lavaCost(room(), M)(3, 18, 0) > 0, 'beside the whole wall it is only a last choice');
});

test('shut in by lava on the floor: it sees which to dam, and with the looser rule it still finds a place', () => {
    // it stands in the corner by the pool, with lava run in on both sides
    const at = { x: -3, y: 18, z: 3 }, look = room({ '-3,18,2': LAVA, '-3,18,1': LAVA, '-2,18,3': LAVA, '-4,18,2': LAVA }), map = mapOf(look);
    const far = FRAMES.filter(f => f.z === -2);
    assert.equal(placeForFrames(map, look, at, far, M), null, 'nothing by the strict rule: this is where a bot stood until the time was over');
    const lava = lavaOnFloor(look, at, M);
    assert.equal(lava.length, 4);
    assert.ok(lava.every(p => Math.max(Math.abs(p.x), Math.abs(p.z)) > 1), 'not the pool itself');
    const dammed = room({ '-3,18,2': BRICK, '-3,18,1': BRICK, '-2,18,3': BRICK, '-4,18,2': BRICK });
    assert.ok(placeForFrames(mapOf(dammed), dammed, at, FRAMES, M), 'with blocks in it there is a way again');
    const beside = room({ '-4,18,0': LAVA }); // lava by the only way past the pool
    assert.equal(lavaCost(beside, M)(-3, 18, 0), Infinity);
    assert.equal(lavaCost(beside, M, true)(-3, 18, 0), 40);
    assert.equal(lavaCost(beside, M, true)(-4, 18, 0), Infinity, 'never into it');
});

test('shut in by its own cobblestone beside the pool, four frames empty: it opens the side away from pool and lava', () => {
    const COBBLE = block('cobblestone', 1), at = { x: -3, y: 18, z: 2 };
    const cell = { '-4,18,2': COBBLE, '-3,18,3': COBBLE, '-4,19,2': COBBLE, '-2,19,2': COBBLE, '-3,19,3': COBBLE, '-3,20,2': COBBLE, '-3,18,1': COBBLE, '-3,19,1': COBBLE };
    const look = room({ ...cell, '-3,18,0': LAVA }), map = mapOf(look), left = [new Vec3(-2, 20, -1), new Vec3(2, 20, 1), new Vec3(0, 20, 2), new Vec3(1, 20, 2)];
    assert.equal(placeForFrames(map, look, at, left, M)?.cell.prev ?? null, null, 'it can not go anywhere');
    const way = wayOutOfCell(map, at, lavaCost(look, M, true));
    assert.equal(way.dig.length, 2);
    assert.notDeepEqual(way.to, { x: -3, y: 18, z: 1 }, 'not toward the lava');
    assert.notDeepEqual(way.to, { x: -2, y: 18, z: 2 }, 'not onto the pool');
    const open = room({ ...cell, '-3,18,0': LAVA, ...Object.fromEntries(way.dig.map(p => [`${p.x},${p.y},${p.z}`, AIR])) });
    assert.ok(placeForFrames(mapOf(open), open, at, left, M).cell.prev, 'and from there it goes on');
    assert.equal(wayOutOfCell(mapOf(room()), at), null, 'not shut in');
});

test('without a respawn point it does not go into the End, whatever the override', async () => {
    const bot = { game: { dimension: 'overworld' }, output: '', entity: { position: new Vec3(0, 60, 0) }, registry: { blocksByName: {} }, findBlocks: () => [], blockAt: () => null };
    assert.equal(await enterEndPortal(bot, true), false);
    assert.match(bot.output, /Not going into the End: no bed by the portal/);
    assert.match(bot.output, /without_spawn/);
});

test('the floor beside the stairs was never seen: from the edges it is, and the free side leads to the last frames', () => {
    // as in a room where it stood for good: lava out of the broken wall on one side, the other side free, and that floor not known
    const lava = {};
    for (const [x, z] of [[3, -1], [3, 0], [3, 1], [4, 0], [2, -1], [2, 0], [2, 1], [2, 2]]) lava[`${x},18,${z}`] = LAVA;
    const look = room(lava), all = mapOf(look), seen = new Set();
    const hidden = (x, y, z) => y <= 19 && Math.abs(x) >= 2 && Math.abs(x) <= 3 && z >= 2 && !seen.has(Math.sign(x)); // under the edges
    const map = { at: (x, y, z) => hidden(x, y, z) ? null : all.at(x, y, z) }, at = { x: 0, y: 20, z: 5 }, left = FRAMES.filter(f => f.z === -2);
    assert.equal(placeForFrames(map, look, at, left, M), null, 'as it was');
    const edges = edgesToLook(map, look, at, M);
    assert.ok(edges.some(c => c.x === -1) && edges.some(c => c.x === 1), 'both sides');
    assert.ok(edges.every(c => c.y >= 20 && c.z >= 3), 'on the platform and its stairs');
    for (const c of edges) seen.add(Math.sign(c.x));
    const best = placeForFrames(map, look, at, left, M);
    assert.ok(best?.count >= 1);
    const way = [];
    for (let c = best.cell; c; c = c.prev) way.push(c);
    assert.ok(way.every(c => c.x <= 1), 'round the free side');
});
