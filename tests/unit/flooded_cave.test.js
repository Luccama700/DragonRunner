// (r4) a practice run: a portal came out in a flooded cave. 14 eyes were thrown against its roof, one a call; the stair up was refused in the water;
// and the breath reflex cut the way to the surface 43 times of 43. And 1605: the three cobblestone of a pickaxe went into the bot's own cell.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { noThrow, roofOver, EYES_KEPT, EYES_LEAST, MISSES_MOST } from '../../src/agent/library/end.js';
import { dryStandNear, standToMake, standsDry } from '../../src/agent/library/afloat.js';
import { yieldsTo } from '../../src/agent/modes.js';
import { pickStoneHeld, fillerOf } from '../../src/agent/library/digging.js';
import { fillers, noteChunks } from '../../src/agent/library/nether.js';
import { blocksToClose, canBurrow } from '../../src/agent/library/escape.js';
import { hasRoof, groundAt, topSeen } from '../../src/agent/library/search.js';
import { buried } from '../../src/agent/library/travel.js';
import settings from '../../src/agent/settings.js';
import { dryAbove, seaFloorAbove, noSwimUp, noWayOn, DEEP_WATER, waterAtMost, leastWater, magmaSeen } from '../../src/agent/library/stronghold_way.js';

/** A bot in a world of cells: `world(x, y, z)` names the block, air when it gives nothing. */
function bot_in(world, { at = new Vec3(0.5, 64, 0.5), items = {}, in_water = false, on_ground = true, dimension = 'overworld', uses = [] } = {}) {
    const bag = [...Object.entries(items).map(([name, count]) => ({ name, count })), ...uses.map(left => ({ name: 'stone_pickaxe', count: 1, maxDurability: 131, durabilityUsed: 131 - left }))];
    return {
        game: { dimension }, entities: {}, health: 20,
        entity: { position: at, onGround: on_ground, isInWater: in_water, isInLava: false },
        blockAt: (p) => { const c = p.floored(), name = world(c.x, c.y, c.z) ?? 'air'; return { name, type: name === 'stone' ? 1 : name === 'air' ? 0 : 2, position: c, boundingBox: /^(air|water|lava|bubble_column)$/.test(name) ? 'empty' : 'block' }; },
        inventory: { items: () => bag },
        registry: { blocks: { 0: { name: 'air', boundingBox: 'empty' }, 1: { name: 'stone', boundingBox: 'block' } }, blocksByName: new Proxy({}, { get: (_, name) => ({ name, resistance: 6, boundingBox: 'block' }) }) },
    };
}
const land = (x, y) => (y < 64 ? 'stone' : null);
const cave = (x, y) => (y < 64 || y >= 68 ? 'stone' : null); // four high, rock over it

test('no eye of ender is thrown under a roof, from water, or when that would leave fewer than twelve', () => {
    assert.deepEqual([EYES_KEPT, MISSES_MOST], [12, 2]);
    assert.equal(noThrow(bot_in(land, { items: { ender_eye: 14 } })), null, 'open land, dry, 14 eyes');
    assert.equal(roofOver(bot_in(land)), null);
    assert.equal(roofOver(bot_in(cave)).position.y, 68);
    assert.equal(roofOver(bot_in(cave), () => false), null, 'a roof that was never seen is not known: on honest sight it is the one in view that counts');
    assert.equal(roofOver(bot_in(cave), (p) => p.y === 68).position.y, 68);
    assert.match(noThrow(bot_in(cave, { items: { ender_eye: 14 } })), /no open sky over you \(stone at y 68\)/);
    assert.match(noThrow(bot_in((x, y) => (y < 64 ? 'stone' : y === 80 ? 'water' : null), { items: { ender_eye: 14 } })), /no open sky/, 'water over it is a roof too');
    assert.match(noThrow(bot_in(land, { items: { ender_eye: 14 }, in_water: true })), /do not stand on dry ground/);
    assert.match(noThrow(bot_in(land, { items: { ender_eye: 14 }, on_ground: false })), /do not stand on dry ground/);
    assert.match(noThrow(bot_in((x, y) => (y < 64 ? 'stone' : y === 64 ? 'water' : null), { items: { ender_eye: 14 } })), /do not stand on dry ground/, 'its feet in water');
    assert.equal(noThrow(bot_in(land, { items: { ender_eye: 13 } })), null, 'the thirteenth may fly');
});

