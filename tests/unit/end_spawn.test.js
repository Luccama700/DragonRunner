import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { inTheWay, standPlaces, nicheFits, endReadiness, goingDownNote, READY, GAP, cellPlan, gapTo, keepsAway, hazardOf, siteCost, blockFor, softCarried, doorBlock, stayingPut, planSites, whereFrom, bedReply, bedSetSpawn, middleOf, walkableFrom, clickable, watchSpawn } from '../../src/agent/library/end_spawn.js';
import { endActions } from '../../src/agent/commands/end.js';

const key = (p) => `${p.x},${p.y},${p.z}`;
const FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

/** A portal room as end_frame lays it: a ring of 12 frames round a middle, the portal inside. */
function ring([x, y, z]) {
    const frames = [-1, 0, 1].flatMap(i => [[x + i, y, z - 2], [x + i, y, z + 2], [x - 2, y, z + i], [x + 2, y, z + i]]);
    const portal = [-1, 0, 1].flatMap(i => [-1, 0, 1].map(j => [x + i, y, z + j]));
    return { frames: frames.map(p => new Vec3(...p)), portal: portal.map(p => new Vec3(...p)) };
}

/** A world of blocks by name: `solid` is a function of a position, the rest is air. */
function world(solid, extra = {}) {
    return (p) => {
        const name = extra[key(p)] ?? (solid(p) ? 'stone_bricks' : 'air');
        const box = ['air', 'cave_air', 'lava', 'water', 'torch'].includes(name) ? 'empty' : 'block';
        const harvestTools = ['stone_bricks', 'stone', 'cobblestone', 'bedrock'].includes(name) ? { 1: true } : undefined;
        return { name, boundingBox: box, diggable: name !== 'bedrock', harvestTools };
    };
}

test('the cell is closed: every block beside its inside is in its shell or inside it', () => {
    for (const dir of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const plan = cellPlan(new Vec3(10, 64, -3), dir);
        assert.equal(plan.inside.length, 6);
        assert.equal(new Set(plan.shell.map(key)).size, 22, 'shell blocks are all different');
        const inside = new Set(plan.inside.map(key)), shell = new Set(plan.shell.map(key));
        assert.ok(plan.shell.every(p => !inside.has(key(p))));
        for (const p of plan.inside) for (const [x, y, z] of FACES) {
            const q = p.offset(x, y, z);
            assert.ok(inside.has(key(q)) || shell.has(key(q)), `${q} is open`);
        }
        // two free blocks over both halves of the bed, and the way out at the back of the one standing
        for (const half of [plan.foot, plan.head]) assert.ok(inside.has(key(half.offset(0, 1, 0))));
        const along = (p) => p.minus(plan.stand).toArray().map(n => n + 0); // no -0
        assert.deepEqual(along(plan.foot), [dir[0], 0, dir[1]]);
        assert.deepEqual(plan.door.map(along), [[-dir[0] + 0, 0, -dir[1] + 0], [-dir[0] + 0, 1, -dir[1] + 0]]);
    }
});

test('a walk can leave the portal and go past it, and never comes next to it', () => {
    const { frames, portal } = ring([0, 64, 0]);
    const all = [...frames, ...portal];
    const by = new Vec3(3, 64, 0); // beside the east frames
    assert.ok(keepsAway(by, new Vec3(4, 64, 0), all), 'a step away');
    assert.ok(!keepsAway(by, new Vec3(2, 65, 0), all), 'not up onto a frame');
    assert.ok(!keepsAway(new Vec3(2, 65, 0), new Vec3(1, 64, 0), all), 'not from a frame into the portal');
    assert.ok(!keepsAway(new Vec3(4, 64, 0), by, all), 'not back toward it');
    assert.ok(keepsAway(new Vec3(4, 64, 0), new Vec3(4, 64, 1), all), 'along the ring, 2 from it');
    assert.ok(keepsAway(new Vec3(9, 64, 0), new Vec3(8, 64, 0), all), 'anywhere outside the ring');
    assert.ok(keepsAway(new Vec3(7, 64, 0), new Vec3(6, 64, 0), all, GAP), 'nearer, but not next to it: the way to the door of the room can lead past the frames');
});

