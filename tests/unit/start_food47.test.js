// (r4, 4.7) Food before the first way down, every time (the rule). In 4.6 one went into a cave for the stone of its tools (y 73 to 36) and
// on with no meal: under the ground the food rule no longer asked. Another looked four minutes, went down with three chickens under the
// exception that was there then, and was told "first: iron" by its model.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { lookHeading, lookProgress, lookAgain, turnAbout, failedTimes, preySeen, toolsToMake, isHungry, foodTurned, LOOK_FAR, LOOK_GAIN, LOOK_MS, TOOLS_ON, lavaFirst, diamondAside, wayUp, lookTurns, firstWaits, nextStep, foodFirst, foodHeld, leftOut, stoneFloor, firstStone, belowLand, stoneRound, FOOD_DEPTH, FOOD_LEAST, FOOD_DOWN, FIRST_FOOD_MS, STONE_DEPTH } from '../../src/agent/library/start.js';

const state = (have = {}, more = {}) => ({ have, worn: [], uses: 0, smelting: { iron: 0, food: 0, gold: 0, ready: false }, day: false, animals: null, given_up: new Set(), ...more });
const TOOLS = { stone_pickaxe: 2, stone_sword: 1, oak_planks: 38, crafting_table: 1, coal: 9, cobblestone: 20 };

test('(4.7) food comes first before the first way down: under twenty meals, by night too, and no time of looking under six', () => {
    assert.deepEqual([FOOD_LEAST, FOOD_DOWN, FIRST_FOOD_MS], [20, 6, 600000]); // (r4) 12 was too little
    const is = (have, more = {}, before = true, look_ms = 0) => foodFirst(state(have, { day: true, ...more }), before, look_ms);
    assert.equal(is(TOOLS), true);
    assert.equal(is({ ...TOOLS, chicken: 3 }), true, 'three chickens are no twenty meals');
    assert.equal(is({ ...TOOLS, beef: 5, cooked_beef: 15 }), false, 'raw ones count');
    assert.equal(is({ ...TOOLS, beef: 5 }, { smelting: { iron: 0, food: 15, gold: 0, ready: false } }), false, 'and those in a furnace');
    assert.equal(is(TOOLS, {}, false), false, 'not once the first way down is behind it');
    assert.equal(is(TOOLS, { day: false }), true, 'the night opens no way down');
    assert.equal(is(TOOLS, { portal: true }), false);
    // the four minutes are gone. One limit: ten minutes of looking by day, and six meals
    assert.equal(is({ ...TOOLS, chicken: 3 }, {}, true, 240000), true);
    assert.equal(is({ ...TOOLS, chicken: 11 }, {}, true, 599000), true);
    assert.equal(is({ ...TOOLS, chicken: 6 }, {}, true, 600000), false, 'with six it goes down then');
    assert.equal(is({ ...TOOLS, chicken: 5 }, {}, true, 600000), true, 'with five it looks on');
    assert.equal(is(TOOLS, {}, true, 3600000), true, 'for as long as it takes');
    // and it is said, for whoever decides about the run
    const held = (have, look_ms) => { const s = state(have, { day: true }); return foodHeld({ ...s, food_first: foodFirst(s, true, look_ms) }, look_ms); };
    assert.equal(held({ ...TOOLS, chicken: 5 }, 599000), null);
    assert.match(held({ ...TOOLS, chicken: 5 }, 660000), /^FOOD FIRST: 5 meals after 11 minutes of looking, under the 6 it goes down with\. It looks on and does not go down/);
    assert.equal(held({ ...TOOLS, chicken: 6 }, 660000), null);
    // no time of looking takes "look" out before the first way down, and no skip word: only the cap of one call in one place, where no land is to walk to
    const out = (more) => [...leftOut({ skip: new Set(), failed: new Map(), looks: 0, food_ms: 0, ...more }, new Vec3(0, 64, 0), true)].join(' ');
    assert.equal(out({ look_ms: 3600000, looks: 40, food_ms: 3600000, skip: new Set(['look', 'animals']) }), '');
    assert.equal(is(TOOLS, { given_up: new Set(['look']) }), true, '(4.7b) nor that cap, under six meals: see below');
    assert.equal(is(TOOLS, { given_up: new Set(['animals', 'iron', 'tools']) }), true);
    for (const iron of [{ raw_iron: 1 }, { iron_ingot: 1 }, { iron_pickaxe: 1 }]) assert.equal(is({ ...TOOLS, ...iron }), false, JSON.stringify(iron));
    assert.equal(is(TOOLS, { smelting: { iron: 2, food: 0, gold: 0, ready: false } }), false);
});