test('with twelve eyes or fewer one is thrown while no place is worked out, down to ten, and none once it is', () => {
    assert.deepEqual([EYES_KEPT, EYES_LEAST], [12, 10]);
    const with_eyes = (n, more = {}) => Object.assign(bot_in(land, { items: { ender_eye: n } }), more);
    assert.equal(noThrow(with_eyes(12)), null, 'no place known: stuck for good without a throw');
    assert.equal(noThrow(with_eyes(11)), null);
    assert.match(noThrow(with_eyes(10)), /you have 10 eyes of ender, and none is thrown that would leave fewer than 10\. Make more first/);
    assert.match(noThrow(with_eyes(12, { stronghold: { x: 800, z: -320 } })), /the stronghold is worked out already, at x 800, z -320: none is thrown\. Go to within 60 blocks of it and give openEndPortal/);
    assert.match(noThrow(with_eyes(11, { way_on: { stronghold: { x: 1, z: 2 } } })), /worked out already/, 'kept over a restart too');
    assert.equal(noThrow(with_eyes(13, { stronghold: { x: 800, z: -320 } })), null, 'a spare one may still fly, to make sure');
    for (const why of [noThrow(with_eyes(10)), noThrow(with_eyes(12, { stronghold: { x: 0, z: 0 } })), noThrow(bot_in(cave, { items: { ender_eye: 14 } })), noThrow(bot_in(land, { items: { ender_eye: 14 }, in_water: true })),
        noThrow(Object.assign(with_eyes(14), { eye_misses: 2, eye_miss_at: new Vec3(0, 64, 0) }))])
        assert.match(why, /first|Go |give |call this again/, `it says what to do instead: ${why}`);
});

test('out at sea: a block of its own at the top of the water is dry ground, and with nothing to put one against the eye flies from the top of the water', () => {
    const sea = (x, y) => (y < 40 ? 'stone' : y <= 63 ? 'water' : null);
    const swims = () => bot_in(sea, { at: new Vec3(0.5, 63.4, 0.5), items: { ender_eye: 14 }, in_water: true, on_ground: false });
    assert.equal(standToMake(swims()), null, 'nothing full within reach to put a block against');
    assert.match(noThrow(swims()), /do not stand on dry ground/, 'not before a dry place was tried for');
    assert.equal(noThrow(swims(), { afloat: true }), null, 'no land in reach is no reason for no throw at all');
    assert.match(noThrow(bot_in(sea, { at: new Vec3(0.5, 62, 0.5), items: { ender_eye: 14 }, in_water: true, on_ground: false }), { afloat: true }), /do not stand on dry ground/, 'not with the head under');
    assert.match(noThrow(bot_in((x, y) => (y < 40 || y === 70 ? 'stone' : y <= 63 ? 'water' : null), { at: new Vec3(0.5, 63.4, 0.5), items: { ender_eye: 14 }, in_water: true, on_ground: false }), { afloat: true }), /no open sky/);
    // a block put at the top of the water, beside a rock that stands out of it, and the bot on it
    const rock = (x, y, z) => (x === 0 && z === 0 && y === 63 ? 'cobblestone' : x === 1 && z === 0 && y <= 63 ? 'stone' : sea(x, y));
    const stands = bot_in(rock, { at: new Vec3(0.5, 64, 0.5), items: { ender_eye: 14 } });
    assert.equal(standsDry(stands), true);
    assert.equal(noThrow(stands), null, 'its own block counts as dry, with the sky over it');
});

test('after two throws that showed nothing no more are thrown at that place, and far from it again', () => {
    const bot = bot_in(land, { items: { ender_eye: 14 } });
    Object.assign(bot, { eye_misses: 1, eye_miss_at: new Vec3(3, 64, 3) });
    assert.equal(noThrow(bot), null, 'one miss is no end');
    bot.eye_misses = 2;
    assert.match(noThrow(bot), /2 eyes were thrown here and showed nothing: no more are thrown at this place/);
    bot.eye_miss_at = new Vec3(150, 64, 0);
    assert.equal(noThrow(bot), null, '150 blocks from where they were thrown');
});