test('from on top of a frame by the open portal the only ways are down and out', () => {
    const { frames, portal } = ring([0, 64, 0]);
    const all = [...frames, ...portal];
    const hazard = hazardOf(all, portal);
    const on = new Vec3(2, 65, 0); // on the east frame
    assert.ok(keepsAway(on, new Vec3(3, 64, 0), all, GAP, hazard), 'down off it, outward');
    assert.ok(!keepsAway(on, new Vec3(2, 65, 1), all, GAP, hazard), 'not along the frames');
    assert.ok(!keepsAway(on, new Vec3(1, 64, 0), all, GAP, hazard), 'not into the portal');
    assert.ok(keepsAway(new Vec3(3, 64, 0), new Vec3(3, 64, 1), all, GAP, hazard), 'along the frames on the floor, 2 from the portal');
    assert.ok(!keepsAway(new Vec3(3, 64, 1), new Vec3(2, 65, 1), all, GAP, hazard), 'not back up on to them');
    // frames with no eyes in yet: the portal is where it will open
    assert.equal(hazardOf(frames, []).length, 9);
    assert.ok(hazardOf(frames, []).some(p => p.equals(new Vec3(0, 64, 0))));
    assert.ok(keepsAway(on, new Vec3(3, 64, 0), frames, GAP, hazardOf(frames, [])));
});

test('a cell in a low hall costs 16 blocks, one dug into the wall two, none is under a high ceiling or near the portal', () => {
    const { frames, portal } = ring([5, 64, 12]);
    const all = [...frames, ...portal];
    const floor = (p) => p.y < 64 || p.y >= 66;
    const open = siteCost(world(floor), cellPlan(new Vec3(5, 64, 3), [1, 0]), all);
    assert.equal(open.places.length, 16);
    assert.equal(siteCost(world((p) => p.y < 64), cellPlan(new Vec3(5, 64, 3), [1, 0]), all), null, 'nothing in sight to put a roof against');
    assert.equal(open.digs.length, 0);
    // a wall of rock from x 8 on: the bed goes into it
    const rock = (p) => p.y < 64 || p.y >= 66 || p.x >= 8;
    const pocket = siteCost(world(rock), cellPlan(new Vec3(7, 64, 3), [1, 0]), all);
    assert.equal(pocket.digs.length, 4);
    assert.ok(pocket.places.length <= 7, `${pocket.places.length} to place`);
    // the whole of it dug from the last free place before the wall: only the way out is left to be closed
    const dug = siteCost(world(rock), cellPlan(new Vec3(8, 64, 3), [1, 0]), all);
    assert.deepEqual([dug.digs.length, dug.places.length, dug.door.length, key(dug.from)], [6, 2, 2, '7,64,3']);
    assert.equal(siteCost(world(rock, { '9,64,3': 'infested_stone_bricks' }), cellPlan(new Vec3(8, 64, 3), [1, 0]), all), null, 'a silverfish in what is dug');
    assert.equal(siteCost(world(rock), cellPlan(new Vec3(9, 64, 3), [1, 0]), all), null, 'no way to it');
    assert.equal(siteCost(world(floor), cellPlan(new Vec3(5, 64, 8), [0, -1]), all), null, 'too near the portal');
    const sites = planSites(world(rock), all, middleOf(frames), new Vec3(5.5, 64, 9.5));
    assert.ok(sites.length > 0);
    for (const s of sites) assert.ok(s.inside.every(p => gapTo(p, all) >= GAP));
    assert.equal(sites[0].places.length, 2, 'the cheapest goes into the wall');
    for (const [i, a] of sites.entries()) for (const b of sites.slice(i + 1)) assert.ok(a.stand.distanceTo(b.stand) >= 3, 'the next one is somewhere else');
});

