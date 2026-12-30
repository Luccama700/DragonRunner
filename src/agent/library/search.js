// Looking for ore and lava under the ground, for a bot that knows only what it has seen (sight.js, "honest"). A walk
// through open caves shows many times the rock that a tunnel does in the same time, so it goes to where it has seen that
// one can stand and has not been, and digs only where there is no such place near: down to the level where the thing is
// most common, then straight on. What the tunnel breaks into is walked through in its turn.
//
// The choice is made without the game (nextLook), so that it can be tried in kept worlds: tests/challenges/start/search_sim.js

import { Vec3 } from 'vec3';
import * as skills from './skills.js';
import { findSeenBlocks, isHonest, isKnown, lookAround } from './sight.js';
import { canSeal, CAVE_HEALTH, caveWay, closeIn, crowdNear, goesOpen, inWater, isBad, BAD_NEAR, caveBeside, isDeep, isFatigued, isRoomy, nap, noCaveFor, noteBad, lidOn, outOfWater, peekOut, shakeFatigue, stepIn, tunnelTo } from './closed.js';
import { usesToDig } from './digging.js';
import { clearOf } from './keep_off.js';

const APART = 9;          // blocks from every place it has looked from: nearer than that there is little new to see
const RANGE = 36;         // how far off such a place may be
const GRID = 3;           // of the cells looked at for one
const WALK_S = 0.35;      // seconds a block, with the bends of the way
const DIG_S = 1.8;        // seconds a step of a tunnel
const SHAFT = 8;          // blocks to the level from which on it goes straight down: twice as quick as stairs, and nobody comes up that way again
const LEG = 14;           // steps of a tunnel in one go: then it looks whether there is something better to do
const PULL = 1.5;         // seconds that a block nearer to the level is worth: with 0.5 it lost itself in the upper caves
// (r4, 29 Dec) for lava: one walked the caves between y 14 and -15 for six minutes, and the pool lay at y -55. So long as it is a shaft's depth over the
// level a block nearer to it is worth this much, and a place is walked to only when it lies so many blocks lower: else it goes straight down
export const LAVA_PULL = 4, LAVA_DOWN = 4;
const TUNNEL_WORTH = 12;  // seconds of walking that are not worth a leg of tunnel
const CAVE_WORTH = LEG * DIG_S; // where caves come before tunnels: as long as such a leg itself takes, for it shows a small part of what a cave does

const free = (block) => !!block && block.boundingBox === 'empty' && !/water|lava|fire|powder_snow|portal/.test(block.name);

const GROWN = /leaves|_log$|_wood$|roots|vine|mushroom|_stem$|hyphae|planks|snow|ice$/;
/** Whether there is rock or earth over a cell, three blocks of it at least: roots and branches of a tree are no cave. */
export function hasRoof(bot, cell, known = (p) => isKnown(bot, p)) {
    // (r4) on honest sight only blocks that were seen count (isKnown), and of the rock over a cell that is its underside: one seen block of it is
    // a roof there. How thick it is nobody sees. On xray three, as before
    let rock = 0;
    for (let up = 2; up <= 40; up++) {
        const at = cell.offset(0, up, 0);
        if (!known(at)) continue;
        const block = bot.blockAt(at, false);
        if (block?.boundingBox === 'block' && !GROWN.test(block.name) && ++rock >= 3) return true;
    }
    if (!rock || !isHonest()) return false;
    // (r4) but an overhang on the land, or the branch of a great tree with earth on it, is no cave: under LAND_Y it is one, and from there up
    // when rock was seen over five or more of the nine cells round it
    if (cell.y < LAND_Y) return true;
    let over = 0;
    for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) {
        for (let up = 2; up <= 40; up++) {
            const at = cell.offset(x, up, z);
            if (!known(at)) continue;
            const block = bot.blockAt(at, false);
            if (block?.boundingBox === 'block' && !GROWN.test(block.name)) { over++; break; }
        }
    }
    return over >= ROOF_CELLS;
}
const LAND_Y = 60, ROOF_CELLS = 5; // the height under which one seen block of rock is a roof, and the cells of nine that have to be roofed above it

