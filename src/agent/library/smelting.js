// Smelting that does not hold the body. A furnace is loaded and left, and what was put in it is kept in a list with
// where it stands and how much burning it still needs. skills.js hands startSmelting and collectSmelted to the model.
//
// A furnace only burns while the bot is near it: the server runs the chunks within its simulation distance of a
// player, and holds the others still. So what is left is counted in game ticks, and only in those the bot spent in
// range, in the same dimension. That errs to the late side (another player may have kept the chunk running), and is
// put right by what can be seen: a furnace in sight that is not lit has nothing left to do.
//
// The list lives outside the bot object, which generated code can reach, and is saved on its own as it changes, so
// that it outlives a restart in the middle of an action.

import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs';
import Vec3 from 'vec3';
import pf from 'mineflayer-pathfinder';
import * as skills from './skills.js';
import * as world from './world.js';
import { declareWait } from './progress.js';

export const ITEM_TICKS = 200; // for one item in a plain furnace. The other two take half, and burn fuel twice as fast
const STACK = 64;
const FURNACES = ['furnace', 'blast_furnace', 'smoker'];

// ---- what smelts, and what burns -------------------------------------------------------------------------------

const FOOD = {
    beef: 'cooked_beef', chicken: 'cooked_chicken', cod: 'cooked_cod', mutton: 'cooked_mutton', porkchop: 'cooked_porkchop',
    rabbit: 'cooked_rabbit', salmon: 'cooked_salmon', potato: 'baked_potato', kelp: 'dried_kelp',
};
const METAL = {
    raw_iron: 'iron_ingot', raw_gold: 'gold_ingot', raw_copper: 'copper_ingot', ancient_debris: 'netherite_scrap',
    iron_ore: 'iron_ingot', gold_ore: 'gold_ingot', nether_gold_ore: 'gold_ingot', copper_ore: 'copper_ingot', coal_ore: 'coal',
    diamond_ore: 'diamond', emerald_ore: 'emerald', lapis_ore: 'lapis_lazuli', redstone_ore: 'redstone', nether_quartz_ore: 'quartz',
};
const OTHER = {
    sand: 'glass', red_sand: 'glass', cobblestone: 'stone', stone: 'smooth_stone', cobbled_deepslate: 'deepslate',
    clay_ball: 'brick', clay: 'terracotta', netherrack: 'nether_brick', cactus: 'green_dye',
};

/** What an item smelts into, and which furnaces take it. Null for one that does not smelt. */
export function smeltsInto(name) {
    const plain = name.replace(/^deepslate_(?=.*_ore$)/, '');
    if (Object.hasOwn(FOOD, name)) return { output: FOOD[name], furnaces: ['furnace', 'smoker'] };
    if (Object.hasOwn(METAL, plain)) return { output: METAL[plain], furnaces: ['furnace', 'blast_furnace'] };
    if (Object.hasOwn(OTHER, name)) return { output: OTHER[name], furnaces: ['furnace'] };
    if (/_(log|wood)$/.test(name)) return { output: 'charcoal', furnaces: ['furnace'] };
    return null;
}

/** How many ticks one piece of a fuel burns, or 0 for what is no fuel here: blaze rods are for eyes of ender, a
 *  lava bucket is for a portal, and the wood of the Nether does not burn. */
export function burnTicks(name) {
    if (name === 'coal' || name === 'charcoal') return 1600;
    if (name === 'coal_block') return 16000;
    if (/^(crimson|warped)_/.test(name)) return 0;
    if (/_(planks|log|wood)$/.test(name)) return 300;
    return 0;
}

/** What burns too, but is burned only where that is asked for: wooden tools nobody needs any more, saplings, sticks. */
export function scrapTicks(name) {
    if (/^wooden_(pickaxe|axe|shovel|hoe|sword)$/.test(name)) return 200;
    return /_sapling$|^(stick|leaf_litter|dead_bush)$/.test(name) ? 100 : 0;
}

const ticksOf = (name) => burnTicks(name) || scrapTicks(name);

// what is used first: charcoal is good for nothing else but torches, and a log makes four planks that each burn as long
const rank = (name) => scrapTicks(name) ? -1 : ['charcoal', 'coal'].includes(name) ? (name === 'coal' ? 1 : 0) : name.endsWith('_planks') ? 2 : name === 'coal_block' ? 4 : 3;

/**
 * Which fuel to put in a furnace for a number of ticks. The slot takes one kind at a time, but a furnace takes a
 * piece out as it lights, so a single piece of one kind can go in before a stack of another.
 * @param {Object<string, number>} have - what is carried.
 * @param {boolean} [one_kind] - for a furnace that burns already: it takes no piece out until that has burnt down.
 * @returns {{fuel: [string, number][], ticks: number}} what to put in, in that order, and how long it burns: less
 *   than was asked if there is not enough.
 */
export function planFuel(have, ticks, one_kind = false) {
    const kinds = Object.keys(have).filter(name => have[name] > 0 && ticksOf(name) > 0).sort((a, b) => rank(a) - rank(b));
    const upTo = (name, wanted) => Math.min(STACK, have[name], Math.max(0, Math.ceil(wanted / ticksOf(name))));
    let best = { fuel: [], ticks: 0 };
    const consider = (fuel) => {
        fuel = fuel.filter(([, count]) => count > 0);
        const burns = fuel.reduce((sum, [name, count]) => sum + count * ticksOf(name), 0);
        if (Math.min(burns, ticks) > Math.min(best.ticks, ticks)) best = { fuel, ticks: burns };
    };
    for (const name of kinds) consider([[name, upTo(name, ticks)]]);
    if (!one_kind) for (const first of kinds)
        for (const then of kinds)
            if (first !== then) consider([[first, 1], [then, upTo(then, ticks - ticksOf(first))]]);
    return best;
}

