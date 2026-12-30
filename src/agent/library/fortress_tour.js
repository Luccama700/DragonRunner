// (v5, item 24) The tour of a fortress from inside: with no spawner in sight the bot walks the floors it has seen, the nearest
// one it has not walked first, a hall to its end before it turns back, until a spawner is in sight. One stood in a fortress,
// was told "no spawner in sight: go along the fortress", and stayed. The planner is pure: it is given what was seen.
// The rule (nearest unwalked first, short legs, roofs and rims are no goals, a goal that failed is tried twice more and only
// after two minutes) is after Voxelborne's fortressTour (MIT, c9bf10e5); written anew here, no code copied. Floors come from
// what the bot has seen (findSeenBlocks), and a cell that is not known is never counted as a wall or a roof.
import { Vec3 } from 'vec3';

export const VISIT = 4, LEG_MOST = 16, SEEN_FAR = 48, RETRY_MS = 120000, RETRIES = 2, TOUR_FAR = 96, GOT_ON = 2, CUTS_MOST = 6;
const FLOOR = /^(nether_bricks|cracked_nether_bricks|chiseled_nether_bricks|nether_brick_stairs|nether_brick_slab|red_nether_bricks)$/;
export const isFloorName = (name) => FLOOR.test(name ?? '');

/**
 * Whether a cell to stand in is inside the fortress and not on top of it: a roof within 5 blocks over the head, or a wall or
 * fence beside it within 3 blocks on two opposite sides (a bridge has no roof, and has its low walls). The top of a hall has
 * neither. blockAt gives null for what is not known, which counts as nothing.
 */
export function insideCell(blockAt, cell) {
    const solid = (p) => { const b = blockAt(p); return !!b && (b.boundingBox === 'block' || /fence|wall$/.test(b.name ?? '')); };
    for (let dy = 2; dy <= 6; dy++) if (solid(cell.offset(0, dy, 0))) return true;
    const side = (dx, dz) => { for (let d = 1; d <= 3; d++) if (solid(cell.offset(dx * d, 0, dz * d)) || solid(cell.offset(dx * d, 1, dz * d))) return true; return false; };
    return (side(1, 0) && side(-1, 0)) || (side(0, 1) && side(0, -1));
}

const near = (a, b, r) => Math.abs(a.y - b.y) <= 3 && Math.hypot(a.x - b.x, a.z - b.z) <= r;

/**
 * The next leg of the tour, or null when every floor seen was walked.
 * @param {object} seen
 * @param {Vec3} seen.me - where the bot stands.
 * @param {Vec3[]} seen.floors - cells to stand in that it has seen (inside ones only: see insideCell).
 * @param {Vec3[]} seen.visited - where it has been.
 * @param {Map<string, {times: number, at: number}>} [seen.failed] - goals no way was found to, by String(cell).
 * @param {number[]|null} [seen.heading] - the way it went last, [x, z] of length 1.
 * @returns {{to: Vec3, first: Vec3, left: number}|null} to: the end of the leg; first: the nearest unwalked floor, which it lies behind.
 */
export function planTour({ me, floors, visited, failed = new Map(), heading = null, now = Date.now() }) {
    const barred = [...failed].filter(([, f]) => f.times > RETRIES || now - f.at < RETRY_MS).map(([key]) => { const [x, y, z] = key.replace(/[()\s]/g, '').split(',').map(Number); return new Vec3(x, y, z); });
    const fresh = floors.filter(c => !visited.some(v => near(v, c, VISIT)) && !barred.some(f => near(f, c, VISIT)));
    if (!fresh.length) return null;
    // back the way it came counts as half as far again: a hall is walked to its end before the other one
    const cost = (c) => { const dx = c.x - me.x, dz = c.z - me.z; return (Math.hypot(dx, dz) + 2 * Math.abs(c.y - me.y)) * (heading && dx * heading[0] + dz * heading[1] < 0 ? 1.5 : 1); };
    const first = fresh.reduce((best, c) => (cost(c) < cost(best) ? c : best));
    // the leg goes on past it along the same line, to the farthest unwalked floor within LEG_MOST: one walk for a hall, not one for each 4 blocks
    const fx = first.x - me.x, fz = first.z - me.z, flen = Math.hypot(fx, fz) || 1;
    let to = first;
    for (const c of fresh) {
        const dx = c.x - me.x, dz = c.z - me.z, len = Math.hypot(dx, dz);
        if (len > LEG_MOST || len <= Math.hypot(to.x - me.x, to.z - me.z) || Math.abs(c.y - first.y) > 1) continue;
        if ((dx * fx + dz * fz) / (len * flen) >= 0.966 && Math.abs(dx * fz - dz * fx) / flen <= 1.5) to = c;
    }
    return { to, first, left: fresh.length };
}

/**
 * (v5, key tour_ends) Where to go when every floor in sight was walked, or barred for want of a way: the nearest end of the fortress that
 * was seen and never walked (a bridge end, a hall door, a floor across a gap), out to END_FAR blocks, and not one that was gone for before.
 * Eight tours of one fortress ended "every floor in sight was walked" with its spawner not found: each began from the same floors and the
 * same barred goals. Null when nothing seen is left at all.
 * @param {{me: Vec3, floors: Vec3[], visited: Vec3[], tried: Vec3[]}} seen - floors: every cell to stand in that was seen, roofs and rims too.
 */
