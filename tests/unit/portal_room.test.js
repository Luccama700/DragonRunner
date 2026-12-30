// The search for the portal room on honest sight (src/agent/library/portal_room.js): what it makes of a map of seen cells.
// Whole searches through real strongholds are in tests/agent/portal_scene.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { blastNear, guardDigs } from '../../src/agent/combat.js';
import '../../src/agent/commands/index.js'; // before the library: the two import each other
import { stillOpen, roofed, startAgain, barredDoors, seenThrough, amongBricks, heightsIn, isInside, noteBricks, deepest, goesUp, groundOver, OPEN, FULL, SHUT, WET, besideWater, edgeOfHole, creeperBy, creeperFirst, digPlan, follow, goalAt, enemyBy, nobodyNear, overCave, LIDS, ASIDE, mobHasWay, holeBehind, nearerPlace, shutsNow, nextOpening, ringOf, walkable, wayTo, withoutRoutine, cellKey, dueAgain, AGAIN_AFTER, firstPlace } from '../../src/agent/library/portal_room.js';

const AIR = { kind: OPEN, brick: false, name: 'cave_air' }, BRICK = { kind: FULL, brick: true, name: 'stone_bricks' };
const STONE = { kind: FULL, brick: false, name: 'stone' }, DOOR = { kind: SHUT, brick: true, name: 'iron_door' };
/** A map of drawn floors: { height: rows along z, each a string along x }. '#' bricks, '.' air, 's' stone, 'D' a door, '?' or nothing not seen. */
function drawn(floors) {
    const cells = { '#': BRICK, '.': AIR, s: STONE, D: DOOR };
    return { at: (x, y, z) => cells[floors[y]?.[z]?.[x]] ?? null };
}
const corridor = (body) => { const n = body.length, wall = '#'.repeat(n); return { 0: [wall, wall, wall], 1: [wall, body, wall], 2: [wall, body, wall], 3: [wall, wall, wall] }; };

test('the frames that were seen give the whole ring, or nothing when they leave it open', () => {
    const ring = ringOf([{ x: 8, y: 30, z: 9, facing: 'south' }, { x: 6, y: 30, z: 12, facing: 'east' }]); // the middle is 8, 11
    assert.equal(ring.length, 12);
    assert.ok(ring.some(p => p.x === 10 && p.z === 10) && ring.every(p => p.y === 30 && Math.max(Math.abs(p.x - 8), Math.abs(p.z - 11)) === 2));
    assert.equal(ringOf([{ x: 8, y: 30, z: 9, facing: 'south' }]), null, 'one alone may be any of three');
    assert.equal(ringOf([7, 8, 9].map(x => ({ x, y: 30, z: 9, facing: 'south' }))).length, 12, 'a whole row has its middle one');
    assert.equal(ringOf([]), null);
});

test('it goes on where a seen way leads into the unseen, and not through walls', () => {
    const [next] = nextOpening(drawn(corridor('#......?')), { x: 1, y: 1, z: 1 }, { x: 1, z: 1 });
    assert.deepEqual([next.cell.x, next.cell.y, next.cell.z], [6, 1, 1]);
    assert.equal(nextOpening(drawn(corridor('#......#')), { x: 1, y: 1, z: 1 }, { x: 1, z: 1 }).length, 0, 'all seen, and shut');
});

test('a door is a way, which costs a little; a place gone to twice for nothing is none', () => {
    const map = drawn(corridor('#..D..?')), from = { x: 1, y: 1, z: 1 }, given_up = new Map();
    const [next] = nextOpening(map, from, from, given_up);
    assert.equal(next.cell.x, 5);
    assert.ok(wayTo(next.cell).some(c => c.x === 3), 'through the door');
    for (const [k, c] of walkable(map, from).best) if (c.x === 5) given_up.set(k, 2);
    assert.equal(nextOpening(map, from, from, given_up).length, 0);
});

test('from a drop of three it finds its way back up, also when it stands before a wall', () => {
    const wall = '#######', map = drawn({ 0: [wall, '#######', wall], 1: [wall, '####..#', wall], 2: [wall, '####..#', wall], 3: [wall, '####..#', wall], 4: [wall, '?......', wall], 5: [wall, '?......', wall], 6: [wall, wall, wall] });
    const { best } = walkable(map, { x: 4, y: 1, z: 1 });
    assert.ok([...best.values()].some(c => c.x === 1 && c.y === 4), 'back on the ledge');
});

test('rock: behind a doorway it is dug a good way through, elsewhere only when nothing seen leads on', () => {
    const from = { x: 1, y: 1, z: 1 };
    const [filled] = nextOpening(drawn(corridor('#...s??')), from, from); // bricks close on both sides
    assert.deepEqual(filled.cell.dig, [{ a: 1, b: 0, doorway: true }]);
    assert.deepEqual(digPlan(filled.cell, filled.cell.dig[0]).slice(0, 4).map(c => [c.x, c.y]), [[4, 2], [4, 1], [5, 2], [5, 1]]);
    assert.equal(digPlan(filled.cell, filled.cell.dig[0]).length, 8);
    assert.ok(!nextOpening(drawn(corridor('?..s??')), from, from)[0].cell.dig, 'the open end comes first');
    // the end wall of a room three wide, of natural stone
    const solid = '#######', wide = (end) => [solid, '#...s##', '#...s##', `#...${end}`, solid], room = (end) => drawn({ 0: Array(5).fill(solid), 1: wide(end), 2: wide(end), 3: Array(5).fill(solid) });
    const [rock] = nextOpening(room('s##'), { x: 2, y: 1, z: 2 }, { x: 2, z: 2 });
    assert.ok(rock.cell.dig.every(p => !p.doorway));
    assert.ok(nextOpening(room('???'), { x: 2, y: 1, z: 2 }, { x: 2, z: 2 }).every(n => !n.cell.dig), 'not while a way is open');
});

