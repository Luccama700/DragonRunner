// Cutting leaves with shears. Where they may be put is in leaf_rule.js.
import pf from 'mineflayer-pathfinder';
import Vec3 from 'vec3';
import * as world from './world.js';
import { log, craftRecipe, goToGoal, nearRecentDeath } from './skills.js';
import { BREAK_OFF_HEALTH } from './escape.js';
import { isLeaves, leavesCarried, leavesCount } from './leaf_rule.js';

const REACH = 4.4; // from the eyes to the middle of a block that is cut
const LOOK = 40; // how far off trees are gone to
const open = (block) => !!block && block.boundingBox === 'empty' && !/water|lava|fire|cobweb|berry|portal/.test(block.name);
const eyesAt = (feet) => feet.offset(0, 1.62, 0);

/**
 * The best place to stand for taking leaves: on the ground, the most leaves within reach for the way to it.
 * @param {Vec3[]} leaves - where leaves were seen. @param {function(Vec3): object} blockAt
 * @returns {{feet: Vec3, count: number}|null}
 */
export function bestSpot(leaves, me, blockAt, wanted = Infinity, closed = new Set()) {
    const columns = new Map();
    for (const { x, y, z } of leaves) for (let dx = -2; dx <= 2; dx += 2) for (let dz = -2; dz <= 2; dz += 2) {
        const key = `${x + dx},${z + dz}`;
        columns.set(key, Math.min(columns.get(key) ?? Infinity, y));
    }
    let best = null;
    for (const [key, low] of columns) {
        const [x, z] = key.split(',').map(Number);
        for (let y = low; y > low - 7; y--) {
            const floor = blockAt(new Vec3(x, y - 1, z));
            if (!floor) break;
            if (floor.boundingBox !== 'block') { if (/water|lava/.test(floor.name)) break; continue; }
            // on real ground, not on a tree; with room for the bot
            if (isLeaves(floor.name) || /_log$|magma|cactus|campfire/.test(floor.name) || !open(blockAt(new Vec3(x, y, z))) || !open(blockAt(new Vec3(x, y + 1, z)))) continue;
            const feet = new Vec3(x + 0.5, y, z + 0.5);
            if (closed.has(feet.toString())) break;
            const eyes = eyesAt(feet), count = Math.min(wanted, leaves.filter(p => p.offset(0.5, 0.5, 0.5).distanceTo(eyes) < REACH).length);
            if (count < Math.min(6, wanted)) break;
            const seconds = 4 + feet.distanceTo(me) / 4 + count * 0.12;
            if (!best || count / seconds > best.worth) best = { feet, count, worth: count / seconds };
            break;
        }
    }
    return best;
}

/** One leaf after another, as far as the eyes see one within reach. How many went. */
async function cutHere(bot, ids, most, stop) {
    let cut = 0;
    const refused = new Set();
    while (cut < most && !stop()) {
        const eyes = eyesAt(bot.entity.position);
        const near = bot.findBlocks({ point: eyes, matching: ids, maxDistance: 6, count: 300 }).filter(p => !refused.has(p.toString()) && p.offset(0.5, 0.5, 0.5).distanceTo(eyes) < REACH)
            .sort((a, b) => a.offset(0.5, 0.5, 0.5).distanceTo(eyes) - b.offset(0.5, 0.5, 0.5).distanceTo(eyes));
        let some = false;
        for (const pos of near) {
            if (cut >= most || stop()) break;
            const block = bot.blockAt(pos);
            if (!isLeaves(block?.name)) continue;
            if (bot.heldItem?.name !== 'shears') { const shears = bot.inventory.items().find(i => i.name === 'shears'); if (!shears) return cut; await bot.equip(shears, 'hand'); }
            try { await bot.dig(block, true, 'raycast'); cut++; some = true; } // only a face the eyes see
            catch (err) { if (!/not in view/.test(err.message)) refused.add(pos.toString()); }
        }
        if (!some) break;
    }
    return cut;
}