test('(4.7) while food comes first nothing begins that leads down: the animal in sight or the looking on, and by night neither', () => {
    const land = { uses: 200, day: true, food_first: true };
    assert.equal(nextStep(state(TOOLS, { uses: 200, day: true })).step, 'look', 'as it was by day on the land');
    assert.equal(nextStep(state(TOOLS, land)).step, 'look');
    assert.equal(nextStep(state(TOOLS, { ...land, animals: 60 })).step, 'animals');
    // by night: as it was, down for iron. Now nothing
    assert.equal(nextStep(state(TOOLS, { uses: 200 })).step, 'iron');
    assert.equal(nextStep(state(TOOLS, { ...land, day: false })).step, 'ready', 'the round shuts it in until it is light');
    assert.equal(nextStep(state(TOOLS, { ...land, day: false, animals: 20 })).step, 'ready');
    // hunts that came to nothing here: on over new land, and never down
    assert.equal(nextStep(state(TOOLS, { ...land, animals: 60, given_up: new Set(['animals']) })).step, 'look');
    // whatever the plan would come to, nothing of it leads down
    for (const more of [{}, { animals: 30 }, { deep: true }, { deep: true, below: 30 }, { deep: true, below: 30, foe: true }, { coal: 5 }, { gold: 5 }, { hurry: true }, { water_near: true }, { given_up: new Set(['animals']) }, { given_up: new Set(['wood']) }, { treeless: true }])
        for (const have of [{}, { oak_planks: 30 }, { oak_planks: 30, crafting_table: 1 }, TOOLS, { ...TOOLS, chicken: 5 }, { ...TOOLS, cobblestone: 0 }])
            for (const uses of [0, 5, 200]) {
                const { step } = nextStep(state(have, { ...land, uses, ...more }));
                assert.ok(['wood', 'tools', 'blocks', 'pickaxe', 'sword', 'animals', 'look', 'boat', 'table'].includes(step), `${step}: ${JSON.stringify(more)} ${JSON.stringify(have)} ${uses}`);
            }
    // wood and the tools are made in passing, as before
    assert.equal(nextStep(state({ oak_planks: 30, crafting_table: 1 }, { ...land, uses: 0, given_up: new Set(['wood']) })).step, 'tools');
    // tools that found no stone near the grass are no end: it looks on, hunts with its hands, and tries again on new land
    assert.equal(nextStep(state({ oak_planks: 30, crafting_table: 1 }, { ...land, uses: 0, given_up: new Set(['wood', 'tools']) })).step, 'look');
    assert.equal(nextStep(state({ oak_planks: 30, crafting_table: 1 }, { uses: 0, day: true, given_up: new Set(['wood', 'tools']) })).step, 'tools', 'as it was without the rule');
    // coal beside the way is for later: its ore may lie in a cave
    assert.notEqual(nextStep(state({ ...TOOLS, oak_planks: 4 }, { ...land, coal: 5 })).step, 'coal');
    // with twelve meals the way down is open
    assert.equal(nextStep(state({ ...TOOLS, beef: 20 }, { uses: 200, day: true, food_first: false })).step, 'iron');
});

