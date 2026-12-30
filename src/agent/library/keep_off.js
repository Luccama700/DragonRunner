// (r4, 4.8.1) Cobwebs and spawners that are not for blazes are kept away from, in every world. A bot dug coal beside a cave spider
// spawner in a mineshaft and died fighting what came out of it. Only what was seen counts (findSeenBlocks). Nothing here refuses a
// job: a target is dropped or moved, and it says so once, in the console ("AVOID: ...") and in the job's answer.
import Vec3 from 'vec3';
import { findSeenBlocks } from './sight.js';

export const WEB_NEAR = 3; // a cave spider's room is hung with them, and one web holds the bot for the next blow
export const SPAWNER_NEAR = 16; // a spawner runs while a player is within 16 blocks
// for each cell of a step, and the pathfinder asks it of three or four cells a step: over 100 in all a step is not taken, and one web would be a wall
const HALO_COST = 10, ZONE_COST = 3;
const LOOK_MS = 1000, CRUMBS = 160;

const key = (p) => `${p.x},${p.y},${p.z}`;
const at = (p) => `(${p.x}, ${p.y}, ${p.z})`;

/** The mob a seen spawner makes, without "minecraft:", or null when the block does not tell. */
export function spawnerMob(bot, cell) {
    let block = null;
    try { block = bot.blockAt(cell); } catch { /* not loaded */ }
    const data = block?.blockEntity ?? block?.entity?.value ?? block?.entity;
    const spawn = data?.SpawnData ?? data?.spawn_data;
    if (!spawn) return null;
    return /minecraft:([a-z_]+)/.exec(JSON.stringify(spawn))?.[1] ?? null;
}

// at least one nether brick about it: the blaze job's own test (fortressSpawner) also passes with none, which is right only in the Nether
function inFortress(bot, cell) {
    for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 1; dy++) for (let dz = -2; dz <= 2; dz++)
        if (/nether_brick/.test(bot.blockAt(cell.offset(dx, dy, dz), false)?.name ?? '')) return true;
    return false;
}

/** What a seen spawner is kept away from for, or null for one that is left as it is: a blaze's, any in a fortress, and the portal room's. */
export function spawnerWhy(bot, cell, { mobOf = spawnerMob, frames = [] } = {}) {
    if (inFortress(bot, cell)) return null;
    const mob = mobOf(bot, cell);
    if (mob === 'blaze') return null;
    // the portal room's silverfish spawner is broken by the stronghold job, which has to stand at it
    if (mob === 'silverfish' || frames.some(frame => frame.distanceTo(cell) < 12)) return null;
    return mob ? `a ${mob} spawner` : 'a spawner of an unknown mob, not in a fortress';
}

/**
 * Notes the cobwebs and spawners in what was seen. Returns whether there is a new one.
 * (what the search gives is asked for its name again: a test's world may answer any search with its ores)
 */
export function noteKeepOff(bot, { find = findSeenBlocks, mobOf = spawnerMob } = {}) {
    const webs = bot.web_cells ??= new Map(), zones = bot.spawner_zones ??= new Map(), blocks = bot.registry?.blocksByName ?? {};
    const me = bot.entity?.position;
    if (!me) return false;
    const named = (name, range, count) => (blocks[name] ? find(bot, { matching: blocks[name].id, maxDistance: range, count }) ?? [] : [])
        .filter(p => bot.blockAt(p, false)?.name === name);
    let news = false;
    const seen = named('cobweb', 24, 200), now = new Set(seen.map(key));
    // a web that is gone, cut or burnt, is no longer one
    for (const [k, p] of webs) if (!now.has(k) && p.distanceTo(me) < 20 && bot.blockAt(p, false)?.name !== 'cobweb') webs.delete(k);
    for (const p of seen) if (!webs.has(key(p))) { webs.set(key(p), p); news = true; }
    const spawners = named('spawner', 48, 12);
    const frames = spawners.length ? named('end_portal_frame', 48, 12) : [];
    for (const p of spawners) {
        const why = spawnerWhy(bot, p, { mobOf, frames });
        if (!why) { zones.delete(key(p)); continue; }
        if (!zones.has(key(p))) news = true;
        zones.set(key(p), { at: p, why });
    }
    for (const [k, zone] of zones) if (zone.at.distanceTo(me) < 20 && bot.blockAt(zone.at, false)?.name !== 'spawner') zones.delete(k);
    return news;
}

// at most once a second, whoever asks
function fresh(bot) {
    if (Date.now() - (bot.keep_off_looked ?? 0) < LOOK_MS) return false;
    bot.keep_off_looked = Date.now();
    try { return noteKeepOff(bot); } catch { return false; /* between two worlds */ }
}