test('behind an opening that leads nowhere it looks for the room six along and two up or down', () => {
    // the wall of a crossing at z 1, the room before it at z 2 and further: an opening at x 2..4 with bricks behind, low
    const solid = '#############', free = '#...........#', y = (hole) => [solid, hole, free, free, free, solid];
    const floors = { 0: [solid, solid, solid, solid, solid, solid], 1: y('##...########'), 2: y('##...########'), 3: y('##...########'), 4: y(solid), 5: y(solid), 6: [solid, solid, solid, solid, solid, solid] };
    floors[2][2] = '#......#####.'.slice(0, 13); // a step to stand on before the hidden room
    const map = drawn(floors), found = nextOpening(map, { x: 3, y: 1, z: 3 }, { x: 3, z: 3 }).find(n => n.cell.dig);
    assert.ok(found, 'a place to dig');
    assert.deepEqual([found.cell.x, found.cell.y, found.cell.z, found.cell.dig[0]], [9, 3, 2, { a: 0, b: -1 }]);
});

test('the report has no line for each block, and keeps what the reflexes said', () => {
    assert.equal(withoutRoutine('Broke stone at x:1.0, y:2.0, z:3.0.\nI\'m running out of air!\nDug down 2 blocks.\nYou have reached 1, 2, 3.\n'), 'I\'m running out of air!\n');
});

test('a hole that a cave cut into the floor is crossed on a block put down, not taken for the end', () => {
    const wall = '########', hole = (floor) => drawn({ '-2': [wall, floor, wall], '-1': [wall, floor, wall], 0: [wall, floor, wall], 1: [wall, '#......?', wall], 2: [wall, '#......?', wall], 3: [wall, wall, wall] });
    const from = { x: 1, y: 1, z: 1 };
    const [next] = nextOpening(hole('####.###'), from, from);
    assert.equal(next.cell.x, 6);
    assert.deepEqual(wayTo(next.cell).filter(c => c.wide).map(c => c.x), [4]);
    const far = nextOpening(hole('##....##'), from, from).map(n => n.cell.x);
    assert.ok(!far.includes(6), 'four missing in a row are too many');
});

test('a walk that was cut says nothing of the place: it comes last for a while, and then again', () => {
    const solid = '#########', body = '?.......?', map = drawn({ 0: [solid, solid, solid], 1: [solid, body, solid], 2: [solid, body, solid], 3: [solid, solid, solid] });
    const from = { x: 3, y: 1, z: 1 }, at = (n) => n.cell.x, cut = [{ x: 1, y: 1, z: 1, n: 1, until: 5000 }];
    assert.equal(at(nextOpening(map, from, from)[0]), 1, 'the nearer end');
    assert.equal(at(nextOpening(map, from, from, new Map(), 0.5, null, { cut, now: 1000 })[0]), 7);
    assert.equal(nextOpening(map, from, from, new Map(), 0.5, null, { cut, now: 6000 }).length, 2, 'it is still there');
    const held = nextOpening(map, from, from, new Map(), 0.5, null, { cut: [{ x: 1, y: 1, z: 1, n: 3, until: 120000 }], now: 9000 });
    assert.deepEqual(held.map(at), [7, 1], 'cut three times: last, for two minutes');
    const closed = nextOpening(map, from, from, new Map(), 0.5, null, { cut: [{ x: 1, y: 1, z: 1, n: 6, until: 0 }], now: 9e9 });
    assert.deepEqual(closed.map(at), [7], 'and after six cuts no more: a search went back to one place 286 times');
    assert.equal(at(nextOpening(map, from, from, new Map(), 0.5, null, { signs: [{ x: 8, y: 1, z: 1 }], now: 0 })[0]), 7, 'silverfish seen by the other end');
});

test('it looks first where the game puts portal rooms: not by the staircase, and not at the far end of the halls', () => {
    const n = 130, solid = '#'.repeat(n), body = `#${'.'.repeat(n - 2)}?`, side = '#'.repeat(60) + '.' + '#'.repeat(n - 61), beyond = '#'.repeat(60) + '?' + '#'.repeat(n - 61);
    const map = drawn({ 0: [solid, solid, solid, solid], 1: [solid, body, side, beyond], 2: [solid, body, side, beyond], 3: [solid, solid, solid, solid] });
    const home = { x: 1, y: 1, z: 1 }, from = { x: 100, y: 1, z: 1 }; // nearer to the far end
    assert.equal(nextOpening(map, from, home)[0].cell.x, 128);
    assert.equal(nextOpening(map, from, home, new Map(), 0, home)[0].cell.x, 60);
});

