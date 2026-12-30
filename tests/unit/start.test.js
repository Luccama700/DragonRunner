import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import minecraftData from 'minecraft-data';
import { EventEmitter } from 'node:events';
import { startSteps } from '../../src/agent/library/start.js';
import { WALL_STONE_MS } from '../../src/agent/library/start.js';
import { nicheLine, junkPlan } from '../../src/agent/library/start.js';
import { goNow, PORTAL_HURRY, HURRY_MS, doorPicks, DOOR_USES, DOOR_STONE_MS, shelterFirst, thingsLie } from '../../src/agent/library/start.js';
import { notePool, poolsKnown, toKnownPool, preyWeight } from '../../src/agent/library/start.js';
import { stoneWanted, leavesNear, LEAVES_WANTED, STONE_KEPT, diamondDigs, WOOD_ALONG, PICK_STONE } from '../../src/agent/library/start.js';
import { DIAMOND_SPARE } from '../../src/agent/library/digging.js';
import { diamondAside, goldAside, asides, oreWatch, stringDue, stringStop, arrowsFrom, bedFrom, report, fetchGems, secondPortal, sticksAhead, foodMs, leftOut, lookAtSelf, payableNow, bareAfter, woodPlan, stageOf, scarce, findWater, nearWater, noteWater, waterPlaces, planOf, portalNear, waterAtHand, planksKept, legsShort, surplus, fuelFor, heldUp, inTheDark, intoCover, lightLeft, waitsForLight, ovensFor, picksToMake, bestVein, fuelShort, gatherIron, getReadyForNether, goodStone, ironMissing, leftAlone, mealsIn, nextStep, notePrey, planksNeeded, planksToKeep, raidersBy, shallowOre, tooHigh, sticksNeeded, startStatus, steerStart, stillMissing, veins, wetCells, woolForBeds, woolInWords, FOOD_WANTED } from '../../src/agent/library/start.js';

const state = (have = {}, more = {}) => ({ have, worn: [], uses: 0, smelting: { iron: 0, food: 0, gold: 0, ready: false }, day: false, animals: null, given_up: new Set(), ...more });
const FULL = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'shield'];
const names = (s) => ironMissing(s).map(([name]) => name);

test('its portal still counts when it has gone too far off to see it, until it is known to be gone', () => {
    let name = 'nether_portal', there = [new Vec3(0, 20, 0)];
    const bot = { registry: minecraftData('1.21.6'), game: { dimension: 'overworld' }, entity: { position: new Vec3(3.5, 20, 0.5) }, blockAt: () => name && { name } }, near = () => portalNear(bot, () => there);
    assert.ok(near());
    there = [];
    bot.entity.position = new Vec3(60.5, 20, 0.5);
    assert.deepEqual(near(), new Vec3(0, 20, 0));
    assert.deepEqual(bot.start_door.from, new Vec3(3, 20, 0), 'and where it stood');
    // cast, lit, and 60 blocks off with two diamonds that came by the way: through it, and no second one
    const kit = { have: { water_bucket: 1, bucket: 1, iron_sword: 2, iron_pickaxe: 2, stone_pickaxe: 6, flint_and_steel: 1, shears: 1, cooked_beef: 15, crafting_table: 1, stick: 8, oak_planks: 8, coal: 4, white_bed: 1, iron_ingot: 3, diamond: 2, cobbled_deepslate: 128 }, uses: 900, deep: true, poured: true, worn: ['shield', 'iron_chestplate', 'iron_leggings', 'golden_boots'] };
    assert.equal(nextStep(state(kit.have, { ...kit, portal: !!near() })).step, 'ready');
    assert.equal(nextStep(state(null, { ...kit, have: { ...kit.have, cobbled_deepslate: 90 }, portal: !!near() })).num, 128);
    assert.equal(nextStep(state(kit.have, { ...kit, portal: false })).step, 'diamonds', 'what it did when it had forgotten it');
    name = null; // not loaded
    assert.ok(near());
    name = 'air';
    assert.equal(near(), null);
    name = null;
    bot.game.dimension = 'the_nether';
    assert.equal(near(), null);
    bot.game.dimension = 'overworld';
    bot.entity.position = new Vec3(600.5, 20, 0.5);
    assert.equal(near(), null);
});

test('iron that is done in a moment is waited for, and what takes longer is not', () => {
    const at = (secs, more) => nextStep(state(null, { have: { iron_pickaxe: 1, stone_pickaxe: 2, stone_sword: 1, cobblestone: 60, stick: 8, oak_planks: 20, crafting_table: 1, coal: 5, ...more }, uses: 500, deep: true, smelting: { iron: 6, food: 0, gold: 0, ready: false, secs } })).step;
    assert.equal(at(20), 'spare', 'stone pickaxes for the Nether while it waits');
    assert.equal(at(20, { stone_pickaxe: 6 }), 'wait');
    assert.notEqual(at(90), 'wait');
    assert.notEqual(at(undefined), 'wait');
});

test('a bed is made with the table in the pack and planks left for it', () => {
    const at = (more) => nextStep(state(null, { have: { iron_pickaxe: 2, stone_pickaxe: 4, iron_sword: 1, cobblestone: 130, stick: 8, white_wool: 3, water_bucket: 1, bucket: 1, flint_and_steel: 1, shears: 1, iron_ingot: 2, cooked_beef: 15, ...more }, worn: ['shield', 'iron_chestplate', 'golden_boots'], uses: 900, deep: true, portal: true, legs_over: true })).step;
    assert.equal(at({ crafting_table: 1, oak_planks: 3 }), 'bed');
    assert.equal(at({ oak_planks: 7 }), 'table');
    assert.equal(at({ oak_planks: 5 }), 'table', 'no planks for both: the table, and no bed');
    assert.equal(at({ crafting_table: 1, oak_planks: 1 }), 'ready');
});

test('beside a lit portal iron for the leggings is looked for once', () => {
    const bare = (more) => nextStep(state(null, { have: { iron_pickaxe: 2, stone_pickaxe: 4, iron_sword: 1, cobblestone: 130, stick: 8, crafting_table: 1, white_bed: 1, water_bucket: 1, bucket: 1, flint_and_steel: 1, shears: 1, iron_ingot: 2, cooked_beef: 15 }, worn: ['shield', 'iron_chestplate', 'golden_boots'], uses: 900, deep: true, portal: true, ...more })).step;
    assert.equal(bare({}), 'iron');
    assert.equal(bare({ legs_over: true }), 'ready');
    assert.equal(planOf({}, { legs_ms: 1 }).legs_over, true, 'after one look, however short');
    assert.equal(planOf({}, { legs_ms: 0 }).legs_over, false);
});

// a land with its ground at y 63 and what it knows of water
function waterBot({ y = 26, armed = true, time = 1000, waters = [] } = {}) {
    let full = false;
    const slots = armed ? { 45: { name: 'shield', count: 1 }, 6: { name: 'iron_chestplate', count: 1 } } : {};
    const bot = { output: '', interrupt_code: false, health: 20, registry: minecraftData('1.21.6'), game: { dimension: 'overworld' }, time: { timeOfDay: time }, entities: {}, start_run: {}, start_waters: waters,
        entity: { position: new Vec3(0.5, y, 0.5) }, blockAt: (at) => { const c = at.floored(), wet = waters.some(w => w.equals(c)); return { name: wet ? 'water' : c.y >= 63 ? 'air' : 'stone', metadata: 0, boundingBox: wet || c.y >= 63 ? 'empty' : 'block', position: c }; } };
    const items = () => [{ name: full ? 'water_bucket' : 'bucket', count: 1 }];
    bot.inventory = { items, get slots() { return Object.assign([...items()], slots); } };
    return { bot, fill: () => { full = true; } };
}

test('water that was seen is remembered by places, and the nearest is gone to, in the dark only by armed bots', () => {
    const { bot } = waterBot({ y: 64, waters: [] });
    const pond = [new Vec3(20, 62, 0), new Vec3(21, 62, 0), new Vec3(90, 62, 0), new Vec3(30, 40, 0)];
    bot.blockAt = (at) => ({ name: pond.some(c => c.equals(at)) ? 'water' : at.y >= 63 ? 'air' : 'stone', metadata: 0, boundingBox: at.y >= 63 ? 'empty' : 'block' });
    noteWater(bot, () => pond);
    assert.deepEqual(bot.start_waters, [pond[0], pond[2]], 'one of each pond, and none under rock');
    noteWater(bot, () => pond);
    assert.equal(bot.start_waters.length, 2);
    assert.deepEqual(waterPlaces(bot, () => false), [pond[0], pond[2]]);
    bot.entity.position = new Vec3(100.5, 64, 0.5);
    assert.deepEqual(waterPlaces(bot, () => false)[0], pond[2]);
    bot.entity.position = new Vec3(400.5, 64, 0.5);
    assert.deepEqual(waterPlaces(bot, () => false), [], 'too far');
    const night = waterBot({ armed: false, time: 16000, waters: [pond[0]] }).bot;
    assert.deepEqual(waterPlaces(night, () => false), []);
    assert.deepEqual(waterPlaces(night, () => true), [pond[0]], 'in a cave it is no matter');
    assert.equal(waterPlaces(waterBot({ time: 16000, waters: [pond[0]] }).bot, () => false).length, 1, 'with shield and chestplate it goes');
});

test('for water it goes to what it knows, else up to the land, and never digs about for it when it may go up', async () => {
    const run = async (options, { found_after = Infinity, fills = true } = {}) => {
        const { bot, fill } = waterBot(options), did = [];
        let looks = 0;
        await findWater(bot, () => 300000, { note: () => { if (looks >= found_after && !bot.start_waters.length) bot.start_waters.push(new Vec3(200, 62, 0)); }, places: () => bot.start_waters.filter(at => !(bot.start_dry ?? []).includes(at)),
            fill: at => { did.push(`fill ${at.x}`); if (fills) fill(); return Promise.resolve(fills); }, up: () => { did.push('up'); bot.entity.position.y = 63; return Promise.resolve(true); },
            look: () => { did.push('look'); looks++; return Promise.resolve(true); }, dig: () => { did.push('dig'); return Promise.resolve(false); } });
        return { did, bot };
    };
    assert.deepEqual((await run({ waters: [new Vec3(60, 62, 0)] })).did, ['fill 60']);
    assert.deepEqual((await run({ waters: [] }, { found_after: 2 })).did, ['up', 'look', 'look', 'fill 200']);
    assert.deepEqual((await run({ waters: [] })).did, ['up', 'look', 'look', 'look', 'look'], 'and it ends');
    const dry = await run({ waters: [new Vec3(60, 62, 0), new Vec3(90, 62, 0)] }, { fills: false });
    assert.deepEqual(dry.did.slice(0, 2), ['fill 60', 'fill 90'], 'one that did not do is not gone to again');
    // without armour in the dark: one short search where it is, and then it waits
    const night = await run({ waters: [], armed: false, time: 16000 });
    assert.deepEqual(night.did, ['dig']);
    assert.equal(night.bot.start_run.water_dug, true);
});

test('known water comes before more iron when it is near, and before unknown water when it is far', async () => {
    const have = { iron_pickaxe: 1, stone_pickaxe: 4, stone_sword: 1, shield: 1, bucket: 2, flint_and_steel: 1, cobblestone: 90, stick: 8, crafting_table: 1, oak_planks: 20, cooked_beef: 15, shears: 1, coal: 9 }; // with fuel: coal beside the way comes before more iron, see nextStep
    const ask = (more, rest = {}) => nextStep(state({ ...have, ...more }, { uses: 700, stone_uses: 500, deep: true, worn: ['shield'], ...rest })).step;
    assert.equal(ask({}), 'iron');
    assert.equal(ask({}, { water_near: true }), 'water_known');
    // a step of its own: left out after it brought nothing, it does not take the search for other water with it, nor that one it
    assert.equal(ask({}, { water_near: true, given_up: new Set(['water_known']) }), 'iron');
    assert.equal(ask({}, { water_near: true, given_up: new Set(['water']) }), 'water_known');
    const kit = { iron_chestplate: 1, iron_sword: 1 };
    assert.equal(ask(kit, { given_up: new Set(['water_known']) }), 'water');
    assert.notEqual(ask(kit, { given_up: new Set(['water']) }), 'water');
    assert.ok(startSteps.includes('water') && !startSteps.includes('water_known'), 'a player names both with "water"');
    assert.equal(ask({ bucket: 0 }, { water_near: true }), 'iron', 'no bucket yet');
    assert.equal(ask({ bucket: 1, water_bucket: 1 }, { water_near: true }), 'iron');
    const far = waterBot({ waters: [new Vec3(250, 62, 0)] }), did = [];
    assert.deepEqual(waterPlaces(far.bot, () => false), []);
    far.bot.water_first = true;
    assert.equal(waterPlaces(far.bot, () => false).length, 1);
    // up toward it first, and then to what is nearest from there
    await findWater(far.bot, () => 300000, { note: () => {}, fill: async at => { did.push(`fill ${at.x}`); far.fill(); return true; }, up: () => assert.fail('up to look for other water'), look: () => assert.fail('a look for other water'),
        climb: async at => { did.push(`climb ${at.x}`); far.bot.entity.position = new Vec3(40.5, 64, 0.5); far.bot.start_waters.push(new Vec3(80, 62, 0)); } });
    assert.deepEqual(did, ['climb 250', 'fill 80']);
    // before the iron is there only what is known: it did not do, and nobody looks for other water
    const dry = waterBot({ waters: [new Vec3(60, 62, 0)] }).bot, no = () => assert.fail('a search');
    await findWater(dry, () => 300000, { known_only: true, note: () => {}, places: () => dry.start_waters.filter(at => !(dry.start_dry ?? []).includes(at)), fill: async () => false, up: no, look: no, dig: no });
    assert.equal(dry.start_dry.length, 1);
});

test('in the dark without armour water waits for the light once the short search is done', () => {
    const at = (more) => nextStep(state(null, { have: { iron_pickaxe: 1, stone_pickaxe: 4, stone_sword: 1, bucket: 2, flint_and_steel: 1, cobblestone: 90, stick: 8, crafting_table: 1, oak_planks: 20, iron_ingot: 2, cooked_beef: 15, shears: 1 }, given_up: new Set(['iron', 'gold', 'craft', 'coal']), uses: 700, deep: true, ...more }));
    assert.equal(at({}).step, 'water');
    assert.equal(at({ dark: true, water_dug: false }).step, 'water');
    assert.notEqual(at({ dark: true, water_dug: true }).step, 'water');
    assert.equal(at({ dark: true, water_dug: true, water_known: true }).step, 'water');
});

test('the first way down for iron begins by water that was seen, when it is a short walk, and only once', async () => {
    const gone = [], go = (at) => { gone.push(at.x); return Promise.resolve(); };
    const { bot } = waterBot({ y: 64, waters: [new Vec3(60, 62, 0)] });
    assert.equal(await nearWater(bot, go), true);
    assert.equal(await nearWater(bot, go), false);
    for (const x of [10, 130]) assert.equal(await nearWater(waterBot({ y: 64, waters: [new Vec3(x, 62, 0)] }).bot, go), false, `${x} blocks`);
    assert.equal(await nearWater(waterBot({ y: 26, waters: [new Vec3(60, 62, 0)] }).bot, go), false, 'not from the deep');
    assert.deepEqual(gone, [60]);
});

test('from under the ground it does not climb up for a store of wood', () => {
    const at = (logs, deep) => nextStep(state(null, { have: { stone_pickaxe: 4, stone_sword: 1, cobblestone: 200, cherry_log: logs, stick: 3, crafting_table: 1, coal: 6 }, uses: 500, deep })).step;
    assert.equal(at(4, false), 'wood', 'on the land it takes all it will need');
    assert.equal(at(12, true), 'iron');
    assert.equal(at(2, true), 'wood', 'with hardly any it has to');
});

test('moss and clay are not thrown away where there is no stone', () => {
    const pack = { moss_block: 60, clay_ball: 60, rotten_flesh: 3, raw_copper: 9 };
    assert.deepEqual(Object.keys(surplus(pack, 4)).sort(), ['raw_copper', 'rotten_flesh']);
    assert.ok('moss_block' in surplus({ ...pack, cobblestone: 64 }, 4));
});

test('empty hands: wood for everything first, then tools', () => {
    const first = nextStep(state());
    assert.equal(first.step, 'wood');
    assert.ok(first.num >= 15 && first.num <= 20, `${first.num} logs`); // (r4) fuel for 20 meals takes a log more
    assert.equal(nextStep(state({ oak_log: first.num })).step, 'tools');
});

test('the iron that is missing counts what is worn, what is better, gold for the piglins and both buckets', () => {
    assert.equal(ironMissing(state()).reduce((all, [, count]) => all + count, 0), 21, 'and two ingots to take along');
    assert.deepEqual(names(state({ water_bucket: 1, diamond_sword: 2, iron_pickaxe: 2, flint_and_steel: 1, shears: 1 }, { worn: ['shield', 'diamond_chestplate', 'iron_leggings', 'golden_boots'] })), ['bucket'], 'no helmet');
    assert.deepEqual(names(state({ water_bucket: 1, obsidian: 10, diamond_sword: 2, iron_pickaxe: 1, flint_and_steel: 1, shears: 1 }, { worn: FULL })), []);
    assert.deepEqual(names(state()), ['iron_pickaxe', 'shield', 'bucket', 'bucket', 'flint_and_steel', 'iron_chestplate', 'iron_sword']);
    const kit = { water_bucket: 1, bucket: 1, iron_sword: 2, flint_and_steel: 1, shears: 1 };
    assert.deepEqual(names(state({ ...kit, iron_sword: 1, iron_pickaxe: 1 }, { worn: ['shield', 'iron_chestplate'] })), [], 'one of each, and the leggings only of what is left over');
    assert.deepEqual(names(state({ ...kit, diamond_pickaxe: 1 }, { worn: FULL })), [], 'none to spare beside a diamond one');
    assert.deepEqual(names(state({ ...kit, stone_pickaxe: 1 }, { worn: FULL })), ['iron_pickaxe'], 'gone: one is made again');
    assert.ok(names(state({}, { worn: ['golden_chestplate'] })).includes('iron_chestplate'));
});

test('a stone pickaxe that is nearly through is made up for before more iron is dug', () => {
    assert.equal(nextStep(state({ stone_pickaxe: 1, stone_sword: 1, cobblestone: 30, oak_planks: 38, coal: 9, crafting_table: 1 }, { uses: 9 })).step, 'pickaxe');
    assert.equal(nextStep(state({ stone_pickaxe: 2, stone_sword: 1, cobblestone: 30, oak_planks: 38, coal: 9, crafting_table: 1 }, { uses: 150 })).step, 'iron');
});

test('animals by day only, and not again when it did not work', () => {
    const have = { stone_pickaxe: 2, stone_sword: 1, oak_planks: 60, crafting_table: 1 };
    assert.equal(nextStep(state(have, { uses: 200, animals: 40, day: true })).step, 'animals');
    assert.equal(nextStep(state(have, { uses: 200, animals: 40, day: false })).step, 'coal');
    assert.equal(nextStep(state(have, { uses: 200, animals: 40, day: true, given_up: new Set(['animals']) })).step, 'coal');
});