test('(4.7) the net: after a fall or a fight that took it down too early it goes back up for food, before anything else', () => {
    const cave = { uses: 200, day: true, deep: true, food_first: true, below: 37 };
    assert.equal(nextStep(state(TOOLS, { ...cave, food_first: false })).step, 'iron', 'as it was in 4.6: in the cave, no meal, and on to iron');
    assert.equal(nextStep(state(TOOLS, cave)).step, 'look');
    assert.equal(nextStep(state(TOOLS, { ...cave, animals: 30 })).step, 'animals');
    assert.equal(nextStep(state({ oak_planks: 30, crafting_table: 1 }, { ...cave, uses: 0 })).step, 'look', 'before the tools too');
    assert.equal(nextStep(state(TOOLS, { ...cave, below: FOOD_DEPTH })).step, 'look');
    assert.equal(nextStep(state(TOOLS, { ...cave, day: false })).step, 'ready', 'by night shut in where it is');
    assert.equal(foodFirst(state({ ...TOOLS, raw_iron: 2 }, { day: true }), true), false, 'with the first iron in the pack nobody climbs out of the deep for it');
});

test('(4.7) while food comes first stone is taken from the land or a hole of three blocks under the grass, and from no deeper', async () => {
    const bot = { start_land: 73.5, entity: { position: new Vec3(0.5, 73, 0.5) }, start_run: { food_first: true }, inventory: { get slots() { return bot.items; }, items: () => bot.items }, items: [], output: '' };
    assert.equal(STONE_DEPTH, 4, 'under its feet, which stand on the grass');
    assert.equal(stoneFloor(bot), 73 - STONE_DEPTH);
    assert.equal(stoneFloor({ ...bot, start_run: { food_first: false } }), -Infinity);
    assert.equal(stoneFloor({ ...bot, start_run: null }), -Infinity);
    assert.equal(stoneFloor({ ...bot, start_land: undefined }), 73 - STONE_DEPTH, 'where no land was noted yet, where it stands');
    bot.entity.position = new Vec3(0.5, 36, 0.5);
    assert.equal(belowLand(bot), 37.5);
    assert.equal(belowLand({ entity: { position: new Vec3(0, 70, 0) } }), 0);
    bot.entity.position = new Vec3(0.5, 73, 0.5);
    // the search is given the floor, and its level is no lower
    const calls = [];
    const find = (got) => async (num, secs, level, floor) => { calls.push({ num, secs, level, floor }); if (got[calls.length - 1]) bot.items = [{ name: 'cobblestone', count: got[calls.length - 1] }]; return got[calls.length - 1] >= num; };
    assert.equal(await firstStone(bot, 8, 90, find([8])), true);
    assert.deepEqual(calls, [{ num: 8, secs: 30, level: 69, floor: 69 }]);
    // none near the grass: no second search further down, and it is said
    calls.length = 0; bot.items = [];
    assert.equal(await firstStone(bot, 8, 90, find([0, 8])), false);
    assert.equal(calls.length, 1);
    assert.match(bot.output, /No stone within 4 blocks under the land here: none from further down before the food is there/);
    // and with no floor it is as it was
    calls.length = 0; bot.items = []; bot.start_run = { food_first: false };
    await firstStone(bot, 8, 90, find([8]));
    assert.deepEqual(calls, [{ num: 8, secs: 90, level: 61, floor: undefined }]);
});

test('(4.7) "first: iron" waits while food comes first, and what is done on the land does not', () => {
    const hungry = state(TOOLS, { uses: 200, day: true, food_first: true });
    for (const first of ['iron', 'coal', 'gold', 'water', 'diamonds', 'obsidian', 'pour', 'blocks', 'portal']) assert.equal(firstWaits(first, hungry), true, first);
    for (const first of ['wood', 'animals', 'look', 'bed', 'flint', 'smelt', 'craft', 'spare', 'shears']) assert.equal(firstWaits(first, hungry), false, first);
    assert.equal(firstWaits(null, hungry), false);
    assert.equal(nextStep(hungry).step, 'look', 'what is done in its place is the search for food');
    const waits = (have, more, look_ms = 0) => { const s = state(have, { uses: 200, day: true, ...more }); return firstWaits('iron', { ...s, food_first: foodFirst(s, true, look_ms) }); };
    assert.equal(waits(TOOLS), true);
    assert.equal(waits({ ...TOOLS, chicken: 3 }, {}, 360000), true, 'as in 4.6: three chickens, and "first: iron" at minute 6');
    assert.equal(waits(TOOLS, { day: false }), true, 'by night too');
    assert.equal(waits({ ...TOOLS, cooked_beef: 20 }), false, 'with twenty meals the word is done at once');
    assert.equal(waits({ ...TOOLS, chicken: 6 }, {}, 600000), false, 'and with six after ten minutes of looking');
});