test('water over the staircase: the next shaft is beside it, clear of the water, and never twice at one place', () => {
    const stairs = { x: 100, z: -50 }, wet = [];
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 9; dz++) wet.push({ x: 100 + dx, y: 36, z: -50 + dz }); // a pool that goes on to the south
    const used = [];
    for (let n = 0; n < 6; n++) {
        const side = besideWater(stairs, wet, used);
        assert.ok(side, `place ${n + 1}`);
        const far = Math.hypot(side.x - 100, side.z + 50);
        assert.ok(far >= 4.9 && far <= 14.9);
        assert.ok(wet.every(w => Math.hypot(w.x - side.x, w.z - side.z) >= 3), 'not over the water');
        assert.ok(used.every(u => Math.hypot(u.x - side.x, u.z - side.z) >= 4), 'another place each time');
        used.push(side);
    }
    const sea = [];
    for (let dx = -16; dx <= 16; dx++) for (let dz = -16; dz <= 16; dz++) sea.push({ x: 100 + dx, y: 36, z: -50 + dz });
    assert.equal(besideWater(stairs, sea, []), null);
});

test('over a pit that a cave cut between two rooms: down into it, and up the four blocks on the other side', () => {
    // the floor at height 5 ends at x 3 and goes on from x 6; the pit between them is four deep, its bottom not of bricks
    const wall = '##########', air = '#........?', pit = '####..####', stone = 'sssssssss' + 's';
    const map = drawn({ 0: [stone, stone, stone], 1: [wall, pit, wall], 2: [wall, pit, wall], 3: [wall, pit, wall], 4: [wall, pit, wall], 5: [wall, air, wall], 6: [wall, air, wall], 7: [wall, wall, wall] });
    const [next] = nextOpening(map, { x: 1, y: 5, z: 1 }, { x: 1, z: 1 });
    assert.equal(next?.cell.x, 8);
    const { best } = walkable(map, { x: 4, y: 1, z: 1 }); // and for one who fell in
    assert.ok([...best.values()].some(c => c.x === 6 && c.y === 5));
});

test('in a hole one block wide with water in it and rock all round: over the edge of the water, not to where more water is', () => {
    const WATER = { kind: WET, brick: false, name: 'water' }, COBBLE = { kind: FULL, brick: false, name: 'cobblestone' };
    // water from 31 to 35, air over it to 42, stone everywhere else; its own block over the head; more water to the east
    const hole = (extra = {}) => ({ at: (x, y, z) => extra[`${x},${y},${z}`] ?? (x === 0 && z === 0 && y >= 31 && y <= 42 ? y <= 35 ? WATER : AIR : STONE) });
    const map = hole({ '0,34,0': COBBLE, '2,36,0': WATER }), way = edgeOfHole(map, { x: 0, y: 32, z: 0 });
    assert.deepEqual(way.up, [{ x: 0, y: 34, z: 0 }]);
    assert.equal(way.to.y, 36);
    assert.equal(way.dig.length, 2);
    assert.notEqual(way.to.x, 1, 'water behind that side');
    assert.equal(Math.abs(way.to.x) + Math.abs(way.to.z), 1);
});

test('one frame in sight, and not how the ring lies: the walk nearer is walked, not ended at its first step', async () => {
    const registry = createRequire(import.meta.url)('prismarine-registry')('1.21.1'), frames = [new Vec3(20, 5, 1)], solid = '#'.repeat(24), body = `#${'.'.repeat(22)}#`;
    const map = { ...drawn({ 0: [solid, solid, solid], 1: [solid, body, solid], 2: [solid, body, solid], 3: [solid, solid, solid] }), forget() {} };
    const bot = {
        registry, interrupt_code: false, inventory: { items: () => [] }, entities: {}, game: { minY: -64 },
        entity: { position: new Vec3(1.5, 1, 1.5), onGround: true, yaw: 0, pitch: 0, height: 1.8, eyeHeight: 1.62 },
        findBlocks: () => frames, blockAt: (pos) => ({ name: 'end_portal_frame', position: pos, boundingBox: 'block', getProperties: () => ({ facing: 'east' }) }),
        lookAt: async () => {}, look: async () => {}, setControlState() {}, on() {}, once() {}, removeListener() {},
    };
    let steps = 0;
    bot.pathfinder = { setMovements() {}, setGoal() {}, goto: async (goal) => { for (let i = 0; i < 3; i++) await new Promise(r => setTimeout(r, 150)); steps++; bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5); } };
    const cells = [...walkable(map, { x: 1, y: 1, z: 1 }).best.values()], near = nearerPlace(cells, frames[0], []);
    assert.equal(near.x, 20, 'right under the frame');
    assert.ok(await follow(bot, map, { doors: 0, dug: 0 }, wayTo(near)));
    assert.ok(steps >= 1 && Math.floor(bot.entity.position.x) === 20, `it stands at ${bot.entity.position}`);
    // it ends when more of them come in sight on the way
    bot.entity.position = new Vec3(1.5, 1, 1.5);
    setTimeout(() => frames.push(new Vec3(21, 5, 1)), 250);
    await follow(bot, map, { doors: 0, dug: 0 }, wayTo(near));
    assert.ok(bot.entity.position.x < 20);
    // and not cell by cell through all it knows
    const been = [];
    for (let n = nearerPlace(cells, frames[0], been); n; n = nearerPlace(cells, frames[0], been)) been.push(n);
    assert.equal(been.length, 4);
    assert.ok(been.every((p, i) => been.every((q, j) => i === j || Math.abs(p.x - q.x) > 3)));
});

