// By the frames of an end portal: where to stand while the eyes go in, clear of the lava, and where to go for a bed when the
// room has no place for it.
//
// From the game: under the portal lies a pool of lava behind a low wall of bricks, and there are two smaller ones by the
// door. Some of these bricks are infested. When a silverfish is hit, others break out of such bricks near it, the wall is
// open, and the lava runs out over the floor beside it. So the floor beside the pool is no place to stand, also while the
// wall is whole. From the platform before the frames most of them are in reach, and from the floor behind them the rest.

import { Vec3 } from 'vec3';
import { log } from './skills.js';
import { closeUp, takeWater } from './escape.js';
import { findSeenBlocks, lookAround } from './sight.js';
import { GAP, gapTo, planSites, walkableFrom } from './end_spawn.js';
import { SeenMap, OPEN, cellKey, feetOf, follow, leaveOwnCell, walkable, wayTo } from './portal_room.js';

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const REACH = 4.3; // of the 4.5 that a player has
const EYE = 1.62;
const TOP = 0.8125; // of a frame, whether it has an eye or not
/** The map of what was seen: the one of the search, or a new one. */
const mapOf = (bot) => bot.portal_search?.map ?? (bot.room_map ??= new SeenMap(bot));

/**
 * What it costs more to stand in a cell for the lava about it, Infinity for where no walk leads: over the pool, on its
 * wall or on the frames, and within a block of any lava. Asked anew each time: it may have run out by now.
 * `loose`, for when that leaves no way at all: beside lava it is only dear, as long as none is in the cell or under it.
 * @param {(x: number, y: number, z: number) => object|null} look
 */
export function lavaCost(look, middle, loose = false) {
    return (x, y, z) => {
        if (Math.abs(x - middle.x) <= 2 && Math.abs(z - middle.z) <= 2 && Math.abs(y - middle.y) <= 3) return Infinity;
        let near = 9;
        for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (const dy of [-1, 0, 1]) {
            const far = Math.max(Math.abs(dx), Math.abs(dz));
            if (far < near && look(x + dx, y + dy, z + dz)?.name === 'lava') near = far;
        }
        if (near <= 1 && !(loose && near === 1)) return Infinity;
        if (near === 1) return 40;
        const by_pool = y < middle.y && Math.abs(x - middle.x) <= 3 && Math.abs(z - middle.z) <= 3; // its wall may open
        return near === 2 || by_pool ? 12 : 0;
    };
}