test('(4.7) the hole for the first stone ends at the floor', async () => {
    const at = new Vec3(0, 70, 0);
    const bot = { entity: { position: at.offset(0.5, 0, 0.5) }, inventory: { slots: [], items: () => [] }, blockAt: () => ({ name: 'stone' }), interrupt_code: false };
    let downs = 0;
    const down = async () => { downs++; bot.entity.position = bot.entity.position.offset(0, -1, 0); return true; };
    await stoneRound(bot, 99, Date.now() + 20000, { dig: async () => true, down, gather: async () => {}, floor: 68 });
    assert.equal(downs, 2, 'to y 68 and no further');
    assert.equal(Math.floor(bot.entity.position.y), 68);
});

test('(4.7) the looking goes on away from where it began, and the way back is tried last', () => {
    const origin = new Vec3(0, 64, 0);
    // at the start: straight on, then to the sides, as it was
    assert.deepEqual(lookTurns(0, origin, origin), [0, 1, -1, 2, -2, 3, -3, 4]);
    assert.deepEqual(lookTurns(3, origin, null), [0, 1, -1, 2, -2, 3, -3, 4]);
    // 90 blocks east of it, heading east: on east, and west last
    assert.deepEqual(lookTurns(0, new Vec3(90, 64, 0), origin), [0, 1, -1, 2, -2, 3, -3, 4]);
    // the heading was turned round, by a coast or by ways that failed: east all the same, and the way back to the start last
    assert.deepEqual(lookTurns(4, new Vec3(90, 64, 0), origin), [4, 3, -3, 2, -2, 1, -1, 0]);
    assert.equal(lookTurns(2, new Vec3(90, 64, 0), origin)[0], -2);
    assert.equal(lookTurns(2, new Vec3(90, 64, 0), origin).at(-1), 2);
    // and from any side of the start: every first choice leads further from it than it stands
    for (const from of [new Vec3(60, 64, 60), new Vec3(-120, 64, 30), new Vec3(10, 64, -200)]) for (let heading = 0; heading < 8; heading++) {
        const [first] = lookTurns(heading, from, origin), angle = (heading + first) * Math.PI / 4;
        const off = Math.hypot(from.x, from.z), then = Math.hypot(from.x + Math.cos(angle) * 90, from.z + Math.sin(angle) * 90);
        assert.ok(then > off + 80, `${from} heading ${heading}: ${Math.round(off)} to ${Math.round(then)}`);
    }
});

test('(4.7) a direction that gave no way from this spot is tried last, whatever it would gain', () => {
    const origin = new Vec3(0, 64, 0), from = new Vec3(90, 64, 0);
    assert.deepEqual(lookTurns(0, from, origin, 90, new Set([0])), [1, -1, 2, -2, 3, -3, 4, 0]);
    // by its place on the compass, not by the heading it was tried under
    assert.deepEqual(lookTurns(1, from, origin, 90, new Set([0])), [0, -2, 1, -3, 2, 4, 3, -1]);
    assert.deepEqual(lookTurns(0, origin, origin, 90, new Set([0, 1])), [-1, 2, -2, 3, -3, 4, 0, 1]);
    assert.deepEqual(lookTurns(0, from, null, 90, new Set([7])), [0, 1, 2, -2, 3, -3, 4, -1]);
});