/** The ground of a column that is loaded: the highest block that is no plant, or null where there is water or nothing. */
export function groundAt(bot, x, z, known = (p) => isKnown(bot, p)) {
    const top = topSeen(bot, x, z, known);
    return top && !top.wet ? top.y + 1 : null;
}

/**
 * (r4) The highest block of a column that is no plant and that the bot has seen: { y, wet }, wet when that is water or lava. Null where nothing of the
 * column was seen, or it is not loaded. On xray every block counts as seen, so it is the top of the column as before.
 */
export function topSeen(bot, x, z, known = (p) => isKnown(bot, p)) {
    for (let y = 200; y > 40; y--) {
        const at = new Vec3(x, y, z);
        if (!known(at)) continue; // unknown: neither ground nor air
        const block = bot.blockAt(at, false);
        if (!block) return null;
        if (skills.isWaterBlock(block) || block.name === 'lava') return { y, wet: true };
        if (block.boundingBox === 'block' && !/leaves|log$/.test(block.name)) return { y, wet: false };
    }
    return null;
}

const LOOSE = /sand$|gravel|mud|clay/; // no good ground for a way down: it falls in, or water is near
/** Whether a place in the open has no water within three blocks, as far as its columns tell. */
// (r4) on honest sight a column of which nothing was seen is no water: only water that was seen rules a place out
const isDryLand = (bot, x, z) => [-3, 0, 3].every(dx => [-3, 0, 3].every(dz => { const top = topSeen(bot, x + dx, z + dz); return isHonest() ? !top?.wet : !!top && !top.wet; }));

/**
 * The nearest dry land that was seen, to dig down at: ground with no water within three blocks, rather not sand. Or null.
 * @param {Vec3[]} wet, places that turned out not to do
 * @returns {{at: Vec3, cost: number}|null} the cost is about the seconds to get there
 */
export function dryLand(bot, wet = [], range = 60) {
    const me = bot.entity.position.floored();
    let best = null;
    for (let dx = -range; dx <= range; dx += 4) for (let dz = -range; dz <= range; dz += 4) {
        const x = me.x + dx, z = me.z + dz, y = groundAt(bot, x, z);
        if (y === null || y < 63) continue;
        const ground = bot.blockAt(new Vec3(x, y - 1, z), false), cost = 0.35 * Math.hypot(dx, dz) + Math.abs(y - me.y) * 0.3 + (LOOSE.test(ground.name) ? 12 : 0);
        if ((best && cost >= best.cost) || !isKnown(bot, new Vec3(x, y - 1, z)) || wet.some(at => Math.hypot(at.x - x, at.z - z) < 8) || !isDryLand(bot, x, z)) continue;
        best = { cost, at: new Vec3(x, y, z) };
    }
    return best;
}

/**
 * Places under a roof that were seen, that one can stand at, and that are far enough from all the bot has looked from.
 * @param {Vec3[]} looked, where it has looked from already
 */
export function placesToLook(bot, looked, range = RANGE) {
    const me = bot.entity.position.floored(), places = [];
    const near = looked.filter(at => at.distanceTo(me) < range + APART);
    for (let dx = -range; dx <= range; dx += GRID) for (let dz = -range; dz <= range; dz += GRID) for (let dy = -range; dy <= range; dy++) {
        const cell = me.offset(dx, dy, dz);
        if (dx * dx + dz * dz + dy * dy > range * range) continue;
        const floor = bot.blockAt(cell.offset(0, -1, 0), false);
        if (floor?.boundingBox !== 'block' || !free(bot.blockAt(cell, false)) || !free(bot.blockAt(cell.offset(0, 1, 0), false))) continue;
        if (near.some(at => at.distanceTo(cell) < APART) || !isKnown(bot, cell) || !hasRoof(bot, cell)) continue;
        places.push(cell);
    }
    return places;
}