test('out of the water: the nearest dry place to stand, and where there is none a place for a block of its own', () => {
    // a pool three wide in a cave, its top at y 63, rock round it at y 63 and a bank to the east
    const pool = (x, y, z) => (y < 62 ? 'stone' : y === 62 || y === 63 ? (Math.abs(x) <= 1 && Math.abs(z) <= 1 ? 'water' : 'stone') : y >= 68 ? 'stone' : null);
    const wet = bot_in(pool, { at: new Vec3(0.5, 63, 0.5), in_water: true, on_ground: false });
    assert.equal(standsDry(wet), false);
    const spot = dryStandNear(wet);
    assert.deepEqual([spot.y, Math.max(Math.abs(spot.x), Math.abs(spot.z))], [64, 2], 'on the rim, one step from the water');
    assert.equal(standsDry(bot_in(pool, { at: new Vec3(2.5, 64, 0.5) })), true);
    // a flooded cave with no rim in reach: water from wall to wall, a wall of rock at x 3
    const flooded = (x, y) => (y < 60 ? 'stone' : x >= 3 ? 'stone' : y <= 63 ? 'water' : y >= 66 ? 'stone' : null);
    const lost = bot_in(flooded, { at: new Vec3(1.5, 63, 0.5), in_water: true, on_ground: false });
    assert.equal(dryStandNear(lost, 2), null, 'nothing dry within two blocks');
    const make = standToMake(lost);
    assert.deepEqual([make.x, make.y], [2, 63], 'the top of the water, against the wall of rock');
    assert.equal(dryStandNear(bot_in((x, y) => (y < 64 ? 'magma_block' : null), { in_water: true })), null, 'magma is no ground to stand on');
});

test('the breath reflex gives way to a command it has cut three times at the same place with no health lost, and not otherwise', () => {
    const cuts = new Map(), at = new Vec3(10, 40, 10), ask = (more = {}) => yieldsTo(cuts, { label: 'action:goToSurface', at, health: 20, air: 6, now: 0, ...more });
    assert.deepEqual([ask(), ask({ now: 20000 }), ask({ now: 40000 })], [false, false, false], 'three cuts');
    assert.equal(ask({ now: 41000 }), false, 'the same cut, a second later');
    assert.equal(ask({ now: 60000 }), true, 'the fourth time it is let go on');
    assert.equal(ask({ now: 61000, air: 2 }), false, 'not with the air nearly gone');
    assert.equal(ask({ now: 80000, health: 18 }), false, 'health was lost: counted anew');
    assert.equal(ask({ now: 100000, health: 18 }), false);
    const far = new Map();
    for (const now of [0, 20000, 40000]) yieldsTo(far, { label: 'action:goToSurface', at, health: 20, now });
    assert.equal(yieldsTo(far, { label: 'action:goToSurface', at: new Vec3(30, 40, 10), health: 20, now: 60000 }), false, 'another place');
    const mode = new Map();
    for (const now of [0, 20000, 40000, 60000]) assert.equal(yieldsTo(mode, { label: 'mode:unstuck', at, health: 20, now }), false, 'only for a command of the model');
});

test('with a pickaxe short in the Nether the stone for a new one goes into no wall and no cell', () => {
    const short = (items, uses = [35]) => bot_in(() => 'netherrack', { dimension: 'the_nether', items, uses });
    assert.equal(pickStoneHeld(short({ cobblestone: 3, netherrack: 20 })), 'cobblestone');
    assert.equal(pickStoneHeld(short({ cobblestone: 4, netherrack: 20 })), null, 'the fourth may go into a wall');
    assert.equal(pickStoneHeld(short({ cobblestone: 3, netherrack: 20 }, [131, 60])), null, 'enough uses: nothing is held back');
    assert.equal(pickStoneHeld(Object.assign(short({ cobblestone: 3 }), { game: { dimension: 'overworld' } })), null, 'only in the Nether');
    assert.equal(pickStoneHeld(short({ blackstone: 5, cobblestone: 2 }, [])), 'blackstone', 'no pickaxe at all: two are short, six stones');
    const bot = short({ cobblestone: 3, netherrack: 20, crafting_table: 1, stick: 2 });
    assert.deepEqual(fillers(bot).map(item => item.name), ['netherrack']);
    // (r4) but a fall and closing in from harm take it, last of all: left out there, a bot with nothing else fell and was not caught
    assert.equal(blocksToClose(bot).map(item => item.name).at(-1), 'cobblestone', 'last, after the netherrack');
    assert.equal(blocksToClose(short({ cobblestone: 3 })).some(item => item.name === 'cobblestone'), true, 'and the only block there is does');
    assert.equal(fillerOf(bot).name, 'netherrack');
    assert.equal(fillerOf(short({ cobblestone: 3 })), null, 'not as the last block either');
    assert.deepEqual(fillers(short({ cobblestone: 3 })), []);
    assert.equal(fillerOf(short({ cobblestone: 3 }, [131, 60])).name, 'cobblestone', 'with uses enough it is a block as any other');
});