export const END_FAR = 96, END_APART = 8, END_MS = 60000;
export function pickEnd({ me, floors, visited, tried = [] }) {
    let best = null, best_cost = Infinity;
    for (const c of floors) {
        if (visited.some(v => near(v, c, VISIT)) || tried.some(t => near(t, c, END_APART))) continue;
        const cost = Math.hypot(c.x - me.x, c.z - me.z) + 2 * Math.abs(c.y - me.y);
        if (cost < best_cost) { best = c; best_cost = cost; }
    }
    return best;
}

/** The state of a tour, kept on the bot from call to call; made anew when the bot is far from where it was made (another fortress, another try). */
export function tourState(bot, me) {
    const old = bot.fortress_tour;
    if (old && Math.hypot(old.start.x - me.x, old.start.z - me.z) <= TOUR_FAR) return old;
    return (bot.fortress_tour = { start: me.clone(), visited: [], failed: new Map(), heading: null, legs: 0, ends: [] });
}

/**
 * Walks the fortress until a spawner is in sight, the time is up, or nothing seen is left to walk.
 * @param {object} io - what it does in the world: now(), me(), spawner(), floors(), walk(to, mark) -> why it was cut or null (it calls mark() as it goes), hunter(), hurt(),
 *   heal(), seal(), shut(), open(), sleep(ms), say(text), stopped(), strike() (a blow at what is in reach, optional). floors(true): roofs and rims too; floors(true, true): out to END_FAR. far(to, mark): the walk to an end of the fortress (optional: without it a tour ends when every floor near was walked). A test plays it.
 * @returns {Promise<{found: Vec3|null, why: string, legs: number, walked: number}>} why: '' when found, else what ended it.
 */
export async function tourFortress(bot, end, io) {
    const tour = tourState(bot, io.me());
    let cuts = 0, why = '', hunted = null, legs = 0, ends = 0;
    const mark = () => { const me = io.me(); if (!tour.visited.some(v => near(v, me, VISIT / 2))) tour.visited.push(me); return me; };
    while (!why) {
        const found = io.spawner();
        if (found) return { found, why: '', legs, ends, walked: tour.visited.length };
        if (io.stopped()) { why = 'interrupted'; break; }
        if (io.now() >= end) { why = 'the time was up'; break; }
        const me = mark();
        if (io.hunter()) {
            // a wither skeleton within 10: shut in for up to 20 s
            hunted ??= io.now();
            if (io.now() - hunted < 20000) { await io.seal(); if (!io.stopped()) await io.sleep(2000); continue; }
            // it stays: no walk on with it at the wall. The tour ends here, shut in, and says so
            why = 'a wither skeleton within 10 blocks stays';
            break;
        }
        hunted = null;
        if (io.hurt()) { if (!await io.heal()) { why = io.stopped() ? 'interrupted' : 'hurt, and not healed in a cell'; break; } continue; }
        if (io.shut()) { await io.open(); if (io.stopped()) { why = 'interrupted'; break; } if (io.shut()) { why = 'the cell it stood in did not open'; break; } }
        // a blaze about is no reason to stop (mend 16): one in the sword's reach is struck in passing, and the tour goes on
        await io.strike?.();
        // (B8) cut by a reflex: no leg is begun, and the tour is over now. It walked on for five seconds with wither skeletons at it
        if (io.stopped()) { why = 'interrupted'; break; }
        const plan = (floors) => planTour({ me, floors, visited: tour.visited, failed: tour.failed, heading: tour.heading, now: io.now() });
        // inside floors first; from the outer wall, with none of those in sight, the roofs and rims that were seen
        const next = plan(io.floors()) ?? plan(io.floors(true));
        if (!next) {
            // (tour_ends) on to the nearest end of the fortress that was seen and not walked, by a walk that bridges a gap and digs a wall
            const end_cell = io.far ? pickEnd({ me, floors: io.floors(true, true), visited: tour.visited, tried: tour.ends ??= [] }) : null;
            if (!end_cell) { why = tour.ends?.length ? `every floor in sight was walked, and the ${tour.ends.length} ends of it that were seen were gone to` : 'every floor in sight was walked'; break; }
            tour.ends.push(end_cell);
            legs++; tour.legs++; ends++;
            io.say(`Every floor near was walked: on to an end of the fortress not walked yet, at (${end_cell.x}, ${end_cell.y}, ${end_cell.z}), ${Math.round(Math.hypot(end_cell.x - me.x, end_cell.z - me.z))} blocks off.`);
            await io.far(end_cell, mark);
            if (io.stopped()) { why = 'interrupted'; break; }
            mark();
            continue;
        }
        legs++; tour.legs++;
        // (the walk marks where it passes: a leg is 16 blocks, and its middle would count as not walked)
        const cut = await io.walk(next.to, mark);
        if (io.stopped()) { why = 'interrupted'; break; }
        const now = mark(), far = Math.hypot(now.x - me.x, now.z - me.z);
        if (far >= GOT_ON) tour.heading = [(now.x - me.x) / far, (now.z - me.z) / far];
        if (cut) {
            if (++cuts >= CUTS_MOST) { why = `cut ${cuts} times on the way (${cut})`; break; }
            await io.heal();
            if (io.stopped()) { why = 'interrupted'; break; }
            continue;
        }
        // no way to it: not asked again for two minutes, and after two more tries never
        if (far < GOT_ON && !near(now, next.to, VISIT)) {
            const key = String(next.to), old = tour.failed.get(key);
            tour.failed.set(key, { times: (old?.times ?? 0) + 1, at: io.now() });
        }
    }
    return { found: io.spawner(), why, legs, ends, walked: tour.visited.length };
}