test('a few pieces are smelted at once for the pickaxe, the rest together', () => {
    const have = { stone_pickaxe: 2, stone_sword: 1, oak_planks: 38, crafting_table: 1, coal: 9, cobblestone: 90 };
    assert.deepEqual(nextStep(state(have, { uses: 200 })), { step: 'iron', num: 4 });
    assert.equal(nextStep(state({ ...have, raw_iron: 4 }, { uses: 200 })).step, 'smelt');
    assert.equal(nextStep(state(have, { uses: 200, smelting: { iron: 4, food: 0, gold: 0, ready: false } })).step, 'iron');
    assert.equal(nextStep(state(have, { uses: 200, smelting: { iron: 4, food: 0, gold: 0, ready: true } })).step, 'collect');
    assert.equal(nextStep(state({ ...have, iron_ingot: 4 }, { uses: 200 })).step, 'craft');
    assert.equal(nextStep(state({ ...have, iron_pickaxe: 1, raw_iron: 6 }, { uses: 200, worn: ['shield'] })).step, 'iron');
    assert.equal(nextStep(state({ ...have, iron_pickaxe: 1, raw_iron: 7 }, { uses: 200, worn: ['shield'] })).step, 'smelt', 'two buckets and the lighter');
    assert.equal(nextStep(state({ ...have, iron_pickaxe: 1, raw_iron: 33 }, { uses: 200, worn: ['shield'] })).step, 'smelt');
});

test('while the furnaces burn: flint, then a wait', () => {
    const have = { stone_sword: 1, iron_pickaxe: 1, oak_planks: 38, crafting_table: 1, coal: 9, cobblestone: 90 };
    const burning = { uses: 200, worn: ['shield'], smelting: { iron: 33, food: 0, gold: 0, ready: false } };
    assert.equal(nextStep(state(have, burning)).step, 'flint');
    assert.equal(nextStep(state({ ...have, flint: 1 }, burning)).step, 'spare');
    assert.equal(nextStep(state({ ...have, flint: 1, stone_pickaxe: 6 }, burning)).step, 'wait');
    assert.equal(nextStep(state({ ...have, flint: 1, oak_planks: 4, coal: 0 }, burning)).step, 'wait', 'the wood that is to burn stays');
});

test('ready with all of it, and what is missing is said', () => {
    const have = { iron_sword: 2, iron_pickaxe: 1, flint_and_steel: 1, shears: 1, water_bucket: 1, bucket: 1, cobblestone: 200, cooked_beef: FOOD_WANTED, white_bed: 1, obsidian: 10, crafting_table: 1 };
    const all = state(have, { uses: 800, worn: FULL, portal: true });
    assert.equal(nextStep(all).step, 'ready');
    assert.deepEqual(stillMissing({ ...all, worn: ['golden_boots', ...FULL] }), []);
    assert.equal(nextStep({ ...all, uses: 200, have: { ...have, stick: 4 } }).step, 'spare');
    assert.deepEqual(stillMissing({ ...all, have: { ...have, cooked_beef: 2, bucket: 0 } }), ['a piece of gold armour (piglins attack without one)', 'food (2 meals: the first job over there, nether job "hoglins" where one is in sight)']);
});

test('after a death with nothing left it begins again, by night without the animals', () => {
    assert.equal(nextStep(state({}, { day: false, animals: 10 })).step, 'wood');
});

test('no step that was given up is asked for again, whatever is there', () => {
    const steps = ['wood', 'animals', 'craft', 'collect', 'coal', 'iron', 'smelt', 'flint', 'water', 'blocks', 'bed', 'gold', 'spare', 'wait', 'gilded', 'look'];
    const have = { stone_pickaxe: 1, stone_sword: 1, raw_iron: 5, beef: 3, white_wool: 3, bucket: 1 };
    for (let mask = 0; mask < 2 ** steps.length; mask += 101) {
        const given_up = new Set(steps.filter((_, i) => mask & (1 << i)));
        assert.ok(!given_up.has(nextStep(state(have, { uses: 200, animals: 10, gold: 5, given_up, smelting: { iron: 2, food: 0, gold: 0, ready: mask % 2 === 0 } })).step));
    }
});

test('fuel and planks are counted for what is still to be made', () => {
    assert.equal(fuelShort(state({ coal: 6 })), 0);
    assert.ok(fuelShort(state({ coal: 2 })) > 0);
    const kit = { iron_sword: 2, iron_pickaxe: 2, shears: 1, flint_and_steel: 1, water_bucket: 1, bucket: 1, raw_gold: 4 };
    assert.equal(fuelShort(state(kit, { worn: FULL })), 800, 'the gold for the boots takes fuel too');
    assert.equal(fuelShort(state(kit, { worn: [...FULL, 'golden_boots'] })), 0);
    assert.ok(planksNeeded(state({ crafting_table: 1, stick: 48 }, { uses: 200, worn: ['shield'] })) <= 7);
    assert.equal(planksNeeded(state({ stick: 17 }, { uses: 200 })) - planksNeeded(state({ stick: 17, crafting_table: 1 }, { uses: 200 })), 4, 'with a table in hand there is still wood kept for another');
});

test('the sticks for all that is still to be made, and some to take along', () => {
    assert.equal(sticksNeeded(state()), 8 + 2 + 2 + 1 + 12);
    assert.equal(sticksNeeded(state({ iron_pickaxe: 2, iron_sword: 2, stone_pickaxe: 6 })), 10);
    assert.equal(sticksNeeded(state({ diamond_pickaxe: 1, iron_sword: 2, stone_pickaxe: 6 }, { stone_uses: 430 })), 8 + 4, 'worn ones are none');
    // before the furnaces take the wood: for the pickaxes only what is not to burn
    const have = { iron_pickaxe: 1, iron_sword: 1, stone_pickaxe: 1, crafting_table: 1 }, at = { deep: true, uses: 300, worn: ['shield'] };
    assert.equal(sticksAhead(state({ ...have, coal: 9, oak_planks: 40 }, at)), 10 + 10);
    assert.equal(sticksAhead(state({ ...have, raw_iron: 12, oak_planks: 12 }, at)), 10);
});

test('twenty meals do, bread and hay count, and rotten flesh does not', () => {
    assert.equal(mealsIn({ cooked_beef: 4, bread: 3, hay_block: 2, wheat: 5, rotten_flesh: 9, beef: 3, apple: 2 }), 4 + 3 + 6 + 1);
    const have = { iron_sword: 2, iron_pickaxe: 2, shears: 1, flint_and_steel: 1, water_bucket: 1, bucket: 1, cobblestone: 90, white_bed: 1, stick: 4, crafting_table: 1 };
    const ask = (more, animals = 70) => nextStep(state({ ...have, ...more }, { uses: 800, worn: FULL, day: true, animals })).step;
    assert.equal(ask({ cooked_beef: 19 }), 'animals', 'the last chance before the way down');
    assert.equal(ask({ cooked_beef: 20 }), 'pour');
    assert.equal(ask({ cooked_beef: 14, hay_block: 2 }), 'bread');
    assert.equal(ask({ cooked_beef: 18 }, null), 'look', 'none in sight: the last chance to look for some');
    assert.equal(nextStep(state({ ...have, cooked_beef: 10 }, { uses: 800, worn: FULL, day: true, given_up: new Set(['look']) })).step, 'pour');
});

test('hurt it eats and waits before the portal, and says what is missing', () => {
    const have = { iron_sword: 2, iron_pickaxe: 2, shears: 1, flint_and_steel: 1, water_bucket: 1, bucket: 1, cobblestone: 200, cooked_beef: 9, white_bed: 1, stick: 4, diamond_pickaxe: 1, obsidian: 10 };
    const ask = (more, rest) => nextStep(state({ ...have, ...more }, { uses: 800, worn: FULL, ...rest })).step;
    assert.equal(ask({}, { health: 11 }), 'heal');
    assert.equal(ask({}, { health: 16 }), 'portal');
    assert.equal(ask({ cooked_beef: 0 }, { health: 11 }), 'portal', 'nothing to heal with');
    assert.equal(ask({}, { health: 11, given_up: new Set(['heal']) }), 'portal');
    assert.ok(stillMissing(state(have, { health: 11, worn: FULL })).includes('health (11 of 20, at least 16)'));
});

test('with few meals it looks round for animals before it goes down, and not once it is down', () => {
    const have = { stone_pickaxe: 2, stone_sword: 1, oak_planks: 38, crafting_table: 1, coal: 9, cobblestone: 20 };
    assert.equal(nextStep(state({ ...have, mutton: 1 }, { uses: 200, day: true })).step, 'look');
    assert.equal(nextStep(state({ ...have, beef: 20 }, { uses: 200, day: true })).step, 'iron');
    assert.equal(nextStep(state({ ...have, beef: 19 }, { uses: 200, day: true })).step, 'look', 'nineteen are too few for the rods and the pearls');
    // with the first iron in the pack, and out of the first hole with a lid on it, but not from further down
    const begun = { ...have, mutton: 1, raw_iron: 2 };
    assert.equal(nextStep(state(begun, { uses: 200, day: true })).step, 'look');
    assert.equal(nextStep(state(begun, { uses: 200, day: true, deep: true, shallow: true })).step, 'look');
    assert.equal(nextStep(state(begun, { uses: 200, day: true, deep: true, shallow: true, animals: 70 })).step, 'animals');
    for (const more of [{ deep: true }, { deep: true, animals: 20 }, { day: false }, { smelting: { iron: 4, food: 0, gold: 0, ready: false } }, { given_up: new Set(['look']) }])
        assert.ok(!['look', 'animals'].includes(nextStep(state(begun, { uses: 200, day: true, ...more })).step), JSON.stringify(more));
});

const DEEP = { iron_sword: 2, iron_pickaxe: 2, shears: 1, flint_and_steel: 1, water_bucket: 1, bucket: 1, cobblestone: 200, cooked_beef: 15, white_bed: 1, stick: 4, crafting_table: 1, diamond_pickaxe: 1 };
const deep = (obsidian, rest) => nextStep(state({ ...DEEP, obsidian }, { uses: 800, worn: FULL, ...rest }));

test('nothing to carry asked for: ten are mined and the portal is built, whatever else is said', () => {
    assert.deepEqual(deep(0), { step: 'obsidian', num: 10 });
    assert.deepEqual(deep(0, { carry: 0, poured: false }), { step: 'obsidian', num: 10 });
    assert.equal(deep(10).step, 'portal');
    assert.equal(deep(0, { portal: true }).step, 'ready');
});