/** What to do next to see more: walk to a place, or dig on. `level` is the height where the thing is most common. */
export function nextLook(bot, { looked, level, heading, no_shaft = false, avoid = () => false, shy = () => false, worth = TUNNEL_WORTH, pull = PULL, leg = LEG, range = RANGE, dry = 0, second = {}, deep = 0 }) {
    // a tunnel that has shown nothing for so long is in poor rock: something else is worth more then
    const poor = dry >= (second.after ?? Infinity);
    if (poor) { worth = second.worth ?? worth; pull = second.pull ?? pull; if (second.level !== undefined) level += second.level * Math.floor(dry / second.after); if (second.turn) heading += Math.floor(dry / second.after); }
    const me = bot.entity.position.floored(), high = deep > 0 && me.y - level >= SHAFT;
    let best = null;
    for (const cell of placesToLook(bot, looked, range)) {
        if (avoid(cell) || shy(cell) || (high && me.y - cell.y < deep)) continue;
        const flat = Math.hypot(cell.x - me.x, cell.z - me.z), up = cell.y - me.y;
        // the way to the level has to be made some time: nearer to it is a gain, away from it is lost twice
        const secs = WALK_S * (flat + 2 * Math.abs(up)) + pull * (Math.abs(cell.y - level) - Math.abs(me.y - level));
        if (!best || secs < best.secs) best = { secs, cell };
    }
    if (best && best.secs < worth) return { walk: best.cell };
    if (me.y - level >= SHAFT && !no_shaft) return { shaft: me.y - level };
    const down = Math.max(-leg, Math.min(leg, level - me.y));
    // on as before, or to a side, but never back to where it has been: through its own tunnel it went to and fro
    const to = (turn, far) => { const [x, z] = [[1, 0], [0, 1], [-1, 0], [0, -1]][(heading + turn) & 3]; return me.offset(x * far, down, z * far); };
    for (const far of [leg, 2 * leg]) for (const turn of [0, 1, 3, 2]) {
        const goal = to(turn, far);
        if (!looked.some(at => at.distanceTo(goal) < APART) && !avoid(goal)) return { dig: goal, turn };
    }
    return { dig: to(0, 3 * leg), turn: 0 };
}

const ASIDE = 6, ASIDES = 4; // steps to a side where a shaft ended over a cave, and how often without getting deeper
/** To the side, at the same height, on as before if that is not shut. Null when every side is. */
export function asideFrom(bot, heading, shut = [], avoid = () => false) {
    const me = bot.entity.position.floored();
    for (const turn of [0, 1, 3, 2]) {
        const [x, z] = [[1, 0], [0, 1], [-1, 0], [0, -1]][(heading + turn) & 3], dig = me.offset(ASIDE * x, 0, ASIDE * z);
        if (!shut.some(at => at.distanceTo(dig) < 3) && !avoid(dig)) return { dig, turn };
    }
    return null;
}

export const searchCosts = { WALK_S, DIG_S };

