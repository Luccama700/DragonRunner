// (r4) At the top of the water. A bot that came out of a portal into the sea stood on its floor, and every throw of an eye was cut short by
// "running out of air": it walked along the bottom, was taken up, and sank again with the next command. Here it stays up.

import { swimToSurface, goToPosition, placeBlock } from './skills.js';
import { isKnown } from './sight.js';
import { fillerOf } from './digging.js'; // both import skills.js, which imports this file: only used inside functions

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const isWater = (block) => /^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/.test(block?.name ?? '');
/** Whether the head is over the water. */
export const headOut = (bot) => !isWater(bot.blockAt(bot.entity.position.offset(0, 1.62, 0)));

/** Runs something that needs no walking, like the throw of an eye, and in the water keeps the bot at the top meanwhile. On land it only runs it. */
export async function afloat(bot, part) {
    if (!bot.entity.isInWater) return await part();
    if (!headOut(bot)) await swimToSurface(bot, 15);
    let up = false;
    const hold = setInterval(() => { const wants = !!bot.entity.isInWater; if (wants || up) bot.setControlState('jump', wants); up = wants; }, 50);
    try { return await part(); } finally { clearInterval(hold); bot.setControlState('jump', false); }
}

/**
 * Swims at the top of the water straight toward a place, about two blocks a second, until it is `near`, `over()` says so, it stands on land, or
 * it has got no nearer for 6 seconds. True when it is near or over.
 */
export async function swimTo(bot, place, { ms = 25000, near = 2, over = () => false } = {}) {
    const flat = () => Math.hypot(place().x - bot.entity.position.x, place().z - bot.entity.position.z), done = () => over() || flat() <= near;
    if (!headOut(bot)) await swimToSurface(bot, 15);
    bot.pathfinder?.setGoal(null);
    const start = Date.now();
    let best = flat(), since = start;
    try {
        while (!done() && !bot.interrupt_code && bot.entity.isInWater && Date.now() - start < ms && Date.now() - since < 6000) {
            const me = bot.entity.position, { x, z } = place();
            await Promise.race([bot.look(Math.atan2(me.x - x, me.z - z), 0, true), wait(100)]);
            for (const key of ['forward', 'jump']) bot.setControlState(key, true);
            if (flat() < best - 1) { best = flat(); since = Date.now(); }
            await wait(100);
        }
    } finally { for (const key of ['forward', 'jump']) bot.setControlState(key, false); }
    return done();
}

// ---- (r4) dry ground: for a stair that is to be dug, and for an eye that is to be thrown ----

const liquid = (block) => !!block && /water|lava|bubble_column|kelp|seagrass/.test(block.name);
const full = (block) => !!block && block.boundingBox === 'block';
/** Whether the bot stands dry: on the ground, with neither its feet nor its head in a liquid. */
export const standsDry = (bot) => !!bot.entity.onGround && !bot.entity.isInWater && !liquid(bot.blockAt(bot.entity.position.offset(0, 0.1, 0))) && !liquid(bot.blockAt(bot.entity.position.offset(0, 1.62, 0)));

/** The nearest place to stand dry within `range` blocks: a full block under it that does no harm, feet and head free of blocks and of liquids. A block up or down counts double. Null when there is none. */
export function dryStandNear(bot, range = 12, known = (p) => isKnown(bot, p)) {
    const me = bot.entity.position.floored();
    let best = null, least = Infinity;
    for (let dx = -range; dx <= range; dx++) for (let dz = -range; dz <= range; dz++) for (let dy = -4; dy <= 6; dy++) {
        const cost = Math.hypot(dx, dz) + 2 * Math.abs(dy);
        if (cost >= least) continue;
        const cell = me.offset(dx, dy, dz), floor = bot.blockAt(cell.offset(0, -1, 0)), feet = bot.blockAt(cell), head = bot.blockAt(cell.offset(0, 1, 0));
        if (!full(floor) || /magma|campfire|cactus/.test(floor.name) || !feet || !head || full(feet) || full(head) || liquid(feet) || liquid(head)) continue;
        // (r4) a place it has seen, or one so near that it is felt out: not one behind rock that only the loaded world tells of
        if (cost > 5 && !known(cell.offset(0, -1, 0))) continue;
        best = cell; least = cost;
    }
    return best;
}

/** Where a block can be put to stand on, beside the bot in the water: the top cell of the water, with something full under or beside it, and room over it. */
export function standToMake(bot, range = 3) {
    const me = bot.entity.position.floored(), spots = [];
    for (let dx = -range; dx <= range; dx++) for (let dz = -range; dz <= range; dz++) for (const dy of [0, 1, -1]) {
        if (!dx && !dz) continue;
        const cell = me.offset(dx, dy, dz), here = bot.blockAt(cell);
        if (!here || full(here) || [1, 2].some(up => { const over = bot.blockAt(cell.offset(0, up, 0)); return !over || full(over) || liquid(over); })) continue;
        if (![[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => full(bot.blockAt(cell.offset(x, y, z))))) continue;
        spots.push({ cell, cost: Math.hypot(dx, dz) + Math.abs(dy) });
    }
    return spots.sort((a, b) => a.cost - b.cost)[0]?.cell ?? null;
}

/**
 * Out of the water onto dry ground: to the nearest dry place, swimming at the top and then on foot, and where there is none, or it is not
 * reached, onto a block of its own put at the top of the water. A stair up out of a flooded cave was refused again and again ("standing in
 * water"), with dry rock a few blocks off. Returns whether it stands dry.
 */
export async function toDryGround(bot, { range = 12, ms = 20000 } = {}) {
    if (standsDry(bot)) return true;
    const end = Date.now() + ms;
    const onto = async (cell) => {
        const mid = cell.offset(0.5, 0, 0.5);
        if (bot.entity.isInWater) await swimTo(bot, () => mid, { ms: Math.max(1000, Math.min(12000, end - Date.now())), near: 0.5, over: () => standsDry(bot) });
        if (!standsDry(bot) && !bot.interrupt_code && Date.now() < end) { try { await goToPosition(bot, mid.x, cell.y, mid.z, 0.5); } catch (err) { /* told by where it stands */ } }
        for (let i = 0; i < 10 && !standsDry(bot) && !bot.interrupt_code; i++) await wait(50);
        return standsDry(bot);
    };
    const spot = dryStandNear(bot, range);
    if (spot && await onto(spot)) return true;
    if (bot.interrupt_code || Date.now() > end) return false;
    const make = standToMake(bot), item = make && fillerOf(bot);
    if (!make || !item) return false;
    try { await placeBlock(bot, item.name, make.x, make.y, make.z); } catch (err) { return false; }
    return full(bot.blockAt(make)) && await onto(make.offset(0, 1, 0));
}
