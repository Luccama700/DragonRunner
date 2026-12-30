// Where it is safe to step and to dig in the Nether (src/agent/library/nether_safety.js): first the rules on a made-up
// world, then on the pathfinder's own search over real chunks, as goTo and collectBlocks use it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import * as skills from '../../src/agent/library/skills.js';
import { useVersion } from '../../src/utils/mcdata.js';
import {
    DROP_LIMIT, ESCAPE_REACH, kindOf, fallUnder, stepDanger, digDanger, digSpots, collectDanger, enclosed, feetCell, guardMovements, safeGround, lavaBy, keepOffLava, LOW_BRIDGE_COST,
    BRIDGE_FOE, bridgeStop, firmAt, overLava, lavaUnder, CROUCH_OVER_LAVA, openOnWay, mostlyOpen,
} from '../../src/agent/library/nether_safety.js';

const OPEN = new Set(['air', 'cave_air', 'lava', 'fire', 'nether_portal']);
/** A world of names: netherrack under y 0 and air above, unless set. null is a place that is not loaded. */
function world(fill = (x, y) => (y < 0 ? 'netherrack' : 'air')) {
    const set = new Map();
    const nameAt = (x, y, z) => (set.has(`${x},${y},${z}`) ? set.get(`${x},${y},${z}`) : fill(x, y, z));
    const blockAt = (x, y, z) => {
        const name = nameAt(x, y, z);
        return name === null ? null : { name, boundingBox: OPEN.has(name) ? 'empty' : 'block' };
    };
    blockAt.fill = (x1, y1, z1, x2, y2, z2, name) => {
        for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) set.set(`${x},${y},${z}`, name);
        return blockAt;
    };
    return blockAt;
}

// ---- the rules ----

test('kinds of block: lava, solid, open, and what is not loaded', () => {
    assert.equal(kindOf({ name: 'lava', boundingBox: 'empty' }), 'lava');
    assert.equal(kindOf({ name: 'basalt', boundingBox: 'block' }), 'solid');
    assert.equal(kindOf({ name: 'air', boundingBox: 'empty' }), 'open');
    assert.equal(kindOf(null), 'unknown');
});

test('a fall is counted to the ground, and into lava or past the limit is no ground', () => {
    const at = world().fill(1, -3, 0, 1, -1, 0, 'air').fill(2, -6, 0, 2, -1, 0, 'air').fill(3, -1, 0, 3, -1, 0, 'air').fill(3, -2, 0, 3, -2, 0, 'lava');
    assert.deepEqual(fallUnder(at, 0, 0, 0), { blocks: 0, onto: 'ground' });
    assert.deepEqual(fallUnder(at, 1, 0, 0), { blocks: 3, onto: 'ground' });
    assert.equal(fallUnder(at, 2, 0, 0).onto, 'void');
    assert.deepEqual(fallUnder(at, 3, 0, 0), { blocks: 1, onto: 'lava' });
    assert.equal(DROP_LIMIT, 3);
});

test('level ground is safe, and lava two blocks off is not beside it', () => {
    const at = world().fill(2, 0, 0, 2, 0, 0, 'lava');
    assert.equal(stepDanger(at, 0, 0, 0), null);
});

test('lava beside the feet, the head or the floor, straight or across a corner, is lava beside it', () => {
    for (const [x, y, z] of [[1, 0, 0], [0, 1, -1], [-1, -1, 0], [1, 0, 1], [-1, 1, -1], [1, -1, -1]]) {
        const at = world().fill(x, y, z, x, y, z, 'lava');
        assert.deepEqual(stepDanger(at, 0, 0, 0), { deadly: false, why: 'lava beside it' }, `lava at ${x}, ${y}, ${z}`);
    }
});

test('standing in lava, on lava or over a drop is deadly', () => {
    assert.equal(stepDanger(world().fill(0, 0, 0, 0, 0, 0, 'lava'), 0, 0, 0).why, 'in lava');
    assert.equal(stepDanger(world().fill(0, 1, 0, 0, 1, 0, 'lava'), 0, 0, 0).why, 'in lava');
    assert.equal(stepDanger(world().fill(0, -1, 0, 0, -1, 0, 'lava'), 0, 0, 0).why, 'lava under it');
    assert.equal(stepDanger(world().fill(0, -9, 0, 0, -1, 0, 'air'), 0, 0, 0).why, 'a drop under it');
    assert.equal(stepDanger(world((x, y) => (x > 5 ? null : y < 0 ? 'netherrack' : 'air')), 6, 0, 0).deadly, true);
    // a dip of two to come down into is not
    assert.equal(stepDanger(world().fill(0, -2, 0, 0, -1, 0, 'air'), 0, 0, 0), null);
});

test('a floor over lava is walked, as a sealed tunnel crosses lava on one', () => {
    const at = world().fill(-3, -2, -3, 3, -2, 3, 'lava');
    assert.equal(stepDanger(at, 0, 0, 0), null);
});

