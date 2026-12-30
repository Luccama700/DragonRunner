// Getting a bot under water to air before it drowns: which air, by which way, and how long that takes.
//
// What this replaces drowned the bot of the live run under the roof of a flooded cave (2026-12-24). It was sent to
// the place where its head was last out of the water, which had flooded since: it swam down to it, found no air,
// floated up under the roof, was sent down again, and drowned on its way up the second time, with a diamond
// pickaxe in its pack and one block of stone over its head.
//
// So the way is worked out once, in seconds, over what is really there, and then swum by the controls to its end.
// Every step of it brings the end nearer, so working it out again from further along gives the same way: it only
// changes when a step turns out to be shut.
import Vec3 from 'vec3';
import * as skills from './skills.js';

const SWIM = 0.5; // seconds to swim one block, any way: 0.1 blocks a tick
const DIG_START = 0.4; // seconds to take the tool in hand, come to rest and turn to the block
const PLACE = 0.9; // seconds to put a block under the feet and come down on it
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const FALLS = /^(sand|red_sand|gravel|suspicious_.*|.*concrete_powder|.*anvil|pointed_dripstone)$/;
const HURTS = /^(lava|fire|soul_fire|cactus|sweet_berry_bush|powder_snow|cobweb|nether_portal|end_portal)$/;

/**
 * The quickest way to air by swimming, or by swimming to where one block dug out of the roof makes some: water does
 * not rise into a hole over it, so a single block is enough. Where there is water over the roof, or beside the block,
 * the hole floods, and the way goes on up through it.
 * @param {(position: Vec3) => object} blockAt
 * @param {Vec3} start - the cell the bot's feet are in.
 * @param {object} options
 *   digSeconds(block, standing): how long the bot takes to dig a block under water, Infinity when it can not.
 *   canPlace: the bot has a block to put under its feet, to dig standing.
 *   shut: a Set of cells, as `${x},${y},${z}`, that turned out not to be passable.
 *   max_seconds: how far to look.
 * @returns {{cells: Vec3[], seconds: number, dig: Vec3|null, foothold: boolean, partial: boolean}|null} the cells the
 *   feet go through, without the first, as far as the first dig. With dig, the block over the last of them that is to
 *   be dug, and foothold when a block has to be put under the feet there first. partial when there was more water than
 *   it looks through: the way is to the highest place it saw. null when there is no way.
 */