/** Planks that no furnace gets while a crafting table or the sticks for a pickaxe are missing. Once those are made the rest may burn. */
export const woodKept = (have, table_near = false) => ((have.crafting_table ?? 0) > 0 || table_near ? 0 : 4) + ((have.stick ?? 0) >= 2 ? 0 : 2);

/**
 * What may be burned of what is carried, when so many planks, or logs for them, are to be left for other things. Whole logs are what is
 * left first: a log burns no longer than one of its four planks, and with the planks kept back 7 logs went into the furnaces whole.
 * @param {?number} [sticks_kept] - how many sticks stay, where scraps are to be burned too. Without it none are.
 */
export function burnable(have, planks_kept, sticks_kept = null) {
    const free = { ...have }, better = (kind) => Object.keys(have).some(name => name.endsWith(`_${kind}`) && !name.startsWith('wooden_') && have[name] > 0);
    for (const name of Object.keys(free)) if (scrapTicks(name)) {
        if (sticks_kept === null || (/^wooden_(pickaxe|sword)$/.test(name) && !better(name.slice(7)))) delete free[name];
        else if (name === 'stick') free.stick = Math.max(0, free.stick - sticks_kept);
    }
    if (!(planks_kept > 0)) return free;
    let kept = planks_kept;
    for (const [test, makes, whole] of [[/_log$/, 4, true], [/_planks$/, 1], [/_log$/, 4]]) for (const name of Object.keys(free).filter(n => test.test(n) && burnTicks(n))) {
        const pieces = Math.min(free[name], whole ? Math.floor(kept / makes) : Math.ceil(kept / makes));
        if (pieces <= 0) continue;
        free[name] -= pieces;
        kept -= pieces * makes;
    }
    return free;
}

// ---- the furnaces that are at work -----------------------------------------------------------------------------
//
// A job: { x, y, z, dimension, item, output, count, ticks, per, age, placed, away, unlit, gone, told, told_away }
//   count - how many went in, and `per` the ticks each takes; ticks - how much burning is left
//   age - the world's age when it was last looked at; away - out of range since that many ticks, 0 in range
//   unlit - seen not burning for that many ticks; placed - the bot put the furnace there and takes it along again

/** Brings a job up to a new age of the world. `seen` is the block there, {furnace, lit}, or null if it is not loaded. */
export function advance(job, age, in_range, seen = null) {
    const passed = job.age === null ? 0 : Math.max(0, age - job.age);
    job.age = age;
    job.gone = !!seen && !seen.furnace;
    if (job.gone) return;
    job.away = in_range ? 0 : (job.away || 0) + passed;
    if (in_range) job.ticks = Math.max(0, job.ticks - passed);
    job.unlit = seen && !seen.lit ? (job.unlit || 0) + passed : 0;
}

/** 'smelting', 'ready', 'out' (not burning though it should be), 'away' (held still, the bot is too far) or 'gone'. */
export function jobState(job) {
    if (job.gone) return 'gone';
    if (job.ticks <= 0) return 'ready';
    if (job.unlit > 60) return 'out'; // three seconds: the block may be seen before it lights
    return job.away > 0 ? 'away' : 'smelting';
}

const watches = new WeakMap(); // bot -> { jobs, file, tell, range, since }
const DEFAULT_RANGE = 5; // chunks, the least a server can be set to: only until the server has said its own

/**
 * Keeps count of the furnaces the bot has loaded. Called again it only adds what was not given before.
 * @param {object} [options]
 * @param {string} [options.file] - where the list is saved.
 * @param {boolean} [options.load] - take up the list saved there. Otherwise it is of another world, and is removed.
 * @param {function(string): boolean} [options.tell] - tells the model. False if it can not be told now: it is tried again.
 */
export function watchFurnaces(bot, { file = null, load = false, tell = null } = {}) {
    let watch = watches.get(bot);
    if (!watch) {
        watch = { jobs: [], file: null, tell: null, range: DEFAULT_RANGE, since: null, beats: 0 };
        watches.set(bot, watch);
        const range = (packet) => {
            const chunks = packet.simulationDistance ?? packet.distance;
            if (chunks > 0) watch.range = chunks;
        };
        bot._client?.on('login', range);
        bot._client?.on('simulation_distance', range);
        bot.on('time', () => { try { beat(bot, watch); } catch (err) { console.error('Error in the furnace watch:', err); } });
    }
    if (tell) watch.tell = tell;
    if (file) {
        watch.file = file;
        if (load) watch.jobs.push(...readJobs(file));
        else rmSync(file, { force: true });
    }
    return watch;
}

function readJobs(file) {
    if (!existsSync(file)) return [];
    try {
        const jobs = JSON.parse(readFileSync(file, 'utf8')).jobs
            .filter(job => ['x', 'y', 'z', 'count', 'ticks', 'per'].every(key => Number.isFinite(job[key])) && smeltsInto(String(job.item)));
        // the world went on without the bot, and the furnaces did not: the time in between is not counted
        for (const job of jobs) Object.assign(job, { age: null, standing: false });
        console.log(`Restored ${jobs.length} furnace(s) at work.`);
        return jobs;
    } catch (err) {
        console.error('Could not read the furnaces at work:', err.message);
        return [];
    }
}

function save(watch) {
    if (!watch.file) return;
    try { writeFileSync(watch.file, JSON.stringify({ jobs: watch.jobs }, null, 1)); }
    catch (err) { console.error('Could not save the furnaces at work:', err.message); }
}

const sameSpot = (job, position, dimension) => job.x === position.x && job.y === position.y && job.z === position.z && job.dimension === dimension;
const spot = (job) => new Vec3(job.x, job.y, job.z);

/** The furnaces at work, as copies: to read, not to change. */
export const furnacesAtWork = (bot) => watchFurnaces(bot).jobs.map(job => ({ ...job, state: jobState(job) }));