test('in a low hall the way out of the cell faces the portal, so a walk there digs the door and not the bed', () => {
    const { frames, portal } = ring([12, 64, 12]);
    const all = [...frames, ...portal];
    const sites = planSites(world((p) => p.y < 64 || p.y >= 66), all, middleOf(frames), new Vec3(15.5, 64, 12.5));
    assert.ok(sites.length > 0);
    const [dx, dz] = sites[0].dir;
    assert.ok(-dx * (12 - sites[0].stand.x) - dz * (12 - sites[0].stand.z) > 0, `door ${-dx}, ${-dz} from ${sites[0].stand}`);
    assert.equal(sites[0].places.length, 16);
});

test('no cell with lava or water in its shell, sand over it, or no floor to stand on', () => {
    const portal = [new Vec3(100, 64, 100)];
    const floor = (p) => p.y < 64 || p.y >= 66;
    const plan = cellPlan(new Vec3(0, 64, 0), [0, 1]);
    assert.ok(siteCost(world(floor), plan, portal));
    assert.equal(siteCost(world(floor, { [key(plan.shell[5])]: 'lava' }), plan, portal), null);
    assert.equal(siteCost(world(floor, { '0,66,1': 'gravel' }), plan, portal), null);
    assert.equal(siteCost(world(floor, { '0,63,0': 'air' }), plan, portal), null);
    assert.equal(siteCost(world(floor, { '0,64,2': 'bedrock' }), plan, portal), null, 'bedrock can not be dug out');
    assert.equal(siteCost(world(floor, { '1,64,1': 'torch' }), plan, portal), null, 'a torch in the wall is no wall');
});

test('the way out of the cell comes off by hand: after a death the bot wakes in it with nothing', () => {
    const portal = [new Vec3(100, 64, 100)];
    const plan = cellPlan(new Vec3(0, 64, 0), [0, 1]); // its way out at z -1
    const corridor = (p) => p.y < 64 || p.y >= 66 || p.z < 0; // rock behind the place to stand
    assert.equal(siteCost(world(corridor), plan, portal), null, 'stone at its back');
    const dirt = siteCost(world(corridor, { '0,64,-1': 'dirt', '0,65,-1': 'oak_planks' }), plan, portal);
    assert.ok(dirt);
    assert.equal(dirt.door.length, 0);
    assert.equal(siteCost(world((p) => p.y < 64 || p.y >= 66), plan, portal).door.length, 2, 'in a hall both are to be placed');
});

test('only places that can be walked to count: not over a gap, not next to the portal, past it they do', () => {
    const { frames, portal } = ring([0, 64, 0]);
    const all = [...frames, ...portal];
    // a hall 13 wide with the portal in its middle, and a slot in the rock over it that nothing leads to
    const hall = (p) => !(Math.abs(p.x) <= 6 && Math.abs(p.z) <= 6 && p.y >= 64 && p.y < 67) && !(p.y >= 69 && p.y < 71 && p.x === 8);
    const at = (p) => (portal.some(q => q.equals(p)) ? { name: 'end_portal', boundingBox: 'empty' } : frames.some(q => q.equals(p)) ? { name: 'end_portal_frame', boundingBox: 'block' } : world(hall)(p));
    const reach = walkableFrom(at, new Vec3(3, 64, 0), new Vec3(0, 64, 0), (from, to) => keepsAway(from, to, all, GAP, portal));
    assert.ok(reach.has('-5,64,0'), 'round the frames to the other side');
    assert.ok(!reach.has('0,64,0') && !reach.has('2,65,0'), 'not into the portal and not onto a frame');
    assert.ok(!reach.has('8,69,0'));
    const sites = planSites(at, all, new Vec3(0, 64, 0), new Vec3(3.5, 64, 0.5), { reach });
    assert.ok(sites.length >= 3);
    for (const s of sites) assert.ok(s.stand.y < 67, `${s.stand} is in the slot over the hall`);
});

