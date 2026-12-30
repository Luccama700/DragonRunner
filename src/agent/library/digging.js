// Moving through rock: stairs to a height and tunnels to a point, one looked-at step at a time.
//
// A step goes one block sideways and at most one up or down, so what is dug can be walked again both ways. The way
// is searched over the cells the bot could stand in (planWay), with rock costing the time it takes to dig and
// liquids, bedrock and the like closed. It is walked by the controls, not by the pathfinder, whose searches through
// solid rock time out. What a step meets is looked at again just before and after each block is opened, and a cell
// that fails twice is closed to the search, which then finds another way round.

import Vec3 from 'vec3';
import * as skills from './skills.js';
import { log, isWaterBlock, escapeLava, bestWeapon, RETREAT_HEALTH } from './skills.js';
import { isHostile, isNeutral } from './mobs.js';
import { leavesFor, leavesCount, leafJudge } from './leaf_rule.js';
import { isHonest, isKnown } from './sight.js';

const AROUND = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
const WAYS = { east: [1, 0], south: [0, 1], west: [-1, 0], north: [0, -1] };
const FALLS = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel)$|concrete_powder$/;
const LEAVE = /chest|shulker|barrel|spawner|portal|infested|sculk|furnace|crafting_table|_bed$|respawn_anchor|tnt/; // not dug through
const CLINGS = /^(cobweb|powder_snow|sweet_berry_bush)$/; // no body to it, but it holds the bot: dug like rock
const BURNS = /^(fire|soul_fire|nether_portal|end_portal|end_gateway|wither_rose)$/;
const BAD_FLOOR = /magma_block|cactus|campfire|pointed_dripstone/;
const NOT_AGAINST = /chest|shulker|barrel|furnace|smoker|crafting_table|door|gate|button|lever|_bed$|anvil|table|loom|cutter|grindstone|hopper|dispenser|dropper|bell|beacon|respawn_anchor|note_block|cake|repeater|comparator|command/;
// what gaps are closed with, the first kind there is. Netherrack last: a ghast's fireball goes through it
// (a fortress gives hundreds of nether bricks, and they are as good as cobblestone)
const FILLERS = ['cobblestone', 'cobbled_deepslate', 'blackstone', 'basalt', 'andesite', 'diorite', 'granite', 'tuff', 'stone', 'deepslate', 'end_stone', 'dirt', 'moss_block', 'clay', 'sandstone', 'red_sandstone', 'netherrack', 'nether_bricks'];

const WALK_S = 0.35, PLACE_S = 0.45, TURN_S = 0.15; // what a step, a placed block and a turn cost the search
// opening a cell with a liquid beside it, or over it: only when the way round is long, and lava more so than water
const WET_S = { water: 1.5, lava: 6 }, WET_ABOVE_S = { water: 3, lava: 15 };
const SPIKES_S = 12;
const LOOSE_ABOVE_S = 5; // opening the cell over its own head with gravel on it, which comes down on the bot
const KEEP_USES = 30; // of the only good pickaxe of iron, for the ores
// (r4, 29 Dec) a diamond pickaxe is for anything: nothing of it is kept back, but its last PORTAL_USES while the bot carries its portal as
// obsidian (PORTAL_STONES or more in the bag), so that a frame that was set can be taken apart again
const PORTAL_USES = 15, PORTAL_STONES = 10;
const GETAWAY_HEALTH = 12, GETAWAY_FOE = 8, GETAWAY_STEPS = 6; // (r4) when no count of blocks is asked before a tunnel: see digWay
const carriesPortal = (bot) => bot.inventory.items().reduce((sum, item) => sum + (item.name === 'obsidian' ? item.count : 0), 0) >= PORTAL_STONES;
/** The uses of a pickaxe that no way and no rock gets: see KEEP_USES and PORTAL_USES. `best` is the good one with the most left. */
const keptOf = (bot, item, best) => /^(diamond|netherite)/.test(item.name) ? (carriesPortal(bot) ? PORTAL_USES : LAST_USES) : item === best ? KEEP_USES : LAST_USES;
const LAST_USES = 3; // of any other: the server counts a quick dig a moment late, and at 1 the pickaxe broke
const HARDLY_SLOWER = 0.06; // seconds a block, one tick
const TORCH_EVERY = 8;
const PICK_LOW = 40, PICK_AGAIN_MS = 20000; // (r4/start) uses left in the last stone pickaxe at which another is made in the Nether, and when that is tried again
const PICK_FOR_STEPS = 20, PICK_IN_PEACE = 10; // steps still to dig that a stone pickaxe is made for, and how near no enemy may be
const SPARING_S = 1; // a block placed in a sealed tunnel, as long as that finds a way: rather a bend through rock than a tube through the open
const GIVES = /^(netherrack|basalt|blackstone|(crimson|warped)_nylium|nether_bricks|stone|cobblestone|deepslate|cobbled_deepslate|andesite|diorite|granite|tuff|end_stone|dirt|moss_block|(red_)?sandstone)$/; // dug, a block to close gaps with
const PICKED_UP = 0.7; // how much of that ends up in the bag
const RECKON_MS = 4000; // the longest search for that before a tunnel is begun
const ASK_AGAIN_MS = 600000; // the same tunnel given again in that time is begun although the blocks do not last
const PICK_STONE = ['cobblestone', 'cobbled_deepslate', 'blackstone'], KEEP_STONE = 15; // (r4) five pickaxes of three
const KEEP_FILLERS = 12; // in a sealed tunnel, to close the cell it stops in
// (r4) a tunnel that is there: how many cells of it are looked through, and what digging on costs a step at the least
const OLD_WAY_CELLS = 4000, NEW_STEP_S = 0.8;
const MOB_NEAR = 3; // a mob this near to the goal of a sealed tunnel: the last wall before it is not opened
const HORIZON = 32; // steps
const SEA_TOP = 33, DEEP_S = 1.5; // the lava sea stands to 31
const GAP_STEPS = 8; // a search takes a third of a second in a cave, so for a gap beside the way only every so many steps
const LOOK_STEPS = 3; // so many steps on are looked at again on the way, for what has come into view
const PLACE_MOST = 8, PLACE_MS = 320; // so many blocks in that time, a little under what the server takes
const SHUT_MS = 8000; // how long a sealed tunnel that can not be closed goes on trying

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const keyOf = (p) => `${p.x},${p.y},${p.z}`;
const show = (p) => `(${p.x}, ${p.y}, ${p.z})`;
const isLiquid = (block) => !!block && (block.name === 'lava' || isWaterBlock(block));
const isSolid = (block) => !!block && !isLiquid(block) && (block.boundingBox === 'block' || CLINGS.test(block.name));
/** (r4) What no block is put into. A portal takes none, and whoever just came through stands in one half beside the other. It is no wall: see leaks. */
const isShut = (block) => isSolid(block) || block?.name === 'nether_portal';