/** Takes a furnace into the list, in place of what was known of it. */
export function rememberFurnace(bot, position, facts) {
    const watch = watchFurnaces(bot);
    const dimension = bot.game.dimension;
    watch.jobs = watch.jobs.filter(job => !sameSpot(job, position, dimension));
    const job = { x: position.x, y: position.y, z: position.z, dimension, age: bot.time.age ?? null, away: 0, unlit: 0, gone: false, placed: false, ...facts };
    watch.jobs.push(job);
    save(watch);
    return job;
}

/** Drops a furnace from the list: it was emptied, or taken away. */
export function forgetFurnace(bot, position, dimension = bot.game.dimension) {
    const watch = watchFurnaces(bot);
    watch.jobs = watch.jobs.filter(job => !sameSpot(job, position, dimension));
    save(watch);
}

/** Once a second, as the server sends the time. */
function beat(bot, watch) {
    const age = bot.time.age;
    if (!watch.jobs.length || !bot.entity || !Number.isFinite(age)) return;
    watch.since ??= age;
    const me = bot.entity.position;
    let changed = false;
    for (const job of watch.jobs) {
        const here = job.dimension === bot.game.dimension;
        const apart = (a, b) => Math.abs(Math.floor(a / 16) - Math.floor(b / 16));
        const chunks = Math.max(apart(me.x, job.x), apart(me.z, job.z));
        const block = here ? bot.blockAt(spot(job)) : null;
        const before = jobState(job);
        advance(job, age, here && chunks <= watch.range, block && { furnace: FURNACES.includes(block.name), lit: isLit(block) });
        if (jobState(job) !== before) changed = true;
    }
    // the first seconds of a session are for taking in where it is
    if (age - watch.since > 100 && notify(bot, watch)) changed = true;
    if (changed || ++watch.beats % 10 === 0) save(watch);
}

/** Tells the model, once each, of the furnaces that are done, went out, are gone, or stand still. */
function notify(bot, watch) {
    // standing: smeltItem is at that furnace, and says itself how it went
    const news = watch.jobs.filter(job => !job.standing && (['ready', 'out', 'gone'].includes(jobState(job)) ? job.told !== jobState(job) : job.away > 100 && !job.told_away));
    if (!news.length) return false;
    // several loaded together are done together: one message, not one each
    if (news.every(job => jobState(job) === 'ready') && watch.jobs.some(job => jobState(job) === 'smelting' && job.ticks <= 100)) return false;
    const lines = news.map(job => {
        const at = place(bot, job);
        switch (jobState(job)) {
            case 'ready': return `${job.count} ${job.output} done in the furnace at ${at}. Fetch with collectSmelted.`;
            case 'out': return `The furnace at ${at} stopped burning sooner than reckoned, with ${job.count} ${job.item} put in: it is done, or out of fuel. Fetch with collectSmelted.`;
            case 'gone': return `The furnace at ${at} is no longer there. ${job.count} ${job.item} had been put in it.`;
            default: return `You are too far from the furnace at ${at}: it stands still until you are back within about ${watch.range * 16} blocks. ${Math.ceil(job.ticks / job.per)} ${job.item} left, ${seconds(job)} s of burning.`;
        }
    });
    if (watch.tell && watch.tell(lines.join('\n')) === false) return false;
    for (const job of news) {
        if (['ready', 'out', 'gone'].includes(jobState(job))) job.told = jobState(job);
        else job.told_away = true;
    }
    watch.jobs = watch.jobs.filter(job => !job.gone);
    return true;
}

/** The ticks a job still needs, now that `left` items are seen in the furnace: the one in the fire is part done. */
export const ticksFor = (job, left) => Math.min(left * job.per, Math.max((left - 1) * job.per, job.ticks));

const seconds = (job) => Math.ceil(job.ticks / 20);

export function isLit(block) {
    const lit = block?.getProperties?.().lit;
    return lit === true || lit === 'true';
}

/** "(10, 64, -3), 34 blocks north-east", or with the dimension if it is in another one. */
function place(bot, job) {
    const at = `(${job.x}, ${job.y}, ${job.z})`;
    if (job.dimension !== bot.game.dimension) return `${at} in ${job.dimension}`;
    const dx = job.x + 0.5 - bot.entity.position.x, dz = job.z + 0.5 - bot.entity.position.z;
    const distance = Math.round(bot.entity.position.distanceTo(spot(job).offset(0.5, 0, 0.5)));
    if (Math.hypot(dx, dz) < 3) return `${at}, ${distance} blocks away`;
    const names = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
    return `${at}, ${distance} blocks ${names[Math.round(Math.atan2(dx, -dz) / (Math.PI / 4) + 8) % 8]}`;
}

/** The furnaces at work in a line for the stats, or '' if there are none. */
export function furnaceReport(bot) {
    const jobs = watchFurnaces(bot).jobs;
    if (!jobs.length) return '';
    return jobs.map(job => {
        const at = place(bot, job);
        switch (jobState(job)) {
            case 'ready': return `${job.count} ${job.output} READY at ${at}`;
            case 'out': return `${job.count} ${job.item} at ${at}, not burning: collect it`;
            case 'gone': return `the one at ${at} is gone`;
            case 'away': return `${job.count} ${job.item} at ${at}, STANDS STILL while you are this far, ${seconds(job)} s left`;
            default: return `${job.count} ${job.item} at ${at}, done in ${seconds(job)} s`;
        }
    }).join('; ');
}

// ---- loading and fetching --------------------------------------------------------------------------------------

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/** (r4) The world the bot is in. A furnace stands in one, and a portal may take the bot out of it in the middle of anything. */
const worldOf = (bot) => String(bot.game?.dimension ?? '');

/** Waits until check() is true, for at most `ms`, or until the action is interrupted or the bot is in another world. */
async function until(bot, check, ms) {
    const start = Date.now(), from = worldOf(bot);
    while (!check() && Date.now() - start < ms && !bot.interrupt_code && worldOf(bot) === from) await sleep(50);
    return check();
}

function countItems(items) {
    const counts = {};
    for (const item of items) counts[item.name] = (counts[item.name] ?? 0) + item.count;
    return counts;
}