test('the stair on the way down is shut behind the bot: every second step, and at once with a creeper behind it', () => {
    const bot = (count, ...mobs) => ({ entity: { position: new Vec3(10.5, 40, 5.5) }, entities: Object.fromEntries(mobs.map((m, i) => [i, m])), inventory: { items: () => [{ name: 'cobblestone', count }, { name: 'obsidian', count: 20 }] } });
    const creeper = (x, y) => ({ name: 'creeper', position: new Vec3(x, y, 5.5) }), zombie = { name: 'zombie', position: new Vec3(8.5, 41, 5.5) };
    assert.deepEqual([1, 2, 3, 4].map(n => shutsNow(bot(64), n)), [false, true, false, true]);
    assert.equal(shutsNow(bot(40), 2), false, 'the blocks are kept');
    assert.equal(shutsNow(bot(12, creeper(5.5, 43)), 1), true, 'a creeper 6 blocks behind, whatever the step');
    assert.equal(shutsNow(bot(64, creeper(1.5, 45)), 1), false, 'one 10 blocks off');
    assert.equal(shutsNow(bot(64, zombie), 1), false);
    // down a step from x 9 to x 10: the two open cells over the step it left, and the step itself, which is rock
    assert.deepEqual(holeBehind({ x: 9, y: 41, z: 5 }, { x: 10, y: 40, z: 5 }).map(c => `${c.x},${c.y},${c.z}`), ['9,40,5', '9,41,5', '9,42,5']);
});

/** A bot in a cell of its own, rock all round, or with the side to the east open to a cave; it looks at nothing. */
function inCell({ open = false, creeper = null } = {}) {
    const registry = createRequire(import.meta.url)('prismarine-registry')('1.21.1');
    const free = (p) => { const [x, y, z] = [p.x, p.y, p.z].map(Math.floor); return x === 0 && z === 0 && (y === 10 || y === 11) || open && x >= 1 && x <= 9 && Math.abs(z) <= 3 && y >= 10 && y <= 13; };
    const bot = {
        registry, interrupt_code: false, health: 20, lastDamageTime: 0, game: { minY: -64, dimension: 'overworld' }, targetDigBlock: null, up: 0,
        entity: { id: 1, position: new Vec3(0.5, 10, 0.5), onGround: true, yaw: 0, pitch: 0, height: 1.8, width: 0.6, eyeHeight: 1.62 }, entities: {},
        inventory: { items: () => [], slots: { 45: { name: 'shield' } } }, world: { raycast: () => null },
        blockAt: (p) => free(p) ? { name: 'cave_air', boundingBox: 'empty', position: p, shapes: [] } : { name: 'stone', boundingBox: 'block', position: p, shapes: [[0, 0, 0, 1, 1, 1]] },
        lookAt: async () => {}, look: async () => {}, activateItem() { bot.up++; }, deactivateItem() {}, setControlState() {}, clearControlStates() {}, on() {}, once() {}, removeListener() {},
        modes: { isOn: () => false, isPaused: () => false },
    };
    if (creeper) bot.entities[7] = { id: 7, name: 'creeper', type: 'hostile', isValid: true, height: 1.7, width: 0.6, position: new Vec3(...creeper), metadata: [] };
    return bot;
}

test('a creeper outside of the closed cell: it stays in until that is gone', async () => {
    const bot = inCell({ creeper: [4.5, 10, 0.5] });
    assert.ok(creeperBy(bot));
    assert.equal(mobHasWay(bot), false, 'rock all round');
    setTimeout(() => { delete bot.entities[7]; }, 700);
    const start = Date.now();
    assert.equal(await creeperFirst(bot), true);
    assert.ok(Date.now() - start >= 650, 'it waited');
    assert.equal(bot.up, 0, 'no shield needed in there');
    assert.equal(creeperBy(inCell({ creeper: [12.5, 10, 0.5] })), null, 'one 12 blocks off is no matter');
    assert.equal(await creeperFirst(inCell()), true);
});

test('in the open with a creeper coming and no blocks: the shield is up and turned to it', async () => {
    const bot = inCell({ open: true, creeper: [6.5, 10, 0.5] });
    assert.equal(mobHasWay(bot), true);
    setTimeout(() => { delete bot.entities[7]; }, 1500);
    assert.equal(await creeperFirst(bot), true);
    assert.equal(bot.up, 1);
});