test('the edge of a ledge over a drop of more than 3, or over lava, is beside a drop; a drop of 3 is not', () => {
    const ledge = (depth, bottom = 'netherrack') => world((x, y) => (x <= 0 ? (y < 0 ? 'basalt' : 'air') : y < -depth - 1 ? bottom : y === -depth - 1 ? bottom : 'air'));
    // the delta of run 2: a basalt ledge over a lava lake 14 below
    assert.deepEqual(stepDanger(ledge(14, 'lava'), 0, 0, 0), { deadly: false, why: 'a drop beside it' });
    assert.equal(stepDanger(ledge(14, 'lava'), -1, 0, 0), null); // a step back from the edge
    assert.equal(stepDanger(ledge(DROP_LIMIT + 1), 0, 0, 0).why, 'a drop beside it');
    assert.equal(stepDanger(ledge(DROP_LIMIT), 0, 0, 0), null);
    assert.equal(stepDanger(ledge(1, 'lava'), 0, 0, 0).why, 'a drop beside it'); // a shallow pit, with lava in it
});

test('a drop behind a wall, or under a gap too low to fall through, is not beside the way', () => {
    const pit = () => world().fill(1, -9, -3, 3, -1, 3, 'air');
    assert.ok(stepDanger(pit(), 0, 0, 0));
    assert.equal(stepDanger(pit().fill(1, 0, -1, 1, 1, 1, 'netherrack'), 0, 0, 0), null);
    assert.equal(stepDanger(pit().fill(1, 1, -1, 1, 1, 1, 'netherrack'), 0, 0, 0), null);
});

test('a drop across a corner counts only where a body can slip past the corner', () => {
    const corner = () => world().fill(1, -9, 1, 1, -1, 1, 'air');
    assert.ok(stepDanger(corner(), 0, 0, 0));
    assert.equal(stepDanger(corner().fill(1, 0, 0, 1, 1, 0, 'netherrack').fill(0, 0, 1, 0, 1, 1, 'netherrack'), 0, 0, 0), null);
    assert.ok(stepDanger(corner().fill(1, 0, 0, 1, 1, 0, 'netherrack'), 0, 0, 0));
});

test('a step the pathfinder digs out of rock is judged as the place it will be', () => {
    const at = world(() => 'netherrack');
    assert.equal(stepDanger(at, 0, 0, 0), null);
    assert.equal(stepDanger(at.fill(1, 0, 0, 1, 0, 0, 'lava'), 0, 0, 0).why, 'lava beside it');
});

test('a dig that lets lava in, or opens onto lava or a drop, is not made', () => {
    assert.equal(digDanger(world(), 0, -1, 0), null);
    for (const [x, y, z] of [[1, -1, 0], [0, 0, 0], [0, -2, 0], [0, -1, -1]])
        assert.equal(digDanger(world().fill(x, y, z, x, y, z, 'lava'), 0, -1, 0), 'lava against it', `lava at ${x}, ${y}, ${z}`);
    // lava across a corner does not run in
    assert.equal(digDanger(world().fill(1, -1, 1, 1, -1, 1, 'lava'), 0, -1, 0), null);
    assert.equal(digDanger(world().fill(0, -3, 0, 0, -2, 0, 'air').fill(0, -4, 0, 0, -4, 0, 'lava'), 0, -1, 0), 'lava under it');
    assert.equal(digDanger(world().fill(0, -12, 0, 0, -2, 0, 'air'), 0, -1, 0), 'a drop under it');
    assert.equal(digDanger(world().fill(0, -4, 0, 0, -2, 0, 'air'), 0, -1, 0), null); // a pit of 3 under it
});

test('a block is dug from beside it, a block lower or higher, or from under it', () => {
    // a block in a wall: from in front of it with the feet level, or a block lower; from on the ground beside it
    const wall = world((x, y) => (y < 0 || x >= 1 ? 'netherrack' : 'air'));
    assert.deepEqual(digSpots(wall, 1, 0, 0), [[0, 0, 0]]);
    assert.deepEqual(digSpots(wall, 1, 1, 0), [[0, 0, 0]]);
    // the ground: from on top of the blocks round it
    assert.deepEqual(digSpots(world(), 0, -1, 0).length, 4);
    // a block in the ceiling, from under it
    assert.deepEqual(digSpots(world((x, y) => (y < 0 || y > 1 ? 'netherrack' : 'air')), 5, 2, 5), [[5, 0, 5]]);
    // one inside the rock has none
    assert.deepEqual(digSpots(world(() => 'netherrack'), 0, 0, 0), []);
});

test('netherrack at a ledge over lava is not collected where every place to dig it from is beside the drop', () => {
    // a ridge one wide along z, over a lava lake 14 below: the netherrack of its top can only be dug from on the ridge
    const ridge = () => world((x, y) => (x === 0 ? (y < 0 ? 'netherrack' : 'air') : y === -15 ? 'lava' : y < -15 ? 'netherrack' : 'air'));
    assert.equal(collectDanger(ridge(), 0, -1, 0), 'lava or a drop beside every place to dig it from');
    // with a safe place to stand beside it, it is taken
    assert.equal(collectDanger(ridge().fill(-3, -1, -3, -1, -1, 3, 'netherrack'), 0, -1, 0), null);
    // one in the rock, reached by digging, is left to the pathfinder's look at each step
    assert.equal(collectDanger(world(() => 'netherrack'), 0, 0, 0), null);
    // and its own dig is looked at first
    assert.equal(collectDanger(world().fill(1, -1, 0, 1, -1, 0, 'lava'), 0, -1, 0), 'lava against it');
});