/**
 * Takes out what is in a slot of an open furnace: 'input', 'fuel' or 'output'. mineflayer throws what there is no room
 * for on the ground, and waits 20 seconds for an answer if the window was closed. Here both are an error, and it stays in.
 */
export async function takeOut(bot, furnace, slot) {
    if (bot.currentWindow !== furnace) throw new Error('it was closed');
    const item = furnace[`${slot}Item`]();
    const room = furnace.items().filter(stack => stack.name === item.name).reduce((sum, stack) => sum + (stack.stackSize ?? STACK) - stack.count, 0);
    if (furnace.emptySlotCount() === 0 && room < item.count) throw new Error(`there is no room in your inventory for ${item.count} ${item.name}`);
    await furnace[{ input: 'takeInput', fuel: 'takeFuel', output: 'takeOutput' }[slot]]();
    return item;
}

/** Closes an open furnace. mineflayer stops listening to it only at this event, which closeWindow does not send. */
export async function closeFurnace(bot, furnace) {
    try { await bot.closeWindow(furnace); } catch (err) { /* closed already */ }
    furnace.emit('close');
}

/** The furnaces within `range` that take the item and are not at work already, the nearest first. */
export function freeFurnaces(bot, itemName, range = 16) {
    const types = (smeltsInto(itemName)?.furnaces ?? ['furnace']).filter(name => bot.registry.blocksByName[name]);
    const jobs = watchFurnaces(bot).jobs;
    return world.getNearestBlocks(bot, types, range, 16)
        .filter(block => block && !jobs.some(job => sameSpot(job, block.position, bot.game.dimension)));
}

const AIR = ['air', 'cave_air', 'void_air'];
const WALL = /^(stone|cobblestone|deepslate|cobbled_deepslate|dirt|netherrack|granite|diorite|andesite|tuff|blackstone|basalt|sandstone|end_stone)$/;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const ALL_SIDES = [[0, -1, 0], ...SIDES.map(([x, z]) => [x, 0, z]), [0, 1, 0]].map(side => new Vec3(...side));
// a click on one of these does what it does, and puts nothing down
const OPENS = /furnace|smoker|chest|barrel|shulker_box|crafter|_table|hopper|dropper|dispenser|anvil|loom|stonecutter|grindstone|lectern|_bed$|door|_gate|button|lever|comparator|repeater|note_block|jukebox|beacon|brewing|bell|cake|composter|cauldron|campfire|sign|respawn_anchor|daylight|command/;
/** Whether a block can be put against this one. */
const holds = (block) => block?.boundingBox === 'block' && !OPENS.test(block.name);

/** Where to put a furnace within reach: on the floor beside something solid if it can be, not in the bot's own way.
 *  With no such place, as in a sealed cell, a block of the wall beside the bot is given up for it. */
export function furnaceSpot(bot, close = false) {
    const feet = bot.entity.position.floored();
    const solid = (block) => block?.boundingBox === 'block';
    const taken = (cell) => Object.values(bot.entities).some(e => e !== bot.entity && e.name !== 'item' && e.position && e.position.distanceTo(cell.offset(0.5, 0, 0.5)) < 1.2);
    let best = null;
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) for (let dy = -1; dy <= 1; dy++) {
        // `close` is for what is dug again at once: beside the bot, so that the drop is picked up from where it stands
        if (close ? Math.abs(dx) + Math.abs(dz) !== 1 || dy !== 0 : Math.abs(dx) + Math.abs(dz) < 2) continue;
        const cell = feet.offset(dx, dy, dz);
        if (!AIR.includes(bot.blockAt(cell)?.name) || !solid(bot.blockAt(cell.offset(0, -1, 0))) || taken(cell)) continue;
        if (!ALL_SIDES.some(side => holds(bot.blockAt(cell.plus(side))))) continue;
        const distance = cell.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position.offset(0, 1.62, 0));
        if (distance > 4) continue;
        const beside = SIDES.some(([x, z]) => solid(bot.blockAt(cell.offset(x, 0, z))));
        const cost = distance + (beside ? 0 : 1.5);
        if (!best || cost < best.cost) best = { cell, cost, in_wall: false };
    }
    if (best) return best;
    for (const dy of [0, 1]) for (const [x, z] of SIDES) {
        const cell = feet.offset(x, dy, z);
        const around = [...SIDES.map(([a, b]) => cell.offset(a, 0, b)), cell.offset(0, 1, 0), cell.offset(0, -1, 0)].map(p => bot.blockAt(p));
        // nothing may come in while the block is out: no liquid beside it, nothing that falls above it
        if (!WALL.test(bot.blockAt(cell)?.name ?? '') || around.some(b => !b || /water|lava/.test(b.name)) || /sand$|gravel/.test(around[4].name)) continue;
        if (around.some(holds)) return { cell, cost: 0, in_wall: true };
    }
    return null;
}

/** Puts a furnace the bot carries down: see setBlockNear. */
export const setFurnace = (bot) => setBlockNear(bot, 'furnace');

/** Puts a block the bot carries down, a furnace or a crafting table: within reach without a step, or else where there is
 *  room near. In a tunnel with no room a block of its wall makes way, so that nobody has to look for open ground.
 *  Not out of a sealed cell, though. Returns {block, in_wall}, or null. */
