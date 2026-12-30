// The first part of the game as one command: from empty hands to all that a trip to the Nether takes. What to do next is
// worked out from what is carried, worn and in the furnaces each time (nextStep, which needs no world and is tested on
// its own), and never from a list of what was done. So a call that was cut short by a reflex, a death or its time is
// simply given again, and what was lost on the way is made again.
//
// The portal after it: diamonds, a diamond pickaxe, ten obsidian and the portal itself, lit where the obsidian was made, are its
// last steps. All that is on the surface, wood, meat and gravel, is fetched before the way down, so nobody climbs up again. Casting it from a lava pool with two
// buckets (obsidian.js) would save the way down to the diamonds, and is named as the second choice until it does well in
// natural worlds.

import Vec3 from 'vec3';
import pf from 'mineflayer-pathfinder';
import * as skills from './skills.js';
import * as world from './world.js';
import * as mc from '../../utils/mcdata.js';
import { snowballsOn } from './snowballs.js';
import { on } from './v5_switch.js';
import { dryLand, groundAt, hasRoof, placesToLook, searchBelow, sinkShaft, seenOres } from './search.js';
import { findSeenBlocks, isKnown, knowsMob } from './sight.js';
import { declareWait } from './progress.js';
import { recentHits } from './senses.js';
import { judgeDeath, describeDeath } from './belongings.js';
import { approach, canSeal, CAVES, CAVE_HEALTH, gaps, closeIn, crowdNear, digsClosed, enemyNear, fillersOf, goClosed, goesOpen, walksTooWeak, hasLeg, inWater, isArmed, isBad, isDeep, LEG_BLOCKS, nap, noCaveFor, noteBad, plug, watchMagma, outOfWater, tunnelTo } from './closed.js';
import { usesToDig, DIAMOND_SPARE } from './digging.js';
import { isPast } from '../run_clock.js';
import { stringNear, takeString } from './string.js';
import { castFrame, frameShort, goToPool, lavaPools, mineObsidian, uncoverPool } from './obsidian.js';
import { burnable, burnTicks, scrapTicks, collectSmelted, forgetFurnace, furnacesAtWork, setBlockNear, startSmelting, takeUpBlock, takeUpFurnace, woodKept, ITEM_TICKS } from './smelting.js';

/**
 * The stages, in their order: what each must leave behind before the next begins, and the most time it takes. Out of time it goes on with
 * what there is. nextStep holds to them, and "Missing:" names the one that is open.
 */
export const STAGES = [
    // stage, most seconds, what is had and what is the least, of the state
    ['wood', 60, (state) => [Math.floor(planksIn(state.have) / 4), woodPlan(state).logs, 'logs']],                // the seconds beyond what so many logs take in a wood
    ['food', 180, (state) => [mealsIn(state.have) + sum(state.have, RAW_FOOD) + state.smelting.food, FOOD_LEAST, 'meals, raw ones too']],
    ['stone', 90, (state) => [sum(state.have, STONES), BLOCKS_DOWN, 'blocks to close ways with']],
    ['first iron', 240, (state) => [ironFor(state, FIRST_THINGS), 'iron for a pickaxe and a shield']],              // seconds a go, as for all iron
    ['portal iron', 240, (state) => [ironFor(state, PORTAL_THINGS), 'iron for two buckets and flint and steel']],
    ['armour', 240, (state) => [ironFor(state, ['iron_chestplate']), 'iron for a chestplate']],
];

const LOGS = ['oak', 'birch', 'spruce', 'jungle', 'acacia', 'dark_oak', 'cherry', 'mangrove', 'pale_oak'].map(wood => `${wood}_log`);
const RAW_FOOD = ['beef', 'porkchop', 'mutton', 'chicken', 'rabbit'];
const GOLD_ORES = ['gold_ore', 'deepslate_gold_ore'];
const DIAMOND_ORES = ['diamond_ore', 'deepslate_diamond_ore'];
const DIAMONDS_Y = -54;         // most diamonds lie from here down, and the lava lakes of the deep, for the obsidian, end at y -55
const OBSIDIAN_WANTED = 10;     // a frame without its corners
const CAST_MS = 120000;        // for casting the first portal, when there is a diamond pickaxe to finish it with
const CARRY_MS = 150000;       // for obsidian to take along: 10 are about a minute and a half
const GEMS_MS = 150000;        // for three diamonds, beside the lit portal: their pickaxe takes the obsidian for a second portal out of the frame on the other side. Longer than that eats up what it saves
const GEMS_FAR = 48;           // blocks to a diamond ore that was seen and is still dug to: about a second each, through rock
const GEMS_BEFORE = 23, EXTRA_UNTIL = 27; // minutes of the run: later it is not begun, and then broken off. In the Nether by 25 is the aim, 40 the latest (27 Dec)
const DIAMONDS_MORE_MS = 300000; // that diamonds are looked for once lava for a portal is known: without them it is cast, and there is none to mine
const IRON_Y = 16;              // where most iron lies under ordinary land
const FLINTS = 8;               // one for the lighter, and seven make 28 arrows: dug while the furnaces burn
// (r4) what the End takes is carried before the first portal: the stronghold comes out far from home now, and one stood at it with 12 eyes, no bow and no
// arrows. 28 arrows are 7 flint, 7 feathers and 7 sticks, a bow 3 string and 3 sticks. Never more than 28
const ARROWS = 28, BOW_STRING = 3, FLINT_BEFORE = 22;
// (r4) from this minute on a lit portal is gone through: only what costs a life is still got, HURRY_MS for all of it together. One had its portal lit
// at 27.3 and smelted, made pickaxes and shears and dug blocks until 30:00
export const PORTAL_HURRY = 20, HURRY_MS = 45000;
export const PORTAL_LATE = 30;         // (r4) from this minute on nobody is sent up from a lit portal for food
export const FOOD_DEPTH = 8;           // (r4) blocks under the land that any step may lead before the first way down, while the food rule still asks
const SHELTER_UNDER = 4;               // (r4) blocks under the land that it waits at for the light, hurt and with nothing to eat
const NO_WAY_UP = 2;                   // (r4) climbs back up for food that came to nothing, before it goes on down there without it
export const FIRST_FOOD_MS = 600000;   // (r4, 4.7) of looking by day: after that it goes down with FOOD_DOWN meals or more. With fewer it looks on, and says so
export const FOOD_DOWN = 6;            // (r4, 4.7) meals, raw ones too, that the first way down is begun with once FIRST_FOOD_MS of looking are used up
export const STONE_DEPTH = 4;          // (r4, 4.7) blocks under its feet on the land that stone is taken from while food comes first: three under the grass
const LATE_GEMS = 16; // blocks to diamond ore that is still taken on the way from that minute on
// (r4) uses in all pickaxes that a bot goes through the portal with, and the time for the stone of those that are short, beside the 45 s
export const DOOR_USES = 300, DOOR_STONE_MS = 30000, WALL_STONE_MS = 40000;
/** At the lit portal: how many stone pickaxes are short of DOOR_USES, the cobblestone they take, and whether the wood for them and a table is there. */
export function doorPicks({ have, uses }) {
    const short = uses < DOOR_USES ? Math.ceil((DOOR_USES - uses) / USES.stone) : 0;
    const planks = Object.entries(have).reduce((all, [name, count]) => all + (name.endsWith('_planks') ? count : 0), 0) - (have.crafting_table ? 0 : TABLE);
    return { short, stone: 3 * short, wood: (have.stick ?? 0) + 2 * Math.max(0, planks) >= 2 * short && (!!have.crafting_table || planks >= 0) };
}
const CAST_TRIES = 3; // casts at one pool that began no frame, each from another place
const FEATHERS = 7, FEATHER_NEAR = 24; // for 28 arrows, and the blocks to a chicken that is worth it for them alone
const GRAVEL = 12;              // for that: one dig in ten gives a flint, the others give the gravel back
// (4.9) "arrows_early": on the land before the first way down it takes the gravel it sees within a short walk, a few blocks, for the flint of the
// arrows and the lighter, and makes arrows and the bow of what is there. Two minutes in all, by day only. Tries 4 and 5 and the record run came
// to the End with too few arrows for the crystals
export const ARROWS_EARLY_MS = 120000, GRAVEL_WALK = 16, GRAVEL_FEW = 4;
const EARLY_LEFT = 60000, EARLY_LAST = 15000, EARLY_LEAST = 20000; // of the call; of the two minutes, for a stop to begin; and what a stop that brought nothing costs
// for the Nether, whose hunts and tunnels wear some 330 uses in ten minutes, two and a half stone ones: with the sticks to take along that is ten for
// the 35 minutes there and a few to spare. Two went in with less and stood there with none after 25 and 35 minutes
const STONE_PICKS = 6;
const START_PICKS = 5;          // that the way to the portal wears out besides: it digs with some 1500 uses, and the iron one has 250
const TABLE = 4;                // planks for a crafting table
const STICKS_KEPT = 8;          // to take along: four pickaxes more, there is no wood where stone is all about
const COOKED = RAW_FOOD.map(name => `cooked_${name}`);
// what fills at least 5 of 20 and does no harm
const MEALS = [...COOKED, 'cooked_salmon', 'cooked_cod', 'bread', 'baked_potato', 'golden_carrot', 'pumpkin_pie', 'mushroom_stew', 'beetroot_soup', 'rabbit_stew'];
const ANIMALS = ['sheep', 'cow', 'mooshroom', 'pig', 'chicken'];
const USES = { wooden: 59, stone: 131, iron: 250, golden: 32, diamond: 1561, netherite: 2031 };

export const FOOD_WANTED = 20;  // meals that fill 5 to 8 of 20 each: a long fight takes one every minute or two to heal. (r4) No fewer than FOOD_LEAST, or the hunt ends short of it
/**
 * What the rods and the pearls take, and with fewer it looks further before it goes down, where a meal costs the least. On
 * normal a stay in the Nether took two to four meals in ten minutes, nearly three on average: ten for the 35 minutes that both hunts and the ways take, and two are kept
 * for the way on. For more than these no animal is walked to that is far.
 * (r4) 12 was too little, so 20. FOOD_DOWN still lets it down after FIRST_FOOD_MS of looking.
 */
export const FOOD_LEAST = 20;
// at a lit portal one meal is enough to go through: the climb to the land and back from the deep can take ten minutes, and there is meat over there. With fewer
// than so many it takes the animals that stand so near on its level, and only with none at all it goes up for food
const PORTAL_MEALS = 6, PORTAL_REACH = 40, PORTAL_LEVEL = 8;
const FOOD_MS = 180000;         // for all animals together, and for walking on to find some. A bot that can not heal looks on
const PREY_MS = 120000;         // that an animal it has seen is taken to be about there still
const FOOD_NEAR = 60;           // blocks an animal is walked to for the last few
export const BLOCKS_KEPT = 64;  // for bridges and walls once a portal that is cast stands
const BLOCKS_DOWN = 20;         // before the way down for iron: with fewer no way is closed
export const BLOCKS_STAIRS = 40; // before the stairs down: to close off water. The stairs themselves bring a few hundred
export const BLOCKS_END = 192;  // at the end: a closed tunnel in the Nether takes about 6 a step over open air
export const BLOCKS_LEAST = 128; // that do when a minute of digging has not brought them all
const CAST_TAKES = 26;          // the wall behind a frame that is cast, its corners and a hole or two in the floor
export const BLOCKS_WANTED = BLOCKS_KEPT + CAST_TAKES;
export const WOOL_WANTED = 3;   // one bed
// (r4) "shears": false in the profile leaves all of this out. Leaves cut with shears are blocks that cost no pickaxe: 192 took 31 to 41 s in a
// scene, shears and all, where as much stone took two to six minutes. The shears are made of two ingots that are left over, wherever it stands; the leaves are cut
// where it stands on the land with trees close by, and never climbed for
export const LEAVES_WANTED = 128; // before the Nether
const LEAVES_WORTH = 32;        // fewer missing than that are not gone for
const LEAVES_NEAR = 40;         // blocks to the nearest leaves, with at least LEAVES_SEEN in sight within that
const LEAVES_SEEN = 30;
const LEAVES_S = 90;            // for all of them
const SHEARS_IRON = 2;
// (r4) for the Nether, where the pickaxes ran out at the blaze spawner: beside six stone pickaxes or the uses of six (USES_WANTED), wood for more
// ("wood_along" in the profile: planks, a log counts four) and stone that is only for them ("pick_stone": cobblestone and cobbled deepslate, no leaves, no dirt)
export const WOOD_ALONG = 24, PICK_STONE = 64;
export const STONE_KEPT = 64;   // stone that is wanted whatever leaves there are: for lava, fire, blazes and ghasts
const WOOL_NEAR = 40;           // blocks a sheep is walked to when it is only for that
const WOOL_MS = 45000;          // and the time all that may take, about five sheep that stand together
const FAR = 80;                 // blocks an animal is walked to: what the server shows ends at about 96
export const USES_WANTED = 780;  // left in all pickaxes together at the end, six stone ones: for fewer the sticks to take along are made into them too
const GOLD_NEAR = 36;           // blocks to the nearest gold ore that is worth the way for a pair of boots
const MOST_TIMES = 12;          // that one step is done in a call: no way through takes more
const COAL_NEAR = 6;            // blocks to coal that is taken, on any way: nobody looks for it, planks burn too
const PLANK_TICKS = 300;        // that a plank burns
const LOW_USES = 25;            // left in all pickaxes together: another is made before the last one breaks
const FIRST_BATCH = 4;          // iron ore smelted at once for a pickaxe and a shield: with iron, rock takes two thirds of the time

/** What is made of iron, in the order it is made, and how much each takes. The first that is still missing comes first. */
export const IRON_THINGS = [['iron_pickaxe', 3], ['shield', 1], ['bucket', 3], ['bucket', 3], ['flint_and_steel', 1], ['iron_chestplate', 8], ['iron_sword', 2]];
const FIRST_THINGS = ['iron_pickaxe', 'shield'], PORTAL_THINGS = ['bucket', 'flint_and_steel'];
const INGOTS_KEPT = 2; // to take along: a shield lasts for some eight endermen, and the wood for new ones grows in the Nether
// nobody mines for these, a third of the start went into iron: they are made only of iron that is left over, and worn when they are found
const IF_LEFT_OVER = [['iron_leggings', 7], ['iron_helmet', 5], ['iron_boots', 4]];
const SWORDS = 1; // one lasts for some 250 blows, about what all the pearls take, and the stone one of the beginning is the second
const IRON_PICK = /^(iron|diamond|netherite)_pickaxe$/;
/** Without this, and water in a bucket, there is no portal, whatever else is there. */
const FOR_PORTAL = ['flint_and_steel'];
const STANDING = ['smelt', 'craft', 'gilded', 'pickaxe', 'sword', 'spare', 'diamond_pickaxe', 'table', 'bed', 'bread', 'arrows']; // done from one spot: under the ground shut in
const UP_THERE = ['wood', 'look', 'animals', 'leaves']; // steps on the land: none of them in the dark without armour, from the deep neither
const POOL_FAR = 96;            // blocks to a pool of lava that was seen before
const LONG = ['wood', 'look', 'animals', 'water', 'water_known', 'back', 'gems', 'leaves', 'pool']; // steps with a long walk in them: not begun in the last minute, or third of a short call
const WORTH_A_CLIMB = 16;       // planks: four logs, a small tree
const PLANK_SMELTS = 1.5, COAL_SMELTS = 8; // pieces that one of them melts
const RESERVE = 1.1;            // a tenth more wood than is counted for: a furnace takes whole planks, and pickaxes wear out
const STONES = ['cobblestone', 'cobbled_deepslate', 'andesite', 'diorite', 'granite', 'tuff', 'netherrack', 'dirt'];
const sum = (have, names) => names.reduce((all, name) => all + (have[name] ?? 0), 0);
const match = (have, test) => Object.entries(have).reduce((all, [name, count]) => all + (test.test(name) ? count : 0), 0);
export const planksIn = (have) => match(have, /_planks$/) + 4 * match(have, /_log$/);

/**
 * The iron that is still missing for the leggings, after everything else and the ingots to take along: the hunt for pearls passed only
 * with them on. Nothing waits for it: it is taken beside the ways to the lava, and looked for a short time when the portal stands.
 */
const LEGGINGS = 7, LEGS_MS = 30000; // one look, and then through: two minutes of it beside a lit portal brought no iron to two bots
export function legsShort({ have, worn = [], smelting = {} }) {
    if (match(have, /^(iron|diamond|netherite)_leggings$/) || worn.some(name => /^(iron|diamond|netherite)_leggings$/.test(name))) return 0;
    return Math.max(0, LEGGINGS + INGOTS_KEPT - (have.iron_ingot ?? 0) - (have.raw_iron ?? 0) - (smelting.iron ?? 0));
}

/** What of IRON_THINGS is not there yet. Worn or carried counts, and so does anything better. */
export function ironMissing({ have, worn = [], portal = false }) {
    const got = (test) => match(have, test) > 0 || worn.some(name => test.test(name));
    // stone ones do the digging when it is worn: there is no second one
    let picks = Object.entries(have).reduce((all, [name, count]) => all + (IRON_PICK.test(name) ? count : 0), 0);
    let buckets = sum(have, ['bucket', 'water_bucket', 'lava_bucket']);
    // with the obsidian for a portal in hand the second bucket, for the lava, has nothing to do
    if ((have.obsidian ?? 0) >= 10 || portal) buckets++;
    let swords = Object.entries(have).reduce((all, [name, count]) => all + (/^(iron|diamond|netherite)_sword$/.test(name) ? count : 0), 0);
    return IRON_THINGS.filter(([name]) => {
        if (name === 'iron_sword') return swords-- <= 0;
        if (name === 'bucket') return buckets-- <= 0;
        if (name === 'iron_pickaxe') return picks-- <= 0;
        if (['shield', 'flint_and_steel'].includes(name)) return !got(new RegExp(`^${name}$`));
        const kind = name.replace('iron_', '');
        return !got(new RegExp(`^(iron|diamond|netherite)_${kind}$`));
    });
}

const GILDED = /^golden_(helmet|chestplate|leggings|boots)$/;
/** Whether a piece of gold armour is worn: piglins leave its wearer alone, and one in the bag is nothing to them. */
const hasGold = ({ worn = [] }) => worn.some(name => GILDED.test(name));

/** The wool that makes whole beds, a bed counted as the three pieces it took: a bed takes three of one colour. */
export function woolForBeds(have) {
    return Object.entries(have).reduce((all, [name, count]) => all + (name.endsWith('_wool') ? count - count % 3 : name.endsWith('_bed') ? 3 * count : 0), 0);
}

/** The wool that is carried, by colour, in words. */
export function woolInWords(have) {
    const wool = Object.entries(have).filter(([name, count]) => name.endsWith('_wool') && count > 0).sort((a, b) => b[1] - a[1]);
    if (!wool.length) return '';
    return ` Wool: ${wool.map(([name, count]) => `${count} ${name.replace('_wool', '')}`).join(', ')}, enough for ${wool.reduce((all, [, count]) => all + Math.floor(count / 3), 0)} beds (3 of one colour and 3 planks each).`;
}

/** The colour of wool a bed can be made of now, or null: with three planks that neither the shield nor the handle of a pickaxe takes, nor the fire iron waits for. */
export function bedFrom(state) {
    const { have } = state;
    if (match(have, /_bed$/) || planksIn(have) - (ironFor(state, ['shield']) ? 6 : 0) - ((have.stick ?? 0) < 2 ? 2 : 0) < 3 || scarce(state)) return null;
    return Object.keys(have).find(name => name.endsWith('_wool') && have[name] >= 3) ?? null;
}

/** What went into arrows counts as well: each piece of flint and each feather makes four. */
const inArrows = (have) => Math.floor((have.arrow ?? 0) / 4);

/** How many times four arrows can be made. The flint for the lighter stays, the sticks for the pickaxes to come, and all the wood that is still to be used. */
export function arrowsFrom(state) {
    const { have } = state, free = Math.max(0, planksIn(have) - woodPlan(state).planks);
    return Math.max(0, Math.min((have.flint ?? 0) - (have.flint_and_steel ? 0 : 1), have.feather ?? 0, (have.stick ?? 0) + 2 * free - handlesNeeded(state), Math.ceil((ARROWS - (have.arrow ?? 0)) / 4)));
}

/** The good meals in hand, a hay bale as the three breads it makes. */
export const mealsIn = (have) => sum(have, MEALS) + 3 * (have.hay_block ?? 0) + Math.floor((have.wheat ?? 0) / 3);

/** The sticks that are still needed: for the tools that are to be made, and some to take along. */
export function sticksNeeded(state) {
    return handlesNeeded(state) + 2 * picksShort(state);
}

/** (r4) "diamond_digs": whether a diamond pickaxe does the digging, as in digging.js: then one stone pickaxe is a spare, and no more are made. */
export const diamondDigs = ({ have, diamond_digs = false, diamond_uses = USES.diamond * (have.diamond_pickaxe ?? 0) }) => !!diamond_digs && diamond_uses > DIAMOND_SPARE;

/** The stone pickaxes that are still to be made for the Nether. Worn ones are none. */
const picksShort = (state, { have, stone_uses = USES.stone * (have.stone_pickaxe ?? 0) } = state) => Math.max(0, (diamondDigs(state) ? 1 : STONE_PICKS) - Math.floor(stone_uses / 100));

/** The same without those pickaxes. */
function handlesNeeded(state) {
    const { have } = state, lacks = ironMissing(state).map(([name]) => name);
    return STICKS_KEPT + (have.diamond_pickaxe ? 0 : 2) + 2 * lacks.filter(name => name === 'iron_pickaxe').length + lacks.filter(name => name === 'iron_sword').length;
}

/** The sticks to make before the furnaces take the wood: for the tools, and for the pickaxes only of what is not to burn. */
export function sticksAhead(state) {
    const { have } = state, free = planksIn(have) - woodPlan(state).burn - (have.crafting_table ? 0 : TABLE) - (ironFor(state, ['shield']) ? 6 : 0);
    return Math.min(sticksNeeded(state), Math.max(handlesNeeded(state), (have.stick ?? 0) + 2 * Math.max(0, free)));
}

/** The boats still to be made: none, unless they were asked for. */
const boatsMissing = ({ have, boats = 0 }) => Math.max(0, boats - match(have, /_boat$|_raft$/));

/** What is kept back from the furnaces. The first iron is always melted, with planks set aside for later things if there is nothing else to burn. */
export function planksToKeep(state, handles) {
    const all = planksNeeded(state), planks = planksIn(state.have), coal = (state.have.coal ?? 0) + (state.have.charcoal ?? 0);
    const first = Math.ceil(FIRST_BATCH * ITEM_TICKS / PLANK_TICKS);
    return coal || planks - all >= first ? all : Math.max(handles, Math.min(all, planks - first));
}

/** The iron that some of the things still missing take. */
const ironFor = (state, names) => ironMissing(state).reduce((all, [name, count]) => all + (names.includes(name) ? count : 0), 0);

/** What is still to be melted: all the iron that is missing, the gold for the boots, and the meat. Before the way down that is all the meals there are to be, later what is carried. */
export function toMelt(state) {
    const { have, smelting, keep = 0, deep = false } = state;
    const iron = Math.max(0, ironMissing(state).reduce((all, [, count]) => all + count, 0) + keep - (have.iron_ingot ?? 0) - smelting.iron);
    const gold = hasGold(state) ? 0 : have.raw_gold ?? 0; // four make the boots: with fuel for three it goes without
    const raw = sum(have, RAW_FOOD), begun = deep || (have.raw_iron ?? 0) + (have.iron_ingot ?? 0) + smelting.iron > 0 || match(have, IRON_PICK) > 0;
    return iron + gold + (begun ? raw : Math.max(raw, FOOD_WANTED - mealsIn(have) - smelting.food));
}

/**
 * The wood to have before the way down, the one count of it there is: planks for table, tools, shield and bed, and those to burn for all that
 * is still to be melted, less what the coal in hand melts, and a tenth to spare. Every piece of coal that is found takes some off.
 * @returns {{items: number, tools: number, burn: number, planks: number, logs: number}} pieces to melt, planks for things, planks to burn, both with the reserve, and that in logs.
 */
export function woodPlan(state) {
    const items = toMelt(state), tools = planksNeeded(state);
    const burn = Math.ceil(Math.max(0, items - COAL_SMELTS * ((state.have.coal ?? 0) + (state.have.charcoal ?? 0))) / PLANK_SMELTS);
    const planks = Math.ceil((tools + burn) * RESERVE);
    return { items, tools, burn, planks, logs: Math.ceil(planks / 4) };
}

/** The planks that are still needed for a table, tools, the shield and a bed. */
export function planksNeeded(state) {
    const { have } = state;
    const lacks = ironMissing(state).map(([name]) => name);
    const begun = state.deep || (have.raw_iron ?? 0) + (have.iron_ingot ?? 0) + state.smelting.iron > 0 || match(have, IRON_PICK) > 0;
    let sticks = sticksNeeded(state) + (begun ? 0 : 2 * START_PICKS) - (have.stick ?? 0), planks = 5 * boatsMissing(state);
    planks += have.crafting_table ? TABLE : 2 * TABLE; // and always wood for another one: without it there is no diamond pickaxe down there
    if (!state.uses) { planks += 3; sticks += 2 + 2 + 1; }
    if (lacks.includes('shield')) planks += 6;
    if (!match(have, /_bed$/)) planks += 3;
    return planks + (state.wood_along ?? 0) + 2 * Math.ceil(Math.max(0, sticks) / 4);
}

/** The planks for what goes through the portal: three fresh stone pickaxes and the sticks to take along. One came out there with 35 uses, no table and no wood. */
const woodForEnd = (have) => Math.max(0, Math.ceil((6 + STICKS_KEPT - (have.stick ?? 0)) / 2));

/** The planks that are not burned at this moment. In the deep iron is worth more than a bed: there only a table, the last pickaxes and sticks, and the shield are kept for. */
export function planksKept(state) {
    // for a table always: one that was left behind held up a bot with 30 iron to the end
    const handles = woodKept(state.have) + (state.have.crafting_table ? TABLE : 0) + (state.wood_along ?? 0); // (r4) what goes along to the Nether is not burned
    if (scarce(state)) return (state.have.crafting_table ? 0 : TABLE) + (ironFor(state, ['shield']) ? 6 : 0);
    if (state.given_up?.has('wood')) return handles;
    return state.deep ? handles + woodForEnd(state.have) + (ironMissing(state).some(([name]) => name === 'shield') ? 6 : 0) : planksToKeep(state, handles);
}

/** The sticks no furnace gets. */
export const sticksKept = (state) => scarce(state) ? 2 : Infinity;

const melts = (have, planks_kept, sticks_kept) => {
    const scraps = Object.entries(burnable(have, 0, sticks_kept)).reduce((all, [name, count]) => all + count * scrapTicks(name), 0);
    return Math.floor((((have.coal ?? 0) + (have.charcoal ?? 0)) * burnTicks('coal') + Math.max(0, planksIn(have) - planks_kept) * PLANK_TICKS + scraps) / ITEM_TICKS);
};

/** Whether raw iron for the pickaxe, the shield, the buckets or the lighter lies there and what may be burned does not melt it: then all burns but the table and a handle. One stood seven minutes beside 9 iron with 5 planks, 13 sticks, saplings and a wooden pickaxe in its pack. */
export function scarce(state) {
    if (!state.deep || state.portal) return false;
    const pieces = Math.min(state.have.raw_iron ?? 0, ironFor(state, [...FIRST_THINGS, ...PORTAL_THINGS]) - (state.have.iron_ingot ?? 0) - state.smelting.iron);
    return pieces > 0 && pieces > melts(state.have, woodKept(state.have) + (state.have.crafting_table ? TABLE : 0) + woodForEnd(state.have) + (ironFor(state, ['shield']) ? 6 : 0), Infinity);
}

/** For how many pieces there is something to burn. */
export const fuelFor = (state) => melts(state.have, planksKept(state), sticksKept(state));

/** In how many furnaces iron is melted at once. Each takes a whole piece of coal, enough for eight: four furnaces burned four pieces on four iron, and later there was none. */
export const ovensFor = (iron, coal, later) => {
    const quick = Math.max(1, Math.min(6, Math.round(Math.sqrt(iron * 10 / 7))));
    return coal ? Math.min(quick, Math.max(Math.ceil(iron / 8), coal - Math.ceil(later / 8))) : quick;
};

/** The ticks of burning that what is still to be smelted takes, less what the coal in hand gives. */
export function fuelShort(state) {
    return Math.max(0, toMelt(state) * ITEM_TICKS - ['coal', 'charcoal'].reduce((all, name) => all + (state.have[name] ?? 0) * burnTicks(name), 0));
}

/**
 * The next thing to do.
 * @param {object} state
 *   have, worn - what is carried, by name, and the names of what is worn
 *   uses - how often the pickaxes that can take iron ore can still be used, all together
 *   smelting - { iron, food, gold, ready }: pieces in the furnaces, and whether one of them is done
 *   legs_over - iron for the leggings was looked for long enough
 *   shallow - with rock overhead, and not further under the land than that hole; door_off - blocks to the lit portal; foraging - up from it for food
 *   hole - down in the hole for the first stone, near under the land: no deep yet
 *   treeless - no tree was found for so long that it goes down with the wood there is
 *   dark - night, and not armed for it: no step up on the land
 *   day, animals - by day, how far the nearest animal is that brings food or wool that is missing, or null
 *   gold, coal - how far the nearest ore is that is worth the way, or null
 *   cast - the portal is to be cast from a lava pool, so no diamonds and no obsidian are fetched
 *   health - of 20
 *   portal - a lit portal stands near
 *   dig_uses, stone_uses - what a tunnel gets out of them, and what is left in those of stone
 *   stocked - blocks were dug once already after the obsidian
 *   carry - obsidian to take along for a second portal, or 0: then the first is cast, and what lava does not give is mined
 *   second - whether three diamonds and their pickaxe, and what `carry` asks for, were found worth it when the portal was lit, and there still is time for it; gems_spent - the time for the diamonds is used up
 *   poured, carried_out - that casting, and that digging, is over
 *   frame_short - how many blocks a frame still lacks that was begun near by, or null
 *   boats - how many to take along
 *   keep - iron ingots to take along
 *   deep - it is under ground, where no wood grows
 *   pool - lava for a portal was seen
 *   gems_over - lava showed while diamonds were looked for, and there is all to cast with
 *   arm_first - with a shield and a chestplate open ways are taken: the chestplate comes right after what the portal takes
 *   given_up - a set of steps that did not work in this call
 *   water_near - water that it knows is near enough to be fetched before more iron
 *   shine - diamonds in sight are taken at any time: then their pickaxe is made at once, and the portal is cast from lava all the same
 *   lies - with a diamond pickaxe, the blocks of obsidian that were seen near by
 *   shears - shears are made and leaves cut; leaves_near - on the land, how far the nearest leaves are when enough of them are in sight, or null
 *   leaves_first - false: leaves are not placed, so they count for no stone
 *   diamond_digs, diamond_uses - a diamond pickaxe digs everything while it has uses to spare, and what is left in the best one
 * @returns {{step: string, num?: number}} 'ready' when there is nothing left to do.
 */
export function nextStep(state) {
    const step = planStep(state);
    if (!state.food_first) return step;
    // (r4, 4.7) The rule: food before going down, every time. While food comes first (foodFirst) nothing begins that leads down, whatever
    // the plan says: it is the animal in sight, or the looking on over new land, and by night neither. Tools that found no stone near the grass
    // wait too: it hunts with its hands, and tries for stone again on new land
    const { given_up = new Set(), dark = false, day, animals } = state;
    if (ON_THE_LAND.includes(step.step) && !(step.step === 'tools' && given_up.has('tools'))) return step;
    const can = (name) => !given_up.has(name) && !dark && day;
    if (animals !== null && can('animals')) return { step: 'animals' };
    if (can('look')) return { step: 'look' };
    return { step: 'ready' };
}

const ON_THE_LAND = ['wood', 'tools', 'blocks', 'pickaxe', 'sword', 'table', 'animals', 'look', 'boat', 'bread', 'heal', 'smelt', 'collect', 'wait', 'craft', 'bed', 'shears', 'leaves', 'spare', 'shelter'];