/** Walks over the leaves that lie about. */
async function pickUp(bot, stop) {
    await bot.waitForTicks(12); // they fall, and can not be taken for half a second
    const left = new Set();
    for (let i = 0; i < 40 && !stop(); i++) {
        const me = bot.entity.position;
        const drop = Object.values(bot.entities).filter(e => e.name === 'item' && !left.has(e.id) && isLeaves(e.getDroppedItem?.()?.name) && e.position.distanceTo(me) < 12 && Math.abs(e.position.y - me.y) < 4)
            .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
        if (!drop) return;
        left.add(drop.id);
        const { x, y, z } = drop.position;
        await walk(bot, new pf.goals.GoalNear(x, y, z, 1), 4000, () => stop() || !bot.entities[drop.id]);
    }
}

/** A walk that digs nothing and places nothing. */
async function walk(bot, goal, ms, stop) {
    const moves = new pf.Movements(bot);
    moves.canDig = false; moves.allow1by1towers = false; moves.scafoldingBlocks = [];
    bot.pathfinder.setMovements(moves);
    let timer, poll;
    try {
        await Promise.race([bot.pathfinder.goto(goal), new Promise((_, no) => { timer = setTimeout(() => no(new Error('too long')), ms); poll = setInterval(() => { if (stop()) no(new Error('stopped')); }, 50); })]);
        return true;
    } catch (err) { bot.pathfinder.setGoal(null); return false; } finally { clearTimeout(timer); clearInterval(poll); }
}

export async function gatherLeaves(bot, num = 192, max_minutes = 4) {
    /**
     * Cut leaves off the trees around with shears, from the ground, and pick them up: building blocks for the walls and floors of digTunnel. Makes shears out of 2 iron ingots when you carry none; one pair is good for 238 leaves. Leaves burn: near lava, fire, blazes and ghasts, against water and in the End it uses stone by itself, so keep some.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} num, how many leaves to get. Defaults to 192, three stacks.
     * @param {number} max_minutes, after how long to stop. Defaults to 4.
     * @returns {Promise<boolean>} true if that many were got.
     * @example
     * await skills.gatherLeaves(bot, 192);
     **/
    const ids = bot.registry.blocksArray.filter(b => isLeaves(b.name)).map(b => b.id);
    const had = leavesCount(bot), got = () => leavesCount(bot) - had, began = Date.now(), until = began + max_minutes * 60000;
    const uses = () => bot.inventory.items().filter(i => i.name === 'shears').length;
    if (!uses()) {
        if ((world.getInventoryCounts(bot).iron_ingot ?? 0) < 2) { log(bot, 'Leaves need shears. You carry none, and fewer than the 2 iron ingots to make them of.'); return false; }
        if (!await craftRecipe(bot, 'shears', 1)) return false;
    }
    let why = null;
    const stop = () => {
        if (!why && Date.now() > until) why = `the ${max_minutes} minutes are over`;
        if (!why && bot.health < BREAK_OFF_HEALTH) why = `health ${Math.round(bot.health)}`;
        if (!why && !uses()) why = 'the shears are worn out: 2 iron make new ones';
        if (!why && bot.inventory.emptySlotCount() === 0 && !leavesCarried(bot).some(i => i.count < i.stackSize)) why = 'the bag is full';
        return !!why || !!bot.interrupt_code;
    };
    const closed = new Set();
    while (got() < num && !stop()) {
        const seen = world.getNearestBlocksWhere(bot, b => isLeaves(b.name), LOOK, 1500).map(b => b.position).filter(p => !nearRecentDeath(bot, p));
        const spot = bestSpot(seen, bot.entity.position, pos => bot.blockAt(pos), num - got(), closed);
        if (!spot) { why = seen.length ? `no more leaves within reach from the ground within ${LOOK} blocks` : `no leaves in sight within ${LOOK} blocks: go to a forest`; break; }
        closed.add(spot.feet.toString());
        if (bot.entity.position.distanceTo(spot.feet) > 1) {
            try { await goToGoal(bot, new pf.goals.GoalNear(spot.feet.x, spot.feet.y, spot.feet.z, 1)); } catch (err) { if (bot.interrupt_code) break; continue; }
        }
        const cut = await cutHere(bot, ids, num - got(), stop);
        if (cut) await pickUp(bot, stop);
    }
    if (bot.interrupt_code) return false;
    log(bot, `Got ${got()} leaves in ${Math.round((Date.now() - began) / 1000)} s, you carry ${leavesCount(bot)}.` + (got() < num ? ` Fewer than ${num}: ${why ?? 'stopped'}.` : ''));
    return got() >= num;
}