export async function setBlockNear(bot, what, { close = false } = {}) {
    const called = what.replace(/_/g, ' ');
    let found = furnaceSpot(bot, close);
    const walks = !found && !skills.isSheltered(bot);
    if (walks) {
        const feet = bot.entity.position.floored();
        const cell = bot.findBlocks({ matching: (block) => AIR.includes(block.name), maxDistance: 8, count: 3000 }).find(p =>
            Math.abs(p.x - feet.x) + Math.abs(p.z - feet.z) > 1 && holds(bot.blockAt(p.offset(0, -1, 0))));
        if (cell) found = { cell, in_wall: false };
    }
    if (!found) {
        skills.log(bot, `No room to put a ${called} down here.`);
        return null;
    }
    const { cell, in_wall } = found;
    const stands = () => bot.blockAt(cell)?.name === what;
    const put = async (name) => {
        try {
            const side = ALL_SIDES.find(side => holds(bot.blockAt(cell.plus(side))));
            await bot.equip(bot.registry.itemsByName[name].id, 'hand');
            await bot.lookAt(cell.plus(side.scaled(0.5)).offset(0.5, 0.5, 0.5), true);
            await bot.placeBlock(bot.blockAt(cell.plus(side)), side.scaled(-1));
        } catch (err) { /* it may stand all the same: looked at next */ }
        await until(bot, () => bot.blockAt(cell)?.name === name, 1000);
    };
    if (walks || bot.modes.isOn('cheat')) {
        try { await skills.placeBlock(bot, what, cell.x, cell.y, cell.z); } catch (err) { skills.log(bot, err.message); }
        await until(bot, stands, 1000);
    }
    else {
        if (in_wall) {
            try {
                await bot.tool.equipForBlock(bot.blockAt(cell));
                await bot.dig(bot.blockAt(cell), true);
            } catch (err) { // called off: the wall still stands
                if (!bot.interrupt_code) skills.log(bot, `Could not make room for the ${called} at ${cell}: ${err.message}.`);
                return null;
            }
        }
        await put(what);
        if (in_wall && !stands()) {
            // the server may not have been done with the block that was there. A cell is never left open
            if (!bot.interrupt_code) await put(what);
            const filler = !stands() && bot.inventory.items().find(item => WALL.test(item.name));
            if (filler) await put(filler.name);
            if (AIR.includes(bot.blockAt(cell)?.name)) skills.log(bot, `The wall is OPEN at ${cell}: shut it.`);
        }
    }
    if (stands()) {
        if (what === 'furnace') (bot.own_furnaces ??= new Map()).set(cell.toString(), cell); // also those in a wall, which collectSmelted leaves
        return { block: bot.blockAt(cell), in_wall };
    }
    if (!bot.interrupt_code) skills.log(bot, `Could not place the ${called} at ${cell}.`);
    return null;
}

/** Breaks the furnace the bot had put down and picks it up. False if it stays. */
export async function takeUpFurnace(bot, position) {
    if (bot.game.gameMode !== 'creative' && !bot.inventory.items().some(item => item.name.endsWith('_pickaxe'))) return false;
    return await takeUpBlock(bot, position, 'furnace');
}

/** On foot to within `near` of a place, with nothing dug and nothing built, for `ms` at most. Where no way leads there it stays. */
async function stepTo(bot, at, near, ms) {
    try {
        const feet = new pf.Movements(bot);
        Object.assign(feet, { canDig: false, allow1by1towers: false, scafoldingBlocks: [] });
        bot.pathfinder.setMovements(feet);
        await Promise.race([bot.pathfinder.goto(new pf.goals.GoalNear(at.x, at.y, at.z, near)).catch(() => {}), sleep(ms)]);
        bot.pathfinder.setGoal(null);
    } catch (err) { /* as if it had not gone */ }
}

/** Breaks a block the bot had put down and picks it up. False if it stays. */
export async function takeUpBlock(bot, position, what) {
    const carried = () => world.getInventoryCounts(bot)[what] ?? 0;
    const before = carried(), from = worldOf(bot);
    // (r4) taken through a portal in the middle of it: the place is in the world it left, and nothing here is dug for it
    const elsewhere = () => worldOf(bot) !== from;
    const left = () => { if (!bot.interrupt_code) skills.log(bot, `The ${what} at ${position} stays where it is, in ${from}: you came through a portal into ${worldOf(bot)}.`); return false; };
    // (r4) broken from 3 blocks off, three furnaces lay where they fell and were lost: it goes beside the block first, and to the drop at the end
    if (bot.entity.position.distanceTo(position.offset(0.5, 0, 0.5)) > 2.2 && !bot.interrupt_code) await stepTo(bot, position, 1.5, 5000);
    if (elsewhere()) return left();
    if (!bot.blockAt(position)) return false; // not loaded: nothing to break
    try {
        if (!await skills.breakBlockAt(bot, position.x, position.y, position.z)) return false;
    } catch (err) {
        // a dig that was ended (combat.js, endedDig): by the portal, or by whoever stopped the action
        if (elsewhere()) return left();
        if (!bot.interrupt_code) skills.log(bot, `Could not break the ${what} at ${position}: ${err.message}.`);
        return false;
    }
    if (elsewhere()) return left();
    // it may roll into a hole beside it: looked for until it lies still, and only what is in the pack is taken along
    if (await until(bot, () => carried() > before, 600)) return true;
    if (elsewhere()) return left();
    // in a hole of the wall, or a step off, no way leads to it, and a step toward it is enough. It is its own, so it knows of it
    const drop = (far = 3) => Object.values(bot.entities ?? {}).find(e => e.name === 'item' && e.position.distanceTo(position) < far && (far > 3 || Math.abs(e.position.y - bot.entity.position.y) < 1.6)
        && Math.hypot(e.position.x - bot.entity.position.x, e.position.z - bot.entity.position.z) < far + 1 && ![0, -1].some(up => /lava|fire/.test(bot.blockAt(e.position.offset(0, up, 0), false)?.name ?? '')));
    for (let i = 0; i < 3 && carried() <= before && !bot.interrupt_code && !elsewhere() && drop(); i++) {
        await bot.lookAt(drop().position, true);
        bot.setControlState('sneak', true); // not over an edge
        bot.setControlState('forward', true);
        try { await until(bot, () => carried() > before || !drop(), 900); } finally { bot.setControlState('forward', false); bot.setControlState('sneak', false); }
        await until(bot, () => carried() > before, 300);
    }
    // further off: walked to. Looking for a way can not be called off for some tenths of a second, so this comes last
    for (let i = 0; i < 2 && carried() <= before && !bot.interrupt_code && !elsewhere() && drop(9); i++) { await skills.pickupNearbyItems(bot); await until(bot, () => carried() > before, 900); }
    for (let i = 0; i < 2 && carried() <= before && !bot.interrupt_code && !elsewhere() && drop(9); i++) { await stepTo(bot, drop(9).position, 0.6, 4000); await until(bot, () => carried() > before, 900); }
    if (carried() > before) return true;
    if (elsewhere()) return left();
    if (!bot.interrupt_code) skills.log(bot, `The ${what} from ${position} was not picked up.`);
    return false;
}