test('(4.7) under 10 health with nothing to eat: up for food before iron, lava and diamonds, and by night shut in just under the land', () => {
    const have = { stone_pickaxe: 6, stone_sword: 1, crafting_table: 1, oak_planks: 20, iron_pickaxe: 1, shield: 1, bucket: 1, water_bucket: 1, flint_and_steel: 1, cobblestone: 90, coal: 9 };
    const ask = (more = {}) => nextStep(state(have, { uses: 900, deep: true, coal: null, worn: ['shield'], ...more })).step;
    // as it was in 4.6: health 9, no meal, minute 15, and it went on to pour its portal
    assert.equal(ask({ hurry: true, day: true }), 'pour');
    assert.equal(ask({ hurry: true, day: true, starved: true }), 'look');
    assert.equal(ask({ hurry: true, day: true, starved: true, animals: 40 }), 'animals');
    assert.equal(ask({ day: true, starved: true }), 'look', 'before iron too');
    assert.equal(ask({ day: true, starved: true, given_up: new Set(['look', 'animals']) }), 'iron', 'none found: on');
    // by night it waits under the land, and no lava is gone for from there
    assert.equal(ask({ starved: true }), 'shelter');
    assert.equal(ask({ starved: true, hurry: true }), 'shelter');
    assert.notEqual(ask({ starved: true, hurry: true, given_up: new Set(['shelter']) }), 'pour');
    assert.notEqual(ask({ starved: true, deep: false }), 'shelter', 'on the land the dark has its own rule');
    assert.notEqual(ask({ starved: true, portal: true }), 'shelter');
});

test('(4.7) the way up leads to ground it knows, and where it knows none up a stair to the height of the land', () => {
    const bot = { entity: { position: new Vec3(0.5, -55, 0.5) }, start_heading: 0, start_land: 70.2 };
    // ground known 128 blocks east at y 70: there, where one up for one on comes out
    assert.deepEqual(wayUp(bot, null, { ground: (x) => x >= 100 ? 70 : null }), new Vec3(128, 70, 0));
    // none known, as at y -55: east all the same, 125 up and 125 on
    assert.deepEqual(wayUp(bot, null, { ground: () => null }), new Vec3(125, 70, 0));
    assert.deepEqual(wayUp(bot, new Vec3(0, 0, 50), { ground: () => null }), new Vec3(0, 70, 125), 'towards a place it is to go to');
    assert.deepEqual(wayUp(bot, null, { ground: () => null, under: 4 }), new Vec3(125, 66, 0), 'to wait under the land');
    assert.deepEqual(wayUp({ ...bot, start_land: undefined }, null, { ground: () => null }), new Vec3(119, 64, 0), 'no land noted: sea level');
    bot.entity.position = new Vec3(0.5, 70, 0.5);
    assert.equal(wayUp(bot, null, { ground: () => null }), null);
});

test('(4.7) diamond ore at its tunnel is taken at any health, unless lava lies beside it', async () => {
    const make = (health, lava = null) => {
        const pack = { iron_pickaxe: 1, cobblestone: 64 };
        const items = () => Object.entries(pack).filter(([, count]) => count).map(([name, count]) => ({ name, count, ...(/_pickaxe$/.test(name) ? { maxDurability: 250, durabilityUsed: 0 } : {}) }));
        return { username: 'bot', health, output: '', interrupt_code: false, game: { dimension: 'overworld' }, time: { timeOfDay: 3000 }, entities: {}, entity: { position: new Vec3(0.5, -40, 0.5) },
            blockAt: (p) => ({ name: lava && p.equals(lava) ? 'lava' : 'stone', boundingBox: 'block', position: p }), inventory: { items, get slots() { return items(); } } };
    };
    const run = () => ({ skip: new Set(), did: [], step: 'iron', step_began: 5 }), long = () => 400000;
    const beside = new Vec3(2, -39, 0), off = new Vec3(5, -40, 0);
    const due = (health, ores, lava) => diamondAside(make(health, lava), run(), { left: long, known: () => ores }).due();
    assert.equal(due(20, [off]), true);
    assert.equal(due(9, [off]), false, 'hurt, no way of five blocks for it, as before');
    assert.equal(due(9, [beside]), true, 'one block from the wall of its tunnel');
    assert.equal(due(3, [beside]), true, 'at any health');
    assert.equal(due(9, [beside], beside.offset(0, 1, 0)), false, 'not with lava beside the ore');
    assert.equal(due(20, [beside], beside.offset(0, 1, 0)), true, 'in good health the way to it has its own care for lava');
    // and only that one is dug for, in a short time, with no reach beyond it
    const asked = [], bot = make(9);
    await diamondAside(bot, run(), { left: long, known: () => [beside, off], dig: async (...all) => { asked.push([all[0], all[1], all[3]]); } }).take();
    assert.deepEqual(asked.map(([num, , range]) => [num, range]), [[1, 4]]);
    assert.ok(asked[0][1] <= 60);
});