/** The result of a promise, or an error after `ms`: the game sometimes never answers a dig or a placement. */
async function within(promise, ms) {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('no answer in time')), ms); });
    try {
        return await Promise.race([promise, late]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * (r4) Waits until the server takes one more block. A Paper server takes nine placements in 300 ms and drops the next one
 * without a word (checkLimit in its packet handler), and the bot then stands there until its patience is over.
 */
export async function placeInTime(bot, now = Date.now) {
    const sent = (bot.blocks_sent ??= []);
    while (sent.length && now() - sent[0] >= PLACE_MS) sent.shift();
    while (sent.length >= PLACE_MOST) {
        await sleep(Math.max(1, PLACE_MS - (now() - sent[0])));
        while (sent.length && now() - sent[0] >= PLACE_MS) sent.shift();
    }
    sent.push(now());
}

const usesLeft = (item) => (item.maxDurability ?? Infinity) - (item.durabilityUsed ?? 0);
const isPickaxe = (item) => item.name.endsWith('_pickaxe');
const TIER = (item) => ['wooden', 'golden', 'stone', 'iron', 'diamond', 'netherite'].indexOf(item.name.split('_')[0]);
const isStrong = (item) => /^(iron|diamond|netherite)_pickaxe$/.test(item.name);
// (r4) "diamond_digs" in the profile (agent.js sets bot.diamond_digs): a diamond pickaxe with more uses than this digs everything, and no stone
// one is made or worn beside it. 1561 uses are twelve stone pickaxes. From here down it is as before: stone first, the last KEEP_USES for obsidian
export const DIAMOND_SPARE = 300;
const isDiamond = (item) => /^(diamond|netherite)_pickaxe$/.test(item.name);
// (r4) In the Nether, with fewer uses than USES_LOW left in all pickaxes together, new ones are made before a long job goes on, and where none
// can be made the job ends and says so: one bot died digging by hand in the open at a blaze spawner, another lost eight minutes there
export const USES_LOW = 150, USES_TOLD = 300;
/** The uses left in all pickaxes together, read from the items. */
export const pickUses = (bot) => bot.inventory.items().filter(isPickaxe).reduce((sum, item) => sum + Math.max(0, usesLeft(item)), 0);
/** The same in words, by kind. */
export const pickUsesSaid = (bot) => {
    const picks = bot.inventory.items().filter(isPickaxe);
    return picks.length ? `${pickUses(bot)} uses left in all (${picks.map(item => `${item.name.replace('_pickaxe', '')} ${Math.max(0, usesLeft(item))}`).join(', ')})` : 'no pickaxe';
};
/**
 * In the Nether, with too few uses left: what to tell the model, as the end of a sentence. Null when there are enough.
 * low: what the job takes. A job asks this before it digs anything, so that being told costs no use: a hunt that was given again and again
 * opened its cell each time, and wore its last pickaxe down to nothing.
 */
export function pickaxesShort(bot, low = USES_LOW) {
    if (!/nether/.test(bot.game?.dimension ?? '') || pickUses(bot) >= low) return null;
    return `your pickaxes are nearly worn out, ${pickUsesSaid(bot)}, fewer than ${low}, and no new one could be made here. MAKE STONE PICKAXES FIRST, and do not give this job again before that: it ends at once until there are ${low} uses. One takes 3 cobblestone, cobbled deepslate or blackstone, 2 sticks (or planks or logs) and a crafting table, shut in. With nothing to make them of, keep what is left for the way home and go back by tunnels that are there`;
}
/** The diamond pickaxe that does the digging, or undefined. */
export const diamondThatDigs = (bot) => (bot.diamond_digs === true ? bot.inventory.items().filter(item => isDiamond(item) && usesLeft(item) > DIAMOND_SPARE).sort((a, b) => usesLeft(b) - usesLeft(a))[0] : undefined);

/**
 * (r4) Whether to make a stone pickaxe now: a long way still to dig through the soft rock of the Nether, which a stone one
 * digs nearly as fast, and only better ones left for it. Or no other pickaxe at all with uses left: then in any world and for
 * any way, since the dig ends without one.
 */
export function wantsStonePickaxe(bot, steps_left) {
    const picks = bot.inventory.items().filter(isPickaxe);
    if (diamondThatDigs(bot)) return false;
    const nether = /nether/.test(bot.game?.dimension ?? ''), uses = softUses(bot);
    // (r4) a long way is not begun or gone on with on the last uses of all of them
    if (nether && picks.length && steps_left > PICK_FOR_STEPS && pickUses(bot) < USES_LOW) return !enemyBy(bot);
    // (r4/start) in the Nether already when the last one will not last for the way: where it is worn out there may be an enemy by, or no stone left
    if (!picks.length || uses > (nether && 2 * steps_left > uses ? PICK_LOW : 0)) return false;
    if (picks.some(isStrong) && (steps_left <= PICK_FOR_STEPS || !nether)) return false;
    return !enemyBy(bot);
}

/**
 * (r4/start) For the hunts and searches of the Nether, which dig without a tunnel of digTunnel: another stone pickaxe when the last one is nearly worn
 * out or gone, out of what is carried. Without the things for it, or with an enemy near, it returns at once. shut: the bot stands in a closed cell.
 * The table goes only into the wall then, where rock is all round it, or only into the cell table_at, and it is always taken up again.
 * A hunt of a quarter of an hour wore out all that a bot had, with sticks and a table in the pack.
 * @returns {Promise<boolean>} whether one was made.
 */
export async function freshPickaxe(bot, { shut = false, table_at = null } = {}) {
    // (r4) why none could be made is kept (bot.pick_why) and goes into the log: a hunt was turned away 300 times with all for one in its bag,
    // and nothing said which of these lines it was
    const no = (why) => { bot.pick_why = why; console.log(`freshPickaxe ${bot.username ?? ''}: none made: ${why}`); return false; };
    if (bot.interrupt_code || !/nether/.test(bot.game?.dimension ?? '')) return false;
    if (Date.now() < (bot.pick_again ?? 0)) return no(`waiting ${Math.ceil((bot.pick_again - Date.now()) / 1000)} s after a try that failed${bot.pick_failed ? ` (${bot.pick_failed})` : ''}`);
    if ((softUses(bot) > PICK_LOW && pickUses(bot) >= USES_LOW) || diamondThatDigs(bot)) return false;
    if (!shut && !table_at && enemyBy(bot)) {
        const foe = Object.values(bot.entities ?? {}).filter(e => e?.position && e !== bot.entity && isHostile(e) && !(e.name === 'enderman' && e.metadata?.[17] !== true)).sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0];
        return no(`a ${foe?.name ?? 'mob'} ${Math.round(foe?.position.distanceTo(bot.entity.position) ?? 0)} blocks off, and the bot not shut in`);
    }
    bot.pick_why = null;
    const make = () => (bot.makeStonePickaxe ?? skills.makeStonePickaxe)(bot, table_at ? { cell: table_at } : shut ? { walled: true } : null);
    let made = !!await make();
    // (r4) and more, until there are uses for the job again
    for (let more = 0; made && more < 2 && pickUses(bot) < USES_LOW && !bot.interrupt_code; more++) if (!await make()) break;
    if (!made) { bot.pick_again = Date.now() + PICK_AGAIN_MS; bot.pick_failed = bot.pick_why ?? 'the craft did not work'; no(bot.pick_failed); }
    else bot.pick_why = bot.pick_failed = null;
    return made;
}

/** The uses left in the wooden and stone pickaxes that are not at their last. */
const softUses = (bot) => bot.inventory.items().filter(item => isPickaxe(item) && !isStrong(item) && usesLeft(item) > LAST_USES).reduce((sum, item) => sum + usesLeft(item), 0);
// (r4) a calm enderman is no enemy: in a warped forest one is always that near, and no pickaxe was ever made there
const enemyBy = (bot) => Object.values(bot.entities ?? {}).some(e => e?.position && e !== bot.entity && isHostile(e) && !(e.name === 'enderman' && e.metadata?.[17] !== true) && e.position.distanceTo(bot.entity.position) < PICK_IN_PEACE);

/**
 * What to dig a block with, and how long it takes. Stone pickaxes go before the only iron one, whose last uses are
 * kept for ores. With uses to spare, or where it is said that there are (bot.iron_to_spare), as with a diamond pickaxe or two iron ones, the fastest is taken.
 * @returns {{item: object|null, seconds: number}|null} null when it can not be mined with what the bot carries.
 */
export function toolFor(bot, block) {
    const items = bot.inventory.items();
    const seconds = (item) => block.digTime(item?.type ?? null, false, false, false, item?.enchants ?? [], bot.entity?.effects ?? {}) / 1000;
    // snow drops nothing without a shovel, but any hand digs it
    const needs_pick = !!block.harvestTools && !/shovel/.test(block.material ?? '');
    if (needs_pick || /pickaxe/.test(block.material ?? '')) {
        const picks = items.filter(isPickaxe);
        const strong = picks.filter(isStrong).sort((a, b) => usesLeft(b) - usesLeft(a));
        // (r4) two of them are plenty until the last is down to what is kept for ores: whole stairs were dug with stone and wood beside them
        const plenty = bot.iron_to_spare || strong.length > 1 || strong.reduce((sum, item) => sum + usesLeft(item), 0) > 300;
        const last = /^(deepslate_)?(diamond|gold)_ore$/.test(block.name); // (r4/start) that is what the last uses are kept for
        const usable = picks
            .filter(item => !block.harvestTools || block.harvestTools[item.type])
            // (r4) nor the last uses of a diamond one while an iron one has more left: only that digs obsidian
            .filter(item => usesLeft(item) > (last ? LAST_USES : keptOf(bot, item, strong[0])))
            .sort((a, b) => (plenty ? 0 : isStrong(a) - isStrong(b)) || seconds(a) - seconds(b));
        // (r4) "diamond_digs": the diamond one with uses to spare, whatever the rock. The stone one beside it is a spare
        const hard = diamondThatDigs(bot);
        if (hard && usable.includes(hard)) return { item: hard, seconds: seconds(hard) };
        // (r4) soft rock with the cheapest that is hardly slower: a diamond pickaxe was worn out on netherrack
        const best = plenty ? usable.filter(item => seconds(item) <= seconds(usable[0]) + HARDLY_SLOWER).sort((a, b) => TIER(a) - TIER(b) || seconds(a) - seconds(b))[0] : usable[0];
        if (best) return { item: best, seconds: seconds(best) };
        if (needs_pick) return null;
    }
    const others = items.filter(item => /_(shovel|axe)$/.test(item.name) && usesLeft(item) > 1 && seconds(item) < seconds(null))
        .sort((a, b) => seconds(a) - seconds(b));
    if (others.length) return { item: others[0], seconds: seconds(others[0]) };
    // by hand, and not with a pickaxe in it: that would wear for nothing
    return { item: fillerOf(bot), seconds: seconds(null) };
}

/** (r4/start) The uses a tunnel gets out of the pickaxes of stone and better, by what toolFor keeps back. With none the bot digs nowhere, though it carries some. */
export function usesToDig(bot) {
    const picks = bot.inventory.items().filter(item => isPickaxe(item) && !/^(wooden|golden)/.test(item.name));
    const best = picks.filter(isStrong).sort((a, b) => usesLeft(b) - usesLeft(a))[0];
    return picks.reduce((all, item) => all + Math.max(0, usesLeft(item) - keptOf(bot, item, best)), 0);
}

/** (r4) The tools carried, by kind: how many, and the uses left in all of them. */
export function usesOf(bot) {
    const uses = {};
    for (const item of bot.inventory?.items() ?? []) {
        if (!/_(pickaxe|axe|shovel|hoe)$/.test(item.name) || !Number.isFinite(usesLeft(item))) continue;
        uses[item.name] ??= { count: 0, left: 0 };
        uses[item.name].count++;
        uses[item.name].left += usesLeft(item);
    }
    return uses;
}

/** (r4) What a job took off the tools, as a sentence that begins with a space: '' when no pickaxe broke and little was used. */
export function toolsUsed(before, after, least = 20) {
    const said = [];
    for (const [name, was] of Object.entries(before)) {
        const now = after[name] ?? { count: 0, left: 0 };
        if (now.count < was.count) said.push(was.count - now.count === 1 && was.count === 1 ? `your only ${name} is gone (${was.left} uses)` : `${was.count - now.count} ${name} gone, ${now.count} with ${now.left} uses left`);
        else if (was.left - now.left >= least) said.push(`${was.left - now.left} uses of ${name}, ${now.left} left`);
    }
    return said.length ? ` Used up: ${said.join('; ')}.` : '';
}

/** What to close a gap with. (r4) With a crafting table carried, the last stone that pickaxes are made of goes in only when there is nothing else. */
export function fillerOf(bot) {
    const items = bot.inventory.items(), count = (name) => items.reduce((sum, i) => sum + (i.name === name ? i.count : 0), 0);
    const stone = PICK_STONE.reduce((most, name) => count(name) > count(most) ? name : most);
    const kept = items.some(i => i.name === 'crafting_table') && count(stone) <= (bot.pick_stone ?? KEEP_STONE) ? stone : null; // (r4) "pick_stone" in the profile, 64
    const held = pickStoneHeld(bot); // never, not as the last block either: see there
    const name = FILLERS.find(name => name !== kept && name !== held && count(name)) ?? (kept === held ? null : kept);
    return items.find(i => i.name === name) ?? null;
}

/**
 * (r4) In the Nether, while the pickaxes have fewer than USES_LOW uses in all: the kind of stone a new one is made of, when no more of it is
 * carried than those that are short take (three each). It goes into no wall, floor or cell then, from whatever places blocks. A bot closed
 * itself in with its three cobblestone and then had "fewer than 3 cobblestone in the bag" for the pickaxe. Null when nothing is held back.
 */
export function pickStoneHeld(bot) {
    if (!/nether/.test(bot.game?.dimension ?? '') || pickUses(bot) >= USES_LOW) return null;
    const items = bot.inventory.items(), count = (name) => items.reduce((sum, i) => sum + (i.name === name ? i.count : 0), 0);
    const stone = PICK_STONE.reduce((most, name) => count(name) > count(most) ? name : most);
    return count(stone) > 0 && count(stone) <= 3 * Math.ceil((USES_LOW - pickUses(bot)) / 131) ? stone : null;
}

/** (r4) The leaves carried, for blocksFor: blocks that go only where nothing can light them. Null when they are switched off or there are none. */
const leavesOther = (bot) => (bot.leaves_first !== false && leavesCount(bot) ? { count: leavesCount(bot), fits: leafJudge(bot) } : null);

const fillersOf = (bot) => bot.inventory.items().reduce((sum, i) => sum + (FILLERS.includes(i.name) ? i.count : 0), 0);

/**
 * What the search needs to know of a cell, read once for each search.
 * @returns {function(number, number, number): object} kind is unknown, liquid, danger, open or solid; seconds is how
 *   long a solid one takes to dig, Infinity when it can not or must not be; falls and floor say what they say.
 *   (r4) With "sight" on "honest" what the bot has not seen (nor hears, a liquid close by) is planned as plain rock: unseen.
 */
// bot.keep_to_rock (r4/start, overworld): caves are kept out of. What is open and not dug by the bot is never stepped into, and shut as soon as it shows
export function surveyor(bot, no_tool = new Set()) {
    const cells = new Map(), times = new Map(), honest = isHonest(), rock = !!bot.keep_to_rock, dug = (honest || rock) && tunnelsOf(bot), nether = /nether/.test(bot.game?.dimension ?? '');
    const plain = { kind: 'solid', seconds: 0.6, falls: false, gives: true, floor: true, unseen: true }, deep = { ...plain };
    const read = (x, y, z) => {
        const p = new Vec3(x, y, z), block = bot.blockAt(p);
        if (!block) return { kind: 'unknown' };
        if (honest && !dug.has(keyOf(p)) && !dug.has(keyOf(p.offset(0, -1, 0))) && !isKnown(bot, p)) return y <= SEA_TOP && nether ? deep : plain;
        if (isLiquid(block)) return { kind: 'liquid', name: block.name, spared: !!bot.spare_lava && block.name === 'lava' };
        if (BURNS.test(block.name)) return { kind: 'danger' };
        if (!isSolid(block)) return { kind: rock && !ownCell(bot, p) ? 'danger' : 'open' };
        if (!times.has(block.type)) {
            let seconds = Infinity;
            if (block.diggable && block.hardness >= 0 && block.hardness <= 10 && !LEAVE.test(block.name)) {
                seconds = toolFor(bot, block)?.seconds ?? Infinity;
                if (seconds === Infinity) no_tool.add(block.name);
            }
            times.set(block.type, seconds);
        }
        const top = Math.max(0, ...(block.shapes ?? []).map(shape => shape[4]));
        // (r4/start) spikes that hang from it or stand on it come down when it is dug, and they kill: only where there is no other way
        const spikes = [1, -1].some(up => { const by = p.offset(0, up, 0); return bot.blockAt(by)?.name === 'pointed_dripstone' && (!honest || isKnown(bot, by)); });
        // a plug in the mouth of a cave is a wall: dug out again it would lead on into the cave, plug by plug
        return { kind: 'solid', seconds: rock && bot.cave_plugs?.has(keyOf(p)) ? Infinity : times.get(block.type) + (spikes ? SPIKES_S : 0), falls: FALLS.test(block.name), gives: GIVES.test(block.name),
            floor: block.boundingBox === 'block' && top > 0.8 && top <= 1 && !BAD_FLOOR.test(block.name) };
    };
    if (honest) { // it takes as long as what the bot stands on
        const { x, y, z } = bot.entity.position, under = read(Math.floor(x), Math.floor(y - 0.01), Math.floor(z));
        plain.seconds = under.seconds < Infinity ? under.seconds : nether ? 0.3 : 0.6;
        deep.seconds = plain.seconds + DEEP_S; // the lava sea of the Nether, as any player knows: down there it is hardly ever rock all the way
    }
    return (x, y, z) => {
        const key = `${x},${y},${z}`;
        let cell = cells.get(key);
        if (!cell) cells.set(key, cell = read(x, y, z));
        return cell;
    };
}

/**
 * (r4) What has come into view on the next steps that is not the rock it was planned as: 'bar' for a liquid, gravel, or what can not
 * be dug or stood on, 'gap' for an opening, which can be closed as well, or null. planned: the surveyor the way was planned with.
 */
export function cameIntoView(bot, planned, from, way) {
    if (!isHonest() || !planned) return null;
    const now = surveyor(bot);
    let gap = null;
    for (const [i, to] of way.slice(0, LOOK_STEPS).entries()) {
        const { open, floor } = cellsOfStep(i ? way[i - 1] : from, to);
        for (const p of [floor, ...open, ...open.flatMap(p => AROUND.map(([dx, dy, dz]) => p.offset(dx, dy, dz)))]) {
            if (!planned(p.x, p.y, p.z).unseen) continue;
            const is = now(p.x, p.y, p.z);
            if (is.kind === 'open') gap = 'gap';
            else if (is.kind !== 'solid' || (open.some(q => q.equals(p)) && (is.falls || is.seconds === Infinity)) || (p === floor && !is.floor)) return 'bar';
        }
    }
    return gap;
}

/** (r4) How many steps of a way lead through what was not seen, and are only taken for rock. */
export const unseenSteps = (look, start, way) => way.filter((to, i) => cellsOfStep(i ? way[i - 1] : start, to).open.some(p => look(p.x, p.y, p.z).unseen)).length;

/** The cells a step needs open, top first, and the block it ends on. */
export function cellsOfStep(from, to) {
    const open = [];
    if (to.y > from.y) open.push(from.offset(0, 2, 0)); // room to jump
    for (let y = Math.max(from.y, to.y) + 1; y >= to.y; y--) open.push(new Vec3(to.x, y, to.z));
    return { open, floor: to.offset(0, -1, 0) };
}

// (r4/start) bot.spare_lava: on the way to the shore of a pool. What a sealed tunnel passes it fills, and three sources of ten were gone
const SPARED = 6;
const wetCost = (cell, above = false) => (above ? WET_ABOVE_S : WET_S)[cell.name === 'lava' ? 'lava' : 'water'] * (cell.spared ? SPARED : 1);

// ---- (r4) the tunnels and stairs this bot has dug, by dimension, for as long as it is in the game ----
// feet cell => whether it was dug closed on every side. They are ways to walk again, and their walls are not to be mined.
const MOST_CELLS = 20000;
const FROM_FAR = 24, DIG_THERE_S = 0.9; // how far off a tunnel is gone to, and what a step to it costs at the most

/** Whether a cell is the bot's own: dug by it, the feet or the head of a tunnel of its own, or where it stands. */
function ownCell(bot, p) {
    // what is dug ahead of the next step is no step yet: taken for a cave it was walled up, and gone round
    if (bot.own_digs?.has(keyOf(p))) return true;
    const cells = tunnelsOf(bot), me = bot.entity.position.floored();
    return cells.has(keyOf(p)) || cells.has(keyOf(p.offset(0, -1, 0))) || (p.x === me.x && p.z === me.z && p.y >= me.y && p.y <= me.y + 1);
}

/** Whether the bot stands beside a cave that it has walled off. */
export function besidePlug(bot) {
    const feet = bot.entity.position.floored();
    return !!bot.cave_plugs?.size && [feet, feet.offset(0, 1, 0)].some(p => AROUND.some(([dx, dy, dz]) => bot.cave_plugs.has(keyOf(p.offset(dx, dy, dz)))));
}

function tunnelsOf(bot) {
    const all = bot.own_tunnels ??= {}, here = String(bot.game?.dimension ?? '');
    return all[here] ??= new Map();
}

/** Remembers a cell of a tunnel, a closed cell or stairs that the bot's feet can be in. `sealed`: its walls keep something out. */
export function rememberCell(bot, { x, y, z }, sealed = true) {
    const cells = tunnelsOf(bot), key = `${x},${y},${z}`;
    const was = cells.get(key) === true; // walked through later without closing anything, a sealed one stays one
    cells.delete(key); // to the end: the oldest are let go first
    cells.set(key, sealed || was);
    if (cells.size > MOST_CELLS) cells.delete(cells.keys().next().value);
}

/**
 * Whether the block at a position belongs to a tunnel or a closed cell of the bot's own: a wall, the roof or the floor of a
 * sealed one, placed or grown, or the floor of any. Mining it opens the tunnel or takes the way. For collectBlocks.
 */
export function isOwnWall(bot, { x, y, z }) {
    const cells = tunnelsOf(bot);
    if (cells.size === 0) return false;
    if (cells.has(`${x},${y + 1},${z}`)) return true;
    // beside the feet or the head of a cell, or over its head
    return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => [y, y - 1].some(feet => cells.get(`${x + dx},${feet},${z + dz}`) === true)) ||
        cells.get(`${x},${y - 2},${z}`) === true;
}