/**
 * Puts items and fuel in a furnace that is open, and takes it into the list. What the last one to use it left in its
 * output, or cold in its input, is taken out first.
 * @returns {Promise<{job?: object, loaded?: number, fuel?: string, lit?: boolean, other?: boolean, why?: string}>} the
 *   job, how many went in and with what fuel, or why there is none, and `other` if another furnace may do.
 */
export async function fillFurnace(bot, furnace, block, itemName, num, placed) {
    const made = smeltsInto(itemName);
    if (!made.furnaces.includes(block.name)) return { other: true, why: `A ${block.name} does not smelt ${itemName}: it needs a ${made.furnaces.join(' or a ')}.` };
    // opened, its burning time comes a moment after its slots
    await until(bot, () => furnace.fuel !== null, 300);
    const lit = () => isLit(bot.blockAt(block.position));
    try {
        const input = furnace.inputItem();
        if (input && input.name !== itemName && lit())
            return { other: true, why: `The furnace at ${block.position} is smelting ${input.name}. Wait for it, use another furnace, or empty this one with clearFurnace.` };
        const output = furnace.outputItem();
        if (output) {
            await takeOut(bot, furnace, 'output');
            skills.log(bot, `Took ${output.count} ${output.name} that was already in the furnace's output.`);
        }
        if (input && input.name !== itemName) {
            await takeOut(bot, furnace, 'input');
            skills.log(bot, `Took ${input.count} ${input.name} that was left in the cold furnace's input.`);
        }
        const already = furnace.inputItem()?.count ?? 0;
        const speed = block.name === 'furnace' ? 1 : 2; // counted as in a plain furnace, for the fuel
        const wanted = Math.min(STACK, already + num);
        const burning = Math.round((furnace.fuelSeconds ?? 0) * 20) * speed;
        const slot = furnace.fuelItem();
        let burns = burning + (slot ? slot.count * (ticksOf(slot.name) || 300) : 0);
        let fuel = [], held_back = false;
        if (burns < wanted * ITEM_TICKS) {
            // what is there does not do: it is taken out and counted in with what is carried
            if (slot) await takeOut(bot, furnace, 'fuel');
            const have = countItems(furnace.items());
            have[itemName] = Math.max(0, (have[itemName] ?? 0) - (wanted - already)); // logs, for charcoal
            const ticks = wanted * ITEM_TICKS - burning, one_kind = burning > 0 || lit();
            // what was in the furnace already is not kept back: it would go out
            const own = { ...have };
            if (slot && own[slot.name]) own[slot.name] = Math.max(0, own[slot.name] - slot.count);
            const free = { ...burnable(own, bot.planks_kept ?? woodKept(have, !!world.getNearestBlock(bot, 'crafting_table', 16)), bot.sticks_kept ?? null) };
            if (slot) free[slot.name] = Math.min(have[slot.name] ?? 0, (free[slot.name] ?? 0) + slot.count);
            const plan = planFuel(free, ticks, one_kind);
            held_back = planFuel(burnable(have, 0), ticks, one_kind).ticks > plan.ticks;
            fuel = plan.fuel;
            burns = burning + plan.ticks;
        }
        const total = Math.min(wanted, Math.floor(burns / ITEM_TICKS));
        if (total <= already && already && fuel.length) // no more goes in, but what burned for them goes back
            await furnace.putFuel(bot.registry.itemsByName[fuel[0][0]].id, null, fuel[0][1]);
        if (total <= already) return { why: `You have no fuel to smelt ${already ? 'more ' : ''}${itemName}, you need coal, charcoal, or wood.${held_back ? ' Your last wood is kept back for a crafting table (4 planks) and the sticks of a pickaxe (2 planks): make those first, then what is over burns.' : ''}` };
        await furnace.putInput(bot.registry.itemsByName[itemName].id, null, total - already);
        for (const [name, count] of fuel) {
            // the one piece of the first kind is taken out as the furnace lights, and leaves the slot to the next
            if (name !== fuel[0][0] && !await until(bot, () => !furnace.fuelItem(), 1500)) break;
            await furnace.putFuel(bot.registry.itemsByName[name].id, null, count);
        }
        const burns_now = await until(bot, lit, 1000);
        const count = furnace.inputItem()?.count ?? total;
        const known = watchFurnaces(bot).jobs.find(job => sameSpot(job, block.position, bot.game.dimension));
        const job = rememberFurnace(bot, block.position, {
            item: itemName, output: made.output, count, per: ITEM_TICKS / speed, ticks: count * ITEM_TICKS / speed, placed: placed || !!known?.placed,
        });
        return { job, loaded: total - already, fuel: fuel.map(([name, n]) => `${n} ${name}`).join(' and '), lit: burns_now };
    } catch (err) {
        return { why: `Could not load the furnace at ${block.position}: ${err.message}.` };
    }
}

/** Opens a furnace within reach, fills it as fillFurnace does, and closes it again. */
async function loadFurnace(bot, block, itemName, num, placed) {
    const furnace = await skills.openFurnaceAt(bot, block);
    if (!furnace) return { why: '' }; // said already
    try {
        return await fillFurnace(bot, furnace, block, itemName, num, placed);
    } finally {
        await closeFurnace(bot, furnace);
        await skills.syncInventory(bot);
    }
}

