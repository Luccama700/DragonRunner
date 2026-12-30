// (v5, key long_way) The long way to a far place, walked in legs. A job that had to go 300 blocks (back to the portal with
// the rods and pearls, to a forest or fortress seen before) asked the pathfinder for the whole way at once, got "path not
// found", and ended there; the model then walked it by hand in legs. Now the job walks it itself: legs of about 56 blocks,
// along the points the bot has walked before (its trail, one point for every 8 blocks), and where there is no trail, or a
// leg of it fails, straight toward the place. It ends only when it is there, when no leg gets on any more, or when its
// clock runs out, and says which. Pure: the walking is given in as io.
// (v481plus) Only the walk in legs, for tour_ends. No trail is recorded in this build (no startTrail, no long_way key), so
// trailOf gives none and every leg goes straight toward the place.

export const TRAIL_STEP = 8, TRAIL_LINK = 24, TRAIL_NEAR = 24, LEG = 56, LONG_MS = 240000, FAILS_MOST = 3, HERE = 4;
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * The end of the next leg from `from` toward `to`.
 * by 'there': the place itself, within a leg. by 'trail': a point walked before, about a leg along the trail from the point of
 * it nearest the bot toward the point of it nearest the place; only when the trail passes within TRAIL_NEAR blocks of both, and
 * has no gap of more than TRAIL_LINK between two points on that stretch. by 'line': a leg straight toward the place.
 * @param {{x,y,z}[]} trail - in the order walked. leg: blocks.
 * @returns {{x: number, y: number|null, z: number, by: string}}
 */
export function wayLeg(trail, from, to, { leg = LEG } = {}) {
    // (within a leg as the crow flies is not within a leg of way: where the trail to it is longer than that, the trail is walked)
    const there = flat(from, to) <= leg ? { x: to.x, y: to.y ?? null, z: to.z, by: 'there' } : null;
    const off = (q, p) => far(q, { x: p.x, y: p.y ?? q.y, z: p.z });
    let b = -1, b_off = Infinity, a_off = Infinity;
    for (let i = 0; i < trail.length; i++) { const d = off(trail[i], to); if (d < b_off) { b_off = d; b = i; } a_off = Math.min(a_off, off(trail[i], from)); }
    if (b >= 0 && b_off <= TRAIL_NEAR && a_off <= TRAIL_NEAR) {
        // the bot may have stood here more than once (it set out from here, and came back): of the points of the trail where it stands, the
        // one from which the trail runs to the place with no gap, by the shortest stretch
        let best = null;
        for (let a = 0; a < trail.length; a++) {
            if (a === b || off(trail[a], from) > a_off + HERE) continue;
            const step = b > a ? 1 : -1;
            let length = 0, walked = 0, k = a, whole = true;
            for (let i = a; i !== b; i += step) {
                const link = far(trail[i], trail[i + step]);
                if (link > TRAIL_LINK) { whole = false; break; }
                length += link;
                if (walked < leg) { walked += link; k = i + step; }
            }
            if (whole && (!best || length < best.length)) best = { k, a, length };
        }
        // (a point that is no nearer to walk to than the bot stands is no leg)
        if (best && flat(trail[best.k], from) >= TRAIL_STEP / 2 && !(there && best.length <= leg)) return { ...trail[best.k], by: 'trail' };
    }
    if (there) return there;
    const d = flat(from, to);
    return { x: Math.round(from.x + (to.x - from.x) * leg / d), y: null, z: Math.round(from.z + (to.z - from.z) * leg / d), by: 'line' };
}

/**
 * Walks to a far place in legs.
 * @param {{x,y,z}} to
 * @param {object} io - me() -> {x,y,z}; leg(goal) walks one leg (on foot, by a side step, dug through: whatever gets on); stop() -> why
 *   it is to end now ('' to go on); now(); trail() -> the points walked.
 * @returns {Promise<{there: boolean, why: string, legs: number, left: number, by_trail: number, ms: number}>}
 */
export async function longWay(to, io, { near = 24, ms = LONG_MS, leg = LEG } = {}) {
    const began = io.now();
    let legs = 0, fails = 0, by_trail = 0, line_only = false;
    const over = (there, why) => ({ there, why, legs, by_trail, left: Math.round(flat(io.me(), to)), ms: io.now() - began });
    for (;;) {
        const me = io.me(), left = flat(me, to);
        if (left <= near) return over(true, '');
        const stop = io.stop();
        if (stop) return over(false, stop);
        if (io.now() - began > ms) return over(false, `its clock of ${Math.round(ms / 1000)} s ran out`);
        const goal = wayLeg(line_only ? [] : io.trail(), me, to, { leg });
        legs++;
        await io.leg(goal);
        const now = io.me(), moved = far(now, me), gained = left - flat(now, to);
        if (moved >= TRAIL_STEP || gained >= TRAIL_STEP / 2) {
            fails = 0; line_only = false;
            if (goal.by === 'trail') by_trail++;
            continue;
        }
        // the leg did not get on: along the trail, then straight; and when neither does, three times, it ends and says so
        if (goal.by === 'trail' && !line_only) { line_only = true; continue; }
        line_only = false;
        if (++fails >= FAILS_MOST) return over(false, `no leg got on from here, ${fails} times: on foot, by a side step to either side, and dug through`);
    }
}

/** The points the bot walked in this dimension (none are written in this build). */
export const trailOf = (bot) => bot.trails?.[bot.game?.dimension] ?? [];
