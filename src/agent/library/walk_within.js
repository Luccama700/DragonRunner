// (r4) A walk that ends. goToGoal and goToPosition stop for a bot that stands still, but not for one that moves and gets nowhere: one
// swam against the water in its own tunnel, a few blocks forward and washed back, for 17 minutes. This takes such a walk away when its time is
// over, when it has got no nearer for a while, or when it leads too deep.

import { buried } from './travel.js';

/**
 * @param {() => number} left - how far it still is, in blocks.
 * @param {() => Promise<any>} walk - the walk: goToGoal, goToPosition or something that uses them.
 * @param {{ms?: number, stall?: number, gain?: number, deep?: number, dry?: boolean}} limits - ms: for all of it. stall: so long without `gain`
 *   blocks nearer. deep: so many blocks under where it
 *   began, and under rock: down a hill is no harm. dry: not with the head under water for two seconds, as along the bottom of the sea.
 * @returns {Promise<string | null>} why it was ended, or null when it ended by itself, there or not.
 */
export async function walkWithin(bot, left, walk, { ms = 60000, stall = 25000, gain = 8, deep = Infinity, dry = false } = {}) {
    const start = Date.now(), from_y = bot.entity.position.y, outer = bot.walk_care;
    let best = left(), since = start, air = start, why = null, due = 0, marked = null;
    const watch = setInterval(() => {
        const now = Date.now(), far = left();
        if (far <= best - gain) { best = far; since = now; }
        if (!dry || !/water|kelp|seagrass/.test(bot.blockAt(bot.entity.position.offset(0, 1.62, 0))?.name ?? '')) air = now;
        if (!why) {
            if (now - start > ms) why = `it took more than ${Math.round(ms / 1000)} s`;
            else if (now - since > stall) why = `it got no nearer for ${Math.round(stall / 1000)} s`;
            else if (from_y - bot.entity.position.y > deep && buried(bot)) why = `it led more than ${deep} blocks down into the ground`;
            else if (now - air > 2000) why = 'it led under water';
            if (!why) return;
            due = now;
        }
        // in the middle of a jump the keys are let go of, and it can come down beside a ledge
        if (!marked && !bot.entity.onGround && !bot.entity.isInWater && now - due < 1500) return;
        // the walk's own care ends it for good (withCare in skills.js): with the goal taken away alone it goes on in hops, or digs on
        if (bot.walk_care && !bot.walk_care.broke_off) { marked = bot.walk_care; marked.broke_off = why; }
        bot.pathfinder?.setGoal(null);
    }, 250);
    try { await walk(); } catch (err) { /* not there: the caller looks where it is */ } finally {
        clearInterval(watch);
        if (outer && marked === outer && outer.broke_off === why) outer.broke_off = null;
    }
    if (why) console.log(`${bot.username}: a walk was ended at ${bot.entity.position.floored()}, ${Math.round(left())} blocks from where it went: ${why}`);
    return why;
}