test('no dig begins or goes on beside a creeper with its fuse lit', async () => {
    const bot = inCell({ open: true, creeper: [2.5, 10, 0.5] }), log = [];
    let end = null;
    bot.stopDigging = () => { bot.targetDigBlock = null; end?.(new Error('Digging aborted')); };
    bot.dig = (block) => new Promise((resolve, reject) => { log.push('begun'); bot.targetDigBlock = block; end = reject; setTimeout(() => { bot.targetDigBlock = null; resolve(); }, 500); });
    guardDigs(bot);
    await bot.dig({ position: new Vec3(0, 9, 0) });
    assert.equal(log.length, 1, 'its fuse is not lit: dug');
    const dig = bot.dig({ position: new Vec3(0, 9, 0) }).then(() => 'dug', err => err.message);
    setTimeout(() => { bot.entities[7].metadata[16] = 1; }, 150);
    assert.equal(await dig, 'Digging aborted', 'lit while it digs');
    assert.ok(blastNear(bot));
    setTimeout(() => { delete bot.entities[7]; }, 400); // it blew up
    const start = Date.now();
    await bot.dig({ position: new Vec3(0, 9, 0) });
    assert.ok(Date.now() - start >= 850 && log.length === 3, 'and the next one waited for that');
});

test('a walk that ends on a stair: its goal is the cell over it, where the pathfinder has the bot stand', () => {
    const bot = { blockAt: (p) => ({ boundingBox: p.x === 4 && p.y <= 20 || p.y < 18 ? 'block' : 'empty' }) }; // a stair at 4, 20
    assert.ok(goalAt(bot, { x: 4, y: 20, z: 0 }).isEnd({ x: 4, y: 21, z: 0 }));
    assert.ok(!goalAt(bot, { x: 4, y: 20, z: 0 }).isEnd({ x: 4, y: 20, z: 0 }), 'the stair itself is solid');
    assert.ok(goalAt(bot, { x: 5, y: 18, z: 0 }).isEnd({ x: 5, y: 18, z: 0 }), 'on a floor as before');
});

test('a shaft that hangs over a cave: twice aside on the whole way, never deeper at a time than the staircase is high, then through', () => {
    const run = {};
    assert.equal(overCave(run, false), 'aside');
    run.lids = 1;
    assert.equal(overCave(run, false), 'aside');
    run.lids = LIDS; // kept on the search, so over commands too
    assert.equal(overCave(run, false), 'through');
    assert.equal(overCave({}, true), 'through', 'bricks of the stronghold about: in');
    assert.equal(overCave({ side: { x: 1, z: 1, below: 3 } }, false), 'through', 'a shaft beside water has its own way back');
    // the last dig may go one further down, and the bot sees from its feet to its head: a staircase 11 high does not fit in between
    assert.ok(ASIDE + 1 < 11);
    const side = besideWater({ x: 100, z: -50 }, [{ x: 100, y: 85, z: -50 }], []), far = Math.hypot(side.x - 100, side.z + 50);
    assert.ok(far >= 7.9 && far <= 12, `${far} blocks aside`);
});

test('through a cave only with nobody near: it waits shut in, and says when they are still there', async () => {
    const zombie = (x) => ({ id: 9, name: 'zombie', type: 'hostile', isValid: true, height: 1.95, width: 0.6, position: new Vec3(x, 10, 0.5), metadata: [] });
    const bot = inCell();
    bot.entities[9] = zombie(14.5);
    assert.ok(enemyBy(bot) && !creeperBy(bot));
    setTimeout(() => { delete bot.entities[9]; }, 500);
    assert.equal(await nobodyNear(bot), true);
    bot.entities[9] = zombie(12.5);
    const start = Date.now();
    assert.equal(await nobodyNear(bot, 600), false);
    assert.ok(Date.now() - start < 1200);
    bot.entities[9] = zombie(20.5);
    assert.equal(await nobodyNear(bot), true, 'one 20 blocks off is no matter');
    bot.entities[9] = { ...zombie(5.5), name: 'silverfish' };
    assert.equal(await nobodyNear(bot), true);
});

test('waiting for a mob never stops the rest of the program, also when the cell counts as closed and somebody still has a shot', async () => {
    // a skeleton that shoots through a gap no wall is planned for: closed at once, and still not safe
    const bot = inCell({ open: true, creeper: [6.5, 10, 0.5] });
    bot.entities[8] = { id: 8, name: 'skeleton', type: 'hostile', isValid: true, height: 1.99, width: 0.6, position: new Vec3(7.5, 10, 1.5), metadata: [] };
    let ticks = 0;
    const clock = setInterval(() => ticks++, 50);
    setTimeout(() => { delete bot.entities[7]; delete bot.entities[8]; }, 1500);
    await creeperFirst(bot);
    assert.ok(ticks >= 15, `${ticks} ticks in a second and a half`);
    clearInterval(clock);
    bot.creeper_waited = { id: 7, at: Date.now() };
    bot.entities[7] = { id: 7, name: 'creeper', type: 'hostile', isValid: true, height: 1.7, width: 0.6, position: new Vec3(6.5, 10, 0.5), metadata: [] };
    const start = Date.now();
    assert.equal(await creeperFirst(bot), false, 'waited for already: on, closed on every side');
    assert.ok(Date.now() - start < 100);
});

/** Rock with the first staircase in it: five wide, from y 36 to 46, as far as it was seen. */
const staircase = (seen = () => true) => ({ at: (x, y, z) => !seen(x, y, z) ? null : y >= 36 && y <= 46 && Math.max(Math.abs(x), Math.abs(z)) <= 2 ? BRICK : STONE });