test('a tunnel, its stairs and a small room are enclosed; a cavern floor, a ledge and an overhang are not', () => {
    const rock = () => world(() => 'netherrack');
    const tunnel = rock().fill(-10, 0, 0, 10, 1, 0, 'air');
    assert.ok(enclosed(tunnel, 0, 0, 0));
    assert.ok(enclosed(tunnel, 10, 0, 0)); // its last cell
    // two wide
    assert.ok(enclosed(rock().fill(-10, 0, 0, 10, 1, 1, 'air'), 0, 0, 0));
    // a step of stairs, with the headroom over it
    assert.ok(enclosed(rock().fill(0, 0, 0, 0, 2, 0, 'air').fill(1, 1, 0, 1, 3, 0, 'air'), 0, 0, 0));
    // the middle of a room five wide and three high
    assert.ok(enclosed(rock().fill(-2, 0, -2, 2, 2, 2, 'air'), 0, 0, 0));
    // a cell still to be dug through the rock
    assert.ok(enclosed(rock(), 3, 0, 3));
    // open ground under a far roof, a ledge along a cliff, an overhang with a wall on one side
    assert.ok(!enclosed(world(), 0, 0, 0));
    assert.ok(!enclosed(world((x, y) => (y < 0 || x < 0 ? 'netherrack' : 'air')), 0, 0, 0));
    assert.ok(!enclosed(world((x, y) => (y < 0 || x < 0 || (y === 2 && x < 3) ? 'netherrack' : 'air')), 0, 0, 0));
    // the first cell out of the mouth of a tunnel, into a cavern
    const mouth = rock().fill(-10, 0, 0, 0, 1, 0, 'air').fill(1, 0, -10, 20, 30, 10, 'air');
    assert.ok(enclosed(mouth, 0, 0, 0));
    assert.ok(!enclosed(mouth, 1, 0, 0));
    // a tunnel's end against a wall one thick: the wall's block is not to be dug, it would open a window
    const wall = rock().fill(-10, 0, 0, 0, 1, 0, 'air').fill(2, 0, -10, 20, 30, 10, 'air');
    assert.ok(!enclosed(wall, 1, 0, 0));
    assert.ok(enclosed(rock().fill(-10, 0, 0, 0, 1, 0, 'air').fill(3, 0, -10, 20, 30, 10, 'air'), 1, 0, 0));
    // a crawl space one high beside a cell in the rock is looked at without going round and round
    assert.ok(enclosed(rock().fill(-5, 0, 0, 5, 0, 0, 'air'), 0, 0, 1));
});

test('the feet are in the cell over a block lower than a full one', () => {
    const at = world().fill(0, 0, 0, 0, 0, 0, 'soul_sand');
    assert.deepEqual(feetCell(at, 0.5, 0.875, 0.5), [0, 1, 0]);
    assert.deepEqual(feetCell(world(), -0.5, 0, 2.5), [-1, 0, 2]);
});

// ---- on the pathfinder's own search, over real chunks ----

const require = createRequire(import.meta.url);
const { Movements, goals } = require('mineflayer-pathfinder');
const AStar = require('mineflayer-pathfinder/lib/astar.js');
const Move = require('mineflayer-pathfinder/lib/move.js');
const VERSION = '1.21.1';
const registry = require('prismarine-registry')(VERSION);
const Chunk = require('prismarine-chunk')(registry);
const World = require('prismarine-world')(registry);

/** A piece of the Nether 80 by 80, all air, and as much of a bot as the pathfinder's Movements ask about. */
function nether() {
    const w = new World(null).sync;
    for (let cx = -3; cx < 2; cx++) for (let cz = -3; cz < 2; cz++) w.setColumn(cx, cz, new Chunk({ minY: 0, worldHeight: 256 }), false);
    const fill = (x1, y1, z1, x2, y2, z2, name) => {
        const id = registry.blocksByName[name].defaultState;
        for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) w.setBlockStateId(new Vec3(x, y, z), id);
    };
    const bot = {
        registry, version: VERSION, world: w, entities: {},
        game: { minY: 0, height: 256, dimension: 'the_nether' },
        entity: { position: new Vec3(0.5, 40, 0.5), isInLava: false, effects: {} },
        inventory: { items: () => [] },
        blockAt: (pos) => w.getBlock(pos),
        pathfinder: { costOfFailures: () => 0, bestHarvestTool: () => null },
    };
    const at = (x, y, z) => {
        const pos = new Vec3(x, y, z);
        return w.getColumnAt(pos) ? registry.blocksByStateId[w.getBlockStateId(pos)] : null;
    };
    return { bot, fill, at };
}

function search(bot, movements, [x, y, z], goal) {
    const astar = new AStar(new Move(x, y, z, movements.countScaffoldingItems(), 0), movements, goal, 5000, 5000);
    let result = astar.compute();
    while (result.status === 'partial') result = astar.compute();
    return result;
}

/** Two platforms over a lava lake, joined by a ridge one wide (the short way) and by a walk three wide (the long way). */
function delta() {
    const n = nether();
    n.fill(-14, 20, -12, 14, 20, 14, 'lava');
    n.fill(-14, 21, -4, -5, 39, 10, 'basalt');
    n.fill(5, 21, -4, 14, 39, 10, 'basalt');
    n.fill(-4, 39, 0, 4, 39, 0, 'netherrack');
    n.fill(-4, 39, 6, 4, 39, 8, 'netherrack');
    return n;
}