/**
 * The cell of a tunnel of the bot's own to go to first, when walking through it from there saves digging: stairs were dug
 * a second time beside the ones that began a few blocks off. Null when none does.
 */
export function wayIn(bot, start, goal) {
    const cells = tunnelsOf(bot), from = keyOf(start);
    if (cells.size === 0 || cells.has(from)) return null;
    const nodes = new Map(), buckets = []; // by tenths of a second
    const put = (key, cell, g, entry) => {
        if ((nodes.get(key)?.g ?? Infinity) <= g) return;
        const node = { cell, g, entry };
        nodes.set(key, node);
        (buckets[Math.round(g * 10)] ??= []).push(node);
    };
    for (const key of cells.keys()) {
        const [x, y, z] = key.split(',').map(Number);
        const steps = Math.max(Math.abs(x - start.x) + Math.abs(z - start.z), Math.abs(y - start.y));
        if (steps <= FROM_FAR) { const cell = new Vec3(x, y, z); put(key, cell, steps * DIG_THERE_S, cell); }
    }
    let best = null, least = goal.left(start) * NEW_STEP_S - 5;
    for (let i = 0; i < buckets.length; i++) for (let j = 0; j < (buckets[i]?.length ?? 0); j++) {
        const { cell, g, entry } = buckets[i][j], key = keyOf(cell);
        if (nodes.get(key).g < g) continue;
        const all = g + goal.left(cell) * NEW_STEP_S;
        if (all < least) { least = all; best = entry; }
        for (const [dx, dz] of Object.values(WAYS)) for (const dy of [0, -1, 1]) {
            const next = cell.offset(dx, dy, dz);
            if (cells.has(keyOf(next))) put(keyOf(next), next, g + WALK_S, entry);
        }
    }
    return best;
}

/** What a step costs in seconds, Infinity when it can not be taken. */
function stepCost(look, from, to, { sealed, fillers, keep, place_s = PLACE_S }) {
    const { open, floor } = cellsOfStep(from, to);
    const inside = new Set([from, from.offset(0, 1, 0), ...open].map(keyOf));
    let cost = WALK_S;
    const under = look(floor.x, floor.y, floor.z);
    if (under.kind === 'open' || under.kind === 'liquid') {
        if (!fillers) return Infinity;
        cost += under.kind === 'open' ? place_s * 2 : place_s * 4 + (under.spared ? wetCost(under) : 0);
    } else if (under.kind !== 'solid' || !under.floor) return Infinity;
    else if (under.falls) { // with nothing under it, it goes down as soon as a block beside it changes
        let y = floor.y - 1;
        while (look(floor.x, y, floor.z).falls) y--;
        if (look(floor.x, y, floor.z).kind !== 'solid') {
            if (!fillers) return Infinity;
            cost += under.seconds + place_s * 3;
        }
    }

    for (const p of open) {
        const cell = look(p.x, p.y, p.z);
        const wet = cell.kind === 'liquid';
        if (cell.kind === 'unknown' || cell.kind === 'danger' || (wet && !fillers)) return Infinity;
        if (wet) cost += wetCost(cell); // filled, and dug out again once what is around it is closed
        const solid = cell.kind === 'solid';
        if (solid) {
            if (cell.seconds === Infinity || keep?.has(keyOf(p))) return Infinity;
            cost += cell.seconds;
        }
        for (const [dx, dy, dz] of AROUND) {
            const x = p.x + dx, y = p.y + dy, z = p.z + dz;
            if (inside.has(`${x},${y},${z}`) || (x === floor.x && y === floor.y && z === floor.z)) continue;
            const beside = look(x, y, z);
            if (beside.kind === 'unknown') return Infinity;
            // a liquid is let in by opening the cell, and lava is not walked past
            if (beside.kind === 'liquid' && (solid || wet || sealed || beside.name === 'lava')) {
                if (!fillers) return Infinity;
                cost += wetCost(beside, dy === 1);
            } else if (sealed && beside.kind !== 'solid') {
                if (!fillers) return Infinity;
                // (r4) what lies ahead is mostly walked into next: planWay counts it where the way turns off
                if (dx !== to.x - from.x || dz !== to.z - from.z || dy) cost += place_s;
            }
        }
        // loose stuff over it comes down until there is no more, and what lies on that comes after it
        if (cell.kind !== 'open' || sealed) {
            let y = p.y + 1;
            while (y < p.y + 24 && !inside.has(`${p.x},${y},${p.z}`) && look(p.x, y, p.z).falls) {
                cost += 0.4 + look(p.x, y, p.z).seconds;
                y++;
            }
            if (y > p.y + 1 && look(p.x, y, p.z).kind === 'liquid') return Infinity;
            // (r4) never: a bot at 6 health opened the cell over its head for a step up, the sand of a whole dune came down on it, and it choked
            if (y > p.y + 1 && p.x === from.x && p.z === from.z) return Infinity;
        }
    }
    return cost;
}

/**
 * Searches a way of steps, each to a cell beside and at most one up or down, through rock as well as open air.
 * @param {function} look - what surveyor returns.
 * @param {Vec3} start - the cell the bot stands in.
 * @param {{left: function(Vec3): number, side: number[]|undefined}} goal - how many steps are still needed from a
 *   cell at the least, 0 there; side is the direction to keep to if one is wanted.
 * @param {object} [options] - sealed: what is open around the way has to be closed. fillers: whether there are blocks
 *   for that and for floors. whole: all the way on honest sight as well. keep: cells not to dig. closed: cells not to stand in. max_nodes: where to give up.
 * @returns {Promise<{path: Vec3[], complete: boolean, reached: boolean}>} the cells after start. Not complete: the way to the nearest
 *   cell that was found, empty when none is nearer than start. (r4) On honest sight a way that is HORIZON nearer is enough, as what
 *   comes after it is not known: reached.
 */