test('bricks of the staircase that were seen stay known, and the way down ends at them', () => {
    const run = {}, stairs = { x: 0, z: 0 };
    assert.equal(noteBricks(staircase(), stairs, { x: 0, y: 63, z: 0 }, run), null, 'too far to see');
    assert.equal(deepest(-45, run.bricks), -45);
    assert.deepEqual(noteBricks(staircase((x, y) => y >= 44), stairs, { x: 0, y: 47, z: 0 }, run), { low: 44, high: 46 });
    assert.equal(deepest(-45, run.bricks), 35, 'eleven blocks high, and no deeper');
    assert.deepEqual(noteBricks(staircase(), stairs, { x: 0, y: 40, z: 0 }, run), { low: 36, high: 46 });
    // far under them, in a new call, and with bricks in a wall of its own down there
    const own = { at: (x, y, z) => y <= 6 && y >= 4 && Math.max(Math.abs(x), Math.abs(z)) === 1 ? BRICK : STONE };
    assert.deepEqual(noteBricks(own, stairs, { x: 0, y: 5, z: 0 }, run), { low: 36, high: 46 });
    assert.equal(noteBricks({ at: (x, y, z) => x === 0 && z === 0 && y === 5 ? BRICK : STONE }, stairs, { x: 0, y: 5, z: 0 }, {}), null, 'one brick is no staircase');
});

test('up again only from below the land, for one that came in down there, and never higher than the ground', () => {
    const land = { blockAt: ({ y }) => ({ name: y > 70 && y < 78 ? 'oak_leaves' : y > 64 ? 'air' : 'stone', boundingBox: y > 70 && y < 78 || y <= 64 ? 'block' : 'empty' }) };
    assert.equal(groundOver(land, 0, 0), 65);
    assert.equal(goesUp(-45, 65, 63), false, 'it had come down from the land: nothing up there that it did not pass');
    assert.equal(goesUp(5, 65, 5), true, 'it came in at y 5');
    assert.equal(goesUp(53, 65, 5), true);
    assert.equal(goesUp(60, 65, 5), false, 'the run of 27 December went on to y 210');
});

test('bricks that it dug out itself tell of the staircase as well', () => {
    const run = {}, stairs = { x: 0, z: 0 }, blind = { at: () => null, dug: [] };
    assert.equal(noteBricks(blind, stairs, { x: 0, y: 44, z: 0 }, run), null);
    blind.dug.push({ x: 0, y: 46, z: 0 }, { x: 0, y: 45, z: 0 });
    assert.deepEqual(noteBricks(blind, stairs, { x: 0, y: 44, z: 0 }, run), { low: 45, high: 46 });
    assert.deepEqual(heightsIn(run.bricks, true), [37, 40, 43], 'from above to its floor, counted from the roof');
    assert.deepEqual(heightsIn({ low: 36, high: 46 }, false), [37, 40, 43]);
    assert.equal(noteBricks({ at: () => null, dug: [{ x: 30, y: 46, z: 0 }, { x: 30, y: 45, z: 0 }] }, stairs, { x: 30, y: 44, z: 0 }, {}), null, 'not those of another place');
});

test('in the column of its own shaft through the staircase it knows that it is in', () => {
    // steps of brick round the shaft at y 40, and its own cobblestone under it, the roof over it dug out
    const COBBLE = { kind: FULL, brick: false, name: 'cobblestone' }, stairs = { x: 0, z: 0 };
    const map = { at: (x, y, z) => { if (z === 0 && x > 1 && y >= 40 && y <= 42) return x === 2 ? AIR : null; const far = Math.max(Math.abs(x), Math.abs(z)); return y < 36 || y > 46 || far > 2 ? x === 0 && z === 0 && y > 46 ? AIR : STONE : far === 2 ? BRICK : x === 0 && z === 0 ? y < 40 ? COBBLE : AIR : y < 40 || y === 46 ? BRICK : AIR; } };
    const bot = { entity: { position: new Vec3(0.5, 40, 0.5) } }, run = { bricks: { low: 36, high: 46 }, given_up: new Map() };
    assert.equal(isInside(bot, map, stairs), false, 'why one went on down to y -36');
    assert.equal(amongBricks(bot, map, stairs, run), true);
    assert.equal(amongBricks(bot, map, stairs, { given_up: new Map() }), false, 'no bricks seen');
    bot.entity.position.y = 47;
    assert.equal(amongBricks(bot, map, stairs, run), false, 'on its roof');
});

test('it goes back to a nearer opening before it follows a hall far out', () => {
    const map = drawn(corridor('?........?')), home = { x: 1, y: 1, z: 1 }, at = { x: 7, y: 1, z: 1 };
    const next = (ring) => nextOpening(map, at, home, new Map(), 0, home, { ring })[0].cell.x;
    assert.equal(next({ from: 0, to: 20 }), 8, 'on, as long as it is not far out');
    assert.equal(next({ from: 0, to: 4 }), 1, 'three steps too far out cost more than five steps back');
});