test('over the delta the way goes by the walk three wide and never beside the drop, where the plain search takes the ridge', () => {
    const { bot, at } = delta();
    const plain = search(bot, new Movements(bot), [-8, 40, 0], new goals.GoalBlock(8, 40, 0));
    assert.equal(plain.status, 'success');
    assert.ok(plain.path.some(p => p.x === 0 && p.z === 0), 'the plain search crosses on the ridge');
    const cared = search(bot, guardMovements(new Movements(bot), at), [-8, 40, 0], new goals.GoalBlock(8, 40, 0));
    assert.equal(cared.status, 'success');
    assert.ok(cared.path.some(p => p.x === 0 && p.z === 7), 'by the middle of the walk');
    for (const p of cared.path) assert.equal(stepDanger(at, p.x, p.y, p.z), null, `stepped at ${p.x}, ${p.y}, ${p.z}`);
});

test('with ledges the ridge may be walked when it is the only way, but nothing by lava', () => {
    const { bot, at } = delta();
    const over = search(bot, guardMovements(new Movements(bot), at, { ledges: true }), [-8, 40, 0], new goals.GoalBlock(3, 40, 0));
    assert.equal(over.status, 'success');
    for (const p of over.path) assert.ok(!/lava/.test(stepDanger(at, p.x, p.y, p.z)?.why ?? ''), `by lava at ${p.x}, ${p.y}, ${p.z}`);
});

test('no search walks out on the ridge, not even the best path of one that fails', () => {
    const { bot, at } = delta();
    const out = search(bot, guardMovements(new Movements(bot), at), [-8, 40, 0], new goals.GoalBlock(3, 40, 0));
    assert.equal(out.status, 'noPath');
    for (const p of out.path) assert.equal(stepDanger(at, p.x, p.y, p.z), null, `stepped at ${p.x}, ${p.y}, ${p.z}`);
    // from the middle of it a search has no step at all: there is none that is safe
    const stuck = search(bot, guardMovements(new Movements(bot), at), [0, 40, 0], new goals.GoalBlock(-8, 40, 0));
    assert.equal(stuck.status, 'noPath');
    assert.equal(stuck.path.length, 0);
});

test('a bot left in the middle of the ridge gets off it to the nearest safe ground, and only within reach', () => {
    const { bot, at } = delta();
    const off = search(bot, guardMovements(new Movements(bot), at, { escape: true }), [1, 40, 0], safeGround(at));
    assert.equal(off.status, 'success');
    const end = off.path.at(-1);
    assert.equal(stepDanger(at, end.x, end.y, end.z), null);
    assert.ok(end.x >= 5, 'off at the near end of the ridge');
    assert.ok(off.path.length <= ESCAPE_REACH + 1);
    // along a ridge that is longer than the reach there is none, and the best path of that is not to be walked
    const long = nether();
    long.fill(-14, 20, -12, 14, 20, 14, 'lava');
    long.fill(-14, 39, 0, 14, 39, 0, 'netherrack');
    long.fill(-14, 21, 6, 14, 39, 8, 'basalt');
    const far = search(long.bot, guardMovements(new Movements(long.bot), long.at, { escape: true }), [0, 40, 0], safeGround(long.at));
    assert.equal(far.status, 'noPath');
    // and the plain search from there takes no step
    assert.equal(search(long.bot, guardMovements(new Movements(long.bot), long.at), [0, 40, 0], new goals.GoalBlock(12, 40, 0)).path.length, 0);
});

/** Rock with a tunnel one wide and two high along x, from -10 to 5, that comes out into a cavern at x 6. */
function tunnelWorld() {
    const n = nether();
    n.fill(-14, 30, -6, 14, 60, 6, 'netherrack');
    n.fill(-10, 40, 0, 5, 41, 0, 'air');
    n.fill(6, 40, -6, 14, 60, 6, 'air');
    return n;
}

test('kept to the tunnel, a way along it is found and a way out of it is not', () => {
    const { bot, at } = tunnelWorld();
    const walk = () => { const m = new Movements(bot); m.canDig = false; return m; };
    const inside = search(bot, guardMovements(walk(), at, { tunnel: true }), [-8, 40, 0], new goals.GoalBlock(4, 40, 0));
    assert.equal(inside.status, 'success');
    for (const p of inside.path) assert.ok(enclosed(at, p.x, p.y, p.z), `out of the tunnel at ${p.x}`);
    assert.equal(search(bot, guardMovements(walk(), at, { tunnel: true }), [-8, 40, 0], new goals.GoalBlock(10, 40, 0)).status, 'noPath');
    // let out, it goes
    assert.equal(search(bot, guardMovements(walk(), at), [-8, 40, 0], new goals.GoalBlock(10, 40, 0)).status, 'success');
});

test('kept to the tunnel, a search that may dig does not dig its way out into the cavern either', () => {
    const { bot, at } = tunnelWorld();
    const movements = guardMovements(new Movements(bot), at, { tunnel: true });
    const astar = new AStar(new Move(-8, 40, 0, 0, 0), movements, new goals.GoalBlock(10, 40, 0), 1500, 1500);
    let result = astar.compute();
    while (result.status === 'partial') result = astar.compute();
    assert.notEqual(result.status, 'success');
    for (const p of result.path) assert.ok(enclosed(at, p.x, p.y, p.z), `out of the tunnel at ${p.x}, ${p.y}, ${p.z}`);
});