function planStep(state) {
    const { arm_first = false, weak = false, dark = false, stone_uses = USES.stone * (state.have.stone_pickaxe ?? 0), treeless = false, hole = false, shallow = false, door_off = 0, foraging = false, legs_over = false, have, uses, dig_uses = Infinity, smelting, day, animals, gold = null, coal = 0, cast = false, stocked = false, portal = false, health = 20, carry = 0, second = false, gems_spent = false, poured = false, carried_out = false, frame_short = null, keep = 0, deep = false, pool = false, gems_over = false, given_up = new Set() } = state;
    const can = (step) => !given_up.has(step) && !(dark && (UP_THERE.includes(step) || (step === 'water' && state.water_dug && !state.water_known)));
    const lacks = ironMissing(state);
    // iron is looked for until these are there, and then it is water and lava. The sword and the ingots to take along come of ore beside the way or the lit portal:
    // one with all the rest on went through a cave for two ingots, and four monsters had it at 16 health
    // nor is a new iron pickaxe, when the old one is worn out, once there is all to cast with: stone does for the way to the lava. One went for iron for it for over three minutes
    const kit = !lacks.some(([name]) => PORTAL_THINGS.includes(name)) && !cast && !poured && can('pour') && can('portal');
    // and beside a lit portal only what keeps it alive: one looked 75 s for a single ingot for a new pickaxe
    const musts = lacks.filter(([name]) => portal ? ['shield', 'iron_chestplate'].includes(name) : name !== 'iron_sword' && !(kit && name === 'iron_pickaxe')), need = musts.reduce((all, [, count]) => all + count, 0);
    const ingots = have.iron_ingot ?? 0, raw = have.raw_iron ?? 0;
    const planks = planksIn(have), cobble = sum(have, ['cobblestone', 'cobbled_deepslate']);

    // hurt, and nothing to heal with: food first, where there may be some. From deep down the way up is the greater danger
    if (weak && day && !deep) {
        if (animals !== null && can('animals')) return { step: 'animals' };
        if (animals === null && can('look')) return { step: 'look' };
    }
    if (portal && state.hurry && !state.frail) {
        // (r4) the pickaxes: DOOR_USES in all, or the stone, the sticks and a table for those that are short. The cell at the spawner and the search
        // refuse under 150, so one that went through with 131 and leaves for its blocks could make none over there, and was refused for good.
        // Their stone is real stone, three each, and is not counted into the 64 blocks; leaves never stand for it
        const door = doorPicks(state), cobble_there = sum(have, ['cobblestone', 'cobbled_deepslate']), kept = Math.min(cobble_there, door.stone);
        // (r4) real blocks only: one came to the fortress with 22 blocks, and leaves burn there
        const blocks = sum(have, STONES) - kept;
        // (r4, 29 Dec) the gold it has is made into boots and put on here too: a few seconds, and without it piglins attack
        const boots = Object.keys(have).some(name => GILDED.test(name) && have[name] > 0);
        if (((have.gold_ingot ?? 0) >= 4 || boots) && !hasGold(state) && can('gilded')) return { step: 'gilded' };
        // and four pieces of it that are still raw are melted for them, after the 45 s too: four ingots take 40 s
        if (!hasGold(state) && !boots && sum(have, ['raw_gold', 'gold_ingot']) + smelting.gold >= 4) {
            if ((have.raw_gold ?? 0) > 0 && fuelFor(state) > 0 && can('smelt')) return { step: 'smelt' };
            if (smelting.ready && smelting.gold > 0 && can('collect')) return { step: 'collect' };
            if (smelting.gold > 0 && can('wait')) return { step: 'wait' };
        }
        if (!state.hurry_over) {
            if (health < FIT && mealsIn(have) && can('heal')) return { step: 'heal' };
            // made of the stone at hand, in the 45 s
            if (door.short && door.wood && cobble_there >= 3 && can('spare')) return { step: 'spare', num: Math.min(door.short, Math.floor(cobble_there / 3)) };
        }
        // the stone that is missing for them comes out of the wall beside it: DOOR_STONE_MS of its own for that alone, after the 45 s too
        if (door.short && door.wood && cobble_there < door.stone && !state.door_over && can('blocks')) return { step: 'blocks', num: door.stone, door: true };
        // (r4) 64 blocks beside that stone, out of the wall there: WALL_STONE_MS of their own, after the 45 s too
        if (blocks < STONE_KEPT && !state.wall_over && can('blocks')) return { step: 'blocks', num: cobble_there + STONE_KEPT - blocks, wall: true };
        if (!state.hurry_over) {
            if (mealsIn(have) < PORTAL_MEALS && sum(have, RAW_FOOD) > 0 && fuelFor(state) > 0 && can('smelt')) return { step: 'smelt' };
            if (mealsIn(have) < PORTAL_MEALS && smelting.food > 0 && can('wait')) return { step: 'wait' };
            if (smelting.ready && smelting.food > 0 && can('collect')) return { step: 'collect' };
        }
        return { step: 'ready' };
    }
    // (r4) from minute PORTAL_HURRY on, with no portal and water, a bucket and the lighter in the bag: the lava comes before any search for diamonds,
    // gold, feathers or more iron, and before what waits in a furnace. To a pool it knows at once, and cast there: the four that got in were through
    // one to two minutes after they found their pool, and one that dug its obsidian instead was still at it five minutes later
    if (state.hurry && !portal && !cast && !state.frail && !state.starved && uses && canCast(have) && (have.obsidian ?? 0) < OBSIDIAN_WANTED) {
        if (state.pool_at != null && state.pool_at > POOL_THERE && can('pool')) return { step: 'pool' };
        if (!poured && can('pour') && can('portal')) return { step: 'pour' };
    }
    // (r4) under 8 and nothing to eat: food is all it goes out for, from the deep too, by day and by the closed stairs up
    // (r4, 4.7) and under 10 too, before iron, lava and diamonds: one with 9 and no meal sank a shaft to y -55 for its lava and tunnelled five minutes
    if ((state.frail || state.starved) && day && !portal) {
        if (animals !== null && can('animals')) return { step: 'animals' };
        if (can('look')) return { step: 'look' };
    }
    // by night: up by the closed stair to just under the land, and shut in there until it is light. Then it is the land at once
    if (state.starved && !day && !portal && deep && can('shelter')) return { step: 'shelter' };
    // (r4, 4.7) the net, for a fall or a fight that took it down too early, and no plan: while food comes first (foodFirst), from more than
    // FOOD_DEPTH under the land it goes back up for food by day, whatever took it there. One went into a cave for the stone of its tools, 37 blocks down, and on with no meal
    const food_first = !!state.food_first && !state.foe;
    if (food_first && day && (state.below ?? 0) > FOOD_DEPTH) {
        if (animals !== null && can('animals')) return { step: 'animals' };
        if (can('look')) return { step: 'look' };
    }
    if (!uses) {
        // without wood there is nothing at all
        if (!can('wood') && planks < 7) return { step: 'ready' };
        // enough for all that is to come, while it stands among the trees: nobody goes back up for a shield, or for fuel
        const least = treeless ? 7 : deep ? planksNeeded(state) : woodPlan(state).planks;
        if (planks < least && can('wood')) return { step: 'wood', num: Math.ceil((least - planks) / 4) };
        return { step: 'tools' };
    }
    // tools take wood and stone, and those come first
    const handles = (have.stick ?? 0) + 2 * planks >= 2, table = have.crafting_table ? 0 : 4;
    // a tunnel leaves the last uses of the best one for ores: worn to that, it digs no way, though it looks like enough
    const worn = uses < LOW_USES || (dig_uses < LOW_USES && !portal && (have.obsidian ?? 0) < OBSIDIAN_WANTED);
    if (worn || !match(have, /_sword$/)) {
        if ((!handles || planks < table) && can('wood')) return { step: 'wood', num: 3 };
        if (cobble < 3 && ingots < 3 && can('blocks')) return { step: 'blocks', num: 8 };
    }
    if ((uses < LOW_USES || (worn && handles && Math.max(cobble, ingots) >= 3)) && can('pickaxe')) return { step: 'pickaxe' };
    // tunnels wear stone, not the only one of iron
    if (deep && !portal && stone_uses < LOW_USES && match(have, IRON_PICK) && !diamondDigs(state) && handles && cobble >= 3 && can('pickaxe')) return { step: 'pickaxe' };
    if (!match(have, /_sword$/) && can('sword')) return { step: 'sword' };
    if (state.shine && (have.diamond ?? 0) >= 3 && !have.diamond_pickaxe && handles && planks >= table && can('diamond_pickaxe')) return { step: 'diamond_pickaxe' };
    // (r4) before the first way down an animal that is near is taken at once, on the way to the wood too: FOOD_WANTED meals, raw ones as well, which
    // are cooked below while the iron melts. One went down with 9 meals at minute 20 and stood in the Nether with 5
    if (!(portal || ingots + raw + smelting.iron > 0 || match(have, IRON_PICK) > 0) && !deep && day && animals !== null && animals < FOOD_NEAR && mealsIn(have) + sum(have, RAW_FOOD) + smelting.food < FOOD_WANTED && can('animals')) return { step: 'animals' };
    if (!deep && lacks.some(([name]) => name === 'shield') && planks < 6 + table && can('wood')) return { step: 'wood', num: 3 };
    // at first they are worth a way, later only when they are near. With too little to eat it is looked for once more at the end
    // at a lit portal all of that is behind it, also with the iron pickaxe broken and no iron left
    const begun = portal || ingots + raw + smelting.iron > 0 || match(have, IRON_PICK) > 0;
    // all the wood there is to be used, for tools and to burn, before it goes down
    // but nobody climbs up again for a store of it: one with 49 planks' worth in the pack went from y 16 to the land and back for a single log.
    // Down there a shield, a table and fuel for the first iron do
    const plan = woodPlan(state), wood_least = (lacks.some(([name]) => name === 'shield') ? 6 : 0) + table + Math.ceil(FIRST_BATCH / PLANK_SMELTS);
    // in its first hole it goes up for wood only for a whole tree of it: one worn pickaxe more was a reason to climb for two logs
    const wood_for = deep || (hole && plan.planks - planks < WORTH_A_CLIMB) ? wood_least : treeless ? 0 : plan.planks;
    if (!begun && planks < wood_for && plan.burn && coal !== null && !deep && !state.food_first && can('coal')) return { step: 'coal', num: Math.ceil(plan.items / COAL_SMELTS) }; // beside it: each piece saves more than a log
    if (!begun && planks < wood_for && can('wood')) return { step: 'wood', num: Math.ceil((wood_for - planks) / 4) };
    if (!begun && boatsMissing(state) && planks >= planksNeeded(state) && can('boat')) return { step: 'boat', num: boatsMissing(state) };
    const food = mealsIn(have) + sum(have, RAW_FOOD) + smelting.food;
    // out of the first hole for it too, with a lid on it or with the first iron in the pack: one went down with too few and had to come all the way home for more
    const few = food < FOOD_LEAST, on_land = day && !portal && (!deep || (shallow && few) || food_first);
    if (on_land && animals !== null && animals < (!begun || few ? FAR : 24) && can('animals')) return { step: 'animals' };
    // no animal in sight: a look round while it is day, and no iron in the furnaces to walk away from
    if (on_land && few && !smelting.iron && animals === null && can('look')) return { step: 'look' };
    // (r4) shears, as soon as there are two ingots that the pickaxe, the shield, the buckets and the lighter do not wait for: wherever it stands, or
    // the chestplate takes them. The leaves with them only where it stands among trees anyway, on the land and by day. Nobody climbs for them
    const leaves_short = state.shears ? Math.max(0, LEAVES_WANTED - match(have, /_leaves$/)) : 0;
    // (r4) only of ingots that nothing else waits for, the chestplate neither: iron took over 8 of the first 30 minutes, and none is looked for for these
    if (leaves_short >= LEAVES_WORTH && !have.shears && ingots - need >= SHEARS_IRON && can('shears')) return { step: 'shears' };
    const to_trees = leaves_short >= LEAVES_WORTH && !deep && !!day && (state.leaves_near ?? null) !== null && state.leaves_near <= LEAVES_NEAR && can('leaves');
    if (to_trees && have.shears) return { step: 'leaves', num: leaves_short };
    // made as soon as there is iron for the first on the list, or for any of them when no more is on its way
    // raw iron or meat, and nothing to burn. Nobody climbs for that while there is iron to be found with what is there: one way up for all of it then
    const cold = !portal && (raw > 0 || (sum(have, RAW_FOOD) > 0 && mealsIn(have) < FOOD_LEAST)) && !fuelFor(state);
    if (lacks.length && can('craft')) {
        const payable = payableNow(state).some(([name]) => name !== 'shield' || !deep || planks >= 6);
        const coming = (raw && !cold && can('smelt')) || (smelting.iron && can('wait')) || (ingots + raw + smelting.iron < need && can('iron'));
        if (payable && (!raw || cold) && !smelting.iron) return { step: 'craft' };
        if (payable && !match(have, IRON_PICK)) return { step: 'craft' };
        if (payable && !coming) return { step: 'craft' };
    }
    // the leggings last, as soon as they can be paid for
    const bare = !lacks.length && !match(have, /_leggings$/) && !(state.worn ?? []).some(name => /^(iron|diamond|netherite)_leggings$/.test(name));
    if (bare && ingots >= LEGGINGS + INGOTS_KEPT && can('craft')) return { step: 'craft' };
    const gilded = Object.keys(have).some(name => GILDED.test(name) && have[name] > 0);
    if (((have.gold_ingot ?? 0) >= 4 || gilded) && !hasGold(state) && can('gilded')) return { step: 'gilded' };
    // with all there is to cast a portal nobody goes back for what is over
    const complete = !portal && !musts.length && canCast(have) && mealsIn(have) >= FOOD_LEAST;
    if (smelting.ready && !complete && can('collect')) return { step: 'collect' };
    // the first iron is waited for, shut in beside the furnaces: a pickaxe and a shield before anything else down there
    // what is done soon is waited for: a tunnel leads away from it, and two walks back through it took over a minute each
    // where it would stand by a furnace and wait: stone pickaxes for the Nether, of the wood that is neither to burn nor for the other things
    const spare_sticks = (have.stick ?? 0) + 2 * Math.max(0, planks - plan.burn - table - (lacks.some(([name]) => name === 'shield') ? 6 : 0) - (match(have, /_bed$/) ? 0 : 3)) - handlesNeeded(state);
    const beside = Math.min(Math.floor((cobble - 8) / 3), Math.floor(spare_sticks / 2), picksShort(state));
    const wait = begun && beside > 0 && can('spare') ? { step: 'spare', num: beside } : { step: 'wait' };
    if (smelting.iron > 0 && ((deep && !match(have, IRON_PICK)) || smelting.secs <= SOON) && can('wait')) return wait;
    const metal = ingots + raw + smelting.iron;
    const first_batch = !kit && !match(have, IRON_PICK) && ingots < 3 && !smelting.iron;
    // coal only where it lies beside the way, and it is never looked for: one looked four minutes and found none. Planks do as well, a log's four smelt six pieces
    const short = fuelShort(state);
    if (short > 0 && coal !== null && can('coal')) return { step: 'coal', num: Math.ceil(short / 1600) + 1 };
    // nobody climbs out of the deep for fuel: it melts what there is some for, first what a portal and the way to it take, and the
    // rest where coal shows. A bot that went up with 33 pieces came out by night and was killed
    if (begun && plan.burn > 0 && !deep && !treeless && !(portal && fuelFor(state)) && planks < plan.tools + plan.burn && can('wood')) return { step: 'wood', num: Math.min(12, Math.ceil((plan.planks - planks) / 4)) };
    // a furnace takes 8 stone
    // with nothing to burn there is no melting: more iron then, and when there is none left to find wood for all of it. Three bots stood to the end beside 20 raw iron
    const metal_in_sight = metal < need && can('iron');
    const smelt = cold ? (can('wood') && !(deep && metal_in_sight) ? { step: 'wood', num: Math.max(4, Math.min(12, Math.ceil((plan.planks - planks) / 4))) } : null)
        : !have.furnace && cobble < 8 && can('blocks') ? { step: 'blocks', num: 16 } : { step: 'smelt' };
    if (first_batch && raw >= FIRST_BATCH && smelt && can('smelt')) return smelt;
    // with a bucket, and water known near by, that before more iron: that leads away from it, and in the end other water would have to be looked for
    // (r4) the flint for the lighter as soon as the buckets are made, before any lava or obsidian: one stood with ten obsidian and a diamond pickaxe and no lighter
    if (!have.flint && !have.flint_and_steel && match(have, IRON_PICK) && !lacks.some(([name]) => name === 'bucket') && !portal && can('flint')) return { step: 'flint' };
    // (r4) a frame that is begun is finished before anything else, as long as its pool may give lava: one left six of ten standing and looked for diamonds for 311 s
    const frame_begun = !portal && !cast && state.frame_short != null && state.frame_short > 0 && state.frame_short < OBSIDIAN_WANTED && !carry;
    if (frame_begun && !state.lava_out && canCast(have) && can('pour') && can('portal')) return { step: 'pour', again: true };
    // its pool is empty: a new frame at the nearest other pool it knows, or at one that is searched for. No diamonds for the old one
    if (frame_begun && state.lava_out && canCast(have) && state.pool_at != null && can('pool')) return { step: 'pool' };
    if (frame_begun && state.lava_out && canCast(have) && can('pour') && can('portal')) return { step: 'pour', other: true };
    // (r4) a cast at a pool that began no frame: with a diamond pickaxe the obsidian is dug there at once, which takes two or three minutes; without one
    // another place at the same pool, twice, before anything else. One stood at its pool with "Cast 0 of the 10", and went for flint, gold and boots
    if (state.cast_none > 0 && !portal && !cast && (have.obsidian ?? 0) < OBSIDIAN_WANTED && have.water_bucket) {
        if (have.diamond_pickaxe && can('obsidian')) return { step: 'obsidian', num: OBSIDIAN_WANTED - (have.obsidian ?? 0) };
        if (!have.diamond_pickaxe && state.cast_none < CAST_TRIES && canCast(have) && can('pour') && can('portal')) return { step: 'pour', retry: true };
    }
    // (r4) a pool of lava it has seen, on the land too, before it goes down for more iron or for lava: with the buckets and the lighter made. The last
    // iron is looked for from there. One saw two pools on the land at minute 6 and was at y -50 looking for lava at minute 24.8
    if (state.pool_at != null && state.pool_at > POOL_THERE && !portal && !cast && !poured && match(have, IRON_PICK) && !ironFor(state, PORTAL_THINGS) && !smelting.iron && !raw && can('pool')) return { step: 'pool' };
    if (state.water_near && have.bucket && !have.water_bucket && !portal && !smelting.iron && can('water_known')) return { step: 'water_known' }; // a step of its own: when it brings nothing, the search for other water is not put off with it
    const golden = gilded ? 4 : sum(have, ['raw_gold', 'gold_ingot']) + smelting.gold;
    if (match(have, /^(iron|diamond|netherite)_pickaxe$/) && !hasGold(state) && golden < 4 && gold !== null && gold < GOLD_NEAR && can('gold')) return { step: 'gold', num: 4 - golden };
    // blocks to close the ways with come along from the surface
    const in_pack = sum(have, STONES);
    if (metal < need && !begun && !deep && in_pack < BLOCKS_DOWN && can('iron') && can('blocks')) return { step: 'blocks', num: cobble + BLOCKS_DOWN - in_pack };
    // what the portal takes has a batch of its own, and with open ways to come the chestplate after it: all of it lay raw in the pack of one that had no bucket at 27 minutes
    const batch = first_batch ? 0 : ironFor(state, PORTAL_THINGS) || (arm_first ? ironFor(state, ['iron_chestplate']) : 0);
    if (batch && raw && metal >= batch && smelt && can('smelt')) return smelt;
    if (batch && metal < batch && can('iron')) return { step: 'iron', num: batch - metal };
    if (metal < need && can('iron')) return { step: 'iron', num: first_batch && raw < FIRST_BATCH ? Math.min(FIRST_BATCH - raw, need - metal) : need - metal };
    // by night no wood is fetched, and it does not stand beside raw iron until it is light: it digs on, for the leggings, and takes the coal beside its way
    if (cold && deep && dark && can('iron')) return { step: 'iron', num: FIRST_BATCH };
    // what was picked up beside the way to the lava is melted when the portal stands: nobody waits by a furnace before that
    const later = !cast && !portal && !musts.length && canCast(have) && !poured && can('pour') && can('portal') && !(sum(have, RAW_FOOD) && mealsIn(have) < FOOD_LEAST);
    // with nothing at all to eat not through yet, and up from the deep for it: over there nothing would heal it. Once it is up there it fills the
    // pack for all that is to come. With a meal or more it never goes up, and takes only what stands beside the portal
    const none = !(mealsIn(have) + smelting.food + (fuelFor(state) > 0 ? sum(have, RAW_FOOD) : 0));
    // (r4) not after minute PORTAL_LATE: what is missing is said, and nobody is sent up from a lit portal that late
    if (portal && day && !state.past_late && (none || (foraging && !deep && few)) && !(health < FIT && mealsIn(have)) && can(animals !== null ? 'animals' : 'look')) return { step: animals !== null ? 'animals' : 'look' };
    if (portal && day && !deep && food < PORTAL_MEALS && animals !== null && animals < PORTAL_REACH && can('animals')) return { step: 'animals' };
    if (!later && raw + (portal && !foraging && mealsIn(have) >= PORTAL_MEALS ? 0 : sum(have, RAW_FOOD)) + (golden >= 4 ? have.raw_gold ?? 0 : 0) > 0 && smelt && can('smelt')) return smelt;
    // at the lit portal it gets well first, shut in: that comes before anything that is only good to have
    if (portal && health < FIT && mealsIn(have) && can('heal')) return { step: 'heal' };
    // from the land back to it before anything else: iron, flint and blocks are beside it too. What is in the furnaces is waited for
    if (portal && door_off > DOOR_BACK) {
        if (smelting.iron + smelting.food + smelting.gold > 0 && can('wait')) return wait;
        if (can('back')) return { step: 'back' };
    }
    // three diamonds and their pickaxe, for a second portal, when the first is lit early: only good to have, see report. Before the small things that
    // are done beside the portal, as its time runs, and while the furnaces burn
    if (!cast && portal && second && health >= FIT) {
        if (have.diamond_pickaxe) { if (carry && (have.obsidian ?? 0) < carry && !carried_out && have.water_bucket && can('carry')) return { step: 'carry', num: carry - (have.obsidian ?? 0) }; }
        else if ((have.diamond ?? 0) >= 3) { if (handles && planks >= table && can('diamond_pickaxe')) return { step: 'diamond_pickaxe' }; }
        else if (match(have, IRON_PICK) && !gems_spent && can('gems')) return { step: 'gems', num: 3 - (have.diamond ?? 0) };
    }
    // while the furnaces burn
    if (!have.flint && !have.flint_and_steel && can('flint')) return { step: 'flint' };
    if (!have.water_bucket && have.bucket && can('water')) return { step: 'water' };
    const stones = sum(have, STONES), first_blocks = cast ? BLOCKS_WANTED : BLOCKS_STAIRS;
    if (stones < first_blocks && can('blocks')) return { step: 'blocks', num: cobble + first_blocks - stones };
    // the portal first, as soon as there is all for it. What is still to spare is got when it stands: one dug blocks at 28 minutes with everything in hand
    const to_hunt = (day && !deep && animals !== null && mealsIn(have) < FOOD_LEAST && can('animals')) || ((have.hay_block || (have.wheat ?? 0) >= 3) && can('bread')), to_heal = health < FIT && mealsIn(have) && can('heal');
    // with an early diamond pickaxe too: ten obsidian to mine take a pool, water over it and the frame after that. Unless enough of it lies there already
    const casts = !have.diamond_pickaxe || (!!state.shine && !carry && (have.obsidian ?? 0) + (state.lies ?? 0) < OBSIDIAN_WANTED);
    if (!cast && !portal && !musts.length && !to_hunt && !to_heal) {
        if ((have.obsidian ?? 0) >= OBSIDIAN_WANTED && have.flint_and_steel && can('portal')) return { step: 'portal' };
        if (casts && !poured && canCast(have) && can('pour') && can('portal')) return { step: 'pour' };
    }
    // (r4) "lean": not looked for beside a lit portal. Leggings come of iron that is left over
    if (portal && bare && !legs_over && !state.lean && legsShort(state) && can('iron')) return { step: 'iron', num: legsShort(state), near: true };
    const busy = smelting.iron + smelting.food + smelting.gold > 0;
    if (busy && have.flint_and_steel && (have.flint ?? 0) + inArrows(have) < FLINTS - 1 && can('flint')) return { step: 'flint', num: FLINTS - 1 - (have.flint ?? 0) - inArrows(have) };
    if (busy && can('wait')) return wait;
    // the handle of the diamond pickaxe comes before any to spare
    const for_bed = !match(have, /_bed$/) && Object.entries(have).some(([name, count]) => name.endsWith('_wool') && count >= 3) ? 6 : 0;
    const over = (have.stick ?? 0) + Math.max(0, 2 * planks - 2 * table - for_bed) - (have.diamond_pickaxe || cast || (portal && !second) ? 0 : 2);
    // for six of them the sticks to take along are not touched, only where all pickaxes together have too few uses: one that is made needs no stone and no table over there
    const spares = Math.min(Math.floor(cobble / 3), Math.max(Math.min(Math.floor(over / 2), Math.ceil((USES_WANTED - uses) / USES.stone)),
        Math.min(Math.floor((over - STICKS_KEPT) / 2), picksShort(state))));
    if (spares > 0 && can('spare')) return { step: 'spare', num: spares };
    // with the table in the pack, and three planks beside it: one made its table of the planks for the bed, twice
    if (Object.entries(have).some(([name, count]) => name.endsWith('_wool') && count >= 3) && !match(have, /_bed$/) && can('bed')) {
        if (!have.crafting_table && planks >= TABLE + 3 && can('table')) return { step: 'table' };
        if (have.crafting_table && planks >= 3) return { step: 'bed' };
    }
    // a few at a time only where it stands at a table anyway, see atTable
    if (arrowsFrom(state) >= 3 && (have.crafting_table || planks >= TABLE) && can('arrows')) return { step: 'arrows' };
    // (r4) "end_kit": the bow as soon as there are three string, and the last arrows though they are few
    const quiver = (have.arrow ?? 0) + 4 * arrowsFrom(state);
    if (state.end_kit && ((have.string ?? 0) >= BOW_STRING && !have.bow && (have.stick ?? 0) + 2 * planks >= 3 || (arrowsFrom(state) > 0 && quiver >= ARROWS)) && (have.crafting_table || planks >= TABLE) && can('arrows')) return { step: 'arrows' };
    // and flint for the feathers that are there, where gravel is: it was dug only while furnaces burned, and two of three bots had one piece
    const flints = Math.min(ARROWS / 4, (have.feather ?? 0) + inArrows(have)) - inArrows(have) - Math.max(0, (have.flint ?? 0) - (have.flint_and_steel ? 0 : 1));
    // not once the run is past minute FLINT_BEFORE: the Nether by 30 comes first, and gravel lies in the Nether too
    if (state.end_kit && !state.late && flints > 0 && have.flint_and_steel && can('flint')) return { step: 'flint', num: flints };
    if ((have.hay_block || (have.wheat ?? 0) >= 3) && can('bread')) return { step: 'bread' };
    if (day && !deep && !portal && animals !== null && mealsIn(have) < FOOD_LEAST && can('animals')) return { step: 'animals' };
    // last the portal, down there where it is made of: nobody comes up again for anything
    const obsidian = have.obsidian ?? 0, takes = frame_short ?? OBSIDIAN_WANTED;
    if (!cast && !portal && have.water_bucket && obsidian < takes) {
        // cast from lava at once: a bot with the whole kit looked for diamonds for seven minutes, and one beside it stood in the Nether by then.
        // The step finds the lava itself. The diamonds are the way for when that has failed, and until lava is known where it found none
        if (casts && ((have.diamond ?? 0) < 3 || state.shine) && !poured && canCast(have) && (can('pour') || (pool && gems_over)) && can('portal')) return { step: 'pour' };
        // three diamonds without a handle are no pickaxe, and there is no wood down there
        if (!have.diamond_pickaxe && (!handles || planks < table) && can('wood')) return { step: 'wood', num: 2 };
        if (have.diamond_pickaxe && carry && !poured && have.flint_and_steel && (have.bucket || have.lava_bucket) && can('pour') && can('portal')) return { step: 'pour' };
        if (have.diamond_pickaxe) { if (can('obsidian')) return { step: 'obsidian', num: takes - obsidian }; }
        else if ((have.diamond ?? 0) >= 3) { if (handles && can('diamond_pickaxe')) return { step: 'diamond_pickaxe' }; }
        // not for want of a bucket or of iron: one looked for diamonds for five minutes with all its iron still to be melted
        // (r4) but with both buckets full of water there is nothing to wait for: no lava can be taken, so the portal is mined. One stood at y 15 with two
        // water buckets, the lighter and an iron pickaxe, and was told DONE with no obsidian, again and again
        else if (match(have, /^(iron|netherite)_pickaxe$/) && (poured || canCast(have) || (have.water_bucket ?? 0) >= 2) && can('diamonds')) return { step: 'diamonds', num: 3 - (have.diamond ?? 0) };
    }
    // (r4) leaves in the pack stand for as much stone, down to the stack that is kept for where they burn
    const last_blocks = stoneWanted(state, stocked || portal ? BLOCKS_LEAST : BLOCKS_END);
    if (!cast && (portal || obsidian >= takes) && stones < last_blocks && can('blocks')) return { step: 'blocks', num: cobble + stoneWanted(state, portal ? BLOCKS_LEAST : BLOCKS_END) - stones }; // nobody waits long beside a lit portal
    // (r4) stone that is only for new pickaxes over there: no leaves and no dirt count for it
    if (!cast && (portal || obsidian >= takes) && cobble < (state.pick_stone ?? 0) && can('blocks')) return { step: 'blocks', num: state.pick_stone };
    // new shields are made at it on the other side
    if (!have.crafting_table && planks >= TABLE && can('table')) return { step: 'table' };
    if (health < FIT && mealsIn(have) && can('heal')) return { step: 'heal' };
    if (!cast && !portal && obsidian >= takes && have.flint_and_steel && can('portal')) return { step: 'portal' };
    return { step: 'ready' };
}

/** (r4) The stone still wanted where `blocks` are, with the leaves that are carried: each stands for one, but STONE_KEPT of stone stay wanted. */
export function stoneWanted({ have, leaves_first = true, pick_stone = 0 }, blocks) {
    const leaves = leaves_first === false ? 0 : match(have, /_leaves$/);
    return Math.max(Math.min(blocks, STONE_KEPT + pick_stone), blocks - leaves); // the stone for pickaxes is beside that stack
}

/** Whether it has what a portal is cast with: water, a bucket for the lava, and what lights it. */
const canCast = (have) => !!(have.water_bucket && (have.bucket || have.lava_bucket) && (have.flint_and_steel || (have.flint && have.iron_ingot)));

/** What is made of the ingots in hand, in order. Nothing further down the list takes what a bucket still waits for, while there is iron to be found: a sword took two of its three. */
export function payableNow(state) {
    let ingots = state.have.iron_ingot ?? 0;
    const out = [];
    for (const thing of ironMissing(state)) {
        const [name, cost] = thing;
        if (name === 'flint_and_steel' && !state.have.flint) { ingots -= state.given_up?.has('flint') ? 0 : cost; continue; }
        if (cost <= ingots) { out.push(thing); ingots -= cost; }
        else if (!state.given_up?.has('iron')) break;
    }
    return out;
}

/** The stage that is open, with what it still takes, in words, or an empty text when all of them are done. */
export function stageOf(state) {
    const down = state.deep || (state.have.raw_iron ?? 0) + (state.have.iron_ingot ?? 0) + state.smelting.iron > 0 || match(state.have, IRON_PICK) > 0;
    for (const [stage, most, least] of down ? STAGES.slice(3) : STAGES) {
        const found = least(state), of_iron = found.length === 2;
        if (of_iron && !found[0]) continue;
        if (stage === 'first iron' && !ironFor(state, PORTAL_THINGS)) continue; // a worn one, later on
        const iron = (state.have.iron_ingot ?? 0) + (state.have.raw_iron ?? 0) + state.smelting.iron;
        const [there, wanted, what] = of_iron ? [iron, ...found] : found;
        if (!of_iron && there >= wanted) continue;
        const { items, burn, tools } = woodPlan(state);
        return `Stage ${stage}, ${most} s at most: ${there} of ${wanted} ${what}${stage === 'wood' ? ` (${tools} planks for tools, ${burn} to burn for ${items} pieces, a tenth to spare; coal lowers it)` : ''}.`;
    }
    return '';
}

/** What is still missing, in words, or an empty list. */
export function stillMissing(state) {
    const { have } = state;
    // beside a lit portal nothing is named that it is not worth staying for: with "at least 12 meals" and "iron_pickaxe" in the list a player at 7 meals went for both
    const lacks = ironMissing(state).map(([name]) => name).filter(name => !state.portal || !['iron_pickaxe', 'iron_sword'].includes(name));
    const buckets = lacks.filter(name => name === 'bucket').length;
    const missing = [...new Set(lacks.filter(name => name !== 'bucket'))];
    if (buckets) missing.push(buckets === 2 ? '2 buckets' : '1 bucket');
    if (!have.water_bucket) missing.push('water in a bucket');
    if (state.health < FIT && state.portal) missing.push(`health (${Math.round(state.health)} of 20: eat until you are healthy, shut in)`);
    else if (state.health < FIT) missing.push(`health (${Math.round(state.health)} of 20, at least ${FIT})`);
    const meals = mealsIn(have), blocks = sum(have, STONES);
    if (!hasGold(state)) missing.push('a piece of gold armour (piglins attack without one)');
    if (state.portal && meals < PORTAL_MEALS) missing.push(meals >= 3 ? `food (${meals} meals: over there a fortress seen or known within about 150 blocks comes first while you have 3 or more; else nether job "hoglins" where one is in sight)` : meals ? `food (${meals} meals: the first job over there, nether job "hoglins" where one is in sight)` : 'food (not one meal: animals up on the land, by day, before you go through)');
    else if (!state.portal && meals < FOOD_LEAST) missing.push(`food (${meals} meals, at least ${FOOD_LEAST}${FOOD_WANTED > FOOD_LEAST ? `, better ${FOOD_WANTED}` : ''}: cooked meat, bread)`);
    if (state.cast && blocks < BLOCKS_WANTED) missing.push(`blocks (${blocks} of ${BLOCKS_WANTED}, about ${CAST_TAKES} go into the portal)`);
    const leaves = state.leaves_first === false ? 0 : match(have, /_leaves$/);
    if (!state.cast && blocks < stoneWanted(state, state.stocked || state.portal ? BLOCKS_LEAST : BLOCKS_END)) missing.push(`blocks (${blocks} of ${stoneWanted(state, state.portal ? BLOCKS_LEAST : BLOCKS_END)}${leaves ? ` of stone, beside ${leaves} leaves` : ''})`);
    if (!have.crafting_table) missing.push('a crafting table to take along');
    if (state.dig_uses < USES.stone) missing.push(`pickaxes (${Math.round(state.dig_uses)} uses left to dig with, a closed tunnel takes two a step)`);
    // (r4) for the Nether: the uses of six stone pickaxes, and wood and stone for more. Read from the items
    else if (state.pick_stone && state.uses < USES_WANTED) missing.push(`pickaxes (${Math.round(state.uses)} uses left in all, at least ${USES_WANTED}: six stone ones. In the Nether they wear out in half an hour)`);
    if (state.wood_along && planksIn(have) < state.wood_along) missing.push(`wood for new pickaxes over there (${planksIn(have)} of ${state.wood_along} planks, a log counts 4: no stone pickaxe without sticks)`);
    const pick_stone = sum(have, ['cobblestone', 'cobbled_deepslate', 'blackstone']);
    if (state.pick_stone && pick_stone < state.pick_stone) missing.push(`stone for new pickaxes (${pick_stone} of ${state.pick_stone} cobblestone or cobbled deepslate: leaves and other blocks make none)`);
    if (!state.portal && !state.lean && (have.iron_ingot ?? 0) < (state.keep ?? 0)) missing.push(`iron to take along (${have.iron_ingot ?? 0} of ${state.keep} ingots)`);
    const obsidian = have.obsidian ?? 0, takes = state.frame_short ?? OBSIDIAN_WANTED;
    if (!state.cast && !state.portal && obsidian < takes) missing.push(`obsidian (${obsidian} of ${takes}${takes < OBSIDIAN_WANTED ? ', the rest of the frame stands' : ''})`);
    return missing;
}