test('a doorway of iron bars is known, and is gone to first until it was looked through', () => {
    // a hall along x with a doorway of bars in its far wall at x 5, z 3, and an open end at x 0
    const BARS = { kind: SHUT, brick: false, name: 'iron_bars' }, seen = new Set();
    const map = { bars: new Map(), at: (x, y, z) => {
        if (z === 3 && [4, 5, 6].includes(x) && y >= 1 && y <= 3) return x === 5 && y < 3 ? AIR : BARS;
        if (z > 3) return seen.has('behind') && z < 9 ? (y === 0 ? BRICK : AIR) : null;
        if (x < 1) return null;
        return x < 12 && z >= 1 && z <= 2 && y >= 1 && y <= 3 ? AIR : BRICK;
    } };
    for (const x of [4, 5, 6]) for (const y of [1, 2, 3]) if (map.at(x, y, 3) === BARS) map.bars.set(`${x},${y}`, { x, y, z: 3 });
    const doors = barredDoors(map);
    assert.deepEqual(doors, [{ x: 5, y: 1, z: 3, a: 0, b: 1 }]);
    assert.equal(seenThrough(map, doors[0]), false);
    const from = { x: 2, y: 1, z: 1 }, next = (barred) => nextOpening(map, from, from, new Map(), 0, null, { barred })[0].cell;
    assert.equal(next(0).x, 1, 'the near open end');
    assert.ok(Math.abs(next(60).x - 5) <= 1 && next(60).z >= 2, 'the bars first');
    seen.add('behind');
    assert.equal(seenThrough(map, doors[0]), true);
});

test('what was given up is forgotten once, and not again and again', () => {
    const run = { given_up: new Map([['1,2,3', 2]]), cut: [{ x: 1, y: 2, z: 3, n: 6 }] };
    assert.equal(startAgain(run), true);
    assert.equal(run.given_up.size + run.cut.length, 0);
    run.given_up.set('1,2,3', 2);
    assert.equal(startAgain(run), false);
    assert.equal(run.given_up.size, 1);
    assert.equal(startAgain({ given_up: new Map(), cut: [] }), false, 'nothing to forget');
});

test('out onto the roof last: there are bricks under the feet as well, but none overhead', () => {
    // a hall along x, open over x 1 and 2, where a way leads up and out; its other end is further off
    const map = { at: (x, y, z) => { if (x < 1 || x > 9) return null; if (y === 0 || z !== 1) return BRICK; if (y < 4) return AIR; return x > 3 ? BRICK : AIR; } };
    assert.equal(roofed(map, { x: 6, y: 1, z: 1 }), true);
    assert.equal(roofed(map, { x: 1, y: 1, z: 1 }), false);
    assert.equal(roofed({ at: () => null }, { x: 1, y: 1, z: 1 }), true, 'not seen is not known to be open');
    const from = { x: 3, y: 1, z: 1 }, next = (no_roof) => nextOpening(map, from, from, new Map(), 0, null, { no_roof })[0].cell.x;
    assert.equal(next(0), 1);
    assert.equal(next(60), 9);
});

test('a place is no goal any more once all beside it was seen on the way there', () => {
    const cell = { x: 6, y: 1, z: 1 };
    assert.equal(stillOpen(drawn(corridor('#......?')), cell), true);
    assert.equal(stillOpen(drawn(corridor('#......#')), cell), false);
    assert.equal(stillOpen(drawn(corridor('#......#')), { ...cell, dig: [{ a: 1, b: 0 }] }), true, 'a wall that is to be dug has to be stood at');
});

test('option lip (off: it lost more tries than it won): the lip of a hole whose bottom was not seen is a place to look from', () => {
    // a hall along x at height 1, closed at both ends; its floor is gone from x 3 on, three cells deep as far as was seen
    const wall = '##########', hall = '#........#';
    const hole = (floor, deep) => drawn({ '-3': [wall, deep, wall], '-2': [wall, floor, wall], '-1': [wall, floor, wall], 0: [wall, floor, wall], 1: [wall, hall, wall], 2: [wall, hall, wall], 3: [wall, wall, wall] });
    const from = { x: 1, y: 1, z: 1 }, far = (map) => [...walkable(map, from).best.values()].some(c => c.x === 8 && c.y === 1);
    const unseen = hole('###....###', '###????###'); // four wide: no block is put over that
    const [next] = nextOpening(unseen, from, from, new Map(), 0.5, null, { lip: true });
    assert.deepEqual([next?.cell.x, next?.cell.y], [2, 1], 'to its lip: a drop of three may have ground');
    assert.ok(!next.cell.dig && !far(unseen));
    assert.equal(nextOpening(unseen, from, from).length, 0, 'by itself it is off');
    assert.equal(stillOpen(unseen, { x: 2, y: 1, z: 1 }, { lip: true }), true);
    assert.equal(stillOpen(unseen, { x: 2, y: 1, z: 1 }), false);
    const seen = hole('###....###', '###ssss###'); // its bottom is rock: down into it, and up on the other side
    assert.equal(nextOpening(seen, from, from, new Map(), 0.5, null, { lip: true }).length, 0);
    assert.ok(far(seen));
    const narrow = hole('###...####', '###???####'); // three wide: over it on blocks, as before
    assert.equal(nextOpening(narrow, from, from, new Map(), 0.5, null, { lip: true }).length, 0);
    assert.ok(far(narrow));
});