test('kept to a tunnel behind a wall, a search that may dig leaves the wall standing: no window onto the cavern', () => {
    // as tunnel_goto: the tunnel runs past the cavern behind a wall two thick, and the goal is across the cavern
    const n = nether();
    n.fill(-14, 30, -8, 14, 60, 8, 'netherrack');
    n.fill(-10, 40, -6, 10, 41, -6, 'air'); // the tunnel, along x
    n.fill(-8, 40, -3, 8, 50, 6, 'air'); // the cavern, z -3 on: the wall is z -5 and -4
    const astar = new AStar(new Move(0, 40, -6, 0, 0), guardMovements(new Movements(n.bot), n.at, { tunnel: true }), new goals.GoalBlock(0, 40, 4), 1500, 1500);
    let result = astar.compute();
    while (result.status === 'partial') result = astar.compute();
    assert.notEqual(result.status, 'success');
    // nothing the way stands in or digs touches the cavern, on a side, over or under
    const cavern = (x, y, z) => x >= -8 && x <= 8 && y >= 40 && y <= 50 && z >= -3 && z <= 6;
    const touches = (x, y, z) => [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([dx, dy, dz]) => cavern(x + dx, y + dy, z + dz));
    assert.ok(result.path.length > 0);
    for (const p of result.path) {
        assert.ok(!touches(p.x, p.y, p.z) && !touches(p.x, p.y + 1, p.z), `stood in a window at ${p.x}, ${p.y}, ${p.z}`);
        for (const b of p.toBreak ?? []) assert.ok(!touches(b.x, b.y, b.z), `dug a window at ${b.x}, ${b.y}, ${b.z}`);
    }
    // the wall's first block may be dug, its last not
    assert.ok(enclosed(n.at, 0, 40, -5));
    assert.ok(!enclosed(n.at, 0, 40, -4));
});

test('a block with lava under it is not dug by the pathfinder, which by itself only looks above and beside', () => {
    const { bot, fill, at } = nether();
    fill(-5, 30, -5, 5, 39, 5, 'netherrack');
    fill(0, 38, 0, 0, 38, 0, 'lava');
    const block = bot.blockAt(new Vec3(0, 39, 0));
    assert.equal(new Movements(bot).safeToBreak(block), true);
    assert.equal(guardMovements(new Movements(bot), at).safeToBreak(block), false);
    assert.equal(guardMovements(new Movements(bot), at).safeToBreak(bot.blockAt(new Vec3(2, 39, 2))), true);
});

test('the judgements are made again with each slice of a search', () => {
    const { bot, fill, at } = nether();
    fill(-5, 30, -5, 5, 39, 5, 'netherrack');
    const movements = guardMovements(new Movements(bot), at);
    const steps = () => movements.getNeighbors(new Move(0, 40, 0, 0, 0)).length;
    movements.startBlockCache();
    const before = steps();
    fill(2, 40, -2, 2, 40, 2, 'lava'); // a stream of lava comes along beside it
    assert.equal(steps(), before);
    movements.startBlockCache();
    assert.ok(steps() < before);
});

// ---- the stop for health of a goTo command (skills.js, withCare), on a pathfinder that walks until it is stopped ----

useVersion(VERSION);

/** A bot of nether() with the events of health, whose pathfinder finds a way at once and walks it until its goal is taken away. */
function walker({ command = true, dimension = 'overworld', tunnel = null } = {}) {
    const n = nether();
    n.fill(-20, 30, -20, 20, 39, 20, 'netherrack');
    if (tunnel !== null) { // the bot stands in a portal: with a tunnel of rock on both its sides, or in the open
        if (tunnel) { n.fill(-6, 40, -10, 6, 46, 10, 'netherrack'); n.fill(0, 40, -9, 0, 41, 9, 'air'); }
        n.fill(-1, 39, 0, 2, 43, 0, 'obsidian');
        n.fill(0, 40, 0, 1, 42, 0, 'nether_portal');
    }
    const bot = Object.assign(new EventEmitter(), n.bot, { health: 20, food: 20, output: '', interrupt_code: false });
    bot.game = { ...bot.game, dimension, gameMode: 'survival' };
    bot.goto_command = command ? { open: true } : null;
    let stop = null;
    bot.walking = new Promise(resolve => { bot.walks = resolve; });
    Object.assign(bot.pathfinder, {
        thinkTimeout: 5000, tickTimeout: 40, searchRadius: -1,
        getPathTo: () => ({ status: 'success', path: [] }),
        * getPathFromTo() { yield { result: { status: 'success', path: [], cost: 0 } }; },
        setMovements() {},
        setGoal(goal) { if (goal === null && stop) { const s = stop; stop = null; s(new Error('The goal was changed before it could be completed!')); } },
        stop() { this.setGoal(null); },
        goto: () => new Promise((resolve, reject) => { stop = reject; bot.walks(); }),
    });
    return bot;
}
const hurt = (bot, health) => { bot.health = health; bot.lastDamageTime = Date.now(); bot.emit('health'); };

test('(4.8) a goTo with open in the Nether that finds no way ends and says so, and walks and digs nothing; in the Overworld it goes on as before', async () => {
    const lost = (dimension) => {
        const bot = walker({ dimension });
        bot.pathfinder.getPathTo = () => ({ status: 'noPath', path: [] });
        bot.pathfinder.getPathFromTo = function* () { yield { result: { status: 'noPath', path: [], cost: 0 } }; };
        let walked = false;
        const goto = bot.pathfinder.goto;
        bot.pathfinder.goto = (...args) => { walked = true; return goto(...args); };
        return { bot, walked: () => walked };
    };
    const hot = lost('the_nether');
    await assert.rejects(skills.goToGoal(hot.bot, new goals.GoalBlock(10, 40, 0)), (err) => err.name === 'NoOpenWay' && /did not go and nothing was dug/.test(err.message));
    assert.equal(hot.walked(), false);
    assert.doesNotMatch(hot.bot.output, /destructive movements/);
    const over = lost('overworld');
    const walk = skills.goToGoal(over.bot, new goals.GoalBlock(10, 40, 0));
    await over.bot.walking;
    assert.match(over.bot.output, /attempting to navigate anyway using destructive movements/);
    over.bot.interrupt_code = true; over.bot.pathfinder.setGoal(null);
    await walk.catch(() => {});
});