export async function planWay(look, start, goal, options = {}) {
    const { closed = new Set(), max_nodes = 4000, stopped = () => false } = options;
    const enough = isHonest() && !options.whole ? Math.max(0, goal.left(start) - HORIZON) : 0;
    // rock like that under the bot, so that a search through more of it goes straight on
    const rock = look(start.x, start.y - 1, start.z).seconds;
    const weight = 1.6 * (WALK_S + 2 * Math.min(1.2, Math.max(0.1, rock || 0.5)));
    const first = { cell: start, g: 0, left: goal.left(start), parent: null };
    first.f = first.left * weight;
    const best_g = new Map([[keyOf(start), 0]]);
    const heap = [first];
    const before = (a, b) => a.f < b.f || (a.f === b.f && a.left < b.left);
    const push = (node) => {
        let i = heap.push(node) - 1;
        while (i > 0) {
            const up = (i - 1) >> 1;
            if (!before(node, heap[up])) break;
            heap[i] = heap[up];
            i = up;
        }
        heap[i] = node;
    };
    const pop = () => {
        const top = heap[0], last = heap.pop();
        if (!heap.length) return top;
        let i = 0;
        for (;;) {
            let down = 2 * i + 1;
            if (down >= heap.length) break;
            if (down + 1 < heap.length && before(heap[down + 1], heap[down])) down++;
            if (!before(heap[down], last)) break;
            heap[i] = heap[down];
            i = down;
        }
        heap[i] = last;
        return top;
    };
    let nearest = first, end = null, breath = Date.now();
    for (let nodes = 0; heap.length && nodes < max_nodes && !end; nodes++) {
        if (Date.now() - breath > 15) { // the bot's own ticks go on meanwhile
            await sleep(0);
            breath = Date.now();
            if (stopped()) break;
        }
        const node = pop();
        if (node.g > best_g.get(keyOf(node.cell))) continue;
        if (node.left < nearest.left || (node.left === nearest.left && node.g < nearest.g)) nearest = node;
        if (node.left <= enough) { end = node; break; }
        for (const [dx, dz] of Object.values(WAYS)) for (const dy of [0, -1, 1]) {
            const to = node.cell.offset(dx, dy, dz);
            const key = keyOf(to);
            if (closed.has(key)) continue;
            let cost = stepCost(look, node.cell, to, options);
            if (cost === Infinity) continue;
            const from = node.parent?.cell;
            if (from && (node.cell.x - from.x !== dx || node.cell.z - from.z !== dz)) {
                cost += TURN_S;
                if (options.sealed) for (const y of [0, 1])
                    if (look(2 * node.cell.x - from.x, node.cell.y + y, 2 * node.cell.z - from.z).kind === 'open') cost += options.place_s ?? PLACE_S;
            }
            if (goal.side && (goal.side[0] !== dx || goal.side[1] !== dz)) cost += 0.5;
            const g = node.g + cost;
            if (g >= (best_g.get(key) ?? Infinity)) continue;
            if (cutsOwnWay(node, to)) continue;
            best_g.set(key, g);
            const left = goal.left(to);
            push({ cell: to, g, left, f: g + left * weight, parent: node });
        }
    }
    const path = [];
    for (let node = end ?? nearest; node.parent; node = node.parent) path.unshift(node.cell);
    return { path, complete: !!end && end.left === 0, reached: !!end };
}

/**
 * (r4) planWay for digWay. A sealed tunnel goes through rock where there is some: a block costs it more than the time to place it.
 * When that finds no whole way, or the last plan brought the bot no nearer, by the time alone, as before.
 */
export async function planTunnel(look, cell, goal, options, stuck = false) {
    if (!options.sealed || !options.fillers || stuck) return await planWay(look, cell, goal, stuck && isHonest() ? { ...options, whole: true, max_nodes: 16000 } : options);
    const sparing = await planWay(look, cell, goal, { ...options, place_s: SPARING_S });
    if (sparing.reached || options.stopped?.()) return sparing;
    const quick = await planWay(look, cell, goal, options);
    return quick.reached || !sparing.path.length ? quick : sparing;
}

/** (r4) Goes on planning from the end of a plan, as the dig will, to where the goal or the end of what can be seen is. */
export async function wholeWay(look, start, goal, found, options) {
    const way = [...found.path], keep = new Set(options.keep), begin = Date.now();
    let { complete } = found, nearest = goal.left(start), stuck = 0;
    while (!complete && stuck < 3 && Date.now() - begin < RECKON_MS && !options.stopped?.()) {
        const cell = way.at(-1) ?? start, left = goal.left(cell);
        stuck = left < nearest ? 0 : stuck + 1;
        nearest = Math.min(nearest, left);
        way.forEach(c => keep.add(keyOf(c.offset(0, -1, 0))));
        const next = await planTunnel(look, cell, goal, { ...options, keep }, stuck > 0);
        if (!next.path.length) break;
        way.push(...next.path);
        complete = next.complete;
    }
    return { path: way, complete };
}

/**
 * (r4) What a sealed way takes: blocks placed all round it, and those it digs that will do for that.
 * @param {number} have - the blocks carried.
 * @param {{count: number, fits: function(Vec3): boolean}} [other] - blocks that go into some cells only, and there first.
 * @returns {{placed: number, back: number, lasts: number, missing: number}} back is what is picked up on the way, lasts how many of
 *   the steps can be closed with what is carried, and missing how many blocks more it would take for all of them.
 */
export function blocksFor(look, start, way, have = Infinity, other = null) {
    const room = new Set([start, start.offset(0, 1, 0)].map(keyOf)), shut = new Set();
    way.forEach((to, i) => cellsOfStep(i ? way[i - 1] : start, to).open.forEach(p => room.add(keyOf(p))));
    let placed = 0, back = 0, lasts = way.length, least = Infinity, spared = 0;
    const seen = new Set();
    const enter = (p) => {
        if (seen.has(keyOf(p))) return;
        seen.add(keyOf(p));
        if (look(p.x, p.y, p.z).gives) back += PICKED_UP;
        for (const [dx, dy, dz] of AROUND) {
            const q = p.offset(dx, dy, dz), key = keyOf(q);
            if (room.has(key) || shut.has(key) || look(q.x, q.y, q.z).kind === 'solid') continue;
            shut.add(key);
            placed++;
            if (other && spared < other.count && other.fits(q)) spared++;
        }
    };
    [start, start.offset(0, 1, 0)].forEach(enter);
    way.forEach((to, i) => {
        cellsOfStep(i ? way[i - 1] : start, to).open.forEach(enter);
        const rest = have + back + spared - placed - KEEP_FILLERS;
        if (rest < 0 && lasts === way.length) lasts = i;
        least = Math.min(least, rest);
    });
    return { placed, back: Math.floor(back), lasts, missing: Math.max(0, Math.ceil(-least)) };
}

/**
 * (r4) What a sealed tunnel from where the bot stands to a point would take, with nothing dug: to be asked before something that
 * can not be undone. Only what is loaded can be reckoned.
 * @param {number} have - the blocks to begin with, those carried if not given.
 * @returns {Promise<object>} what blocksFor returns, for the part that was looked at; steps in it; whole: whether that is all of
 *   it; unseen: how many steps at the least are left from its end to the point; guessed: how many of its steps are only taken for
 *   rock, as nobody has seen them; end: the cell it ends in.
 */
export async function reckonTunnel(bot, x, y, z, have = fillersOf(bot)) {
    const to = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)), look = surveyor(bot), start = standing(bot);
    const goal = { left: (c) => Math.max(Math.abs(c.x - to.x) + Math.abs(c.z - to.z), Math.abs(c.y - to.y)) };
    const options = { sealed: true, fillers: true, max_nodes: 4000, stopped: () => !!bot.interrupt_code };
    const { path, complete } = await wholeWay(look, start, goal, await planTunnel(look, start, goal, options), options);
    const end = path.at(-1) ?? start;
    return { ...blocksFor(look, start, path, have, leavesOther(bot)), steps: path.length, whole: complete, unseen: goal.left(end), guessed: unseenSteps(look, start, path), end };
}

/**
 * (r4) The way through a closed tunnel that is there already, as far as it is of use: planWay pulls toward the goal so
 * hard that it digs a new tunnel beside an old one with a bend in it. Every cell that can be walked to with nothing dug
 * and next to nothing closed is looked at, and the one from which the rest is the least work is gone to.
 * With `known` (a Map or Set of cells) only those are walked, closed or not: stairs and tunnels that are not sealed.
 * `all`: as near as it leads, however long the way.
 * @returns {Vec3[]} the cells after start. Empty when nothing is won by it.
 */
export function oldWay(look, start, goal, { closed = new Set(), fillers = true, known = null, all = false } = {}) {
    const worth = (node) => all ? node.left * 1000 + node.g : node.g + node.left * NEW_STEP_S;
    const first = { cell: start, g: 0, left: goal.left(start), parent: null };
    const seen = new Set([keyOf(start)]), edge = [first];
    let best = first;
    // in the order of the steps: in a tunnel one wide there is hardly ever a second way to a cell
    for (let i = 0; i < edge.length && edge.length < OLD_WAY_CELLS; i++) {
        const node = edge[i];
        for (const [dx, dz] of Object.values(WAYS)) for (const dy of [0, -1, 1]) {
            const to = node.cell.offset(dx, dy, dz), key = keyOf(to);
            if (seen.has(key) || closed.has(key) || (known && !known.has(key))) continue;
            if (cellsOfStep(node.cell, to).open.some(p => look(p.x, p.y, p.z).kind !== 'open')) continue;
            if (look(to.x, to.y - 1, to.z).kind !== 'solid') continue;
            const cost = stepCost(look, node.cell, to, { sealed: !known, fillers });
            if (cost > WALK_S + 2 * PLACE_S) continue; // one or two gaps in it are closed on the way
            seen.add(key);
            const next = { cell: to, g: node.g + cost, left: goal.left(to), parent: node };
            edge.push(next);
            if (worth(next) < worth(best) - 1) best = next;
        }
    }
    const path = [];
    for (let node = best; node.parent; node = node.parent) path.unshift(node.cell);
    return path;
}

/** Whether a step would dig away the floor of a step before it on the same way, or put its floor in the room of one. */
function cutsOwnWay(node, to) {
    for (let back = node, n = 0; back && n < 16; back = back.parent, n++) {
        const { x, y, z } = back.cell;
        if (x !== to.x || z !== to.z) continue;
        if (to.y < y ? y - 1 <= to.y + 2 : to.y - 1 <= y + 2) return true;
    }
    return false;
}

/** The cell the bot stands in. On an edge that is the one whose block holds it up. */
function standing(bot) {
    const pos = bot.entity.position;
    const cell = new Vec3(Math.floor(pos.x), Math.floor(pos.y + 0.2), Math.floor(pos.z));
    if (isSolid(bot.blockAt(cell.offset(0, -1, 0)))) return cell;
    const held = [[0.3, 0.3], [0.3, -0.3], [-0.3, 0.3], [-0.3, -0.3]]
        .map(([dx, dz]) => new Vec3(Math.floor(pos.x + dx), cell.y, Math.floor(pos.z + dz)))
        .filter(c => isSolid(bot.blockAt(c.offset(0, -1, 0))) && !isSolid(bot.blockAt(c)))
        .sort((a, b) => a.offset(0.5, 0, 0.5).distanceTo(pos) - b.offset(0.5, 0, 0.5).distanceTo(pos));
    return held[0] ?? cell;
}

/**
 * Walks to the middle of a cell beside the bot by the controls. It counts as there only near the middle, on the
 * ground and at the right height: 0.3 off, the body still stands on the step above, and every dig after that is
 * done from the wrong place. Careful is sneaking, which also stops at every edge, so it is not for a step down.
 */