// ---- looking and doing ------------------------------------------------------------------------------------------

const counts = (bot) => world.getInventoryCounts(bot);
const wornBy = (bot) => [5, 6, 7, 8, 45].map(slot => bot.inventory.slots[slot]?.name).filter(Boolean);
const usesOf = (item) => (USES[item.name.split('_')[0]] ?? 0) - (item.durabilityUsed ?? 0);
const DUSK = 12500; // of the day's 24000: from about then on monsters come up on the land
/** Night, and no shield and chestplate on: nothing up on the land then. A bot was sent up for wood in the dark, killed, and sent for wood in the dark again. */
export const inTheDark = (bot) => String(bot.game?.dimension ?? '').includes('overworld') && !byDay(bot) && !isArmed(bot);
/** The seconds that are left for something up there. */
export const lightLeft = (bot) => isArmed(bot) ? Infinity : bot.time.timeOfDay > 23500 ? 600 : Math.max(0, (DUSK - bot.time.timeOfDay) / 20);

/** Whether it is only the dark that nothing is left to do for. */
export const waitsForLight = (state) => !!state.dark && nextStep(state).step === 'ready' && nextStep({ ...state, dark: false }).step !== 'ready';

const DRY_NEAR = 24; // blocks to dry land that is walked to in the dark for a shaft
/** From the land at night to where nothing comes: down a closed shaft if it can dig, else walled in on the spot. Returns whether it is under the ground, where the work goes on. */
export async function intoCover(bot, { down = y => sinkShaft(bot, y, () => false), shut = () => skills.digIn(bot), dry = () => dryLand(bot, [...(bot.start_wet_land ?? []), bot.entity.position.floored()], DRY_NEAR)?.at ?? null, walk = at => skills.goToPosition(bot, at.x, at.y, at.z, 1) } = {}) {
    if (isDeep(bot)) return true;
    if (usesToDig(bot) >= 8) await down(Math.floor(bot.entity.position.y) - 10);
    if (bot.interrupt_code || isDeep(bot)) return !bot.interrupt_code;
    // (r4) the shaft filled with water: once more from dry land close by, before it sits out the night. One sat for six minutes beside a river
    let dry_at = null;
    try { if (usesToDig(bot) >= 8) dry_at = dry(); } catch (err) { /* nothing known of the land round it */ }
    if (dry_at) {
        await walk(dry_at);
        if (!bot.interrupt_code && !isDeep(bot)) await down(Math.floor(bot.entity.position.y) - 10);
        if (bot.interrupt_code || isDeep(bot)) return !bot.interrupt_code;
    }
    await shut();
    return false;
}

const SOON = 40; // seconds the furnaces still take: about two legs of a tunnel, one away and one back
const SLOTS_FREE = 4; // (r4) four, not two: one stood at its lava pool with a diamond pickaxe and no room for obsidian, ingots or a table
const JUNK = /_seeds$|^(rotten_flesh|moss_block|moss_carpet|clay_ball|clay|leaf_litter|pointed_dripstone|dripstone_block|raw_copper|redstone|lapis_lazuli|spider_eye|poisonous_potato|rail|glow_lichen|amethyst_shard|calcite|smooth_basalt|sandstone|sand|red_sand|kelp|seagrass|vine|azalea|flowering_azalea|glow_berries|short_grass|fern|bone|gunpowder)$|_sapling$|_tulip$|^(poppy|dandelion|cornflower|azure_bluet|oxeye_daisy|allium)$/;
const isJunk = name => JUNK.test(name) || (name === 'snowball' && !snowballsOn()); // (4.9) snowballs are kept for the crystals
/** What goes to free so many slots, the most useless first: {name: count}. Of stone what the walls take stays, of dirt 32, of gravel what flint takes. */
export function surplus(have, slots) {
    const out = {}, stacks = (count) => Math.ceil(count / 64);
    const drop = (name, keep = 0) => { const gone = Math.max(0, (have[name] ?? 0) - keep), won = stacks(have[name] ?? 0) - stacks(Math.min(keep, have[name] ?? 0)); if (slots > 0 && won > 0) { out[name] = gone; slots -= won; } };
    const kept = ['cobblestone', 'cobbled_deepslate'].reduce((all, name) => all + (have[name] ?? 0), 0);
    // moss and clay are its walls where there is no stone
    for (const name of Object.keys(have).filter(name => isJunk(name))) drop(name, kept < 64 && /^(moss_block|clay|clay_ball)$/.test(name) ? 64 : 0);
    drop('gravel', (have.flint ?? 0) + inArrows(have) < FLINTS - 1 ? GRAVEL : 0); // the flint for the arrows comes out of it too
    if (kept >= 64) for (const name of ['granite', 'diorite', 'andesite', 'tuff']) drop(name);
    drop('dirt', 32);
    for (const name of ['cobblestone', 'cobbled_deepslate']) drop(name, Math.max(64, 64 * Math.floor((BLOCKS_END - (kept - (have[name] ?? 0))) / 64)));
    return out;
}
const crammed = (bot) => (bot.inventory.emptySlotCount?.() ?? SLOTS_FREE) < SLOTS_FREE;
async function tidy(bot) {
    if (!crammed(bot) || bot.interrupt_code) return;
    const free = bot.inventory.emptySlotCount();
    const out = surplus(counts(bot), SLOTS_FREE + 2 - free); // two more, so that it is not done again at once
    if (Object.keys(out).length) await quietly(bot, () => skills.throwAway(bot, out));
    // (r4) throwAway throws nothing where it would come right back, in a closed cell say, and the bag stayed full. Dropped at its feet the junk came
    // back at once: one picked clay, moss and raw copper up again thirty times in two minutes. So it goes into the wall, once for a cell
    if (bot.interrupt_code || bot.inventory.emptySlotCount() > 0) return;
    await junkIntoWall(bot);
}

const JUNK_BLOCKS = /^(moss_block|clay|calcite|dripstone_block|smooth_basalt|sandstone)$/; // junk that stands as a wall
const NO_NICHE = /_ore$|ancient_debris|obsidian|bedrock|spawner|chest|furnace|crafting_table|infested|sculk|_bed$|portal/;
/**
 * Two blocks of the wall in a line from the feet or the head, that can be taken out with rock on every other side of both: nothing is let in.
 * The junk is thrown into the far one and the near one is closed. One block deep does not do: a thing that lies in a cell that is filled is pushed
 * out to the nearest open one, which is the bot's own. Returns {near, far, side: [x, z]}, or null when no side will do.
 */
export function nicheLine(bot) {
    const feet = bot.entity.position.floored(), at = (cell) => bot.blockAt(cell, false);
    const rock = (block) => block?.boundingBox === 'block' && !/^(sand|red_sand|gravel)$/.test(block.name);
    const takes = (block) => rock(block) && block.diggable !== false && !NO_NICHE.test(block.name);
    const SIX = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]];
    for (const up of [0, 1]) for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const near = feet.offset(x, up, z), far = feet.offset(2 * x, up, 2 * z);
        if (!takes(at(near)) || !takes(at(far))) continue;
        // round the near one all but the bot's side and the far one, round the far one all but the near one
        const round = (cell, but) => SIX.filter(([dx, dy, dz]) => !but.some(([bx, bz]) => dy === 0 && dx === bx && dz === bz)).every(([dx, dy, dz]) => rock(at(cell.offset(dx, dy, dz))));
        if (round(near, [[-x, -z], [x, z]]) && round(far, [[-x, -z]])) return { near, far, side: [x, z] };
    }
    return null;
}
/** What of the junk goes into the niche, the most useless first, two heaps at the most, and the junk that closes it: a block of it, or null for a stone. */
export function junkPlan(have) {
    const names = Object.keys(surplus(have, 2)).filter(name => isJunk(name) || name === 'gravel');
    const wall = names.find(name => JUNK_BLOCKS.test(name)) ?? null;
    return { toss: names.slice(0, 2), wall };
}
/**
 * In a closed place with a full bag: one block of the wall is dug out towards solid rock, two heaps of junk are thrown into the hole, and it is
 * closed again, with a junk block where there is one: the stone that came out is worth more. Where no side will do, the junk stays. One try for a cell.
 */
async function junkIntoWall(bot) {
    const here = bot.entity.position.floored().toString();
    if (bot.start_junk_at === here) return false;
    bot.start_junk_at = here;
    const plan = junkPlan(counts(bot)), line = nicheLine(bot);
    if (!line || !plan.toss.length) return false;
    const { near, far, side: [x, z] } = line, open = (cell) => bot.blockAt(cell, false)?.boundingBox !== 'block';
    const liesIn = (cell) => Object.values(bot.entities).filter(e => e.name === 'item' && e.position && e.position.floored().equals(cell)).length;
    let closed = false;
    await quietly(bot, async () => {
        for (const cell of [near, far]) if (!bot.interrupt_code) await skills.breakBlockAt(bot, cell.x, cell.y, cell.z);
        if (bot.interrupt_code || !open(near) || !open(far)) { if (open(near)) await plug(bot, near); return; }
        // from the side of its cell that is away from the hole: the throw is longer, and what falls short lies further from it
        const feet = bot.entity.position.floored();
        try { await bot.lookAt(new Vec3(feet.x + 0.5 - 0.3 * x, bot.entity.position.y + 1.62, feet.z + 0.5 - 0.3 * z), true); bot.setControlState('sneak', true); bot.setControlState('forward', true); await nap(bot, 250); } finally { bot.setControlState('forward', false); bot.setControlState('sneak', false); }
        const aim = far.offset(0.5, 0.4, 0.5);
        for (const name of plan.toss) {
            // one of a junk block stays in hand, to close the hole with
            const stacks = bot.inventory.items().filter(item => item.name === name).sort((a, b) => a.count - b.count);
            for (const stack of stacks) {
                if (bot.interrupt_code) return;
                await bot.lookAt(aim, true);
                try { if (name === plan.wall && stack === stacks.at(-1) && stack.count > 1) await bot.toss(stack.type, null, stack.count - 1); else if (!(name === plan.wall && stack === stacks.at(-1))) await bot.tossStack(stack); } catch (err) { /* it stays then */ }
            }
        }
        // a look at where it came to lie: closed only with nothing in the near cell, or the block would push it back out to the bot
        await nap(bot, 700);
        if (liesIn(near)) await nap(bot, 500); // it may still slide on
        if (bot.interrupt_code || liesIn(near)) return;
        closed = !!(plan.wall && counts(bot)[plan.wall] && await skills.placeBlock(bot, plan.wall, near.x, near.y, near.z).catch(() => false)) && !open(near);
        if (!closed) closed = await plug(bot, near);
    });
    console.log(`getReadyForNether ${bot.username}: bag full in a closed place: ${plan.toss.join(', ')} thrown two blocks into the wall at ${place(far)}, ${closed ? 'closed' : 'left open: something lies in the near one'}, ${bot.inventory.emptySlotCount()} slots free`);
    return true;
}

/** Shut in until it is light, or the time of the call is up. */
async function waitForLight(bot, left) {
    if (isDeep(bot)) await closeIn(bot);
    const done = declareWait(bot, 'daylight', left() + 5000);
    try { while (inTheDark(bot) && left() > 8000 && !bot.interrupt_code) await nap(bot, 500); } finally { done(); }
}

const byDay = (bot) => bot.time.timeOfDay < 12000 || bot.time.timeOfDay > 23500;

/** The meals there are, with the meat that is raw or in the furnaces. */
function foodOf(bot, have) {
    const cooking = furnacesAtWork(bot).filter(job => job.output.startsWith('cooked_') && job.state !== 'gone').reduce((all, job) => all + job.count, 0);
    return sum(have, RAW_FOOD) + mealsIn(have) + cooking;
}

const isFed = (bot, have) => foodOf(bot, have) >= FOOD_WANTED;

const RAIDERS = /^(pillager|vindicator|evoker|ravager)$/, RAIDERS_FAR = 40; // their bolts carry far, they come in groups, and a camp of them stays where it is

/** Notes where raiders were seen. Bots that walked to the animals beside a camp were shot, one after the other. */
function noteRaiders(bot) {
    const camps = bot.start_raiders ??= [];
    for (const e of Object.values(bot.entities)) if (RAIDERS.test(e.name ?? '') && e.position && knowsMob(bot, e) && !camps.some(at => at.distanceTo(e.position) < 8)) camps.push(e.position.clone());
}

/** The place nearest to a cell where raiders were seen, when that is too near. */
export function raidersBy(bot, cell, range = RAIDERS_FAR) {
    const near = (bot.start_raiders ?? []).filter(at => at.distanceTo(cell) < range).sort((a, b) => a.distanceTo(cell) - b.distanceTo(cell))[0];
    return near ?? null;
}

/** On the surface with raiders near: away from them, first straight, then to a side. Returns whether it is far enough. */
async function leaveRaiders(bot) {
    const at = raidersBy(bot, bot.entity.position);
    if (!at) return true;
    const me = bot.entity.position.clone(), out = Math.atan2(me.z - at.z, me.x - at.x), far = RAIDERS_FAR + 8 - at.distanceTo(me);
    for (const turn of [0, 1, -1, 2, -2]) {
        const angle = out + turn * Math.PI / 5, x = Math.floor(me.x + Math.cos(angle) * far), z = Math.floor(me.z + Math.sin(angle) * far), y = groundAt(bot, x, z);
        if (bot.interrupt_code) return false;
        if (y === null || raidersBy(bot, new Vec3(x, y, z))) continue;
        await skills.goToPosition(bot, x, y, z, 4);
        if (!raidersBy(bot, bot.entity.position)) return true;
    }
    return false;
}

/** Notes the animals it knows of and where, for later: what it walked past while it cut wood is worth going back for. */
export function notePrey(bot) {
    const seen = bot.start_prey ??= new Map(), now = Date.now();
    noteRaiders(bot);
    for (const e of Object.values(bot.entities)) if (ANIMALS.includes(e.name) && e.position.distanceTo(bot.entity.position) < FAR && knowsMob(bot, e)) seen.set(e.id, { at: now, place: e.position.clone() });
    for (const [id, { at }] of seen) if (now - at > PREY_MS || !bot.entities[id]) seen.delete(id);
}

/** Where an animal is as far as the bot knows: where it is while it is seen or heard, else where it was then. null: not known. */
export const preyPlace = (bot, e) => knowsMob(bot, e) ? e.position : bot.start_prey?.get(e.id)?.place ?? null;

/** How far an animal counts as being, as a share of the way to it. */
export const preyWeight = (name, { wool, plumes }) => name === 'sheep' && !wool ? 0.6 : name === 'chicken' && plumes ? 0.5 : 1;

/** (r4, 4.7b) Whether an animal worth going for is known of by day: seen (a clear line from its eyes, or one a moment ago) or heard, see knowsMob,
 *  or noted so in the last two minutes; within FAR (80) blocks under FOOD_LEAST meals, FOOD_NEAR (60) from there to FOOD_WANTED. */
export const preySeen = (bot) => byDay(bot) && prey(bot, counts(bot)).length > 0;

/** The animals worth going for: sheep until there is wool for a bed, others until there is food. The nearest first. */
function prey(bot, have) {
    const wool = woolForBeds(have) >= 3 || bot.start_run?.skip.has('bed'), enough = (wool && bot.start_run?.skip.has('bed')) || woolForBeds(have) >= WOOL_WANTED || (wool && (bot.start_wool_ms ?? 0) >= WOOL_MS);
    const fed = isFed(bot, have);
    const some = foodOf(bot, have) >= FOOD_LEAST;
    const me = bot.entity.position;
    const place = e => preyPlace(bot, e);
    const beside = mealsIn(have) > 0 && !bot.start_run?.foraging && !!portalNear(bot); // no way for them from a lit portal
    const plumes = !beside && byDay(bot) && (have.feather ?? 0) + inArrows(have) < FEATHERS; // a chicken close by, for the arrows, also when there is food
    const weight = (e) => preyWeight(e.name, { wool, plumes });
    return Object.values(bot.entities).filter(e => ANIMALS.includes(e.name) && place(e) && mc.isHuntable(e) && (e.name === 'sheep' ? !enough || !fed : !fed || (plumes && e.name === 'chicken')) &&
        place(e).distanceTo(me) < (e.name === 'chicken' && fed ? FEATHER_NEAR : e.name === 'sheep' && wool && fed ? WOOL_NEAR : some && (e.name !== 'sheep' || wool) ? FOOD_NEAR : FAR) && Math.abs(place(e).y - me.y) < (beside ? PORTAL_LEVEL : 30) && (!beside || place(e).distanceTo(me) < PORTAL_REACH) && !bot.start_skipped?.has(e.id) && !raidersBy(bot, place(e)))
        // a sheep brings both, so it is worth a longer walk while both are missing
        // (r4) and a chicken counts double while feathers are missing: it is a meal as any other, and one arrow of four
        .sort((a, b) => place(a).distanceTo(me) * weight(a) - place(b).distanceTo(me) * weight(b));
}

// so far from its portal it digs for blocks, from so far off it goes back to it by itself, and so far off it still counts on it: two minutes
// of walking, which is less than a second portal takes, with the lava to be found for it
const DOOR_FAR = 30, DOOR_BACK = 40, DOOR_KNOWN = 512;
/**
 * A cell of a lit portal that stands within 48 blocks, or of the one it saw last while that is not too far and not known to be gone. Or null.
 * One dug 50 blocks away from its own for the blocks to take along, held it for gone, and went for diamonds and obsidian for a second.
 */
export function portalNear(bot, find = findSeenBlocks) {
    const seen = find(bot, { matching: bot.registry.blocksByName.nether_portal.id, maxDistance: 48, count: 1 })[0], me = bot.entity.position, dimension = bot.game?.dimension;
    if (seen) {
        if (!bot.start_door?.at.equals(seen) || bot.start_door.dimension !== dimension) bot.start_door = { at: seen, from: me.floored(), dimension };
        return seen;
    }
    const door = bot.start_door;
    if (!door || door.dimension !== dimension || door.at.distanceTo(me) > DOOR_KNOWN) return null;
    const block = bot.blockAt(door.at);
    return !block || block.name === 'nether_portal' ? door.at : null;
}

/** How far the nearest coal is that lies dry, or null. */
const SHALLOW = 6, FURTHER_DOWN = 12; // blocks under the ground there, and under the bot: what lies deeper is come to by a cave

/** From the surface: which ore is near enough to the ground to be dug from there. A bot walked thirty blocks down through a cave for coal and was shot. */
export function shallowOre(bot) {
    const ground = new Map(), me = bot.entity.position;
    return (cell) => {
        const key = `${cell.x},${cell.z}`;
        if (!ground.has(key)) ground.set(key, groundAt(bot, cell.x, cell.z));
        const top = ground.get(key);
        return top !== null && cell.y >= top - 1 - SHALLOW && cell.y >= me.y - FURTHER_DOWN;
    };
}

/** Whether ore is to be dug from the surface now: not with open ways, and not under the ground. */
const fromAbove = (bot) => !isDeep(bot) && !goesOpen(bot) && String(bot.game?.dimension ?? '').includes('overworld');

/** Under the ground with too few blocks for a closed way: out of the rock round it first. */
async function stockUp(bot, max_seconds) {
    if (!isDeep(bot) || hasLeg(bot) || (goesOpen(bot) && canSeal(bot)) || max_seconds < 5 || usesToDig(bot) < 8) return;
    if (!canSeal(bot) && (!goesOpen(bot) || crowdNear(bot))) await closeIn(bot);
    if (bot.interrupt_code) return;
    const until = Date.now() + Math.min(40, max_seconds) * 1000;
    await ballsToClay(bot);
    if (hasLeg(bot) || bot.interrupt_code) return;
    await stoneRound(bot, LEG_BLOCKS + 8, until, { walls: true }); // what it built up against a cave stays
    if (!canSeal(bot) && !goesOpen(bot) && !bot.interrupt_code) await firstStones(bot, until);
}

/** Four balls of clay are a block to wall with, made by hand. One hung in a lush cave for good with 232 of them and 39 blocks of moss. */
export async function ballsToClay(bot, make = num => craft(bot, 'clay', num)) {
    const num = Math.floor((counts(bot).clay_ball ?? 0) / 4);
    if (num) await make(num);
}

const TAKES = /^(cobblestone|cobbled_deepslate|stone|deepslate|andesite|diorite|granite|tuff|dirt|moss_block|clay|(red_)?sandstone)$/, LOOSE = /sand$|gravel$|_powder$/;
const SIX = [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];

/** One step to a cell beside it, both its blocks open. */
async function stepInto(bot, cell) {
    const there = () => bot.entity.position.distanceTo(cell.offset(0.5, 0, 0.5)) < 0.25;
    try {
        for (const end = Date.now() + 2500; !there() && Date.now() < end && !bot.interrupt_code;) {
            await bot.lookAt(cell.offset(0.5, 1.6, 0.5), true);
            bot.setControlState('forward', true);
            await nap(bot, 50);
        }
    } finally { bot.setControlState('forward', false); }
    return bot.entity.position.floored().equals(cell);
}

/**
 * In a cell of its own stones with none in the pack, and a hollow under the floor: sideways into the rock, a block at a time, where nothing
 * else opens, and stone out of that. Where every side is open it takes its own walls along and shuts itself in again a block further.
 * Two bots stood in such cells for good: iron, coal and stone all began with a shaft that could not be dug there.
 */
export async function firstStones(bot, until, { dig = cell => skills.breakBlockAt(bot, cell.x, cell.y, cell.z), gather = () => skills.pickupNearbyItems(bot), step = cell => stepInto(bot, cell), round = () => stoneRound(bot, LEG_BLOCKS + 8, until, { walls: true }), enough = () => hasLeg(bot) } = {}) {
    const at = (cell) => bot.blockAt(cell), solid = (cell) => at(cell)?.boundingBox === 'block', beside = (cell) => SIX.map(([x, y, z]) => cell.offset(x, y, z));
    const dry = (cell) => beside(cell).every(next => !/water|lava/.test(at(next)?.name ?? '')), takes = (cell) => TAKES.test(at(cell)?.name ?? '') && dry(cell);
    const been = [];
    const shut = async () => {
        if (await closeIn(bot) || bot.interrupt_code) return;
        // in the open there is nothing to put the lid against: a block on the wall first
        const feet = bot.entity.position.floored();
        for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (!solid(feet.offset(0, 2, 0)) && !bot.interrupt_code && await plug(bot, feet.offset(x, 2, z))) await plug(bot, feet.offset(0, 2, 0));
        await closeIn(bot);
    };
    for (let i = 0; i < 6 && !enough() && Date.now() < until && !bot.interrupt_code; i++) {
        const feet = bot.entity.position.floored(), own = [feet, feet.offset(0, 1, 0)];
        been.push(feet);
        const ways = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => {
            const cells = [feet.offset(x, 1, z), feet.offset(x, 0, z)], inside = [...own, ...cells].map(String);
            const open = new Set(cells.flatMap(beside).filter(next => !inside.includes(String(next)) && !solid(next)).map(String)).size;
            return { cells, open, floor: solid(feet.offset(x, -1, z)), hollow: !solid(feet.offset(x, -2, z)) };
        }).filter(({ cells: [head, foot], floor, open }) => !been.some(old => old.equals(foot)) && [head, foot].every(cell => solid(cell) ? takes(cell) : dry(cell) && /air$/.test(at(cell)?.name ?? ''))
            && (floor || (open === 1 && fillersOf(bot) && dry(foot.offset(0, -1, 0)))) && !/magma|campfire|cactus|water|lava/.test(at(foot.offset(0, -1, 0))?.name ?? '') && !LOOSE.test(at(head.offset(0, 1, 0))?.name ?? ''))
            .sort((a, b) => b.floor - a.floor || a.open - b.open || a.hollow - b.hollow);
        const way = ways[0];
        if (!way || (way.open && enemyNear(bot, 10))) break;
        if (way.open) {
            const walls = own.flatMap(beside).filter(cell => cell.y >= feet.y && !way.cells.some(next => next.equals(cell)) && takes(cell) && !LOOSE.test(at(cell.offset(0, 1, 0))?.name ?? ''));
            // it must do to shut itself in again there, the two sides it came from with it. The lid alone may be missing
            if (fillersOf(bot) + walls.length + way.cells.filter(solid).length < way.open + 1) break;
            for (const cell of walls) if (!bot.interrupt_code) await dig(cell);
        }
        for (const cell of way.cells) if (solid(cell) && !bot.interrupt_code) await dig(cell);
        if (bot.interrupt_code) return false;
        await nap(bot, 300);
        await gather();
        // rock on all sides but no floor: a block there first. Out in the open there is nothing to hold the walls, and it stays in its cell
        const floor = way.cells[1].offset(0, -1, 0), stands = solid(floor) || (!bot.interrupt_code && await plug(bot, floor));
        const went = stands && !bot.interrupt_code && await step(way.cells[1]);
        if (way.open && !bot.interrupt_code) await shut();
        if (!went) break;
        await round();
    }
    if (!bot.interrupt_code && fillersOf(bot)) await shut();
    return canSeal(bot);
}

/**
 * Takes up the furnaces it had put down that are within reach and empty, also out of the wall of its cell, which is shut again where it was
 * open behind. `full`: those at work too, for when they are what it is walled in by. No tunnel goes through a furnace, and a bot with
 * one on every side stood in its cell for good.
 */
export async function takeUpOvens(bot, { full = false, take = at => takeUpFurnace(bot, at), shut = cell => plug(bot, cell) } = {}) {
    let taken = 0;
    const holes = new Set(); // where one stood that was taken up now: shut behind, or rock
    const me = bot.entity.position.floored(), busy = (at) => atWork(bot).some(job => at.equals(new Vec3(job.x, job.y, job.z)));
    for (const [key, at] of [...bot.own_furnaces ?? []].sort(([, a], [, b]) => a.distanceTo(me) - b.distanceTo(me))) {
        if (bot.interrupt_code) break;
        if (at.distanceTo(bot.entity.position) > 4 || !bot.blockAt(at)) continue;
        if (bot.blockAt(at).name !== 'furnace') { bot.own_furnaces.delete(key); continue; }
        if (busy(at) && !full) continue;
        const next = SIX.map(([x, y, z]) => at.offset(x, y, z)).filter(cell => !cell.equals(me) && !cell.equals(me.offset(0, 1, 0)) && !holes.has(cell.toString()));
        if (next.some(cell => /water|lava/.test(bot.blockAt(cell)?.name ?? ''))) continue;
        const open = isDeep(bot) && next.some(cell => bot.blockAt(cell)?.boundingBox !== 'block');
        if (open && !fillersOf(bot) && !full) continue;
        const was_busy = busy(at);
        if (!await take(at) && bot.blockAt(at)?.name === 'furnace') continue;
        bot.own_furnaces.delete(key);
        holes.add(key);
        taken++;
        if (was_busy) { forgetFurnace(bot, at); await skills.pickupNearbyItems(bot); } // what was in it lies there
        if (open && !bot.interrupt_code) await shut(at);
    }
    return taken;
}

/** Whether something no tunnel goes through stands on every side of it, a furnace of its own among it. */
export function walledByOvens(bot) {
    const me = bot.entity.position.floored(), cells = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => [me.offset(x, 0, z), me.offset(x, 1, z)]);
    return cells.every(side => side.some(cell => /furnace|smoker|crafting_table|chest|barrel/.test(bot.blockAt(cell)?.name ?? ''))) && cells.flat().some(cell => bot.own_furnaces?.has(cell.toString()));
}

function coalNear(bot) {
    const cells = findSeenBlocks(bot, { matching: ['coal_ore', 'deepslate_coal_ore'].map(name => bot.registry.blocksByName[name].id), maxDistance: COAL_NEAR, count: 60 });
    if (!cells.length) return null;
    const wet = wetCells(bot), shallow = fromAbove(bot) ? shallowOre(bot) : () => true, cell = cells.find(cell => !wet(cell) && !nearBadAir(bot, cell) && shallow(cell));
    return cell ? cell.distanceTo(bot.entity.position) : null;
}

/**
 * Whether it is under the ground for good. Before the first iron the hole for the first stone does not count: taken for the deep, wood for
 * the furnaces and food were left out, and three bots had none of either to the end. A lid over that hole makes no deep of it either: one had
 * sheep by its first trees, stood in it with rock over its head, and went on down with no meal at all.
 */
export function underWay(bot, have, jobs = []) {
    if (!bot.entity.position.floored) return false;
    const begun = (have.raw_iron ?? 0) + (have.iron_ingot ?? 0) + match(have, IRON_PICK) > 0 || jobs.some(job => /iron_ingot/.test(job.output));
    return begun ? isDeep(bot) : hasRoof(bot, bot.entity.position.floored()) && !(bot.start_land - bot.entity.position.y <= HOLE);
}

const HOLE = 20; // blocks under the land that the hole for the first stone goes down: twelve, and what a slope adds
/** Notes how high the land is on which it stood last. */
export const noteLand = (bot) => { if (!isDeep(bot)) bot.start_land = bot.entity.position.y; };
/** How far under that land it stands now. */
export const belowLand = (bot) => Math.max(0, (bot.start_land ?? bot.entity.position.y) - bot.entity.position.y) || 0;

const atWork = (bot) => furnacesAtWork(bot).filter(job => job.dimension === bot.game.dimension && job.state !== 'gone' && !bot.lost_furnaces?.has(new Vec3(job.x, job.y, job.z).toString()));

/** Furnaces that cost the bot its air are given up with what is in them: water had come over them, and one dived for its iron 37 times. */
export function loseFurnaces(bot) {
    const jobs = atWork(bot).map(job => new Vec3(job.x, job.y, job.z)).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
    for (const [i, at] of jobs.entries()) if (!i || at.distanceTo(bot.entity.position) < BAD_AIR) (bot.lost_furnaces ??= new Set()).add(at.toString());
    if (jobs.length) bot.start_stove = null;
}

export function lookAtSelf(bot, given_up = new Set()) {
    const have = counts(bot);
    const jobs = atWork(bot);
    const pieces = (test) => jobs.filter(job => test.test(job.output)).reduce((all, job) => all + job.count, 0);
    const nearest = prey(bot, have)[0], door = portalNear(bot);
    const ore = findSeenBlocks(bot, { matching: GOLD_ORES.map(name => bot.registry.blocksByName[name].id), maxDistance: GOLD_NEAR, count: 1 })[0];
    return {
        arm_first: !!bot.open_when_armed, have, worn: wornBy(bot), given_up, dark: inTheDark(bot), water_known: waterPlaces(bot).length > 0, water_near: !!bot.water_first && waterPlaces(bot).some(at => waterCost(bot, at) <= WATER_NEAR), day: byDay(bot), health: bot.health ?? 20, portal: !!door, door_off: door ? door.distanceTo(bot.entity.position) : 0, shallow: isDeep(bot) && bot.start_land - bot.entity.position.y <= HOLE, deep: underWay(bot, have, jobs), hole: isDeep(bot) && !underWay(bot, have, jobs),
        uses: bot.inventory.items().filter(item => /^(stone|iron|diamond|netherite)_pickaxe$/.test(item.name)).reduce((all, item) => all + Math.max(0, usesOf(item)), 0),
        dig_uses: usesToDig(bot), stone_uses: stoneUses(bot),
        diamond_digs: bot.diamond_digs === true, diamond_uses: Math.max(0, ...bot.inventory.items().filter(item => /^(diamond|netherite)_pickaxe$/.test(item.name)).map(item => usesOf(item))),
        pick_uses: bot.inventory.items().filter(item => IRON_PICK.test(item.name)).reduce((all, item) => all + Math.max(0, usesOf(item)), 0),
        smelting: { iron: pieces(/^iron_ingot$/), food: pieces(/^cooked_/), gold: pieces(/^gold_ingot$/), secs: Math.max(0, ...jobs.map(job => job.ticks)) / 20, ready: jobs.length > 0 && jobs.every(job => ['ready', 'out'].includes(job.state)) },
        gold: ore ? ore.distanceTo(bot.entity.position) : null, coal: coalNear(bot),
        animals: nearest ? preyPlace(bot, nearest).distanceTo(bot.entity.position) : null,
    };
}

/** Runs a skill and takes back what it logged: this command says in a line for each step what came of it. */
async function quietly(bot, run) {
    const before = bot.output;
    try { await run(); } finally {
        const said = bot.output.substring(before.length).trim();
        bot.output = before;
        bot.start_said = said;
    }
}

const craft = (bot, name, num = 1) => skills.craftRecipe(bot, name, num);

/** Planks from the logs in hand until there are `wanted`. Only of one wood: recipes do not take a mix. */
async function planks(bot, wanted) {
    for (const log of LOGS) {
        const have = counts(bot), wood = log.replace(/_log$/, '_planks');
        if (have[log] && match(have, /_planks$/) < wanted) await craft(bot, wood, Math.min(have[log], Math.ceil((wanted - (have[wood] ?? 0)) / 4)));
    }
}

/** Whether there is stone for a sword beside what the pickaxes take: both are there, or three pieces are left over for the next. */
/** (r4, 4.7b) Whether there is stone to make a pickaxe or a sword of: else the table stays in the pack. */
export const toolsToMake = (have) => (have.cobblestone ?? 0) >= 3 || swordFrom(have.cobblestone ?? 0, have.stone_pickaxe ?? 0);

export const swordFrom = (cobble, picks) => cobble >= (picks >= 2 ? 2 : picks ? 5 : Infinity);

async function sticks(bot, wanted) {
    const lacks = wanted - (counts(bot).stick ?? 0);
    if (lacks <= 0) return;
    await planks(bot, 2 * Math.ceil(lacks / 4));
    // with less wood than for all of them, as many as there is wood for
    const times = Math.min(Math.ceil(lacks / 4), Math.floor(match(counts(bot), /_planks$/) / 2));
    if (times > 0) await craft(bot, 'stick', times);
}