export function planAir(blockAt, start, { digSeconds = () => Infinity, canPlace = false, shut = new Set(), max_seconds = 30, max_cells = 15000 } = {}) {
    const known = new Map();
    const look = (x, y, z) => {
        const key = `${x},${y},${z}`;
        let cell = known.get(key);
        if (!cell) {
            const block = blockAt(new Vec3(x, y, z));
            const wet = skills.isWaterBlock(block);
            const open = !!block && block.boundingBox !== 'block' && !HURTS.test(block.name);
            cell = { block, wet, open, air: open && !wet, solid: !!block && block.boundingBox === 'block' };
            known.set(key, cell);
        }
        return cell;
    };
    const holdsWater = (cell) => cell.holds ??= cell.wet || (cell.solid && String(cell.block.getProperties?.().waterlogged) === 'true');
    // the block over the head, if it can be dug out, and whether the hole floods or has air in it
    const roof = (x, y, z) => {
        const above = look(x, y + 2, z);
        if (!above.solid || !above.block.diggable) return null;
        const over = look(x, y + 3, z);
        if (!over.block || over.block.name === 'lava' || FALLS.test(over.block.name)) return null;
        let floods = holdsWater(above) || holdsWater(over);
        for (const [dx, dz] of SIDES) {
            const side = look(x + dx, y + 2, z + dz);
            if (!side.block || side.block.name === 'lava') return null;
            floods ||= holdsWater(side);
        }
        return { block: above.block, floods };
    };
    const HOLE = { wet: true, open: true, air: false, solid: false }; // a block dug out on the way, flooded
    const foothold = (x, y, z) => canPlace && [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]
        .some(([dx, dy, dz]) => look(x + dx, y - 1 + dy, z + dz).solid);

    const first = { x: start.x, y: start.y, z: start.z, seconds: 0, from: null };
    const settled = new Set();
    const buckets = [[first]]; // by tenths of a second: the way that is quickest so far is always looked at first
    let best = null, highest = first;
    // open water leads straight up to the surface, which may be further than there is time to look all round for
    for (let node = first; node.seconds <= max_seconds;) {
        const { x, y, z } = node;
        if (shut.has(`${x},${y},${z}`)) break;
        if (look(x, y + 1, z).air) { best = { node, seconds: node.seconds, dig: null, foothold: false }; break; }
        if (!look(x, y + 1, z).wet || !look(x, y + 1, z).open || !look(x, y + 2, z).open) break;
        node = { x, y: y + 1, z, seconds: node.seconds + SWIM, from: node };
    }
    for (let i = 0; i < buckets.length && settled.size < max_cells; i++) {
        if (i / 10 > max_seconds || (best && best.seconds <= i / 10)) break;
        for (const node of buckets[i] ?? []) {
            const { x, y, z } = node;
            const key = `${x},${y},${z}`;
            if (settled.has(key)) continue;
            settled.add(key);
            if (y > highest.y) highest = node;
            if (look(x, y + 1, z).air && !shut.has(key)) {
                if (!best || node.seconds < best.seconds) best = { node, seconds: node.seconds, dig: null, foothold: false };
                continue;
            }
            const ceiling = roof(x, y, z);
            if (ceiling && !shut.has(`${x},${y + 2},${z}`)) {
                const standing = look(x, y - 1, z).solid;
                const here = digSeconds(ceiling.block, standing);
                const placed = !standing && foothold(x, y, z) ? PLACE + digSeconds(ceiling.block, true) : Infinity;
                const seconds = node.seconds + DIG_START + Math.min(here, placed) + SWIM;
                const dug = { dig: ceiling.block.position ?? new Vec3(x, y + 2, z), foothold: placed < here };
                if (seconds < (best?.seconds ?? max_seconds)) {
                    if (!ceiling.floods) best = { node, seconds, ...dug };
                    else (buckets[Math.round(seconds * 10)] ??= []).push({ x, y: y + 1, z, seconds, from: node, hole: `${x},${y + 2},${z}`, dug });
                }
            }
            // what was dug out on this way is open on this way only
            const there = (nx, ny, nz) => node.hole === `${nx},${ny},${nz}` ? HOLE : look(nx, ny, nz);
            for (const [dx, dy, dz] of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
                const next = { x: x + dx, y: y + dy, z: z + dz, seconds: node.seconds + SWIM, from: node, hole: node.hole };
                const next_key = `${next.x},${next.y},${next.z}`;
                if (settled.has(next_key) || shut.has(next_key)) continue;
                // the whole body has to fit: a gap one block high is no way
                if (!there(next.x, next.y, next.z).wet || !there(next.x, next.y, next.z).open || !there(next.x, next.y + 1, next.z).open) continue;
                const bucket = Math.round(next.seconds * 10);
                (buckets[bucket] ??= []).push(next);
            }
        }
    }
    const partial = !best && settled.size >= max_cells && highest !== first;
    if (partial) best = { node: highest, seconds: highest.seconds, dig: null, foothold: false };
    if (!best) return null;
    let cells = [], { dig, foothold: on_block } = best;
    for (let node = best.node; node.from; node = node.from) {
        cells.unshift(new Vec3(node.x, node.y, node.z));
        // a roof to dig through first: that far, and the rest is worked out from there
        if (node.dug) { cells = []; dig = node.dug.dig; on_block = node.dug.foothold; }
    }
    return { cells, seconds: best.seconds, dig, foothold: on_block, partial };
}

/** The seconds a tool takes to a block with the bot's head under water, and Infinity for one that can not be dug. */
function digSeconds(bot, tool, block, standing) {
    if (!block.diggable || typeof block.digTime !== 'function') return Infinity;
    const helmet = bot.inventory.slots[bot.getEquipmentDestSlot('head')];
    const enchants = [...(tool?.enchants ?? []), ...(helmet?.enchants ?? [])];
    return block.digTime(tool?.type ?? null, bot.game.gameMode === 'creative', true, !standing, enchants, bot.entity.effects) / 1000;
}