async function moveTo(bot, cell, careful = false, on = null) {
    // (r4) on: the direction of the next step, when that is straight on, level and known to be good. The body then
    // goes through the cell at a run, and the keys stay down for the next step
    const end = Date.now() + 3000;
    let running = false;
    const x = cell.x + 0.5, z = cell.z + 0.5;
    try {
        while (Date.now() < end && !bot.interrupt_code && !bot.entity.isInLava) {
            const pos = bot.entity.position;
            if (FALLS.test(bot.blockAt(pos.offset(0, 1.62, 0))?.name ?? '')) return false; // gravel came down on it: that first
            const off = Math.hypot(x - pos.x, z - pos.z), up = cell.y - pos.y;
            const level = Math.abs(up) < 0.2;
            if (off < 0.2 && level && bot.entity.onGround && !on) return true;
            if (on && level && bot.entity.onGround) {
                const past = (pos.x - x) * on[0] + (pos.z - z) * on[1], aside = Math.abs((pos.x - x) * on[1] - (pos.z - z) * on[0]);
                if (past > -0.4 && aside < 0.2) { running = true; return true; }
            }
            if (off > 0.05) await bot.lookAt(new Vec3(x, pos.y + 1.62, z), true);
            bot.setControlState('sprint', !!on && level);
            bot.setControlState('sneak', careful && level);
            bot.setControlState('jump', up > 0.4);
            bot.setControlState('forward', off > 0.15);
            await sleep(50);
        }
        return false;
    } finally {
        for (const control of running ? ['jump', 'sneak'] : ['forward', 'jump', 'sneak', 'sprint']) bot.setControlState(control, false);
    }
}

/** One go at it: the state that its steps share, and what the report is made of. */
class Dig {
    constructor(bot, sealed) {
        this.bot = bot;
        this.sealed = sealed;
        this.keep = new Set(); // the floors of the way: not dug again
        this.refused = new Map(); // by cell: why a block did not go in
        this.put_there = new Set();
        this.closed = new Set(); // cells that failed
        this.own = []; // the cells the bot is in, head first
        this.fronts = []; // left open ahead in a sealed tunnel, until the next step shows which are walked into
        this.dug = 0;
        this.placed = 0;
        this.torches = 0;
        this.notes = [];
        this.walked = 0; // steps with nothing dug and nothing placed
        this.mine = new Set(); // cells it has dug
        this.room = new Set(); // every open cell of its steps
    }

    /** Lets go of the keys that a step at a run left down (moveTo). */
    halt() { for (const control of ['forward', 'sprint']) this.bot.setControlState(control, false); }

    /**
     * (r4) Whether a level step needs nothing but its own two blocks dug: a good floor, nothing loose over it, no
     * liquid or fire against it, and in a sealed tunnel rock all round, in front too: so nothing is opened ahead of time.
     */
    plain(from, to) {
        if (to.y !== from.y) return false;
        const { open, floor } = cellsOfStep(from, to);
        const under = this.at(floor);
        if (!isSolid(under) || under.boundingBox !== 'block' || FALLS.test(under.name) || BAD_FLOOR.test(under.name)) return false;
        if (Math.max(0, ...(under.shapes ?? []).map(shape => shape[4])) !== 1) return false;
        const skip = new Set([from, from.offset(0, 1, 0), ...open, floor].map(keyOf));
        for (const p of open) {
            const block = this.at(p);
            if (!block || isLiquid(block) || BURNS.test(block.name) || CLINGS.test(block.name) || LEAVE.test(block.name)) return false;
            for (const [dx, dy, dz] of AROUND) {
                const q = p.offset(dx, dy, dz);
                if (skip.has(keyOf(q))) continue;
                const beside = this.at(q);
                if (!beside || isLiquid(beside) || BURNS.test(beside.name) || FALLS.test(beside.name)) return false;
                if (this.sealed && !isSolid(beside)) return false;
            }
        }
        return true;
    }

    /** (r4) Digs the blocks of the step after the one that is being walked. Only for a plain step straight on. */
    async digAhead(from, to) {
        for (const p of cellsOfStep(from, to).open) {
            if (this.bot.interrupt_code || this.bot.entity.isInLava) return;
            const block = this.at(p);
            if (!isSolid(block)) continue;
            if (this.keep.has(keyOf(p)) || !await this.digOut(block)) return; // the step itself tries again, and says what is wrong
        }
    }

    /** (r4) A living thing whose body is in a cell: the server refuses a block there. */
    mobIn(p) {
        return Object.values(this.bot.entities ?? {}).find(e => {
            if (!e?.position || e === this.bot.entity || ['item', 'experience_orb', 'arrow'].includes(e.name)) return false;
            // slimes and magma cubes are as big as they say, and listed as the smallest: a big one reaches a block further
            const cube = /^(slime|magma_cube)$/.test(e.name) && typeof e.metadata?.[16] === 'number' ? 0.52 * e.metadata[16] : null;
            const half = (cube ?? e.width ?? 0.6) / 2;
            return e.position.x + half > p.x && e.position.x - half < p.x + 1 && e.position.z + half > p.z && e.position.z - half < p.z + 1 &&
                e.position.y < p.y + 1 && e.position.y + (cube ?? e.height ?? 1.8) > p.y;
        }) ?? null;
    }

    /** (r4) Hits an enemy that stands where a block has to go. A calm mob is never hit. True when it did. */
    async hitOut(mob) {
        const { bot } = this;
        if (!mob || !isHostile(mob) || !bot.attack) return false;
        await this.hold(bestWeapon(bot)).catch(() => {});
        await bot.lookAt(mob.position.offset(0, (mob.height ?? 1.8) * 0.6, 0), true);
        bot.attack(mob);
        return true;
    }

    /** (r4) fill for a side or a floor of a sealed tunnel: a block that was not taken is tried again, as what kept it out moves on or is hit. */
    async shut(q, inside) {
        this.kept_out = null;
        if (await this.fill(q, inside)) return true;
        for (let round = 0; round < 5 && this.sealed && this.kept_out && fillerOf(this.bot) && !this.bot.interrupt_code && !this.bot.entity.isInLava; round++) {
            const mob = this.mobIn(this.kept_out);
            if (!mob && round >= 2) break;
            await sleep(await this.hitOut(mob) ? 600 : 300);
            if (await this.fill(q, inside)) return true;
        }
        return false;
    }

    /**
     * (r4) Closes the last cell of a sealed tunnel, before anything else is done. A mob in a gap keeps the block out: an
     * enemy is hit until it is gone, a calm one never. When a side stays open, the bot steps back into the tunnel
     * it came by and closes that in front of itself.
     * @returns {Promise<{open: Vec3[], back: boolean}>} the sides still open, and whether it stepped back.
     */
    async shutIn(cell, came_from) {
        const { bot } = this;
        const until = Date.now() + SHUT_MS;
        const insideOf = (at, before) => new Set([at, at.offset(0, 1, 0), ...(before ? [...cellsOfStep(at, before).open, before, before.offset(0, 1, 0)] : [])].map(keyOf));
        const inside = insideOf(cell, came_from);
        const openNow = () => this.openSides(cell, inside);
        // over the whole step up or down to it as well: what was open ahead of the last step
        for (const q of this.fronts) if (!inside.has(keyOf(q)) && !isSolid(this.at(q))) await this.fill(q, inside);
        let open = openNow();
        for (let round = 0; open.length && Date.now() < until && !bot.interrupt_code && !bot.entity.isInLava; round++) {
            for (const q of open) {
                const mob = this.mobIn(q);
                await this.hitOut(mob);
                await this.fill(q, inside);
            }
            open = openNow();
            if (!open.length || round >= 2 && came_from) break;
            await sleep(300);
        }
        if (!open.length || !came_from || bot.interrupt_code || bot.entity.isInLava) return { open, back: false };
        const wall = [cell.offset(0, 1, 0), cell, ...cellsOfStep(came_from, cell).open].filter((p, i, all) => all.findIndex(q => q.equals(p)) === i)
            .filter(p => !p.equals(came_from) && !p.equals(came_from.offset(0, 1, 0)) && !(p.x === came_from.x && p.z === came_from.z));
        const own = insideOf(came_from, null);
        if (!await moveTo(bot, came_from)) return { open, back: false };
        for (let round = 0; round < 6 && Date.now() < until + SHUT_MS && !bot.interrupt_code; round++) {
            for (const p of wall) if (!isSolid(this.at(p))) await this.fill(p, own);
            if (wall.every(p => isSolid(this.at(p)))) return { open: [], back: true };
            await sleep(200);
        }
        return { open: wall.filter(p => !isSolid(this.at(p))), back: true };
    }

    /** (r4) Where the tunnel of this dig is open: not at its two ends only, and not where one of the bot's own goes on. */
    leaks() {
        const known = tunnelsOf(this.bot), open = [];
        for (const key of this.room) {
            const [x, y, z] = key.split(',').map(Number);
            for (const [dx, dy, dz] of AROUND) {
                const q = new Vec3(x + dx, y + dy, z + dz);
                if (this.room.has(keyOf(q)) || known.has(keyOf(q)) || known.has(keyOf(q.offset(0, -1, 0)))) continue;
                const block = this.at(q);
                if (block && !isSolid(block)) open.push(q); // a portal too: what walks into its other half is in the tunnel
            }
        }
        return open;
    }

    /** (r4) An enemy or an enderman within MOB_NEAR of a cell, for the last wall of a sealed tunnel. */
    mobNear(cell) {
        const middle = cell.offset(0.5, 0.5, 0.5);
        return Object.values(this.bot.entities ?? {}).filter(e => e?.position && e !== this.bot.entity && (isHostile(e) || e.name === 'enderman'))
            .map(e => ({ name: e.name, distance: e.position.offset(0, 0.5, 0).distanceTo(middle), calm: isNeutral(e) }))
            .filter(e => e.distance <= MOB_NEAR).sort((a, b) => a.distance - b.distance)[0] ?? null;
    }

    /** (r4) Whether going into a cell opens the tunnel onto a place that is open now. */
    opensOnto(from, to) {
        const { open } = cellsOfStep(from, to);
        const skip = new Set([from, from.offset(0, 1, 0), ...open].map(keyOf));
        return open.some(p => (!isSolid(this.at(p)) && !this.mine.has(keyOf(p))) || AROUND.some(([dx, dy, dz]) => !skip.has(keyOf(p.offset(dx, dy, dz))) && !isSolid(this.at(p.offset(dx, dy, dz)))));
    }

    at(p) { return this.bot.blockAt(p); }

    /** Whether a block is loose with nothing under it: it goes down as soon as a block beside it changes. */
    hangs(p) {
        if (this.at(p)?.name === 'pointed_dripstone') return true; // (r4/start) its hold may be the block just dug over it: one was stepped on as it went, eleven blocks down among its spikes
        if (!FALLS.test(this.at(p)?.name ?? '')) return false;
        while (FALLS.test(this.at(p)?.name ?? '')) p = p.offset(0, -1, 0);
        return !isSolid(this.at(p));
    }

    /** Digs out what came down on the bot, the head first: in there it can not breathe. */
    async clearSelf() {
        for (const p of this.own) if (FALLS.test(this.at(p)?.name ?? '')) await this.digOut(this.at(p));
    }

    /** Waits for loose stuff to come down, and digs out at once what lands on the bot. */
    async letFall() {
        for (let i = 0; i < 4 && !this.bot.interrupt_code; i++) {
            await sleep(100);
            await this.clearSelf();
        }
    }

    async hold(item) {
        const held = this.bot.heldItem;
        if (!item || (held && held.name === item.name && held.slot === item.slot)) return;
        await within(this.bot.equip(item, 'hand'), 3000);
    }