async function goToFurnace(bot, position) {
    if (bot.entity.position.distanceTo(position) > 4) await skills.goToPosition(bot, position.x, position.y, position.z, 3);
}

export async function startSmelting(bot, itemName, num=1, spread=1, furnace_block=null) {
    /**
     * Load a furnace and leave it (wood for a crafting table and two sticks is not burned while you lack them): returns in seconds, and the smelting goes on while you do other things within about 80 blocks. You are told when it is done, then fetch it with collectSmelted. An item takes 10 seconds, so 16 in one furnace take 160 and over 4 furnaces 40. Uses free furnaces near you, then ones you carry. Picks the fuel itself.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item to smelt, like raw_iron or beef.
     * @param {number} num, how many to smelt. Defaults to 1.
     * @param {number} spread, over how many furnaces to share them out. Defaults to 1.
     * @param {Block} furnace_block, the furnace to use first. Defaults to the nearest free one.
     * @returns {Promise<boolean>} true if all of them were put in, false otherwise.
     * @example
     * await skills.startSmelting(bot, "raw_iron", 16, 2);
     **/
    if (!smeltsInto(itemName)) {
        skills.log(bot, `Cannot smelt ${itemName}. Hint: make sure you are smelting the 'raw' item.`);
        return false;
    }
    const have = world.getInventoryCounts(bot)[itemName] ?? 0;
    if (have === 0) {
        skills.log(bot, `You have no ${itemName} to smelt.`);
        return false;
    }
    if (have < num) skills.log(bot, `You only have ${have} ${itemName}.`);
    const goal = Math.min(num, have);
    const blocks = freeFurnaces(bot, itemName).filter(block => !furnace_block || !block.position.equals(furnace_block.position));
    if (furnace_block) blocks.unshift(furnace_block);
    const carried = world.getInventoryCounts(bot).furnace ?? 0;
    const sources = [...blocks, ...Array(carried).fill(null)];
    // one furnace holds a stack
    const wanted = Math.min(sources.length, Math.max(spread, Math.ceil(goal / STACK)));
    if (wanted === 0) {
        const busy = furnaceReport(bot);
        skills.log(bot, busy ? `No free furnace near you, and none carried. At work: ${busy}.` : 'There is no furnace nearby and you have no furnace.');
        return false;
    }
    bot.modes.pause('unstuck'); // several from one spot may take longer than it allows
    let left = goal, used = 0, why = '';
    for (const source of sources) {
        if (left <= 0 || used >= wanted || bot.interrupt_code) break;
        const set = source ? null : await setFurnace(bot);
        const block = source ?? set?.block;
        if (!block) break;
        await goToFurnace(bot, block.position);
        if (bot.interrupt_code) break;
        // the one in a wall stays there: taken out, it would leave a hole
        const res = await loadFurnace(bot, block, itemName, Math.ceil(left / (wanted - used)), !!set && !set.in_wall);
        if (res.job) {
            used++;
            left -= res.loaded;
            skills.log(bot, `Smelting ${res.job.count} ${itemName} into ${res.job.output} in the furnace at ${block.position}${res.fuel ? ` with ${res.fuel}` : ''}, done in ${seconds(res.job)} s.${res.lit ? '' : ' It has not lit yet: look at the stats in a moment.'}`);
        }
        else {
            why = res.why;
            if (set && !set.in_wall && !bot.interrupt_code) await takeUpFurnace(bot, block.position);
            if (!res.other && why) break; // no fuel: the next furnace would say the same
        }
    }
    if (left > 0 && why) skills.log(bot, why);
    if (left > 0 && used > 0) skills.log(bot, `${left} ${itemName} not put in.`);
    if (used > 0) skills.log(bot, `Go on with something else: you are told when it is done. Keep within about ${watchFurnaces(bot).range * 16} blocks, or it stands still.`);
    return left <= 0;
}

export async function collectSmelted(bot, furnace_block=null) {
    /**
     * Go to the furnaces loaded with startSmelting that are done, take what they made, and take along the furnaces you had put down for it. Without a furnace given it goes to every one that is done, and only waits if one will be within 10 seconds. With one given it takes what that one has made so far and lets it go on.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {Block} furnace_block, the furnace to empty. Defaults to all that are done.
     * @returns {Promise<boolean>} true if something was collected, false otherwise.
     * @example
     * await skills.collectSmelted(bot);
     **/
    // (r4) its furnaces are in the world it began in. A portal that takes the bot in the middle ends it: what it did
    // after that was for places of another world
    const from = worldOf(bot), elsewhere = () => worldOf(bot) !== from;
    const here = () => elsewhere() ? [] : watchFurnaces(bot).jobs.filter(job => job.dimension === from && !job.gone && !bot.lost_furnaces?.has(spot(job).toString()));
    const others = watchFurnaces(bot).jobs.filter(job => job.dimension !== from && !job.gone);
    if (!furnace_block && others.length && !here().length) {
        const worlds = [...new Set(others.map(job => job.dimension))].join(' and ');
        skills.log(bot, `Nothing to collect here: you are in ${from}, and your ${others.length > 1 ? 'furnaces at work are' : 'furnace at work is'} in ${worlds}. Go through the portal first (enterNetherPortal), then collectSmelted. ${furnaceReport(bot)}.`);
        return false;
    }
    const soon = (job) => ['ready', 'out'].includes(jobState(job)) || (job.ticks <= 200 && jobState(job) === 'smelting');
    const far = (job) => bot.entity.position.distanceTo(spot(job));
    const visited = new Set();
    const next = () => {
        if (elsewhere()) return null;
        if (furnace_block) return visited.size ? null : furnace_block.position;
        const job = here().filter(job => soon(job) && !visited.has(spot(job).toString())).sort((a, b) => far(a) - far(b))[0];
        return job ? spot(job) : null;
    };
    const got = {};
    let failed = false;
    for (let position = next(); position && !bot.interrupt_code; position = next()) {
        visited.add(position.toString());
        await goToFurnace(bot, position);
        if (bot.interrupt_code || elsewhere()) break;
        const taken = await emptyFurnace(bot, position);
        if (!taken) failed = true;
        for (const [name, count] of Object.entries(taken ?? {})) got[name] = (got[name] ?? 0) + count;
    }
    const total = Object.entries(got).map(([name, count]) => `${count} ${name}`).join(' and ');
    const report = furnaceReport(bot);
    const moved = elsewhere() ? ` Stopped there: you came through a portal into ${worldOf(bot)}, and your furnaces are in ${from}.` : '';
    if (total) skills.log(bot, `Collected ${total}.${moved}${report ? ` Still at work: ${report}.` : ''}`);
    else if (moved) skills.log(bot, `Nothing collected.${moved}${report ? ` Still at work: ${report}.` : ''}`);
    else if (!bot.interrupt_code && !failed) skills.log(bot, report ? `Nothing to collect yet: ${report}.` : 'No furnace of yours is at work.');
    return !!total;
}