const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/** On the edge of a block a bot stands with nothing under its middle: a step onto the block that carries it. false: there is none. */
export async function onFirmGround(bot) {
    for (let i = 0; i < 40 && !bot.entity.onGround && !bot.interrupt_code; i++) await pause(50);
    const me = bot.entity.position, under = me.floored().offset(0, -1, 0);
    const holds = (cell) => bot.blockAt(cell, false)?.boundingBox === 'block';
    const middle = (cell) => cell.offset(0.5, 1, 0.5);
    if (holds(under)) {
        // with a foot on the next block it stays up there, over the hole it digs, and all that comes out falls to the bottom
        const off = () => Math.max(Math.abs(bot.entity.position.x - under.x - 0.5), Math.abs(bot.entity.position.z - under.z - 0.5));
        if (off() <= 0.18) return true;
        bot.setControlState('sneak', true);
        try {
            for (let i = 0; i < 24 && !bot.interrupt_code && off() > 0.15; i++) {
                await bot.lookAt(middle(under).offset(0, 1.6, 0), true);
                bot.setControlState('forward', true);
                await pause(50);
            }
        } finally { bot.setControlState('forward', false); bot.setControlState('sneak', false); }
        return true;
    }
    const near = [-1, 0, 1].flatMap(x => [-1, 0, 1].map(z => under.offset(x, 0, z))).filter(holds).sort((a, b) => middle(a).distanceTo(me) - middle(b).distanceTo(me))[0];
    if (!near) return false;
    await bot.lookAt(middle(near).offset(0, 1.6, 0), true);
    bot.setControlState('sneak', true);
    bot.setControlState('forward', true);
    try { for (let i = 0; i < 30 && !bot.interrupt_code && !bot.entity.position.floored().offset(0, -1, 0).equals(near); i++) await pause(50); }
    finally { bot.setControlState('forward', false); bot.setControlState('sneak', false); }
    return holds(bot.entity.position.floored().offset(0, -1, 0));
}

/** Straight down in short pieces, to look at what it opens. false where that is not possible, or gets no deeper. */
export async function sinkShaft(bot, level, enough) {
    const shaft = { top: Math.floor(bot.entity.position.y), lid: false };
    for (let idle = 0; bot.entity.position.y - level >= 2 && !enough() && !bot.interrupt_code;) {
        if (!await onFirmGround(bot)) return false;
        const from = bot.entity.position.y;
        const went = await skills.digDown(bot, 3, { fall: (bot.health ?? 0) > 10 ? 3 : 2 });
        // digDown skips air without a wait and calls it dug: without one here nothing else in the program would get its turn
        await pause(50);
        for (let i = 0; i < 40 && !bot.entity.onGround && !bot.interrupt_code; i++) await pause(50);
        lookAround(bot);
        await lidOn(bot, Math.floor(from), shaft);
        if (!went) return false;
        idle = from - bot.entity.position.y < 1 ? idle + 1 : 0;
        if (idle >= 2) return false;
    }
    return true;
}

/**
 * Looks for something under the ground until `seen` says it is there, or the time is up.
 * @param {function} seen, asked after each look: true ends the search
 * @param {number} level, the height to go to where nothing leads on
 * @param {function} lava, what is done with lava that is heard, when that is looked for: true when there is a pool then, null when no shore of it is known yet
 * @param {boolean} walks, whether an armed bot may go through caves on foot: for iron and coal. All else is looked for closed
 * @returns {Promise<boolean>} whether it was seen
 */
const TURN_AFTER = 3;
// (r4) for lava: legs of tunnel at the level that showed none, after which it turns to a side and a cave in sight is worth four times the way.
// Two are about a minute. One dug straight on at y -54 for ten minutes and met no lava
const LAVA_TURN = 2;
const LAKE = 5; // lava blocks heard: with fewer it is a spring in the rock
const REST_MS = 25000; // for a meal and what it gives back
const WORN_OUT = 8; // uses: a step or two of a tunnel
const OPEN_AFTER = 3; // rounds that got nowhere kept to the rock: then by walled tunnels that cross what they meet, to a place well away from here
const AWAY_TRIES = 4; // one to each side
const AWAY = 40;

/** Which ways are taken after so many rounds that got nowhere: by a walled tunnel to well away from here, or as always. Through caves only a bot that takes the open ways anyway: one with a shield and no armour was let out into a cave after three, and killed. */
export const wayOut = (stuck, open) => open ? 'walk' : stuck >= OPEN_AFTER && stuck < OPEN_AFTER + AWAY_TRIES ? 'away' : 'closed';

/** Whether a leg of tunnel is sealed: not where the bot may walk the caves it meets (open), and never without the blocks for it. */
export const sealsLeg = (open, blocks) => !open && !!blocks;