test('a goTo command stops when health falls under 10 from a hurt, and says so', async () => {
    const bot = walker();
    const walk = skills.goToGoal(bot, new goals.GoalBlock(10, 40, 0));
    await bot.walking;
    hurt(bot, 14); // still above it
    hurt(bot, 15); // and healing is no hurt
    await new Promise(resolve => setTimeout(resolve, 50));
    hurt(bot, 8);
    await assert.rejects(walk, (err) => err.name === 'BrokeOff' && /health fell to 8 of 20 while being hurt/.test(err.message));
    assert.equal(bot.walk_care, null);
    assert.equal(bot.listenerCount('health'), 0);
});

test('a walk that is no goTo command (a mode\'s, the fortress search) is not stopped for health', async () => {
    const bot = walker({ command: false });
    const walk = skills.goToGoal(bot, new goals.GoalBlock(10, 40, 0));
    await bot.walking;
    hurt(bot, 6);
    let settled = false;
    walk.then(() => { settled = true; }, () => { settled = true; });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(settled, false);
    assert.equal(bot.listenerCount('health'), 0);
    bot.interrupt_code = true; bot.pathfinder.setGoal(null);
    await walk.catch(() => {});
});

test('nor while something else that saves the bot has the keys', async () => {
    const bot = walker();
    const walk = skills.goToGoal(bot, new goals.GoalBlock(10, 40, 0));
    await bot.walking;
    bot.towering = true;
    hurt(bot, 6);
    let settled = false;
    walk.then(() => { settled = true; }, () => { settled = true; });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(settled, false);
    bot.interrupt_code = true; bot.pathfinder.setGoal(null);
    await walk.catch(() => {});
});

test('a walk ends when the bot comes into another world, with care and without', async () => {
    for (const command of [true, false]) {
        const bot = walker({ command });
        const walk = skills.goToGoal(bot, new goals.GoalBlock(10, 40, 0));
        await bot.walking;
        bot.emit('game'); // a change of the game mode sends this too
        let settled = false;
        walk.then(() => { settled = true; }, () => { settled = true; });
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(settled, false, 'the same world: the walk goes on');
        bot.game.dimension = 'the_end';
        bot.emit('game');
        await assert.rejects(walk, (err) => err.name === 'BrokeOff' && /another world, the_end/.test(err.message));
        assert.equal(bot.listenerCount('game'), 0);
    }
});

test('goToPosition does not go on in hops in another world, and names no distance to a place in the old one', async () => {
    const bot = Object.assign(walker({ command: false }), { modes: { isOn: () => false } });
    let walks = 0;
    const { goto } = bot.pathfinder;
    bot.pathfinder.goto = (...args) => { walks++; return goto(...args); };
    const walk = skills.goToPosition(bot, 15, 40, 0);
    await bot.walking;
    bot.game.dimension = 'the_nether';
    bot.emit('game');
    assert.equal(await walk, false);
    assert.equal(walks, 1);
    assert.match(bot.output, /Stopped the walk: you came through into another world, the_nether/);
    assert.doesNotMatch(bot.output, /blocks away/);
});

test('the frame of a portal in the open is no closed tunnel, one that goes on from the portal is', async () => {
    for (const tunnel of [false, true]) {
        const bot = walker({ dimension: 'the_nether', tunnel });
        bot.goto_command = { open: false };
        bot.interrupt_code = false;
        let care = null;
        const { setMovements } = bot.pathfinder;
        bot.pathfinder.setMovements = (m) => { care ??= bot.walk_care?.tunnel; setMovements(m); };
        const walk = skills.goToGoal(bot, new goals.GoalBlock(0, 40, 8)).catch(() => {});
        await Promise.race([bot.walking, new Promise(resolve => setTimeout(resolve, 1500))]);
        care ??= bot.walk_care?.tunnel;
        bot.interrupt_code = true; bot.pathfinder.setGoal(null);
        await walk;
        assert.equal(care, tunnel, tunnel ? 'the tunnel from the portal was not kept to' : 'the portal counted as a tunnel');
    }
});

test('the search for a fortress takes no step beside lava, crosses a sea of it a block above, and gets off a shore it starts on', () => {
    const at = world().fill(1, -1, -9, 9, -1, 9, 'lava');
    assert.deepEqual([[-1, 0], [0, 0], [3, 0], [3, 1], [3, 2]].map(([x, y]) => lavaBy(at, x, y, 0)), [null, 'beside', 'in', 'under', null]);
    const steps = (from, ...to) => keepOffLava({ getNeighbors: () => to.map(([x, y]) => ({ x, y, z: 0, cost: 1 })) }, at).getNeighbors(from);
    assert.deepEqual(steps({ x: -1, y: 0, z: 0 }, [0, 0], [0, 1], [-2, 0]).map(m => [m.x, m.y, m.cost]), [[0, 1, 1], [-2, 0, 1]]);
    assert.deepEqual(steps({ x: 0, y: 1, z: 0 }, [1, 1], [1, 2], [1, 0]).map(m => [m.y, m.cost]), [[1, 1 + LOW_BRIDGE_COST], [2, 1]]);
    // from the shore: along it, but never in, and only so far
    const off = steps({ x: 0, y: 0, z: 0 }, [0, 0], [1, 0], [-1, 0]);
    assert.deepEqual(off.map(m => [m.x, m.off_lava]), [[0, 1], [-1, undefined]]);
    assert.equal(steps({ x: 0, y: 0, z: 0, off_lava: ESCAPE_REACH }, [0, 0]).length, 0);
});