/** What else can be made while the table stands there: one had wool and planks for its bed for twenty minutes, and then no planks. */
async function alsoAtTable(bot) {
    if (bot.interrupt_code) return;
    const wool = bot.start_run?.skip.has('bed') ? null : bedFrom(lookAtSelf(bot));
    if (wool) { await planks(bot, 3); await craft(bot, wool.replace('_wool', '_bed')); }
    if (bot.interrupt_code) return;
    const state = lookAtSelf(bot), times = arrowsFrom(state);
    if (times > 0) { await sticks(bot, handlesNeeded(state) + times); await craft(bot, 'arrow', times); }
    // (r4) and the bow, of three string
    const have = counts(bot);
    if (bot.start_run?.end_kit !== false && (have.string ?? 0) >= BOW_STRING && !have.bow && !bot.interrupt_code) { await sticks(bot, handlesNeeded(lookAtSelf(bot)) + 3); await craft(bot, 'bow'); }
}

/** Puts the table down once for all that is made at it, and takes it along again. One that stands about, left by a
 *  call that was cut short, is used and taken along too. */
async function atTable(bot, make) {
    await tidy(bot); // what is made needs a slot, and so does the table when it is taken up
    let stands = world.getNearestBlock(bot, 'crafting_table', 16)?.position ?? null;
    if (stands && stands.distanceTo(bot.entity.position) > 3.5) {
        if (!counts(bot).crafting_table) await skills.goToPosition(bot, stands.x, stands.y, stands.z, 2);
        if (stands.distanceTo(bot.entity.position) > 4) stands = null;
    }
    if (bot.interrupt_code) return;
    if (!stands) {
        if (!counts(bot).crafting_table) { await planks(bot, 4); await craft(bot, 'crafting_table'); }
        stands = (await setBlockNear(bot, 'crafting_table', { close: isDeep(bot) }))?.block.position ?? null;
        bot.start_table = stands;
    }
    try {
        await make();
        await alsoAtTable(bot);
    } finally {
        // (r4, 4.7b) and one that fell where it was not taken at once is gone for once more
        if (stands && !bot.interrupt_code && !await takeUpBlock(bot, stands, 'crafting_table') && !counts(bot).crafting_table && !bot.interrupt_code) await skills.pickupNearbyItems(bot);
        if (counts(bot).crafting_table) bot.start_table = null;
    }
}

/** A source of water within reach, when the only bucket of it was poured out: to put a fire out, mostly. */
export function waterAtHand(bot, find = findSeenBlocks) {
    const have = counts(bot);
    if (have.water_bucket || !have.bucket) return null;
    return find(bot, { matching: bot.registry.blocksByName.water.id, maxDistance: 5, count: 20 }).find(cell => bot.blockAt(cell)?.metadata === 0) ?? null;
}

/** A table that was left standing when the bot was cut beside it is fetched, as long as it is near: there may be no wood for another. */
async function fetchTable(bot) {
    const at = bot.start_table;
    if (bot.blockAt(at)?.name !== 'crafting_table' || at.distanceTo(bot.entity.position) > 24) { bot.start_table = null; return; }
    bot.start_table = null; // tried once
    if (at.distanceTo(bot.entity.position) > 3.5) await goClosed(bot, at, 2);
    if (!bot.interrupt_code && at.distanceTo(bot.entity.position) < 5) await takeUpBlock(bot, at, 'crafting_table');
    if (bot.interrupt_code) bot.start_table = at;
}

/** Out of the water, onto the nearest ground with none beside it. */
async function getDry(bot) {
    const liquid = (block) => !block || skills.isWaterBlock(block) || block.name === 'lava';
    const at = (cell) => bot.blockAt(cell, false);
    const here = bot.entity.position.floored();
    if (![here, here.offset(0, 1, 0)].some(cell => liquid(at(cell))) || bot.interrupt_code) return;
    let best = null, nearest = Infinity;
    for (let x = -24; x <= 24; x++) for (let z = -24; z <= 24; z++) for (let y = -4; y <= 10; y++) {
        const way = Math.hypot(x, 2 * y, z), cell = here.offset(x, y, z);
        if (way >= nearest) continue;
        const floor = at(cell.offset(0, -1, 0));
        if (floor?.boundingBox !== 'block' || /leaves|log$/.test(floor.name)) continue;
        if (way > 5 && !isKnown(bot, cell.offset(0, -1, 0))) continue; // (r4) ground it has seen, or within a step or two
        if ([0, 1].some(up => { const block = at(cell.offset(0, up, 0)); return liquid(block) || block.boundingBox === 'block'; })) continue;
        if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => [-1, 0, 1].some(dy => liquid(at(cell.offset(dx, dy, dz)))))) continue;
        best = cell;
        nearest = way;
    }
    if (best) await skills.goToPosition(bot, best.x + 0.5, best.y, best.z + 0.5, 0);
    if (!bot.interrupt_code && liquid(at(bot.entity.position.floored()))) await skills.swimToShore(bot);
    if (!bot.interrupt_code && inWater(bot) && isDeep(bot)) await outOfWater(bot);
}

/** Out in the open: goes to dry land near by, to dig down there. By the shore a shaft or tunnel fills with water. */
async function toDryLand(bot, left) {
    bot.start_wet_land ??= [];
    for (let tries = 0; tries < 3 && !bot.interrupt_code && left() > 20000; tries++) {
        if (isDeep(bot)) return true;
        const best = dryLand(bot, bot.start_wet_land);
        if (!best) { if (!await lookFurther(bot, left)) return false; continue; }
        if (best.at.distanceTo(bot.entity.position) > 2) await skills.goToPosition(bot, best.at.x, best.at.y, best.at.z, 1);
        if (best.at.distanceTo(bot.entity.position) < 4) return true;
        bot.start_wet_land.push(best.at);
    }
    return false;
}

/** Waits until the land around is there: in the first seconds after joining or a respawn there is none, and "no trees" means nothing. */
async function landLoaded(bot, most_ms = 15000) {
    const until = Date.now() + most_ms;
    const there = () => [[90, 0], [-90, 0], [0, 90], [0, -90], [64, 64], [-64, 64], [64, -64], [-64, -64]]
        .every(([x, z]) => bot.blockAt(bot.entity.position.offset(x, 0, z), false) !== null);
    while (!there() && Date.now() < until && !bot.interrupt_code) await new Promise(resolve => setTimeout(resolve, 250));
    return there();
}

/**
 * (r4, 4.7) The eighths of a turn from `heading` in the order they are tried: the one that leads furthest from where the looking began
 * (`origin`) first, the way back last. At the origin itself it is straight on, then to the sides, as it was. One looked four minutes back and
 * forth round its start and found three chickens: a direction that failed turned it by an eighth each time, and half a turn was kept for good.
 */
export function lookTurns(heading, from, origin, far = 90, bad = new Set()) {
    const eighth = (turn) => (((heading + turn) % 8) + 8) % 8, all = [0, 1, -1, 2, -2, 3, -3, 4];
    // directions that gave no way from this spot come last, whatever they would gain
    const turns = [...all.filter(turn => !bad.has(eighth(turn))), ...all.filter(turn => bad.has(eighth(turn)))];
    if (!origin) return turns;
    const gain = (turn) => Math.round(Math.hypot(from.x + Math.cos((heading + turn) * Math.PI / 4) * far - origin.x, from.z + Math.sin((heading + turn) * Math.PI / 4) * far - origin.z));
    return turns.map((turn, i) => ({ turn, i, gain: gain(turn) })).sort((a, b) => bad.has(eighth(a.turn)) - bad.has(eighth(b.turn)) || b.gain - a.gain || a.i - b.i).map(({ turn }) => turn);
}

export const LOOK_MOVED = 20;   // blocks a look leads on to count as new land in the log, whatever the heading
export const TOOLS_ON = 100;    // blocks on to new land before "tools" that brought nothing on the land is tried again
export const LOOK_FAR = 60;     // (r4, 4.7d) blocks on the heading that a look walks to
export const LOOK_GAIN = 8;     // blocks further along the heading that a walk must get it, or that heading has failed from the spot
export const LOOK_MS = 20000;   // that one walk of a look takes at the most
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const LOOK_TURNS = [[0], [1, -1], [2, -2], [3, -3], [4]].flat();

/**
 * (r4, 4.7d) The heading of the next walk of a look, in eighths of a turn: the one the run keeps (`base`), and where walking it has failed
 * from this spot (`failed`, the eighths) 45 degrees to a side, then 90. More than 90 degrees back only when all five of those have failed.
 * Nothing else decides it: no ground it has seen, no water, no drop, no list of places. Seen from a hilltop every direction was a "drop", and
 * in a forest no ground was seen at all: one stood still twice over what it saw.
 * @returns {{turn: number, heading: number}|null} null: all eight have failed from here.
 */
export function lookHeading(base = 0, failed = new Set()) {
    const eighth = (turn) => (((base + turn) % 8) + 8) % 8;
    const turn = LOOK_TURNS.find(turn => !failed.has(eighth(turn)));
    return turn === undefined ? null : { turn, heading: eighth(turn) };
}

/** (r4, 4.7d) Blocks a walk got it further along a heading: what lies to the side or behind does not count. */
export const lookProgress = (from, to, heading) => (to.x - from.x) * Math.cos(heading * Math.PI / 4) + (to.z - from.z) * Math.sin(heading * Math.PI / 4);

/** (r4, 4.7d) All eight headings have failed from this spot: standing still is no result. What failed is forgotten, and it begins again with
 *  the heading that got it furthest (`spot.gain`, blocks by eighth). */
export function lookAgain(spot) {
    const best = [...(spot.gain ?? [])].sort((p, q) => q[1] - p[1])[0];
    spot.base = best ? best[0] : spot.base ?? 0;
    spot.dirs = new Set();
    return spot.base;
}

/** (r4, 4.7b) The heading is changed by a quarter turn and what failed from here is forgotten: nine looks in one place brought nothing. Before,
 *  that opened the way down with no food. */
export function turnAbout(bot) {
    bot.start_heading = ((((bot.start_heading ?? 0) + 2) % 8) + 8) % 8;
    bot.start_look_bad = null;
    return bot.start_heading;
}

/** (r4, 4.7b) How often a step has brought nothing, after one more: more than MOST_TIMES of it in one call count as nine, which leaves it out in
 *  that place. Not the food steps while food comes first: there a call holds more than twelve looks, and each is counted as the one it is. */
export const failedTimes = ({ step, had = 0, times = 0, food_first = false }) =>
    times > MOST_TIMES && !(food_first && ['look', 'animals'].includes(step)) ? 9 : had + (step === 'gold' ? 6 : 1);

/** Walks LOOK_FAR blocks on over land to see what is there, on the heading the run keeps (bot.start_heading): see lookHeading.
 *  The ordinary pathfinder walks to near the place on that line, for LOOK_MS at the most. A walk that got it less than LOOK_GAIN blocks
 *  further along the heading has failed, and only that turns the heading. At most three are tried in one go.
 *  Returns true when it got on, false when there is no way, null when there is too little time left to say. */
async function lookFurther(bot, left = () => Infinity, found = () => false, { spiral = false } = {}) {
    await landLoaded(bot);
    // (r4) on the spiral the first heading is any of the four, not east every time
    if (spiral) bot.start_heading ??= 2 * Math.floor(Math.random() * 4);
    bot.start_look_ok = false;
    const from = bot.entity.position.clone();
    // what failed from this spot is kept until it is 25 blocks on
    if (!bot.start_look_bad || bot.start_look_bad.at.distanceTo(from) > 25) bot.start_look_bad = { at: from.clone(), dirs: new Set() };
    const spot = bot.start_look_bad;
    spot.base ??= bot.start_heading ?? 0;
    spot.gain ??= new Map();
    for (let tries = 0, again = false; tries < 3; tries++) {
        let next = lookHeading(spot.base, spot.dirs);
        if (!next) {
            if (again) break;
            again = true;
            next = { turn: 0, heading: lookAgain(spot) };
            console.log(`getReadyForNether ${bot.username}: every heading failed at ${from.floored()}: again, with the one that got it furthest, ${next.heading * 45} degrees`);
        }
        if (left() < 30000) return null;
        if (next.heading !== (bot.start_heading ?? 0)) console.log(`getReadyForNether ${bot.username}: the heading turns to ${next.heading * 45} degrees at ${from.floored()}: the walk on the one before failed`);
        bot.start_heading = next.heading;
        const angle = next.heading * Math.PI / 4, x = Math.floor(from.x + Math.cos(angle) * LOOK_FAR), z = Math.floor(from.z + Math.sin(angle) * LOOK_FAR);
        const stop = setTimeout(() => { try { bot.pathfinder?.setGoal?.(null); } catch { /* between two worlds */ } }, LOOK_MS);
        try { await skills.goToGoal(bot, new pf.goals.GoalNearXZ(x, z, 4)); } catch (err) { /* no way, or a part of one: what counts is how far it got */ } finally { clearTimeout(stop); }
        const went = lookProgress(from, bot.entity.position, next.heading);
        spot.gain.set(next.heading, Math.max(spot.gain.get(next.heading) ?? 0, went));
        if (went >= LOOK_GAIN || bot.interrupt_code || found()) { bot.start_look_ok = went >= LOOK_GAIN; if (spiral && went >= LOOK_GAIN) spiralOn(bot, next.heading); return true; }
        spot.dirs.add(next.heading);
    }
    skills.log(bot, 'No land to walk to in any direction.');
    return false;
}

/** (r4) The heading kept for the next look after a walk on `heading` got on: on along the widening square spiral (bot.start_food_spiral), from
 *  where the last walk ended. A heading turned where a walk failed is taken as that walk of the spiral. */
export function spiralOn(bot, heading) {
    const s = bot.start_food_spiral ??= { first: heading, n: 0 };
    s.first = (((heading - spiralHeading(0, s.n)) % 8) + 8) % 8;
    s.n++;
    return bot.start_heading = spiralHeading(s.first, s.n);
}

export const TREE_SEEN = 256;   // (r4) blocks: a tree seen that far, beyond the 128 that logs are fetched from, still shows the way
export const TREE_NEAR = 32;    // tree blocks this near one that was walked to are of the same trees: they brought nothing
const logIds = (bot) => LOGS.map(name => bot.registry.blocksByName[name]?.id).filter(id => id !== undefined);
/** (r4) Logs in sight within `far` blocks, nearest first. */
export const logsSeen = (bot, far = 128, count = 1, find = findSeenBlocks) => find(bot, { matching: logIds(bot), maxDistance: far, count });

/** (r4) The nearest tree block it has seen, a log or leaves, away from those already walked to (`shun`): null when there is none. */
export function treeSeen(bot, shun = [], find = findSeenBlocks) {
    if (!bot.registry?.blocksArray) return null;
    const ids = bot.registry.blocksArray.filter(block => /_(log|leaves)$/.test(block.name)).map(block => block.id);
    const me = bot.entity.position;
    return find(bot, { matching: ids, maxDistance: TREE_SEEN, count: 400 }).find(cell => flat(cell, me) > TREE_NEAR / 2 && !shun.some(at => flat(at, cell) < TREE_NEAR)) ?? null;
}

/** (r4) The heading of walk `n` of the wood spiral, in eighths of a turn from `first`: a quarter turn after each leg, and the legs 1, 1, 2, 2,
 *  3, 3... walks of LOOK_FAR long. Five walks see all four sides. One heading kept east led a bot on and on away from the only wood there was. */
export function spiralHeading(first, n) {
    let leg = 0;
    for (let walks = n; walks >= Math.floor(leg / 2) + 1; leg++) walks -= Math.floor(leg / 2) + 1;
    return (((first + 2 * leg) % 8) + 8) % 8;
}

/** (r4) Walks on for wood where no log is within reach: to the nearest tree block it has seen, else on the spiral (bot.start_wood_spiral), which
 *  goes on from where the last walk ended. It stops as soon as `found`. The time it walks is kept in bot.start_wood_walk_ms: walking is no wood
 *  that was missed. Returns true when it got on, false when there is no way, null when there is too little time left to say. */
export async function woodWalk(bot, left = () => Infinity, found = () => false, { seen = (shun) => treeSeen(bot, shun), go = (x, z) => skills.goToGoal(bot, new pf.goals.GoalNearXZ(x, z, 4)), first = () => 2 * Math.floor(Math.random() * 4) } = {}) {
    const spiral = bot.start_wood_spiral ??= { first: first(), n: 0, shun: [] };
    const began = Date.now(), halt = () => { try { bot.pathfinder?.setGoal?.(null); } catch { /* between two worlds */ } };
    try {
        for (let tries = 0; tries < 3; tries++) {
            if (left() < 30000) return null;
            const from = bot.entity.position.clone(), tree = seen(spiral.shun);
            const angle = tree ? Math.atan2(tree.z - from.z, tree.x - from.x) : spiralHeading(spiral.first, spiral.n++) * Math.PI / 4;
            const far = tree ? flat(tree, from) : LOOK_FAR;
            if (tree) console.log(`getReadyForNether ${bot.username}: no log within reach, to a tree seen ${Math.round(far)} blocks off at ${tree}`);
            const x = Math.floor(from.x + Math.cos(angle) * far), z = Math.floor(from.z + Math.sin(angle) * far);
            const stop = setTimeout(halt, Math.max(1000, Math.min(LOOK_MS * Math.max(1, far / LOOK_FAR), left() - 30000)));
            const watch = setInterval(() => { try { if (found()) halt(); } catch { /* between two worlds */ } }, 1500);
            try { await go(x, z); } catch { /* no way, or a part of one: what counts is how far it got */ } finally { clearTimeout(stop); clearInterval(watch); }
            const went = flat(from, bot.entity.position);
            // a tree that was reached, or that there was no way to, is not walked to again
            if (tree && (went < LOOK_GAIN || flat(bot.entity.position, tree) < TREE_NEAR)) spiral.shun.push(tree);
            if (went >= LOOK_GAIN || bot.interrupt_code || found()) return true;
        }
        return false;
    } finally { bot.start_wood_walk_ms = (bot.start_wood_walk_ms ?? 0) + Date.now() - began; }
}

const WATER_FAR = 150;      // blocks to water that was seen before: a walk of half a minute, no search at depth is as short
const WATER_KNOWN = 320;    // the same where known water comes first: a minute over the land, and to climb out and look for unknown water takes no less
const WATER_NEAR = 120;     // blocks, those up and down counted twice, that known water is fetched over before more iron: about as many seconds of tunnel, and iron leads further away from it
const WATER_DIG_S = 40;     // for a search under the ground, once: sealed tunnels meet water by chance only
const WATER_APART = 16;

/** Keeps in mind where water stood open that a bucket can be filled from, one place for each pond or bend of a river. */
export function noteWater(bot, find = findSeenBlocks) {
    if (!String(bot.game?.dimension ?? '').includes('overworld')) return;
    const known = bot.start_waters ??= [];
    for (const cell of find(bot, { matching: bot.registry.blocksByName.water.id, maxDistance: 64, count: 400 })) {
        if (known.some(at => at.distanceTo(cell) < WATER_APART) || bot.blockAt(cell)?.metadata !== 0 || !/air$/.test(bot.blockAt(cell.offset(0, 1, 0))?.name ?? '')) continue;
        known.push(cell);
    }
}

const waterCost = ({ entity: { position: me } }, at) => Math.hypot(at.x - me.x, at.z - me.z) + 2 * Math.abs(at.y - me.y);
/** The places with water it has seen, the quickest to get to first. Up on the land none of them counts for a bot that does not go there in the dark. */
export function waterPlaces(bot, roofed = cell => hasRoof(bot, cell)) {
    const me = bot.entity.position, dark = inTheDark(bot), cost = (at) => waterCost(bot, at), far = bot.water_first ? WATER_KNOWN : WATER_FAR;
    return (bot.start_waters ?? []).filter(at => Math.hypot(at.x - me.x, at.z - me.z) <= far && !(bot.start_dry ?? []).some(dry => dry.equals(at)) && (!dark || roofed(at))
        && (!bot.blockAt(at) || bot.blockAt(at).name === 'water')).sort((a, b) => cost(a) - cost(b));
}

/** Out of the deep by a walled tunnel with stairs, toward `to` if there is a place to go to. Returns whether it is up. */
/**
 * Where the closed way up to the land leads: the nearest ground it knows that a stair of one up for one on comes out at, towards `to` or its
 * heading first. (r4, 4.7) And where it knows no ground that far off, as at y -55 with honest sight: up such a stair all the same, to the
 * height of the land it stood on last. "No way up" on the spot sent one to look for food in its cave, cut every 34 s, and it never went up.
 * `under`: so many blocks under that ground, to wait there shut in. Null when it stands as high as the land already.
 */
export function wayUp(bot, to = null, { ground = (x, z) => groundAt(bot, x, z), under = 0 } = {}) {
    const me = bot.entity.position.floored(), first = to ? Math.atan2(to.z - me.z, to.x - me.x) : (bot.start_heading ?? 0) * Math.PI / 4;
    for (const turn of [0, 1, -1, 2, -2, 3, -3, 4]) for (let far = 4; far <= 140; far += 4) {
        const x = Math.floor(me.x + Math.cos(first + turn * Math.PI / 4) * far), z = Math.floor(me.z + Math.sin(first + turn * Math.PI / 4) * far), y = ground(x, z);
        if (y === null || far < y - me.y) continue;
        return new Vec3(x, y - under, z);
    }
    const land = Math.floor(bot.start_land ?? 64), rise = land - me.y;
    if (!(rise > under)) return null;
    return new Vec3(Math.floor(me.x + Math.cos(first) * rise), land - under, Math.floor(me.z + Math.sin(first) * rise));
}

async function upToLand(bot, to, left, under = 0) {
    if (!isDeep(bot)) return true;
    if (!canSeal(bot)) await stockUp(bot, left() / 1000);
    const at = wayUp(bot, to, { under });
    if (!at) { skills.log(bot, 'No way up to the land from here.'); return false; }
    await approach(bot, at, 2, Math.min(300, left() / 1000));
    return under ? at.distanceTo(bot.entity.position) <= 4 : !isDeep(bot);
}

/** Before the first way down for iron: to water that was seen, if it is a short walk. With the buckets made, it is needed next, and is right above then. */
export async function nearWater(bot, go = at => skills.goToPosition(bot, at.x, at.y + 1, at.z, 12)) {
    const run = bot.start_run;
    if (!run || run.by_water || isDeep(bot) || !byDay(bot) || counts(bot).water_bucket) return false;
    run.by_water = true;
    const at = waterPlaces(bot).find(at => !hasRoof(bot, at)), far = at && Math.hypot(at.x - bot.entity.position.x, at.z - bot.entity.position.z);
    if (!at || far < 24 || far > 96) return false;
    await go(at);
    return true;
}

const CAVE_BY = 48, CAVE_APART = 16, CAVE_LOOK = 24; // blocks to the mouth of a cave that the first way down is begun at, between two of them, and how far off one is noted
/** Keeps in mind where a cave opens onto the land it walks over: places under a roof that were seen, one for each cave. */
export function noteCaves(bot, find = () => placesToLook(bot, [], CAVE_LOOK)) {
    if (!String(bot.game?.dimension ?? '').includes('overworld') || isDeep(bot)) return;
    const known = bot.start_caves ??= [];
    for (const cell of find()) if (!known.some(at => at.distanceTo(cell) < CAVE_APART) && !noCaveFor(bot, cell)) known.push(cell);
}

/** Before the first way down for iron: to the mouth of a cave that was seen near by, by day. What shows from there is dug to, and it goes down beside the cave, not far from it. */
export async function nearCave(bot, go = at => skills.goToPosition(bot, at.x, at.y, at.z, 4)) {
    const run = bot.start_run;
    if (!run || run.by_cave || !bot.caves || bot.caves === 'old' || isDeep(bot) || !byDay(bot)) return false;
    run.by_cave = true;
    const me = bot.entity.position, at = (bot.start_caves ?? []).filter(at => at.distanceTo(me) <= CAVE_BY && !noCaveFor(bot, at)).sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0];
    if (!at) return false;
    // not in, as it has no shield yet: it stops under the first rock over its head, and at what it sees on the way
    const watch = setInterval(() => { try { if (hasRoof(bot, bot.entity.position.floored()) || crowdNear(bot) || seenOres(bot, ['iron_ore'], CAVE_LOOK, 1).length) bot.pathfinder?.setGoal?.(null); } catch { /* between two worlds */ } }, 150);
    try { await go(at); } finally { clearInterval(watch); }
    console.log(`getReadyForNether ${bot.username}: to a cave seen at ${place(at)}, now ${Math.round(at.distanceTo(bot.entity.position))} blocks from it`);
    return true;
}

/** To water it knows of, and the bucket full. */
async function fillAt(bot, at, left) {
    const roofed = hasRoof(bot, at), off = () => bot.entity.position.distanceTo(at);
    if (off() > 6 && isDeep(bot) && !roofed && off() > 24) await upToLand(bot, at, left);
    if (bot.interrupt_code) return false;
    if (off() > 6 && (roofed || isDeep(bot)) && canSeal(bot)) await approach(bot, at.offset(0, 1, 0), 3, Math.min(150, left() / 1000));
    if (off() > 6 && !bot.interrupt_code && (!isDeep(bot) || goesOpen(bot))) await skills.goToPosition(bot, at.x, at.y + 1, at.z, 3);
    if (off() > 8 || bot.interrupt_code) return false;
    if (await skills.goToNearestBlock(bot, 'water', 3, 10) && !bot.interrupt_code) await skills.useToolOn(bot, 'bucket', 'water');
    await getDry(bot); // the next step may be stairs or a table, and neither is made in water
    return !!counts(bot).water_bucket;
}

/**
 * Water for the portal: where it has seen some, else up on the land, where there are rivers and lakes to look for. Not by tunnels at depth: a
 * closed one shows only what is within a few blocks, and water has no level where most of it lies, as iron and lava do.
 */
export async function findWater(bot, left, { note = () => noteWater(bot), places = () => waterPlaces(bot), fill = at => fillAt(bot, at, left), up = () => upToLand(bot, null, left),
    known_only = false, climb = at => upToLand(bot, at, left), look = found => lookFurther(bot, left, found), dig = found => searchBelow(bot, found, Math.floor(bot.entity.position.y), seconds(left, WATER_DIG_S)) } = {}) {
    const next = () => { note(); return places()[0] ?? null; }, run = bot.start_run ?? {};
    let climbed = false;
    for (let i = 0, looks = 0; i < 8 && !counts(bot).water_bucket && left() > 20000 && !bot.interrupt_code; i++) {
        const at = next();
        if (at) {
            // out of the deep to water far off: up toward it, and up there it looks again, as nearer water may show
            if (bot.water_first && !climbed && isDeep(bot) && waterCost(bot, at) > WATER_NEAR && !hasRoof(bot, at)) {
                climbed = true;
                await climb(at);
                continue;
            }
            if (!await fill(at) && !bot.interrupt_code) (bot.start_dry ??= []).push(at);
        } else if (known_only) return; // before the iron is there nobody looks for other water
        else if (inTheDark(bot)) {
            if (run.water_dug || !isDeep(bot)) { skills.log(bot, 'No water is known here, and up on the land it is dark: not looked for before it is light, or with a shield and a chestplate on.'); return; }
            run.water_dug = true;
            await dig(() => !!next());
        } else if (isDeep(bot)) {
            if (!await up()) return;
        } else if (++looks > 4 || !await look(() => !!next())) return;
    }
}

const seconds = (left, most) => Math.max(10, Math.min(most, Math.floor(left() / 1000)));

// ---- keeping out of the water ------------------------------------------------------------------------------------
// The nearest stone is often the bed of a river or the wall of a pool in a cave. A bot that digs there runs out of air, a
// reflex pulls it out and ends the command, and the next call goes for the same stone again.

const BAD_AIR = 12; // blocks round a place where the air ran short that are left alone from then on

/** Notes the place when a step was cut because the air ran short. */
function noteBadAir(bot) {
    const head_wet = [0, 1].some(up => skills.isWaterBlock(bot.blockAt(bot.entity.position.floored().offset(0, up, 0), false)));
    const short = head_wet || (bot.oxygenLevel !== undefined && bot.oxygenLevel < 15);
    if (short) (bot.start_bad_air ??= []).push(bot.entity.position.clone());
    return short;
}
const nearBadAir = (bot, cell) => (bot.start_bad_air ?? []).some(spot => spot.distanceTo(cell) < BAD_AIR);

/** A test for cells that are in water, beside it or under it: whoever digs there stands in it, or lets it in. */
export function wetCells(bot) {
    const key = (x, y, z) => `${x},${y},${z}`;
    const water = new Set(findSeenBlocks(bot, { matching: bot.registry.blocksByName.water.id, maxDistance: 64, count: 8000 }).map(cell => key(cell.x, cell.y, cell.z)));
    const wet = (cell) => {
        if (!water.size) return false;
        for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) for (let y = -1; y <= 3; y++) if (water.has(key(cell.x + x, cell.y + y, cell.z + z))) return true;
        return false;
    };
    // where whoever digs it has the head under water. Such a cell is never taken, whether there is another or not
    wet.deep = (cell) => {
        if (!water.size) return false;
        for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) if ([1, 2].every(up => water.has(key(cell.x + x, cell.y + up, cell.z + z)))) return true;
        return false;
    };
    return wet;
}

/** What collectBlock is to leave alone: all that is wet as long as there is any that is dry, and places where the air ran short. */
export function leftAlone(cells, wet, bad) {
    const good = cells.filter(cell => !bad(cell));
    const dry = good.some(cell => !wet(cell));
    return cells.filter(cell => bad(cell) || (dry && wet(cell)));
}

/** Whether lava and diamonds are looked for on foot too, where closed.js lets it walk. Without that choice only iron was. */
const throughCaves = (bot) => !!bot.caves && bot.caves !== 'old';
const DEEPEST = -54; // there, over the lava lakes, are most of the diamonds too

/** The diamond ores that were seen and can be dug to, the nearest first. */
function diamondsKnown(bot, range = GEMS_FAR) {
    return seenOres(bot, DIAMOND_ORES, range, 200).filter(cell => !nearBadAir(bot, cell) && !isBad(bot, cell) && !SIX.some(([x, y, z]) => bot.blockAt(cell.offset(x, y, z), false)?.name === 'lava'));
}

// (r4) A pool that was in sight once is remembered for the whole run, the ones on the land too: 7 of 24 bots ever knew one when they came to look for lava
const POOL_KNOWN = 320, POOL_APART = 24, POOL_LEG_S = 60, POOL_WAY_MS = 420000, POOL_THERE = 24; // blocks to one that is gone back to, between two of them, and the time for a leg and for the whole way
/** Notes the pool that is in sight. True when it is new. */
export function notePool(bot, pool = poolSeen(bot)) {
    if (!pool?.near || !String(bot.game?.dimension ?? '').includes('overworld')) return false;
    const known = bot.start_pools ??= [];
    if (known.some(at => at.distanceTo(pool.near) < POOL_APART)) return false;
    known.push(Object.assign(pool.near.clone(), { gone: false }));
    return true;
}
/** The pools it remembers and has not found gone, the nearest first: a block up or down counts double. */
export function poolsKnown(bot) {
    const me = bot.entity.position, cost = (at) => Math.hypot(at.x - me.x, at.z - me.z) + 2 * Math.abs(at.y - me.y);
    return (bot.start_pools ?? []).filter(at => !at.gone && Math.hypot(at.x - me.x, at.z - me.z) <= POOL_KNOWN).sort((a, b) => cost(a) - cost(b));
}
/** To the nearest pool it remembers, by closed ways under the ground. One that is not there any more, or not reached, is not gone to again. Returns whether a pool is in sight. */
export async function toKnownPool(bot, left, { seen = () => { bot.start_pool = null; return !!poolSeen(bot); }, go = (at, secs) => goClosed(bot, at, 8, secs), dark = (at) => inTheDark(bot) && !hasRoof(bot, at) } = {}) {
    const at = poolsKnown(bot)[0];
    if (!at || seen()) return seen();
    if (dark(at)) return false; // not to one on the land by night without armour: it is kept for later
    console.log(`getReadyForNether ${bot.username}: to the lava pool it saw at ${place(at)}, ${Math.round(at.distanceTo(bot.entity.position))} blocks off`);
    const end = Date.now() + Math.min(POOL_WAY_MS, left() - 30000);
    for (let idle = 0; !seen() && Date.now() < end && !bot.interrupt_code && at.distanceTo(bot.entity.position) > 12;) {
        const from = bot.entity.position.clone();
        await go(at, POOL_LEG_S);
        idle = bot.entity.position.distanceTo(from) < 4 ? idle + 1 : 0;
        if (idle >= 2) break;
    }
    if (!seen() && !bot.interrupt_code && Date.now() < end) at.gone = true;
    return seen();
}

/** The lava a portal can be made of, as far as it was seen: the easiest pool, or undefined. */
function poolSeen(bot, wanted = OBSIDIAN_WANTED) {
    // to look at each block of a lava lake is dear, and this is asked again and again: every three seconds, and near by
    const last = bot.start_pool;
    if (last?.wanted === wanted && Date.now() - last.when < 3000) return last.pool;
    const pool = lavaPools(bot, wanted, 48)[0];
    bot.start_pool = { wanted, pool, when: Date.now() };
    return pool;
}

/** collectDry, and when none of it was seen yet it is looked for under the ground first. `level` is where most of it lies. */
/**
 * Stone out of the walls and the floor it stands between, until it has so many: no walk, and hardly any deeper. Climbing about
 * for the first pieces a bot went up and down in its own hole and never had enough for a pickaxe.
 */