    /** Digs one block and says whether it is gone. */
    async digOut(block) {
        const { bot } = this;
        const tool = toolFor(bot, block);
        if (!tool) return false;
        try {
            await bot.standOff?.(); // (r4) who is hitting it is fought first, outside of the time for the dig (combat.js)
            await this.hold(tool.item);
            await within(bot.dig(block, true), bot.digTime(block) + 2500);
            this.dug++;
            this.mine.add(keyOf(block.position));
            if (bot.keep_to_rock) (bot.own_digs ??= new Set()).add(keyOf(block.position));
            return true;
        } catch (err) {
            if (bot.targetDigBlock) try { bot.stopDigging(); } catch (stop_err) { /* it had ended */ }
            return false;
        }
    }

    /** Opens a cell and waits for what falls into it. Returns null when it is open and dry, or what is wrong. */
    async open(p) {
        const { bot } = this;
        for (let digs = 0, failed = 0; digs < 28 && !bot.interrupt_code;) {
            await this.clearSelf();
            const block = this.at(p);
            if (!block) return 'the blocks ahead are not loaded';
            if (isLiquid(block)) return `${block.name} at ${show(p)}`;
            const loose = FALLS.test(this.at(p.offset(0, 1, 0))?.name ?? '');
            if (!isSolid(block)) {
                if (!loose) return null;
                await this.letFall(); // it hangs over the open cell, and comes down now
                if (!isSolid(this.at(p)) && FALLS.test(this.at(p.offset(0, 1, 0))?.name ?? '')) return null; // it hangs on
                continue;
            }
            digs++;
            if (!await this.digOut(block)) {
                if (++failed >= 2) return `${block.name} at ${show(p)} did not break`;
                await sleep(200);
            }
            if (loose) await this.letFall();
        }
        return bot.interrupt_code ? 'interrupted' : `${show(p)} keeps filling up`;
    }

    /** Puts a block into a cell, against any block beside it. */
    async put(p) {
        const { bot } = this;
        const there = this.at(p);
        if (isSolid(there)) return true;
        if (there && !ownCell(bot, p)) bot.look_out?.(isLiquid(there) ? null : p); // (r4/start) a last look out of what is walled up now
        const cave = bot.keep_to_rock && there && !isLiquid(there) && !ownCell(bot, p);
        if (there && !isLiquid(there) && !there.name.endsWith('air')) await this.digOut(there); // a torch or a plant
        // (r4) the server lets no block into the bot's own body: off the middle after a run, it goes back there first
        const { x: bx, y: by, z: bz } = bot.entity.position;
        if (Math.abs(bx - p.x - 0.5) < 0.8 && Math.abs(bz - p.z - 0.5) < 0.8 && by < p.y + 1 && by + 1.8 > p.y) {
            this.halt();
            const cell = standing(bot);
            await moveTo(bot, cell.x === p.x && cell.z === p.z && this.own[1] ? this.own[1] : cell);
        }
        const eye = bot.entity.position.offset(0, 1.62, 0);
        let tries = 0, leaves = null;
        for (const [dx, dy, dz] of AROUND) {
            if (bot.interrupt_code || tries >= 3) break;
            const against = this.at(p.offset(dx, dy, dz));
            if (!isSolid(against) || against.boundingBox !== 'block' || NOT_AGAINST.test(against.name)) continue;
            if (eye.distanceTo(against.position.offset(0.5 - dx / 2, 0.5 - dy / 2, 0.5 - dz / 2)) > 4.4) continue;
            // (r4) leaves first where they may go, closing in too: stone is for what holds back a liquid or a mob that is in the gap
            leaves ??= isLiquid(there) || AROUND.some(([ax, ay, az]) => this.mobIn(p.offset(ax, ay, az))) ? false : leavesFor(bot, p) ?? false;
            const item = leaves || (fillerOf(bot) ?? leavesFor(bot, p));
            if (!item) return false;
            tries++;
            try {
                await this.hold(item);
                await placeInTime(bot);
                await within(bot._placeBlockWithOptions(against, new Vec3(-dx, -dy, -dz), { swingArm: 'right', forceLook: true }), 1500);
            } catch (err) { this.refused.set(keyOf(p), String(err?.message ?? err).split('\n')[0].slice(0, 80)); } // what stands there says whether it went in
            for (let t = 0; t < 6 && !isSolid(this.at(p)); t++) await sleep(50); // the server's answer can lag
            // (r4) refused, and perhaps by an empty hand: both floors that were "not taken" were the job's last block, which the bot's own list
            // still showed and the server no longer had. Asked once in a job; with nothing left it is "no blocks", not a cell that keeps blocks out
            if (!isSolid(this.at(p)) && !this.synced && !bot.interrupt_code) {
                this.synced = true;
                await skills.syncInventory(bot);
                if (!fillerOf(bot) && !leavesFor(bot, p)) { this.refused.delete(keyOf(p)); tries = 0; break; }
            }
            if (isSolid(this.at(p))) {
                this.placed++;
                this.put_there.add(keyOf(p));
                if (cave) (bot.cave_plugs ??= new Set()).add(keyOf(p));
                return true;
            }
        }
        if (isSolid(this.at(p))) return true;
        if (tries) this.kept_out = p; // it was tried, and the server would not have it
        return false;
    }

    /**
     * Fills a cell, and where nothing is beside it to build against, first the one or two between it and something
     * solid. Never the cells in `inside`, which the bot is in or going to.
     */
    async fill(p, inside) {
        if (isShut(this.at(p))) return true;
        const from = new Map([[keyOf(p), null]]);
        let edge = [p], others = 0;
        for (let far = 0; far < 4; far++) {
            const next = [];
            for (const q of edge) {
                const beside = AROUND.map(([dx, dy, dz]) => q.offset(dx, dy, dz));
                if (beside.some(b => isSolid(this.at(b)) && !NOT_AGAINST.test(this.at(b).name))) {
                    let failed = null;
                    for (let cell = q; cell && !failed; cell = from.get(keyOf(cell))) if (!await this.put(cell)) failed = cell;
                    if (!failed) return true;
                    // (r4) what was refused on the way to it may do from another side, the cell itself will not
                    if (failed.equals(p) || ++others > 1) return false;
                    continue;
                }
                for (const b of beside) {
                    if (from.has(keyOf(b)) || inside.has(keyOf(b)) || !this.at(b) || this.at(b).name === 'nether_portal') continue; // (r4) a portal takes no block
                    from.set(keyOf(b), q);
                    next.push(b);
                }
            }
            edge = next;
        }
        return false;
    }

    /** Closes what is open around cells: liquids always, everything in a sealed tunnel but the cells in `ahead`. */
    async close(cells, inside, ahead = new Set()) {
        for (const p of cells) for (const [dx, dy, dz] of AROUND) {
            const q = p.offset(dx, dy, dz);
            if (inside.has(keyOf(q)) || isShut(this.at(q))) continue;
            const wet = isLiquid(this.at(q));
            if (!wet && (!this.sealed || ahead.has(keyOf(q)))) continue;
            // water beside a cell that was open all along is where it stays
            if (wet && !this.sealed && this.at(q).name !== 'lava' && !this.opened?.has(keyOf(p))) continue;
            if (!await this.shut(q, inside)) return `${this.at(q)?.name ?? 'a gap'} at ${show(q)} could not be closed${this.whyNot(q)}`;
        }
        return null;
    }

    /** (r4) Why a block does not go into a cell, as far as it can be seen: the mob in it, or no blocks left. */
    whyNot(p) {
        const mob = this.mobIn(p);
        if (mob) return ` (a ${mob.name} is in it)`;
        if (this.at(p)?.name === 'nether_portal') return ' (a portal)';
        if (!fillerOf(this.bot) && !leavesFor(this.bot, p)) return ' (no blocks left to close it with)';
        const why = this.refused.get(keyOf(p));
        return why ? ` (the block was not taken: ${why})` : '';
    }

    /** (r4) The same for a floor: what was refused can be a block on the way to it. */
    whyNoFloor(floor) {
        const p = this.kept_out ?? floor;
        return p.equals(floor) ? this.whyNot(floor) : `${this.whyNot(p)} at ${show(p)}, on the way to it`;
    }

    /** What is still open around the cell the bot stands in, but for the cells in `but`. */
    openSides(cell, but = new Set()) {
        const own = [cell, cell.offset(0, 1, 0)];
        return own.flatMap(p => AROUND.map(([dx, dy, dz]) => p.offset(dx, dy, dz)))
            .filter(q => !own.some(p => p.equals(q)) && !but.has(keyOf(q)) && !isShut(this.at(q)));
    }

    /** Takes one step. Returns null when the bot stands in the cell, or what went wrong. next: the cell after it, if known. */
    async step(from, to, next = null) {
        const { bot } = this;
        const { open, floor } = cellsOfStep(from, to);
        const own = [from, from.offset(0, 1, 0)];
        this.own = [own[1], own[0]];
        const inside = new Set([...own, ...open].map(keyOf));
        const dx = to.x - from.x, dz = to.z - from.z;
        // left open: the front, and in a tunnel that is there the step after this one, which can be round a corner
        const ahead_cells = [...open.map(p => p.offset(dx, 0, dz)), ...(next ? cellsOfStep(to, next).open : [])];
        const ahead = new Set(ahead_cells.filter(q => !bot.keep_to_rock || this.mine.has(keyOf(q)) || ownCell(bot, q)).map(keyOf));
        const placed_before = this.placed;
        this.opened = new Set();
        // (r4) a look up before the cell over its own head is opened for a step up: with sand or gravel on it, another way
        const over = to.y > from.y ? this.at(from.offset(0, 3, 0)) : null;
        if (over && FALLS.test(over.name) && isSolid(this.at(from.offset(0, 2, 0)))) {
            this.closed.add(keyOf(to));
            return `${over.name} lies over your head at ${show(from.offset(0, 3, 0))}: not dug from under it`;
        }
        // (r4) a step that waits for a dig, a block or a turn is stood still for
        const ready = this.plain(from, to) && open.every(p => !isSolid(this.at(p)));
        if (!ready) this.halt();

        for (const q of this.fronts.filter(p => !inside.has(keyOf(p)) && !isSolid(this.at(p))))
            if (!await this.shut(q, inside)) return `the side at ${show(q)} could not be closed${this.whyNot(q)}`;
        this.fronts = [];
        // over a gap the floor comes first, and the bot leaves the old one when the new one is there
        if (!isSolid(this.at(floor)) && !isSolid(this.at(to)) && !await this.shut(floor, inside)) return `no floor could be placed at ${show(floor)}${this.whyNoFloor(floor)}`;
        const gap = this.put_there.has(keyOf(floor));

        for (const p of open) {
            for (let round = 0; ; round++) {
                if (bot.interrupt_code) return 'interrupted';
                if (isSolid(this.at(p))) this.opened.add(keyOf(p));
                let wrong = isLiquid(this.at(p)) ? null : await this.open(p);
                if (!wrong || isLiquid(this.at(p))) wrong = await this.close([p], new Set([...inside, keyOf(floor)]), ahead);
                if (!wrong && !isLiquid(this.at(p))) break;
                // something runs in: a block there stops it, and is dug out again once what it came from is closed
                if (isLiquid(this.at(p))) {
                    const name = this.at(p).name;
                    const stopped = await this.put(p);
                    if (stopped && !wrong && round === 0) continue;
                    wrong ??= `${name} runs in at ${show(p)}`;
                    this.closed.add(keyOf(to));
                } else if (this.opened.has(keyOf(p)) && /lava|water/.test(wrong)) {
                    await this.put(p);
                    this.closed.add(keyOf(to));
                }
                return wrong;
            }
        }
        await this.clearSelf();
        if (bot.interrupt_code) return 'interrupted';
        if (this.hangs(floor)) { // not walked on: a block of its own goes there
            await this.digOut(this.at(floor));
            await sleep(400);
        }
        // (r4) nor is a hot floor: magma, a campfire, a cactus. The way is planned over floors that were seen, and on honest sight the floor of a
        // step shows only now, with its two cells open: one walked a sealed tunnel over a sheet of magma from 20 health to 11, block after block.
        // It is taken out here and a block of the bot's own put there, as for a gap, before the step
        const hot = this.at(floor);
        if (hot && isSolid(hot) && BAD_FLOOR.test(hot.name) && hot.name !== 'pointed_dripstone') {
            if (!await this.digOut(hot)) { this.closed.add(keyOf(to)); return `the floor at ${show(floor)} is ${hot.name} and did not break: not stepped onto`; }
            await sleep(150);
        }
        if (!isSolid(this.at(floor)) && !await this.shut(floor, inside)) return `no floor could be placed at ${show(floor)}${this.whyNoFloor(floor)}`;
        const shut = open.find(p => isSolid(this.at(p)));
        if (shut) return `${show(shut)} filled up again`;
        // (r4) straight on over good ground the next step is dug while this one is walked, and the bot does not stop
        const straight = next && next.x - to.x === dx && next.z - to.z === dz && this.plain(to, next);
        const moving = moveTo(bot, to, gap && !this.sealed, straight ? [dx, dz] : null);
        if (straight) await this.digAhead(to, next);
        if (!await moving) return bot.interrupt_code ? 'interrupted' : `could not get to ${show(to)} from ${show(from)}`;

        this.keep.add(keyOf(floor));
        for (const p of [...own, ...open]) this.room.add(keyOf(p));
        rememberCell(bot, from, this.sealed);
        rememberCell(bot, to, this.sealed);
        if (this.placed === placed_before && !open.some(p => this.mine.has(keyOf(p)))) this.walked++;
        if (this.sealed) this.fronts = ahead_cells.filter(p => !isSolid(this.at(p)));
        return null;
    }