test('a block is only put against a side that is seen from the eyes and in reach', () => {
    const eye = new Vec3(0.5, 65.62, 0.5), at = world((p) => p.y < 64 || p.x === 2);
    assert.ok(clickable(at, eye, new Vec3(1, 63, 0), new Vec3(0, 1, 0)), 'the floor before it');
    assert.ok(clickable(at, eye, new Vec3(2, 66, 0), new Vec3(-1, 0, 0)), 'the wall before it');
    assert.equal(clickable(at, eye, new Vec3(2, 64, 0), new Vec3(1, 0, 0)), null, 'the far side of the wall');
    assert.equal(clickable(at, eye, new Vec3(3, 63, 0), new Vec3(0, 1, 0)), null, 'the floor behind the wall');
    assert.equal(clickable(at, eye, new Vec3(-5, 63, 0), new Vec3(0, 1, 0)), null, 'out of reach');
});

test('any bed the server takes as respawn point is the one, whoever used it', () => {
    const handlers = {}, b = { on: (name, f) => { handlers[name] = f; }, entity: { position: new Vec3(10, 30, 10) }, registry: { blocksByName: { white_bed: { id: 5, name: 'white_bed' } } }, findBlocks: () => [new Vec3(14, 30, 10), new Vec3(11, 30, 10)] };
    watchSpawn(b);
    handlers.messagestr('Respawn point set', 'system', { translate: 'block.minecraft.set_spawn' });
    assert.deepEqual([b.end_spawn.pos.x, b.end_spawn.bed], [11, true]);
    b.end_spawn_setting = true; b.end_spawn = null;
    handlers.messagestr('Respawn point set', 'system', null);
    assert.equal(b.end_spawn, null, 'setSpawnNearPortal writes its own down');
    handlers.spawnReset();
    assert.equal(b.end_spawn, null);
});

/** A bot that carries the named blocks. */
function carrier(items) {
    const hard = ['cobblestone', 'stone', 'end_stone', 'netherrack'];
    return {
        inventory: { items: () => Object.entries(items).map(([name, count]) => ({ name, count })) },
        registry: { blocksByName: new Proxy({}, { get: (_, name) => ({ name, harvestTools: hard.includes(name) ? { 1: true } : undefined }) }) },
    };
}

test('the way out is built of dirt or planks, and the rest leaves enough of them for it', () => {
    assert.equal(blockFor(carrier({ cobblestone: 30, dirt: 4 }), true), 'dirt');
    assert.equal(blockFor(carrier({ cobblestone: 30, dirt: 4 }), false, 2), 'cobblestone');
    assert.equal(blockFor(carrier({ cobblestone: 30 }), true), null, 'no stone for the way out');
    assert.equal(blockFor(carrier({ oak_planks: 2 }), false, 2), null, 'the last two planks are kept for it');
    assert.equal(blockFor(carrier({ oak_planks: 5 }), false, 2), 'oak_planks');
    assert.equal(blockFor(carrier({ end_stone: 9, netherrack: 9 }), false), 'netherrack', 'end stone last');
    assert.equal(blockFor(carrier({ obsidian: 9 }), false), null, 'never obsidian');
    assert.equal(softCarried(carrier({ dirt: 3, birch_planks: 2, cobblestone: 9 })), 5);
});

test('without dirt or planks the way out is of the stone that is dug soonest by hand: no reason to go without a respawn point', () => {
    const with_hardness = (items) => ({ ...carrier(items), registry: { blocksByName: { netherrack: { hardness: 0.4, harvestTools: {} }, cobblestone: { hardness: 2, harvestTools: {} }, cobbled_deepslate: { hardness: 3.5, harvestTools: {} }, dirt: { hardness: 0.5 } } } });
    assert.equal(doorBlock(with_hardness({ cobbled_deepslate: 40, cobblestone: 5, netherrack: 3 })), 'netherrack');
    assert.equal(doorBlock(with_hardness({ cobbled_deepslate: 40, cobblestone: 5 })), 'cobblestone');
    assert.equal(doorBlock(with_hardness({ netherrack: 40, dirt: 2 })), 'dirt');
    assert.equal(doorBlock(with_hardness({ obsidian: 9 })), null);
});