// ---- (r4) a practice run: dry at y 33 under the sea, "3 blocks under the land", no stair dug, 18 calls in a circle ----

/** A sea 30 deep over a cave: floor of stone up to y 33, water from 34 to 63. `more(x, y, z)` puts other blocks in. */
const under_sea = (more = () => null) => (x, y, z) => more(x, y, z) ?? (y <= 33 ? (y >= 30 && y <= 31 && Math.abs(x) <= 1 && Math.abs(z) <= 1 ? null : 'stone') : y <= 63 ? 'water' : null);
const in_cave = (world, more = {}) => Object.assign(bot_in(world, { at: new Vec3(0.5, 30, 0.5) }), more);

test('the depth under the land counts to the open sky: water over the head, and bubbles over magma, are no land', () => {
    assert.equal(dryAbove(in_cave(under_sea())), null, 'nothing but sea over it');
    // a magma block on the floor of the sea with its column of bubbles over it: that was the "land 3 blocks up"
    const magma = under_sea((x, y, z) => (x === 2 && z === 0 ? (y === 33 ? 'magma_block' : y > 33 && y <= 63 ? 'bubble_column' : null) : null));
    assert.equal(dryAbove(in_cave(magma)), null);
    // an island 40 blocks to the east: not within 24, but within 60
    const island = under_sea((x, y) => (x >= 40 && x <= 46 && y > 33 && y <= 64 ? 'stone' : null));
    assert.equal(dryAbove(in_cave(island)), null);
    const land = dryAbove(in_cave(island), 60);
    assert.deepEqual([land.x, land.y], [40, 65], 'its nearest edge, the place to stand on it');
});

test('up through the water only where it is 30 deep or less, three blocks from any magma, in health, with the air full, and not to a drowned by night', () => {
    assert.equal(DEEP_WATER, 30);
    const up = seaFloorAbove(in_cave(under_sea()));
    assert.deepEqual([up.floor, up.water], [33, 30]);
    assert.equal(seaFloorAbove(in_cave(under_sea((x, y) => (y === 64 ? 'water' : null)))), null, '31 blocks of water are too many');
    const magma = under_sea((x, y, z) => (x === 2 && z === 0 ? (y === 33 ? 'magma_block' : y > 33 && y <= 63 ? 'bubble_column' : null) : null));
    const off = seaFloorAbove(in_cave(magma));
    assert.ok(Math.max(Math.abs(off.x - 2), Math.abs(off.z)) > 3, `shifted from the magma at 2, 0: ${off.x}, ${off.z}`);
    const swimmer = (more = {}) => ({ health: 20, oxygenLevel: 20, entity: { position: new Vec3(0, 30, 0) }, entities: {}, inventory: { slots: [] }, time: { timeOfDay: 6000 }, ...more });
    assert.equal(noSwimUp(swimmer(), 30), null);
    assert.match(noSwimUp(swimmer(), 31), /31 blocks of water stand over it/);
    assert.match(noSwimUp(swimmer({ health: 13 }), 20), /health is 13, and it takes 14/);
    assert.match(noSwimUp(swimmer({ oxygenLevel: 12 }), 20), /the air is not full/);
    const drowned = { 3: { name: 'drowned', position: new Vec3(8, 40, 0) } };
    assert.equal(noSwimUp(swimmer({ entities: drowned }), 20), null, 'by day');
    assert.match(noSwimUp(swimmer({ entities: drowned, time: { timeOfDay: 18000 } }), 20), /a drowned is in sight, it is night, and there is no shield/);
    const armed = Object.assign(Array(46).fill(null), { 45: { name: 'shield' } });
    assert.equal(noSwimUp(swimmer({ entities: drowned, time: { timeOfDay: 18000 }, inventory: { slots: armed } }), 20), null);
});