/** Where to click a frame from an eye: a point on its top or a side in reach and in clear sight, with the face, or null. */
export function clickOn(look, eye, frame) {
    const solid = (x, y, z) => { const b = look(Math.floor(x), Math.floor(y), Math.floor(z)); return !!b && b.boundingBox === 'block'; };
    const points = [];
    for (const a of [0.5, 0.2, 0.8]) {
        for (const b of [0.5, 0.2, 0.8]) points.push([[a, TOP, b], [0, 1, 0]]);
        points.push([[a, 0.4, 0], [0, 0, -1]], [[a, 0.4, 1], [0, 0, 1]], [[0, 0.4, a], [-1, 0, 0]], [[1, 0.4, a], [1, 0, 0]]);
    }
    let best = null;
    for (const [[x, y, z], face] of points) {
        const to = new Vec3(frame.x + x, frame.y + y, frame.z + z), way = to.minus(eye), far = way.norm();
        if (far > REACH || way.x * face[0] + way.y * face[1] + way.z * face[2] >= -0.02 || best && best.far <= far) continue;
        let clear = true;
        for (let d = 0.1; d < far - 0.05 && clear; d += 0.1) {
            const p = eye.plus(way.scaled(d / far));
            if (Math.floor(p.x) === frame.x && Math.floor(p.y) === frame.y && Math.floor(p.z) === frame.z) continue; // over its own low top
            // a frame is lower than a block
            const b = look(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
            if (b?.name === 'end_portal_frame' ? p.y - Math.floor(p.y) < TOP : solid(p.x, p.y, p.z)) clear = false;
        }
        if (clear) best = { point: to, face: new Vec3(...face), cursor: new Vec3(x, y, z), far };
    }
    return best;
}

/** The best cell to stand in for the frames that are left: many of them in reach, a short way, high rather than on the floor. */
export function placeForFrames(map, look, from, frames, middle, loose = false) {
    const extra = lavaCost(look, middle, loose);
    let best = null;
    for (const cell of walkable(map, from, { extra, far: 200 }).best.values()) {
        if (cell !== from && extra(cell.x, cell.y, cell.z) === Infinity || Math.hypot(cell.x - middle.x, cell.z - middle.z) > 8) continue;
        const eye = new Vec3(cell.x + 0.5, cell.y + EYE, cell.z + 0.5), count = frames.filter(f => clickOn(look, eye, f)).length;
        if (!count) continue;
        const score = cell.way + (cell.y < middle.y ? 10 : 0) - 4 * count;
        if (!best || score < best.score) best = { cell, count, score };
    }
    return best;
}

const lookOf = (bot) => (x, y, z) => bot.blockAt(new Vec3(x, y, z));

/** To the best place for the frames that are left. True when some of them are in reach from where the bot is now. */
export async function goToFrames(bot, frames, middle, loose = false) {
    const map = mapOf(bot), look = lookOf(bot), extra = lavaCost(look, middle, loose);
    lookAround(bot);
    for (let n = 0; n < 3 && !bot.interrupt_code; n++) {
        const best = placeForFrames(map, look, feetOf(bot), frames, middle, loose);
        if (!best) return false;
        if (!best.cell.prev || await follow(bot, map, { doors: 0, dug: 0 }, wayTo(best.cell), { extra, arrive: true })) return true;
        await wait(200);
        lookAround(bot);
    }
    return false;
}

/**
 * Cells at the edges of the platform and its stairs, one or two for each side, from which the floor beside them can be seen.
 * From the middle of the stairs their edge hides it, and a floor that was never seen is no way: a bot stood there for good
 * with the way round the other side free.
 */
export function edgesToLook(map, look, from, middle) {
    const extra = lavaCost(look, middle), cells = [...walkable(map, from, { extra, far: 60 }).best.values()];
    const found = [];
    for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const side = cells.filter(c => {
            if (c.y < middle.y || Math.hypot(c.x - middle.x, c.z - middle.z) > 8 || c.prev && extra(c.x, c.y, c.z) === Infinity) return false;
            if (Math.max(Math.abs(c.x + a - middle.x), Math.abs(c.z + b - middle.z)) <= 2) return false; // toward the pool
            const beside = map.at(c.x + a, c.y, c.z + b), under = map.at(c.x + a, c.y - 1, c.z + b);
            return beside?.kind === OPEN && (!under || under.kind === OPEN);
        }).sort((p, q) => p.way - q.way);
        if (side.length) found.push(side[0]);
        const other = side.find(c => Math.hypot(c.x - side[0].x, c.z - side[0].z) >= 2);
        if (other) found.push(other);
    }
    return found;
}

/** Walks to those edges and looks down from each. True when the bot has learnt of more places to go to. */
export async function lookFromEdges(bot, middle) {
    const map = mapOf(bot), look = lookOf(bot), extra = lavaCost(look, middle), size = () => walkable(map, feetOf(bot), { extra, far: 200 }).best.size, before = size();
    for (const { x, y, z } of edgesToLook(map, look, feetOf(bot), middle)) {
        if (bot.interrupt_code) return false;
        const cell = walkable(map, feetOf(bot), { extra, far: 60 }).best.get(cellKey(x, y, z));
        if (!cell || cell.prev && !await follow(bot, map, { doors: 0, dug: 0 }, wayTo(cell), { extra, arrive: true })) continue;
        await wait(150);
        lookAround(bot);
        lookAround(bot);
    }
    const now = size();
    console.log(`By the portal: looked down from the edges of the platform, ${now} places to go to known, ${before} before`);
    return now > before;
}

/** Out of the cell that the reflexes built round it by the frames. True when a side is open. */
export const leaveCellByFrames = (bot, middle) => leaveOwnCell(bot, mapOf(bot), lavaCost(lookOf(bot), middle, true));

/** Lava that has run out over the floor within reach of the bot, not the pool under the portal, nearest first. */
export function lavaOnFloor(look, at, middle) {
    const found = [];
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) for (const dy of [-1, 0, 1]) {
        const x = at.x + dx, y = at.y + dy, z = at.z + dz;
        if (Math.max(Math.abs(x - middle.x), Math.abs(z - middle.z)) <= 1 || look(x, y, z)?.name !== 'lava') continue;
        found.push(new Vec3(x, y, z));
    }
    const far = (p) => Math.hypot(p.x - at.x, p.z - at.z) + Math.abs(p.y - at.y);
    return found.sort((a, b) => far(a) - far(b));
}