export async function stoneRound(bot, goal, until, { dig = cell => skills.breakBlockAt(bot, cell.x, cell.y, cell.z), down = () => skills.digDown(bot, 1), gather = () => skills.pickupNearbyItems(bot), walls = false, floor = -Infinity } = {}) {
    const has = () => walls ? fillersOf(bot) : sum(counts(bot), ['cobblestone', 'cobbled_deepslate']), stone = (cell) => (walls ? /^(stone|deepslate|andesite|diorite|granite|tuff|(red_)?sandstone)$/ : /^(stone|cobblestone|deepslate|cobbled_deepslate)$/).test(bot.blockAt(cell)?.name ?? '');
    const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const dry = (cell) => [[0, 1, 0], [0, -1, 0], ...sides.map(([x, z]) => [x, 0, z])].every(([x, y, z]) => !/water|lava/.test(bot.blockAt(cell.offset(x, y, z))?.name ?? ''));
    const on = () => has() < goal && Date.now() < until && !bot.interrupt_code;
    for (let level = 0; level < 4 && on(); level++) {
        const feet = bot.entity.position.floored(), before = has();
        let dug = 0;
        for (const cell of [1, 0].flatMap(up => sides.map(([x, z]) => feet.offset(x, up, z)))) {
            if (!on()) break;
            if (stone(cell) && dry(cell) && await dig(cell)) dug++;
            await nap(bot, 100);
        }
        if (dug && !bot.interrupt_code) { await nap(bot, 300); if (has() < before + dug) await gather(); }
        const under = bot.entity.position.floored().offset(0, -1, 0);
        if (!on() || under.y < floor || !stone(under) || !dry(under) || !await down()) break;
        await nap(bot, 300);
    }
    return has() >= goal;
}

const STONE_MS = 20000, POOR = 8; // so long at one place without a piece more, and so far round it is none looked for again

/** Whether stone is worth digging: dry, and not at a place that gave nothing. Out of water the pieces float off, and each takes five times as long. */
export function goodStone(bot) {
    const wet = wetCells(bot), poor = bot.start_no_stone ??= [];
    return (cell) => !wet(cell) && !poor.some(at => at.distanceTo(cell) < POOR);
}

async function findAndCollect(bot, type, num, max_seconds, level, floor = -Infinity) {
    const end = Date.now() + max_seconds * 1000, names = [type, `deepslate_${type}`, ...(type === 'cobblestone' ? ['stone', 'cobbled_deepslate', 'deepslate'] : [])];
    const first = type === 'cobblestone', has = () => sum(counts(bot), ['cobblestone', 'cobbled_deepslate']), goal = has() + num;
    // stone is everywhere under the ground: what shows of it in a river or by the sea is not worth the breath
    const seen = !first ? () => seenOres(bot, names, 48, 1).length > 0 : () => { const good = goodStone(bot); return seenOres(bot, names, 32, 60).some(cell => good(cell) && cell.y >= floor); };
    do {
        await nap(bot, 50);
        if (!seen()) {
            await toDryLand(bot, () => end - Date.now());
            const here = bot.entity.position.clone();
            if (bot.interrupt_code || !seen() && !await searchBelow(bot, seen, Math.max(floor, Math.min(level, Math.floor(here.y) - 45)), Math.round((end - Date.now()) / 1000))) {
                if (!hasRoof(bot, here.floored())) (bot.start_wet_land ??= []).push(here); // not here again
                return false;
            }
        }
        if (bot.interrupt_code) return false;
        if (!first) return await collectDry(bot, type, num, Math.max(10, Math.round((end - Date.now()) / 1000)));
        const before = has();
        if (await stoneRound(bot, goal, end, { floor })) return true;
        if (bot.interrupt_code) return false;
        if (seen()) await collectDry(bot, type, goal - has(), Math.max(5, Math.min(STONE_MS, end - Date.now()) / 1000), floor);
        if (has() === before) bot.start_no_stone.push(bot.entity.position.clone());
    } while (has() < goal && Date.now() < end - 5000 && !bot.interrupt_code);
    return has() >= goal;
}

const SHALLOW_S = 30; // seconds for stone near under the land while food comes first
/**
 * (r4, 4.7) Stone from the land or from a hole of a few blocks while food comes first (stoneFloor): what shows on the land, or what a short shaft
 * comes to, and nothing out of a cave. Only where that gives less than a pickaxe takes, three pieces, it is looked for further down as before:
 * from there nextStep sends it back up for food. With no floor it is as it was.
 */
export async function firstStone(bot, num, secs, find = (...all) => findAndCollect(bot, 'cobblestone', ...all)) {
    const floor = stoneFloor(bot), level = Math.floor(bot.entity.position.y) - 12, has = () => sum(counts(bot), ['cobblestone', 'cobbled_deepslate']), goal = has() + num;
    if (floor === -Infinity) return await find(num, secs, level);
    await find(num, Math.min(secs, SHALLOW_S), Math.max(floor, level), floor);
    if (has() < goal && !bot.interrupt_code) skills.log(bot, `No stone within ${STONE_DEPTH} blocks under the land here: none from further down before the food is there. On, and again on new land.`);
    return has() >= goal;
}

/** collectBlock, but only what lies dry. */
const DROPS = { iron_ore: ['raw_iron'], coal_ore: ['coal'], diamond_ore: ['diamond'], gold_ore: ['raw_gold'], gravel: ['gravel', 'flint'] };

/** Ore under the ground: through rock to each piece, shut on all sides, and never by a walk through a cave. */
async function digOre(bot, type, num, max_seconds, range = VEIN_NEAR, tried = new Set()) {
    const end = Date.now() + max_seconds * 1000, drops = DROPS[type], names = type === 'gravel' ? [type] : [type, `deepslate_${type}`];
    const got = () => sum(counts(bot), drops), goal = got() + num, lava = bot.registry.blocksByName.lava.id;
    const beside = (cell) => [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => bot.blockAt(cell.offset(x, y, z), false)?.type === lava);
    while (got() < goal && Date.now() < end - 3000 && !bot.interrupt_code) {
        await nap(bot, 50);
        const me = bot.entity.position;
        const next = seenOres(bot, names, range, 60).filter(cell => !tried.has(cell.toString()) && !beside(cell) && !nearBadAir(bot, cell) && !(range > VEIN_NEAR && isBad(bot, cell))).sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0];
        if (!next) break;
        tried.add(next.toString());
        // at the height of the head it is dug from the cell under it, without a step up
        const up = next.y === Math.floor(me.y) + 1 ? 1 : 0;
        await tunnelTo(bot, next.offset(0, -up, 0), Math.max(5, Math.min(range > VEIN_NEAR ? 90 : 45, Math.round((end - Date.now()) / 1000))));
    }
    return got() >= goal;
}

/** Ore near the ground, a piece at a time: what comes into view on the way is judged anew, and none is followed down. */
async function oreFromAbove(bot, type, num, end) {
    const names = [type, `deepslate_${type}`], got = () => sum(counts(bot), DROPS[type]), goal = got() + num;
    while (got() < goal && Date.now() < end - 3000 && !bot.interrupt_code && fromAbove(bot)) {
        await nap(bot, 50);
        const shallow = shallowOre(bot), wet = wetCells(bot), before = got();
        const cells = findSeenBlocks(bot, { matching: names.map(name => bot.registry.blocksByName[name].id), maxDistance: 64, count: 1500 });
        const bad = cells.filter(cell => !shallow(cell) || wet(cell) || nearBadAir(bot, cell));
        if (bad.length === cells.length) break;
        await skills.collectBlock(bot, type, 1, bad.length ? bad : null, Math.min(20, Math.round((end - Date.now()) / 1000)));
        if (got() === before) break;
    }
    return got() >= goal;
}

/**
 * Whether a log is too high to be cut from the ground: over 5 blocks up in a trunk, over 4 in a branch with leaves under it. With
 * others about it is left: a bot stood under the tops of two trees for half a minute, and came back for them later.
 */
export function tooHigh(bot, cell) {
    let leaves = false;
    for (let down = 1; down <= 24; down++) {
        const block = bot.blockAt(cell.offset(0, -down, 0), false);
        if (!block) return false;
        if (/_leaves$/.test(block.name)) leaves = true;
        else if (!/_log$|_wood$|^vine$/.test(block.name) && block.boundingBox === 'block') return down > (leaves ? 4 : 5);
    }
    return true;
}

async function collectDry(bot, type, num, max_seconds, floor = -Infinity) {
    if (/_ore$/.test(type)) {
        const end = Date.now() + max_seconds * 1000;
        await stockUp(bot, max_seconds);
        if (bot.interrupt_code) return false;
        if (fromAbove(bot)) return await oreFromAbove(bot, type, num, end);
        max_seconds = Math.max(5, (end - Date.now()) / 1000);
    }
    if (/_ore$|^gravel$/.test(type) && isDeep(bot) && !goesOpen(bot) && !canSeal(bot)) return false; // no way that could be closed
    if (/_ore$|^gravel$/.test(type) && isDeep(bot) && canSeal(bot) && (!goesOpen(bot) || crowdNear(bot))) return await digOre(bot, type, num, max_seconds);
    const names = [type, ...(type.endsWith('ore') ? [`deepslate_${type}`] : []), ...(type === 'cobblestone' ? ['stone'] : [])];
    const cells = findSeenBlocks(bot, { matching: names.map(name => bot.registry.blocksByName[name]?.id).filter(id => id !== undefined), maxDistance: 64, count: 1500 });
    const wet = wetCells(bot), high = type.endsWith('_log') && cells.some(cell => !tooHigh(bot, cell) && !wet(cell)) ? cell => tooHigh(bot, cell) : () => false;
    const good = type === 'cobblestone' ? goodStone(bot) : null;
    const exclude = leftAlone(cells, wet, cell => cell.y < floor || nearBadAir(bot, cell) || wet.deep(cell) || high(cell) || (good && !good(cell)) || (type.endsWith('_log') && !!raidersBy(bot, cell)));
    return await skills.collectBlock(bot, type, num, exclude.length ? exclude : null, max_seconds);
}

// ---- iron, vein by vein ------------------------------------------------------------------------------------------

const TOUCH = 2; // ores that far apart are dug from about the same place
const VEIN_NEAR = 24; // blocks to ore that is dug to under the ground
const WAY_S = 1, ORE_S = 1.3; // seconds a block of the way, most of it through rock, and an ore with its drop

/** Joins ores that lie together: a list of lists. */
export function veins(cells) {
    const left = new Map(cells.map(cell => [`${cell.x},${cell.y},${cell.z}`, cell]));
    const found = [];
    for (const [key, first] of left) {
        if (!left.delete(key)) continue;
        const vein = [first];
        for (let i = 0; i < vein.length; i++)
            for (let dx = -TOUCH; dx <= TOUCH; dx++) for (let dy = -TOUCH; dy <= TOUCH; dy++) for (let dz = -TOUCH; dz <= TOUCH; dz++) {
                const at = `${vein[i].x + dx},${vein[i].y + dy},${vein[i].z + dz}`, next = left.get(at);
                if (next) { left.delete(at); vein.push(next); }
            }
        found.push(vein);
    }
    return found;
}

const wayTo = (from, vein) => {
    let best = Infinity, near = vein[0];
    for (const cell of vein) {
        const way = Math.hypot(cell.x - from.x, cell.z - from.z) + 1.3 * Math.abs(cell.y - from.y);
        if (way < best) { best = way; near = cell; }
    }
    return { way: best, near };
};

/**
 * The vein to go to next: the one that, together with the best one after it, brings the most ore for the time. The
 * nearest ore is often a lone one, with ten together a few blocks further.
 */
export function bestVein(from, all, need, extra = () => 0) {
    const first = all.map(vein => ({ vein, ...wayTo(from, vein) })).map(v => ({ ...v, way: v.way + extra(v.vein) })).map(v => ({ ...v, ore: Math.min(need, v.vein.length), secs: 0 }))
        .map(v => ({ ...v, secs: v.way * WAY_S + v.ore * ORE_S })).sort((a, b) => b.ore / b.secs - a.ore / a.secs).slice(0, 24);
    let best = null;
    for (const one of first) {
        let rate = one.ore / one.secs;
        const more = need - one.ore;
        // what is only half needed is not to look good for its size, so the way counts in full once there is enough
        if (more > 0) for (const two of all) {
            if (two === one.vein) continue;
            const ore = Math.min(more, two.length);
            rate = Math.max(rate, (one.ore + ore) / (one.secs + wayTo(one.near, two).way * WAY_S + ore * ORE_S));
        }
        if (!best || rate > best.rate) best = { ...one, rate };
    }
    return best;
}

/** Digs iron ore until `num` more pieces are carried. Returns whether it got them. */
export async function gatherIron(bot, num, max_seconds = 300, level = IRON_Y) {
    const end = Date.now() + max_seconds * 1000;
    const goal = (counts(bot).raw_iron ?? 0) + num;
    const ids = ['iron_ore', 'deepslate_iron_ore'].map(name => bot.registry.blocksByName[name].id);
    // kept from call to call: a vein whose way was cut twice, by short air for one, is left alone after that
    const tried = bot.start_veins ??= new Map();
    const { lava, water } = bot.registry.blocksByName;
    while (!bot.interrupt_code && Date.now() < end - 5000) {
        // a round that finds nothing to do must not take the turn from the connection: one did, for minutes, until the server dropped the bot
        await nap(bot, 50);
        const need = goal - (counts(bot).raw_iron ?? 0);
        if (need <= 0) return true;
        await tidy(bot);
        const picks = bot.inventory.items().filter(item => /^(stone|iron|diamond|netherite)_pickaxe$/.test(item.name));
        if (picks.reduce((all, item) => all + usesOf(item), 0) < LOW_USES || usesToDig(bot) < LOW_USES) return false; // another pickaxe first
        await stockUp(bot, (end - Date.now()) / 1000);
        if (bot.interrupt_code) return false;
        // coal beside the way costs seconds, and further down there is hardly any
        const fuel = Math.ceil(fuelShort({ ...lookAtSelf(bot), deep: true, keep: INGOTS_KEPT }) / burnTicks('coal'));
        const coal = () => fuel <= 0 ? [] : seenOres(bot, ['coal_ore', 'deepslate_coal_ore'], COAL_NEAR, 20).filter(cell => !tried.has(cell.toString()) && !nearBadAir(bot, cell));
        const by_the_way = coal();
        if (by_the_way.length) {
            for (const cell of by_the_way) tried.set(cell.toString(), 2);
            await collectDry(bot, 'coal_ore', Math.min(fuel, by_the_way.length), Math.min(15, Math.round((end - Date.now()) / 1000)));
            continue;
        }
        const beside = (cell, id) => [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => bot.blockAt(cell.offset(x, y, z), false)?.type === id);
        // one measure for what is taken and for what ends the search: with two, ore in a lake was found again and again and never taken
        const free = () => {
            const near = isDeep(bot) ? VEIN_NEAR : Infinity, me = bot.entity.position, water_at = wetCells(bot), shallow = fromAbove(bot) ? shallowOre(bot) : () => true;
            return (cell) => cell.distanceTo(me) < near && shallow(cell) && (tried.get(cell.toString()) ?? 0) < 2 && !beside(cell, lava.id) && !nearBadAir(bot, cell) && !water_at.deep(cell);
        };
        const deep = isDeep(bot), wet = wetCells(bot);
        let cells = findSeenBlocks(bot, { matching: ids, maxDistance: 64, count: 1500 }).filter(free());
        const dry = cells.filter(cell => !beside(cell, water.id) && !wet(cell));
        if (dry.length) cells = dry;
        // under a river or in a flooded cave the way back to air costs more than the ore is worth, while there is other ore
        const under = (vein) => {
            const { near } = wayTo(bot.entity.position, vein);
            // (r4) water that was seen over it. A vein with rock over it that nobody has seen is taken, with the usual care for water as it is dug
            for (let up = 1; up <= 20; up++) { const over = near.offset(0, up, 0); if (isKnown(bot, over) && skills.isWaterBlock(bot.blockAt(over, false))) return 40; }
            return 0;
        };
        const next = bestVein(bot.entity.position, veins(cells), need, under);
        if (!next && !cells.length) {
            // none in sight: down to where most of it lies, through the caves on the way
            const worn = () => bot.inventory.items().filter(item => /^(stone|iron|diamond|netherite)_pickaxe$/.test(item.name)).reduce((all, item) => all + usesOf(item), 0) < LOW_USES || usesToDig(bot) < LOW_USES;
            const fresh = () => seenOres(bot, ['iron_ore', 'deepslate_iron_ore'], 48, 60).some(free());
            await toDryLand(bot, () => end - Date.now());
            if (bot.interrupt_code) return false;
            // walled ways through caves take many blocks: with too few left it stocks up first. One dug on in an open tunnel instead, with no armour on
            const stocked = hasLeg(bot), short = () => stocked && !hasLeg(bot) && !goesOpen(bot);
            if (!fresh() && !await searchBelow(bot, () => worn() || short() || fresh() || coal().length > 0, level, Math.round((end - Date.now()) / 1000), { walks: true })) return false;
            continue;
        }
        if (!next) return await collectDry(bot, 'iron_ore', need, Math.max(10, Math.round((end - Date.now()) / 1000)));
        for (const cell of next.vein) tried.set(cell.toString(), (tried.get(cell.toString()) ?? 0) + 1);
        const { near } = next, before = counts(bot).raw_iron ?? 0;
        if (near.distanceTo(bot.entity.position) > (deep ? 3 : 5)) await goClosed(bot, near, 2, Math.round((end - Date.now()) / 1000));
        if (bot.interrupt_code) return false;
        if (near.distanceTo(bot.entity.position) > 8) continue; // no way to it: another
        if (deep && (goesOpen(bot) ? crowdNear(bot) : enemyNear(bot, 10))) { await closeIn(bot); continue; } // not out to it now
        await collectDry(bot, 'iron_ore', next.ore, Math.max(10, Math.min(20 + 4 * next.ore, Math.round((end - Date.now()) / 1000))));
        if ((counts(bot).raw_iron ?? 0) > before) for (const cell of next.vein) tried.delete(cell.toString());
    }
    return (counts(bot).raw_iron ?? 0) >= goal;
}

/** Loads all that is raw into as many furnaces as that is worth. */
async function loadAll(bot) {
    const have = counts(bot);
    const ovens = (pieces) => Math.min(3, Math.ceil(pieces / 6)); // about as long as the iron takes beside them
    const iron = have.raw_iron ?? 0;
    const food = RAW_FOOD.filter(name => have[name]);
    // each furnace takes some 7 s to put down, load, empty and take up, and saves its share of 10 s a piece
    const later = ironMissing(lookAtSelf(bot)).reduce((all, [, count]) => all + count, 0) + INGOTS_KEPT - (have.iron_ingot ?? 0) - iron + food.reduce((all, name) => all + have[name], 0);
    let spread = iron ? ovensFor(iron, (have.coal ?? 0) + (have.charcoal ?? 0), Math.max(0, later)) : 0;
    // each furnace takes whole planks: with few of them fewer furnaces
    const free = Math.max(0, planksIn(have) - (bot.planks_kept ?? 0));
    while (!have.coal && spread > 1 && spread * Math.ceil(Math.ceil(iron / spread) / PLANK_SMELTS) > free) spread--;
    const gold = have.raw_gold ?? 0;
    const wanted = spread + (gold ? 1 : 0) + food.reduce((all, name) => all + ovens(have[name]), 0);
    const lacks = Math.min(wanted - (have.furnace ?? 0), Math.floor((have.cobblestone ?? 0) / 8));
    if (lacks > 0) await atTable(bot, () => craft(bot, 'furnace', lacks));
    // planks for what the coal in hand does not do, beside those that are still to be used
    const short = (iron + gold + food.reduce((all, name) => all + have[name], 0)) * ITEM_TICKS - (counts(bot).coal ?? 0) * burnTicks('coal');
    if (short > 0 && !bot.interrupt_code) await planks(bot, 6 + wanted + Math.ceil(short / PLANK_TICKS)); // one more for each furnace, which takes whole ones
    if (iron && !bot.interrupt_code) await startSmelting(bot, 'raw_iron', iron, spread);
    if (gold && !bot.interrupt_code) await startSmelting(bot, 'raw_gold', gold, 1);
    for (const name of food) if (!bot.interrupt_code) await startSmelting(bot, name, have[name], ovens(have[name]));
}

const STEPS = {
    async wood(bot, { num }, left) {
        const logs = () => findSeenBlocks(bot, { matching: LOGS.map(name => bot.registry.blocksByName[name]?.id).filter(id => id !== undefined), maxDistance: 128, count: 200 }).filter(cell => !nearBadAir(bot, cell) && !raidersBy(bot, cell));
        const find = () => { const wet = wetCells(bot), all = logs().filter(cell => !wet.deep(cell)); return all.find(cell => !wet(cell) && !tooHigh(bot, cell)) ?? all.find(cell => !wet(cell)) ?? all[0]; };
        bot.start_wood_walk_ms = 0;
        let nearest = find();
        if (!nearest) {
            await landLoaded(bot);
            nearest = find();
        }
        // wood in reach after walks that found none: the spiral is over, and so is the time without trees
        if (nearest && bot.start_wood_spiral) { bot.start_wood_spiral = null; if (bot.start_run) bot.start_run.bare_ms = 0; }
        if (!nearest && planksIn(counts(bot)) >= TOOL_PLANKS) {
            skills.log(bot, 'No trees within 128 blocks. The wood in hand does for the tools, so on with those');
            return;
        }
        if (!nearest) {
            const went = await woodWalk(bot, left, () => logs().length > 0);
            if (went) skills.log(bot, 'No trees within 128 blocks yet, walked on to look for some.');
            else if (went === null) skills.log(bot, 'No trees within 128 blocks, and too little time left in this call to walk on');
            else skills.log(bot, 'No trees within 128 blocks, and no way on over land from here');
            return;
        }
        const kind = bot.blockAt(nearest).name;
        if (nearest.distanceTo(bot.entity.position) > 48) await skills.goToPosition(bot, nearest.x, nearest.y, nearest.z, 6);
        if (!bot.interrupt_code) await collectDry(bot, kind, num, Math.max(5, Math.min(seconds(left, 150), Math.round(lightLeft(bot)))));
    },
    async tools(bot, _step, left) {
        if ((counts(bot).cobblestone ?? 0) + (counts(bot).cobbled_deepslate ?? 0) < 8) {
            const wooden = bot.inventory.items().filter(item => item.name === 'wooden_pickaxe').reduce((all, item) => all + usesOf(item), 0);
            if (wooden < 12) await atTable(bot, async () => { await sticks(bot, 2); await planks(bot, 3); await craft(bot, 'wooden_pickaxe'); });
            const find = () => firstStone(bot, 8, seconds(left, 90));
            await find();
            // a shaft that ended over a cave: a few blocks through the rock beside it, and down there. One gave the same shaft three times, with sandstone all round
            const deep_rock = () => [-1, -2, -3, -4, -5].every(y => bot.blockAt(bot.entity.position.floored().offset(0, y, 0))?.boundingBox === 'block');
            if (sum(counts(bot), ['cobblestone', 'cobbled_deepslate']) < 3 && isDeep(bot) && !deep_rock() && !bot.interrupt_code) {
                await firstStones(bot, Date.now() + 25000, { round: () => Promise.resolve(), enough: deep_rock });
                if (deep_rock() && !bot.interrupt_code) await find();
            }
        }
        if (bot.interrupt_code) return;
        // (r4, 4.7b) no stone, nothing to make: no table is put down for it. One left a table behind at each of six tries on sand and dirt
        if (!toolsToMake(counts(bot))) return void skills.log(bot, 'No stone for the tools here: no table is put down for nothing.');
        await atTable(bot, async () => {
            const cobble = () => counts(bot).cobblestone ?? 0, picks = () => counts(bot).stone_pickaxe ?? 0;
            await sticks(bot, 5);
            if (cobble() >= 3 && !bot.interrupt_code) await craft(bot, 'stone_pickaxe', 2);
            // the sword only from what no pickaxe needs: made of the last two pieces, it cost a bot its start
            if (!bot.interrupt_code && swordFrom(cobble(), picks())) await craft(bot, 'stone_sword');
        });
    },
    async gold(bot, { num }, left) { await collectDry(bot, 'gold_ore', num, seconds(left, 75)); },
    async gilded(bot) {
        const piece = () => Object.keys(counts(bot)).find(name => GILDED.test(name));
        if (!piece()) await atTable(bot, () => craft(bot, 'golden_boots'));
        if (piece() && !bot.interrupt_code) await skills.equip(bot, piece());
    },
    async shears(bot) { await craft(bot, 'shears'); },
    async leaves(bot, { num }, left) { await skills.gatherLeaves(bot, num, Math.max(0.3, Math.min(LEAVES_S, left() / 1000 - 15) / 60)); },
    async spare(bot, { num }) { await atTable(bot, async () => { await sticks(bot, Math.max(2 * num, sticksAhead(lookAtSelf(bot)))); await craft(bot, 'stone_pickaxe', num); }); }, // those to take along too, before a furnace takes the wood
    async pickaxe(bot) {
        await atTable(bot, async () => {
            const have = counts(bot), num = picksToMake(have);
            if (num) { await sticks(bot, 2 * num); await craft(bot, 'stone_pickaxe', num); } else { await sticks(bot, 2); await craft(bot, 'iron_pickaxe'); }
        });
    },
    async sword(bot, _step, left) {
        if ((counts(bot).cobblestone ?? 0) < 2) await firstStone(bot, 2, seconds(left, 40));
        await atTable(bot, async () => { await sticks(bot, 1); await craft(bot, (counts(bot).iron_ingot ?? 0) >= 2 ? 'iron_sword' : 'stone_sword'); });
    },
    async animals(bot, _step, left) {
        bot.start_skipped ??= new Set();
        const until = Date.now() + Math.min(100000, left());
        while (!bot.interrupt_code && Date.now() < until && byDay(bot)) {
            await nap(bot, 50);
            const have = counts(bot), next = prey(bot, have)[0], began = Date.now();
            if (!next) return;
            const only_wool = next.name === 'sheep' && woolForBeds(have) >= 3 && isFed(bot, have);
            const place = preyPlace(bot, next).clone(), far = place.distanceTo(bot.entity.position);
            const watch = setInterval(() => { try { noteRaiders(bot); if (raidersBy(bot, place) || raidersBy(bot, bot.entity.position)) { bot.pathfinder?.setGoal?.(null); bot.pvp?.stop?.(); } } catch { /* between two worlds */ } }, 250);
            try {
                if (far > 24 || !knowsMob(bot, next)) await skills.goToPosition(bot, place.x, place.y, place.z, 5);
            } finally { clearInterval(watch); }
            if (!bot.interrupt_code && (raidersBy(bot, place) || raidersBy(bot, bot.entity.position))) { await leaveRaiders(bot); continue; }
            if (bot.interrupt_code) return;
            // one that could not be come near is not tried again and again
            if (!next.isValid || !knowsMob(bot, next) || next.position.distanceTo(bot.entity.position) > Math.max(12, far * 0.7)) { bot.start_skipped.add(next.id); continue; }
            await skills.attackEntity(bot, next, true);
            if (next.isValid) bot.start_skipped.add(next.id);
            if (!bot.interrupt_code) await skills.pickupNearbyItems(bot);
            if (only_wool) bot.start_wool_ms = (bot.start_wool_ms ?? 0) + Date.now() - began;
        }
    },
    /** (r4, 4.7) Hurt, nothing to eat, and night: by the closed stair to SHELTER_UNDER blocks under the land, and shut in there until it is light. */
    async shelter(bot, _step, left) {
        if (isDeep(bot) && belowLand(bot) > SHELTER_UNDER + 2) await upToLand(bot, null, left, SHELTER_UNDER);
        if (bot.interrupt_code) return;
        if (isDeep(bot)) await closeIn(bot);
        const done = declareWait(bot, 'daylight', left() + 5000); // by the sun, not by what it wears: armed it is as hungry
        try { while (!byDay(bot) && left() > 8000 && !bot.interrupt_code) await nap(bot, 500); } finally { done?.(); }
    },
    async look(bot, _step, left) {
        // it stops for the first animal it sees, not where it was going to
        // (r4, 4.7b) and goes for it in the same step, and for the rest of the herd: see preySeen
        const found = () => preySeen(bot), run = bot.start_run;
        if (run) { run.look_found = false; run.hunt_ms = 0; }
        const watch = setInterval(() => { try { notePrey(bot); if (found()) bot.pathfinder?.setGoal?.(null); } catch { /* between two worlds */ } }, 250);
        try { await lookFurther(bot, left, found, { spiral: true }); } finally { clearInterval(watch); }
        if (!bot.interrupt_code && found()) { const began = Date.now(); if (run) run.look_found = true; await STEPS.animals(bot, _step, left); if (run) run.hunt_ms = Date.now() - began; } // the hunt is no time of looking
    },
    /** Back to the lit portal from the land: over it till it is about overhead, straight down, and the rest by a closed tunnel. */
    async back(bot, _step, left) {
        const to = bot.start_door?.from, me = () => bot.entity.position, off = () => Math.hypot(to.x - me().x, to.z - me().z);
        if (!to) return;
        for (let last = Infinity; !isDeep(bot) && off() > 24 && off() < last - 4 && left() > 30000 && !bot.interrupt_code;) {
            last = off();
            const part = Math.min(1, 60 / last), x = Math.floor(me().x + (to.x - me().x) * part), z = Math.floor(me().z + (to.z - me().z) * part);
            await skills.goToPosition(bot, x, groundAt(bot, x, z) ?? Math.floor(me().y), z, 4);
        }
        if (!bot.interrupt_code && me().y - to.y > 16) await sinkShaft(bot, to.y + 8, () => left() < 20000);
        if (!bot.interrupt_code) await approach(bot, to, 3, Math.min(240, left() / 1000));
    },
    async coal(bot, { num }, left) {
        const floor = stoneFloor(bot), near = seenOres(bot, ['coal_ore', 'deepslate_coal_ore'], COAL_NEAR, 20).filter(cell => cell.y >= floor).length; // (r4, 4.7) none from further down while food comes first
        if (near) await collectDry(bot, 'coal_ore', Math.min(num, near), seconds(left, 20));
    },
    async iron(bot, { num, near = false }, left) {
        if (!near) {
            if (!await nearCave(bot)) await nearWater(bot);
            return void (bot.interrupt_code || await gatherIron(bot, num, seconds(left, 240)));
        }
        // for the leggings, with the portal standing: about here, and only so long
        const run = bot.start_run, from = Date.now();
        try { await gatherIron(bot, num, seconds(left, LEGS_MS / 1000), Math.floor(bot.entity.position.y)); } finally { run.legs_ms += Date.now() - from; }
    },
    async blocks(bot, { num }, left) {
        const have = counts(bot), stone = () => (counts(bot).cobblestone ?? 0) + (counts(bot).cobbled_deepslate ?? 0);
        // down there more of its own tunnel is the stone
        if (isDeep(bot) && !goesOpen(bot)) { await stockUp(bot, seconds(left, 40)); if (!canSeal(bot) || stone() >= num) return; } // not out into a cave for them
        if (isDeep(bot) && canSeal(bot)) {
            // with the portal standing not further from it than this, and back to where it stood by its own tunnel
            const door = portalNear(bot) && bot.start_door, off = () => !!door && bot.entity.position.distanceTo(door.at) > DOOR_FAR;
            await searchBelow(bot, () => stone() >= num || off(), Math.floor(bot.entity.position.y), seconds(left, 90));
            if (!off() || bot.interrupt_code) return;
            if (bot.start_search) bot.start_search.heading++;
            return void await goClosed(bot, door.from, 2, 40);
        }
        await firstStone(bot, num - (have.cobblestone ?? 0) - (have.cobbled_deepslate ?? 0), seconds(left, (have.obsidian ?? 0) >= OBSIDIAN_WANTED ? 60 : 90));
    },
    async bread(bot) {
        if (counts(bot).hay_block) await craft(bot, 'wheat', counts(bot).hay_block);
        const loaves = Math.floor((counts(bot).wheat ?? 0) / 3);
        if (loaves && !bot.interrupt_code) await atTable(bot, () => craft(bot, 'bread', loaves));
    },
    /** Eats, and waits until enough health is back: before the portal, where the next fight begins. */
    async table(bot) { await planks(bot, TABLE); await craft(bot, 'crafting_table'); },
    async heal(bot) {
        const until = Date.now() + 60000, done = declareWait(bot, 'your health to come back', 60000);
        try {
            const well = portalNear(bot) ? WELL : FIT;
            while (bot.health < well && Date.now() < until && !bot.interrupt_code) {
                if (bot.food < 18 && !await skills.eatToHeal(bot)) break;
                await nap(bot, 500);
            }
        } finally { done?.(); }
        skills.log(bot, `Health is ${Math.round(bot.health)}`);
    },
    async smelt(bot) {
        const have = counts(bot);
        // a furnace burns every plank and log it can get, but no sticks: so what the tools still take is made into those first
        if (sum(have, LOGS) + match(have, /_planks$/) && !scarce(lookAtSelf(bot))) await sticks(bot, sticksAhead(lookAtSelf(bot)));
        if (bot.interrupt_code) return;
        // and the planks for the table, the shield and the bed stay, unless there is no other wood to be had: iron is worth more than those
        const self = lookAtSelf(bot);
        bot.sticks_kept = sticksKept(self);
        bot.planks_kept = !scarce(self) && bot.start_run?.failed.get('wood')?.times >= 2 ? woodKept(self.have) + (self.have.crafting_table ? TABLE : 0) : planksKept(self);
        try { await loadAll(bot); } finally { delete bot.planks_kept; delete bot.sticks_kept; }
    },
    async collect(bot) { await toStove(bot); if (!bot.interrupt_code) await collectSmelted(bot); },
    async wait(bot, _step, left) {
        const here = () => atWork(bot);
        const busy = () => here().filter(job => job.state === 'smelting' && job.ticks > ITEM_TICKS);
        // a furnace stands still while nobody is near: back to it first
        const away = here().filter(job => job.state === 'away').map(job => new Vec3(job.x, job.y, job.z))
            .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0];
        await toStove(bot);
        if (away) {
            if (away.distanceTo(bot.entity.position) > 6) await goClosed(bot, away, 3);
            await nap(bot, 1500); // the list is brought up to date once a second
        }
        const longest = Math.max(0, ...here().map(job => job.ticks)) * 50;
        const until = Date.now() + Math.min(longest, left());
        const done = declareWait(bot, 'the furnaces', longest + 5000);
        try { while (busy().length && Date.now() < until && !bot.interrupt_code) await new Promise(resolve => setTimeout(resolve, 250)); } finally { done(); }
        if (!bot.interrupt_code && left() > 0) await collectSmelted(bot);
    },
    async craft(bot) {
        await atTable(bot, async () => {
            // the wood that is still to be used is counted before the sticks take from it
            const given_up = bot.start_run ? leftOut(bot.start_run, bot.entity.position) : new Set();
            for (const [name, cost] of payableNow(lookAtSelf(bot, given_up))) {
                if (bot.interrupt_code) return;
                const have = counts(bot);
                if ((have.iron_ingot ?? 0) < cost || (name === 'flint_and_steel' && !have.flint)) continue;
                if (name === 'iron_pickaxe') await sticks(bot, 2);
                if (name === 'iron_sword') await sticks(bot, 1);
                if (name === 'shield') await planks(bot, 6);
                await craft(bot, name);
                if (name === 'shield' && counts(bot).shield && !bot.interrupt_code) await skills.equip(bot, 'shield'); // at once: a creeper does not wait for the rest
            }
            if (ironMissing(lookAtSelf(bot)).length) return;
            const left = counts(bot);
            if (!bot.interrupt_code && match(left, /^(iron|diamond|netherite)_sword$/) < SWORDS && (left.iron_ingot ?? 0) >= 2 + INGOTS_KEPT) { await sticks(bot, 1); await craft(bot, 'iron_sword'); }
            for (const [name, cost] of IF_LEFT_OVER) if (!bot.interrupt_code && (counts(bot).iron_ingot ?? 0) >= cost + INGOTS_KEPT && !wornBy(bot).some(worn => worn.endsWith(name.replace('iron', '')))) await craft(bot, name);
        });
        if (counts(bot).shield && !wornBy(bot).includes('shield') && !bot.interrupt_code) await skills.equip(bot, 'shield');
        for (const [name] of [...IRON_THINGS, ...IF_LEFT_OVER]) if (/helmet|chestplate|leggings|boots/.test(name) && counts(bot)[name] && !bot.interrupt_code &&
            !wornBy(bot).some(worn => worn.endsWith(name.replace('iron', '')))) await skills.equip(bot, name);
    },
    async boat(bot, { num }) { await atTable(bot, async () => { await planks(bot, 5 * num); const wood = Object.entries(counts(bot)).find(([name, count]) => /_planks$/.test(name) && count >= 5)?.[0]; if (wood) await craft(bot, wood === 'bamboo_planks' ? 'bamboo_raft' : wood.replace('_planks', '_boat'), num); }); },
    async flint(bot, { num = 1, near = false }, left) {
        // flintFromGravel puts down and digs what is carried, so some has to be carried first
        const had = counts(bot).flint ?? 0;
        // (4.9) "arrows_early": a few of the gravel that is seen within a short walk, and no further
        if (near) { if ((counts(bot).gravel ?? 0) < GRAVEL_FEW) await gravelNear(bot, GRAVEL_FEW - (counts(bot).gravel ?? 0), seconds(left, 25)); }
        // the one for the lighter is looked for, the others come from what is in sight
        else if ((counts(bot).gravel ?? 0) < (num > 1 ? GRAVEL : 1)) await collectDry(bot, 'gravel', num > 1 ? GRAVEL - (counts(bot).gravel ?? 0) : 2, seconds(left, 60));
        if ((counts(bot).flint ?? 0) >= had + num || !counts(bot).gravel || bot.interrupt_code) return;
        if (!counts(bot).stone_shovel && (counts(bot).stick ?? 0) >= 5 && counts(bot).cobblestone) await atTable(bot, () => craft(bot, 'stone_shovel'));
        if (!bot.interrupt_code) await skills.flintFromGravel(bot, num, seconds(left, near ? 40 : num > 1 ? 45 : 120));
    },
    async water(bot, _step, left) { await findWater(bot, left); },
    async pool(bot, _step, left) {
        const there = await toKnownPool(bot, left), old = bot.portal_cast;
        // at another pool than the one that ran dry: the frame is begun anew here
        if (there && old?.no_more_lava && old.site?.stand?.distanceTo(bot.entity.position) > 48) { bot.portal_cast = null; bot.start_run.poured = false; }
    },
    async water_known(bot, _step, left) { await findWater(bot, left, { known_only: true }); },
    async bed(bot) {
        const have = counts(bot);
        const wool = Object.keys(have).find(name => name.endsWith('_wool') && have[name] >= 3);
        if (!wool) return;
        await planks(bot, 3);
        await atTable(bot, () => craft(bot, wool.replace('_wool', '_bed')));
    },
    async arrows(bot) { await atTable(bot, async () => {}); }, // they are made there with whatever else can be
    async diamonds(bot, { num }, left) {
        const near = () => findSeenBlocks(bot, { matching: DIAMOND_ORES.map(name => bot.registry.blocksByName[name].id), maxDistance: 24, count: 1 }).length > 0;
        if (!near() && bot.entity.position.y > DIAMONDS_Y + 4) await getDry(bot);
        const run = bot.start_run, end = Date.now() + Math.min(300000, left()), goal = (counts(bot).diamond ?? 0) + num;
        let last = Date.now();
        // lava for the portal is kept an eye on: from when it is known the diamonds get only so much time more
        const over = () => { const now = Date.now(); run.pool_known ||= !!poolSeen(bot); if (run.pool_known) run.gems_ms += now - last; last = now; return run.gems_ms > (run.poured || !canCast(counts(bot)) ? DIAMONDS_MORE_MS : 0); };
        while (!bot.interrupt_code && (counts(bot).diamond ?? 0) < goal && Date.now() < end - 10000) {
            await nap(bot, 50);
            const before = counts(bot).diamond ?? 0;
            if (!near() && !await searchBelow(bot, () => near() || over(), DEEPEST, Math.round((end - Date.now()) / 1000), { walks: throughCaves(bot) })) return;
            if (!near() || bot.interrupt_code) return;
            await collectDry(bot, 'diamond_ore', goal - before, Math.max(10, Math.min(180, Math.round((end - Date.now()) / 1000))));
            if ((counts(bot).diamond ?? 0) === before) return;
        }
    },
    async diamond_pickaxe(bot) { await atTable(bot, async () => { await sticks(bot, 2); await craft(bot, 'diamond_pickaxe'); }); },
    async obsidian(bot, { num }, left) {
        // it needs one free slot, and by now the pack may be full of stone of all sorts
        if (bot.inventory.emptySlotCount() === 0) {
            // gravel is of no use any more, the others are blocks for walls: of them the smallest heap
            const have = counts(bot), spare = have.gravel ? 'gravel' : ['diorite', 'andesite', 'granite', 'tuff', 'dirt'].filter(name => have[name]).sort((a, b) => have[a] - have[b])[0];
            if (spare) await skills.throwAway(bot, { [spare]: Math.min(64, counts(bot)[spare]) });
        }
        // it need not be near: none was seen yet, or only small ones
        if (!(bot.start_run?.shine && liesNear(bot).length >= num) && !lavaPools(bot, num).length && !await searchBelow(bot, () => !!poolSeen(bot, num), DEEPEST, seconds(left, 300), { lava: cells => uncoverPool(bot, cells, num), walks: throughCaves(bot) })) return;
        if (bot.interrupt_code) return;
        const pool = lavaPools(bot, num).sort((a, b) => a.near.distanceTo(bot.entity.position) - b.near.distanceTo(bot.entity.position))[0];
        if (pool && pool.near.distanceTo(bot.entity.position) > 32 && left() > 60000) await goToPool(bot, pool, num);
        if (!bot.interrupt_code) await skills.collectObsidian(bot, num);
    },
    async portal(bot) {
        // a frame that was begun is finished where it stands: buildNetherPortal looks for a place of its own
        if (bot.start_run.carry && frameShort(bot) !== null) await castFrame(bot, { place_only: true });
        else await skills.buildNetherPortal(bot);
    },
    /** The first portal from lava, with a diamond pickaxe in hand: what is not cast in a short time is mined. */
    async pour(bot, { again = false, other = false, retry = false } = {}, left) {
        const run = bot.start_run;
        // (r4) on with the frame that stands: what called it away is over. Or its pool is empty: a new one, somewhere else
        if (again && bot.portal_cast) bot.portal_cast.no_more_lava = null;
        if (retry) run.poured = false;
        if (other) { console.log(`getReadyForNether ${bot.username}: the pool gave no more lava with ${frameShort(bot) ?? '?'} blocks of the frame missing. To other lava, for a new frame`); bot.portal_cast = null; run.poured = false; bot.start_pool = null; }
        // a pool seen on the way, up to so far off, is nearer than one that is still to be found: a tunnel meets lava in some 100 blocks
        // lava that it knows, though it has not seen enough of it: there first, and more of it opened. One that was cut two blocks from its pool looked 65 blocks away for another
        const some = !bot.portal_cast && !poolSeen(bot) ? lavaPools(bot, 3, 48).find(pool => !(run.small ??= []).some(at => at.distanceTo(pool.near) < 8)) : null;
        if (some) {
            run.small.push(some.near);
            await goToPool(bot, some, 3);
            if (bot.interrupt_code) { run.small.pop(); return; } // not looked at yet
            bot.start_pool = null;
            if (!poolSeen(bot)) await uncoverPool(bot, some.cells);
            bot.start_pool = null;
            if (bot.interrupt_code) return;
        }
        // (r4) a pool that was seen before, however early and wherever, comes before any search
        if (!bot.portal_cast && !poolSeen(bot) && !lavaPools(bot, OBSIDIAN_WANTED, POOL_FAR).length) { await toKnownPool(bot, left); if (bot.interrupt_code) return; }
        // and not down for lava while one is known that was not reached yet: the next round goes on toward it
        if (!bot.portal_cast && !poolSeen(bot) && !lavaPools(bot, OBSIDIAN_WANTED, POOL_FAR).length && poolsKnown(bot).length && !inTheDark(bot)) return;
        if (!bot.portal_cast && !poolSeen(bot) && !lavaPools(bot, OBSIDIAN_WANTED, POOL_FAR).length) {
            // the iron pickaxe has nothing to do after this: it takes a third less time than stone for the rock down there
            bot.iron_to_spare = true;
            try { if (!await lavaAndIron(bot, left)) return; } finally { bot.iron_to_spare = false; }
        }
        run.pool_known = true;
        if (!run.pool_told) {
            run.pool_told = true;
            const gems = diamondsKnown(bot);
            console.log(`getReadyForNether ${bot.username}: pool found, ${gems.length} diamond ores known within ${GEMS_FAR} blocks, the nearest ${gems.length ? `${Math.round(gems[0].distanceTo(bot.entity.position))} blocks off` : 'unknown'}, ${counts(bot).diamond ?? 0} diamonds in the pack`);
        }
        // only what the casting takes: the blocks for the other side come when the portal stands
        const blocks = () => sum(counts(bot), STONES), stock = 2 * CAST_TAKES;
        if (!bot.interrupt_code && blocks() < stock && left() > 180000) {
            await STEPS.blocks(bot, { num: sum(counts(bot), ['cobblestone', 'cobbled_deepslate']) + stock - blocks() }, left);
        }
        if (bot.interrupt_code) return;
        // (r4) diamond ore that is in sight by the pool, before the casting begins: three were passed by at this step
        if (bot.aside?.due()) { await bot.aside.take(); if (bot.interrupt_code) return; }
        const pool = lavaPools(bot, 1, 48).sort((a, b) => b.cells.length - a.cells.length)[0]?.cells.length ?? 0;
        run.pool = pool || null;
        // without a diamond pickaxe there is nothing to finish it with but lava
        await castFrame(bot, counts(bot).diamond_pickaxe && run.carry ? { cast_ms: Math.min(run.cast_ms, left()) } : {});
        if (!bot.interrupt_code) run.poured = true;
        // (r4) no frame begun, with the pool in sight: counted, for another place or for the diamond pickaxe
        if (!bot.interrupt_code) { bot.start_pool = null; run.cast_none = !bot.portal_cast && !portalNear(bot) && poolSeen(bot) ? (run.cast_none ?? 0) + 1 : 0; }
        // (r4) a pool that is used up is struck off: it is not gone back to
        if (/no more lava could/.test(bot.portal_cast?.no_more_lava ?? '')) for (const at of bot.start_pools ?? []) if (at.distanceTo(bot.entity.position) < 48) at.gone = true;
    },
    /** Three diamonds for that, when some are known: see fetchGems. */
    async gems(bot, { num }, left) { await fetchGems(bot, num, left); },
    /** What the pool gives in a short time, for a second portal. A fight in between takes nothing from it but its own time. */
    async carry(bot, { num }, left) {
        const run = bot.start_run, from = Date.now(), most = Math.min(CARRY_MS - run.carry_ms, left());
        try { await mineObsidian(bot, num, () => Date.now() - from > most || bot.health < FIT || isPast(bot, EXTRA_UNTIL)); } finally { run.carry_ms += Date.now() - from; }
        // not when only the time of the call was up: the next one goes on with it
        if (run.carry_ms >= CARRY_MS || (!bot.interrupt_code && Date.now() - from <= most)) run.carried_out = true;
        console.log(`getReadyForNether ${bot.username}: second portal, ${Math.round((run.gem_ms ?? 0) / 1000)} s for diamonds, ${Math.round(run.carry_ms / 1000)} s for obsidian, ${counts(bot).obsidian ?? 0} of it in the pack`);
    },
};