/**
 * For a smeltItem that is given again after it was cut short: what it was to smelt is in the furnace, not in the pack, and
 * "you do not have enough" was all it said. Waits by that furnace and takes what it made.
 * Only for those: what startSmelting loaded was left on purpose, and nobody stands there for it.
 * @returns {Promise<boolean|null>} true if something was fetched, null when no smeltItem of that item was cut short.
 */
export async function finishSmelting(bot, itemName) {
    const far = (job) => bot.entity.position.distanceTo(spot(job));
    const job = watchFurnaces(bot).jobs.filter(job => job.called_off && job.item === itemName && job.dimension === bot.game.dimension && !job.gone && far(job) < 48).sort((a, b) => far(a) - far(b))[0];
    if (!job) return null;
    const position = spot(job);
    skills.log(bot, `You have too little ${itemName} on you, but your furnace at ${position} has ${job.count} in it: staying with that until it is done.`);
    await goToFurnace(bot, position);
    const done = declareWait(bot, 'the furnace', job.ticks * 50 + 15000);
    job.standing = true; // not to be told of as done meanwhile
    const from = worldOf(bot);
    try { await until(bot, () => jobState(job) !== 'smelting' || job.ticks <= ITEM_TICKS, job.ticks * 50 + 10000); }
    finally { done(); job.standing = false; }
    if (bot.interrupt_code) return false;
    if (worldOf(bot) !== from) {
        skills.log(bot, `Left it there: you came through a portal into ${worldOf(bot)}, and the furnace is in ${from}.`);
        return false;
    }
    return await collectSmelted(bot, bot.blockAt(position));
}

/** Takes out what a furnace within reach has made, waits for the last of it if that is near, and brings the list up
 *  to what is in it. Returns what was made, by name, or null if it did not open or could not be taken. */
async function emptyFurnace(bot, position) {
    const from = worldOf(bot), elsewhere = () => worldOf(bot) !== from;
    const job = watchFurnaces(bot).jobs.find(job => sameSpot(job, position, bot.game.dimension));
    const block = bot.blockAt(position);
    if (block && !FURNACES.includes(block.name)) {
        skills.log(bot, `There is no furnace at ${position} any more.`);
        forgetFurnace(bot, position);
        return null;
    }
    const furnace = block && await skills.openFurnaceAt(bot, block);
    if (!furnace) return null;
    const lit = () => isLit(bot.blockAt(position));
    const shut = () => bot.currentWindow !== furnace || elsewhere(); // pushed away from it, dead, it was blown up, or a portal took the bot
    const taken = {};
    let emptied = false, failed = false;
    if (job) job.standing = true; // being fetched: not to be told of as done meanwhile
    bot.modes.pause('unstuck');
    try {
        // the last one is waited for, rather than come back for
        if (job && furnace.inputItem() && ticksFor(job, furnace.inputItem().count) <= 200) await until(bot, () => !furnace.inputItem() || !lit() || shut(), 15000);
        await sleep(50);
        if (shut()) throw new Error('it was closed');
        const output = furnace.outputItem();
        if (output) {
            await takeOut(bot, furnace, 'output');
            taken[output.name] = output.count;
        }
        const left = furnace.inputItem();
        if (shut()) throw new Error('it was closed');
        if (left && lit()) {
            const per = block.name === 'furnace' ? ITEM_TICKS : ITEM_TICKS / 2;
            rememberFurnace(bot, position, {
                placed: !!job?.placed, item: left.name, output: smeltsInto(left.name)?.output ?? left.name, count: left.count, per, ticks: job ? ticksFor(job, left.count) : left.count * per,
            });
        }
        else {
            if (left) {
                await takeOut(bot, furnace, 'input');
                skills.log(bot, `The furnace at ${position} had gone out: took ${left.count} ${left.name} back that did not smelt.`);
            }
            if (furnace.fuelItem()) await takeOut(bot, furnace, 'fuel');
            emptied = true;
            forgetFurnace(bot, position, from);
        }
    } catch (err) {
        failed = true;
        skills.log(bot, `Could not take everything out of the furnace at ${position}: ${elsewhere() ? `you came through a portal into ${worldOf(bot)}` : err.message}.`);
    } finally {
        if (job) job.standing = false;
        await closeFurnace(bot, furnace);
        await skills.syncInventory(bot);
    }
    if (emptied && job?.placed && !bot.interrupt_code && !elsewhere() && !await takeUpFurnace(bot, position) && !elsewhere()) {
        // (r4) it said "standing" of a furnace it had broken and not picked up
        const stands = /furnace|smoker/.test(bot.blockAt(position)?.name ?? '');
        skills.log(bot, stands ? `Left the furnace at ${position} standing.` : `The furnace at ${position} is broken and NOT in your pack: it lies there as an item, pick it up.`);
    }
    return failed && !Object.keys(taken).length ? null : taken;
}