/** Puts blocks into the lava on the floor that is in reach: where a block lies none runs. How many went in. */
export async function damLava(bot, middle) {
    let put = 0;
    for (let round = 0; round < 3 && !bot.interrupt_code; round++) {
        const lava = lavaOnFloor(lookOf(bot), feetOf(bot), middle).slice(0, 8);
        if (!lava.length) break;
        const now = await closeUp(bot, lava);
        put += now;
        if (!now) break;
        await wait(500); // it runs on, or dries up
    }
    if (put) console.log(`By the portal: put ${put} blocks into lava on the floor, at ${Object.values(feetOf(bot)).join(', ')}`);
    return put;
}

/** Whether the bot stands where lava is, or can run to. */
export const byLava = (bot, middle) => { const { x, y, z } = feetOf(bot); return lavaCost(lookOf(bot), middle)(x, y, z) > 0; };

/** The frame in reach of these, nearest first, and where to click it. */
export function frameInReach(bot, frames) {
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? EYE, 0);
    return frames.map(frame => ({ frame, click: clickOn(lookOf(bot), eye, frame) })).filter(f => f.click).sort((a, b) => a.click.far - b.click.far)[0] ?? null;
}

// ---- a place for the bed ----

/** Takes back water that was poured out in the room, against fire as a rule: it covers the floor. True when some was taken. */
export async function takeBackWater(bot, middle) {
    if (!bot.inventory.items().some(i => i.name === 'bucket')) return false;
    const map = mapOf(bot), look = lookOf(bot);
    const sources = findSeenBlocks(bot, { matching: bot.registry.blocksByName.water.id, maxDistance: 24, count: 200 })
        .filter(p => Number(bot.blockAt(p)?.getProperties?.().level ?? 0) === 0 && p.distanceTo(middle) < 20);
    if (!sources.length || sources.length > 2) return false; // none, or a pool of the world's own
    let taken = false;
    for (const source of sources) {
        const { best } = walkable(map, feetOf(bot), { extra: lavaCost(look, middle), far: 200 });
        const cell = [...best.values()].filter(c => new Vec3(c.x + 0.5, c.y + EYE, c.z + 0.5).distanceTo(source.offset(0.5, 0.5, 0.5)) < 3.5).sort((a, b) => a.way - b.way)[0];
        if (!cell || bot.interrupt_code) continue;
        if (cell.prev && !await follow(bot, map, { doors: 0, dug: 0 }, wayTo(cell), { extra: lavaCost(look, middle), arrive: true })) continue;
        taken = await takeWater(bot) || taken;
    }
    // it runs off a step every quarter of a second, the furthest first
    for (let i = 0; taken && i < 24 && !bot.interrupt_code; i++) {
        await wait(250);
        if (!findSeenBlocks(bot, { matching: bot.registry.blocksByName.water.id, maxDistance: 12, count: 1 }).length) break;
    }
    if (taken) log(bot, 'Took back the water that stood in the portal room.');
    return taken;
}

/**
 * The nearest cell on a way that was seen from which a closed cell for the bed can be made, at most 40 blocks from the
 * portal: for a room that has no place for one.
 * @returns the cell of walkable(), or null
 */
export function wayToBedPlace(map, look, from, portal, middle, { most = 400 } = {}) {
    const at = (p) => look(p.x, p.y, p.z), { best } = walkable(map, from, { extra: lavaCost(look, middle), far: 400 });
    const cells = [...best.values()].filter(c => map.at(c.x, c.y, c.z)?.kind === OPEN && Math.hypot(c.x - middle.x, c.z - middle.z) <= 40 && gapTo(c, portal) >= GAP)
        .sort((a, b) => a.way - b.way);
    let tried = 0;
    const done = new Set();
    for (const c of cells) {
        // one for each few blocks of a corridor: the plan looks at what is about it
        const k = cellKey(c.x >> 1, c.y >> 1, c.z >> 1);
        if (done.has(k)) continue;
        done.add(k);
        if (tried++ >= most) return null;
        const here = new Vec3(c.x, c.y, c.z), reach = walkableFrom(at, here, here, () => true, { radius: 4, most: 80 });
        if (planSites(at, portal, here, here, { radius: 3, below: 1, above: 1, most: 1, reach }).length) return c;
    }
    return null;
}

/** Out of the room to the nearest place for a bed. The place, or null when there is none or it did not get there. */
export async function goToBedPlace(bot, portal, middle) {
    const map = mapOf(bot), look = lookOf(bot);
    lookAround(bot);
    const cell = wayToBedPlace(map, look, feetOf(bot), portal, middle);
    if (!cell) return null;
    if (cell.prev && !await follow(bot, map, { doors: 0, dug: 0 }, wayTo(cell), { extra: lavaCost(look, middle), arrive: true })) return null;
    return new Vec3(cell.x, cell.y, cell.z);
}