test('obsidian to carry: the first portal is cast, what is missing of it is mined, then what is carried', () => {
    assert.equal(deep(0, { carry: 12 }).step, 'pour');
    assert.deepEqual(deep(0, { carry: 12, poured: true, frame_short: 4 }), { step: 'obsidian', num: 4 }, 'what is cast counts');
    assert.equal(deep(4, { carry: 12, poured: true, frame_short: 4 }).step, 'portal');
    assert.equal(deep(0, { carry: 12, poured: true, frame_short: 0 }).step, 'portal', 'cast, but not lit');
    assert.deepEqual(deep(0, { carry: 12, poured: true }), { step: 'obsidian', num: 10 }, 'no frame at all: as without');
    assert.deepEqual(deep(1, { carry: 12, poured: true, portal: true, second: true }), { step: 'carry', num: 11 });
    assert.equal(deep(7, { carry: 12, poured: true, portal: true, second: true, carried_out: true }).step, 'ready');
    assert.equal(deep(12, { carry: 12, portal: true, second: true }).step, 'ready');
    assert.equal(deep(3, { carry: 12, portal: true, second: true, health: 11 }).step, 'heal');
    assert.equal(deep(0, { carry: 12, given_up: new Set(['pour']) }).step, 'obsidian');
    assert.deepEqual(stillMissing(state({ ...DEEP }, { worn: ['golden_boots', ...FULL], carry: 12, portal: true })), [], 'nobody waits for it');
    assert.match(stillMissing(state({ ...DEEP, obsidian: 1 }, { worn: ['golden_boots', ...FULL], carry: 12, frame_short: 4 })).join(), /obsidian \(1 of 4/);
});

test('beside a lit portal: three diamonds and their pickaxe for a second portal, only while it pays', () => {
    const have = { ...DEEP, diamond_pickaxe: 0 }, at = (more, rest) => nextStep(state({ ...have, ...more }, { uses: 800, worn: FULL, carry: 12, portal: true, second: true, ...rest }));
    assert.deepEqual(at({}), { step: 'gems', num: 3 });
    assert.deepEqual(at({ diamond: 2 }), { step: 'gems', num: 1 });
    assert.equal(at({ diamond: 3 }).step, 'diamond_pickaxe');
    assert.deepEqual(at({ diamond_pickaxe: 1 }), { step: 'carry', num: 12 });
    assert.equal(at({ diamond: 3, stick: 0 }).step, 'ready', 'no handle, and no way for wood');
    for (const rest of [{ second: false }, { gems_spent: true }, { given_up: new Set(['gems']) }]) assert.equal(at({}, rest).step, 'ready', JSON.stringify(rest));
    assert.deepEqual(at({}, { carry: 0 }), { step: 'gems', num: 3 }, 'the obsidian comes out of the frame on the other side');
    assert.equal(at({ diamond: 3 }, { carry: 0 }).step, 'diamond_pickaxe');
    assert.equal(at({ diamond_pickaxe: 1 }, { carry: 0 }).step, 'ready');
    assert.equal(at({ iron_pickaxe: 0 }, { deep: true, coal: null }).step, 'ready', 'stone gets no diamond');
    assert.equal(at({ diamond_pickaxe: 1 }, { second: false }).step, 'ready', 'late: straight through');
    assert.equal(at({}, { health: 11 }).step, 'heal');
    assert.equal(at({}, { portal: false }).step, 'pour', 'the portal first');
    assert.equal(at({ stick: 3 }, { uses: 700 }).step, 'gems', 'its handle is not made into a stone pickaxe');
    assert.equal(at({ stick: 8, stone_pickaxe: 4, flint: 1, white_bed: 0, white_wool: 3, oak_planks: 7 }, { uses: 700, deep: true, day: false, smelting: { iron: 6, food: 3, gold: 0, secs: 70, ready: false } }).step, 'gems', 'while the furnaces burn, and before pickaxes, flint and the bed');
    assert.equal(at({ diamond_pickaxe: 1, water_bucket: 0 }).step, 'water');
    assert.equal(at({ stick: 3 }, { uses: 700, second: false }).step, 'spare');
    assert.deepEqual(stillMissing(state(have, { worn: ['golden_boots', ...FULL], carry: 12, portal: true, second: true })), [], 'nobody waits for it');
});

test('a second portal: before minute 23, with a diamond known and lava for it, and broken off before the Nether is late', () => {
    const pack = (items, minutes) => ({ runMs: minutes === undefined ? undefined : () => minutes * 60000, inventory: { slots: Object.entries(items).map(([name, count]) => ({ name, count })) } });
    const worth = (items, minutes, { known = 1, pool = true, deep = true } = {}) => !secondPortal(pack(items, minutes), { carry: 12 }, { known: () => known, pool: () => pool, deep: () => deep });
    assert.equal(worth({}, 18), true);
    assert.equal(worth({}, 24), false);
    assert.equal(worth({}, 18, { known: 0 }), false);
    assert.equal(worth({ diamond: 3 }, 18, { known: 0 }), true, 'they came by the way');
    assert.equal(worth({}, 18, { pool: false }), false);
    assert.equal(worth({}, 18, { deep: false }), false);
    assert.equal(worth({ diamond_pickaxe: 1 }, 24), false);
    const none = (items, minutes, known) => secondPortal(pack(items, minutes), { carry: 0 }, { known: () => known, pool: () => false, deep: () => true });
    assert.equal(none({}, 18, 1), '', 'no lava is needed when nothing is carried from here');
    assert.match(none({}, 18, 0), /no diamond ore known/);
    assert.match(none({}, 24, 1), /minute 23 is past/);
    assert.equal(none({ diamond: 3 }, 60, 0), '', 'three in the pack are a pickaxe at any time');
    assert.equal(planOf(pack({ diamond: 3 }, 60), { second: true }).second, true);
    assert.equal(planOf(pack({}, 60), { second: true }).second, false);
    assert.equal(worth({ diamond_pickaxe: 1 }, 18, { known: 0 }), true);
    const plan = (minutes, second = true) => planOf(Object.assign(pack({}, minutes), { portal_cast: null, start_door: null }), { carry: 12, second, gem_ms: 0 }).second;
    assert.deepEqual([plan(25), plan(28), plan(18, false)], [true, false, false], 'found worth it in time it is ended, and not at any price');
    assert.equal(worth({}, undefined), true, 'no clock: the diamonds are near all the same');
});

test('the report never waits for a second portal: through is what comes next, and the rest is said to be worth it', () => {
    const say = (rest) => {
        const bot = Object.assign(seaBot(), { health: 20, start_door: { at: new Vec3(3, 63, 0), dimension: 'overworld' }, blockAt: () => null });
        const run = { carry: 12, gem_ms: 0, carry_ms: 0, did: [], wrong: [], failed: new Map(), skip: new Set(), pool: 40 };
        const through = report(bot, run, state({ ...DEEP, diamond_pickaxe: 0 }, { uses: 800, dig_uses: 800, worn: ['golden_boots', ...FULL], carry: 12, portal: true, second: true, deep: true, coal: null, ...rest }), 'Its time was up');
        return { through, text: bot.output };
    };
    const early = say({}), late = say({ second: false });
    assert.equal(early.through, true);
    assert.match(early.text, /^READY\./m);
    assert.match(early.text, /Missing: nothing/);
    assert.match(early.text, /Next: enterNetherPortal\.[^]*No must, but worth it while it is early: getReadyForNether once more .* 5 min at most/);
    assert.equal(late.through, true);
    assert.doesNotMatch(late.text, /No must|second portal/);
});

test('diamonds that were seen come first, then a short search, and no longer than its time', async () => {
    const make = (more = {}) => {
        const bot = Object.assign(new EventEmitter(), { username: 'bot', health: 20, output: '', interrupt_code: false, start_run: { carry: 12, ...more }, got: 0 });
        bot.inventory = { get slots() { return bot.got ? [{ name: 'diamond', count: bot.got }] : []; } };
        return bot;
    };
    const cells = (n, x = 0) => Array.from({ length: n }, (_, i) => new Vec3(x + i, -50, 0)), long = () => 400000;
    // two are known, and the search shows another
    let bot = make(), ores = cells(2), order = [];
    const dig = async (wanted, _secs, tried) => { order.push(`dig ${wanted}`); for (const cell of ores.filter(c => !tried.has(c.toString())).slice(0, wanted)) { tried.add(cell.toString()); bot.got++; } };
    const search = async (seen) => { order.push('search'); ores.push(...cells(1, 20)); return seen(); };
    assert.equal(await fetchGems(bot, 3, long, { known: () => ores, dig, search }), true);
    assert.deepEqual(order, ['dig 3', 'search', 'dig 1']);
    assert.ok(bot.start_run.gem_ms < 5000);
    // nothing more to be found: once, and not again
    bot = make(); ores = cells(1); order = [];
    assert.equal(await fetchGems(bot, 3, long, { known: () => ores, dig, search: async () => { order.push('search'); return false; } }), false);
    assert.deepEqual(order, ['dig 3', 'search']);
    assert.ok(bot.start_run.gem_ms >= 150000);
    // an ore no way leads to is no endless loop, and the time of the call may end without ending the step
    bot = make(); order = [];
    await fetchGems(bot, 3, long, { known: () => ores, dig: async () => { order.push('dig'); }, search });
    assert.deepEqual(order, ['dig']);
    bot = make(); order = [];
    await fetchGems(bot, 3, () => 5000, { known: () => ores, dig, search });
    assert.deepEqual(order, []);
    assert.ok(bot.start_run.gem_ms < 5000, 'the next call goes on with it');
    // used up in an earlier call
    bot = make({ gem_ms: 149000 });
    await fetchGems(bot, 3, long, { known: () => ores, dig, search });
    assert.deepEqual(order, []);
});

test('at a lit portal under the ground nobody is sent up for wood because the iron pickaxe is gone', () => {
    const { diamond_pickaxe, iron_pickaxe, ...have } = DEEP; // and no iron in the pack either
    const at = (rest) => nextStep(state(have, { uses: 800, worn: FULL, deep: true, coal: null, ...rest })).step;
    assert.equal(at({ portal: true }), 'ready');
    assert.equal(at({ portal: false }), 'wood', 'without a portal it is the beginning once more');
});

// two packs of practice turns at the bottom of the stairs, with gold for the boots and no coal
const WATERY = { iron_chestplate: 1, iron_leggings: 1, crafting_table: 1, flint_and_steel: 1, oak_planks: 1, oak_log: 3, cooked_beef: 6, cooked_porkchop: 4, furnace: 5, iron_sword: 2, shears: 1, water_bucket: 1, stone_sword: 1, cobbled_deepslate: 98, diamond: 3, raw_gold: 1, bucket: 1, iron_pickaxe: 2, stone_pickaxe: 1, cobblestone: 175, stick: 3 };
const DRY = { iron_chestplate: 1, iron_leggings: 1, crafting_table: 1, cobbled_deepslate: 151, stone_sword: 1, flint_and_steel: 1, cooked_mutton: 1, jungle_planks: 3, raw_gold: 1, gold_ingot: 3, iron_pickaxe: 2, shears: 1, stone_pickaxe: 2, stick: 2, obsidian: 12, furnace: 7, cobblestone: 121, diamond_pickaxe: 1, water_bucket: 1, bucket: 1, iron_sword: 2 };
test('nobody climbs out of the deep for wood because of the gold for the boots', () => {
    const at = { uses: 500, worn: ['iron_chestplate', 'iron_leggings', 'shield'], deep: true, coal: null };
    for (const have of [WATERY, DRY, { ...WATERY, raw_gold: 4 }]) assert.notEqual(nextStep(state(have, at)).step, 'wood');
    assert.equal(nextStep(state({ ...DRY }, { ...at, portal: true })).step, 'smelt');
    // nor for iron that is still to be melted: up there it is night by then
    const raw = { stone_pickaxe: 2, stone_sword: 1, crafting_table: 1, raw_iron: 33, cobblestone: 60 };
    assert.equal(nextStep(state(raw, { uses: 200, deep: true, coal: null, dark: true })).step, 'iron', 'by night never: it digs on, and coal beside the way is taken');
    assert.equal(nextStep(state(raw, { uses: 200, deep: true, coal: 4, dark: true })).step, 'coal');
});

test('the portal is cast before any diamond is looked for, and mined obsidian is the way when that has failed', () => {
    const have = { ...DEEP, diamond_pickaxe: 0, diamond: 1 };
    const ask = (rest) => nextStep(state(have, { uses: 800, worn: FULL, ...rest })).step;
    assert.equal(ask({}), 'pour', 'the step looks for the lava itself');
    assert.equal(ask({ pool: true }), 'pour');
    const none = { given_up: new Set(['pour']) };
    assert.equal(ask(none), 'diamonds', 'it found no lava here');
    assert.equal(ask({ ...none, pool: true, gems_over: true }), 'pour', 'until some shows on the way');
    assert.equal(ask({ pool: true, gems_over: true, poured: true }), 'diamonds', 'once');
    const without = (more) => nextStep(state({ ...have, ...more }, { uses: 800, worn: FULL, given_up: new Set(['iron', 'flint', 'craft', 'coal', 'wood']) })).step;
    assert.equal(without({ bucket: 0 }), 'ready', 'nothing to fetch the lava with: on to another place for iron, and no diamonds instead');
    assert.equal(without({ flint_and_steel: 0, flint: 1, iron_ingot: 4 }), 'pour', 'the lighter is made at the frame');
});

test('three diamonds become the pickaxe at once, and the portal is cast from lava all the same, unless its obsidian lies there', () => {
    const have = { ...DEEP, diamond_pickaxe: 0, crafting_table: 1, stick: 8 }, ask = (more, rest) => nextStep(state({ ...have, ...more }, { uses: 800, stone_uses: 300, worn: FULL, deep: true, given_up: new Set(['spare']), ...rest })).step;
    assert.equal(ask({ diamond: 3 }, { shine: true }), 'diamond_pickaxe');
    assert.equal(ask({ diamond: 2 }, { shine: true }), 'pour');
    assert.equal(ask({ diamond: 3, stick: 0, oak_planks: 0, oak_log: 0 }, { shine: true }), 'pour', 'without wood for it that is no reason to wait');
    assert.equal(ask({ diamond_pickaxe: 1 }, { shine: true }), 'pour');
    assert.equal(ask({ diamond_pickaxe: 1 }, { shine: true, lies: 4 }), 'pour');
    assert.equal(ask({ diamond_pickaxe: 1 }, { shine: true, lies: 12 }), 'obsidian');
    assert.equal(ask({ diamond_pickaxe: 1 }, { shine: true, poured: true }), 'obsidian', 'the casting failed');
    assert.equal(ask({ diamond_pickaxe: 1 }, {}), 'obsidian', 'with the switch off, as before');
});

test('the log says when diamonds come into sight, and why ore that was near is left behind', () => {
    const ore = { diamond: new Vec3(4, -50, 0), iron: new Vec3(8, -50, 0), gold: new Vec3(3, -50, 3) }, gone = new Set(), told = [];
    const bot = { health: 20, registry: minecraftData('1.21.6'), entity: { position: new Vec3(0.5, -50, 0.5) }, inventory: { slots: [{ name: 'iron_pickaxe', count: 1 }], items: () => [{ name: 'iron_pickaxe', count: 1, maxDurability: 250, durabilityUsed: 0 }] },
        start_veins: new Map([[ore.iron.toString(), 2]]), blockAt: (p) => { const kind = Object.keys(ore).find(k => ore[k].equals(p)); return { name: kind && !gone.has(kind) ? `${kind}_ore` : 'stone', boundingBox: 'block', position: p }; } };
    const run = { skip: new Set(), step: 'pour', shine: true }, find = (names) => Object.keys(ore).filter(kind => names.includes(`${kind}_ore`) && !gone.has(kind) && ore[kind].distanceTo(bot.entity.position) < 48).map(kind => ore[kind]);
    const look = oreWatch(bot, run, text => told.push(text), { find });
    look(); look();
    assert.deepEqual(told, ['seen: diamond ore (1) at (4, -50, 0), 4 blocks off, at pour'], 'once');
    gone.add('gold'); // it was taken
    bot.entity.position = new Vec3(-20.5, -50, 0.5);
    look(); look();
    assert.deepEqual(told.slice(1), ['passed by: diamond ore (1) at (4, -50, 0), 4 blocks at the nearest: too few blocks for a closed way',
        'passed by: iron ore (1) at (8, -50, 0), 8 blocks at the nearest: it was gone to twice and not reached']);
});

test('diamond ore in sight is gone to from any step, until there are three or it has its pickaxe, and once more after a cut', async () => {
    const make = (more = {}, pack = {}) => {
        const bot = Object.assign(new EventEmitter(), { username: 'bot', health: 20, output: '', interrupt_code: false, game: { dimension: 'overworld' }, time: { timeOfDay: 3000 }, entities: {}, entity: { position: new Vec3(0.5, -40, 0.5) },
            blockAt: (p) => ({ name: 'stone', boundingBox: 'block', position: p }), pack: { iron_pickaxe: 1, cobblestone: 64, ...pack }, ...more });
        const items = () => Object.entries(bot.pack).filter(([, count]) => count).map(([name, count]) => ({ name, count, ...(/_pickaxe$/.test(name) ? { maxDurability: 250, durabilityUsed: 0 } : {}) }));
        bot.inventory = { items, get slots() { return items(); } };
        return bot;
    };
    const ores = [new Vec3(5, -40, 0), new Vec3(6, -40, 0)], known = () => ores, long = () => 400000;
    const run = () => ({ skip: new Set(), did: [], step: 'iron', step_began: 5 });
    const bot = make(), r = run(), told = [], during = [];
    const aside = diamondAside(bot, r, { left: long, tell: text => told.push(text), known, dig: async (num, _secs, tried) => { during.push([num, r.step, aside.due()]); for (const cell of ores) tried.add(cell.toString()); bot.pack.diamond = 2; } });
    assert.equal(aside.due(), true, 'also a single vein');
    await aside.take();
    assert.deepEqual(during, [[3, 'diamonds', false]], 'and not from within itself');
    assert.deepEqual([r.step, r.step_began], ['iron', 5], 'the step goes on');
    assert.equal(aside.due(), false);
    assert.match(told[1], /\(\+2 diamond\)/);
    const due = (more, pack, left = long, skip = []) => diamondAside(make(more, pack), { ...run(), skip: new Set(skip) }, { left, known }).due();
    assert.equal(due(), true);
    assert.equal(due({}, { iron_pickaxe: 0, stone_pickaxe: 1 }), false);
    // (r4, 29 Dec) with the three, or the pickaxe, those within 16 blocks are still taken, and no others
    assert.equal(due({}, { diamond_pickaxe: 1 }), true);
    assert.equal(due({}, { diamond: 3 }), true);
    assert.equal(due({}, { iron_pickaxe: 0, diamond_pickaxe: 1 }), true, 'the diamond pickaxe digs them too');
    const off = [new Vec3(18, -40, 0)], dueFar = (pack) => diamondAside(make({}, pack), run(), { left: long, known: () => off }).due();
    assert.equal(dueFar({}), true, 'for the first three it goes further');
    assert.equal(dueFar({ diamond_pickaxe: 1 }), false);
    assert.equal(dueFar({ diamond: 3 }), false);
    const rich = make({}, { diamond: 3 }), asked = [];
    await diamondAside(rich, run(), { left: long, known, dig: async (...all) => { asked.push([all[0], all[1], all[3]]); } }).take();
    assert.deepEqual(asked, [[2, 45, 16]], 'each ore in sight, 45 s, and none further than 16 blocks');
    assert.equal(due({}, { cobblestone: 5 }), false, 'nothing to close the way with');
    assert.equal(due({ health: 8 }), false);
    assert.equal(due({}, {}, () => 9000), false);
    assert.equal(due({}, {}, long, ['diamonds']), false, 'left out by the player');
    // cut on the way: once more, and not a third time
    const cut = make(), again = run(), one = diamondAside(cut, again, { left: long, known, dig: async (_num, _secs, tried) => { tried.add(ores[0].toString()); cut.interrupt_code = true; } });
    await one.take();
    cut.interrupt_code = false;
    assert.ok(!again.shine_tried.has(ores[0].toString()));
    await one.take();
    assert.ok(again.shine_tried.has(ores[0].toString()));
    // no way to any of them is no endless loop
    const none = diamondAside(make(), run(), { left: long, known, dig: async () => {} });
    await none.take();
    assert.equal(none.due(), false);
    // (r4, 29 Dec) gold ore within 16 blocks the same way, until there are four pieces for the boots
    const gbot = make(), grun = run(), gtold = [], dug = [];
    let pieces = 1;
    const gold = goldAside(gbot, grun, { left: long, tell: text => gtold.push(text), golden: () => pieces, known, dig: async (num, secs, tried) => { dug.push([num, secs, grun.step]); tried.add(ores[0].toString()); gbot.pack.raw_gold = 2; pieces = 3; } });
    assert.equal(gold.due(), true);
    await gold.take();
    assert.deepEqual(dug, [[3, 60, 'gold']], 'what is missing of the four');
    assert.equal(grun.step, 'iron', 'the step goes on');
    assert.match(gtold[1], /\(\+2 raw_gold\)/);
    assert.equal(gold.due(), false, 'gone to once');
    const gdue = (golden, pack = {}, skip = []) => goldAside(make({}, pack), { ...run(), skip: new Set(skip) }, { left: long, golden: () => golden, known }).due();
    assert.equal(gdue(0), true);
    assert.equal(gdue(4), false, 'four pieces, or a piece of gold armour');
    assert.equal(gdue(0, { iron_pickaxe: 0, stone_pickaxe: 1 }), false, 'stone does not take gold');
    assert.equal(gdue(0, { cobblestone: 5 }), false);
    assert.equal(gdue(0, {}, ['gold']), false, 'left out by the player');
    // both together are one for closed.js and search.js: the one that is due is taken, and its words are said
    const a1 = { what: 'a', busy: false, on: false, due() { return this.on; }, took: 0, async take() { this.took++; this.on = false; } }, a2 = { ...a1, what: 'b' };
    const both = asides(a1, a2);
    assert.equal(asides(null, a1), a1);
    assert.equal(asides(null, null), null);
    assert.equal(both.due(), false);
    a2.on = true;
    assert.deepEqual([both.due(), both.what], [true, 'b']);
    await both.take();
    assert.deepEqual([a1.took, a2.took, both.due()], [0, 1, false]);
    a1.busy = true; a2.on = true;
    assert.deepEqual([both.busy, both.due()], [true, false], 'not from within one of them');
});

test('flint for arrows only while the furnaces burn, stone pickaxes to spare, boats when asked for', () => {
    const have = { ...DEEP, flint: 0 };
    assert.equal(nextStep(state(have, { uses: 800, worn: FULL, smelting: { iron: 0, food: 3, gold: 0, ready: false } })).step, 'flint');
    assert.notEqual(nextStep(state(have, { uses: 800, worn: FULL })).step, 'flint');
    assert.deepEqual(nextStep(state({ ...have, stick: 16 }, { uses: 800, worn: FULL })), { step: 'spare', num: 4 });
    assert.notEqual(nextStep(state({ ...have, diamond_pickaxe: 0, diamond: 3, stick: 2 }, { uses: 200, worn: FULL })).step, 'spare', 'the handle of the diamond pickaxe comes first');
    const early = { stone_pickaxe: 2, stone_sword: 1, crafting_table: 1, oak_planks: 60, beef: 15, coal: 9 };
    assert.deepEqual(nextStep(state(early, { uses: 200, boats: 2 })), { step: 'boat', num: 2 });
    assert.notEqual(nextStep(state(early, { uses: 200 })).step, 'boat');
});

test('after a death in the Nether it says the way back once, and does not begin a second kit', async () => {
    const bot = { username: 'a', output: '', game: { dimension: 'overworld' }, known_portals: { overworld: new Vec3(10, 64, -3) }, belongings: { deaths: [{ dimension: 'the_nether', items: {} }] } };
    assert.equal(await getReadyForNether(bot), false);
    assert.match(bot.output, /NOT BEGUN: you died in the Nether.*\(10, 64, -3\).*recoverItems over there/);
});

test('iron to take along for new shields: never looked for before the portal, and said when it is not there', () => {
    const have = { ...DEEP, coal: 2 };
    assert.notEqual(nextStep(state(have, { uses: 800, worn: FULL, keep: 3 })).step, 'iron');
    assert.notEqual(nextStep(state({ ...have, iron_ingot: 3 }, { uses: 800, worn: FULL, keep: 3 })).step, 'iron');
    assert.notEqual(nextStep(state(have, { uses: 800, worn: FULL, keep: 3, portal: true })).step, 'iron', 'nobody goes up again for it');
    assert.match(stillMissing(state({ ...have, iron_ingot: 1 }, { worn: ['golden_boots', ...FULL], keep: 3 })).join(), /iron to take along \(1 of 3/);
});

test('an animal that was seen is remembered for two minutes, and no longer than it is there', () => {
    const cow = { id: 7, name: 'cow', position: new Vec3(20, 64, 0) }, far = { id: 8, name: 'pig', position: new Vec3(200, 64, 0) };
    const bot = { entity: { position: new Vec3(0, 64, 0) }, entities: { 7: cow, 8: far } };
    notePrey(bot);
    assert.deepEqual([...bot.start_prey.keys()], [7]);
    assert.deepEqual(bot.start_prey.get(7).place, new Vec3(20, 64, 0));
    bot.start_prey.set(9, { at: Date.now(), place: new Vec3(1, 64, 0) });
    bot.start_prey.set(7, { at: Date.now() - 130000, place: new Vec3(20, 64, 0) });
    cow.position = new Vec3(300, 64, 0);
    notePrey(bot);
    assert.equal(bot.start_prey.size, 0);
});

test('the top of a tree is too high to be cut from the ground', () => {
    const at = (names) => ({ blockAt: ({ y }) => ({ name: names[y] ?? 'air', boundingBox: names[y] ? 'block' : 'empty' }) });
    const trunk = at({ 60: 'grass_block', 61: 'oak_log', 62: 'oak_log', 63: 'oak_log', 64: 'oak_log', 65: 'oak_log', 66: 'oak_log' });
    assert.deepEqual([61, 65, 66].map(y => tooHigh(trunk, new Vec3(0, y, 0))), [false, false, true]);
    const branch = at({ 60: 'grass_block', 63: 'oak_leaves', 64: 'oak_log', 65: 'oak_log' });
    assert.deepEqual([64, 65].map(y => tooHigh(branch, new Vec3(0, y, 0))), [false, true]);
    assert.equal(tooHigh({ blockAt: () => null }, new Vec3(0, 65, 0)), false, 'where nothing is known it is not ruled out');
});

test('wood for all the iron before the way down, and no climb for fuel once it is down there', () => {
    const top = { stone_pickaxe: 2, stone_sword: 1, crafting_table: 1, cobblestone: 90 };
    // 36 pieces take 24 planks, beside those for the tools
    assert.equal(nextStep(state({ ...top, oak_planks: 36 }, { uses: 200, coal: null, keep: 3 })).step, 'wood');
    const down = { ...top, iron_pickaxe: 1, raw_iron: 35 };
    // enough for shield, buckets, flint and steel: it melts what it can
    assert.equal(nextStep(state({ ...down, oak_planks: 22 }, { uses: 200, coal: null, keep: 3, deep: true })).step, 'smelt');
    for (const planks of [0, 3, 6]) for (const given_up of [new Set(), new Set(['smelt'])])
        assert.notEqual(nextStep(state({ ...down, stick: 6, oak_planks: planks }, { uses: 200, coal: null, keep: 3, deep: true, given_up })).step, 'wood', `never up again for fuel, ${planks} planks`);
    assert.equal(nextStep(state({ ...down, oak_planks: 6 }, { uses: 200, coal: 5, keep: 3, deep: true })).step, 'coal');
});

test('the first iron is melted with planks set aside for later, if there is nothing else to burn', () => {
    const have = { stone_pickaxe: 2, stone_sword: 1, crafting_table: 1, stick: 4, raw_iron: 4, cobblestone: 90 };
    const kept = (more) => planksToKeep(state({ ...have, ...more }, { uses: 200 }), 0);
    const all = planksNeeded(state(have, { uses: 200 }));
    assert.equal(kept({ oak_planks: all }), all - 3);
    assert.equal(kept({ oak_planks: all + 20 }), all, 'enough beside them');
    assert.equal(kept({ oak_planks: all, coal: 1 }), all, 'coal does it');
    assert.equal(planksToKeep(state({ ...have, oak_planks: 5 }, { uses: 200 }), 4), 4, 'the last wood stays all the same');
});

test('stone for a furnace comes before the smelting, and no number is ever nothing', () => {
    const have = { stone_pickaxe: 2, stone_sword: 1, oak_planks: 38, crafting_table: 1, coal: 9, raw_iron: 4 };
    assert.deepEqual(nextStep(state(have, { uses: 200 })), { step: 'blocks', num: 16 });
    const step = nextStep(state({ ...have, cobblestone: 30 }, { uses: 200, given_up: new Set(['smelt']) }));
    assert.equal(step.step, 'iron');
    assert.ok(step.num > 0);
});

test('ten ores a little further come before a lone one', () => {
    const lone = [new Vec3(6, 0, 0)], many = Array.from({ length: 10 }, (_, i) => new Vec3(-12, i % 3, i));
    const all = veins([...lone, ...many]);
    assert.equal(all.length, 2);
    assert.equal(bestVein(new Vec3(0, 0, 0), all, 20).vein.length, 10);
    assert.equal(bestVein(new Vec3(0, 0, 0), all, 1).vein.length, 1);
});

test('gold that is near is taken for boots, and then no iron goes into boots', () => {
    const have = { iron_pickaxe: 1, stone_sword: 1, oak_planks: 38, crafting_table: 1, coal: 9, cobblestone: 90 };
    assert.deepEqual(nextStep(state(have, { uses: 200, gold: 20 })), { step: 'gold', num: 4 });
    assert.equal(nextStep(state(have, { uses: 200, gold: 60 })).step, 'iron');
    assert.equal(nextStep(state({ ...have, iron_pickaxe: 0, stone_pickaxe: 1 }, { uses: 200, gold: 20 })).step, 'iron');
    assert.ok(!names(state({ raw_gold: 4 })).includes('iron_boots'));
    assert.equal(nextStep(state({ ...have, gold_ingot: 4 }, { uses: 200 })).step, 'gilded');
});

test('no animal in sight at the start: a look round by day', () => {
    const have = { stone_pickaxe: 2, stone_sword: 1, oak_planks: 64, crafting_table: 1 }; // (r4) fuel for 20 meals
    assert.equal(nextStep(state(have, { uses: 200, day: true })).step, 'look');
    assert.equal(nextStep(state(have, { uses: 200, day: false })).step, 'coal');
    assert.equal(nextStep(state(have, { uses: 200, day: true, given_up: new Set(['look']) })).step, 'coal');
});

test('with no more iron to be had what can be paid is made, what the portal takes before the armour', () => {
    const have = { iron_pickaxe: 1, stone_sword: 1, oak_planks: 38, crafting_table: 1, coal: 9, cobblestone: 90, iron_ingot: 3 };
    assert.equal(nextStep(state(have, { uses: 200, worn: ['shield'] })).step, 'craft');
    assert.equal(nextStep(state({ ...have, iron_sword: 2, bucket: 1, flint_and_steel: 1 }, { uses: 200, worn: ['shield'], given_up: new Set(['iron']) })).step, 'craft');
    assert.equal(nextStep(state({ ...have, iron_ingot: 8, iron_sword: 1, bucket: 2, flint_and_steel: 1 }, { uses: 200, worn: ['shield'], given_up: new Set(['iron']) })).step, 'craft', 'eight for the chestplate');
    const order = ironMissing(state()).map(([name]) => name);
    for (const name of ['bucket', 'flint_and_steel']) assert.ok(order.indexOf(name) < order.indexOf('iron_chestplate'), name);
});

test('gold armour in the bag is put on, and does not count until it is', () => {
    const have = { iron_pickaxe: 1, stone_sword: 1, oak_planks: 38, crafting_table: 1, coal: 9, cobblestone: 90, golden_boots: 1 };
    assert.equal(nextStep(state(have, { uses: 200, gold: 10 })).step, 'gilded');
    assert.equal(nextStep(state(have, { uses: 200, gold: 10, given_up: new Set(['gilded']) })).step, 'iron');
});

test('a tool is not asked for before there is wood and stone for it', () => {
    assert.equal(nextStep(state({ stone_pickaxe: 1, stone_sword: 1, crafting_table: 1, cobblestone: 9 }, { uses: 9 })).step, 'wood');
    assert.equal(nextStep(state({ stone_pickaxe: 1, crafting_table: 1, stick: 3, oak_planks: 9 }, { uses: 90 })).step, 'blocks');
});

test('the portal: diamonds, a pickaxe of them and obsidian come last, and not when it is to be cast', () => {
    const have = { iron_sword: 2, iron_pickaxe: 2, shears: 1, flint_and_steel: 1, water_bucket: 1, bucket: 1, cobblestone: 90, cooked_beef: FOOD_WANTED, white_bed: 1, stick: 4, crafting_table: 1 };
    const ask = (more, rest = {}) => nextStep(state({ ...have, ...more }, { uses: 800, worn: FULL, poured: true, ...rest }));
    assert.deepEqual(ask({}, { poured: false }), { step: 'pour' });
    assert.deepEqual(ask({}), { step: 'diamonds', num: 3 });
    assert.deepEqual(ask({ diamond: 2 }), { step: 'diamonds', num: 1 });
    assert.equal(ask({ diamond: 3 }).step, 'diamond_pickaxe');
    assert.equal(ask({ diamond: 3, stick: 0 }).step, 'wood', 'a pickaxe needs a handle');
    assert.equal(ask({ stick: 1 }).step, 'wood', 'and that is fetched before the way down');
    assert.equal(ask({ stick: 0, oak_planks: 2 }).step, 'diamonds');
    assert.equal(ask({ crafting_table: 0 }).step, 'wood', 'the table was left behind');
    assert.equal(ask({ crafting_table: 0, oak_planks: 4 }).step, 'diamonds');
    assert.equal(ask({ diamond: 3, stick: 0 }, { given_up: new Set(['wood']) }).step, 'ready');
    assert.deepEqual(ask({ diamond_pickaxe: 1, obsidian: 4 }), { step: 'obsidian', num: 6 });
    const dug = { given_up: new Set(['diamonds']) };
    assert.deepEqual(ask({ obsidian: 10 }, dug), { step: 'portal' }, 'before any more blocks');
    assert.deepEqual(ask({}, { portal: true }), { step: 'blocks', num: 128 }, 'those come when it stands');
    assert.equal(ask({ stone_pickaxe: 0, white_bed: 0, white_wool: 3, cobblestone: 41 }, { poured: false }).step, 'pour', 'nor for a bed or a spare pickaxe');
    assert.equal(ask({ iron_sword: 0, stone_sword: 1, coal: 9 }, { poured: false }).step, 'pour', 'nor for the iron of a sword');
    assert.equal(ask({ iron_sword: 0, stone_sword: 1, coal: 9 }, { poured: false, worn: ['shield'] }).step, 'iron', 'but the chestplate is there first');
    assert.equal(ask({ obsidian: 20, tuff: 110 }).step, 'portal', 'any stone counts');
    assert.equal(ask({ tuff: 110, bucket: 0 }, { portal: true }).step, 'ready', 'with the portal lit no obsidian and no second bucket is missed');
    assert.equal(ask({ obsidian: 10, tuff: 110 }, { given_up: new Set(['portal', 'diamonds']) }).step, 'ready');
    assert.equal(ask({ obsidian: 20, tuff: 40 }, { stocked: true }).step, 'portal', '130 do after a minute of digging');
    assert.equal(ask({ cobblestone: 41 }).step, 'diamonds', '40 are enough for the stairs');
    assert.equal(ask({ cobblestone: 41 }, { cast: true }).step, 'blocks');
    assert.equal(ask({}, { cast: true }).step, 'ready');
    assert.equal(ask({}, { given_up: new Set(['diamonds']) }).step, 'ready');
    assert.equal(nextStep(state({ stone_pickaxe: 2, stone_sword: 1, crafting_table: 1, oak_planks: 12 }, { uses: 200, coal: null })).step, 'wood', 'wood for all of it before the way down');
    assert.equal(nextStep(state({ stone_pickaxe: 1, stone_sword: 1, crafting_table: 1, oak_planks: 12, raw_iron: 2 }, { uses: 200, coal: 5 })).step, 'coal', 'but not once it is down');
    assert.equal(ask({ diamond_pickaxe: 1 }, { given_up: new Set(['obsidian']) }).step, 'ready');
    assert.ok(stillMissing(state({ ...have, obsidian: 4 }, { worn: FULL })).includes('obsidian (4 of 10)'));
});

test('wool counts in threes of one colour, and beds with it', () => {
    assert.equal(woolForBeds({ white_wool: 5, brown_wool: 2, red_bed: 1 }), 6);
    assert.match(woolInWords({ white_wool: 7, brown_wool: 2 }), /7 white, 2 brown, enough for 2 beds/);
    assert.equal(woolInWords({ red_bed: 1 }), '');
});

function seaBot() {
    // open sea on all sides: no tree, no land
    const water = { name: 'water', type: 1, boundingBox: 'empty', position: new Vec3(0, 62, 0), getProperties: () => ({}) };
    const bot = {
        output: '', interrupt_code: false, entity: { position: new Vec3(0, 63, 0) }, entities: {}, game: { dimension: 'overworld' }, time: { timeOfDay: 1000 },
        inventory: { items: () => [], slots: [], emptySlotCount: () => 36 }, modes: { pause: () => {}, isOn: () => false }, pathfinder: {},
        registry: { blocksByName: new Proxy({}, { get: (_, name) => ({ id: String(name).length, name }) }) },
        findBlocks: () => [], blockAt: () => water, on: () => {}, once: () => {}, removeListener: () => {},
    };
    return bot;
}

test('the whole command ends by itself, and says why, when nothing can be got', { timeout: 20000 }, async () => {
    const bot = seaBot();
    const began = Date.now();
    assert.equal(await getReadyForNether(bot, 1), false);
    assert.ok(Date.now() - began < 15000, 'and soon');
    assert.match(bot.output, /^NOT DONE YET\.[^]*\nWent wrong: wood at \(0, 63, 0\)/m);
    assert.match(bot.output, /Cross the water yourself/);
    assert.ok(!/Next: ready/.test(bot.output));
    assert.equal(startStatus(bot), null);
    assert.equal(bot.long_job, null);
});

test('blocks in the water are left alone as long as there are dry ones, and places where the air ran short always', () => {
    const water = [];
    for (let x = 0; x < 4; x++) for (let y = 40; y < 44; y++) water.push(new Vec3(x, y, 0));
    const wet = wetCells({ registry: { blocksByName: { water: { id: 1 } } }, findBlocks: () => water });
    const bed = new Vec3(1, 39, 0), wall = new Vec3(5, 41, 0), far = new Vec3(9, 41, 0);
    assert.deepEqual([bed, wall, far].map(wet), [true, true, false]);
    assert.deepEqual(leftAlone([bed, wall, far], wet, () => false), [bed, wall]);
    assert.deepEqual(leftAlone([bed, wall], wet, () => false), [], 'better wet than none');
    assert.deepEqual(leftAlone([bed, wall], wet, cell => cell === bed), [bed]);
});

test('coal is no must: without any that is dry and near, planks are burnt', () => {
    const have = { stone_pickaxe: 2, stone_sword: 1, oak_planks: 38, crafting_table: 1, cobblestone: 90 };
    assert.equal(nextStep(state(have, { uses: 200, coal: 9 })).step, 'coal');
    const wood = nextStep(state({ ...have, oak_planks: 34 }, { uses: 200, coal: null }));
    assert.equal(wood.step, 'wood');
    assert.ok(wood.num <= 12);
    assert.equal(nextStep(state({ ...have, oak_planks: 90 }, { uses: 200, coal: null })).step, 'iron');
    assert.equal(nextStep(state(have, { uses: 200, coal: null, given_up: new Set(['wood']) })).step, 'iron', 'and wood does not hold it up either');
});

test('hurt with nothing to heal it, it says so and works on, whatever the health', async () => {
    for (const health of [1, 3, 6]) {
        const bot = { ...seaBot(), health, food: 17 };
        await getReadyForNether(bot, 1);
        assert.match(bot.output, new RegExp(`HEALTH IS ${health} of 20 and nothing heals it: nothing to eat, and at hunger 17`));
        assert.doesNotMatch(bot.output, /get safe, eat and heal first/);
        assert.ok(bot.start_run.failed.size > 0 || bot.start_run.did.length > 0, 'a step was tried');
    }
});

test('hurt with nothing to eat: food first by day, but no climb out of the deep for it', () => {
    const have = { ...DEEP, coal: 2 };
    assert.equal(nextStep(state(have, { uses: 800, weak: true, day: true, animals: 90 })).step, 'animals');
    assert.equal(nextStep(state(have, { uses: 800, weak: true, day: true, animals: null })).step, 'look');
    for (const more of [{ deep: true, day: true }, { day: false }, { day: true, given_up: new Set(['look']) }])
        assert.ok(!['look', 'ready', 'heal'].includes(nextStep(state(have, { uses: 800, weak: true, animals: null, ...more })).step));
});

test('a crafting table is made at the end if it was lost, and said when there is no wood for one', () => {
    const done = { ...DEEP, coal: 2 };
    delete done.crafting_table;
    const kit = { iron_sword: 2, iron_pickaxe: 1, flint_and_steel: 1, shears: 1, water_bucket: 1, bucket: 1, cobblestone: 200, cooked_beef: FOOD_WANTED, white_bed: 1, obsidian: 10 };
    assert.equal(nextStep(state({ ...kit, oak_planks: 4 }, { uses: 800, worn: FULL, portal: true })).step, 'table');
    assert.equal(nextStep(state(kit, { uses: 800, worn: FULL, portal: true })).step, 'ready', 'without wood it is said, not tried for ever');
    assert.ok(stillMissing(state(done, { portal: true })).includes('a crafting table to take along'));
    assert.ok(!stillMissing(state({ ...done, crafting_table: 1 }, { portal: true })).includes('a crafting table to take along'));
});

test('status and change while it runs, and gone when it has ended', { timeout: 20000 }, async () => {
    const bot = seaBot();
    assert.match(steerStart(bot, { first: 'iron' }), /not running/);
    const running = getReadyForNether(bot, 1, null, 'gold');
    const job = bot.long_job;
    assert.equal(job.name, 'getReadyForNether');
    const status = job.status().split('\n');
    assert.equal(status.length, 6);
    // (r4) "looking" since 6dcfbac: the look for an archer (shelterFirst) is awaited before the first step is named, so at once it is not wood yet
    assert.match(status[1], /^Now: (wood|looking), for \d+ s, at \(0, 63, 0\)/);
    assert.match(job.change({ first: 'stone', skip: 'wool' }), /Unknown: stone\. The steps are wood, food, .*Left out: wool/);
    assert.match(job.change({ first: 'flint' }), /First: flint/);
    assert.match(job.status(), /Then: flint/);
    assert.match(job.change({ stop: true }), /it ends after this step/);
    assert.equal(await running, false);
    assert.match(bot.output, /You asked it to end/);
    assert.match(bot.output, /Left out: gold, gilded, bed/);
    assert.equal(bot.long_job, null);
    assert.equal(job.status(), null);
});

test('deep water: never dug, even when there is nothing else', () => {
    const water = [];
    for (let x = 0; x < 4; x++) for (let y = 40; y < 44; y++) water.push(new Vec3(x, y, 0));
    const wet = wetCells({ registry: { blocksByName: { water: { id: 1 } } }, findBlocks: () => water });
    assert.deepEqual([new Vec3(1, 39, 0), new Vec3(1, 43, 1), new Vec3(5, 41, 0)].map(wet.deep), [true, false, false]);
});

test('the first stone is taken dry, and not again from a place that gave nothing', () => {
    // a pool with stone in its shore, and dry stone further off
    const water = [new Vec3(2, 62, 0), new Vec3(3, 62, 0), new Vec3(3, 61, 0)];
    const bot = { registry: { blocksByName: { water: { id: 1 } } }, findBlocks: () => water, start_no_stone: [new Vec3(40, 64, 0)] };
    const good = goodStone(bot);
    assert.equal(good(new Vec3(1, 61, 0)), false, 'beside the water');
    assert.equal(good(new Vec3(3, 60, 0)), false, 'under it');
    assert.equal(good(new Vec3(12, 61, 0)), true);
    assert.equal(good(new Vec3(42, 62, 0)), false, 'twenty seconds there brought none');
});

test('raiders that were seen are kept away from, also when they are out of sight again', () => {
    const mob = (id, name, x) => ({ id, name, position: new Vec3(x, 64, 0) });
    const bot = { entity: { position: new Vec3(0.5, 64, 0.5) }, entities: { 1: mob(1, 'pillager', 60), 2: mob(2, 'pillager', 63), 3: mob(3, 'cow', 45), 4: mob(4, 'cow', -30) } };
    notePrey(bot);
    assert.equal(bot.start_raiders.length, 1, 'a group is one place');
    bot.entities = { 3: bot.entities[3] };
    notePrey(bot);
    assert.ok(raidersBy(bot, new Vec3(45, 64, 0)), 'the cow beside them');
    assert.equal(raidersBy(bot, new Vec3(-30, 64, 0)), null);
    assert.equal(raidersBy(bot, bot.entity.position), null);
    assert.ok(raidersBy(bot, new Vec3(21, 64, 0)));
    assert.equal(raidersBy({}, new Vec3(0, 64, 0)), null);
});

test('worn down to what a tunnel leaves for ores, it makes a pickaxe before it goes on for iron', () => {
    const have = { iron_pickaxe: 1, stone_sword: 1, shield: 1, cobblestone: 90, oak_planks: 8, crafting_table: 1, bucket: 1, coal: 20 }, low = { uses: 29, pick_uses: 29, dig_uses: 0, stone_uses: 40, deep: true };
    assert.equal(nextStep(state(have, low)).step, 'pickaxe');
    assert.equal(nextStep(state(have, { ...low, given_up: new Set(['pickaxe', 'wood']) })).step, 'iron', 'and does not stop when it can not make one');
    assert.equal(nextStep(state(have, { ...low, dig_uses: 128 })).step, 'iron');
});

test('two or three stone pickaxes at once, as far as stone and wood go, and the planks for the shield stay', () => {
    assert.equal(picksToMake({ cobblestone: 90, stick: 1, oak_planks: 12, crafting_table: 1 }), 2, 'the wood for the last sticks stays too');
    assert.equal(picksToMake({ cobblestone: 90, stick: 1, oak_planks: 12, shield: 1 }), 3, 'with four left for a table');
    assert.equal(picksToMake({ cobblestone: 90, stick: 2, oak_planks: 6, crafting_table: 1 }), 1);
    assert.equal(picksToMake({ cobblestone: 90, stick: 2, oak_planks: 6, shield: 1, crafting_table: 1 }), 3);
    assert.equal(picksToMake({ cobbled_deepslate: 7, stick: 9 }), 2);
    assert.equal(picksToMake({ iron_ingot: 5, stick: 9 }), 0, 'of iron then');
});

test('raw iron and nothing to burn: coal is never looked for, more iron first, then wood', () => {
    const have = { iron_pickaxe: 1, stone_pickaxe: 2, stone_sword: 1, shield: 1, cobblestone: 90, crafting_table: 1, furnace: 2, stick: 2, raw_iron: 31 }, deep = { uses: 800, pick_uses: 200, deep: true, coal: null };
    assert.equal(nextStep(state(have, deep)).step, 'wood');
    assert.equal(nextStep(state({ ...have, stick: 2, raw_iron: 9 }, deep)).step, 'iron', 'nobody climbs while there is iron to be found');
    assert.equal(nextStep(state({ ...have, coal: 1 }, deep)).step, 'smelt');
    assert.equal(nextStep(state({ ...have, oak_log: 3 }, deep)).step, 'smelt', 'planks burn, but for a table and two pickaxes');
    assert.equal(fuelFor(state({ ...have, coal: 2, oak_planks: 4 }, deep)), 16, 'the planks are for a table');
});

test('coal is not spread over furnaces that each burn a whole piece for one iron', () => {
    assert.equal(ovensFor(4, 5, 27), 1);
    assert.equal(ovensFor(4, 0, 27), 2, 'planks do for one or two');
    assert.equal(ovensFor(12, 9, 19), 4, 'with enough of it as quick as before');
    assert.equal(ovensFor(20, 2, 11), 3);
});

test('no diamonds for want of iron or a bucket, and what was given up here sends it on', () => {
    const have = { iron_pickaxe: 1, stone_sword: 1, shield: 1, cobblestone: 90, crafting_table: 1, water_bucket: 1, raw_iron: 24 };
    const stuck = state(have, { uses: 800, pick_uses: 200, deep: true, given_up: new Set(['iron', 'coal', 'wood', 'smelt', 'flint', 'spare', 'gold']) });
    assert.equal(nextStep(stuck).step, 'ready');
    assert.equal(heldUp(stuck), true);
    assert.equal(heldUp(stuck, stuck.given_up), false, 'left out by who gave the command');
    assert.equal(heldUp({ ...stuck, portal: true }), false);
    assert.equal(heldUp({ ...stuck, cast: true, have: { ...have, bucket: 1, flint_and_steel: 1 } }), false, 'ready to cast');
});

test('in the dark without armour no step leads onto the land, whatever is missing and from wherever', () => {
    const packs = [{}, { stone_pickaxe: 1 }, { stone_pickaxe: 1, stone_sword: 1, raw_iron: 20 }, { stone_pickaxe: 2, stone_sword: 1, iron_pickaxe: 1, cobblestone: 60, raw_iron: 3 }, { ...DEEP, oak_planks: 0, stick: 0, crafting_table: 0 }];
    for (const have of packs) for (const deep of [true, false]) for (const uses of [0, 10, 300]) for (const weak of [true, false]) for (const given of [[], ['coal'], ['coal', 'iron', 'pour']]) {
        const night = state(have, { uses, deep, weak, dark: true, day: false, animals: 10, coal: null, given_up: new Set(given) });
        assert.ok(!['wood', 'animals', 'look'].includes(nextStep(night).step), `${JSON.stringify(have)} ${deep} ${uses}: ${nextStep(night).step}`);
    }
    // what is below goes on, and only when nothing is left it waits
    const raw = { stone_pickaxe: 2, stone_sword: 1, crafting_table: 1, raw_iron: 12, cobblestone: 60, furnace: 1 };
    assert.equal(nextStep(state(raw, { uses: 200, deep: true, dark: true, coal: null })).step, 'iron');
    assert.equal(waitsForLight(state(raw, { uses: 200, deep: true, dark: true, coal: null })), false);
    assert.equal(waitsForLight(state({}, { dark: true })), true, 'with nothing at all');
    assert.equal(waitsForLight(state({}, { dark: false })), false);
});

test('leggings last: nothing waits for them before the portal, and two minutes are given to them after it', () => {
    const have = { iron_sword: 1, iron_pickaxe: 1, stone_pickaxe: 3, flint_and_steel: 1, water_bucket: 1, bucket: 1, cobblestone: 90, cooked_beef: FOOD_WANTED, white_bed: 1, stick: 4, oak_planks: 8, crafting_table: 1, iron_ingot: 2, coal: 6 };
    const ask = (more, rest = {}) => nextStep(state({ ...have, ...more }, { uses: 800, worn: ['shield', 'iron_chestplate'], keep: 2, ...rest }));
    assert.equal(legsShort(state(have, { worn: ['shield'] })), 7);
    assert.equal(ask({}).step, 'pour', 'the portal first');
    assert.equal(ask({ raw_iron: 4 }).step, 'pour', 'what lay beside the way is not melted before it');
    assert.equal(ask({ iron_ingot: 9 }).step, 'craft', 'unless they can be made at once');
    assert.deepEqual(ask({ raw_iron: 4 }, { portal: true }), { step: 'smelt' });
    assert.deepEqual(ask({ iron_ingot: 6 }, { portal: true }), { step: 'iron', num: 3, near: true });
    assert.notEqual(ask({ iron_ingot: 6 }, { portal: true, legs_over: true }).step, 'iron', 'and goes through without');
    assert.notEqual(ask({}, { portal: true, worn: ['shield', 'iron_chestplate', 'iron_leggings'] }).step, 'iron');
});

test('with the portal lit fresh stone pickaxes are made, worn ones count for none, and tunnels wear stone', () => {
    const have = { iron_sword: 1, iron_pickaxe: 1, stone_pickaxe: 6, flint_and_steel: 1, water_bucket: 1, bucket: 1, cobblestone: 200, cooked_beef: FOOD_WANTED, white_bed: 1, stick: 4, oak_planks: 8, crafting_table: 1, iron_ingot: 2, coal: 6 };
    const more = { uses: 35, dig_uses: 0, stone_uses: 13, worn: ['shield', 'iron_chestplate', 'iron_leggings'], keep: 2, deep: true };
    const lit = nextStep(state(have, { ...more, portal: true }));
    assert.equal(lit.step, 'spare');
    assert.ok(lit.num >= 3, `${lit.num}`);
    assert.equal(nextStep(state(have, { ...more, uses: 190, dig_uses: 150 })).step, 'pickaxe', 'before the one of iron is worn');
    assert.equal(nextStep(state(have, { ...more, uses: 300, dig_uses: 250, stone_uses: 120 })).step, 'pour');
    assert.ok(planksKept(state({ ...have, stick: 0 }, { deep: true })) >= 4 + 7, 'a table, three pickaxes and eight sticks are not burned');
    assert.ok(stillMissing(state(have, { ...more, portal: true, health: 20 })).some(line => /^pickaxes \(0 uses/.test(line)));
});

test('water that was poured out within reach is taken back, a flow is not, and only with an empty bucket', () => {
    const at = new Vec3(2, 20, 0), bot = (items, metadata) => ({ registry: { blocksByName: { water: { id: 7 } } }, inventory: { items: () => items, slots: items }, blockAt: () => ({ metadata }) }), find = () => [at];
    assert.equal(waterAtHand(bot([{ name: 'bucket', count: 1 }], 0), find), at);
    assert.equal(waterAtHand(bot([{ name: 'bucket', count: 1 }], 3), find), null);
    assert.equal(waterAtHand(bot([{ name: 'bucket', count: 1 }, { name: 'water_bucket', count: 1 }], 0), find), null);
    assert.equal(waterAtHand(bot([], 0), find), null);
});

test('two slots are kept free: useless things go first, walls and what flint takes stay', () => {
    const have = { rotten_flesh: 3, wheat_seeds: 9, gravel: 40, granite: 20, andesite: 90, cobblestone: 200, cobbled_deepslate: 130, dirt: 100, iron_ingot: 5, raw_iron: 9, oak_planks: 12 };
    assert.deepEqual(surplus(have, 2), { rotten_flesh: 3, wheat_seeds: 9 });
    const all = surplus(have, 20);
    assert.ok(!['iron_ingot', 'raw_iron', 'oak_planks'].some(name => name in all));
    assert.deepEqual([all.granite, all.andesite, all.dirt, all.gravel], [20, 90, 68, undefined], 'gravel stays until there is flint');
    assert.ok(have.cobblestone + have.cobbled_deepslate - (all.cobblestone ?? 0) - (all.cobbled_deepslate ?? 0) >= 128);
    assert.equal(surplus({ ...have, flint_and_steel: 1 }, 20).gravel, undefined, 'the arrows take flint as well');
    for (const more of [{ flint: 7 }, { flint: 2, arrow: 20 }]) assert.equal(surplus({ ...have, ...more }, 20).gravel, 40, 'until there is enough');
    assert.ok(!('arrow' in surplus({ ...have, arrow: 5 }, 40)));
    assert.deepEqual(surplus({ andesite: 30, cobblestone: 10 }, 4), {}, 'with little stone any of it is a wall');
});

test('eight logs more than are counted for go down with it', () => {
    const have = { stone_pickaxe: 2, stone_sword: 1, crafting_table: 1, cobblestone: 60, oak_planks: 40 }, more = { uses: 262, wood_over: 32, coal: null };
    assert.equal(nextStep(state(have, more)).step, 'wood');
    assert.notEqual(nextStep(state({ ...have, oak_planks: 72 }, more)).step, 'wood');
    assert.notEqual(nextStep(state({ ...have, iron_pickaxe: 1 }, { ...more, deep: true })).step, 'wood', 'not once it is down');
});

test('after a death at night with nothing it is walled in on the spot, with a pickaxe it goes on under the ground', async () => {
    const night = (items, roof = false) => ({ interrupt_code: false, game: { dimension: 'overworld' }, time: { timeOfDay: 15000 }, inventory: { items: () => items, slots: [] }, entity: { position: new Vec3(0.5, 64, 0.5) },
        blockAt: ({ y }) => ({ name: y < 64 || (roof && y > 66) ? 'stone' : 'air', boundingBox: y < 64 || (roof && y > 66) ? 'block' : 'empty' }) });
    const did = [], by = { down: async (y) => { did.push(`down to ${y}`); }, shut: async () => { did.push('shut in'); }, dry: () => null };
    assert.equal(inTheDark(night([])), true);
    assert.equal(inTheDark({ ...night([]), time: { timeOfDay: 6000 } }), false);
    assert.equal(await intoCover(night([]), by), false);
    assert.deepEqual(did.splice(0), ['shut in']);
    assert.equal(await intoCover(night([{ name: 'stone_pickaxe', maxDurability: 131, durabilityUsed: 0, count: 1 }]), by), false);
    assert.deepEqual(did.splice(0), ['down to 54', 'shut in'], 'where the shaft got nowhere');
    const armed = night([]);
    armed.open_when_armed = true;
    armed.inventory.slots = { 45: { name: 'shield' }, 6: { name: 'iron_chestplate' } };
    assert.equal(inTheDark(armed), false);
    assert.equal(lightLeft({ ...night([]), time: { timeOfDay: 12000 } }), 25);
});

test('iron in sight only under deep water: the search goes on to other iron, and the rest of the program runs meanwhile', async () => {
    // a lake with ore in its bed, and the bot on the shore of it
    const registry = minecraftData('1.21.6'), ids = (name) => registry.blocksByName[name].id;
    const name = ({ x, y, z }) => x >= 4 && x <= 12 && Math.abs(z) <= 4 && y >= 58 && y <= 62 ? 'water' : x === 8 && y === 57 && z === 0 ? 'iron_ore' : y >= 63 ? 'air' : 'stone';
    const items = [{ name: 'stone_pickaxe', count: 1, maxDurability: 131, durabilityUsed: 0 }, { name: 'coal', count: 30 }];
    const bot = {
        registry, output: '', interrupt_code: false, health: 20, game: { dimension: 'overworld' }, time: { timeOfDay: 1000 }, entities: {}, heldItem: null, on: () => {}, once: () => {}, removeListener: () => {}, modes: { isOn: () => false, pause: () => {}, unpause: () => {} },
        entity: { position: new Vec3(0.5, 63, 0.5), onGround: true, effects: {} }, inventory: { items: () => items, slots: items },
        blockAt: (at) => { const position = at.floored(), is = name(position); return { name: is, type: ids(is), position, boundingBox: /air|water/.test(is) ? 'empty' : 'block' }; },
        findBlocks: ({ matching }) => {
            const wanted = [matching].flat(), found = [];
            for (let x = 0; x <= 14; x++) for (let z = -5; z <= 5; z++) for (let y = 56; y <= 63; y++) if (wanted.includes(ids(name({ x, y, z })))) found.push(new Vec3(x, y, z));
            return found;
        },
    };
    let turns = 0;
    const others = setInterval(() => turns++, 20), began = Date.now();
    // what comes after the choice is skills on a real bot: only that it gets there counts
    try { await gatherIron(bot, 3, 6.5); } catch (err) { assert.ok(err instanceof TypeError, err.stack); } finally { clearInterval(others); }
    assert.ok(turns >= Math.min(1, (Date.now() - began) / 200), `${turns} turns for the others in ${Date.now() - began} ms`);
    assert.ok(Date.now() - began < 1200, 'and not round and round over the ore in the lake');
});

test('from the surface only ore near the ground is gone to, what lies deeper is for the closed shaft', () => {
    // a plain at 64 with a ravine down to 40 at x 20
    const top = (x) => x >= 20 && x <= 24 ? 40 : 64;
    const bot = { entity: { position: new Vec3(0.5, 64, 0.5) }, blockAt: ({ x, y }) => ({ name: y < top(x) ? 'stone' : 'air', boundingBox: y < top(x) ? 'block' : 'empty' }) };
    const shallow = shallowOre(bot);
    assert.equal(shallow(new Vec3(5, 60, 0)), true);
    assert.equal(shallow(new Vec3(5, 57, 0)), true);
    assert.equal(shallow(new Vec3(5, 35, 0)), false, 'thirty blocks down');
    assert.equal(shallow(new Vec3(22, 38, 0)), false, 'at the bottom of a ravine');
});

test('twenty blocks to close ways with come along before the way down for iron', () => {
    const have = { stone_pickaxe: 2, stone_sword: 1, oak_planks: 38, crafting_table: 1, coal: 9 };
    assert.deepEqual(nextStep(state({ ...have, cobblestone: 2, dirt: 3 }, { uses: 200 })), { step: 'blocks', num: 17 });
    assert.equal(nextStep(state({ ...have, cobblestone: 17, dirt: 3 }, { uses: 200 })).step, 'iron');
    assert.equal(nextStep(state({ ...have, cobblestone: 2 }, { uses: 200, deep: true })).step, 'iron', 'down there they are dug round it');
    assert.equal(nextStep(state({ ...have, cobblestone: 2 }, { uses: 200, given_up: new Set(['blocks']) })).step, 'iron');
});

test('one count of the wood before the way down, and coal takes some off', () => {
    const have = { stone_pickaxe: 2, stone_sword: 1, crafting_table: 1, stick: 1, cobblestone: 8 }, top = { uses: 262, keep: 2, coal: null };
    const plan = woodPlan(state(have, top));
    assert.deepEqual([plan.items, plan.burn], [43, 29], '23 iron and 20 meals');
    assert.equal(plan.planks, Math.ceil(1.1 * (plan.tools + plan.burn)));
    assert.equal(nextStep(state({ ...have, oak_log: plan.logs - 1 }, top)).step, 'wood');
    assert.notEqual(nextStep(state({ ...have, oak_log: plan.logs }, top)).step, 'wood');
    assert.notEqual(nextStep(state({ ...have, oak_log: 3 }, { ...top, treeless: true })).step, 'wood', 'no trees for a minute');
    for (const [logs, step] of [[1, 'iron'], [3, 'iron'], [5, 'wood']]) assert.equal(nextStep(state({ ...have, cobblestone: 60, oak_log: plan.logs - logs }, { ...top, hole: true })).step, step, `${logs} logs short in the first hole`);
    assert.equal(nextStep(state({ ...have, cobblestone: 60, oak_log: plan.logs - 1 }, { ...top, hole: true, day: true, animals: 20 })).step, 'animals', 'for food it goes up');
    assert.equal(woodPlan(state({ ...have, coal: 2 }, top)).burn, 18);
    assert.equal(woodPlan(state({ ...have, coal: 6 }, top)).burn, 0);
    assert.equal(bareAfter(0, 60000, 10), 0, 'among trees none is counted');
    assert.ok([1, 2, 3].reduce((all) => bareAfter(all, 40000, 1), 0) > 60000, 'single trees far apart: the stage ends');
    assert.match(stageOf(state(have, top)), new RegExp(`^Stage wood, 60 s at most: 0 of ${plan.logs} logs`));
    assert.match(stageOf(state({ ...have, raw_iron: 2 }, { ...top, deep: true })), /^Stage first iron.*2 of 4 iron/);
    assert.match(stageOf(state({ ...have, iron_pickaxe: 1 }, { ...top, deep: true, worn: ['shield'] })), /^Stage portal iron.*0 of 7 iron/);
});

test('with little to burn the iron for the buckets is melted with all there is but the table and a handle', () => {
    const have = { iron_pickaxe: 1, stone_pickaxe: 4, stone_sword: 1, wooden_pickaxe: 1, crafting_table: 1, furnace: 3, cobblestone: 150, stick: 13, oak_planks: 5, oak_sapling: 2, raw_iron: 9 };
    const deep = state(have, { uses: 800, deep: true, coal: null, worn: ['shield'] });
    assert.equal(scarce(deep), true);
    assert.equal(planksKept(deep), 0);
    assert.ok(fuelFor(deep) >= 9);
    assert.equal(nextStep(deep).step, 'smelt');
    const rich = state({ ...have, oak_planks: 20 }, { uses: 800, deep: true, coal: null, worn: ['shield'] });
    assert.equal(scarce(rich), false);
    assert.ok(planksKept(rich) >= 4);
});

test('with pickaxe, shield, buckets, lighter and chestplate on it is water and lava, whatever else there is iron to be had for', () => {
    const have = { iron_pickaxe: 1, stone_pickaxe: 4, stone_sword: 1, crafting_table: 1, furnace: 3, cobblestone: 200, stick: 13, oak_planks: 12, bucket: 2, flint_and_steel: 1, cooked_beef: 14 }, at = { uses: 800, deep: true, coal: null, keep: 2, worn: ['shield', 'iron_chestplate'], arm_first: true };
    assert.equal(nextStep(state(have, at)).step, 'water');
    const worn = { ...have, iron_pickaxe: 0, bucket: 1, water_bucket: 1 };
    assert.equal(nextStep(state(worn, at)).step, 'pour', 'the iron pickaxe is worn out: stone ones do');
    assert.equal(nextStep(state({ ...worn, bucket: 0 }, at)).step, 'iron', 'but not without a bucket');
    assert.equal(nextStep(state(worn, { ...at, poured: true })).step, 'iron', 'nor when diamonds are the way');
    assert.doesNotMatch(stageOf(state(worn, at)), /first iron/);
    assert.equal(nextStep(state({ ...have, bucket: 1, water_bucket: 1 }, at)).step, 'pour');
    assert.equal(nextStep(state({ ...have, bucket: 1, water_bucket: 1, raw_iron: 2 }, at)).step, 'pour', 'melted when the portal stands');
});

test('beside a lit portal: well again first, and nobody stays for food or iron', () => {
    const have = { stone_pickaxe: 6, stone_sword: 1, iron_sword: 1, crafting_table: 1, furnace: 2, cobblestone: 250, stick: 13, oak_planks: 12, bucket: 1, water_bucket: 1, flint_and_steel: 1, iron_ingot: 2, cooked_beef: 7 };
    const at = { uses: 800, deep: true, coal: null, keep: 2, worn: ['shield', 'iron_chestplate', 'golden_boots'], arm_first: true, portal: true, poured: true, legs_over: true };
    assert.equal(nextStep(state(have, { ...at, health: 14 })).step, 'heal');
    assert.equal(nextStep(state(have, at)).step, 'ready', 'no iron for a new pickaxe');
    assert.equal(nextStep(state({ ...have, iron_pickaxe: 1 }, { ...at, legs_over: false })).near, true, 'one short look');
    assert.equal(nextStep(state({ ...have, beef: 4 }, at)).step, 'ready', 'seven do: the rest is not cooked');
    assert.deepEqual(stillMissing(state(have, at)), []);
    assert.deepEqual(stillMissing(state(have, { ...at, health: 14 })), ['health (14 of 20: eat until you are healthy, shut in)']);
    assert.match(stillMissing(state({ ...have, cooked_beef: 3 }, at)).join(), /^food \(3 meals: over there a fortress seen or known within about 150 blocks comes first while you have 3 or more; else nether job "hoglins" where one is in sight\)$/);
    assert.match(stillMissing(state({ ...have, cooked_beef: 0 }, at)).join(), /^food \(not one meal: animals up on the land/);
    const land = { ...at, deep: false, day: true };
    for (const [meals, animals, step] of [[7, 10, 'ready'], [3, 30, 'animals'], [3, 41, 'ready'], [5, null, 'ready'], [0, 70, 'animals'], [0, null, 'look']]) assert.equal(nextStep(state({ ...have, cooked_beef: meals }, { ...land, animals })).step, step, `${meals} meals, animals ${animals} blocks off`);
    // from the deep never up with a meal or more, by day with none, and back to the portal from the land
    const ask = (cooked_beef, more) => nextStep(state({ ...have, cooked_beef }, { ...at, day: true, ...more })).step;
    for (const meals of [1, 5, 11]) for (const animals of [null, 20, 70]) assert.equal(ask(meals, { animals }), 'ready', `${meals} meals, animals ${animals}`);
    assert.equal(ask(1, { foraging: true }), 'ready', 'driven back down with something: it does not go up again');
    assert.deepEqual([ask(0), ask(0, { animals: 70 }), ask(0, { day: false }), ask(0, { given_up: new Set(['look', 'animals']) })], ['look', 'animals', 'ready', 'ready']);
    assert.equal(nextStep(state({ ...have, cooked_beef: 0, beef: 3 }, { ...at, day: true })).step, 'smelt', 'raw meat and something to burn is food');
    assert.equal(nextStep(state({ ...have, cooked_beef: 4, beef: 3 }, { ...land })).step, 'smelt', 'what was got is cooked up there');
    assert.equal(nextStep(state(have, { ...land, door_off: 130 })).step, 'back');
    assert.equal(nextStep(state(have, { ...land, door_off: 130, foraging: true })).step, 'look', 'once up there for all that is to come');
    assert.equal(nextStep(state({ ...have, beef: 13 }, { ...land, door_off: 130, foraging: true })).step, 'smelt');
    assert.equal(nextStep(state({ ...have, cooked_beef: 20 }, { ...land, door_off: 130, foraging: true })).step, 'back');
    assert.equal(nextStep(state(have, { ...at, door_off: 20 })).step, 'ready');
    // iron for leggings, blocks and flint wait until it is back, what is in the furnaces does not
    const far = { ...land, door_off: 118, legs_over: false };
    assert.equal(nextStep(state({ ...have, cobblestone: 20 }, far)).step, 'back');
    assert.equal(nextStep(state(have, { ...far, smelting: { iron: 0, food: 3, gold: 0, ready: false } })).step, 'wait');
    assert.equal(nextStep(state(have, { ...at, worn: ['shield', 'golden_boots'] })).step, 'iron', 'but for a chestplate');
});

test('the time for food counts from the land on: a climb longer than all of it leaves the search whole', () => {
    const have = { stone_pickaxe: 6, stone_sword: 1, iron_sword: 1, crafting_table: 1, furnace: 2, cobblestone: 250, stick: 13, oak_planks: 12, bucket: 1, water_bucket: 1, flint_and_steel: 1, iron_ingot: 2, cooked_beef: 0 };
    const up = { uses: 800, coal: null, keep: 2, worn: ['shield', 'iron_chestplate', 'golden_boots'], arm_first: true, portal: true, poured: true, legs_over: true, day: true, foraging: true, animals: 20, door_off: 118 };
    const after = (spent, climb, no_way) => nextStep(state(have, { ...up, given_up: leftOut({ skip: new Set(), failed: new Map(), looks: 0, food_ms: foodMs(0, spent, climb, no_way) }, new Vec3(0, 64, 0)) })).step;
    assert.equal(after(270000, 250000), 'animals');
    assert.equal(after(440000, 250000), 'back', 'three minutes on the land and it is over');
    assert.equal(after(250000, 250000, true), 'back', 'and at once where there is no way up');
});

test('from a lit portal only the animals beside it are gone for, with something to eat in the pack', () => {
    const portal = new Vec3(0, 64, 3);
    const seen = (items, cow, run = {}) => {
        const bot = { ...seaBot(), blockAt: () => null, start_run: { skip: new Set(), failed: new Map(), ...run }, start_door: { at: portal, from: portal, dimension: 'overworld' } };
        bot.entity.position = new Vec3(0.5, 64, 0.5);
        bot.entities = { 5: { id: 5, name: 'cow', type: 'animal', position: cow, isValid: true, metadata: [] } };
        bot.start_prey = new Map([[5, { at: Date.now(), place: cow }]]);
        bot.inventory = { ...bot.inventory, slots: items, items: () => items };
        return lookAtSelf(bot).animals;
    };
    const meal = [{ name: 'cooked_beef', count: 2, slot: 9 }];
    assert.ok(seen(meal, new Vec3(30, 64, 0)) < 40);
    assert.equal(seen(meal, new Vec3(60, 64, 0)), null);
    assert.equal(seen(meal, new Vec3(10, 84, 0)), null, 'not on its level');
    assert.ok(seen([], new Vec3(60, 64, 0)) > 40, 'with nothing at all it goes');
    assert.ok(seen(meal, new Vec3(60, 64, 0), { foraging: true }) > 40, 'and once up there it goes on');
});

test('string is gone for between two steps on the land, and not in the dark, under the ground, from a portal or at the end of a call', async () => {
    const at = ({ secs = 300, deep = false, time = 1000, door = null, near = true } = {}) => {
        const bot = { ...seaBot(), time: { timeOfDay: time }, blockAt: () => null, start_run: { did: [] }, start_door: door && { at: door, from: door, dimension: 'overworld' } };
        return { bot, due: stringDue(bot, () => secs * 1000, { near: () => near && { web: 1 }, deep: () => deep }) };
    };
    const { bot, due } = at();
    assert.equal(due, true);
    await stringStop(bot, async (b) => { b.output += 'Stopped 4 s for string: 1 from a cobweb, now 1 of the 3 a bow takes.'; });
    assert.equal(bot.output, '', 'one line of its own, in what it did');
    assert.match(bot.start_run.did.join(), /^string 0 s\. Stopped 4 s for string: 1 from a cobweb/);
    for (const not of [{ secs: 60 }, { deep: true }, { time: 14000 }, { door: new Vec3(0, 63, 3) }, { near: false }]) assert.equal(at(not).due, false, JSON.stringify(not));
});

test('a bed as soon as there is wool and planks for it, and not of the wood that something else waits for', () => {
    const at = (have, more) => bedFrom(state({ stick: 4, crafting_table: 1, ...have }, { worn: ['shield'], ...more }));
    assert.equal(at({ white_wool: 4, oak_planks: 3 }), 'white_wool');
    assert.equal(at({ white_wool: 3, oak_log: 1 }), 'white_wool');
    assert.equal(at({ white_wool: 2, brown_wool: 2, oak_planks: 9 }), null, 'three of one colour');
    assert.equal(at({ white_wool: 3, oak_planks: 2 }), null);
    assert.equal(at({ white_wool: 3, red_bed: 1, oak_planks: 9 }), null, 'one is enough');
    assert.equal(at({ white_wool: 3, oak_planks: 8 }, { worn: [] }), null, 'six are for the shield');
    assert.equal(at({ white_wool: 3, oak_planks: 9 }, { worn: [] }), 'white_wool');
    assert.equal(at({ white_wool: 3, oak_planks: 4, stick: 0 }), null, 'two are the handle of the next pickaxe');
    assert.equal(at({ white_wool: 3, oak_planks: 4, raw_iron: 8 }, { worn: [], deep: true }), null, 'the iron waits for fuel');
});

test('arrows of what is over: the lighter and the pickaxes to come go first', () => {
    const kit = { ...DEEP, flint: 7, feather: 5, stick: 20 }, times = (have, more) => arrowsFrom(state(have, { uses: 800, worn: FULL, ...more }));
    assert.equal(times(kit), 5, 'by the feathers');
    assert.equal(times({ ...kit, flint: 3 }), 3);
    assert.equal(times({ ...kit, flint: 3, flint_and_steel: 0 }), 2);
    assert.equal(times({ ...kit, stick: 10 }), 2, 'eight are kept');
    assert.equal(times({ ...kit, stick: 8 }), 0);
    assert.equal(times({ ...kit, stick: 8, oak_planks: 40 }), 5, 'of planks that nothing else takes');
    const step = (have, more) => nextStep(state({ ...have, stone_pickaxe: 6 }, { uses: 1500, worn: FULL, portal: true, ...more })).step;
    assert.equal(step(kit), 'arrows');
    assert.equal(step({ ...kit, feather: 2 }), 'ready', 'not for a few');
    assert.equal(step(kit, { given_up: new Set(['arrows']) }), 'ready');
    // what became arrows is not got once more
    const busy = { smelting: { iron: 0, food: 3, gold: 0, secs: 70, ready: false } };
    assert.equal(step({ ...kit, flint: 1, feather: 0 }, busy), 'flint');
    assert.equal(step({ ...kit, flint: 1, arrow: 24, feather: 0 }, busy), 'wait');
});

test('a chicken close by is taken for its feathers also when there is food, and by day only', () => {
    const seen = (items, x, { name = 'chicken', time = 1000, run = {}, door = null } = {}) => {
        const bot = { ...seaBot(), time: { timeOfDay: time }, blockAt: () => null, start_run: { skip: new Set(), failed: new Map(), ...run }, start_door: door && { at: door, from: door, dimension: 'overworld' } }, at = new Vec3(x, 64, 0);
        bot.entity.position = new Vec3(0.5, 64, 0.5);
        bot.entities = { 5: { id: 5, name, type: 'animal', position: at, isValid: true, metadata: [] } };
        bot.start_prey = new Map([[5, { at: Date.now(), place: at }]]);
        const slots = Object.entries(items).map(([name, count], i) => ({ name, count, slot: 9 + i }));
        bot.inventory = { ...bot.inventory, slots, items: () => slots };
        return lookAtSelf(bot).animals;
    };
    const fed = { cooked_beef: 20 };
    assert.ok(seen(fed, 8) < 12);
    assert.equal(seen(fed, 30), null, 'no walk for it');
    assert.equal(seen(fed, 8, { name: 'cow' }), null);
    assert.equal(seen({ ...fed, feather: 7 }, 8), null);
    assert.equal(seen({ ...fed, feather: 3, arrow: 16 }, 8), null, 'four are in the arrows');
    assert.equal(seen(fed, 8, { time: 14000 }), null);
    assert.equal(seen(fed, 8, { door: new Vec3(0, 64, 3) }), null, 'not from a lit portal');
    assert.ok(seen({ cooked_beef: 2 }, 50) > 40, 'for food as far as before');
});

test('a sword does not take the ingots that a bucket waits for', () => {
    const made = (have, more) => payableNow(state(have, more)).map(([name]) => name);
    assert.deepEqual(made({ iron_ingot: 6 }), ['iron_pickaxe', 'shield']);
    assert.deepEqual(made({ iron_ingot: 6 }, { given_up: new Set(['iron', 'flint']) }), ['iron_pickaxe', 'shield', 'iron_sword'], 'when there is no more to be had');
    assert.deepEqual(made({ iron_pickaxe: 1, iron_ingot: 7, flint: 1 }, { worn: ['shield'] }), ['bucket', 'bucket', 'flint_and_steel']);
    assert.deepEqual(made({ iron_pickaxe: 1, iron_ingot: 14 }, { worn: ['shield'] }), ['bucket', 'bucket'], 'one is left for the lighter');
});

test('what the portal takes is melted first, then the chestplate', () => {
    const have = { iron_pickaxe: 1, stone_pickaxe: 1, stone_sword: 1, oak_planks: 38, crafting_table: 1, coal: 9, cobblestone: 90, furnace: 3, flint: 1 }, more = { uses: 200, deep: true, worn: ['shield'], arm_first: true };
    assert.deepEqual(nextStep(state(have, more)), { step: 'iron', num: 7 });
    assert.equal(nextStep(state({ ...have, raw_iron: 7 }, more)).step, 'smelt');
    assert.equal(nextStep(state({ ...have, iron_ingot: 7 }, more)).step, 'craft');
    const kit = { ...have, bucket: 2, flint_and_steel: 1 };
    assert.deepEqual(nextStep(state(kit, more)), { step: 'iron', num: 8 });
    assert.equal(nextStep(state({ ...kit, raw_iron: 8 }, more)).step, 'smelt');
});

// ---- (r4) shears, and leaves as blocks: "shears" in the profile ----

const LAND = { stone_pickaxe: 2, stone_sword: 1, crafting_table: 1, oak_planks: 20, iron_pickaxe: 1, shield: 1, iron_chestplate: 1, bucket: 2, flint_and_steel: 1, cooked_beef: 20, cobblestone: 60, coal: 9, iron_ingot: 2 };
const onLand = (have = {}, more = {}) => nextStep(state({ ...LAND, ...have }, { uses: 600, day: true, coal: null, shears: true, leaves_near: 12, ...more }));

test('shears as soon as two ingots are over that nothing else waits for, wherever it stands; leaves on the land among trees by day', () => {
    assert.notEqual(onLand({ iron_chestplate: 0, iron_ingot: 9 }).step, 'shears', 'the chestplate waits for eight');
    assert.deepEqual(onLand(), { step: 'shears' });
    assert.deepEqual(onLand({ shears: 1 }), { step: 'leaves', num: 128 });
    assert.deepEqual(onLand({ shears: 1, oak_leaves: 40, birch_leaves: 20 }), { step: 'leaves', num: 68 });
    assert.notEqual(onLand({ shears: 1, oak_leaves: 100 }).step, 'leaves', 'the last few are not gone for');
    assert.notEqual(onLand({ oak_leaves: 100 }).step, 'shears', 'nor shears made for them');
    assert.notEqual(onLand({ iron_ingot: 1 }).step, 'shears');
    // the second bucket waits for three: they are not taken from it
    assert.notEqual(onLand({ bucket: 1, iron_ingot: 4 }).step, 'shears');
    assert.deepEqual(onLand({ bucket: 1, iron_ingot: 5 }), { step: 'shears' });
    for (const [why, more] of [['under the ground', { deep: true }], ['by night', { day: false }], ['no trees in sight', { leaves_near: null }], ['trees too far', { leaves_near: 60 }], ['dark and not armed', { dark: true }]]) {
        assert.deepEqual(onLand({}, more), { step: 'shears' }, `the shears are made all the same: ${why}`);
        assert.notEqual(onLand({ shears: 1 }, more).step, 'leaves', why);
    }
    assert.ok(!['shears', 'leaves'].includes(onLand({}, { given_up: new Set(['shears', 'leaves']) }).step));
    assert.notEqual(onLand({ shears: 1 }, { given_up: new Set(['leaves']) }).step, 'leaves');
});

test('under the ground no iron is looked for for the shears, and they take none from the buckets or the chestplate', () => {
    const have = { stone_pickaxe: 2, stone_sword: 1, crafting_table: 1, oak_planks: 20, iron_pickaxe: 1, shield: 1, cooked_beef: 15, cobblestone: 60, coal: 9, flint: 1, iron_ingot: 9 };
    const ask = (bag, more = {}) => nextStep(state({ ...have, ...bag }, { uses: 600, deep: true, coal: null, worn: ['shield'], shears: true, ...more }));
    assert.equal(ask({}).step, 'craft', 'the buckets and the lighter first');
    assert.deepEqual(ask({}), ask({}, { shears: false }));
    assert.deepEqual(ask({ iron_ingot: 0, bucket: 2, flint_and_steel: 1 }), { step: 'iron', num: 8 }, 'eight for the chestplate, not ten');
    assert.deepEqual(ask({ iron_ingot: 2, bucket: 2, flint_and_steel: 1, iron_chestplate: 1 }), { step: 'shears' }, 'of what is left over');
});

test('"shears": false gives the plan as it was, with trees all round', () => {
    for (const have of [{}, { shears: 1 }, { bucket: 1, iron_ingot: 5 }]) {
        const old = nextStep(state({ ...LAND, ...have }, { uses: 600, day: true, coal: null }));
        assert.deepEqual(onLand(have, { shears: false }), old);
        assert.ok(!['shears', 'leaves'].includes(old.step));
    }
});

test('the batch of iron for the buckets is no bigger for the shears', () => {
    const have = { stone_pickaxe: 2, stone_sword: 1, crafting_table: 1, oak_planks: 20, iron_pickaxe: 1, shield: 1, cooked_beef: 15, cobblestone: 60, coal: 9, flint: 1, raw_iron: 7 };
    const ask = (more) => nextStep(state(have, { uses: 600, deep: true, coal: null, worn: ['shield'], ...more }));
    assert.equal(ask({}).step, 'smelt', 'seven do for two buckets and the lighter');
    assert.deepEqual(ask({ shears: true }), ask({}));
});

test('leaves in the pack stand for stone, down to the stack that is kept for where they burn', () => {
    assert.equal(stoneWanted({ have: {} }, 192), 192);
    assert.equal(stoneWanted({ have: { oak_leaves: 30 } }, 192), 162);
    assert.equal(stoneWanted({ have: { oak_leaves: 100, birch_leaves: 28 } }, 128), STONE_KEPT);
    assert.equal(stoneWanted({ have: { oak_leaves: 500 } }, 192), STONE_KEPT);
    assert.equal(stoneWanted({ have: { oak_leaves: 128 } }, 40), 40, 'never more than was wanted');
    assert.equal(stoneWanted({ have: { oak_leaves: 128 }, leaves_first: false }, 192), 192, 'not where they are not placed');
    assert.equal(LEAVES_WANTED, 128);
    // at a lit portal: 128 blocks, of which 64 may be leaves
    const all = { ...DEEP, cobblestone: 70, obsidian: 0 };
    const at = (have, more = {}) => nextStep(state({ ...all, ...have }, { uses: 800, worn: FULL, portal: true, coal: null, ...more }));
    assert.deepEqual(at({}), { step: 'blocks', num: 128 });
    assert.deepEqual(at({ oak_leaves: 30 }), { step: 'blocks', num: 98 });
    assert.notEqual(at({ oak_leaves: 64 }).step, 'blocks');
    assert.deepEqual(at({ oak_leaves: 64 }, { leaves_first: false }), { step: 'blocks', num: 128 });
    assert.deepEqual(at({ oak_leaves: 128, cobblestone: 40 }), { step: 'blocks', num: 64 });
});

test('leaves are near when enough of them are in sight on the land', () => {
    const bot = { entity: { position: new Vec3(0.5, 70, 0.5) }, game: { dimension: 'overworld' }, blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        registry: { blocksArray: [{ name: 'oak_leaves', id: 5 }, { name: 'stone', id: 1 }, { name: 'azalea_leaves', id: 9 }] } };
    const cells = (count) => (_bot, asked) => { assert.deepEqual(asked.matching, [5, 9]); return Array.from({ length: count }, (_, i) => new Vec3(10 + i, 70, 0)); };
    assert.equal(leavesNear(bot, cells(29)), null);
    assert.ok(Math.abs(leavesNear(bot, cells(30)) - 9.5) < 0.1);
});

// ---- (r4) "diamond_digs" in the profile ----

test('with a diamond pickaxe that digs, one stone pickaxe is the spare and no more are made', () => {
    const have = { ...DEEP, flint: 0, stick: 16 };
    const ask = (more = {}, bag = {}) => nextStep(state({ ...have, ...bag }, { uses: 800, worn: FULL, ...more }));
    assert.deepEqual(ask(), { step: 'spare', num: 4 }, 'without the switch as it was');
    assert.deepEqual(ask({ diamond_digs: false }), ask());
    assert.deepEqual(ask({ diamond_digs: true }), { step: 'spare', num: 1 });
    assert.notEqual(ask({ diamond_digs: true }, { stone_pickaxe: 1 }).step, 'spare', 'the spare is there');
    assert.notEqual(ask({ diamond_digs: true, stone_uses: 100 }).step, 'spare');
    assert.deepEqual(ask({ diamond_digs: true, diamond_uses: DIAMOND_SPARE }), ask(), 'worn down to its spare uses: stone ones again');
    assert.deepEqual(ask({ diamond_digs: true }, { diamond_pickaxe: 0 }), ask({}, { diamond_pickaxe: 0 }), 'no diamond pickaxe, no change');
    assert.equal(diamondDigs(state({ diamond_pickaxe: 1 }, { diamond_digs: true })), true);
    assert.equal(diamondDigs(state({ diamond_pickaxe: 1 })), false);
    // the sticks and the wood for five pickaxes more are not asked for
    const bag = { diamond_pickaxe: 1, iron_sword: 2 };
    assert.equal(sticksNeeded(state(bag, { diamond_digs: true })), sticksNeeded(state(bag)) - 10);
    assert.equal(sticksNeeded(state({ ...bag, stone_pickaxe: 1 }, { diamond_digs: true })), sticksNeeded(state({ ...bag, stone_pickaxe: 6 })));
    // under the ground no stone pickaxe is made because the stone ones are worn
    const deep = { iron_pickaxe: 1, diamond_pickaxe: 1, stone_sword: 1, crafting_table: 1, stick: 4, cobblestone: 30, shield: 1, cooked_beef: 15, coal: 9 };
    const down = (more) => nextStep(state(deep, { uses: 1800, stone_uses: 0, deep: true, coal: null, ...more })).step;
    assert.equal(down({}), 'pickaxe');
    assert.notEqual(down({ diamond_digs: true }), 'pickaxe');
});

// ---- (r4) for the Nether: the uses of six stone pickaxes, and wood and stone for more ----

test('"wood_along" and "pick_stone": 24 planks and 64 cobblestone go along for new pickaxes, and what is missing of them is said', () => {
    assert.equal(WOOD_ALONG, 24);
    assert.equal(PICK_STONE, 64);
    const early = state({ stone_pickaxe: 2, stone_sword: 1, crafting_table: 1 }, { uses: 200 });
    assert.equal(planksNeeded({ ...early, wood_along: 24 }), planksNeeded(early) + 24);
    assert.equal(woodPlan({ ...early, wood_along: 24 }).tools, woodPlan(early).tools + 24);
    assert.deepEqual(nextStep({ ...early, wood_along: 0, pick_stone: 0 }), nextStep(early), 'both at 0: the plan as it was');
    // at the lit portal: stone that only pickaxes are made of
    const all = { ...DEEP, cobblestone: 20, dirt: 150, obsidian: 0 };
    const at = (have, more = {}) => nextStep(state({ ...all, ...have }, { uses: 800, worn: FULL, portal: true, coal: null, ...more }));
    assert.notEqual(at({}).step, 'blocks', 'as it was: any block does');
    assert.deepEqual(at({}, { pick_stone: 64 }), { step: 'blocks', num: 64 });
    assert.notEqual(at({ cobblestone: 30, cobbled_deepslate: 34 }, { pick_stone: 64 }).step, 'blocks');
    assert.deepEqual(at({ dirt: 0, oak_leaves: 128, cobblestone: 70 }, { pick_stone: 64 }), { step: 'blocks', num: 128 }, 'beside the stack for where leaves burn');
    // what is said
    const told = (have, more = {}) => stillMissing(state({ ...all, cobblestone: 200, oak_planks: 24, ...have }, { uses: 800, dig_uses: 700, worn: ['golden_boots', ...FULL], portal: true, health: 20, wood_along: 24, pick_stone: 64, ...more }));
    assert.deepEqual(told({}), []);
    assert.deepEqual(told({ oak_planks: 0, oak_log: 6 }), []);
    assert.match(told({ oak_planks: 3 }).join('; '), /wood for new pickaxes over there \(3 of 24 planks/);
    assert.match(told({ cobblestone: 10, dirt: 300 }).join('; '), /stone for new pickaxes \(10 of 64/);
    assert.match(told({}, { uses: 400 }).join('; '), /pickaxes \(400 uses left in all, at least 780/);
    assert.deepEqual(told({ oak_planks: 3, cobblestone: 130, dirt: 0 }, { uses: 400, wood_along: 0, pick_stone: 0 }), [], 'switched off nothing of it is said');
});

test('two buckets full of water are no dead end: nothing can be cast, so diamonds are looked for and the portal is mined', () => {
    const have = { iron_pickaxe: 1, stone_pickaxe: 6, stone_sword: 1, iron_sword: 1, flint_and_steel: 1, crafting_table: 1, stick: 8, cobblestone: 136, cooked_beef: 4, iron_ingot: 1, water_bucket: 2 };
    const ask = (bag = {}, more = {}) => nextStep(state({ ...have, ...bag }, { uses: 900, deep: true, coal: null, worn: FULL, keep: 2, ...more })).step;
    assert.equal(ask(), 'diamonds');
    assert.equal(ask({ water_bucket: 1, bucket: 1 }), 'pour', 'with an empty one it is cast, as before');
    assert.equal(ask({ water_bucket: 1 }), 'iron', 'one bucket short: that first, as before');
    assert.equal(ask({}, { given_up: new Set(['diamonds']) }), 'ready');
});

test('(r4) with not one meal the land is looked over for food twice as long before it goes down', () => {
    const run = (more) => ({ skip: new Set(), failed: new Map(), looks: 0, food_ms: 0, ...more });
    const out = (more) => [...leftOut(run(more), new Vec3(0, 64, 0))].sort().join(' ');
    assert.equal(out({ food_ms: 200000 }), 'animals look');
    assert.equal(out({ food_ms: 200000, no_food: true }), '');
    assert.equal(out({ food_ms: 361000, no_food: true }), 'animals look');
    assert.equal(out({ looks: 4 }), 'look');
    assert.equal(out({ looks: 4, no_food: true }), '');
    assert.equal(out({ looks: 8, no_food: true }), 'look');
    assert.equal(out({ food_ms: Infinity, no_food: true }), 'animals look', 'no way up from the portal is no way up');
});

// ---- (r4) lava pools are remembered, and iron that the Nether does not wait for is not looked for ----

test('a lava pool that was in sight is remembered and gone to before any search, and one that is gone is not gone to again', async () => {
    const make = () => ({ username: 'tester', game: { dimension: 'overworld' }, entity: { position: new Vec3(0, 64, 0) }, interrupt_code: false });
    const bot = make(), near = new Vec3(100, 63, 0), low = new Vec3(0, -50, 200);
    assert.equal(notePool(bot, { near }), true);
    assert.equal(notePool(bot, { near: new Vec3(110, 63, 5) }), false, 'the same pool');
    assert.equal(notePool(bot, { near: low }), true);
    assert.equal(notePool(bot, null), false);
    assert.equal(notePool(Object.assign(make(), { game: { dimension: 'the_nether' } }), { near }), false, 'the lava of the Nether is none');
    assert.deepEqual(poolsKnown(bot).map(at => at.x), [100, 0], 'the nearest first, a block down counts double');
    bot.entity.position = new Vec3(1000, 64, 0);
    assert.deepEqual(poolsKnown(bot), [], 'too far to go back to');
    bot.entity.position = new Vec3(0, 64, 0);
    const went = [], long = () => 300000;
    const walk = async (at) => { went.push(at.x); bot.entity.position = at.offset(3, 0, 0); };
    // by night over the land: kept for later
    assert.equal(await toKnownPool(bot, long, { seen: () => false, go: walk, dark: () => true }), false);
    assert.deepEqual([went.length, poolsKnown(bot).length], [0, 2]);
    // gone to, and there it is
    assert.equal(await toKnownPool(bot, long, { seen: () => bot.entity.position.distanceTo(near) < 10, go: walk, dark: () => false }), true);
    assert.deepEqual(went, [100]);
    // gone to, and nothing there: not again
    bot.entity.position = new Vec3(0, 64, 0);
    assert.equal(await toKnownPool(bot, long, { seen: () => false, go: walk, dark: () => false }), false);
    assert.deepEqual(poolsKnown(bot).map(at => at.x), [0], 'the one it stood at is struck off, the other is still known');
    // no way to it: two legs that got nowhere, and it is given up
    const stuck = make();
    notePool(stuck, { near });
    let tries = 0;
    assert.equal(await toKnownPool(stuck, long, { seen: () => false, go: async () => { tries++; }, dark: () => false }), false);
    assert.deepEqual([tries, poolsKnown(stuck).length], [2, 0]);
    assert.equal(await toKnownPool(make(), long, { seen: () => false, go: walk, dark: () => false }), false, 'none known');
});

test('"lean_iron": two ingots to take along are not named as missing, and no iron for leggings is looked for beside the lit portal', () => {
    const have = { ...DEEP, cobblestone: 200, oak_planks: 24 };
    const told = (more) => stillMissing(state(have, { uses: 800, dig_uses: 700, worn: ['golden_boots', ...FULL], health: 20, keep: 2, ...more })).join('; ');
    assert.match(told({}), /iron to take along \(0 of 2 ingots\)/);
    assert.doesNotMatch(told({ lean: true }), /iron to take along/);
    const bare = ['golden_boots', 'iron_chestplate', 'shield'];
    const at = (more) => nextStep(state({ ...have, raw_iron: 0 }, { uses: 800, worn: bare, portal: true, coal: null, ...more }));
    assert.deepEqual(at({}), { step: 'iron', num: 7 + 2, near: true }, 'as it was');
    assert.notEqual(at({ lean: true }).step, 'iron');
});

// ---- (r4) what the End takes, carried before the first portal: "end_kit" ----

test('28 arrows and no more, a bow of three string, flint for the feathers in the pack, and chickens count double', () => {
    const kit = { ...DEEP, flint: 20, feather: 20, stick: 40 }, times = (have) => arrowsFrom(state(have, { uses: 800, worn: FULL }));
    assert.equal(times(kit), 7, 'seven crafts are 28');
    assert.equal(times({ ...kit, arrow: 12 }), 4);
    assert.equal(times({ ...kit, arrow: 26 }), 1, 'rounded up to a whole craft');
    assert.equal(times({ ...kit, arrow: 28 }), 0);
    assert.equal(times({ ...kit, arrow: 40 }), 0);
    const step = (have, more) => nextStep(state({ ...DEEP, stone_pickaxe: 6, stick: 20, ...have }, { uses: 1500, worn: FULL, portal: true, coal: null, ...more }));
    assert.equal(step({ string: 3 }).step, 'ready', 'without the switch as it was');
    assert.equal(step({ string: 3 }, { end_kit: true }).step, 'arrows', 'the bow is made at the table');
    assert.equal(step({ string: 2 }, { end_kit: true }).step, 'ready');
    assert.equal(step({ string: 3, bow: 1 }, { end_kit: true }).step, 'ready');
    // the last four, though they are fewer than three crafts
    assert.equal(step({ arrow: 24, flint: 1, feather: 1 }).step, 'ready');
    assert.equal(step({ arrow: 24, flint: 1, feather: 1 }, { end_kit: true }).step, 'arrows');
    // flint for the feathers that are there, and for no more
    assert.deepEqual(step({ feather: 6, flint: 1 }, { end_kit: true }), { step: 'flint', num: 5 });
    assert.deepEqual(step({ feather: 20, arrow: 8 }, { end_kit: true }), { step: 'flint', num: 5 }, 'seven in all, two are arrows already');
    assert.equal(step({ feather: 6, flint: 1 }).step, 'ready');
    assert.equal(step({ feather: 0, flint: 0 }, { end_kit: true }).step, 'ready', 'no feathers, no flint dug');
    assert.equal(step({ feather: 6, flint: 1 }, { end_kit: true, given_up: new Set(['flint']) }).step, 'ready');
    assert.equal(step({ feather: 6, flint: 1 }, { end_kit: true, late: true }).step, 'ready', 'past minute 22 the Nether comes first');
    assert.equal(preyWeight('chicken', { wool: true, plumes: true }), 0.5);
    assert.equal(preyWeight('chicken', { wool: true, plumes: false }), 1);
    assert.equal(preyWeight('sheep', { wool: false, plumes: true }), 0.6);
    assert.equal(preyWeight('cow', { wool: false, plumes: true }), 1);
});

test('string is gone for under the ground too by a bot that takes open ways there', () => {
    const at = ({ health = 20, shield = true, deep = true } = {}) => stringDue({ ...seaBot(), health, open_when_armed: true, caves: 'walk', bad_places: [], time: { timeOfDay: 1000 }, blockAt: () => null, start_run: { did: [] }, start_door: null,
        inventory: { slots: shield ? { 45: { name: 'shield' } } : {} } }, () => 300000, { near: () => ({ web: 1 }), deep: () => deep });
    assert.equal(at(), true);
    assert.equal(at({ health: 15 }), false);
    assert.equal(at({ shield: false }), false);
});

// ---- (r4) a pool that is known before the way down, and the last health ----

test('with the buckets and the lighter made, a lava pool it remembers comes before more iron and before the way down', () => {
    const have = { stone_pickaxe: 4, stone_sword: 1, crafting_table: 1, oak_planks: 20, iron_pickaxe: 1, shield: 1, bucket: 2, flint_and_steel: 1, cooked_beef: 15, cobblestone: 90, coal: 9 };
    const ask = (bag = {}, more = {}) => nextStep(state({ ...have, ...bag }, { uses: 700, coal: null, worn: ['shield'], pool_at: 200, ...more }));
    assert.deepEqual(ask(), { step: 'pool' });
    assert.equal(ask({}, { pool_at: null }).step, 'iron', 'none known: the chestplate, as before');
    assert.deepEqual(ask({}, { pool_at: undefined }), ask({}, { pool_at: null }));
    assert.equal(ask({}, { pool_at: 20 }).step, 'iron', 'it stands at it: the last iron from here');
    assert.notEqual(ask({ bucket: 1 }).step, 'pool', 'a bucket short: that first');
    assert.notEqual(ask({ raw_iron: 5 }).step, 'pool', 'what lies raw is melted first');
    assert.notEqual(ask({}, { given_up: new Set(['pool']) }).step, 'pool');
    assert.notEqual(ask({}, { portal: true }).step, 'pool');
    assert.equal(ask({}, { deep: true }).step, 'pool', 'from under the ground too');
});

test('under 8 health with nothing to eat it goes up for food by day, and by night it works on: never a plan that does nothing', () => {
    const have = { stone_pickaxe: 6, stone_sword: 1, crafting_table: 1, oak_planks: 20, iron_pickaxe: 1, shield: 1, bucket: 2, flint_and_steel: 1, cobblestone: 90, coal: 9 };
    const ask = (more = {}, bag = {}) => nextStep(state({ ...have, ...bag }, { uses: 900, deep: true, coal: null, worn: ['shield'], ...more })).step;
    assert.equal(ask(), 'iron', 'in good health: on for the chestplate');
    assert.equal(ask({ frail: true }), 'iron', 'by night: on, by closed ways');
    assert.equal(ask({ frail: true, day: true }), 'look', 'by day up for food first, from the deep too');
    assert.equal(ask({ frail: true, day: true, animals: 30 }), 'animals');
    assert.equal(ask({ frail: true, day: true, given_up: new Set(['look', 'animals']) }), 'iron', 'none found: on');
    assert.notEqual(ask({ frail: true }), 'ready');
});

// ---- (r4) run 4.4 A: an archer under the ground, and the way back after a death ----

test('shot at under the ground it closes the side the arrows come from first, then the rest, then eats', async () => {
    const make = (more = {}) => ({ health: 9, food: 15, interrupt_code: false, lastDamageTime: Date.now(), entity: { position: new Vec3(0.5, 10, 0.5) }, ...more });
    const cells = [new Vec3(-1, 10, 0), new Vec3(3, 10, 0), new Vec3(0, 12, 0)], shut = [], did = [];
    const bot = make(), foe = { name: 'skeleton', position: new Vec3(9.5, 10, 0.5) };
    let flag_seen = false;
    const went = await shelterFirst(bot, { archer: () => foe, deep: () => true, open: () => cells.filter(cell => !shut.includes(cell)), shut: async (cell) => { flag_seen ||= bot.sheltering > 0; shut.push(cell); did.push(`shut ${cell.x}`); },
        bury: async () => { did.push('bury'); }, eat: async () => { did.push('eat'); bot.health = 16; bot.food = 20; return true; } });
    assert.equal(went, true);
    assert.deepEqual(did, ['shut 3', 'shut 0', 'shut -1', 'eat'], 'the nearest to the archer first');
    assert.equal(flag_seen, true, 'the alarm is told that it saves itself');
    assert.equal(bot.sheltering, 0, 'and that it is over');
    // not on the land, with no archer, or unhurt and not shot at
    const no = { open: () => assert.fail('closed'), shut: () => assert.fail('closed'), bury: () => assert.fail('buried'), eat: () => assert.fail('ate') };
    assert.equal(await shelterFirst(make(), { ...no, archer: () => foe, deep: () => false }), false);
    assert.equal(await shelterFirst(make(), { ...no, archer: () => null, deep: () => true }), false);
    assert.equal(await shelterFirst(make({ health: 20, lastDamageTime: 0 }), { ...no, archer: () => foe, deep: () => true }), false);
    // in a cave there is no cell to close: dug in on the spot
    const open_cave = [];
    await shelterFirst(make(), { archer: () => foe, deep: () => true, open: () => cells, shut: async () => {}, bury: async () => { open_cave.push('bury'); }, eat: async () => false });
    assert.deepEqual(open_cave, ['bury']);
});

test('after a death up here the things are fetched first, when they still lie there and the bag holds no iron pickaxe', () => {
    const bag = (...names) => ({ inventory: { items: () => names.map(name => ({ name, count: 1 })) } });
    const lies = (left, more = {}) => () => ({ left, lost: false, ...more });
    assert.equal(thingsLie(bag(), {}, lies(240)), true);
    assert.equal(thingsLie(bag('stone_pickaxe', 'oak_log'), {}, lies(240)), true, 'what it made since is no kit');
    assert.equal(thingsLie(bag('iron_pickaxe'), {}, lies(240)), false, 'it has them back');
    assert.equal(thingsLie(bag(), {}, lies(20)), false, 'too late for them');
    assert.equal(thingsLie(bag(), {}, lies(240, { lost: true })), false);
    // (r4) not sent with empty hands where it can not get, or not in time, or into lava
    assert.equal(thingsLie(bag(), {}, lies(240, { possible: false })), false, 'in another world, or gone before it is there');
    assert.equal(thingsLie(bag(), {}, lies(120, { possible: true, seconds: 115 })), false, 'the way takes as long as they have');
    assert.equal(thingsLie(bag(), {}, lies(120, { possible: true, seconds: 60 })), true);
    assert.equal(thingsLie(bag(), { lava: true }, lies(240, { possible: true, seconds: 20 })), false, 'it died in lava');
    assert.equal(thingsLie(bag(), { by_lava: true }, lies(240, { possible: true, seconds: 20 })), false, 'or beside it');
    assert.equal(thingsLie(bag(), {}, () => { throw new Error('no record'); }), false);
});

// ---- (r4) a practice run: the lit portal late, the lighter with the buckets, the frame first ----

test('at a lit portal from minute 20 on only what costs a life is still got, 45 s in all, and then it says GO THROUGH NOW', () => {
    assert.deepEqual([PORTAL_HURRY, HURRY_MS], [20, 45000]);
    const have = { ...DEEP, cobblestone: 100, stick: 16, raw_iron: 3, oak_planks: 8, coal: 2, cooked_beef: 8, stone_pickaxe: 2 };
    const at = (more = {}, bag = {}) => nextStep(state({ ...have, ...bag }, { uses: 800, worn: FULL, portal: true, coal: null, ...more }));
    assert.notEqual(at().step, 'ready', 'early there is still something to do');
    assert.equal(at({ hurry: true }).step, 'ready', 'no smelting, no spare pickaxes, no blocks up to 128');
    assert.deepEqual(at({ hurry: true }, { cobblestone: 30 }), { step: 'blocks', num: 64, wall: true }, 'under 64 blocks');
    // (r4) real blocks only, with 40 s of their own
    assert.deepEqual(at({ hurry: true }, { cobblestone: 30, oak_leaves: 128 }), { step: 'blocks', num: 64, wall: true }, 'leaves are no blocks for the fortress');
    assert.deepEqual(at({ hurry: true, hurry_over: true }, { cobblestone: 30 }), { step: 'blocks', num: 64, wall: true }, 'after the 45 s too');
    assert.equal(at({ hurry: true, hurry_over: true, wall_over: true }, { cobblestone: 30 }).step, 'ready', 'and no longer than its 40 s');
    assert.equal(WALL_STONE_MS, 40000);
    assert.deepEqual(at({ hurry: true, uses: 100 }), { step: 'spare', num: 2 }, 'no pickaxe to speak of: two make 300');
    // (r4) 300 uses in all at the door, or the things for those that are short: under 150 the cell and the search refuse over there
    assert.deepEqual(at({ hurry: true, uses: 200 }), { step: 'spare', num: 1 }, '200 are too few though it is more than one pickaxe');
    assert.equal(at({ hurry: true, uses: 300 }).step, 'ready');
    assert.deepEqual(at({ hurry: true, uses: 100 }, { cobblestone: 4 }), { step: 'spare', num: 1 }, 'of the stone at hand first');
    assert.deepEqual(at({ hurry: true, uses: 100 }, { cobblestone: 0, oak_leaves: 128 }), { step: 'blocks', num: 6, door: true }, 'leaves are no stone for a pickaxe: it is mined');
    assert.deepEqual(at({ hurry: true, hurry_over: true, uses: 100 }, { cobblestone: 0, oak_leaves: 128 }), { step: 'blocks', num: 6, door: true }, 'with 30 s of its own, after the 45 too');
    assert.deepEqual(at({ hurry: true, hurry_over: true, door_over: true, uses: 100 }, { cobblestone: 0, oak_leaves: 128 }), { step: 'blocks', num: 64, wall: true }, 'then the 64 blocks, which leaves are not');
    assert.equal(at({ hurry: true, hurry_over: true, door_over: true, wall_over: true, uses: 100 }, { cobblestone: 0, oak_leaves: 128 }).step, 'ready', 'and no longer');
    assert.deepEqual(at({ hurry: true, uses: 170 }, { cobblestone: 66, stone_pickaxe: 1 }), { step: 'spare', num: 1 });
    assert.deepEqual(at({ hurry: true, hurry_over: false, uses: 170 }, { cobblestone: 66, stick: 0, oak_planks: 0, crafting_table: 0 }), { step: 'blocks', num: 67, wall: true }, 'no wood for one: its stone is kept out of the 64 all the same');
    assert.deepEqual(doorPicks({ have: { stick: 4, crafting_table: 1 }, uses: 40 }), { short: 2, stone: 6, wood: true });
    assert.deepEqual(doorPicks({ have: { oak_planks: 4 }, uses: 40 }), { short: 2, stone: 6, wood: false }, 'the planks are the table');
    assert.deepEqual([DOOR_USES, DOOR_STONE_MS], [300, 30000]);
    assert.equal(at({ hurry: true, health: 8 }).step, 'heal');
    assert.equal(at({ hurry: true }, { cooked_beef: 2, beef: 5 }).step, 'smelt', 'under 6 meals, and meat in the pack');
    for (const [more, bag] of [[{ wall_over: true }, { cobblestone: 30 }], [{ uses: 100 }, {}], [{ health: 8 }, {}], [{}, { cooked_beef: 2, beef: 5 }]])
        assert.equal(at({ hurry: true, hurry_over: true, ...more }, bag).step, 'ready', 'the 45 s are spent');
    assert.equal(goNow({ portal: true, hurry: true }, true), true);
    assert.equal(goNow({ portal: true, hurry: false }, true), false);
    assert.equal(goNow({ portal: false, hurry: true }, true), false);
    assert.equal(goNow({ portal: true, hurry: true }, false), false, 'cut: it says so first');
    assert.equal(goNow({ portal: true, hurry: true, frail: true }, true), false);
});

test('the flint for the lighter comes with the buckets, before more iron, a pool or obsidian', () => {
    const have = { stone_pickaxe: 4, stone_sword: 1, crafting_table: 1, oak_planks: 20, iron_pickaxe: 1, shield: 1, bucket: 2, cooked_beef: 15, cobblestone: 90, coal: 9 };
    const ask = (bag = {}, more = {}) => nextStep(state({ ...have, ...bag }, { uses: 700, deep: true, coal: null, worn: ['shield'], ...more })).step;
    assert.equal(ask(), 'flint');
    assert.equal(ask({}, { pool_at: 200 }), 'flint', 'before the way to a pool');
    assert.equal(ask({ diamond_pickaxe: 1, obsidian: 10 }), 'flint', 'and before a portal is built of obsidian');
    assert.notEqual(ask({ bucket: 1 }), 'flint', 'the buckets first');
    assert.notEqual(ask({ flint: 1 }), 'flint');
    assert.notEqual(ask({ flint_and_steel: 1 }), 'flint');
    assert.equal(ask({}, { given_up: new Set(['flint']) }), 'iron', 'no gravel here: on, and again later');
});

test('a frame that is begun is finished first; when its pool is empty a new one is cast at other lava, and no diamonds are looked for', () => {
    const have = { ...DEEP, diamond_pickaxe: 0, stone_pickaxe: 6, cobblestone: 200 };
    const ask = (more = {}) => nextStep(state(have, { uses: 800, deep: true, coal: null, worn: FULL, poured: true, ...more }));
    assert.equal(ask().step, 'diamonds', 'no frame stands: as before, when casting is over');
    assert.equal(ask({ frame_short: null }).step, 'diamonds');
    assert.deepEqual(ask({ frame_short: 4 }), { step: 'pour', again: true }, 'four are missing: on with it');
    assert.deepEqual(ask({ frame_short: 4, lava_out: true, pool_at: 150 }), { step: 'pool' }, 'to the next pool it knows');
    assert.deepEqual(ask({ frame_short: 4, lava_out: true }), { step: 'pour', other: true }, 'or to one that is searched for');
    assert.equal(ask({ frame_short: 4, given_up: new Set(['pour']) }).step, 'diamonds', 'only when that failed here');
    assert.notEqual(ask({ frame_short: 0 }).step, 'pour', 'it stands whole');
    assert.equal(ask({ frame_short: 4, portal: true }).step === 'pour', false);
});

// ---- (r4) a practice run: a cast that began no frame, and a shaft that filled with water ----

test('after a cast that began no frame: with a diamond pickaxe the obsidian is dug at once, without one another place is tried, twice', () => {
    const have = { ...DEEP, stone_pickaxe: 6, cobblestone: 200 };
    const ask = (more = {}, bag = {}) => nextStep(state({ ...have, ...bag }, { uses: 2000, deep: true, coal: null, worn: ['iron_chestplate', 'shield'], poured: true, gold: 10, ...more }));
    assert.equal(ask().step, 'gold', 'as it was: gold for the boots first, and whatever else there is');
    assert.deepEqual(ask({ cast_none: 1 }), { step: 'obsidian', num: 10 });
    assert.deepEqual(ask({ cast_none: 1 }, { obsidian: 4 }), { step: 'obsidian', num: 6 });
    assert.deepEqual(ask({ cast_none: 1 }, { diamond_pickaxe: 0 }), { step: 'pour', retry: true });
    assert.deepEqual(ask({ cast_none: 2 }, { diamond_pickaxe: 0 }), { step: 'pour', retry: true });
    assert.notEqual(ask({ cast_none: 3 }, { diamond_pickaxe: 0 }).step, 'pour', 'three places are enough');
    assert.equal(ask({ cast_none: 1, portal: true }).step === 'obsidian', false);
    assert.equal(ask({ cast_none: 1, given_up: new Set(['obsidian']) }).step, 'gold');
});

test('in the dark, when the shaft fills with water, it goes down once more from dry land close by before it sits out the night', async () => {
    const make = () => ({ interrupt_code: false, entity: { position: new Vec3(0.5, 64, 0.5) }, game: { dimension: 'overworld' }, blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        inventory: { items: () => [{ name: 'stone_pickaxe', maxDurability: 131, durabilityUsed: 0, count: 1 }] } });
    const did = [], bot = make();
    let shafts = 0;
    const under = await intoCover(bot, { down: async () => { did.push('shaft'); if (++shafts === 2) bot.entity.position = new Vec3(10.5, 30, 0.5); }, shut: async () => { did.push('shut'); },
        dry: () => new Vec3(10, 64, 0), walk: async (at) => { did.push(`walk ${at.x}`); bot.entity.position = at.offset(0.5, 0, 0.5); } });
    assert.deepEqual(did, ['shaft', 'walk 10', 'shaft']);
    assert.equal(under, true);
    // no dry land near: shut in, as before
    const none = [], other = make();
    assert.equal(await intoCover(other, { down: async () => { none.push('shaft'); }, shut: async () => { none.push('shut'); }, dry: () => null, walk: async () => { none.push('walk'); } }), false);
    assert.deepEqual(none, ['shaft', 'shut']);
});

// ---- (r4) a full bag in a closed cell: the junk goes into the wall, not to its feet ----

test('junk goes two blocks deep into a wall that has rock round both, the worst two heaps, and a junk block closes the near one', () => {
    const cell = (special = () => null) => ({ entity: { position: new Vec3(0.5, 10, 0.5) }, blockAt: ({ x, y, z }) => {
        const name = special(x, y, z) ?? (x === 0 && z === 0 && (y === 10 || y === 11) ? 'air' : 'stone');
        return { name, boundingBox: /air|water|lava/.test(name) ? 'empty' : 'block', diggable: name !== 'bedrock' };
    } });
    const line = nicheLine(cell());
    assert.deepEqual([line.near, line.far, line.side], [new Vec3(1, 10, 0), new Vec3(2, 10, 0), [1, 0]], 'in solid rock the first side does: two in a line');
    // lava, water, a cave or gravel beside the far one or the near one: another side
    for (const bad of ['lava', 'water', 'air', 'gravel']) {
        assert.deepEqual(nicheLine(cell((x, y, z) => (x === 3 && y === 10 && z === 0 ? bad : null))).near, new Vec3(-1, 10, 0), `${bad} behind the far one`);
        assert.deepEqual(nicheLine(cell((x, y, z) => (x === 2 && y === 11 && z === 0 ? bad : null))).near, new Vec3(-1, 10, 0), `${bad} over the far one`);
        assert.deepEqual(nicheLine(cell((x, y, z) => (x === 1 && y === 10 && z === 1 ? bad : null))).near, new Vec3(-1, 10, 0), `${bad} beside the near one`);
    }
    assert.deepEqual(nicheLine(cell((x, y, z) => (x === 2 && y === 10 && z === 0 ? 'iron_ore' : null))).near, new Vec3(-1, 10, 0), 'no ore is dug for it');
    assert.deepEqual(nicheLine(cell((x, y, z) => (x === 2 && y === 10 && z === 0 ? 'bedrock' : null))).near, new Vec3(-1, 10, 0));
    assert.equal(nicheLine(cell((x, y, z) => (Math.abs(x) + Math.abs(z) === 3 ? 'air' : null))), null, 'open round it three blocks off on every side: the junk stays');
    const plan = junkPlan({ raw_copper: 20, moss_block: 19, clay_ball: 7, gravel: 41, cobblestone: 200, iron_pickaxe: 1, cooked_beef: 9 });
    assert.equal(plan.toss.length, 2);
    assert.ok(plan.toss.every(name => ['raw_copper', 'moss_block', 'clay_ball', 'gravel'].includes(name)), 'nothing of worth: ' + plan.toss);
    assert.equal(junkPlan({ raw_copper: 20, moss_block: 19, cobblestone: 200 }).wall, 'moss_block', 'the hole is closed with it, the stone is kept');
    assert.equal(junkPlan({ raw_copper: 20, rotten_flesh: 3, cobblestone: 200 }).wall, null);
    assert.deepEqual(junkPlan({ cobblestone: 200, iron_pickaxe: 1 }).toss, []);
});

// ---- (r4) from minute 20 with no portal: the lava first ----

test('from minute 20, with water, a bucket and the lighter and no portal, the lava comes before gold, more iron, food and the furnaces', () => {
    const have = { stone_pickaxe: 4, stone_sword: 1, crafting_table: 1, oak_planks: 20, iron_pickaxe: 1, shield: 1, water_bucket: 1, bucket: 1, flint_and_steel: 1, cooked_beef: 4, cobblestone: 90, coal: 9, raw_iron: 3 };
    const ask = (more = {}, bag = {}) => nextStep(state({ ...have, ...bag }, { uses: 700, deep: true, coal: null, worn: ['shield'], gold: 10, ...more }));
    const early = ask().step;
    assert.ok(early !== 'pour' && early !== 'pool', `early there is still the kit to make: ${early}`);
    assert.deepEqual(ask({ hurry: true }), { step: 'pour' }, 'the search for lava, and the cast');
    assert.deepEqual(ask({ hurry: true, pool_at: 150 }), { step: 'pool' }, 'to the pool it knows, at once');
    assert.deepEqual(ask({ hurry: true, pool_at: 10 }), { step: 'pour' }, 'at it: cast');
    assert.deepEqual(ask({ hurry: true }, { diamond_pickaxe: 1 }), { step: 'pour' }, 'cast with a diamond pickaxe too: it is the quicker');
    assert.deepEqual(ask({ hurry: true, smelting: { iron: 5, food: 3, gold: 0, ready: true } }), { step: 'pour' }, 'nothing is fetched from a furnace first');
    assert.equal(ask({ hurry: true }, { bucket: 0 }).step, early === 'pour' ? '' : ask({}, { bucket: 0 }).step, 'no bucket for the lava: as before');
    assert.equal(ask({ hurry: true }, { flint_and_steel: 0 }).step === 'pour', false, 'no lighter: that first');
    assert.equal(ask({ hurry: true, poured: true }).step === 'pour', false, 'casting is over: the old way on');
    assert.equal(ask({ hurry: true, portal: true }).step === 'pour', false);
    assert.equal(ask({ hurry: true, given_up: new Set(['pour']) }).step === 'pour', false);
});

// ---- (r4, 29 Dec) food before the first way down: one went down with 9 meals at minute 20 and stood in the Nether with 5 ----

test('(r4) before the first way down no time of looking ends the search for food, and no skip word does', () => {
    const run = (more) => ({ skip: new Set(), failed: new Map(), looks: 0, food_ms: 0, ...more });
    const out = (more, before_down) => [...leftOut(run(more), new Vec3(0, 64, 0), before_down)].sort().join(' ');
    // as it was, once the way down is behind it
    assert.equal(out({ food_ms: 200000 }, false), 'animals look');
    assert.equal(out({ skip: new Set(['animals', 'look']) }, false), 'animals look');
    // before it: the word of the player does not count, nor the number of looks, nor the time that went into hunting
    assert.equal(out({ skip: new Set(['animals', 'look', 'bed']) }, true), 'bed');
    assert.equal(out({ looks: 9, food_ms: 500000, look_ms: 239000 }, true), '');
    // nor two tries in one place that brought nothing: that put food off after 2 failures. Only the hunt that ran into the cap of one call is left
    const failed = (times) => new Map([['look', { at: new Vec3(0, 64, 0), when: Date.now(), times }], ['animals', { at: new Vec3(0, 64, 0), when: Date.now(), times }], ['coal', { at: new Vec3(0, 64, 0), when: Date.now(), times }]]);
    assert.equal(out({ failed: failed(2) }, true), 'coal');
    assert.equal(out({ failed: failed(9) }, true), 'animals coal look', 'the cap of one call, against an endless loop');
    assert.equal(out({ failed: failed(2) }, false), 'animals coal look', 'as it was after the way down');
    // (4.7) no time of looking ends it either: the four minutes are gone (see start_food47.test.js for the one limit, ten minutes and six meals)
    assert.equal(out({ look_ms: 240000 }, true), '');
    assert.equal(out({ look_ms: 3600000, no_food: true }, true), '');
});

test('(r4) an animal near is taken before the wood while nothing is begun, the first way down waits for food by day, and after minute 30 nobody is sent up from a lit portal', () => {
    // with the first tools made and the wood for all the rest still to fetch, by day: the cow 30 blocks off before the trees, one 200 off after them
    const first = (more) => nextStep(state({ wooden_pickaxe: 1, stone_pickaxe: 1, stone_sword: 1, crafting_table: 1, cobblestone: 20 }, { uses: 150, day: true, ...more })).step;
    assert.equal(first({}), 'wood');
    assert.equal(first({ animals: 30 }), 'animals');
    assert.equal(first({ animals: 62 }), 'wood');
    assert.notEqual(first({ animals: 30, day: false }), 'animals', 'not by night');
    // with tools and wood and 9 meals, no iron yet: animals, then a look, and iron only when both are over or it is night
    const have = { wooden_pickaxe: 1, stone_pickaxe: 2, stone_sword: 1, crafting_table: 1, oak_planks: 300, stick: 8, cobblestone: 80, cooked_beef: 5, beef: 4 };
    const before = (more) => nextStep(state(have, { uses: 300, day: true, coal: null, ...more })).step;
    assert.equal(before({ animals: 50 }), 'animals');
    assert.equal(before({}), 'look');
    assert.equal(before({ given_up: new Set(['look']), animals: 50 }), 'animals', 'the looking is over, the animal that shows is still gone for');
    for (const step of [before({ given_up: new Set(['look']) }), before({ day: false })]) assert.ok(!['look', 'animals'].includes(step), `then it goes on: ${step}`);
    // beside the lit portal with not one meal: up for food until minute 30, and not after
    const kit = { stone_pickaxe: 6, stone_sword: 1, iron_sword: 1, crafting_table: 1, furnace: 2, cobblestone: 250, stick: 13, oak_planks: 12, bucket: 1, water_bucket: 1, flint_and_steel: 1, iron_ingot: 2 };
    const door = { uses: 800, coal: null, keep: 2, worn: ['shield', 'iron_chestplate', 'golden_boots'], arm_first: true, portal: true, poured: true, legs_over: true, day: true };
    assert.equal(nextStep(state(kit, door)).step, 'look');
    assert.notEqual(nextStep(state(kit, { ...door, past_late: true })).step, 'look');
    assert.match(stillMissing(state(kit, { ...door, past_late: true })).join(), /food \(not one meal/, 'and what is missing is still said');
});

test('(r4, 29 Dec) the gold it has is made into boots and put on beside the lit portal too, in the hurry after minute 20', () => {
    const have = { iron_pickaxe: 2, stone_pickaxe: 4, iron_sword: 1, cobblestone: 200, stick: 8, crafting_table: 1, water_bucket: 1, flint_and_steel: 1, cooked_beef: 15 };
    const at = (more, rest = {}) => nextStep(state({ ...have, ...more }, { uses: 900, dig_uses: 900, worn: ['shield', 'iron_chestplate'], portal: true, hurry: true, ...rest })).step;
    assert.equal(at({ gold_ingot: 4 }), 'gilded');
    assert.equal(at({ golden_boots: 1 }), 'gilded', 'in the pack it is nothing to a piglin');
    assert.equal(at({ gold_ingot: 4 }, { hurry_over: true }), 'gilded');
    assert.notEqual(at({ gold_ingot: 3 }), 'gilded');
    assert.notEqual(at({ gold_ingot: 4 }, { worn: ['shield', 'iron_chestplate', 'golden_boots'] }), 'gilded');
    assert.notEqual(at({ gold_ingot: 4 }, { given_up: new Set(['gilded']) }), 'gilded');
    // raw, it is melted there, waited for and taken out: gold that came into the pack at the pool was carried through raw
    assert.equal(at({ raw_gold: 4, coal: 4, furnace: 1 }), 'smelt');
    assert.equal(at({ raw_gold: 4, coal: 4, furnace: 1 }, { hurry_over: true }), 'smelt');
    assert.equal(at({ coal: 4 }, { hurry_over: true, smelting: { iron: 0, food: 0, gold: 4, ready: false } }), 'wait');
    assert.equal(at({ coal: 4 }, { hurry_over: true, smelting: { iron: 0, food: 0, gold: 4, ready: true } }), 'collect');
    assert.notEqual(at({ raw_gold: 3, coal: 4, furnace: 1 }, { hurry_over: true }), 'smelt', 'three make no boots');
    assert.notEqual(at({ raw_gold: 4, coal: 4, furnace: 1 }, { hurry_over: true, worn: ['shield', 'iron_chestplate', 'golden_boots'] }), 'smelt');
});