const awayFrom = (bot, heading, level) => {
    const me = bot.entity.position.floored(), [x, z] = [[1, 0], [0, 1], [-1, 0], [0, -1]][heading & 3];
    return me.offset(x * AWAY, Math.max(-LEG, Math.min(LEG, level - me.y)), z * AWAY);
};

/** The heading that leads best away from the places that are kept out of, or null with none near. */
export function awayFromBad(bot, range = BAD_NEAR + 2) {
    const me = bot.entity.position.floored(), near = (bot.bad_places ?? []).filter(at => at.distanceTo(me) < range + 28);
    if (!near.some(at => at.distanceTo(me) < range)) return null;
    const far = ([x, z]) => Math.min(...near.map(at => Math.min(at.distanceTo(me.offset(14 * x, 0, 14 * z)), at.distanceTo(me.offset(28 * x, 0, 28 * z)))));
    return [0, 1, 2, 3].sort((a, b) => far([[1, 0], [0, 1], [-1, 0], [0, -1]][b]) - far([[1, 0], [0, 1], [-1, 0], [0, -1]][a]))[0];
}

/** The lava that is heard through the rock, the nearest first: what sight.js counts as heard, a few blocks round the body. */
export function heardLava(bot, known = isKnown) {
    const me = bot.entity.position.floored(), lava = bot.registry.blocksByName.lava.id, found = [];
    for (let x = -3; x <= 3; x++) for (let y = -3; y <= 4; y++) for (let z = -3; z <= 3; z++) {
        const cell = me.offset(x, y, z);
        if (bot.blockAt(cell, false)?.type === lava && known(bot, cell)) found.push(cell);
    }
    return found.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
}

const A_CAVE = 'a cave opens beside it';
/**
 * Ends a leg of the search when what is looked for has come into view, or at a cave that is new. It holds until the next leg, but not for a detour that is
 * made meanwhile (bot.aside): stopped at each step, that took the diamonds it was for as gone to and not reached.
 */
export function legHalt(bot, seen, peeks) {
    let asked = 0, asked_at = null;
    const leg = { why: null, at: null, open: false, from: null, halt() {
        if (bot.aside?.busy) return null;
        if (leg.why) return leg.why;
        // a new opening is looked at in the same step, while it is right beside the bot
        if (Date.now() - asked < 400 && bot.cave_at === asked_at) return null;
        asked = Date.now();
        asked_at = bot.cave_at;
        // (r4, 29 Dec) an open leg walls nothing up, so nothing tells it of a cave: it looks for itself
        if (leg.open && leg.from && !bot.cave_at) bot.look_out?.();
        const at = bot.cave_at ?? (leg.open && leg.from ? caveBeside(bot, leg.from) : null);
        if (seen()) return leg.why = 'what it looks for has come into view';
        if (at && caveWay(bot) !== 'closed' && !peeks.some(old => old.distanceTo(at) < APART) && isRoomy(bot, at)) { leg.at = at; return leg.why = A_CAVE; }
        return null;
    } };
    return leg;
}