/**
 * Diamonds for the pickaxe that mines a second portal's obsidian: those that were seen first, then a short search. All of it in
 * closed ways, and with its own clock, which goes on in the next call.
 */
export async function fetchGems(bot, num, left, { known = () => diamondsKnown(bot), dig = (wanted, secs, tried) => digOre(bot, 'diamond_ore', wanted, secs, GEMS_FAR, tried), search = (seen, secs) => searchBelow(bot, seen, DEEPEST, secs, { walks: throughCaves(bot) }) } = {}) {
    const run = bot.start_run, from = Date.now(), spent = run.gem_ms ?? 0, tried = run.gems_tried ??= new Set();
    const has = () => counts(bot).diamond ?? 0, goal = has() + num, open = () => known().filter(cell => !tried.has(cell.toString()));
    const rest = () => Math.floor(Math.min(GEMS_MS - spent - (Date.now() - from), left()) / 1000), over = () => rest() < 8 || isPast(bot, EXTRA_UNTIL) || bot.health < FIT;
    try {
        while (has() < goal && !over() && !bot.interrupt_code) {
            await nap(bot, 50);
            const before = tried.size;
            if (!open().length) { if (!await search(() => over() || open().length > 0, rest()) || !open().length) break; } // nothing on this way
            else { await dig(goal - has(), rest(), tried); if (tried.size === before) break; }
        }
    } finally {
        run.gem_ms = spent + Date.now() - from;
        if (!bot.interrupt_code && has() < goal && left() > 10000 && bot.health >= FIT) run.gem_ms = GEMS_MS; // there are none to be had: not once more
        console.log(`getReadyForNether ${bot.username}: diamonds, ${Math.round((Date.now() - from) / 1000)} s, ${has()} in the pack`);
    }
    return has() >= goal;
}

/**
 * Whether three diamonds and their pickaxe are worth staying for at the lit portal: early in the run, with some known or in the pack. The
 * obsidian of a second portal comes out of the frame that stands on the other side (stronghold_way.js); a pool matters only when some is to be carried from here. Asked once, when the portal is lit: what is done beside it before does not use up the time for it.
 * @returns {string} why not, or an empty text.
 */
export function secondPortal(bot, run, { known = () => diamondsKnown(bot).length, pool = () => !!poolSeen(bot, run.carry), deep = () => isDeep(bot) } = {}) {
    const have = counts(bot);
    if (!run.carry && (have.diamond_pickaxe || (have.diamond ?? 0) >= 3)) return ''; // ten seconds at the table, whatever the time
    if (isPast(bot, GEMS_BEFORE)) return `minute ${GEMS_BEFORE} is past`;
    if (!deep()) return 'not under the ground';
    if (!have.diamond_pickaxe && (have.diamond ?? 0) < 3 && !known()) return 'no diamond ore known';
    return !run.carry || pool() ? '' : `no pool of ${run.carry} lava known`;
}

const ORES_TOLD = { diamond: DIAMOND_ORES, iron: ['iron_ore', 'deepslate_iron_ore'], gold: GOLD_ORES, emerald: ['emerald_ore', 'deepslate_emerald_ore'] };
const ORE_IN_REACH = 24, ORE_PASSED = 12, ORES_MOST = 60; // blocks at which one could have been taken; how much further off than at its nearest it counts as passed by; lines in a call
/**
 * For the log only: a line when diamond ore comes into sight, and one for each vein of worth that was near and is left behind, with the reason as it was
 * when the bot was nearest to it. Without it nobody could tell whether a bot had not seen its diamonds or had not wanted them.
 */
export function oreWatch(bot, run, tell, { find = names => seenOres(bot, names, ORE_IN_REACH * 2, 80) } = {}) {
    const veinsSeen = run.ores_seen ??= [];
    let told = 0;
    let self = null; // asked once a beat at the most
    const lava = (cell) => SIX.some(([x, y, z]) => bot.blockAt(cell.offset(x, y, z), false)?.name === 'lava');
    const reason = (kind, cell) => {
        const have = counts(bot), key = cell.toString();
        if (lava(cell)) return 'it lies right beside lava';
        if (isBad(bot, cell)) return 'sculk or a spawner is by';
        if (nearBadAir(bot, cell)) return 'the air ran short there';
        if (kind === 'emerald') return 'of no use for the run';
        if (kind !== 'iron' && !match(have, IRON_PICK)) return 'no iron pickaxe yet';
        if (kind === 'diamond') {
            const far = cell.distanceTo(bot.entity.position) > LATE_GEMS;
            if (have.diamond_pickaxe && far) return `it has a diamond pickaxe, and more are taken only within ${LATE_GEMS} blocks`;
            if ((have.diamond ?? 0) >= 3 && far) return `it has three diamonds, and more are taken only within ${LATE_GEMS} blocks`;
            if (run.skip.has('diamonds')) return 'diamonds were to be left out';
            if (run.shine_tried?.has(key)) return 'it was gone to and not reached';
            if (!run.shine) return 'diamonds in sight are switched off';
            if (!canSeal(bot)) return 'too few blocks for a closed way';
            if (usesToDig(bot) < LOW_USES) return 'its pickaxes are worn';
        }
        if (kind === 'iron') {
            if ((bot.start_veins?.get(key) ?? 0) >= 2) return 'it was gone to twice and not reached';
            if (!ironMissing(self ??= lookAtSelf(bot)).length) return 'all the iron it wants is there';
        }
        if (kind === 'gold' && hasGold({ have, worn: wornBy(bot) })) return 'it has its gold armour';
        return `it was at ${run.step ?? 'nothing'}, health ${Math.round(bot.health)}`;
    };
    return () => {
        self = null;
        const me = bot.entity.position;
        for (const [kind, names] of Object.entries(ORES_TOLD)) for (const vein of veins(find(names))) {
            const old = veinsSeen.find(one => one.kind === kind && vein.some(cell => cell.distanceTo(one.at) < 3));
            if (old) { old.size = Math.max(old.size, vein.length); continue; }
            const at = vein[0], one = { kind, at, size: vein.length, nearest: Infinity, why: '', done: false };
            veinsSeen.push(one);
            if (kind === 'diamond' && told++ < ORES_MOST) tell(`seen: diamond ore (${vein.length}) at ${place(at)}, ${Math.round(at.distanceTo(me))} blocks off, at ${run.step ?? 'nothing'}`);
        }
        for (const one of veinsSeen) {
            if (one.done) continue;
            const block = bot.blockAt(one.at, false), far = one.at.distanceTo(me);
            if (block && !/_ore$/.test(block.name)) { one.done = true; continue; } // taken
            if (block && far < one.nearest - 1) { one.nearest = far; one.why = reason(one.kind, one.at); }
            if (far < one.nearest + ORE_PASSED) continue;
            one.done = true;
            if (one.nearest <= (one.kind === 'diamond' ? GEMS_FAR : ORE_IN_REACH) && told++ < ORES_MOST) tell(`passed by: ${one.kind} ore (${one.size}) at ${place(one.at)}, ${Math.round(one.nearest)} blocks at the nearest: ${one.why}`);
        }
    };
}

const SHINE_S = 120, SHINE_EXTRA_S = 45, SHINE_TRIES = 2; // seconds for it at a time, and how often one is gone to when it was cut on the way
/**
 * Diamond ore is taken whenever it comes into sight, from whatever step, in the tunnels and shafts between them too: with an iron pickaxe, until there are
 * three diamonds for the pickaxe that takes a portal's frame. By a closed way, and the step goes on where it was. closed.js, search.js and the round of
 * getReadyForNether ask `due` and call `take`.
 */
export function diamondAside(bot, run, { left, tell = () => {}, known = () => diamondsKnown(bot), dig = (num, secs, tried, range = GEMS_FAR) => digOre(bot, 'diamond_ore', num, secs, range, tried) }) {
    const tried = run.shine_tried ??= new Set(), cuts = run.shine_cuts ??= new Map();
    let asked = 0, last = false;
    const open = () => {
        const have = counts(bot);
        if (!match(have, /^(iron|diamond|netherite)_pickaxe$/) || run.skip.has('diamonds')) return [];
        // (r4, 29 Dec) with its three, or its pickaxe, those within LATE_GEMS blocks are still taken: one walked past ore it could see, 17 blocks off
        if ((have.diamond ?? 0) >= 3 || have.diamond_pickaxe) return known().filter(cell => !tried.has(cell.toString()) && cell.distanceTo(bot.entity.position) <= LATE_GEMS);
        // (r4) late, only those in plain sight close by: no way of 48 blocks for them when the Nether is due
        const near = isPast(bot, PORTAL_HURRY) && !portalNear(bot) ? LATE_GEMS : Infinity;
        return known().filter(cell => !tried.has(cell.toString()) && cell.distanceTo(bot.entity.position) <= near);
    };
    // (r4, 4.7) hurt, only what lies at its tunnel: within AT_HAND blocks, and no lava beside the ore. Diamond ore one block from its tunnel was
    // left twice at 9 health, because the way to ore was for the healthy only. Two blocks of rock are no way
    const hurt = () => !(bot.health >= LOW_HEALTH);
    const at_hand = (cell) => cell.distanceTo(bot.entity.position.floored()) <= AT_HAND && !SIX.some(([x, y, z]) => /lava/.test(bot.blockAt?.(cell.offset(x, y, z))?.name ?? ''));
    const wide = open, near = () => hurt() ? wide().filter(at_hand) : wide();
    const aside = {
        what: 'diamond ore has come into sight', busy: false,
        due() {
            if (aside.busy || bot.interrupt_code || left() < 20000 || !canSeal(bot) || usesToDig(bot) < LOW_USES || inWater(bot) || (inTheDark(bot) && !isDeep(bot))) return false;
            if (Date.now() - asked < 700) return last;
            asked = Date.now();
            try { return last = near().length > 0; } catch { return last = false; } // between two worlds
        },
        async take() {
            const cells = near(), weak = hurt(), before = counts(bot).diamond ?? 0, began = Date.now(), old = new Set(tried), { step, step_began } = run;
            if (!cells.length) { last = false; return; }
            aside.busy = true;
            Object.assign(run, { step: 'diamonds', step_began: began });
            tell(`diamonds in sight: ${cells.length} ores, the nearest at ${place(cells[0])}, ${Math.round(cells[0].distanceTo(bot.entity.position))} blocks off. To them first`);
            // those beyond the three: each one that is in sight, and a short time for them
            const extra = before >= 3 || !!counts(bot).diamond_pickaxe;
            try { await dig(weak ? cells.length : extra ? cells.length : Math.max(3 - before, 1), Math.max(10, Math.min(extra || weak ? SHINE_EXTRA_S : SHINE_S, Math.floor(left() / 1000))), tried, weak ? AT_HAND + 1 : extra ? LATE_GEMS : GEMS_FAR); } finally {
                // one that was cut on the way is gone to once more, and what was not even tried now is no reason to ask again at once
                if (bot.interrupt_code) for (const key of [...tried].filter(key => !old.has(key))) { cuts.set(key, (cuts.get(key) ?? 0) + 1); if (cuts.get(key) < SHINE_TRIES) tried.delete(key); }
                else if (tried.size === old.size) for (const cell of cells) tried.add(cell.toString());
                Object.assign(run, { step, step_began });
                aside.busy = last = false;
                const line = `diamonds in sight, ${Math.round((Date.now() - began) / 1000)} s (+${(counts(bot).diamond ?? 0) - before} diamond)`;
                run.did.push(line);
                tell(line);
            }
        },
    };
    return aside;
}

const AT_HAND = 3; // blocks from its feet to ore that is taken at any health: two from the wall of its tunnel
const GOLD_ASIDE = 16, GOLD_ASIDE_S = 60; // blocks to gold ore that is taken from within any step, and the seconds for it
/**
 * (r4, 29 Dec) Gold ore within GOLD_ASIDE blocks is taken from whatever step, like the diamonds: until there are four pieces for the boots piglins
 * leave their wearer alone for. The step "gold" alone came too late: one passed gold 2, 3, 8, 13 and 14 blocks off while it was at its pool, went
 * through without, and a piglin knocked it off a bridge into lava.
 */
export function goldAside(bot, run, { left, tell = () => {}, golden = () => { const have = counts(bot); return wornBy(bot).some(name => GILDED.test(name)) || Object.keys(have).some(name => GILDED.test(name)) ? 4 : sum(have, ['raw_gold', 'gold_ingot']) + atWork(bot).filter(job => job.output === 'gold_ingot').reduce((all, job) => all + job.count, 0); },
    known = () => seenOres(bot, GOLD_ORES, GOLD_ASIDE, 40).filter(cell => !nearBadAir(bot, cell) && !isBad(bot, cell) && !SIX.some(([x, y, z]) => bot.blockAt(cell.offset(x, y, z), false)?.name === 'lava')),
    dig = (num, secs, tried) => digOre(bot, 'gold_ore', num, secs, GOLD_ASIDE, tried) }) {
    const tried = run.gold_tried ??= new Set();
    let asked = 0, last = false;
    const open = () => (!match(counts(bot), IRON_PICK) || run.skip.has('gold') || golden() >= 4 ? [] : known().filter(cell => !tried.has(cell.toString())));
    const aside = {
        what: 'gold ore has come into sight', busy: false,
        due() {
            if (aside.busy || bot.interrupt_code || left() < 20000 || !(bot.health >= LOW_HEALTH) || !canSeal(bot) || usesToDig(bot) < LOW_USES || inWater(bot) || (inTheDark(bot) && !isDeep(bot))) return false;
            if (Date.now() - asked < 700) return last;
            asked = Date.now();
            try { return last = open().length > 0; } catch { return last = false; } // between two worlds
        },
        async take() {
            const cells = open(), before = sum(counts(bot), ['raw_gold']), began = Date.now(), size = tried.size, { step, step_began } = run;
            if (!cells.length) { last = false; return; }
            aside.busy = true;
            Object.assign(run, { step: 'gold', step_began: began });
            tell(`gold ore in sight: ${cells.length}, the nearest at ${place(cells[0])}, ${Math.round(cells[0].distanceTo(bot.entity.position))} blocks off. To it first: four pieces make the boots piglins leave you alone for`);
            try { await dig(Math.max(1, 4 - golden()), Math.max(10, Math.min(GOLD_ASIDE_S, Math.floor(left() / 1000))), tried); } finally {
                // gone to once: what was not even tried is no reason to ask again at once
                if (tried.size === size || !bot.interrupt_code) for (const cell of cells) tried.add(cell.toString());
                Object.assign(run, { step, step_began });
                aside.busy = last = false;
                const line = `gold in sight, ${Math.round((Date.now() - began) / 1000)} s (+${sum(counts(bot), ['raw_gold']) - before} raw_gold)`;
                run.did.push(line);
                tell(line);
            }
        },
    };
    return aside;
}

/** Two of them as the one that closed.js, search.js and the round ask: the first that is due is taken. */
export function asides(...all) {
    const list = all.filter(Boolean);
    if (list.length < 2) return list[0] ?? null;
    let now = list[0];
    return {
        get what() { return now.what; },
        get busy() { return list.some(one => one.busy); },
        due() { if (list.some(one => one.busy)) return false; const one = list.find(one => one.due()); if (one) now = one; return !!one; },
        async take() { const one = list.find(one => one.due()) ?? now; now = one; await one.take(); },
    };
}

/** What changed in the pack, in words: "+8 raw_iron, +31 cobblestone". */
function difference(before, after) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].map(name => [name, (after[name] ?? 0) - (before[name] ?? 0)])
        .filter(([, change]) => change > 0).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, change]) => `+${change} ${name}`).join(', ');
}

/** What a player may name to be done first or left out, and the step or steps that it stands for. */
const NAMES = { wood: ['wood'], food: ['animals', 'look'], wool: ['bed'], coal: ['coal'], iron: ['iron'], gold: ['gold', 'gilded'], flint: ['flint'], water: ['water', 'water_known'],
    blocks: ['blocks'], leaves: ['shears', 'leaves'], spare: ['spare'], bed: ['bed'], smelt: ['smelt'], craft: ['craft'], diamonds: ['diamonds', 'diamond_pickaxe', 'obsidian', 'gems', 'carry'], portal: ['portal'] };
export const startSteps = Object.keys(NAMES);
const namesIn = (text) => String(text ?? '').toLowerCase().split(/[\s,;]+/).filter(Boolean);

/** What a step is for. When it brings something else, sand on the way to coal say, it has brought nothing. */
const FOR = { shears: /^shears$/, leaves: /_leaves$/, table: /^crafting_table$/, wood: /_log$/, coal: /^coal$/, iron: /^raw_iron$/, gold: /^raw_gold$/, gilded: /^golden_/, flint: /^flint$/, water: /^water_bucket$/, water_known: /^water_bucket$/, blocks: /^(cobblestone|cobbled_deepslate)$/,
    diamonds: /^diamond$/, gems: /^diamond$/, diamond_pickaxe: /^diamond_pickaxe$/, obsidian: /^obsidian$/, carry: /^obsidian$/, bed: /_bed$/, boat: /_boat$|_raft$/, arrows: /^(arrow|bow)$/, bread: /^bread$/, spare: /_pickaxe$/, pickaxe: /_pickaxe$/, sword: /_sword$/, tools: /^stone_pickaxe$/ };
const MUST = ['tools', 'pickaxe'];  // nothing goes on without them: the call ends
const AWAY = 60, AGAIN_MS = 360000; // a step that was left out is tried again so many blocks away or so much later
const LOW_HEALTH = 10;
// (r4) under this it shuts itself in at once, and with nothing to eat it does only what leaves the cell shut, or goes for food by day. One worked on
// for a minute at 1 health after a cave spider's poison, and the next bite killed it
export const FRAIL_HEALTH = 8;
// (r4, later) but it never sits: by night, or when no food was found, it digs on by closed ways for what the kit lacks. Hunger 15 does not kill, and rock
// is safe. One came back every 25 s with "food first" and did nothing, for minutes
const WELL = 19;                   // to heal up to beside a lit portal, in a minute at most
const FIT = 16;                    // health to go through a portal with: two hard hits, and it can still get away
const TOOL_PLANKS = 12;            // a table, a pickaxe, a sword and the sticks for them, and some to spare

/** Whether what failed at a place may be tried once more: the bot is somewhere else now, or it is long ago. */
const elsewhere = ({ at, when, times }, position) => times < 6 && (at.distanceTo(position) > AWAY || Date.now() - when > AGAIN_MS);

const CUTS = 4;
/** A step that is cut again and again at one place, with nothing done between, is one that brought nothing: another then. */
export function cutHere(bot, run, step) {
    const last = bot.start_cuts, at = bot.entity.position.clone();
    const same = last?.step === step && last.at.distanceTo(at) < BAD_AIR;
    bot.start_cuts = same ? { ...last, times: last.times + 1 } : { step, at, times: 1 };
    if (bot.start_cuts.times < CUTS) return;
    run.failed.set(step, { at, when: Date.now(), times: 2, why: `cut ${CUTS} times in this place` });
    bot.start_cuts = null;
}

const stoneUses = (bot) => bot.inventory.items().filter(item => item.name === 'stone_pickaxe').reduce((all, item) => all + Math.max(0, usesOf(item)), 0);
const IRON_BESIDE = 5; // blocks to iron that is taken on the way to the lava, while the leggings are missing
/** Looks for a pool of lava, and takes the iron along that shows beside the way. */
async function lavaAndIron(bot, left) {
    const end = Date.now() + seconds(left, 300) * 1000, tried = bot.start_veins ??= new Map(), rest = () => Math.round((end - Date.now()) / 1000);
    let made = 0;
    const blunt = () => made < 3 && stoneUses(bot) < 8 && nextStep({ ...lookAtSelf(bot, leftOut(bot.start_run, bot.entity.position)), portal: false }).step === 'pickaxe';
    const beside = () => legsShort(lookAtSelf(bot)) > 0 ? seenOres(bot, ['iron_ore', 'deepslate_iron_ore'], IRON_BESIDE, 20).filter(cell => (tried.get(cell.toString()) ?? 0) < 2 && !nearBadAir(bot, cell)) : [];
    // diamonds for later, two or three right beside the way: the portal itself is cast without
    const gems = () => {
        const have = counts(bot), wants = 3 - (have.diamond ?? 0);
        if (bot.start_run?.shine || !bot.start_run?.gems || wants <= 0 || have.diamond_pickaxe || !match(have, IRON_PICK) || isPast(bot, GEMS_BEFORE)) return [];
        const near = diamondsKnown(bot, IRON_BESIDE).filter(cell => !tried.has(cell.toString()));
        return near.length >= Math.min(2, wants) ? near.slice(0, wants) : [];
    };
    if (!isDeep(bot)) await toDryLand(bot, () => rest() * 1000); // with the bucket just filled it stands in a river or on its bank: a shaft there is flooded
    while (!bot.interrupt_code && rest() > 8) {
        await nap(bot, 50);
        if (blunt()) { made++; await closeIn(bot); if (!bot.interrupt_code) await STEPS.pickaxe(bot); continue; }
        const found = await searchBelow(bot, () => !!poolSeen(bot) || blunt() || beside().length > 0 || gems().length > 0, DEEPEST, rest(), { lava: cells => uncoverPool(bot, cells), walks: throughCaves(bot) }), iron = beside();
        if (!found || bot.interrupt_code) return false;
        const shine = poolSeen(bot) ? [] : gems();
        if (shine.length) {
            for (const cell of shine) tried.set(cell.toString(), 2);
            await collectDry(bot, 'diamond_ore', shine.length, Math.min(20, rest()));
            continue;
        }
        if (poolSeen(bot) || (!iron.length && !blunt())) return true;
        if (!iron.length) continue;
        for (const cell of iron) tried.set(cell.toString(), 2);
        await collectDry(bot, 'iron_ore', Math.min(iron.length, legsShort(lookAtSelf(bot))), Math.min(20, rest()));
    }
    return false;
}