/** The zone of a spawner that a cell is in, or null. */
export function zoneAt(bot, cell, range = SPAWNER_NEAR) {
    for (const zone of (bot.spawner_zones ?? new Map()).values()) if (zone.at.distanceTo(cell) < range) return zone;
    return null;
}

/** The web that a cell is at or near, or null. */
export function webNear(bot, cell, range = WEB_NEAR) {
    for (const web of (bot.web_cells ?? new Map()).values()) if (web.distanceTo(cell) <= range) return web;
    return null;
}

/** Why a cell is no target and no place to go to: a short text, or null. */
export function avoidWhy(bot, cell) {
    if (!cell || (!bot.web_cells?.size && !bot.spawner_zones?.size)) return null;
    const zone = zoneAt(bot, cell);
    if (zone) return `within ${SPAWNER_NEAR} blocks of ${zone.why} at ${at(zone.at)}`;
    const web = webNear(bot, cell);
    return web ? `within ${WEB_NEAR} blocks of a cobweb` : null; // not which: a room of them would give a line each
}

/** One line each time something is kept away from: in the console, and in the answer of the job that is on. The same line not twice in ten seconds. */
export function sayAvoid(bot, what, why) {
    const line = `AVOID: ${what}: ${why}. Another way or another target is taken.`;
    const said = bot.keep_off_said ??= new Map();
    if (Date.now() - (said.get(line) ?? 0) > 10000) { said.set(line, Date.now()); console.log(line); }
    if (typeof bot.output === 'string' && !bot.output.includes(line)) bot.output += line + '\n';
    return line;
}

/** The cells of a search that may be gone to or dug. What is left out is said, once for each reason. */
export function clearOf(bot, cells, what = 'a target') {
    fresh(bot);
    if (!bot.web_cells?.size && !bot.spawner_zones?.size) return cells;
    const dropped = new Map();
    const kept = cells.filter(cell => { const why = avoidWhy(bot, cell); if (why) dropped.set(why, (dropped.get(why) ?? 0) + 1); return !why; });
    for (const [why, count] of dropped) sayAvoid(bot, `${count} of ${what} left alone`, why);
    return kept;
}

/** Whether one block is left alone, for a search that asks block by block. It says so, once for each reason: what names the kind, not the block. */
export function leftAlone(bot, cell, what = 'a block') {
    const why = avoidWhy(bot, cell);
    if (why) sayAvoid(bot, `${what} left alone`, why);
    return !!why;
}

/**
 * Where a walk goes in place of a goal that is in a spawner's zone or by a web: the last clear point on the line back to the bot, or
 * with the bot itself in a zone the point straight out of it through the goal. null for a goal that stays.
 */
export function retarget(bot, goal) {
    fresh(bot);
    const why = avoidWhy(bot, goal);
    if (!why) return null;
    const me = bot.entity.position, back = me.minus(goal), far = back.norm();
    let to = null;
    for (let step = 1; step <= Math.min(40, far) && !to; step++) {
        const p = goal.plus(back.scaled(step / far)).floored();
        if (!avoidWhy(bot, p)) to = p;
    }
    const zone = zoneAt(bot, goal);
    if (!to && zone) {
        const out = goal.minus(zone.at), flat = Math.hypot(out.x, out.z) || 1;
        to = new Vec3(Math.round(zone.at.x + out.x / flat * (SPAWNER_NEAR + 2)), goal.y, Math.round(zone.at.z + out.z / flat * (SPAWNER_NEAR + 2)));
    }
    if (!to) return null;
    return { to, why, line: sayAvoid(bot, `the goal ${at(goal.floored())} is not gone to, ${at(to)} in its place`, why) };
}

/** What a step costs more for a web or a spawner near the bot now, as the pathfinder asks it of a block. null with none near. */
export function stepCost(bot, range = 48) {
    const me = bot.entity?.position;
    if (!me) return null;
    const halo = new Set(), zones = [...(bot.spawner_zones ?? new Map()).values()].filter(zone => zone.at.distanceTo(me) < range + SPAWNER_NEAR);
    for (const web of (bot.web_cells ?? new Map()).values()) {
        if (web.distanceTo(me) > range) continue;
        for (let dx = -WEB_NEAR; dx <= WEB_NEAR; dx++) for (let dy = -WEB_NEAR; dy <= WEB_NEAR; dy++) for (let dz = -WEB_NEAR; dz <= WEB_NEAR; dz++)
            if (dx * dx + dy * dy + dz * dz <= WEB_NEAR * WEB_NEAR) halo.add(`${web.x + dx},${web.y + dy},${web.z + dz}`);
    }
    if (!halo.size && !zones.length) return null;
    return (block) => {
        const p = block?.position;
        if (!p) return 0;
        if (halo.has(`${p.x},${p.y},${p.z}`)) return HALO_COST;
        return zones.some(zone => zone.at.distanceTo(p) < SPAWNER_NEAR) ? ZONE_COST : 0;
    };
}