test('the modes that would walk the bot off are paused while it builds, and given back as they were', async () => {
    const paused = new Set(['hunting']), calls = [];
    const modes = {
        isOn: (m) => { if (m === 'elbow_room') throw new Error('no such mode'); return true; },
        isPaused: (m) => paused.has(m),
        pause: (m) => { calls.push(`pause ${m}`); paused.add(m); },
        unpause: (m) => { calls.push(`unpause ${m}`); paused.delete(m); },
    };
    const inside = await stayingPut({ modes }, () => Promise.resolve([...paused].sort()));
    assert.ok(inside.includes('unstuck') && inside.includes('item_collecting') && inside.includes('cowardice'));
    assert.deepEqual([...paused], ['hunting'], 'what the caller paused stays paused, the rest is back');
    assert.ok(!calls.some(c => c.includes('elbow_room') || c.includes('hunting')));
    assert.equal(await stayingPut({}, () => Promise.resolve('no modes')), 'no modes');
});

test('what the server says of a bed, by key or by its English words', () => {
    assert.equal(bedReply('Respawn point set', { translate: 'block.minecraft.set_spawn' }), 'set');
    assert.equal(bedReply('Respawn point set', null), 'set');
    assert.equal(bedReply('You can sleep only at night', null), 'day');
    assert.equal(bedReply('', { translate: 'block.minecraft.bed.not_safe' }), 'unsafe');
    assert.equal(bedReply('This bed is obstructed', null), 'obstructed');
    assert.equal(bedReply('<Steve> Respawn point set', null), null, 'a player saying it is not the server');
    // the point is set before the time is looked at: "only at night" alone is a bed that was the respawn point already
    assert.equal(bedSetSpawn(['set', 'day']), true);
    assert.equal(bedSetSpawn(['day']), true);
    assert.equal(bedSetSpawn([], true), true);
    assert.equal(bedSetSpawn(['obstructed']), false);
    assert.equal(bedSetSpawn([]), false);
});

test('where the bed is, in words', () => {
    assert.equal(whereFrom(new Vec3(0, 64, 0), new Vec3(-2, 63, 9)), '9 blocks from the portal (9 south and 2 west of the portal, 1 down)');
    assert.equal(whereFrom(new Vec3(0, 64, 0), new Vec3(6, 64, 0)), '6 blocks from the portal (6 east of the portal)');
});

/** A bot with a portal in sight, or none, and the things named. */
function bot({ items = {}, health = 20, food = 20, dimension = 'overworld', spawn = null, portal = true, bed = 'red_bed' } = {}) {
    const { frames } = ring([0, 30, 0]);
    return {
        game: { dimension }, health, food,
        entity: { position: new Vec3(3, 30, 9) },
        end_spawn: spawn,
        inventory: { items: () => Object.entries(items).map(([name, count]) => ({ name, count })) },
        registry: { blocksByName: { end_portal: { id: 1 }, end_portal_frame: { id: 2 } } },
        findBlocks: () => portal ? frames : [],
        blockAt: () => ({ name: bed }),
    };
}
const KIT = { bow: 1, arrow: 28, cobblestone: 64, iron_pickaxe: 1, stone_pickaxe: 1 };

test('going down to the portal room is not held up by what the End takes: it is only said', () => {
    assert.equal(goingDownNote(bot({ items: KIT })), '');
    const note = goingDownNote(bot({ health: 12, food: 6 }));
    assert.match(note, /^Down to the portal room all the same: what the End takes is asked only at the step into it\. Still missing for that: a bow/);
    assert.doesNotMatch(note, /full health|no bed/, 'health comes back on the way down, and the bed is set in the room');
});