// ---- (r4) honest sight: land and water that were never seen are not known, though the chunk is loaded ----

test('a stair to land goes only to land the bot has seen, and a dry place only where it was seen or is in reach', () => {
    const island = under_sea((x, y) => (x >= 40 && x <= 46 && y > 33 && y <= 64 ? 'stone' : null));
    const bot = in_cave(island);
    assert.equal(dryAbove(bot, 60, () => false), null, 'loaded, and never seen: not known');
    assert.equal(dryAbove(bot, 60, (p) => p.x === 44).x, 44, 'the part of it that was seen');
    assert.equal(dryAbove(bot, 60).x, 40, 'with every block known, as on xray');
    // a pool in a cave: its rim is found when seen, the step beside the bot also unseen, a bank eight blocks off not
    const pool = (x, y, z) => (y < 62 ? 'stone' : y === 62 || y === 63 ? (Math.abs(x) <= 1 && Math.abs(z) <= 1 ? 'water' : 'stone') : y >= 68 ? 'stone' : null);
    const wet = bot_in(pool, { at: new Vec3(0.5, 63, 0.5), in_water: true, on_ground: false });
    assert.notEqual(dryStandNear(wet, 12, () => false), null, 'one step from the water: felt, not seen');
    const wide = (x, y, z) => (y < 62 ? 'stone' : y === 62 || y === 63 ? (Math.abs(x) <= 8 && Math.abs(z) <= 8 ? 'water' : 'stone') : y >= 68 ? 'stone' : null);
    const far = bot_in(wide, { at: new Vec3(0.5, 63, 0.5), in_water: true, on_ground: false });
    assert.equal(dryStandNear(far, 12, () => false), null, 'a bank nine blocks off that was never seen');
    assert.equal(Math.max(Math.abs(dryStandNear(far, 12, () => true).x), Math.abs(dryStandNear(far, 12, () => true).z)), 9);
});

test('of the sea over a cave only what was seen is known: the side with least water, magma in view, and how deep it is at the most by its own height', () => {
    assert.deepEqual([waterAtMost(33), waterAtMost(60), waterAtMost(70)], [30, 3, 0]);
    // a cave under the sea with water coming down its west side, which the bot has seen, and the same unseen to the east
    const leak = under_sea((x, y) => ((x <= -3 || x >= 3) && y >= 31 && y <= 33 ? 'water' : null));
    const bot = in_cave(leak);
    assert.deepEqual(leastWater(bot, 16, (p) => p.x < 0), { x: 1, z: 0 }, 'east: nothing was seen there');
    assert.deepEqual(leastWater(bot, 16, (p) => p.x > 0), { x: -1, z: 0 });
    assert.notDeepEqual(leastWater(bot, 16, () => true), { x: 1, z: 0 }, 'all of it seen: not into the water on either side');
    const magma = under_sea((x, y, z) => (x === 2 && z === 0 ? (y === 33 ? 'magma_block' : y > 33 && y <= 63 ? 'bubble_column' : null) : null));
    assert.equal(magmaSeen(in_cave(magma), 3, () => false), null, 'behind rock, never seen: not known');
    assert.deepEqual(magmaSeen(in_cave(magma), 3, () => true).x, 2);
    assert.equal(magmaSeen(in_cave(under_sea((x, y, z) => (x === 6 && z === 0 && y === 33 ? 'magma_block' : null))), 3, () => true), null, 'six blocks off');
});

// ---- (r4) the same for the start: what is over, under and round the bot is known only as far as it was seen ----