test('(4.7) "portal" asked for first with nothing to build it of is the search for lava, or the plan as it stands', () => {
    const kit = { iron_pickaxe: 1, stone_pickaxe: 4, water_bucket: 1, bucket: 1, flint_and_steel: 1, cobblestone: 64, cooked_beef: 12 };
    assert.deepEqual(lavaFirst(state(kit, { uses: 400, deep: true }), { step: 'iron' }), { step: 'pour' });
    assert.deepEqual(lavaFirst(state(kit, { uses: 400, deep: true, given_up: new Set(['pour']) }), { step: 'iron' }), { step: 'iron' });
    assert.deepEqual(lavaFirst(state({ ...kit, water_bucket: 0 }, { uses: 400, deep: true }), { step: 'water' }), { step: 'water' }, 'nothing to cast with yet');
    assert.deepEqual(lavaFirst(state(kit, { uses: 400, food_first: true }), { step: 'look' }), { step: 'look' }, 'food before the way down');
    assert.notEqual(lavaFirst(state(kit, { uses: 400, deep: true })).step, 'portal');
});

// (r4, 4.7b) The rule held in the game (seed test, two bots, 9 minutes: neither went down) but the looking failed: 0 and 1 meals. One walked to
// and fro between two spots 35 blocks apart by the sea, the other tried "tools" six times on sand and dirt and moved 170 blocks.
const flatTo = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

test('(4.7d) 1: the heading is kept, and only a walk that failed turns it: by 45 degrees, then 90, and back only when all ahead has failed', () => {
    assert.deepEqual([LOOK_FAR, LOOK_GAIN, LOOK_MS], [60, 8, 20000]);
    const set = (...all) => new Set(all), turn = (base, ...failed) => lookHeading(base, set(...failed)).turn;
    // nothing has failed: straight on, whatever the heading, and whatever it sees or does not see
    for (let base = 0; base < 8; base++) assert.deepEqual(lookHeading(base), { turn: 0, heading: base });
    assert.deepEqual(lookHeading(13), { turn: 0, heading: 5 });
    // straight failed: 45 degrees, to one side and then the other, then 90
    assert.deepEqual(lookHeading(0, set(0)), { turn: 1, heading: 1 });
    assert.deepEqual(lookHeading(0, set(0, 1)), { turn: -1, heading: 7 });
    assert.equal(turn(0, 0, 1, 7), 2);
    assert.equal(turn(0, 0, 1, 7, 2), -2);
    // never more than 90 degrees back while one ahead is untried: whatever else failed, the first untried of the five ahead
    assert.equal(turn(6, 3, 2, 1), 0, 'those behind have failed, that is nothing to it');
    assert.equal(turn(0, 0, 1, 2, 3, 4, 5, 7), -2);
    for (const failed of [[0], [0, 1], [0, 7, 2], [1, 7, 2, 6], [0, 1, 7, 6]]) assert.ok(Math.abs(lookHeading(0, set(...failed, 3, 4, 5)).turn) <= 2, String(failed));
    // all five ahead failed: only then back
    assert.equal(turn(0, 0, 1, 7, 2, 6), 3);
    assert.equal(turn(0, 0, 1, 7, 2, 6, 3), -3);
    assert.equal(turn(0, 0, 1, 7, 2, 6, 3, 5), 4);
    assert.equal(lookHeading(0, set(...Array.from({ length: 8 }, (_, i) => i))), null);
});