test('ready for the End only with the spawn by the portal, a bow and 28 arrows, 64 blocks, two pickaxes, full health and food', () => {
    const spawn = { pos: new Vec3(2, 30, 10), at: 0 };
    assert.equal(endReadiness(bot({ items: KIT, spawn })).ready, true);
    const none = endReadiness(bot({ health: 12, food: 6 }));
    assert.equal(none.ready, false);
    assert.match(none.text, /^Not ready for the End: no bed by the portal is known/);
    assert.match(none.text, /setSpawnNearPortal/);
    assert.equal(none.missing.length, 6);
    const no_spawn = endReadiness(bot({ items: KIT }));
    assert.deepEqual([no_spawn.ready, no_spawn.missing.length], [false, 1]);
    assert.match(endReadiness(bot({ items: { ...KIT, arrow: 12 }, spawn })).text, /16 more arrows \(12 of 28: 4 crafts of 4,/);
    assert.match(endReadiness(bot({ items: { ...KIT, stone_pickaxe: 0 }, spawn })).text, /spare pickaxe/);
    assert.match(endReadiness(bot({ items: { ...KIT, cobblestone: 40, oak_planks: 20 }, spawn })).text, /4 more blocks/);
    assert.match(endReadiness(bot({ items: KIT, spawn, health: 14 })).text, /full health \(14 of 20/);
    assert.equal(endReadiness(bot({ items: KIT, spawn, health: 19.6, food: READY.food })).ready, true);
    assert.match(endReadiness(bot({ items: KIT, spawn, food: 17 })).text, /food at 18/);
});

test('before the End a missing or worn sword is told, and holds nobody back', () => {
    const spawn = { pos: new Vec3(2, 30, 10), at: 0 };
    const said = (swords, dimension = 'overworld') => {
        const b = bot({ items: KIT, spawn, dimension }), items = b.inventory.items();
        b.inventory.items = () => [...items, ...swords.map(([name, used]) => ({ name, count: 1, maxDurability: 250, durabilityUsed: used }))];
        assert.equal(endReadiness(b).ready, true);
        return endActions(run => run).find(a => a.name === '!readyForEnd').perform({ bot: b });
    };
    assert.match(said([]), /^Ready for the End.*You have no iron or diamond sword: make a new one before you go in/);
    assert.match(said([['stone_sword', 0]]), /no iron or diamond sword/);
    assert.match(said([['iron_sword', 220]]), /only 30 blows left/);
    assert.doesNotMatch(said([['iron_sword', 220], ['iron_sword', 0]]), /sword/);
    assert.doesNotMatch(said([['iron_sword', 100]]), /sword/);
    assert.doesNotMatch(said([], 'the_end'), /sword/);
});

test('a respawn point far from this portal, or with its bed gone, is no respawn point', () => {
    assert.match(endReadiness(bot({ items: KIT, spawn: { pos: new Vec3(300, 70, 0) } })).text, /300 blocks from this portal/);
    assert.match(endReadiness(bot({ items: KIT, spawn: { pos: new Vec3(2, 30, 10) }, bed: 'air' })).text, /bed of your respawn point is gone/);
    assert.equal(endReadiness(bot({ items: KIT, spawn: { pos: new Vec3(8, 30, 30) }, portal: false })).ready, true, 'by the bot when no frame is in sight');
});

test('nothing to check in the End, and a check that breaks says so and is not ready', () => {
    assert.equal(endReadiness(bot({ dimension: 'the_end' })).ready, true);
    const broken = bot();
    broken.inventory = null;
    const result = endReadiness(broken);
    assert.equal(result.ready, false);
    assert.match(result.text, /^Not ready for the End: the check itself broke/);
});

test('before the portal room the respawn point can be left out of the check', () => {
    const before = endReadiness(bot({ items: KIT }), { spawn: false });
    assert.equal(before.ready, true);
    assert.doesNotMatch(before.text, /respawn/);
    assert.equal(endReadiness(bot({ items: KIT })).ready, false, 'and is in it by default');
    assert.match(endReadiness(bot({ items: { ...KIT, arrow: 0 } }), { spawn: false }).text, /^Not ready for the End: 28 more arrows \(0 of 28: 7 crafts of 4,/);
});

// the server's rule, BedBlock.findStandUpPosition: ten cells round the bed, floor and two free blocks, or on the bed itself
const cellWorld = (open, more = {}) => (p) => {
    const k = `${p.x},${p.y},${p.z}`, name = more[k] ?? (open.includes(k) ? 'air' : 'stone_bricks');
    return { name, boundingBox: name === 'air' || name === 'lava' ? 'empty' : 'block', diggable: true, position: p };
};
const HEAD = new Vec3(0, 10, 0), FOOT = new Vec3(1, 10, 0), STAND = new Vec3(2, 10, 0);
const INSIDE = ['0,11,0', '1,11,0', '2,10,0', '2,11,0'];

test('a closed cell has one place to stand up by the bed, and dirt in it leaves none', () => {
    const bed = { '0,10,0': 'white_bed', '1,10,0': 'white_bed' };
    assert.deepEqual(standPlaces(cellWorld(INSIDE, bed), HEAD, FOOT).map(String), ['(2, 10, 0)']);
    assert.equal(standPlaces(cellWorld(INSIDE, { ...bed, '2,10,0': 'dirt' }), HEAD, FOOT).length, 0);
    assert.equal(standPlaces(cellWorld(INSIDE, { ...bed, '2,11,0': 'dirt' }), HEAD, FOOT).length, 0);
    assert.equal(standPlaces(cellWorld(INSIDE, { ...bed, '2,9,0': 'air' }), HEAD, FOOT).length, 0, 'no floor');
    // with a niche beside it, dirt in the one place leaves the other
    assert.deepEqual(standPlaces(cellWorld([...INSIDE, '2,10,1', '2,11,1'], { ...bed, '2,10,0': 'dirt' }), HEAD, FOOT).map(String), ['(2, 10, 1)']);
});

test('a second place is dug only where the rock round it is whole', () => {
    const p = new Vec3(2, 10, 1), far = [new Vec3(30, 10, 30)];
    assert.equal(nicheFits(cellWorld(INSIDE), STAND, p, far), true);
    for (const k of ['2,10,2', '3,11,1', '1,10,1', '2,9,1', '2,12,1']) assert.equal(nicheFits(cellWorld([...INSIDE, k]), STAND, p, far), false, `open at ${k}`);
    assert.equal(nicheFits(cellWorld(INSIDE, { '2,10,2': 'lava' }), STAND, p, far), false);
    assert.equal(nicheFits(cellWorld(INSIDE, { '2,12,1': 'gravel' }), STAND, p, far), false);
    assert.equal(nicheFits(cellWorld(INSIDE), STAND, p, [new Vec3(3, 10, 2)]), false, 'too near the portal');
});

test('a mob on the lower block of the way out is in the way of the upper one, and what has no body is not', () => {
    const plan = cellPlan(new Vec3(10, 64, -3), [1, 0]), [lower, upper] = plan.door;
    const mob = (name, x, y, z, width, height) => ({ name, width, height, position: new Vec3(x, y, z) });
    const on = (cells, ...mobs) => inTheWay(mobs, cells).map(e => e.name);
    const fish = mob('silverfish', 9.5, 65, -2.5, 0.4, 0.3), skeleton = mob('skeleton', 9.5, 65, -2.5, 0.6, 1.99);
    assert.deepEqual(on([upper], fish, skeleton), ['silverfish', 'skeleton']);
    assert.deepEqual(on([lower], fish, skeleton), [], 'they stand on it, not in it');
    assert.deepEqual(on([upper], mob('skeleton', 8.8, 64, -2.5, 0.6, 1.99)), ['skeleton'], 'half in from outside');
    assert.deepEqual(on([upper], mob('skeleton', 8.6, 64, -2.5, 0.6, 1.99)), [], 'beside it');
    assert.deepEqual(on([upper], mob('arrow', 9.5, 65.2, -2.5, 0.5, 0.5), mob('item', 9.5, 65, -2.5, 0.25, 0.25), mob('experience_orb', 9.5, 65, -2.5, 0.5, 0.5)), []);
    assert.deepEqual(on(plan.inside, mob('creeper', 12.5, 64, -2.5, 0.6, 1.7)), ['creeper'], 'shut in with the bot');
});