export async function searchBelow(bot, seen, level, max_seconds, { tunnels = true, lava = null, walks = false } = {}) {
    const until = Date.now() + max_seconds * 1000;
    // kept from call to call, with what turned out not to be reached
    const search = bot.start_search ??= { looked: [], shut: [], heading: Math.floor(Math.random() * 4), dug: 0 };
    // what an opening shows is looked at before it is walled up: twice a second was too seldom, and a bot passed two blocks under a pool of lava
    let looked_out = 0;
    bot.look_out ??= (cell) => { if (Date.now() - looked_out > 100) { looked_out = Date.now(); lookAround(bot); } if (cell) bot.cave_at = cell; };
    // with caves wanted (closed.js) a leg ends when what is looked for comes into view, and at each new cave
    const caves = !!bot.caves && bot.caves !== 'old', peeks = search.peeks ??= [];
    const leg = legHalt(bot, seen, peeks);
    /** Hurt in a cave: shut in, and eaten, before anything else. */
    const restUp = async () => {
        await closeIn(bot);
        for (const end = Date.now() + REST_MS; bot.health < CAVE_HEALTH + 2 && Date.now() < end && !bot.interrupt_code;) {
            if (bot.food < 18 && !await skills.eatToHeal(bot)) break;
            await nap(bot, 400);
        }
    };
    const hear = () => {
        if (!lava || !isDeep(bot)) return;
        // all of it, along the whole way: the shore may be where the tunnel came in over it
        for (const cell of heardLava(bot)) if (!isBad(bot, cell) && !(search.peeked ??= []).some(at => at.distanceTo(cell) < 6)) (search.heard ??= new Map()).set(cell.toString(), cell);
    };
    let asides = 0, stuck = 0, no_shaft = null; // where one ended in water, over a drop or beside lava
    while (!bot.interrupt_code && Date.now() < until) {
        await pause(20); // whatever a round does, the connection gets its turn
        lookAround(bot);
        if (seen()) return true;
        if (isFatigued(bot)) {
            (search.guarded ??= []).push(bot.entity.position.floored());
            search.heading += 2;
            if (!await shakeFatigue(bot, search.looked)) return false;
            continue;
        }
        if (inWater(bot) && isDeep(bot)) await outOfWater(bot);
        // (r4) in the water of its own flooded shaft near the land: out of it first, and no shaft there again. One stood in it, was refused nine tunnels
        // in as many seconds, and the search ended with "no way on"; its first iron pickaxe came at minute 23
        else if (inWater(bot)) {
            no_shaft = bot.entity.position.clone();
            (bot.start_wet_land ??= []).push(bot.entity.position.floored());
            try { await skills.swimToShore(bot); } catch (err) { /* it stays, and the round below says so */ }
            if (inWater(bot)) { skills.log(bot, 'Standing in water, and no dry ground was reached from it.'); return seen(); }
        }
        noteBad(bot);
        if (bot.aside?.due()) { await bot.aside.take(); continue; }
        if (caves && search.in_cave && isDeep(bot) && bot.health < CAVE_HEALTH) await restUp();
        search.in_cave = false;
        const crowd = crowdNear(bot), walkable = caves ? caveWay(bot) === 'walk' : goesOpen(bot), open = walks && walkable && !crowd;
        if (crowd && isDeep(bot) && walkable) { // shut out, and on another way
            await closeIn(bot);
            search.heading++;
        }
        const from = bot.entity.position.clone(), began = Date.now();
        if (!search.looked.some(at => at.distanceTo(from) < 3)) search.looked.push(from.floored());
        const way = tunnels ? wayOut(stuck, open) : 'walk';
        hear();
        const flee = isDeep(bot) ? awayFromBad(bot) : null;
        if (flee !== null) search.heading = flee; // turned round, and on from there
        else if (lava && search.heard?.size > (search.heard_at || LAKE) && canSeal(bot)) { // to it, and its roof off
            const cells = [...search.heard.values()], pool = await lava(cells);
            if (bot.interrupt_code) return false; // it is kept, for the next call to go straight back to it
            search.heard_at = pool === null ? cells.length + 3 : 0; // no shore yet: on, and once more when more of it was heard
            if (pool !== null) { (search.peeked ??= []).push(...cells); search.heard = null; }
            console.log(`search ${bot.username}: heard ${cells.length} lava by ${cells[0]}, ${pool ? 'a pool' : pool === null ? 'no shore yet' : 'no pool'}`);
            if (pool) return true;
        }
        // for lava the whole way down is only a way: pools lie at the bottom, above they were hardly ever met. Six steps aside and down again brings it there in
        // about a minute, counted in saved worlds; stairs through the caves, a wall for every step, took one six and a half
        const over = lava && tunnels && flee === null && way === 'closed' && canSeal(bot) && no_shaft?.distanceTo(from) < ASIDE && from.y - level >= SHAFT && asides < ASIDES ? asideFrom(bot, search.heading, search.shut, cell => isBad(bot, cell)) : null;
        if (over) asides++;
        const next = over ? over : flee !== null ? { dig: awayFrom(bot, flee, level), turn: 0 } : way === 'away' && canSeal(bot) ? { dig: awayFrom(bot, search.heading + stuck, level), turn: 0 } : nextLook(bot, { looked: search.looked, level, heading: search.heading, dry: lava ? search.lava_dry ?? 0 : 0, second: lava && way === 'walk' ? { after: LAVA_TURN, worth: 4 * CAVE_WORTH, pull: 0.5 } : {}, no_shaft: !!no_shaft && no_shaft.distanceTo(from) < 6, avoid: cell => isBad(bot, cell) || isBad(bot, cell.plus(from).scaled(0.5)) || search.shut.some(at => at.distanceTo(cell) < 5) || !!search.guarded?.some(at => at.distanceTo(cell) < 45),
            ...(lava ? { pull: LAVA_PULL, deep: LAVA_DOWN } : {}), ...(way !== 'walk' ? { worth: -Infinity } : caves ? { worth: CAVE_WORTH, shy: cell => noCaveFor(bot, cell) } : {}) }); // not through open caves, unless there is no other way
        // an open tunnel is no way for a bot without armour either: blocks first
        if (tunnels && next.dig && isDeep(bot) && !goesOpen(bot) && !canSeal(bot)) { skills.log(bot, 'No way on from here without blocks.'); return seen(); }
        const secs = Math.max(8, Math.min(way === 'away' ? 75 : 45, Math.round((until - Date.now()) / 1000)));
        const watch = setInterval(() => {
            if (seen() || (open && (crowdNear(bot) || (caves && !!next.walk && (bot.health < CAVE_HEALTH || bot.aside?.due()))))) bot.pathfinder?.setGoal?.(null); // it need not walk on to the end
            hear();
            if (isFatigued(bot)) bot.stopDigging?.(); // or it digs at one block for minutes
        }, caves && next.walk ? 250 : 1000), stop_before = bot.dig_stop;
        leg.why = null;
        leg.open = open && !!next.dig && !next.walk;
        leg.from = from;
        bot.cave_at = null;
        if (caves) bot.dig_stop = () => stop_before?.() ?? leg.halt() ?? (bot.aside && !bot.aside.busy && bot.aside.due() ? bot.aside.what : null);
        if (next.walk) search.in_cave = true;
        try {
            if (next.walk) await skills.goToPosition(bot, next.walk.x, next.walk.y, next.walk.z, 2);
            else if (next.shaft) {
                // in short pieces, to look at what it opens
                if (!await sinkShaft(bot, level, () => Date.now() >= until || seen() || !!bot.aside?.due())) no_shaft = bot.entity.position.clone();
                if (from.y - bot.entity.position.y >= 3) asides = 0;
            }
            else if (canSeal(bot) && !open && stuck < OPEN_AFTER) await tunnelTo(bot, next.dig, secs);
            // (r4, 29 Dec) where it may walk the caves its tunnel is open: a sealed one walled up the mouth of each of seven caves it met, and 13 raw iron took
            // nine minutes. Sealed with a crowd or a creeper by, without shield or armour (open is false then), and wherever caves are not walked
            else await skills.digTunnel(bot, next.dig.x, next.dig.y, next.dig.z, sealsLeg(open, canSeal(bot)), secs);
        } finally { clearInterval(watch); bot.dig_stop = stop_before; }
        const cave = leg.why === A_CAVE ? leg.at : null, halted = !!leg.why;
        if (cave && !bot.interrupt_code) {
            peeks.push(cave);
            // (r4) a look out of it also by a bot that may walk in it: without one the places in it are not known, and none is walked to. One passed five
            // caves at y -54 so, in nine minutes of tunnel that met no lava
            // (r4, 29 Dec) and one that may walk in it steps into its mouth, looks, and leaves it open: the cave is its next leg
            const how = caveWay(bot), into = open && how === 'walk', out = into ? await stepIn(bot, cave) : await peekOut(bot);
            if (into && out) search.in_cave = true;
            console.log(`search ${bot.username}: a cave at ${cave}, ${out ? `${into ? 'stepped into its mouth and looked' : 'looked out into it'}${walks && how === 'walk' ? ', open to walk in' : ''}` : walks && how === 'walk' ? 'open to walk in, no look out' : 'no look out: an enemy, a liquid or no side to it'}${seen() ? ', and there it is' : ''}`);
        }
        const moved = bot.entity.position.distanceTo(from);
        // several bots may write to one log
        console.log(`search ${bot.username}: ${next.walk ? `walk to ${next.walk}` : next.shaft ? `shaft of ${next.shaft}` : `dig to ${next.dig}`}, ${Math.round(moved)} blocks in ${Math.round((Date.now() - began) / 1000)} s, now at ${bot.entity.position.floored()}, ${bot.output.trim().split('\n').at(-1)?.substring(0, 160)}`);
        if (next.walk && next.walk.distanceTo(bot.entity.position) > 4 && !seen()) search.shut.push(next.walk);
        if (next.dig) search.heading += next.turn;
        // a worn pickaxe is no shut way. One took every side for shut within two seconds, and stood there for good with new ones in its pack
        if (next.dig && moved < 4 && usesToDig(bot) < WORN_OUT) { skills.log(bot, 'No way on from here without another pickaxe.'); return seen(); }
        if (next.dig && moved < 4 && !halted) search.shut.push(next.dig); // water, lava or a hole: another way
        // for lava straight on: counted in saved worlds, half of such ways hear or meet it within some 70 blocks, squares that widen within 90 to 120.
        // For ore, three tunnels that showed nothing: off to a side, right and left by turns, so that it never comes round to its own
        if (seen()) search.dry = search.lava_dry = 0;
        else if (lava && next.dig && moved >= 8 && Math.abs(bot.entity.position.y - level) <= 4) {
            search.lava_dry = (search.lava_dry ?? 0) + 1;
            if (search.lava_dry % LAVA_TURN === 0) {
                search.turned = !search.turned;
                search.heading += search.turned ? 1 : 3;
                console.log(`search ${bot.username}: ${search.lava_dry} legs at the level without lava, turned`);
            }
        }
        else if (!lava && next.dig && moved >= 8 && (search.dry = (search.dry ?? 0) + 1) >= TURN_AFTER) {
            search.dry = 0;
            search.turned = !search.turned;
            search.heading += search.turned ? 1 : 3;
        }
        // a tunnel takes blocks to close holes with, and before the first stone there are none: only a shaft goes without
        if (next.dig && moved < 2 && /too few blocks/.test(bot.output.slice(-600))) { skills.log(bot, 'No way on from here without blocks.'); return false; }
        stuck = moved < 2 && !halted ? stuck + 1 : 0;
        if (stuck === OPEN_AFTER) search.shut = search.shut.filter(at => at.distanceTo(bot.entity.position) > 2 * RANGE); // those were shut to closed ways
        if (stuck >= OPEN_AFTER + 6) { skills.log(bot, 'No way on under the ground from here.'); return false; }
    }
    return seen();
}

/** Blocks of these kinds that were seen, the nearest first. */
export function seenOres(bot, names, range = 48, count = 200) {
    // (4.8.1) none by a cobweb or in the zone of a spawner that is not for blazes: more are asked for, so that another ore is left to take
    const cells = findSeenBlocks(bot, { matching: names.map(name => bot.registry.blocksByName[name]?.id).filter(id => id !== undefined), maxDistance: range, count: count + 40 });
    return clearOf(bot, cells, `the ${names[0]} seen`).slice(0, count);
}