test('on honest sight a roof, the ground of a column and the rock under the feet are what was seen of them', () => {
    const hill = (x, y) => (y < 64 || (y >= 70 && y <= 90) ? 'stone' : null); // a cave six high under twenty of rock
    const bot = bot_in(hill, { items: { dirt: 10 } });
    const none = () => false, all = () => true, underside = (p) => p.y === 70;
    const was = settings.sight;
    try {
        settings.sight = 'xray';
        assert.equal(hasRoof(bot, new Vec3(0, 64, 0), all), true, 'three blocks of rock, as before');
        assert.equal(hasRoof(bot, new Vec3(0, 64, 0), underside), false, 'on xray one block is no roof');
        assert.equal(buried(bot, all), true);
        settings.sight = 'honest';
        assert.equal(hasRoof(bot, new Vec3(0, 64, 0), none), false, 'nothing seen over it: not known');
        assert.equal(hasRoof(bot, new Vec3(0, 64, 0), underside), true, 'the underside of the rock was seen: a roof, however thick');
        // (r4) but not an overhang on the land: one seen block of rock over a cell at y 64 is a roof only with rock seen over five of the nine cells
        const one = (p) => p.y === 70 && p.x === 0 && p.z === 0, four = (p) => p.y === 70 && p.x <= 0 && p.z <= 0, six = (p) => p.y === 70 && p.x <= 0;
        assert.equal(hasRoof(bot, new Vec3(0, 64, 0), one), false, 'an overhang: one cell of nine');
        assert.equal(hasRoof(bot, new Vec3(0, 64, 0), four), false);
        assert.equal(hasRoof(bot, new Vec3(0, 64, 0), six), true, 'six of nine');
        const low = (x, y) => (y < 40 || (y >= 46 && y <= 90) ? 'stone' : null);
        assert.equal(hasRoof(bot_in(low, { at: new Vec3(0.5, 40, 0.5) }), new Vec3(0, 40, 0), (p) => p.y === 46 && p.x === 0 && p.z === 0), true, 'under y 60 one seen block is a roof');
        const tree = (x, y) => (y < 64 ? 'stone' : y >= 70 && y <= 75 ? 'oak_leaves' : null);
        assert.equal(hasRoof(bot_in(tree), new Vec3(0, 64, 0), () => true), false, 'leaves are no rock');
        assert.equal(buried(bot, one), false, 'nor buried under an overhang');
        assert.equal(buried(bot, six), true);
        assert.equal(buried(bot, none), false);
        assert.equal(buried(bot, underside), true);
        // the ground of a column: the highest block that was seen, not the top of what is loaded
        assert.equal(groundAt(bot, 5, 0, all), 91);
        assert.equal(groundAt(bot, 5, 0, none), null, 'never seen: no ground is known there');
        assert.equal(groundAt(bot, 5, 0, (p) => p.y <= 63), 64, 'the floor of the cave was seen, the land over it was not');
        assert.deepEqual(topSeen(bot_in((x, y) => (y < 60 ? 'stone' : y < 63 ? 'water' : null)), 0, 0, all), { y: 62, wet: true });
        // under the feet: what was never seen rules no hole out, and what was seen does
        const ground = (x, y, z) => (y >= 64 ? null : y === 61 && x === 0 && z === 0 ? null : 'dirt'); // a hollow three under the feet
        const digger = bot_in(ground, { items: { dirt: 10 } });
        assert.equal(canBurrow(digger, all), false, 'the hollow was seen');
        assert.equal(canBurrow(digger, (p) => p.y >= 63), true, 'only the block it stands on was seen: it finds out as it digs');
    } finally { settings.sight = was; }
});

test('a chunk of the Nether counts as searched only when something of it was in view', () => {
    const bot = { entity: { position: new Vec3(8, 70, 8) }, world: { getColumn: () => ({}) } };
    const was = settings.sight;
    try {
        settings.sight = 'honest';
        const seen = new Set();
        noteChunks(bot, seen, (cx, cz) => cx === 0 && cz >= 0 && cz <= 1);
        assert.deepEqual([...seen].sort(), ['0,0', '0,1'], 'loaded all round, and two of them looked into');
        noteChunks(bot, seen, () => true);
        assert.equal(seen.size, 81, 'four chunks to every side, once they were seen');
    } finally { settings.sight = was; }
});