test('(4.7d) 2: a walk has failed when it got less than 8 blocks further along the heading, and with all eight failed it begins again with the one that got furthest', () => {
    const v = (x, z) => new Vec3(x, 64, z), from = v(50, -10);
    assert.equal(lookProgress(from, v(110, -10), 0), 60);
    assert.ok(lookProgress(from, v(57, -10), 0) < LOOK_GAIN);
    assert.ok(lookProgress(from, v(50, 30), 0) < LOOK_GAIN, '40 blocks to the side are none along the heading');
    assert.ok(lookProgress(from, v(20, -10), 0) < 0, 'nor is the way back');
    assert.ok(Math.abs(lookProgress(from, v(50, 30), 2) - 40) < 1e-9);
    assert.ok(lookProgress(from, v(60, 0), 1) >= LOOK_GAIN, 'ten each way on the diagonal are fourteen');
    // down a hill or up, in a forest or in the open: the height is nothing to it
    assert.equal(lookProgress(new Vec3(0, 81, 0), new Vec3(30, 63, 0), 0), 30);
    // all eight failed: what failed is forgotten and the best one is the heading again. Standing still is no result
    const spot = { base: 6, dirs: new Set(Array.from({ length: 8 }, (_, i) => i)), gain: new Map([[6, 2], [3, 7.5], [0, -4]]) };
    assert.equal(lookHeading(spot.base, spot.dirs), null);
    assert.equal(lookAgain(spot), 3);
    assert.deepEqual([spot.base, spot.dirs.size], [3, 0]);
    assert.deepEqual(lookHeading(spot.base, spot.dirs), { turn: 0, heading: 3 });
    assert.equal(lookAgain({ base: 5, dirs: new Set([5]) }), 5, 'with no walk behind it the heading it has');
});

test('(4.7b) 3: an animal it honestly knows of ends the walk: within 80 blocks under twelve meals, by day, and until the herd has fed it', () => {
    const cow = (x, id = 1) => ({ id, name: 'cow', type: 'animal', position: new Vec3(x, 64, 0), isValid: true, metadata: [] });
    const bot = (items, entities, time = 1000) => ({ username: 'Ada', on: () => {}, once: () => {}, removeListener: () => {}, time: { timeOfDay: time }, game: { dimension: 'overworld' }, entity: { position: new Vec3(0, 64, 0) }, inventory: { items: () => items, slots: items },
        entities: Object.fromEntries(entities.map(e => [e.id, e])), start_run: { skip: new Set() } });
    assert.equal(preySeen(bot([], [cow(70)])), true);
    assert.equal(preySeen(bot([], [cow(85)])), false, 'further than it is walked for');
    assert.equal(preySeen(bot([], [cow(70)], 15000)), false, 'not by night');
    assert.equal(preySeen(bot([], [])), false);
    assert.equal(preySeen(bot([{ name: 'beef', count: 11 }], [cow(70), cow(72, 2)])), true, 'the rest of the herd, under twelve meals');
    // (r4) FOOD_WANTED is FOOD_LEAST now, 20: no band between them where only the near ones count
    assert.equal(preySeen(bot([{ name: 'beef', count: 19 }], [cow(70)])), true, 'under twenty those within 80');
    assert.equal(preySeen(bot([{ name: 'beef', count: 20 }], [cow(10)])), false, 'fed');
});

test('(4.7b) 4: tools that brought nothing on the land wait for 100 blocks of new land, the looking goes on, and no table is put down for nothing', () => {
    const run = (more) => ({ skip: new Set(), failed: new Map(), looks: 0, food_ms: 0, food_first: true, tools_none: new Vec3(2000, 63, 0), ...more });
    const out = (x, more, before = true) => [...leftOut(run(more), new Vec3(x, 70, 0), before, true)].join(' ');
    assert.equal(out(2000), 'tools');
    assert.equal(out(2099), 'tools', '99 blocks on, whatever the height');
    assert.equal(out(2100), '', 'new land: once more');
    assert.equal(out(1900), '');
    assert.equal(out(2000, { tools_none: null }), '');
    assert.equal(out(2000, { food_first: false }), '', 'with the food in the bag it is as it was: nothing goes down without tools');
    assert.equal(out(2000, {}, false), '');
    // meanwhile it looks and hunts, with its hands
    const hungry = state({ oak_planks: 30, crafting_table: 1 }, { uses: 0, day: true, food_first: true, given_up: new Set(['wood', 'tools']) });
    assert.equal(nextStep(hungry).step, 'look');
    assert.equal(nextStep({ ...hungry, animals: 20 }).step, 'animals');
    assert.equal(nextStep({ ...hungry, given_up: new Set(['wood']) }).step, 'tools', 'and on new land the tools again');
    // the table: put down only where there is stone to make something of
    assert.equal(toolsToMake({ oak_planks: 30, dirt: 11, crafting_table: 1 }), false);
    assert.equal(toolsToMake({ cobblestone: 2, crafting_table: 1 }), false);
    assert.equal(toolsToMake({ cobblestone: 3 }), true);
    assert.equal(toolsToMake({ cobblestone: 2, stone_pickaxe: 2 }), true, 'the sword, of the last two');
});