// ---- (r4, 29 Dec) a bridge and a mob: one was struck at the end of its bridge over the lava sea, stood there, and the next blow sent it down ----

test('with a mob within 8 blocks no block is laid over a drop or lava, and nobody stands at an edge; with none near, or on firm ground, the walk goes on', () => {
    // an island of netherrack up to x 0 at y 39, the lava sea 40 blocks under it, a bridge block at x 1
    const at = world((x, y) => (y <= 0 ? 'lava' : y < 40 && x <= 0 ? 'netherrack' : 'air'));
    at.fill(1, 39, 0, 1, 39, 0, 'cobblestone');
    const bridging = { x: 2, y: 40, z: 0, place: true };
    assert.equal(bridgeStop(at, [-5, 40, 0], bridging, 6), 'the end of a bridge');
    assert.equal(bridgeStop(at, [-5, 40, 0], bridging, BRIDGE_FOE + 1), null);
    assert.equal(bridgeStop(at, [-5, 40, 0], bridging, null), null);
    // a step that lays nothing, from firm ground: it goes on
    assert.equal(bridgeStop(at, [-5, 40, 0], { x: -4, y: 40, z: 0, place: false }, 3), null);
    // a block laid on the ground, to step up: no bridge
    assert.equal(bridgeStop(at, [-5, 40, 0], { x: -5, y: 41, z: 0, place: true }, 3), null);
    // on the bridge's block, and at the island's rim: an edge
    assert.equal(bridgeStop(at, [1, 40, 0], null, 5), 'a drop beside it');
    assert.equal(bridgeStop(at, [0, 40, 0], null, 5), 'a drop beside it');
    assert.equal(bridgeStop(at, [0, 40, 0], null, 12), null);
    // firm ground is the island, not the bridge's block and not the air
    assert.equal(firmAt(at, -1, 40, 0), true);
    assert.equal(firmAt(at, 1, 40, 0), false);
    assert.equal(firmAt(at, 2, 40, 0), false);
});

test('lava is found far under a bridge and beside an edge, and not under firm ground', () => {
    const at = world((x, y) => (y <= 0 ? 'lava' : y < 40 && x <= 0 ? 'netherrack' : 'air'));
    at.fill(1, 39, 0, 3, 39, 0, 'cobblestone');
    assert.equal(fallUnder(at, 2, 39, 0).onto, 'void'); // too deep for the walk's own rule
    assert.equal(lavaUnder(at, 2, 40, 0), true);  // on the bridge
    assert.equal(lavaUnder(at, 0, 40, 5), false); // the island's rim is no bridge: rock under it
    assert.equal(lavaUnder(at, 4, 40, 0), true);  // and in the air past its end
    assert.equal(lavaUnder(at, -3, 40, 0), false);
    assert.equal(lavaUnder(at, 2, 40, 0, 20), false); // only as far as looked
});

test('a walk in the Nether stops for a piglin within 8 blocks at an edge, stands it off, and goes on when it is gone', async () => {
    const bot = walker({ command: false, dimension: 'the_nether' });
    // a pit of lava beside where it stands
    for (let x = 1; x <= 3; x++) for (let y = 30; y <= 39; y++) bot.world.setBlockStateId(new Vec3(x, y, 0), registry.blocksByName[y === 30 ? 'lava' : 'air'].defaultState);
    const looks = [], keys = [];
    let gotos = 0;
    const goto = bot.pathfinder.goto;
    Object.assign(bot, { clearControlStates() {}, setControlState: (key, on) => keys.push(`${key}:${on}`), lookAt: async (p) => { looks.push(p.clone()); }, look: async () => {}, inventory: { items: () => [], slots: {} } });
    // the way off the edge (getToSafeGround) is there at once; the walk itself goes until it is stopped
    bot.pathfinder.goto = (goal) => { if (!(goal instanceof goals.GoalBlock)) return Promise.resolve(); gotos++; return goto(goal); };
    bot.pathfinder.nextStep = () => '';
    const walk = skills.goToGoal(bot, new goals.GoalBlock(-10, 40, 0));
    await bot.walking;
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal(gotos, 1, 'nobody near: it walks');
    bot.entities[7] = { id: 7, name: 'piglin', type: 'hostile', position: new Vec3(-5.5, 40, 0.5), height: 1.95, width: 0.6, isValid: true, metadata: [] };
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.match(bot.output, /Stopped at (a drop|lava) beside it: a piglin is 6 blocks away\. No bridge with it near/);
    assert.equal(gotos, 1, 'no step while it is there');
    assert.ok(keys.includes('sneak:true'), 'crouched at the edge');
    assert.ok(looks.some(p => p.x < -4), 'turned to the piglin');
    delete bot.entities[7];
    await new Promise(resolve => setTimeout(resolve, 800));
    assert.equal(gotos, 2, 'gone: the way again');
    bot.interrupt_code = true; bot.pathfinder.setGoal(null);
    await walk.catch(() => {});
});