function quickestTool(bot, block) {
    let best = null, best_seconds = digSeconds(bot, null, block, true);
    for (const item of bot.inventory.items()) {
        const seconds = digSeconds(bot, item, block, true);
        if (seconds < best_seconds) { best = item; best_seconds = seconds; }
    }
    return best;
}

const FOOTHOLDS = ['cobblestone', 'cobbled_deepslate', 'dirt', 'netherrack', 'stone', 'deepslate', 'andesite', 'diorite', 'granite', 'tuff', 'oak_planks'];
const footholdItem = (bot) => bot.inventory.items().find(item => FOOTHOLDS.includes(item.name)) ?? null;

/** The quickest way to air for this bot, from where it is. See planAir. */
export function wayToAir(bot) {
    const now = Date.now();
    // what turned out to be shut is remembered for a while, also by the next swim
    bot.air_shut ??= new Map();
    for (const [key, until] of bot.air_shut) if (until < now) bot.air_shut.delete(key);
    const tools = new Map(); // the best tool for each kind of block, worked out once
    const plan = (shut) => planAir(position => bot.blockAt(position), bot.entity.position.floored(), {
        shut,
        canPlace: !!footholdItem(bot),
        digSeconds: (block, standing) => {
            if (!tools.has(block.type)) tools.set(block.type, quickestTool(bot, block));
            return digSeconds(bot, tools.get(block.type), block, standing);
        },
    });
    const way = plan(new Set(bot.air_shut.keys()));
    if (way || !bot.air_shut.size) return way;
    // a mob's blow or a current holds a swim up as a wall does: with no other way left, the ones given up are tried again
    bot.air_shut.clear();
    return plan(new Set());
}

/** The seconds to the nearest air, looked up once a second at most. null when there is no way to any. */
export function secondsToAir(bot) {
    const now = Date.now();
    if (!bot.air_way || now - bot.air_way.at > 1000) bot.air_way = { at: now, seconds: wayToAir(bot)?.seconds ?? null };
    return bot.air_way.seconds;
}

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Swims to the nearest air and stops with the head in it. For skills.swimToSurface.
 * @param {MinecraftBot} bot
 * @param {number} max_seconds - how long to go on. A way that was started is swum to its end all the same, within
 *   another 40 seconds.
 * @param {() => boolean} headInWater
 * @returns {Promise<boolean>} false when there is no way to any air.
 */
export async function swimToAir(bot, max_seconds, headInWater) {
    const start = Date.now();
    let until = start + max_seconds * 1000;
    // the swim is by the controls. what is left of a walk is taken off them
    bot.pathfinder.setGoal(null);
    try {
        while (headInWater() && Date.now() < until && !bot.interrupt_code) {
            const way = wayToAir(bot);
            if (!way) return false;
            until = Math.min(Math.max(until, Date.now() + way.seconds * 1000 + 3000), start + (max_seconds + 40) * 1000);
            const shut = await swimAlong(bot, way.cells, headInWater);
            if (shut) { bot.air_shut.set(`${shut.x},${shut.y},${shut.z}`, Date.now() + 20000); continue; }
            if (!headInWater() || bot.interrupt_code) break;
            if (way.partial) continue;
            if (way.dig) {
                if (await digRoof(bot, way)) skills.log(bot, `Dug the roof out at ${way.dig} for air to breathe.`);
                else { bot.air_shut.set(`${way.dig.x},${way.dig.y},${way.dig.z}`, Date.now() + 20000); await wait(50); }
                continue;
            }
            // there: the last of it is up
            const end = way.cells.at(-1) ?? bot.entity.position.floored();
            const rise = Date.now();
            while (headInWater() && Date.now() - rise < 1500 && !bot.interrupt_code) {
                steer(bot, end);
                bot.setControlState('jump', true);
                await wait(50);
            }
            if (headInWater()) bot.air_shut.set(`${end.x},${end.y},${end.z}`, Date.now() + 20000);
        }
        return true;
    } finally {
        bot.setControlState('forward', false);
    }
}