/** Whether what is needed for a portal is missing because steps were given up here, and not because they were to be left out. */
export function heldUp(state, skip = new Set()) {
    const { have, given_up } = state;
    if (state.portal || (state.cast ? canCast(have) : (have.obsidian ?? 0) >= OBSIDIAN_WANTED && have.flint_and_steel)) return false;
    return ['iron', 'smelt', 'coal', 'wood', 'blocks', 'pickaxe', 'craft', 'water', 'flint', 'pour', 'diamonds', 'obsidian', 'portal'].some(step => given_up.has(step) && !skip.has(step));
}

/** (4.9) The gravel that is seen (a clear line from its eyes, see sight.js) within a short walk, dry and out of bad air. The nearest first. */
export function gravelSeen(bot, find = findSeenBlocks) {
    const me = bot.entity.position;
    return find(bot, { matching: [bot.registry.blocksByName.gravel.id], maxDistance: GRAVEL_WALK, count: 40 }).filter(cell => cell.distanceTo(me) <= GRAVEL_WALK && !nearBadAir(bot, cell));
}
/** Some of it: all other gravel that is seen is left alone, so there is no walk further than GRAVEL_WALK. */
async function gravelNear(bot, num, max_seconds) {
    const from = bot.entity.position.clone(), end = Date.now() + max_seconds * 1000, had = counts(bot).gravel ?? 0;
    // one at a time, and what is seen is sorted anew each time from where it began: gravel that comes into view further off is left too
    for (let i = 0; i < num && Date.now() < end - 2000 && !bot.interrupt_code; i++) {
        const cells = findSeenBlocks(bot, { matching: [bot.registry.blocksByName.gravel.id], maxDistance: 64, count: 1500 }), wet = wetCells(bot);
        const exclude = leftAlone(cells, wet, cell => cell.distanceTo(from) > GRAVEL_WALK || nearBadAir(bot, cell) || wet.deep(cell));
        if (exclude.length >= cells.length) break;
        if (!await skills.collectBlock(bot, 'gravel', 1, exclude.length ? exclude : null, Math.max(5, Math.round((end - Date.now()) / 1000)))) break;
    }
    return (counts(bot).gravel ?? 0) > had;
}
/** The flint still to get: seven for 28 arrows and one for the lighter, less what is carried and what went into arrows and the lighter. */
export const flintWanted = (have) => Math.max(0, FLINTS - (have.flint ?? 0) - inArrows(have) - (have.flint_and_steel ? 1 : 0));
/** Whether arrows or the bow can be made now, with a table or the planks for one. */
export function kitMakeable(state) {
    const have = state.have, planks = planksIn(have);
    const bow = state.end_kit !== false && (have.string ?? 0) >= BOW_STRING && !have.bow && (have.stick ?? 0) + 2 * planks >= 3;
    return (arrowsFrom(state) > 0 || bow) && !!(have.crafting_table || planks >= TABLE);
}
/**
 * (4.9) "arrows_early": what there is to do for the bow and the arrows between two steps, 'flint', 'craft' or null. On the land before the first
 * way down, by day, with a minute of the call left and while its two minutes (kept on the bot, over all calls) are not used up. Flint only where
 * gravel is carried or seen within GRAVEL_WALK: nothing is looked for. Off: never.
 */
export function arrowsEarlyDue(bot, run, left, { state = null, seen = gravelSeen, deep = isDeep } = {}) {
    if (!on('arrows_early') || !String(bot.game?.dimension ?? '').includes('overworld') || !byDay(bot) || deep(bot) || run?.went_down) return null;
    if ((bot.arrows_early_ms ?? 0) > ARROWS_EARLY_MS - EARLY_LAST || left() < EARLY_LEFT) return null;
    state ??= { ...lookAtSelf(bot), end_kit: run?.end_kit !== false };
    if (flintWanted(state.have) > 0 && ((state.have.gravel ?? 0) > 0 || seen(bot).length > 0)) return 'flint';
    return kitMakeable(state) ? 'craft' : null;
}
/** That stop: the 'flint' step with gravel from near by only, and the 'arrows' step. Its time goes off the two minutes, and it has a line of its own. */
export async function arrowsEarlyStop(bot, run, what, left, { steps = STEPS, self = lookAtSelf, tell = (text) => console.log(`getReadyForNether ${bot.username}: ${text}`) } = {}) {
    const began = Date.now(), before = counts(bot), spent = bot.arrows_early_ms ?? 0;
    Object.assign(run, { step: 'arrows_early', step_began: began });
    const rest = () => Math.min(left() - EARLY_LEFT / 2, ARROWS_EARLY_MS - spent - (Date.now() - began));
    await quietly(bot, async () => {
        if (what === 'flint') await steps.flint(bot, { num: flintWanted(before), near: true }, rest);
        if (!bot.interrupt_code && kitMakeable({ ...self(bot), end_kit: run.end_kit !== false })) await steps.arrows(bot, {}, rest);
    });
    const have = counts(bot), flint = (have.flint ?? 0) - (before.flint ?? 0), arrows = (have.arrow ?? 0) - (before.arrow ?? 0), bow = !before.bow && !!have.bow;
    const gained = flint > 0 || arrows > 0 || bow || (have.gravel ?? 0) > (before.gravel ?? 0);
    // a stop that brought nothing costs twenty seconds at least: the same gravel is not tried for ever
    bot.arrows_early_ms = spent + Math.max(Date.now() - began, gained ? 0 : EARLY_LEAST);
    const line = `ARROWS EARLY: took ${Math.max(0, flint)} flint (${have.flint ?? 0} carried, ${have.gravel ?? 0} gravel) / ${have.feather ?? 0} feathers kept / ${have.string ?? 0} string / ${bow ? 'bow made' : have.bow ? 'bow carried' : 'no bow yet'} / ${arrows > 0 ? `${arrows} arrows made, ` : ''}${have.arrow ?? 0} arrows; ${Math.round(bot.arrows_early_ms / 1000)} s of its ${ARROWS_EARLY_MS / 1000}`;
    run.did?.push(line);
    tell(line);
    return line;
}

const STRING_LEFT = 90000; // of the call, or a fight for it would run over its end
/**
 * String for the bow, from a spider or a cobweb close by: between two steps up on the land, not in the dark without armour, and
 * not from a lit portal. string.js says when it is worth it. Whether it is due now.
 */
// (r4) under the ground too, where the spiders and the cobwebs are, for a bot that takes open ways there: no run that was kept ever had one string
export const stringDue = (bot, left, { near = stringNear, deep = isDeep } = {}) => left() >= STRING_LEFT && (deep(bot) ? goesOpen(bot) : !inTheDark(bot)) && !portalNear(bot) && !!near(bot);
export async function stringStop(bot, take = takeString) {
    Object.assign(bot.start_run, { step: 'string', step_began: Date.now() });
    await quietly(bot, () => take(bot));
    const line = `string ${Math.round((Date.now() - bot.start_run.step_began) / 1000)} s. ${lastLine(bot.start_said)}`;
    bot.start_run.did.push(line);
    console.log(`getReadyForNether ${bot.username}: ${line}`);
}

/** How a bot leaves a place where nothing is left to do. Without shield and chestplate that is closed under the ground and by night, always: the land by day is the only open way. */
export const wayOn = ({ deep, sealable, armed, day }) => deep ? (sealable || armed ? 'tunnel' : 'blocks') : armed || day ? 'land' : 'down';

/** To another place: under the ground by a walled tunnel, always on in the same direction until there is no way, else over land. */
async function moveOn(bot, left) {
    if (bot.start_run) Object.assign(bot.start_run, { step: 'a way to another place', step_began: Date.now() }); // it said "pickaxe" for a minute, and was cut for hanging
    if (walledByOvens(bot)) await takeUpOvens(bot, { full: true });
    const by = () => wayOn({ deep: isDeep(bot), sealable: canSeal(bot), armed: goesOpen(bot), day: byDay(bot) });
    if (by() === 'blocks') await stockUp(bot, left() / 1000);
    if (bot.interrupt_code || by() === 'blocks') return;
    if (by() === 'land') return void await lookFurther(bot, left);
    if (by() === 'down') { const y = bot.entity.position.y - 12; return void await sinkShaft(bot, y, () => left() < 30000); }
    const me = bot.entity.position.clone(), way = bot.start_way ??= Math.floor(Math.random() * 4), [x, z] = [[1, 0], [0, 1], [-1, 0], [0, -1]][way & 3];
    await skills.digTunnel(bot, Math.floor(me.x) + 40 * x, Math.floor(me.y), Math.floor(me.z) + 40 * z, canSeal(bot), seconds(left, 75));
    if (me.distanceTo(bot.entity.position) <= 20) bot.start_way++;
}

/** What the planner has to know of a run, beside what is seen. */
const LOG_MS = 6000; // that a log takes by hand among trees, the way to the next tree with it
/** The time that went into wood beyond what the logs were worth: where trees stand far apart it adds up, and the stage ends all the same. */
export const bareAfter = (before, took, logs, walked = 0) => Math.max(0, before + Math.max(0, took - walked) - LOG_MS * Math.max(0, logs)); // (r4) the walks on for trees (`walked`) are no wood missed

const LIES_NEAR = 32;
/** The obsidian that was seen near by, but for the frame of a portal. */
const liesNear = (bot) => findSeenBlocks(bot, { matching: bot.registry.blocksByName.obsidian.id, maxDistance: LIES_NEAR, count: 60 }).filter(cell => !bot.portal_cast?.site || cell.distanceTo(bot.portal_cast.site.corner) > 8);
/** (r4) On the land, how far the nearest leaves are, when there are enough in sight to be worth the shears: else null. */
export function leavesNear(bot, find = findSeenBlocks) {
    if (isDeep(bot) || !bot.registry?.blocksArray) return null;
    const ids = bot.registry.blocksArray.filter(block => /_leaves$/.test(block.name)).map(block => block.id);
    const cells = find(bot, { matching: ids, maxDistance: LEAVES_NEAR, count: LEAVES_SEEN });
    return cells.length < LEAVES_SEEN ? null : Math.min(...cells.map(cell => cell.distanceTo(bot.entity.position)));
}

/** (r4) Whether the report is to say nothing but to go through: a lit portal, late, and the routine at its end. */
export const goNow = (state, through) => !!(through && state.portal && state.hurry && !state.frail);

/** How far the nearest pool is that it remembers, or null. */
const poolAt = (bot) => { const at = bot.entity?.position ? poolsKnown(bot)[0] : null; return at ? at.distanceTo(bot.entity.position) : null; };

export const planOf = (bot, run) => ({ cast_none: run.cast_none ?? 0, hurry: isPast(bot, PORTAL_HURRY), past_late: isPast(bot, PORTAL_LATE), hurry_over: (run.hurry_ms ?? 0) >= HURRY_MS, door_over: (run.door_ms ?? 0) >= DOOR_STONE_MS, wall_over: (run.wall_ms ?? 0) >= WALL_STONE_MS, ...(run.carry || !bot.game ? {} : { frame_short: frameShort(bot) }), lava_out: /no more lava could/.test(bot.portal_cast?.no_more_lava ?? ''), pool_at: poolAt(bot), frail: (bot.health ?? 20) < FRAIL_HEALTH && !canHeal(bot), starved: (bot.health ?? 20) < LOW_HEALTH && !canHeal(bot), below: bot.entity?.position ? belowLand(bot) : 0, end_kit: run.end_kit !== false, late: isPast(bot, FLINT_BEFORE), lean: run.lean !== false, wood_along: run.wood_along ?? 0, pick_stone: run.pick_stone ?? 0, shears: !!run.shears, leaves_first: bot.leaves_first !== false, leaves_near: run.shears && match(counts(bot), /_leaves$/) <= LEAVES_WANTED - LEAVES_WORTH ? leavesNear(bot) : null, boats: run.boats, treeless: run.bare_ms > STAGES[0][1] * 1000 && !(bot.start_wood_spiral && bot.registry && logsSeen(bot).length), legs_over: run.legs_ms > 0, shine: !!run.shine, lies: run.shine && counts(bot).diamond_pickaxe ? liesNear(bot).length : 0, water_dug: !!run.water_dug, keep: INGOTS_KEPT, pool: run.pool_known, gems_over: run.gems_ms > 0, cast: run.cast, stocked: run.stocked, second: !!run.second && (!isPast(bot, EXTRA_UNTIL) || (counts(bot).diamond ?? 0) >= 3), gems_spent: (run.gem_ms ?? 0) >= GEMS_MS - 10000, ...{ poured: run.poured || !!bot.portal_cast?.no_more_lava }, ...(run.carry ? { carry: run.carry, carried_out: run.carried_out, frame_short: frameShort(bot), } : {}) });

/** Which steps are left out at this moment. One that failed here may do at another place, so it is not left out for good. */
/** Stone pickaxes to make at once when the old ones are worn, up to three: they do for iron ore, and the ingots are for the armour. The planks for the shield stay. */
export function picksToMake(have) {
    const spare = Math.max(0, planksIn(have) - (have.shield ? 0 : 6) - (have.crafting_table ? 0 : TABLE) - STICKS_KEPT / 2);
    const most = Math.min(3, Math.floor(sum(have, ['cobblestone', 'cobbled_deepslate']) / 3), Math.floor(((have.stick ?? 0) + 2 * spare) / 2));
    return Math.max(most, sum(have, ['cobblestone', 'cobbled_deepslate']) >= 3 ? 1 : 0);
}

/** With a new pickaxe in the pack the ways that were shut and the steps that were given up for want of one are open again. */
export function freshPickaxe(bot, run) {
    const uses = usesToDig(bot), before = bot.start_dig_uses;
    bot.start_dig_uses = uses;
    if (before === undefined || !(uses > before + LOW_USES)) return false;
    if (bot.start_search) bot.start_search.shut = [];
    for (const step of ['iron', 'diamonds', 'obsidian', 'pour', 'gold', 'coal', 'blocks']) if (run.failed.get(step)?.times < 9) run.failed.delete(step);
    return true;
}

/** The time that went into the search for food: not the climb to where it is, which alone can take longer. Where there was no way up from the portal it is over. */
export const foodMs = (before, spent, climb, no_way_up = false) => no_way_up ? Infinity : before + spent - climb;

export function leftOut(run, position, before_down = false, hungry = false) {
    const out = new Set(run.skip);
    // (r4) before the first way down food is a must: no word of the player's leaves it out
    if (before_down) { out.delete('look'); out.delete('animals'); }
    // (r4) before the first way down two tries that brought nothing do not end the search for food either: only a hunt that came to nothing more than
    // MOST_TIMES times in one call (9) leaves it out in that place, so that an animal behind a wall, or no land to walk to, is no endless loop.
    // "No land to walk to in any direction" twice within a second put the food off at minute 4.5, and the four minutes never ran
    // (r4, 4.7b) and under FOOD_DOWN meals (`hungry`) not that either: nine looks in one place change the heading, they open no way down
    // but where nine more on the new heading brought nothing either (run.no_land) the looking is over in that place: the call ends, and stays up
    const no_land = !!run.no_land && flat(run.no_land, position) < AWAY;
    const must_eat = (step, failure) => before_down && (step === 'look' || step === 'animals') && ((hungry && !(no_land && step === 'look')) || failure.times < 9);
    for (const [step, failure] of run.failed) if (failure.times >= 2 && !elsewhere(failure, position) && !must_eat(step, failure)) out.add(step);
    // (r4) with not one meal, raw or cooked, twice as long: down there nothing heals it. One went down so, stood at 9 health and was killed
    const more = run.no_food ? 2 : 1;
    // (r4) and before the first way down only this ends it: FIRST_FOOD_MS of looking with no animal seen. One that is in sight is always gone for
    // (4.7) nor that: no time of looking ends it here. foodFirst lets it down after FIRST_FOOD_MS with FOOD_DOWN meals, and with fewer it looks on
    // (r4, 4.7b) tools that brought nothing on the land wait for TOOLS_ON blocks of new land while food comes first: it looks on meanwhile
    if (before_down && run.food_first && run.tools_none && flat(run.tools_none, position) < TOOLS_ON) out.add('tools');
    if (before_down) return out;
    if (run.looks >= 4 * more) out.add('look');
    if (run.food_ms > more * FOOD_MS && !run.weak) out.add('look').add('animals');
    return out;
}

/** (r4) Whether the first way down is still to come: no iron in the pack yet, no lit portal near, and the step "iron" never begun.
 *  (4.7) Under the ground too: one was in a cave for the stone of its tools, and there the food rule no longer asked. */
export function beforeDown(bot, run) {
    if (run?.went_down) return false;
    const have = counts(bot);
    return !((have.raw_iron ?? 0) + (have.iron_ingot ?? 0) + match(have, IRON_PICK) > 0) && !portalNear(bot);
}

/**
 * (r4, 4.7) Whether food comes before anything that leads down: before the first way down (`before_down`, see beforeDown), with fewer than
 * FOOD_LEAST meals, raw ones and those in a furnace too. By night as well: then it waits shut in on the land. One limit: after FIRST_FOOD_MS
 * of looking by day (`look_ms`) FOOD_DOWN meals do. It should never have to go back up for food.
 */
export function foodFirst(state, before_down, look_ms = 0) {
    const { have, smelting, portal = false, given_up = new Set() } = state;
    // "look" is given up only by the cap of one call in one place (leftOut), where there is no land to walk to: then it can not be had here
    if (!before_down || portal) return false;
    if ((have.raw_iron ?? 0) + (have.iron_ingot ?? 0) + (smelting?.iron ?? 0) + match(have, IRON_PICK) > 0) return false;
    const food = mealsIn(have) + sum(have, RAW_FOOD) + (smelting?.food ?? 0);
    // (r4, 4.7b) and under FOOD_DOWN meals that cap opens no way down either
    if (given_up.has('look')) return food < FOOD_DOWN;
    return food < (look_ms >= FIRST_FOOD_MS ? FOOD_DOWN : FOOD_LEAST);
}

/** (r4, 4.7) What is said, in the log and in the status line, when the looking is used up and it still has too few meals to go down with. Else null. */
export function foodHeld(state, look_ms = 0) {
    if (!state.food_first || look_ms < FIRST_FOOD_MS) return null;
    const food = mealsIn(state.have) + sum(state.have, RAW_FOOD) + (state.smelting?.food ?? 0);
    return `FOOD FIRST: ${food} meals after ${Math.round(look_ms / 60000)} minutes of looking, under the ${FOOD_DOWN} it goes down with. It looks on and does not go down: decide about the run`;
}

/** (r4, 4.7b) Fewer than FOOD_DOWN meals in the pack, raw ones too: nothing but more time of looking helps, and no failed look opens the way down. */
export const isHungry = (have) => mealsIn(have) + sum(have, RAW_FOOD) < FOOD_DOWN;

/** (r4, 4.7b) What is said, in the log and the status line, when nine looks in one place brought nothing and it has too few meals to go down with. */
const NO_LAND = 'FOOD FIRST: no land to walk to from here on any heading, and too few meals to go down with. It does not go down: cross the water, or decide about the run';

export const foodTurned = (have) => `FOOD FIRST: ${mealsIn(have) + sum(have, RAW_FOOD)} meals, under the ${FOOD_DOWN} it goes down with, and nine looks in one place brought nothing. It does not go down: the heading is changed and it looks on`;

/** (r4, 4.7) The lowest y that stone for the tools is taken from while food comes first: FOOD_DEPTH under the land it stood on last. Else none. */
export function stoneFloor(bot, run = bot.start_run) {
    const land = bot.start_land ?? bot.entity?.position?.y;
    return run?.food_first && Number.isFinite(land) ? Math.floor(land) - STONE_DEPTH : -Infinity;
}

const place = (at) => `(${Math.floor(at.x)}, ${Math.floor(at.y)}, ${Math.floor(at.z)})`;

/**
 * How getReadyForNether stands, in a few short lines, or null when it is not running. May be read at any time.
 */
export function startStatus(bot) {
    const run = bot.start_run;
    if (!run?.active) return null;
    const before_down = beforeDown(bot, run);
    const state = { ...lookAtSelf(bot, leftOut(run, bot.entity.position, before_down, isHungry(counts(bot)))), ...planOf(bot, run) };
    state.food_first = foodFirst(state, before_down, run.look_ms ?? 0) && (run.no_way_up ?? 0) < NO_WAY_UP;
    state.below = belowLand(bot);
    const now = Date.now();
    const held = foodHeld(state, run.look_ms ?? 0) ?? (state.food_first && run.food_turned && now - run.food_turned.when < 120000 ? run.food_turned.text : null);
    const wrong = run.wrong.filter(({ when }) => now - when < 60000);
    const given_up = new Set([...state.given_up, run.step]);
    return [`getReadyForNether is at work since ${Math.round((now - run.began) / 6000) / 10} min, health ${Math.round(bot.health ?? 20)}.`,
        `Now: ${run.step ?? 'looking'}, for ${Math.round((now - run.step_began) / 1000)} s, at ${place(bot.entity.position)}.`,
        `Done: ${run.did.slice(-6).join('; ') || 'nothing yet'}.`,
        `Missing: ${stillMissing(state).join(', ') || 'nothing'}. ${stageOf(state)}`.trim(),
        `Went wrong in the last minute: ${wrong.map(({ text }) => text).join('; ') || 'nothing'}.`,
        `Then: ${run.first && !firstWaits(run.first, state) ? run.first : nextStep({ ...state, given_up }).step}${firstWaits(run.first, state) ? ` (food first, then ${run.first} as asked)` : ''}.${held ? ` ${held}.` : state.food_first ? ` Food comes before the way down: ${mealsIn(state.have) + sum(state.have, RAW_FOOD)} of ${FOOD_LEAST} meals.` : ''}`].join('\n');
}

/**
 * Takes a change of plan while getReadyForNether runs. It counts from the next step on: the one it is at is finished.
 * @returns {string} what was taken, for the player to read.
 */
export function steerStart(bot, { first = null, skip = null, stop = false } = {}) {
    const run = bot.start_run;
    if (!run?.active) return 'getReadyForNether is not running.';
    const said = steer(run, first, skip);
    if (stop) { run.stop = true; said.push('it ends after this step'); }
    return `${said.join('; ') || 'Nothing changed'}. It is at ${run.step ?? 'looking'} now, for ${Math.round((Date.now() - run.step_began) / 1000)} s, and finishes that before.`;
}

function steer(run, first, skip) {
    const said = [], unknown = [...namesIn(first), ...namesIn(skip)].filter(name => !NAMES[name]);
    if (unknown.length) said.push(`Unknown: ${unknown.join(', ')}. The steps are ${startSteps.join(', ')}`);
    const left = namesIn(skip).filter(name => NAMES[name]);
    for (const name of left) for (const step of NAMES[name]) run.skip.add(step);
    if (left.length) said.push(`Left out: ${left.join(', ')}`);
    const next = namesIn(first).find(name => NAMES[name]);
    if (next) {
        run.first = NAMES[next][0];
        for (const step of NAMES[next]) { run.skip.delete(step); run.failed.delete(step); }
        said.push(`First: ${next}`);
    }
    return said;
}

const LEADS_DOWN = ['iron', 'coal', 'gold', 'water', 'water_known', 'blocks', 'diamonds', 'gems', 'carry', 'obsidian', 'pour', 'pool', 'portal'];
/**
 * (r4, 4.7) Whether a step that was asked for first waits for the food: while food comes first (foodFirst), all that leads down does. A model said "first: iron" at minute 6 with three meals, and the step "iron" is what ends the search for food.
 */
export const firstWaits = (first, state) => !!first && !!state.food_first && LEADS_DOWN.includes(first);

/** (r4, 4.7) What "portal" asked for first comes to with nothing to build it of: the lava, when there is all to cast with, else the plan as it stands. */
export const lavaFirst = (state, planned = nextStep(state)) => (state.uses && canCast(state.have) && !state.food_first && !state.given_up?.has('pour') ? { step: 'pour' } : planned);

/** The step a player asked for first, with a number when it takes one. */
function askedFor(run, state) {
    const step = run.first, have = state.have;
    run.first = null;
    const planned = nextStep(state);
    if (planned.step === step || (step === 'diamonds' && ['gems', 'carry'].includes(planned.step))) return planned;
    // (r4, 4.7) "portal" or "obsidian" with no pool known and too little obsidian to build with is the search for lava at its level, or what the
    // plan has before it. The step "portal" looks for a place to build: one asked for it at y -41 with 0 obsidian, and was led up to y 33 in 162 s
    if (['portal', 'obsidian'].includes(step) && !state.portal && !state.pool && (have.obsidian ?? 0) < OBSIDIAN_WANTED && state.frame_short == null) return lavaFirst(state, planned);
    const num = { wood: 4, coal: 4, gold: 4, iron: Math.max(4, ironMissing(state).reduce((all, [, count]) => all + count, 0) - (have.raw_iron ?? 0) - (have.iron_ingot ?? 0) - state.smelting.iron),
        blocks: (have.cobblestone ?? 0) + (have.cobbled_deepslate ?? 0) + 32, spare: 1, diamonds: Math.max(1, 3 - (have.diamond ?? 0)) }[step];
    return num ? { step, num } : { step };
}

/** Back to where it stood at its furnaces, by its own closed tunnels where it is under the ground. */
async function toStove(bot) {
    const at = bot.start_stove;
    if (at && isDeep(bot) && at.distanceTo(bot.entity.position) > 4 && at.distanceTo(bot.entity.position) < 80) await goClosed(bot, at, 1);
}

const SHELTER_MS = 15000;
/**
 * (r4) Shot at by an archer under the ground: the side the arrows come from is closed first, then the rest, then it eats, and only then the work goes on.
 * The danger alarm leaves it to that for 20 s (wake.js, bot.sheltering): one was cut twice in 14 s with a skeleton shooting, fought by hand at
 * 8 health with 15 meals in the pack, and was shot dead. Returns whether it did so.
 */
export async function shelterFirst(bot, { archer = () => skills.archerInSight(bot, 16), open = () => gaps(bot), shut = cell => plug(bot, cell), bury = () => skills.digIn(bot), eat = () => skills.eatToHeal(bot), deep = () => isDeep(bot) } = {}) {
    const shot = Date.now() - (bot.lastDamageTime ?? 0) < 10000;
    const foe = deep() && (shot || bot.health < CAVE_HEALTH) ? archer() : null;
    if (!foe?.position || bot.interrupt_code) return false;
    bot.sheltering = Date.now();
    try {
        bot.pathfinder?.setGoal?.(null);
        const nearest = (a, b) => a.distanceTo(foe.position) - b.distanceTo(foe.position);
        for (const cell of open().sort(nearest)) { if (bot.interrupt_code) return true; await shut(cell); }
        if (open().length && !bot.interrupt_code) await bury(); // no cell to close, in a cave: dug in on the spot
        for (const end = Date.now() + SHELTER_MS; bot.health < CAVE_HEALTH && Date.now() < end && !bot.interrupt_code;) {
            if (bot.food < 18 && !await eat()) break;
            await nap(bot, 400);
        }
    } finally { bot.sheltering = 0; }
    return true;
}

/** Whether health comes back here at all: by itself from hunger 18 on, below that only with something to eat. */
const canHeal = (bot) => mealsIn(counts(bot)) > 0 || sum(counts(bot), RAW_FOOD) > 0 || bot.food >= 18;

/**
 * Low on health: closes itself in while something still hurts it, lets poison pass, and heals if anything can. Whatever comes
 * of it, the work goes on: a start that only says "heal first" to one that can not is over for good. run.weak is what is left.
 */
export async function mend(bot, run, { calm = 4000, longest = 45000 } = {}) {
    run.weak = null;
    if (!(bot.health < LOW_HEALTH)) return;
    const quiet = () => Date.now() - (bot.lastDamageTime ?? 0) > calm;
    const by = recentHits(bot);
    if (!quiet() || canHeal(bot) || bot.health < FRAIL_HEALTH) { // (r4) under 8 always
        await quietly(bot, async () => { try { await skills.digIn(bot); } catch (err) { skills.log(bot, err.message); } });
        const until = Date.now() + longest;
        while (!quiet() && Date.now() < until && !bot.interrupt_code) await new Promise(resolve => setTimeout(resolve, 250));
        if (canHeal(bot) && !bot.interrupt_code) await quietly(bot, () => STEPS.heal(bot));
    }
    if (!(bot.health < LOW_HEALTH) || bot.interrupt_code) return;
    run.weak = `HEALTH IS ${Math.round(bot.health)} of 20 and ${canHeal(bot) ? 'did not come back in a minute of waiting' : `nothing heals it: nothing to eat, and at hunger ${bot.food} of 20 health does not come back by itself (from 18 on it does)`}.${by ? ` Hurt by: ${by}.` : ''} FOOD is what is missing: animals on the surface by day, or a chest. It goes on all the same, for food first where it can, under the ground only through rock and not through open caves. Step in if you know where food is.`;
}

/** (r4) Whether the things of a death still lie there for more than half a minute, and the bag holds no iron pickaxe: then they are what it had. */
export function thingsLie(bot, death, judge = judgeDeath) {
    if (bot.inventory.items().some(item => IRON_PICK.test(item.name))) return false;
    // (r4) not into lava with empty hands, not where they lie in another world (judgeDeath: not possible from here), and not with less time
    // left than the way takes: "NOW, with no tools first" was said whatever the way was
    if (death?.lava || death?.by_lava) return false;
    try { const verdict = judge(bot, death); return verdict.left > 30 && !verdict.lost && verdict.possible !== false && !(verdict.seconds > verdict.left - 10); } catch (err) { return false; }
}