// switched off on 29 Dec 13:40 (CROUCH_OVER_LAVA in nether_safety.js): a dry run stood still at a lava gap. The test stays for when it is on again
test('on a bridge over lava a walk goes crouched and without sprint or hops, and lets go on firm ground', { skip: !CROUCH_OVER_LAVA && 'the crouch over lava is switched off' }, async () => {
    const bot = walker({ command: false, dimension: 'the_nether' });
    // the lava sea 9 blocks under a bridge a block wide, from x 1 on
    for (let x = 1; x <= 12; x++) for (let z = -3; z <= 3; z++) for (let y = 30; y <= 39; y++)
        bot.world.setBlockStateId(new Vec3(x, y, z), registry.blocksByName[y === 30 ? 'lava' : y === 39 && z === 0 ? 'cobblestone' : 'air'].defaultState);
    const keys = {};
    Object.assign(bot, { clearControlStates() {}, setControlState: (key, on) => { keys[key] = on; } });
    bot.entity.onGround = true;
    bot.pathfinder.sprintJump = true;
    const walk = skills.goToGoal(bot, new goals.GoalBlock(10, 40, 0));
    await bot.walking;
    const listening = bot.listenerCount('physicsTick'); // with the rim guard, which stays
    bot.emit('physicsTick');
    assert.equal(keys.sneak, undefined, 'on the rock: as it walks');
    bot.entity.position = new Vec3(5.5, 40, 0.5);
    bot.emit('physicsTick');
    assert.deepEqual([keys.sneak, keys.sprint, bot.pathfinder.sprintJump], [true, false, false]);
    bot.entity.position = new Vec3(-2.5, 40, 0.5);
    bot.emit('physicsTick');
    assert.deepEqual([keys.sneak, bot.pathfinder.sprintJump], [false, true]);
    bot.entity.position = new Vec3(5.5, 40, 0.5);
    bot.emit('physicsTick');
    bot.interrupt_code = true; bot.pathfinder.setGoal(null);
    await walk.catch(() => {});
    assert.deepEqual([keys.sneak, bot.pathfinder.sprintJump, bot.listenerCount('physicsTick')], [false, true, listening - 1], 'and at the end of the walk');
});

// ---- (r4, 29 Dec) a closed tunnel through the open is a walk: twelve of them laid 1,090 blocks and wore out the diamond pickaxe ----

test('a closed tunnel the player asks for over open ground is refused as a walk; through rock, away from a mob or when hurt it is dug', () => {
    // open ground at y 40 to x 30, solid rock from x 31 on
    const at = world((x, y) => (y < 40 || x > 30 ? 'netherrack' : 'air'));
    assert.deepEqual(openOnWay(at, [0, 40, 0], [30, 40, 0]), { cells: 30, open: 30 });
    assert.equal(mostlyOpen(openOnWay(at, [0, 40, 0], [30, 40, 0])), true);
    assert.equal(mostlyOpen(openOnWay(at, [31, 40, 0], [70, 40, 0])), false, 'through the rock');
    assert.equal(mostlyOpen(openOnWay(at, [20, 40, 0], [60, 40, 0])), false, 'a quarter of it open');
    assert.equal(mostlyOpen(openOnWay(at, [0, 40, 0], [4, 40, 0])), false, 'a few steps: a cell to eat in');
    assert.equal(mostlyOpen(openOnWay(at, [0, 40, 0], [30, 40, 0], { known: () => false })), false, 'only what it has seen to be open');
    assert.deepEqual(openOnWay(at, [0, 40, 0], [200, 40, 0]).cells, 48);
    // the command's own check, on a world of chunks
    const n = nether();
    n.fill(-20, 30, -20, 20, 39, 20, 'netherrack');
    const bot = Object.assign(n.bot, { health: 20 });
    assert.match(skills.walkNotTunnel(bot, 15, 40, 0), /^NOT TUNNELLED: 15 of the first 15 blocks[^]*Walk there: goTo/);
    assert.equal(skills.walkNotTunnel(bot, 15, 40, 0, false), null, 'an open tunnel was asked for');
    assert.equal(skills.walkNotTunnel(bot, 0, 20, 15), null, 'down into the rock');
    assert.equal(skills.walkNotTunnel(Object.assign(bot, { health: 8 }), 15, 40, 0), null, 'hurt: the way out of a fight');
    bot.health = 20;
    bot.entities[7] = { id: 7, name: 'wither_skeleton', type: 'hostile', position: new Vec3(6.5, 40, 0.5), isValid: true, metadata: [] };
    assert.equal(skills.walkNotTunnel(bot, 15, 40, 0), null, 'and with a mob at it');
    assert.equal(skills.walkNotTunnel(Object.assign(n.bot, { entities: {}, game: { ...n.bot.game, dimension: 'overworld' } }), 15, 40, 0), null);
});

test('the crouch over lava is off: no walk is held crouched by it', () => {
    const at = world((x, y) => (y <= 0 ? 'lava' : y === 39 ? 'cobblestone' : 'air'));
    assert.equal(lavaUnder(at, 2, 40, 0), true);
    assert.equal(overLava(at, 2, 40, 0), CROUCH_OVER_LAVA);
    assert.equal(CROUCH_OVER_LAVA, false);
});