test('option caves (off: it changed nothing in the count): a cave that cut the stronghold is looked into before rock is dug', () => {
    // a hall of bricks along x, closed at x 0; from x 6 on it is a cave of `n` cells in plain rock, and what comes after was not seen
    const cut = (n) => { const side = '######' + 's'.repeat(n) + '?', way = '#.....' + '.'.repeat(n) + '?'; return drawn({ 0: [side, side, side], 1: [side, way, side], 2: [side, way, side], 3: [side, side, side] }); };
    const from = { x: 1, y: 1, z: 1 }, next = (map, home, options) => nextOpening(map, from, from, new Map(), 0, home, { caves: true, ...options });
    const [cave] = next(cut(4), from);
    assert.deepEqual([cave?.cell.x, cave?.cell.cave], [9, true]);
    assert.ok(!cave.cell.dig);
    assert.equal(nextOpening(cut(4), from, from, new Map(), 0, from).length, 0, 'by itself it is off');
    assert.equal(next(cut(4), null).length, 0, 'not before it came in: there the shaft leads on');
    assert.equal(next(cut(30), from).length, 0, 'thirty steps out of the stronghold is too far');
    const given_up = new Map([[cellKey(9, 1, 1), 2]]);
    assert.equal(nextOpening(cut(4), from, from, given_up, 0, from, { caves: true }).length, 0, 'and stood at twice for nothing, it is given up as any other');
    // an open end in the stronghold comes before any cave
    const both = (() => { const side = '######ssss?', way = '?.........?'; return drawn({ 0: [side, side, side], 1: [side, way, side], 2: [side, way, side], 3: [side, side, side] }); })();
    assert.deepEqual(next(both, from).map(n => n.cell.x), [1]);
});

test('plain rock is dug only as long as the search lets it', () => {
    const solid = '#######', wide = [solid, '#...s##', '#...s##', '#...s##', solid], room = drawn({ 0: Array(5).fill(solid), 1: wide, 2: wide, 3: Array(5).fill(solid) });
    const from = { x: 2, y: 1, z: 2 }, [rock] = nextOpening(room, from, { x: 2, z: 2 });
    assert.equal(rock.cell.rock, true);
    assert.equal(nextOpening(room, from, { x: 2, z: 2 }, new Map(), 0.5, null, { rock: false }).length, 0);
    assert.ok(!nextOpening(drawn(corridor('#...s??')), { x: 1, y: 1, z: 1 }, { x: 1, z: 1 })[0].cell.rock, 'a doorway filled with rock is no plain rock');
});

test('a hole that the way in left in a wall of the staircase is no doorway filled with rock', () => {
    // a hall along x; in its wall at z 2 a gap one wide and two high at x 3, and plain rock behind it
    const wall = '#######', hall = '#.....#', gap = '###.###', rock = 'sssssss', level = [wall, hall, gap, rock];
    const map = drawn({ 0: [wall, wall, wall, rock], 1: level, 2: level, 3: [wall, wall, wall, rock] }), from = { x: 1, y: 1, z: 1 };
    const [found] = nextOpening(map, from, from);
    assert.deepEqual([found.cell.x, found.cell.z, found.cell.dig], [3, 2, [{ a: 0, b: 1, doorway: true }]], 'one that the game left is dug through');
    map.own = new Set([cellKey(3, 1, 2), cellKey(3, 2, 2)]); // the bricks that the bot took out on its way in
    assert.equal(nextOpening(map, from, from).length, 0);
    assert.equal(nextOpening(map, from, from, new Map(), 0.5, null, { own: false }).length, 1, 'as it was');
    assert.ok(walkable(map, from).best.has(cellKey(3, 1, 2)), 'it is still a place to walk to');
});

test('after ten minutes of search it begins again at the staircase, and then every ten minutes', () => {
    assert.equal(AGAIN_AFTER, 600);
    assert.equal(dueAgain({ home: { x: 1, y: 1, z: 1 }, fresh: 100 }, 699), false);
    assert.equal(dueAgain({ home: { x: 1, y: 1, z: 1 }, fresh: 100 }, 700), true);
    assert.equal(dueAgain({ home: { x: 1, y: 1, z: 1 }, fresh: 700 }, 1299), false, 'counted anew from there');
    assert.equal(dueAgain({ home: null, fresh: 0 }, 5000), false, 'not on the way down');
    assert.equal(dueAgain({ home: { x: 1, y: 1, z: 1 } }, 5000), false);
});

test('after the shaft it begins on the first free place of the staircase floor that a way leads to, not in its middle', () => {
    // the staircase about x 3, z 3: its floor at height 0, three by three free over it, and a brick of its steps in the first corner
    const wall = '#######', free = '##...##', step = '###..##', level = [wall, wall, step, free, free, wall, wall], open = [wall, wall, free, free, free, wall, wall];
    const map = drawn({ 0: Array(7).fill(wall), 1: level, 2: open, 3: open, 4: Array(7).fill(wall) }), stairs = { x: 3, z: 3 };
    const { best } = walkable(map, { x: 3, y: 1, z: 3 });
    const place = firstPlace(map, stairs, 1, best);
    assert.deepEqual([place.x, place.y, place.z], [4, 1, 2], 'the second corner: a step fills the first');
    assert.ok(place.prev, 'with the way to it');
    assert.equal(firstPlace(map, stairs, 1, new Map()), null, 'no way to any: it begins where it stands');
    assert.equal(firstPlace(map, stairs, 1, new Map([...best].filter(([, c]) => c.x === 3 || c.z === 3))).z, 2, 'then a place beside the middle');
});