/** Turns to the middle of a cell and swims at it. Returns how far off it is on the level. */
function steer(bot, cell) {
    const pos = bot.entity.position;
    const dx = cell.x + 0.5 - pos.x, dz = cell.z + 0.5 - pos.z;
    const off = Math.hypot(dx, dz);
    if (off > 0.12) bot.look(Math.atan2(-dx, -dz), 0, true).catch(() => {});
    bot.setControlState('forward', off > 0.12);
    bot.setControlState('sprint', false);
    bot.setControlState('sneak', false);
    bot.setControlState('back', false);
    return off;
}

/** Swims through the cells one after another. Returns the cell it could not get into, and null when it is through. */
async function swimAlong(bot, cells, headInWater) {
    let i = 0, nearest = Infinity, gained_at = Date.now();
    while (i < cells.length && headInWater() && !bot.interrupt_code) {
        const cell = cells[i], next = cells[i + 1];
        const pos = bot.entity.position;
        const off = steer(bot, cell);
        // up or down through a hole one block wide takes a bot in the middle of it, and into one on the level takes
        // one that is no lower than its floor
        const straight = next && next.y !== cell.y ? 0.2 : 0.4;
        if (off < straight && pos.y >= cell.y - 0.02 && pos.y < cell.y + 0.9) {
            i++;
            bot.surfacing = Date.now(); // getting there: self_preservation does not cut in
            nearest = Infinity;
            gained_at = Date.now();
            continue;
        }
        bot.setControlState('jump', pos.y < cell.y + 0.1);
        // what holding sneak does in water, and prismarine-physics leaves out: sinking by itself takes two seconds a block
        if (pos.y > cell.y + 0.2 && bot.entity.isInWater) bot.entity.velocity.y -= 0.04;
        const left = off + Math.abs(cell.y - pos.y);
        if (left < nearest - 0.1) { nearest = left; gained_at = Date.now(); }
        else if (Date.now() - gained_at > 1200) return cell;
        await wait(50);
    }
    return null;
}

/** Digs the block over the head out, standing on something if there is anything to stand on. */
async function digRoof(bot, { dig, foothold }) {
    const feet = dig.offset(0, -2, 0);
    const under = feet.offset(0, -1, 0);
    if (foothold) await putUnderFeet(bot, feet, under);
    const standing = bot.blockAt(under)?.boundingBox === 'block';
    bot.setControlState('jump', !standing);
    const landing = Date.now();
    while (standing && !bot.entity.onGround && Date.now() - landing < 1000 && !bot.interrupt_code) {
        steer(bot, feet);
        await wait(50);
    }
    bot.setControlState('forward', false);
    const block = bot.blockAt(dig);
    if (!block || block.boundingBox !== 'block') return true;
    const tool = quickestTool(bot, block);
    if (tool && bot.heldItem !== tool) try { await bot.equip(tool, 'hand'); } catch (err) { /* with what is in the hand */ }
    if (bot.interrupt_code) return false;
    let timer;
    try {
        const limit = bot.digTime(block) + 1500;
        bot.surfacing = Date.now() + limit; // self_preservation does not cut in on the dig, however slow it is
        await Promise.race([bot.dig(block, true), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('too long')), limit); })]);
    } catch (err) {
        bot.stopDigging();
        return false;
    } finally {
        clearTimeout(timer);
    }
    return true;
}

async function putUnderFeet(bot, feet, under) {
    const item = footholdItem(bot);
    const side = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]].map(([x, y, z]) => new Vec3(x, y, z))
        .find(offset => bot.blockAt(under.plus(offset))?.boundingBox === 'block');
    if (!item || !side) return;
    try {
        await bot.equip(item, 'hand');
        // not while the feet are still in the cell it goes into
        const rise = Date.now();
        while (bot.entity.position.y < feet.y && Date.now() - rise < 800 && !bot.interrupt_code) {
            steer(bot, feet);
            bot.setControlState('jump', true);
            await wait(50);
        }
        const placed = bot.placeBlock(bot.blockAt(under.plus(side)), side.scaled(-1));
        placed.catch(() => {});
        await Promise.race([placed, wait(700)]);
    } catch (err) { /* dug floating, then */ }
}