    /** Puts a torch on the floor of a cell the bot has left. */
    async light(p) {
        const { bot } = this;
        const torch = bot.inventory.items().find(i => i.name === 'torch');
        const under = this.at(p.offset(0, -1, 0));
        if (bot.findBlocks?.({ point: p, matching: [bot.registry.blocksByName.torch.id, bot.registry.blocksByName.wall_torch.id], maxDistance: 5, count: 1 }).length) return;
        if (!torch || !this.at(p)?.name.endsWith('air') || this.at(p).light > 7 || under?.boundingBox !== 'block') return;
        try {
            await this.hold(torch);
            await within(bot._placeBlockWithOptions(under, new Vec3(0, 1, 0), { swingArm: 'right', forceLook: true }), 1500);
        } catch (err) { /* no torch here then */ }
        if (this.at(p)?.name === 'torch') this.torches++;
    }
}

/** Digs the way to a goal of planWay and reports how far it got. True when it got there. */
async function digWay(bot, what, goal, { sealed, max_seconds, still, ask = null }) {
    const begin = Date.now();
    if (!Number.isFinite(max_seconds)) max_seconds = 300;
    const seconds = () => Math.round((Date.now() - begin) / 1000);
    const dig = new Dig(bot, sealed);
    const least_health = Math.min(RETREAT_HEALTH, bot.health);
    const fails = new Map();
    const last_goal = goal;
    let steps = 0, way = [], cell = null, start = null, last = null;
    let nearest = Infinity, idle = 0; // plans in a row that brought it no nearer
    let reason = null, came_from = null, short = false, ending = '';
    const not_closed = [];
    let view = null, news = false, gaps_from = 0, detours = 0; // what the way was planned with, and whether something new has come into view since
    let can_make = 3, made = 0, make_from = 0; // stone pickaxes on the way: how often it may fail, how many, and the step for the next try
    // (r4) no way to the tunnel of its own that it wanted to go by: straight to the real goal then, once
    const without = () => {
        if (goal === last_goal) return false;
        goal = last_goal; way = []; nearest = Infinity; idle = 0;
        dig.notes.push('No way led to it, so you went without it.');
        return true;
    };
    const uses_before = usesOf(bot);

    // (r4) the place it digs to belongs to one world: behind a portal the same numbers are somewhere else
    const world = String(bot.game?.dimension ?? ''), elsewhere = () => String(bot.game?.dimension ?? '') !== world;
    bot.pathfinder?.stop?.();
    const stop = () => {
        const feet = bot.entity.position.floored();
        if (bot.interrupt_code) return 'interrupted';
        if (elsewhere()) return `you came through into another world, ${bot.game.dimension}, and the place you were digging to is not in it`;
        if (bot.entity.isInLava || [0, 1].some(dy => bot.blockAt(feet.offset(0, dy, 0))?.name === 'lava')) return 'in lava';
        if (bot.health < least_health) return `health is down to ${Math.round(bot.health)}`;
        if (seconds() >= max_seconds) return `${max_seconds} seconds are over`;
        return bot.dig_stop?.() ?? null; // (r4) for who asked for it (portal_room.js)
    };
    try {
        while (!reason) {
            if ((reason = stop())) break;
            const landing = Date.now();
            while (!bot.entity.onGround && !bot.entity.isInWater && !bot.entity.isInLava && Date.now() - landing < 3000 && !bot.interrupt_code) await sleep(50);
            if ((reason = stop())) break;
            cell = standing(bot);
            if (!start) {
                start = cell;
                // (r4) through a tunnel or up stairs of its own, when that is less work than new ones
                const entry = wayIn(bot, cell, last_goal);
                if (entry) {
                    goal = { left: (c) => Math.max(Math.abs(c.x - entry.x) + Math.abs(c.z - entry.z), Math.abs(c.y - entry.y)) };
                    dig.notes.push(`Went by your own ${sealed ? 'tunnel' : 'stairs or tunnel'} that begins at ${show(entry)}.`);
                }
            }
            if (isLiquid(bot.blockAt(cell)) || isLiquid(bot.blockAt(cell.offset(0, 1, 0)))) {
                reason = `standing in ${bot.blockAt(cell).name}, get to dry ground first`;
                break;
            }
            // gravel that came down on the bot
            for (const p of [cell.offset(0, 1, 0), cell]) if (isSolid(bot.blockAt(p)) && !BAD_FLOOR.test(bot.blockAt(p).name)) await dig.open(p);
            if (!last || !cell.equals(last)) { // not there by a step of its own: where it goes on from is new
                if (!await moveTo(bot, cell) && bot.interrupt_code) continue;
                way = [];
                last = cell;
                dig.keep.add(keyOf(cell.offset(0, -1, 0)));
            }
            if (goal !== last_goal && goal.left(cell) === 0) { goal = last_goal; way = []; nearest = Infinity; idle = 0; }
            const left = goal.left(cell);
            if (left === 0) break;
            // few blocks left: from here only where none are needed, so that there are some to close up with
            // (r4) leaves go on where they may be put, as long as the stone to close up with is there
            const few = fillersOf(bot) <= (sealed ? KEEP_FILLERS : 0) && !((!sealed || fillersOf(bot) >= KEEP_FILLERS) && leavesFor(bot, cell.offset(0, -1, 0)));
            if (few !== short) way = [];
            short = few;
            if (!way.length) {
                if (left < nearest) idle = detours = 0;
                else if (news && ++detours < 24) { /* (r4) planned again for what came into view, not because a step failed */ }
                else if (++idle >= 6) { if (without()) continue; reason = `every way tried from here failed, with ${fillersOf(bot)} blocks left to close gaps with`; break; }
                news = false;
                nearest = Math.min(nearest, left);
                const no_tool = new Set();
                // (r4) a tunnel that is there first, as far as it leads
                const walked = surveyor(bot), planned = surveyor(bot, no_tool);
                const old = few ? [] : oldWay(walked, cell, goal, { closed: dig.closed, known: sealed ? null : tunnelsOf(bot) });
                const plan = (max_nodes) => planTunnel(planned, cell, goal,
                    { sealed, fillers: !few, keep: dig.keep, closed: dig.closed, max_nodes, stopped: () => !!stop() }, idle > 0 || detours > 2 || max_nodes > 4000);
                let found = old.length ? { path: old } : await plan(4000);
                if (!found.path.length && !stop()) found = await plan(16000);
                if (stop()) continue;
                if (!found.path.length) {
                    if (without()) continue;
                    const mob = Object.values(WAYS).flatMap(([dx, dz]) => [0, 1].map(dy => dig.mobIn(cell.offset(dx, dy, dz)))).find(e => e);
                    reason = no_tool.size ? `no pickaxe with uses to spare for ${[...no_tool].join(', ')}`
                        : `no safe way on from ${show(cell)}: lava, water, a drop or something that can not be dug is on every side`;
                    if (few) reason = `too few blocks: you have ${fillersOf(bot) || 'no'} blocks like cobblestone to close gaps with, bring more. Without them there is ${reason}`;
                    if (mob) reason += `. A ${mob.name} stands beside you`;
                    if (few && steps > 0) reason += `. It took ${(dig.placed / steps).toFixed(1)} blocks a step so far, so about ${Math.ceil(dig.placed / steps * left)} for the rest`;
                    break;
                }
                way = found.path;
                view = old.length ? walked : planned;
                // (r4) said before anything is dug: a tunnel through the open that runs out of blocks was work for nothing
                // (r4, 29 Dec) but a count of blocks never holds up getting away: not under 12 health, not with a hostile within 8 blocks, and not
                // for a way of 6 steps or fewer. The question stopped a flight at 3 health with magma cubes 4 blocks off
                const getaway = bot.health < GETAWAY_HEALTH || Object.values(bot.entities ?? {}).some(e => e !== bot.entity && e?.position && isHostile(e) && e.position.distanceTo(bot.entity.position) <= GETAWAY_FOE);
                if (ask && !old.length && !few && !getaway) {
                    const look = planned, have = fillersOf(bot), again = bot.tunnel_asked;
                    const whole = await wholeWay(look, cell, goal, found, { sealed, fillers: true, keep: dig.keep, closed: dig.closed, max_nodes: 4000, stopped: () => !!stop() });
                    const need = blocksFor(look, cell, whole.path, have, leavesOther(bot)), guessed = unseenSteps(look, cell, whole.path);
                    const go_on = again?.to === ask && Date.now() - again.at < ASK_AGAIN_MS || dig.mobNear(cell);
                    if (need.missing && !go_on && whole.path.length > GETAWAY_STEPS) {
                        bot.tunnel_asked = { to: ask, at: Date.now() };
                        reason = `your blocks do not last, so ${steps ? 'it went no further' : 'nothing was dug'}. Closing the ${whole.path.length} steps ${whole.complete ? 'to there' : 'that can be seen from here'} takes about ${need.placed} blocks${guessed ? `, with the ${guessed} steps that you have not seen taken for rock (through the open one takes about 6)` : ''}. ` +
                            `You carry ${have} and get about ${need.back} by digging, so they are used up after about ${need.lasts} steps. Bring ${need.missing} more${whole.complete ? '' : ' at the least'}, cobblestone or netherrack, or give the same command again to go as far as they last`;
                        break;
                    }
                    ask = null;
                }
            }
            const shows = cameIntoView(bot, view, cell, way);
            if (shows === 'bar' || (shows && steps >= gaps_from)) { way = []; news = true; gaps_from = steps + GAP_STEPS; continue; }
            if (sealed && steps === 0) {
                const { open } = cellsOfStep(cell, way[0]);
                const own = [cell, cell.offset(0, 1, 0)];
                const inside = new Set([...own, ...open].map(keyOf));
                const wrong = await dig.close(own, inside) && await dig.close(own, inside);
                if (wrong) dig.notes.push(`At the start ${wrong}.`);
            }
            // (r4) a mob right behind the last wall gets in as soon as it is opened: stop one block short, closed
            if (sealed && goal === last_goal && goal.left(way[0]) === 0 && dig.opensOnto(cell, way[0])) {
                const near = dig.mobNear(way[0]);
                if (near) { reason = `${near.name} ${near.distance.toFixed(1)} blocks from the last cell, which is open there: stopped one step short of it`; break; }
            }
            // (r4) not where the way goes through a tunnel that is there: nothing is dug in that. A few steps on are looked at,
            // since the next one is often open already (digAhead)
            const digs = () => way.slice(0, 4).some((next, i) => cellsOfStep(i ? way[i - 1] : cell, next).open.some(p => isSolid(bot.blockAt(p))));
            if (can_make && steps >= make_from && wantsStonePickaxe(bot, left) && digs()) {
                // it may come here at a run with the keys down, and nothing can be made while the body moves on
                dig.halt();
                await moveTo(bot, cell);
                if (await (bot.makeStonePickaxe ?? skills.makeStonePickaxe)?.(bot)) made++;
                else {
                    can_make--;
                    make_from = steps + 8;
                    // (r4) none could be made, and what is left is for the way home: said once, and the same command given again digs on
                    const worn = pickaxesShort(bot);
                    if (worn && left > PICK_FOR_STEPS && !(Date.now() - (bot.picks_told ?? -Infinity) < ASK_AGAIN_MS)) {
                        bot.picks_told = Date.now();
                        reason = `${worn}. ${left} steps were still to dig. If this tunnel is your way home, give the same command again and it digs on with what is left`;
                        break;
                    }
                }
                if (bot.interrupt_code || !standing(bot).equals(cell) || !await moveTo(bot, cell)) { last = null; continue; }
            }
            const to = way.shift();
            const wrong = await dig.step(cell, to, way[0]);
            if (!wrong) {
                steps++;
                last = to;
                came_from = cell;
                // (r4) for who asked for it (portal_room.js): the way behind is shut, so that nothing comes down it
                const shut = bot.shut_behind?.(cell, to, steps);
                if (shut) { dig.halt(); await shut(); }
                else if (steps % TORCH_EVERY === 0) await dig.light(cell);
                continue;
            }
            if (bot.interrupt_code) continue;
            // tried once more after a new look at the way, and then not again
            const count = (fails.get(keyOf(to)) ?? 0) + 1;
            fails.set(keyOf(to), count);
            if (count >= 2) dig.closed.add(keyOf(to));
            if (dig.closed.has(keyOf(to))) dig.notes.push(`Went around ${show(to)}: ${wrong}.`);
            way = [];
            last = null;
        }
        dig.halt();
        if (reason === 'in lava') await escapeLava(bot);
        if (sealed && steps + dig.dug + dig.placed > 0 && reason !== 'in lava' && !elsewhere()) {
            cell = standing(bot);
            if (came_from && (cell.equals(came_from) || Math.abs(cell.x - came_from.x) + Math.abs(cell.z - came_from.z) !== 1 || Math.abs(cell.y - came_from.y) > 1)) came_from = null;
            const { open, back } = await dig.shutIn(cell, came_from);
            for (const q of open) {
                const mob = dig.mobIn(q), at = standing(bot);
                const side = q.x > at.x ? 'east' : q.x < at.x ? 'west' : q.z > at.z ? 'south' : q.z < at.z ? 'north' : q.y > at.y ? 'above' : 'below';
                not_closed.push(`${side} ${show(q)}${mob ? `, a ${mob.name} is in it` : ''}`);
            }
            if (back) dig.notes.push(`The cell ${show(cell)} could not be closed, so you went one step back and closed the tunnel in front of you.`);
            ending = open.length ? '' : ' Closed around you.';
            // (r4) and the way behind: with a hole in it what comes in there is at the bot's back
            const holes = open.length || bot.interrupt_code ? [] : dig.leaks();
            if (holes.length) {
                const behind = await dig.shutIn(standing(bot), null);
                const where = holes.slice(0, 3).map(q => show(q) + dig.whyNot(q)).join(', ');
                ending = behind.open.length ? '' : ` Closed around you, with a wall behind you as well: the tunnel you came by is open at ${where}.`;
                if (behind.open.length) not_closed.push(`behind you, at ${where}`);
                const at = standing(bot);
                if ([at, at.offset(0, 1, 0)].some(p => AROUND.some(([dx, dy, dz]) => bot.blockAt(p.offset(dx, dy, dz))?.name === 'nether_portal'))) not_closed.push('to the portal beside you, which takes no block: go some steps on');
            }
        }
    } finally {
        bot.clearControlStates();
    }
    const here = standing(bot);
    goal = last_goal;
    const there = goal.left(here) === 0 && !bot.interrupt_code && !elsewhere();
    // (r4) a sealed tunnel with an open side is not done: what stands outside walks in
    const done = there && !not_closed.length;
    if (there) reason = null;
    const picks = bot.inventory.items().filter(isPickaxe).map(i => `${i.name} ${usesLeft(i)}`);
    let report = not_closed.length ? `OPEN, NOT SAFE: the sealed tunnel is not closed ${not_closed.join('; ')}. Close that first or get away from it. ` : '';
    report += `${what} from ${show(start ?? here)}: ${steps} steps in ${seconds()} s, now at ${show(here)}. `;
    report += there ? 'Got all the way there.' : `Stopped: ${reason ?? 'the last cell could not be closed'}. ${elsewhere() ? 'Nothing is closed around you here.' : still(here)}`;
    if (sealed && steps > 0) report += ` ${dig.walked ? `${dig.walked} of the ${steps} steps through a tunnel that was there` : 'All of it a new tunnel'}.`;
    report += ending;
    report += ` Dug ${dig.dug} blocks, placed ${dig.placed}, ${dig.torches} torches.`;
    report += ` Uses left: ${picks.join(', ') || 'no pickaxe'}.${toolsUsed(uses_before, usesOf(bot))}`;
    if (made) report += ` Made ${made} stone pickaxe${made > 1 ? 's' : ''} on the way.`;
    const has = (name) => bot.inventory.items().some(i => i.name === name);
    if (can_make < 3 && !made && !(has('crafting_table') && has('stick'))) report += ' No stone pickaxe was made on the way, to spare the better ones: carry a crafting table, sticks and cobblestone for that.';
    else if (can_make < 3) report += ` Making a stone pickaxe failed ${3 - can_make} time${can_make < 2 ? 's' : ''}, with some seconds of standing still each.`;
    // two blocks a step: said when what is carried does not last for the rest
    const to_spare = bot.inventory.items().filter(isPickaxe).reduce((sum, item) => sum + Math.max(0, usesLeft(item) - LAST_USES), 0);
    if (!there && !elsewhere() && 2 * goal.left(here) > to_spare) report += ` The rest is ${goal.left(here)} steps or more, about ${2 * goal.left(here)} uses if all of it is new, and your pickaxes have ${to_spare}: bring more, stone ones will do.`;
    if (dig.notes.length) report += ` ${dig.notes.slice(-4).join(' ')}`;
    if (!there && / over$/.test(reason ?? '')) report += ' Call it again to go on.';
    log(bot, report);
    return done;
}