test('(4.7b) 5: nine failed looks in one place open no way down under six meals: the heading changes, and it says FOOD FIRST', () => {
    const at = new Vec3(0, 64, 0), failed = () => new Map([['look', { at, when: Date.now(), times: 9, why: 'No land to walk to in any direction.' }], ['animals', { at, when: Date.now(), times: 9, why: '' }]]);
    const out = (hungry, before = true) => [...leftOut({ skip: new Set(), failed: failed(), looks: 0, food_ms: 0 }, at, before, hungry)].sort().join(' ');
    assert.equal(out(false), 'animals look', 'as it was, for one with six meals or more');
    assert.equal(out(true), '', 'under six they stay in the plan');
    // nine more on the new heading from the same spot: no land to walk to. The looking ends in that place, and food still comes first (below): the call ends
    const strand = (x) => [...leftOut({ skip: new Set(), failed: failed(), looks: 0, food_ms: 0, no_land: at }, new Vec3(x, 64, 0), true, true)].join(' ');
    assert.equal(strand(0), 'look');
    assert.equal(strand(59), 'look');
    assert.equal(strand(60), '', 'and 60 blocks on, carried over the water say, it looks again');
    assert.equal(isHungry({ chicken: 3, cooked_beef: 2 }), true);
    assert.equal(isHungry({ chicken: 3, cooked_beef: 3 }), false);
    // and if "look" were given up all the same, food still comes first under six meals
    const is = (have) => foodFirst(state({ ...TOOLS, ...have }, { day: true, given_up: new Set(['look']) }), true);
    assert.equal(is({}), true);
    assert.equal(is({ chicken: 5 }), true);
    assert.equal(is({ chicken: 6 }), false, 'with six the old way out is as it was');
    assert.notEqual(nextStep(state(TOOLS, { uses: 200, day: true, food_first: is({}) })).step, 'iron');
    // the heading changes by a quarter turn, what failed here is forgotten, and of the places it looked from only this one is kept
    // the heading changes by a quarter turn, and what failed here is forgotten
    const bot = { start_heading: 7, start_look_bad: { at, dirs: new Set([7, 0]) } };
    assert.equal(turnAbout(bot), 1);
    assert.deepEqual([bot.start_heading, bot.start_look_bad], [1, null]);
    assert.equal(turnAbout({}), 2);
    // each failed look counts as one, the thirteenth of a call too: one failed look is no "nine"
    assert.equal(failedTimes({ step: 'look', had: 0, times: 13, food_first: true }), 1);
    assert.equal(failedTimes({ step: 'animals', had: 7, times: 40, food_first: true }), 8);
    assert.equal(failedTimes({ step: 'look', had: 8, times: 9, food_first: true }), 9, 'nine in a row are nine');
    assert.equal(failedTimes({ step: 'look', had: 0, times: 13, food_first: false }), 9, 'as it was once food no longer comes first');
    assert.equal(failedTimes({ step: 'tools', had: 0, times: 13, food_first: true }), 9);
    assert.equal(failedTimes({ step: 'gold', had: 0, times: 1 }), 6);
    assert.equal(failedTimes({ step: 'iron', had: 1, times: 2 }), 2);
    assert.equal(turnAbout({}), 2);
    assert.match(foodTurned({ chicken: 1 }), /^FOOD FIRST: 1 meals, under the 6 it goes down with, and nine looks in one place brought nothing\. It does not go down: the heading is changed/);
});