export async function getReadyForNether(bot, max_minutes = 9, first = null, skip = null, { carry = 0, gems = true, cast_ms = CAST_MS, boats = 0, open_when_armed = true, caves = 'walk', shine = true, water_first = true, ore_log = true, shears = true, wood_along = WOOD_ALONG, pick_stone = PICK_STONE, lean = true, end_kit = true } = {}) {
    /**
     * From empty hands to all that the Nether takes, in one go: wood, stone tools, food and wool from animals in sight by
     * day, coal or planks to burn, iron, smelting in several furnaces, iron pickaxe, sword, shield, iron chestplate, leggings if there is
     * iron for them, two buckets (one of water), flint and steel, a bed if there is wool, then the lava deep down and the portal cast from it,
     * or, when that fails, three diamonds, a diamond pickaxe and 10 obsidian, 192 blocks for tunnels and the portal, built and lit down there. Looks each time at what you have and goes on from there, so give it again after a cut
     * or when it has ended, or do a step yourself in between; after a death fetch your things with recoverItems first. A step
     * that brings nothing is put off and the next one done. Then enterNetherPortal.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} max_minutes, when to stop and say how far it got. Defaults to 9.
     * @param {string} first, a step to do first: wood, food, wool, coal, iron, gold, flint, water, blocks, spare, bed, smelt, craft, diamonds or portal. Defaults to null.
     * @param {string} skip, steps to leave out, with commas between them, like "wool, gold". "diamonds" leaves out the obsidian too: the portal is then cast from a lava pool, which often does not work out. Defaults to null.
     * @returns {Promise<boolean>} true if nothing is missing, or only what could not be found and a portal can do without.
     * @example
     * await skills.getReadyForNether(bot);
     **/
    if (!String(bot.game.dimension).includes('overworld')) {
        skills.log(bot, 'This is for the overworld.');
        return false;
    }
    // (r4) who died up here goes back for its things at once: new tools first cost the minute the things had left. Said once for each death
    const fallen = first ? null : (bot.belongings?.deaths ?? []).findLast(death => /overworld/.test(death.dimension));
    if (fallen && bot.told_way_back !== fallen && thingsLie(bot, fallen)) {
        bot.told_way_back = fallen;
        let where = '';
        try { where = describeDeath(bot, fallen); } catch (err) { /* said without the place then */ }
        skills.log(bot, `NOT BEGUN: you died, and your things still lie there. ${where} Give recoverItems NOW, before anything else: make no tools first and fetch nothing, take only what lies on your way. If they are gone for good, give getReadyForNether again: it begins then.`);
        return false;
    }
    // who died in the Nether has a portal and, for a few minutes, all its things over there: that is quicker than a second kit
    const heap = (bot.belongings?.deaths ?? []).findLast(death => /nether/.test(death.dimension)), door = bot.known_portals?.overworld;
    if (heap && door && bot.told_way_back !== heap && !first) {
        bot.told_way_back = heap;
        skills.log(bot, `NOT BEGUN: you died in the Nether, and your things lie there. Do not make the whole kit and a second portal again. Take 2 pickaxes, a sword, 64 blocks and what food is at hand, go through the portal you know at ${place(door)} (goToCoordinates, enterNetherPortal), then recoverItems over there. If they are gone for good, give getReadyForNether again: it begins then.`);
        return false;
    }
    const end = Date.now() + max_minutes * 60000;
    const left = () => end - Date.now();
    // what failed where is kept from call to call, so that the next one does not begin with the same again
    // (r4, 29 Dec) not over a death: what was given up, and the food that was looked for, belong to the life before. One came back with nothing, was
    // told READY because its steps were still given up, and the food before the first way down was not asked for again
    const deaths = bot.belongings?.deaths?.length ?? 0, prior = bot.start_run;
    // Only when the list grew: it shrinks as things are fetched or rot. And who died in the Nether is not held up for food: its things lie over there
    const in_nether = /nether/.test(bot.belongings?.deaths?.at(-1)?.dimension ?? '');
    const old = prior && deaths > (prior.deaths ?? deaths) ? { ...prior, failed: undefined, looks: 0, food_ms: 0, look_ms: 0, ...(in_nether ? {} : { went_down: false, down_short: null, foraging: false }) } : prior;
    bot.open_when_armed = open_when_armed;
    bot.water_first = !!water_first;
    bot.caves = CAVES.includes(caves) ? caves : 'walk'; // (r4) walk: 0 deaths of 8 and the quicker kit in a practice job, look had 2
    const run = bot.start_run = { deaths, active: true, began: Date.now(), step: null, step_began: Date.now(), did: [], wrong: [], skip: new Set(), first: null, stop: false, failed: old?.failed ?? new Map(), looks: old?.looks ?? 0, food_ms: old?.food_ms ?? 0, look_ms: old?.look_ms ?? 0, went_down: old?.went_down ?? false, down_short: old?.down_short ?? null, at_portal: old?.at_portal ?? false, foraging: old?.foraging ?? false, food_first: old?.food_first ?? false, tools_none: old?.tools_none ?? null, no_land: old?.no_land ?? null, stocked: old?.stocked ?? false, treeless: old?.treeless ?? 0, bare_ms: old?.bare_ms ?? 0, cast: false,
        carry, gems, cast_ms, boats, end_kit: end_kit !== false, lean: lean !== false, shears: !!shears, wood_along: Math.max(0, Number(wood_along) || 0), pick_stone: Math.max(0, Number(pick_stone) || 0), ores_seen: old?.ores_seen, shine, shine_tried: old?.shine_tried, shine_cuts: old?.shine_cuts, pool_known: old?.pool_known ?? false, gems_ms: old?.gems_ms ?? 0, legs_ms: old?.legs_ms ?? 0, small: old?.small ?? [], water_dug: old?.water_dug ?? false, by_water: old?.by_water ?? false, by_cave: old?.by_cave ?? false, poured: old?.poured ?? false, carried_out: old?.carried_out ?? false, carry_ms: old?.carry_ms ?? 0, gem_ms: old?.gem_ms ?? 0, second: old?.second ?? false, gems_tried: old?.gems_tried, pool_told: old?.pool_told ?? false, pool: old?.pool ?? null };
    const said = steer(run, first, skip);
    if (said.length) skills.log(bot, `${said.join('. ')}.`);
    const walks = {}, times = {};
    // several bots may write to one log
    const tell = (text) => console.log(`getReadyForNether ${bot.username} ${new Date().toTimeString().substring(0, 8)}: ${text}`);
    // read and steered from outside while it runs, by whoever asks the player whether to carry on
    const job = bot.long_job = { name: 'getReadyForNether', steps: startSteps, status: () => startStatus(bot), change: (change) => steerStart(bot, change) };
    let why_ended = 'Its time was up';
    bot.aside = asides(shine ? diamondAside(bot, run, { left, tell }) : null, goldAside(bot, run, { left, tell }));
    const look = () => {
        run.cast = run.skip.has('diamonds');
        const before_down = beforeDown(bot, run);
        const state = { ...lookAtSelf(bot, leftOut(run, bot.entity.position, before_down, isHungry(counts(bot)))), ...planOf(bot, run), weak: !!run.weak, foraging: !!run.foraging };
        // (r4, 4.7) food before the first way down: no step leads further under the land than FOOD_DEPTH, and from further down it goes back up
        state.food_first = run.food_first = foodFirst(state, before_down, run.look_ms ?? 0) && (run.no_way_up ?? 0) < NO_WAY_UP;
        state.below = belowLand(bot);
        state.foe = state.food_first && isDeep(bot) && !!enemyNear(bot, 16);
        return state;
    };
    const wrong = (step, text) => { run.wrong.push({ when: Date.now(), text: `${step} at ${place(bot.entity.position)}: ${text}` }); };
    let health = bot.health, cut_at = 0, beats = 0;
    const watchOres = ore_log ? oreWatch(bot, run, tell) : null;
    watchMagma(bot);
    // sculk or spawners that come into view end the way that is walked at once
    const wary = setInterval(() => { try { if (noteBad(bot) && isDeep(bot)) { bot.pathfinder?.setGoal?.(null); tell('sculk or a spawner in view: round it, closed'); } } catch { /* between two worlds */ } }, 500);
    // (r4) and so does health under 16 under the ground, whatever step is on: from there only closed ways
    // not once the command is cut: then a reflex walks, and a flight is not to be ended
    let weak_told = 0;
    const frail = setInterval(() => { try { if (!bot.interrupt_code && walksTooWeak(bot)) { bot.pathfinder.setGoal(null); if (Date.now() - weak_told > 20000) { weak_told = Date.now(); tell(`health ${Math.round(bot.health)} under the ground, in ${run.step}: the open way is ended, closed ones from here`); } } } catch { /* between two worlds */ } }, 250);
    // (r4) under 8 health a tunnel or a search that is on ends, and closes round the bot, unless it is the way to food
    const stop_before = bot.dig_stop;
    bot.dig_stop = () => stop_before?.() ?? ((bot.health ?? 20) < FRAIL_HEALTH && canHeal(bot) && !['look', 'animals'].includes(run.step) ? `health is down to ${Math.round(bot.health)}` : null);
    // (r4) lava pools that come into sight are remembered, from the first minute on
    const pools = setInterval(() => { try { if (notePool(bot)) tell(`a lava pool at ${place(bot.start_pools.at(-1))} is remembered, ${bot.start_pools.length} in all`); } catch { /* between two worlds */ } }, 6000);
    const clock = setInterval(() => { if (bot.interrupt_code) cut_at ||= Date.now(); }, 20); // how long it holds on once it is cut
    const watch = setInterval(() => {
        try {
            notePrey(bot);
            if (++beats % 2) noteWater(bot);
            else {
                watchOres?.();
                if (beats % 6 === 0 && throughCaves(bot) && !run.by_cave) noteCaves(bot); // some 5000 cells: not at every beat
            }
            if (bot.health <= health - 2) tell(`hurt in ${run.step}, health ${Math.round(health)} to ${Math.round(bot.health)}: ${recentHits(bot) || 'cause not known'}`);
            health = bot.health;
        } catch { /* between two worlds */ }
    }, 2000);
    try {
        for (let round = 0; left() > 5000 && !bot.interrupt_code; round++) {
            if (round) await nap(bot, 50);
            if (run.stop) { why_ended = 'You asked it to end'; break; }
            { let hid = false; await quietly(bot, async () => { hid = await shelterFirst(bot); }); if (hid) tell(`shot at under the ground: closed the side it came from, health ${Math.round(bot.health)}`); if (bot.interrupt_code) { why_ended = 'It was cut while it closed itself in against an archer'; break; } }
            // not beside a camp of raiders, whatever comes next. Under the ground they are no matter
            if (raidersBy(bot, bot.entity.position) && !hasRoof(bot, bot.entity.position.floored()) && (run.raids = (run.raids ?? 0) + 1) <= 6) { await leaveRaiders(bot); if (bot.interrupt_code) break; }
            // hurt, it heals first where that is possible. With nothing to eat it does not get better by standing there
            run.weak = null;
            if (bot.health < LOW_HEALTH) await mend(bot, run);
            { const have = counts(bot); run.no_food = mealsIn(have) + sum(have, RAW_FOOD) + atWork(bot).filter(job => /^cooked_/.test(job.output)).length === 0; }
            if (bot.interrupt_code) { why_ended = 'It was cut while it healed'; break; }
            if (run.weak && !run.told_weak) { run.told_weak = true; tell(run.weak); }
            // on the arm, not in the pack: there it stops nothing, and the open ways, from which lava and ore are seen, stay shut
            if (counts(bot).shield && !wornBy(bot).includes('shield')) await quietly(bot, () => skills.equip(bot, 'shield'));
            if (bot.interrupt_code) { why_ended = 'It was cut'; break; }
            freshPickaxe(bot, run);
            noteLand(bot);
            if (crammed(bot)) await tidy(bot);
            // before anything walls it over: one shut itself in on its own water beside the lava, and went off to look for other
            const spilt = round < 3 ? waterAtHand(bot) : null;
            if (spilt) await quietly(bot, () => skills.useToolOnBlock(bot, 'bucket', bot.blockAt(spilt)));
            if (bot.interrupt_code) { why_ended = 'It was cut while it took its water back'; break; }
            if (bot.start_table && !counts(bot).crafting_table) await quietly(bot, () => fetchTable(bot));
            // nothing up on the land in the dark: whoever has just come back with nothing is shut in where it stands
            // (r4, 4.7) while food comes first the dark opens no way down: shut in on the land until it is light
            if (inTheDark(bot) && !isDeep(bot) && look().food_first) {
                await quietly(bot, () => skills.digIn(bot));
                tell('dark, and food comes before the way down: shut in on the land until it is light');
                if (!bot.interrupt_code) await waitForLight(bot, left);
                if (bot.interrupt_code) { why_ended = 'It was cut while it sat out the dark'; break; }
                if (inTheDark(bot)) { why_ended = 'It is dark, and food comes before the way down. It waited shut in on the land'; break; }
                continue;
            }
            if (inTheDark(bot) && !isDeep(bot)) {
                let under = false;
                await quietly(bot, async () => { under = await intoCover(bot); });
                tell(`dark, and no armour: ${under ? 'down, to go on under the ground' : 'shut in until it is light'}`);
                if (!under && !bot.interrupt_code) await waitForLight(bot, left);
                if (bot.interrupt_code) { why_ended = 'It was cut while it sat out the dark'; break; }
                if (!under) continue;
            }
            if (bot.aside?.due()) {
                await quietly(bot, () => bot.aside.take());
                if (bot.interrupt_code) { why_ended = 'It was cut on the way to diamonds'; break; }
                continue;
            }
            if (stringDue(bot, left)) await stringStop(bot);
            if (bot.interrupt_code) { why_ended = 'It was cut while it went for string'; break; }
            // (4.9) "arrows_early": flint from gravel in sight and near, and the arrows and the bow of what is there
            const early = arrowsEarlyDue(bot, run, left);
            if (early) await arrowsEarlyStop(bot, run, early, left);
            if (bot.interrupt_code) { why_ended = 'It was cut while it took flint for its arrows'; break; }
            if (bot.own_furnaces?.size) await quietly(bot, () => takeUpOvens(bot));
            // whatever comes next under the ground, it takes blocks to be closed
            if (!hasLeg(bot) && isDeep(bot) && underWay(bot, counts(bot), atWork(bot)) && !bot.interrupt_code) await quietly(bot, () => stockUp(bot, left() / 1000));
            if (bot.interrupt_code) { why_ended = 'It was cut while it stocked up on blocks'; break; }
            // the search for food has its time once more at the lit portal, for one that has hardly any
            if (!run.at_portal && portalNear(bot)) {
                Object.assign(run, { at_portal: true, food_ms: 0, looks: 0 });
                if (run.gems || run.carry) {
                    const why = secondPortal(bot, run);
                    run.second = !why;
                    tell(`portal lit. ${why ? `No diamond pickaxe for a second one: ${why}` : `A diamond pickaxe for a second one is worth it, ${counts(bot).diamond ?? 0} diamonds in the pack and ${diamondsKnown(bot).length} ores known`}`);
                }
                for (const name of ['look', 'animals']) { run.failed.delete(name); times[name] = walks[name] = 0; }
            }
            const state = look();
            // (r4, 4.7) "first: iron" while food comes first: the word is kept, and done when the food is in the bag or its time is used up
            const waits = firstWaits(run.first, state);
            if (waits && run.first_held !== run.first) { run.first_held = run.first; tell(`"first: ${run.first}" waits: food comes before the first way down (under ${FOOD_LEAST} meals, and the looking is not used up)`); }
            const step = run.first && !waits ? askedFor(run, state) : nextStep(state);
            // the looking is used up and it has too few to go down with: said every two minutes, for whoever decides about the run
            const held = foodHeld(state, run.look_ms ?? 0);
            if (held && Date.now() - (run.held_told ?? 0) > 120000) { run.held_told = Date.now(); tell(held); }
            // nothing to do but food, and none to be had by night: shut in where it is, until it is light
            if (state.food_first && step.step === 'ready' && !state.day) {
                tell('food comes before the way down, and it is night: shut in until it is light');
                await quietly(bot, async () => { await (isDeep(bot) ? closeIn(bot) : skills.digIn(bot)); });
                const done = declareWait(bot, 'daylight', left() + 5000);
                try { while (!byDay(bot) && left() > 8000 && !bot.interrupt_code) await nap(bot, 500); } finally { done?.(); }
                if (bot.interrupt_code) { why_ended = 'It was cut while it waited for the light'; break; }
                if (!byDay(bot)) { why_ended = 'It is night, and food comes before the way down. It waited shut in'; break; }
                continue;
            }
            // the trees here were given up and nothing goes without wood: on to others. A bot stood there for twelve minutes
            if (step.step === 'ready' && !state.uses && state.given_up.has('wood') && !run.skip.has('wood') && left() > 40000 && (run.wood_walks = (run.wood_walks ?? 0) + 1) <= 6) {
                const from = bot.entity.position.clone();
                // on the spiral, not at the trees that were given up
                await quietly(bot, () => woodWalk(bot, left, () => false, { seen: () => null }));
                if (bot.interrupt_code) { why_ended = 'It was cut on the way to other trees'; break; }
                if (from.distanceTo(bot.entity.position) > 25) { run.failed.delete('wood'); run.did.push(`walked ${Math.round(from.distanceTo(bot.entity.position))} blocks on for trees`); continue; }
            }
            // all that would lead on was given up here: to another place, and all of it again. Standing still cost more time than anything else
            if (step.step === 'ready' && left() > 60000 && (run.no_way ?? 0) < 4 && heldUp(state, run.skip)) {
                const from = bot.entity.position.clone();
                await quietly(bot, () => moveOn(bot, left));
                if (bot.interrupt_code) { why_ended = 'It was cut on the way to another place'; break; }
                const far = Math.round(from.distanceTo(bot.entity.position));
                tell(`nothing left to do here without ${[...state.given_up].filter(name => !run.skip.has(name)).join(', ')}: ${far} blocks on. ${lastLine(bot.start_said)}`);
                run.no_way = far > 20 ? 0 : (run.no_way ?? 0) + 1;
                if (far > 20) {
                    run.did.push(`went ${far} blocks on, where nothing was left to do`);
                    for (const name of run.failed.keys()) { run.failed.delete(name); times[name] = 0; }
                    if (bot.start_search) bot.start_search.shut = [];
                }
                continue;
            }
            if (step.step === 'ready' && waitsForLight(state)) {
                tell('all that is left takes wood or food from the land: shut in until it is light');
                await quietly(bot, () => waitForLight(bot, left));
                if (bot.interrupt_code) { why_ended = 'It was cut while it waited for the light'; break; }
                if (inTheDark(bot)) { why_ended = 'It is dark, and the rest takes wood or food from the land. It waited shut in'; break; }
                continue;
            }
            if (step.step === 'ready' && state.food_first && state.day && !state.dark) { why_ended = NO_LAND; break; }
            if (step.step === 'ready') { why_ended = null; break; }
            if (left() < Math.min(60000, max_minutes * 20000) && LONG.includes(step.step)) break;
            run.step = step.step;
            run.step_began = Date.now();
            const at = bot.entity.position.clone();
            let climb = 0; // ms of the step that went into the way up to the land
            const before = state.have, worn_before = state.worn.length, busy_before = state.smelting.iron + state.smelting.food + state.smelting.gold;
            for (const mode of ['unstuck', 'hunting', 'item_collecting', 'elbow_room', 'torch_placing']) bot.modes.pause(mode);
            try {
                await quietly(bot, async () => {
                    if (state.deep && (STANDING.includes(step.step) || step.step === 'heal')) { await closeIn(bot); bot.start_stove = bot.entity.position.floored(); }
                    await getDry(bot);
                    const up_from = Date.now();
                    if (['look', 'animals'].includes(step.step) && isDeep(bot) && !bot.interrupt_code) await upToLand(bot, null, left);
                    climb = Date.now() - up_from;
                    if (bot.interrupt_code || (state.portal && ['look', 'animals'].includes(step.step) && isDeep(bot))) return; // no way up from the portal
                    // (r4, 4.7) nor is the land looked over from a cave: no way up is a try that brought nothing, and none of the four minutes
                    // nor at all: under 10 health every walk down there is cut, and one began "look" in its cave again and again, 34 s each time
                    if (['look', 'animals'].includes(step.step) && belowLand(bot) > FOOD_DEPTH && isDeep(bot)) {
                        climb = Date.now() - run.step_began;
                        if (state.food_first) run.no_way_up = (run.no_way_up ?? 0) + 1; // twice, and it goes on down there: a climb can take minutes
                        tell(`no way up to the land for food, ${Math.round(belowLand(bot))} blocks under it${state.food_first && run.no_way_up >= NO_WAY_UP ? ': on without it' : ''}`);
                        bot.start_said = 'No way up to the land from here: food is looked for on the land only.';
                        return;
                    }
                    if (['look', 'animals'].includes(step.step) && state.food_first) run.no_way_up = 0;
                    // (r4) at a lit portal from minute PORTAL_HURRY on every step has only what is left of HURRY_MS
                    const hurried = state.portal && state.hurry, rest = !hurried ? left : step.door ? () => Math.min(left(), DOOR_STONE_MS - (run.door_ms ?? 0) - (Date.now() - run.step_began))
                        : step.wall ? () => Math.min(left(), WALL_STONE_MS - (run.wall_ms ?? 0) - (Date.now() - run.step_began))
                        : () => Math.min(left(), HURRY_MS - (run.hurry_ms ?? 0) - (Date.now() - run.step_began));
                    const work = () => STEPS[step.step](bot, step, rest);
                    // no way with the head under water (r4/travel): in a flooded cave the air is gone before the ore is there
                    if (!bot.interrupt_code) await (['water', 'water_known'].includes(step.step) ? work() : skills.byDryWays(bot, work));
                });
            } catch (err) {
                if (!bot.interrupt_code) bot.start_said = err.message;
            }
            const secs = Math.round((Date.now() - run.step_began) / 1000);
            if (bot.interrupt_code) {
                const air = noteBadAir(bot);
                if (air && ['collect', 'wait'].includes(step.step)) loseFurnaces(bot);
                cutHere(bot, run, step.step);
                wrong(step.step, air ? 'cut, the air ran short. This spot is left alone from now on' : 'cut by a reflex or another command');
                why_ended = `It was cut in ${step.step}`;
                tell(`cut in ${step.step}${air ? ', short of air' : ''}`);
                break;
            }
            // a step that does nothing waits for nothing either, and a loop of those would let nothing else run
            await new Promise(resolve => setTimeout(resolve, 50));
            const after = look();
            if (state.portal && state.hurry) { const clock = step.door ? 'door_ms' : step.wall ? 'wall_ms' : 'hurry_ms'; run[clock] = (run[clock] ?? 0) + Date.now() - run.step_began; }
            const got = difference(before, after.have);
            // going somewhere is no gain in the pack, but new land to look at. It ends all the same
            const far = at.distanceTo(bot.entity.position);
            const seeks = ['iron', 'diamonds', 'obsidian', 'pour', 'coal'].includes(step.step); // new rock is a gain, though nothing was found in it yet
            // (r4, 4.7b) a look while food comes first is new land every time it led LOOK_MOVED blocks on, or to an animal: no six of them in a call end that
            const looks_on = step.step === 'look' && state.food_first;
            const moved = (looks_on && (run.look_found || bot.start_look_ok)) || ((seeks || ['wood', 'look', 'water', 'water_known', 'back', 'pool', 'shelter'].includes(step.step)) && (looks_on ? flat(at, bot.entity.position) >= LOOK_MOVED : far > 25) && (walks[step.step] = (walks[step.step] ?? 0) + 1) < (seeks ? 12 : looks_on ? Infinity : 6));
            if (step.step === 'look') { run.looks++; run.look_ms = (run.look_ms ?? 0) + Math.max(0, Date.now() - run.step_began - climb - (run.hunt_ms ?? 0)); }
            // (r4) the first way down: with fewer than FOOD_LEAST meals that is kept and said, and the next time up food has its time again
            if (step.step === 'iron' && !run.went_down) {
                const food = mealsIn(before) + sum(before, RAW_FOOD);
                if (food < FOOD_LEAST) run.down_short = { food, why: (run.look_ms ?? 0) >= FIRST_FOOD_MS ? `${Math.round(FIRST_FOOD_MS / 60000)} minutes of looking by day brought no more` : 'there was no way on over the land, or no way back up to it' };
                Object.assign(run, { went_down: true, food_ms: 0, looks: 0 });
            }
            if (step.step === 'back') run.foraging = false;
            else if (state.portal && ['look', 'animals'].includes(step.step) && !mealsIn(before)) run.foraging = true;
            if (['look', 'animals'].includes(step.step)) run.food_ms = foodMs(run.food_ms, Date.now() - run.step_began, climb, state.portal && isDeep(bot) && left() > 30000); // cut short by the end of the call it goes on in the next
            if (step.step === 'blocks' && ((before.obsidian ?? 0) >= OBSIDIAN_WANTED || (carry && state.portal))) run.stocked = true;
            const wanted = FOR[step.step], sumOf = (have) => match(have, wanted);
            const loads = after.smelting.iron + after.smelting.food + after.smelting.gold !== busy_before;
            const changed = moved || (step.step === 'heal' && after.health > state.health) || (step.step === 'portal' && after.portal) || (step.step === 'pour' && (after.portal || (after.frame_short ?? OBSIDIAN_WANTED) < (state.frame_short ?? OBSIDIAN_WANTED))) || (wanted ? sumOf(after.have) > sumOf(before) || after.worn.length > worn_before || (step.step === 'diamonds' && (Math.abs(at.y - bot.entity.position.y) > 8 || after.gems_over)) : !!got || after.worn.length > worn_before || loads);
            times[step.step] = (times[step.step] ?? 0) + 1;
            // land without a tree is walked through for as long as it takes, but it is said
            if (step.step === 'wood') run.treeless = moved && !got ? run.treeless + 1 : 0;
            if (step.step === 'wood') run.bare_ms = bareAfter(run.bare_ms, Date.now() - run.step_began, (planksIn(after.have) - planksIn(before)) / 4, bot.start_wood_walk_ms ?? 0);
            const line = `${step.step} ${secs} s${moved && !got ? `, ${Math.round(far)} blocks on. ${lastLine(bot.start_said)}` : changed ? `${got ? ` (${got})` : ''}${step.step === 'pour' ? `. ${lastLine(bot.start_said)}` : ''}` : `, brought nothing${got ? ` it was for (${got})` : ''}. ${lastLine(bot.start_said)}`}`;
            // (r4) for the log only: what the step took off the pickaxes, so that the steps can be ranked by their wear. One made in the step hides as much
            const dug = state.uses - after.uses > 0 ? ` [${state.uses - after.uses} pickaxe uses]` : '';
            tell(changed ? line + dug : `${line}${dug} (at ${bot.entity.position.floored()}, ${bot.game?.dimension}, ${after.have.crafting_table ? 'table in the pack' : `no table, one last put at ${bot.start_table ?? 'no place'}`})`);
            if (changed && (times[step.step] <= MOST_TIMES || looks_on)) {
                run.did.push(line);
                run.failed.delete(step.step);
                if (step.step === 'tools') run.tools_none = null;
                bot.start_cuts = null;
                continue;
            }
            // its own furnaces on every side, at work or not: out of the way, and once more
            if (far < 2 && ![...STANDING, 'collect', 'wait', 'heal'].includes(step.step) && walledByOvens(bot)) {
                let taken = 0;
                await quietly(bot, async () => { taken = await takeUpOvens(bot, { full: true }); });
                if (taken) { tell(`walled in by its own furnaces: took up ${taken}`); continue; }
            }
            // brought nothing twice: it is put off, and the next one done
            const had = run.failed.get(step.step)?.times ?? 0; // from another place too: there it gets one try, not two
            run.failed.set(step.step, { at: bot.entity.position.clone(), when: Date.now(), times: failedTimes({ step: step.step, had, times: times[step.step], food_first: state.food_first }), why: lastLine(bot.start_said) });
            wrong(step.step, `brought nothing${got ? ` but ${got}` : ''}. ${lastLine(bot.start_said)}`);
            // (r4, 4.7b) tools that found no stone on the land: not again before TOOLS_ON blocks of new land (leftOut). Looking goes on
            if (step.step === 'tools' && state.food_first && !isDeep(bot)) { run.tools_none = bot.entity.position.clone(); tell(`tools brought nothing here: not again before ${TOOLS_ON} blocks of new land. It looks on without stone tools`); }
            // (r4, 4.7b) nine looks in one place that brought nothing, and too few meals to go down with: the heading changes, the way down stays shut
            if (step.step === 'look' && state.food_first && isHungry(after.have) && run.failed.get('look').times >= 9) {
                const here = bot.entity.position.clone();
                if (run.turned_at && flat(run.turned_at, here) < LOOK_MOVED) {
                    // and nine more on the new heading, from the same spot: there is no land to walk to from here. The looking ends in this place
                    // (leftOut), the way down stays shut (foodFirst), and the call ends and says so
                    run.no_land = here;
                    tell(NO_LAND);
                } else {
                    run.turned_at = here;
                    turnAbout(bot);
                    run.failed.delete('look');
                    times.look = 0;
                    run.food_turned = { when: Date.now(), text: foodTurned(after.have) };
                    tell(run.food_turned.text);
                    if (secs < 3) await nap(bot, 1000); // "no land to walk to" comes within a second
                }
            }
            if (had + 1 >= 2 && MUST.includes(step.step) && !(state.food_first && step.step === 'tools') && !(step.step === 'pickaxe' && state.uses >= LOW_USES)) { why_ended = `It can not go on without ${step.step === 'tools' ? 'stone tools' : 'a pickaxe'}`; break; }
        }
        if (bot.interrupt_code) { // whoever cut it is waiting: no looking about for a report now
            skills.log(bot, `NOT DONE YET. ${why_ended}. Did: ${run.did.join('; ') || 'nothing'}. Give getReadyForNether again to go on.`);
            return false;
        }
        return report(bot, run, look(), why_ended);
    } finally {
        clearInterval(watch);
        clearInterval(clock);
        clearInterval(wary);
        clearInterval(frail);
        clearInterval(pools);
        bot.dig_stop = stop_before;
        if (cut_at) tell(`let go after ${Date.now() - cut_at} ms, in ${run.step}`);
        run.active = false;
        bot.aside = null;
        if (bot.long_job === job) bot.long_job = null;
    }
}

/** The end text: how it ended, what it did, what is there and missing, what went wrong and what comes next, a line each. */
/** What it means to go on without a thing that is missing. */
const WITHOUT = [[/^food/, 'nothing to heal with in a long fight'], [/^health/, 'the next fight may be the last'], [/gold armour/, 'piglins attack'], [/^blocks/, 'a closed tunnel ends early'],
    [/^obsidian/, 'a portal has to be cast from lava'], [/^water|^\d bucket/, 'no obsidian is made and no lava put out'], [/^flint_and_steel/, 'no portal is lit'], [/^shield/, 'blazes hit every time'],
    [/^iron_(chestplate|leggings)/, 'hits cost up to half as much again'], [/^iron_pickaxe/, 'none to spare'], [/^iron_sword/, 'fights take longer'], [/^iron to take along/, 'no new shield when this one breaks'], [/^a crafting table/, 'no new shield can be made in the Nether']];
const inWords = (missing) => missing.map(what => { const so = WITHOUT.find(([test]) => test.test(what))?.[1]; return so ? `${what}: ${so}` : what; }).join('; ');

const EXTRA = ['gems', 'diamond_pickaxe', 'carry'];
export function report(bot, run, state, why_ended) {
    // what a second portal takes is worth its time, and nobody has to stay for it
    const extra = state.portal ? EXTRA : [], more = extra.includes(nextStep(state).step);
    const missing = stillMissing(state), next = nextStep({ ...state, given_up: new Set([...state.given_up, ...extra]) }).step, no_wood = run.failed.get('wood')?.why ?? '';
    const through = next === 'ready' && state.uses > 0 && !bot.interrupt_code;
    const no_portal = !state.portal && (ironMissing(state).some(([name]) => FOR_PORTAL.includes(name)) || !state.have.water_bucket);
    const done = through && !no_portal;
    // built and lit it may be, but nobody goes through like this if there is a choice
    const meals = mealsIn(state.have), unfit = done && (state.health < FIT || !meals);
    const carried = Object.entries(state.have).filter(([name]) => /pickaxe|stick|sword|bucket|flint|iron_ingot|coal|cooked|_bed|cobble|furnace|table|chest|obsidian|_planks|_log|diamond|gold/.test(name)).map(([name, count]) => `${count} ${name}`).join(', ');
    let then = `${next}. Give getReadyForNether again to go on, or do a step yourself in between.`;
    if (!state.uses && next === 'ready') then = /no way on over land/.test(no_wood) ? 'there are no trees and no way on over land within about 128 blocks. Cross the water yourself, and give it again where there are trees.' : 'it found no wood and can do nothing without. Get some yourself, then give it again.';
    else if (through && no_portal) then = 'a portal takes water in a bucket and flint and steel. Get what is missing of these, or go some 150 blocks further and give it again.';
    else if (done) then = `${state.portal ? `enterNetherPortal. The portal is lit, at ${place(portalNear(bot))}. ${meals < FOOD_LEAST ? `FOOD IS SHORT OVER THERE: ${meals} meals, and the rods and the pearls take some ${FOOD_LEAST}. A fortress seen or known within about 150 blocks comes first while you have 3 meals or more, food after the rods; where a hoglin or a crimson forest is in sight get pork (nether job "hoglins") and cook it. A search for a crimson forest is only for when no fortress is known. Do not go up to the land for it.` : ''}` : (state.have.obsidian ?? 0) >= 10 ? 'buildNetherPortal.' : state.cast ? `buildNetherPortal, which casts it at a lava pool and takes about ${CAST_TAKES} blocks. If that does not work out, give this again without leaving out the diamonds.` :
        (state.have.diamond ?? 0) >= 3 && !state.have.diamond_pickaxe ? 'the diamond pickaxe: it takes 2 sticks and a crafting table, so two logs at most. Then give this again.' :
        state.have.diamond_pickaxe ? 'collectObsidian at another lava pool, then buildNetherPortal.' : 'three diamonds for a diamond pickaxe (digStairs far down, collectBlocks), collectObsidian, buildNetherPortal.'} On the other side walk: a sealed digTunnel is only for solid rock or to get away from a fight, begun two blocks away from the portal. If you come out low, go up to y 40 or higher: the lava sea ends at 31.`;
    if (unfit) then = `NOT through the portal yet: health ${Math.round(state.health)} of 20, ${meals || 'no'} meals. ${meals ? state.portal ? 'Eat until you are healthy, shut in, a minute at most.' : 'Eat and wait closed in.' : `No animal ${state.day ? 'was in sight' : 'is hunted by night'} from here, so look for food up on the surface.`} If you go all the same, the next food over there are the hoglins of a crimson forest. After that: ${then}`;
    if (more && done && !unfit) then += ` No must, but worth it while it is early: getReadyForNether once more before you go through, for ${Math.max(1, Math.ceil(((state.have.diamond_pickaxe ? 0 : GEMS_MS - run.gem_ms) + (run.carry ? CARRY_MS - run.carry_ms : 0)) / 60000))} min at most, brings ${state.have.diamond_pickaxe ? 'obsidian for a second portal' : 'a diamond pickaxe. With it the obsidian for a second portal comes out of the frame on the other side'}.`;
    // (r4) late, with the portal lit: no word that sends it for anything else
    if (goNow(state, through)) then = `GO THROUGH NOW: enterNetherPortal.${portalNear(bot) ? ` The portal is lit, at ${place(portalNear(bot))}.` : ''} The run is past minute ${PORTAL_HURRY}: what is still missing is got on the other side${meals < PORTAL_MEALS ? `, food too (${meals} meals: nether job "hoglins" where one is in sight; a fortress within about 150 blocks comes first while you have 3 meals or more)` : ''}. Over there walk: a sealed digTunnel is for solid rock or to get away from a fight, and is begun two blocks away from the portal.`;
    const failed = [...run.failed].filter(([, { times }]) => times >= 2).map(([step, { at, why }]) => `${step} at ${place(at)} (${why})`);
    if (run.treeless >= 2) failed.push(`no trees within 128 blocks on ${run.treeless} walks in a row`);
    const cut = run.wrong.filter(({ text }) => / cut/.test(text)).map(({ text }) => text);
    const out = [...run.skip];
    skills.log(bot, [...(run.weak ? [run.weak] : []), `${!through ? 'NOT DONE YET' : no_portal ? 'NOT ENOUGH FOR A PORTAL' : missing.length ? `DONE AS FAR AS IT GOES, without ${inWords(missing)}` : 'READY'}.${why_ended && !through ? ` ${why_ended}.` : ''}`,
        `Did: ${run.did.join('; ') || 'nothing'}.`,
        `Worn: ${state.worn.join(', ') || 'nothing'}. Carried: ${carried || 'nothing'}. Meals: ${meals}. Blocks for tunnels and walls: ${sum(state.have, STONES)}.${woolInWords(state.have)}`,
        `Missing: ${missing.join(', ') || 'nothing'}. ${stageOf(state)}`.trim(),
        ...(!meals ? ['YOU HAVE NO FOOD, not one meal: lost health does not come back once you are hungry. Animals first, or bread, before any fight and before the portal.'] : []),
        ...(run.down_short && meals + sum(state.have, RAW_FOOD) < FOOD_LEAST && !state.portal ? [`WENT DOWN FOR IRON WITH ${run.down_short.food} MEALS, under the ${FOOD_LEAST} it should have: ${run.down_short.why}. Food comes before the portal: animals, by day, the next time you are up on the land.`] : []),
        ...(meals && meals < FOOD_LEAST && !state.portal ? [`FOOD IS SHORT: ${meals} meals, and the rods and the pearls take some ${FOOD_LEAST}. Hunt what animals you see near the portal before you go through, or on the other side hoglins in a crimson forest, which give pork.`] : []),
        ...(run.carry && state.have.obsidian ? [`Obsidian for a second portal: ${state.portal ? state.have.obsidian ?? 0 : 0} of ${run.carry}${run.pool && run.pool < OBSIDIAN_WANTED + run.carry + 2 ? `, the pool was small, about ${run.pool} blocks` : ''}.${state.portal && (state.have.obsidian ?? 0) < OBSIDIAN_WANTED ? ' It takes 10, so this is not enough for one.' : ''}`] : []),
        `Went wrong: ${[...cut, ...failed].join('; ') || 'nothing'}.${out.length ? ` Left out: ${out.join(', ')}.` : ''}`,
        `Next: ${then}`].join('\n'));
    return done && !unfit;
}

const lastLine = (text) => (text ?? '').split('\n').filter(Boolean).at(-1)?.substring(0, 160) ?? '';