/**
 * (r4) Walks through the closed tunnel the bot stands in to a point, with nothing dug, however long it is, and closes a gap in
 * its walls on the way when there are blocks for it:
 * the pathfinder's searches run out of time in a long one, and it then dug a new way beside it.
 * @returns {Promise<{there: boolean, end: Vec3, left: number}>} there: it is within `near` steps of the point. Else nothing was
 *   walked, end is the cell of the tunnel nearest to the point, and left how many steps are missing from there.
 */
export async function walkTunnel(bot, x, y, z, near = 0) {
    const to = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
    const goal = { left: (c) => Math.max(0, Math.max(Math.abs(c.x - to.x) + Math.abs(c.z - to.z), Math.abs(c.y - to.y)) - near) };
    const look = surveyor(bot), start = standing(bot);
    const way = oldWay(look, start, goal, { all: true }), end = way.at(-1) ?? start, left = goal.left(end);
    if (left > 0) return { there: false, end, left };
    const dig = new Dig(bot, fillersOf(bot) > KEEP_FILLERS);
    let cell = start;
    try {
        if (way.length && !await moveTo(bot, start)) return { there: false, end, left: goal.left(start) };
        for (const [i, next] of way.entries()) {
            if (bot.interrupt_code || bot.walk_care?.broke_off || await dig.step(cell, next, way[i + 1])) return { there: false, end, left: goal.left(standing(bot)) };
            cell = next;
        }
    } finally {
        bot.clearControlStates();
    }
    return { there: true, end, left: 0 };
}

export async function digStairs(bot, y, direction = null, max_seconds = 300) {
    /**
     * Dig a staircase through rock to a height, down or up, that can be walked again both ways. Goes around lava, water, caves and gravel or closes them off, never digs straight down, puts up torches if you have any, uses stone pickaxes before your only iron one, and reports how far it got. On the way back up it takes the stairs that are there. Bring a pickaxe and some cobblestone. Calling it again goes on from where it stopped.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} y, the height to stand at in the end, like -54 for diamonds.
     * @param {string} direction, the side to dig to: 'north', 'south', 'east' or 'west'. Whichever is best if not given.
     * @param {number} max_seconds, when to stop and report. About 2 seconds a step in stone.
     * @returns {Promise<boolean>} true if the bot stands at that height.
     * @example
     * await skills.digStairs(bot, -54);
     **/
    y = Math.floor(y);
    if (!Number.isFinite(y)) {
        log(bot, 'digStairs needs the height to dig to, a number.');
        return false;
    }
    direction = direction ? String(direction).toLowerCase() : null;
    if (direction && !Object.hasOwn(WAYS, direction)) {
        log(bot, `Unknown direction "${direction}". Use north, south, east or west.`);
        return false;
    }
    return await digWay(bot, 'Stairs', { left: (cell) => Math.abs(cell.y - y), side: WAYS[direction] },
        { sealed: false, max_seconds, still: (cell) => `${Math.abs(cell.y - y)} blocks ${cell.y > y ? 'above' : 'below'} y ${y}.` });
}

export async function digTunnel(bot, x, y, z, sealed = null, max_seconds = 300) {
    /**
     * Dig a tunnel, 1 wide and 2 high, to a point, with stairs where it goes up or down. Goes straight there but around lava, water and gravel, or closes them off, bridges gaps, puts up torches if you have any, and reports how far it got. A sealed tunnel is closed on every side as it goes, also through open air and over lava, so nothing can get at you: only to get away from something, or to sit in. Over open air that takes about 6 blocks a step. Not sealed unless asked for, in the Nether too. Calling it again goes on from where it stopped.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} x, the x coordinate to stand at in the end.
     * @param {number} y, the y coordinate to stand at in the end.
     * @param {number} z, the z coordinate to stand at in the end.
     * @param {boolean} sealed, close the tunnel on every side: only to get away from something, or to sit in. It takes about 6 blocks a step in the open. Not given: an open tunnel, in the Nether too.
     * @param {number} max_seconds, when to stop and report. About 1.5 seconds a step in stone.
     * @returns {Promise<boolean>} true if the bot stands at the point and, when sealed, the tunnel is closed around it. False when a side is open, also at the point.
     * @example
     * await skills.digTunnel(bot, 120, 40, -65, true);
     **/
    const to = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
    if (![to.x, to.y, to.z].every(Number.isFinite)) {
        log(bot, 'digTunnel needs the point to dig to, as three numbers x, y and z.');
        return false;
    }
    // (r4) open unless the call says sealed, in the Nether too: twelve sealed tunnels there laid 1,069 blocks on 584 steps, three open ones 149
    // on 219. Our own jobs that need a closed way pass true themselves
    sealed = sealed === true;
    const left = (cell) => Math.max(Math.abs(cell.x - to.x) + Math.abs(cell.z - to.z), Math.abs(cell.y - to.y));
    return await digWay(bot, sealed ? 'Sealed tunnel' : 'Tunnel', { left },
        // a short one is part of something else, and nobody could answer it
        { sealed, max_seconds, ask: sealed && max_seconds > 60 ? show(to) : null, still: (cell) => `${left(cell)} steps or more from ${show(to)}.` });
}