/**
 * Gives movements the costs above, anew each time they are set. The web itself is a wall to the pathfinder already (blocksToAvoid).
 * Not in the End, where a walk has its own costs for the ground and the breath is gone round by them (roundClouds).
 */
export function guardMoves(bot, movements) {
    if (!Array.isArray(movements?.exclusionAreasStep)) return movements;
    if (movements.keep_off) movements.exclusionAreasStep = movements.exclusionAreasStep.filter(area => area !== movements.keep_off);
    movements.keep_off = String(bot.game?.dimension ?? '').includes('the_end') ? null : stepCost(bot);
    if (movements.keep_off) movements.exclusionAreasStep.push(movements.keep_off);
    return movements;
}

/** Once for a bot: every movements the pathfinder is given from now on is guarded. Called from the modes, mcdata.js is not ours to change. */
export function startKeepOff(bot) {
    if (bot.keep_off_on || typeof bot.pathfinder?.setMovements !== 'function') return;
    bot.keep_off_on = true;
    const set = bot.pathfinder.setMovements.bind(bot.pathfinder);
    bot.pathfinder.setMovements = (movements) => set(guardMoves(bot, movements));
}

/** Called while the bot is looked after anyway: looks for webs and spawners, and keeps the way it came, cell by cell. */
export function keepOffTick(bot) {
    startKeepOff(bot);
    if (Date.now() - (bot.keep_off_ticked ?? 0) < LOOK_MS || !bot.entity?.position) return;
    bot.keep_off_ticked = Date.now();
    // a new one in view: the way that is walked is made anew with it, as for the dragon's breath (roundClouds)
    if (fresh(bot) && bot.pathfinder?.goal && bot.pathfinder.movements) bot.pathfinder.setMovements(bot.pathfinder.movements);
    const crumbs = bot.crumbs ??= [], cell = bot.entity.position.floored(), last = crumbs[crumbs.length - 1];
    if (last && last.distanceTo(cell) > 24) crumbs.length = 0; // another world, or a death
    if (bot.entity.onGround && (!last || last.distanceTo(cell) >= 2)) { crumbs.push(cell); if (crumbs.length > CRUMBS) crumbs.shift(); }
}

/** The way out of the zone the bot is in: the cells it came by, the last first, up to the first that is out of every zone. null out of all, or with no such way. */
export function wayOut(bot) {
    const me = bot.entity.position.floored();
    if (!zoneAt(bot, me)) return null;
    const crumbs = bot.crumbs ?? [], way = [];
    for (let i = crumbs.length - 1; i >= 0; i--) {
        way.push(crumbs[i]);
        if (!zoneAt(bot, crumbs[i], SPAWNER_NEAR + 2)) return way;
    }
    return null;
}

const hitSince = (bot, since) => (bot.lastDamageTime ?? 0) > since;

/** Whether the bot is to leave a spawner's zone now: in one, not being hit, a way back known, and not tried in the last 20 seconds. */
export function shouldLeave(bot, now = Date.now()) {
    if (now - (bot.lastDamageTime ?? 0) < 3000 || now - (bot.keep_off_left ?? 0) < 20000) return false;
    return !!wayOut(bot);
}

/**
 * Leaves the zone it is in the way it came, before it eats or fights there. Hit on the way it stops: then the fight is the reflexes'.
 * walk(cell) goes to one cell and is given by the caller. Returns whether it is out.
 */
export async function leaveZone(bot, walk) {
    const way = wayOut(bot), from = Date.now();
    bot.keep_off_left = from;
    if (!way) return false;
    const zone = zoneAt(bot, bot.entity.position.floored());
    sayAvoid(bot, `left the way I came, ${way.length} steps back to ${at(way[way.length - 1])}`, `I stood within ${SPAWNER_NEAR} blocks of ${zone.why} at ${at(zone.at)}`);
    // a hit in the middle of a leg ends it at once
    const watch = setInterval(() => { if (hitSince(bot, from)) bot.pathfinder?.setGoal?.(null); }, 250);
    try {
        // every fourth cell and the last: the pathfinder finds the steps between
        for (let i = 0; i < way.length; i++) {
            if (i % 4 !== 3 && i !== way.length - 1) continue;
            if (bot.interrupt_code || hitSince(bot, from)) return false;
            try { await walk(way[i]); } catch { /* the next cell, or none */ }
        }
    } finally {
        clearInterval(watch);
    }
    if (hitSince(bot, from)) return false;
    const out = !zoneAt(bot, bot.entity.position.floored());
    // a way back that did not lead out is not tried again for two minutes: the job in hand is not held up by it
    if (!out) bot.keep_off_left = Date.now() + 120000;
    return out;
}
