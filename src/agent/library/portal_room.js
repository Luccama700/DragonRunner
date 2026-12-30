// The way to the portal room of a stronghold for a bot that knows only what it has seen (settings.sight "honest"): down
// beside the first staircase, whose place the eyes of ender gave, until the stronghold's bricks are in sight, and then
// through its corridors to wherever a seen way goes on into the unseen, until the frames of the portal are in sight.
//
// The map is the bot's own memory of what it saw (sight.js). A cell nobody has seen is unknown here, also when the client
// holds it. The search is kept on the bot, so that a call that was cut goes on where it was.
//
// From the game: the first staircase is five blocks square, its middle 4 blocks east and south of the corner of its chunk,
// and the portal room is never nearer to it than the sixth piece on.

import pf from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { findSeenBlocks, isKnown, knowsMob, lookAround, seenSince, sightClock } from './sight.js';
import { log, goToGoal, digDown, breakBlockAt, swimToSurface } from './skills.js';
import { digStairs, digTunnel, usesOf } from './digging.js';
import { onFirmGround } from './search.js';
import * as mc from '../../utils/mcdata.js';
import { closeUp, threats, wallIn } from './escape.js';
import { blockFor, isBuildingBlock, placeAt } from './end_spawn.js';
import { walkWithin } from './walk_within.js';

/** What its floors, walls and ceilings are made of. No cobblestone: that is a dungeon's, or the bot's own. */
const BRICKS = /^(?:(?:mossy_|cracked_|chiseled_|infested_|infested_mossy_|infested_cracked_|infested_chiseled_)?stone_bricks?|stone_brick_(?:stairs|slab|wall)|smooth_stone_slab|cobblestone_stairs|iron_bars|iron_door|end_portal_frame)$/;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const key = (x, y, z) => ((x & 0xffff) * 0x10000 + (z & 0xffff)) * 0x400 + (y + 0x100); // one place in 65536 blocks, and an exact number

export const OPEN = 1, LOW = 2, FULL = 3, SHUT = 4, WET = 5, BAD = 6; // what a seen cell is to a body

export function kindOf(block) {
    const name = block?.name ?? '';
    if (/(^|_)lava$|^fire$/.test(name)) return BAD;
    if (/^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/.test(name)) return WET;
    if (name.endsWith('_door')) { // an open one stands along the way through, which is all a body needs
        const open = block.getProperties?.().open;
        return open === true || open === 'true' ? OPEN : SHUT;
    }
    if (name === 'cobweb') return SHUT;
    if (block.boundingBox !== 'block') return OPEN;
    const top = Math.max(0, ...(block.shapes ?? []).map(s => s[4]));
    return top <= 0.5 || /_stairs$/.test(name) ? LOW : FULL;
}

/** The cells the bot has seen, each read once: null for one that is not known. */
export class SeenMap {
    constructor(bot) {
        this.bot = bot;
        this.cells = new Map();
        this.bars = new Map(); // iron bars, for the doorways made of them
        this.dug = []; // bricks that the bot itself dug out: behind walls of its own they are all that it learns of the place
        this.own = new Set(); // of them, those of the way in: holes in the staircase's roof and walls, which are no doorways
        this.entering = false;
        this.since = 0; // of the sight's clock: what was seen before that is not known here, until it is seen again
        this.onDug = (block) => {
            if (!block?.position || !BRICKS.test(block.name)) return;
            this.dug.push({ x: block.position.x, y: block.position.y, z: block.position.z });
            if (this.entering) this.own.add(key(block.position.x, block.position.y, block.position.z));
        };
        this.onUpdate = (before, after) => { const p = (after ?? before)?.position; if (p) this.cells.delete(key(p.x, p.y, p.z)); };
        bot.on?.('blockUpdate', this.onUpdate);
        bot.on?.('diggingCompleted', this.onDug);
    }
    forget(x, y, z) { this.cells.delete(key(x, y, z)); }
    /** Begins with what is seen from now on, as if the bot had not been anywhere in the place before. */
    anew() { this.cells.clear(); this.bars.clear(); this.since = sightClock(this.bot) + 1; }
    end() { this.bot.removeListener?.('blockUpdate', this.onUpdate); this.bot.removeListener?.('diggingCompleted', this.onDug); }

    /** { kind, brick } of a cell, or null. An unknown one is asked for again each time: it may be in view by now. */
    at(x, y, z) {
        const k = key(x, y, z), known = this.cells.get(k);
        if (known) return known;
        const pos = new Vec3(x, y, z);
        if (!isKnown(this.bot, pos) || this.since && !seenSince(this.bot, pos, this.since)) return null;
        const block = this.bot.blockAt(pos);
        if (!block) return null;
        const cell = { kind: kindOf(block), brick: BRICKS.test(block.name), name: block.name };
        this.cells.set(k, cell);
        if (block.name === 'iron_bars') this.bars.set(k, { x, y, z });
        return cell;
    }
}

const passes = (cell) => !!cell && (cell.kind === OPEN || cell.kind === LOW || cell.kind === SHUT || cell.kind === WET);
const roomy = (cell) => !!cell && (cell.kind === OPEN || cell.kind === SHUT || cell.kind === WET);

/** Whether a body can stand with its feet in a cell: room for feet and head, and something under it. */
function stands(map, x, y, z) {
    const feet = map.at(x, y, z);
    if (!passes(feet) || !roomy(map.at(x, y + 1, z))) return false;
    if (feet.kind === LOW || feet.kind === WET) return true;
    const under = map.at(x, y - 1, z);
    return !!under && (under.kind === FULL || under.kind === LOW || under.kind === SHUT && under.name === 'cobweb');
}

const isSolid = (cell) => cell?.kind === FULL && !/planks|shelf|chest|spawner|obsidian|end_portal/.test(cell.name);
/** How far it is to bricks from a cell along (dx, dz), up to three cells, or null. */
function bricksWithin(map, x, y, z, dx, dz) {
    for (let i = 1; i <= 3; i++) if (map.at(x + dx * i, y, z + dz * i)?.brick) return i;
    return null;
}
/** Whether natural ground stands on the way on from a cell, along (a, b): it can have filled a doorway or a corridor. */
function rockAhead(map, x, y, z, a, b) {
    const feet = map.at(x + a, y, z + b), head = map.at(x + a, y + 1, z + b);
    if (!(isSolid(feet) || passes(feet)) || !(isSolid(head) || roomy(head))) return false;
    return isSolid(feet) && !feet.brick || isSolid(head) && !head.brick;
}

/**
 * Where a side room of the five-way crossing is hidden, seen from an opening that leads nowhere. The crossing has room for
 * two on each side, one low and one high. In half the strongholds the game cuts the opening for a single one where the other
 * would be: the room itself is behind the bricks of the same wall, six blocks along, and two higher or lower.
 * The cell is in the opening, which is three wide and one deep, and (a, b) leads into the wall.
 * @returns {{x: number, y: number, z: number, a: number, b: number}[]} where to stand before the bricks
 */
function hiddenRooms(map, x, y, z, a, b) {
    if (!isSolid(map.at(x + a, y, z + b)) || !isSolid(map.at(x + a, y + 1, z + b))) return [];
    const left = bricksWithin(map, x, y, z, b, a), right = bricksWithin(map, x, y, z, -b, -a);
    if (!left || !right || left + right !== 4) return [];
    const found = [];
    for (const side of [6, -6]) for (const up of [2, -2]) {
        const along = left - 2 + side, at = { x: x - a + b * along, y: y + up, z: z - b + a * along, a, b };
        if (stands(map, at.x, at.y, at.z) && map.at(at.x + a, at.y, at.z + b)?.brick && map.at(at.x + a, at.y + 1, at.z + b)?.brick) found.push(at);
    }
    return found;
}

/** Whether a cell is a doorway, and what fills the way behind it fills a room: a door, or bricks close on both sides of the way (a, b). */
const isDoorway = (map, { x, y, z, kind }, { a, b }) => kind === SHUT || !!map.at(x + b, y, z + a)?.brick && !!map.at(x - b, y, z - a)?.brick;

/** What to break to go on through a wall or rock: two blocks deep, as high as a body, and four behind a doorway. */
export function digPlan({ x, y, z }, { a, b, doorway }) {
    return (doorway ? [1, 2, 3, 4] : [1, 2]).flatMap(i => [1, 0].map(up => ({ x: x + a * i, y: y + up, z: z + b * i })));
}

/**
 * What is under a cell with room for a body, as far as a drop goes: 1 when the first thing that is not open is a cell nobody
 * has seen, 2 when three open cells were seen and not what is under them, 0 when it is known. At 2 a drop of three may
 * still have ground: where a cave took the floor at the foot of a stair, that was the only way on, and no opening.
 */
function below(map, x, y, z) {
    for (let down = 0; down < 4; down++) {
        const cell = map.at(x, y - down, z);
        if (!cell) return down < 3 ? 1 : 2;
        if (cell.kind !== OPEN) return 0;
    }
    return 0;
}

const UP = [2, 3, 4, 5, 6]; // blocks up at a wall, by blocks put under itself: out of a pit that a cave cut between two rooms
const WIDEST = 3; // blocks of floor that may be missing in a row
const SIGN = 80; // steps that an opening near seen silverfish is worth: their spawner stands in the portal room, and wakes within 16 blocks
const BARRED = 0; // steps that a doorway of iron bars nobody has looked through is worth: not counted yet
const FILLED = 30; // steps that a doorway with rock behind it is worth more than an open way

/** Whether a cell belongs to the stronghold: bricks under it, or over it within the height of its rooms. Caves run along its walls. */
function inside(map, x, y, z) {
    for (let down = 0; down <= 2; down++) { const c = map.at(x, y - down, z); if (c?.brick) return true; if (c && c.kind === FULL) break; }
    for (let up = 2; up <= 8; up++) { const c = map.at(x, y + up, z); if (c?.brick) return true; if (!c || c.kind === FULL) break; }
    return false;
}

/** The height at which a body gets from a cell to the column beside it, by the first of these steps that can be done, or null. */
function step(map, x, y, z, nx, nz, steps) {
    for (const dy of steps) {
        const ny = y + dy;
        let free = true;
        if (dy > 0) for (let h = y + 2; h <= ny + 1; h++) free &&= roomy(map.at(x, h, z)); // over its own head
        if (dy < 0) for (let h = ny + 2; h <= y + 1; h++) free &&= roomy(map.at(nx, h, nz)); // the way it falls
        if (free && stands(map, nx, ny, nz)) return ny;
    }
    return null;
}

/**
 * All a body can walk to from a cell over what was seen, with the length of the way, and the edges among it: cells from
 * which the way goes on into the unseen, ahead (feet and head of the next cell not known) or down (no ground seen there).
 */
export function walkable(map, from, { most = 6000, far = 600, extra = () => 0, lip = false, own = true } = {}) {
    const holes = own && map.own?.size ? map.own : null;
    const start = { x: from.x, y: from.y, z: from.z, way: 0, prev: null };
    const best = new Map([[key(from.x, from.y, from.z), start]]);
    const rings = [[start]], edges = [], hidden = new Map();
    let count = 0;
    for (let d = 0; d < rings.length && d <= far && count < most; d++) for (const cell of rings[d] ?? []) {
        if (cell.done || cell.way !== d) continue;
        cell.done = true; count++;
        const { x, y, z } = cell;
        cell.kind = map.at(x, y, z)?.kind;
        let unseen = 0;
        for (const [a, b] of SIDES) {
            if (cell.over && (cell.over[0] !== a || cell.over[1] !== b)) continue; // on the last block over a hole: on
            const nx = x + a, nz = z + b;
            const feet = map.at(nx, y, nz), head = map.at(nx, y + 1, nz);
            if (!feet && !head) { unseen++; continue; }
            if (!feet && roomy(head) || !head && passes(feet)) unseen++; // half of it seen: there may be room for a body
            // room to go on and no ground known under it: a step or a drop seen from above, or a stair going down
            const drop = passes(feet) && roomy(head) && feet.kind === OPEN ? below(map, nx, y - 1, nz) : 0;
            if (drop === 1) unseen++;
            let crossed = false;
            // on the level or a step; else down, as far as a fall does no harm; else up, by blocks put under itself
            const to = step(map, x, y, z, nx, nz, [0, 1]) ?? step(map, x, y, z, nx, nz, [-1, -2, -3]);
            for (const ny of to === null || to < y - 1 ? [to, step(map, x, y, z, nx, nz, UP)] : [to]) {
                if (ny === null) continue;
                const into = map.at(nx, ny, nz), dy = ny - y;
                const cost = 1 + (into.kind === SHUT || map.at(nx, ny + 1, nz)?.kind === SHUT ? 6 : 0) + (into.kind === WET ? 3 : 0) + (dy < -1 ? 20 : dy > 1 ? 6 * dy : 0) + extra(nx, ny, nz);
                if (cost === Infinity) continue;
                const k = key(nx, ny, nz), way = d + cost, old = best.get(k);
                if (old && old.way <= way) continue;
                const next = { x: nx, y: ny, z: nz, way, prev: cell };
                best.set(k, next);
                (rings[way] ??= []).push(next);
            }
            // a hole in the floor, as caves cut them into strongholds, also at the foot of stairs: straight over it on blocks
            // put down, on the level or a step lower, when the floor of the stronghold is seen to go on behind it
            const floor = map.at(x, y - 1, z);
            if (to === null && !cell.over && (floor?.brick || floor?.kind === LOW)) for (const ny of [y, y - 1]) {
                const over = holeAhead(map, x, y, z, a, b, ny);
                if (over) crossed = true;
                let prev = cell, way = d;
                for (let i = 1; i <= over; i++) {
                    way += 8 + extra(x + a * i, ny, z + b * i);
                    const k = key(x + a * i, ny, z + b * i), old = best.get(k);
                    if (way === Infinity || old && old.way <= way) break;
                    prev = { x: x + a * i, y: ny, z: z + b * i, way, prev, over: [a, b], wide: true };
                    best.set(k, prev);
                    if (i === over) (rings[way] ??= []).push(prev);
                }
            }
            // the lip of a hole whose bottom was not seen, and no way over it: from the lip it is seen
            if (lip && drop === 2 && to === null && !crossed) unseen++;
        }
        if (map.at(x, y - 1, z)?.brick || cell.kind === LOW) for (const [a, b] of SIDES) {
            // in a hole that the way in left in a wall, the rock behind fills no doorway: searches dug on from there, out of the stronghold
            if (holes && (holes.has(key(x, y, z)) || holes.has(key(x, y + 1, z)))) continue;
            if (rockAhead(map, x, y, z, a, b)) (cell.plugs ??= []).push(isDoorway(map, cell, { a, b }) || roomy(map.at(x + a, y + 1, z + b)) ? { a, b, doorway: true } : { a, b });
            for (const h of hiddenRooms(map, x, y, z, a, b)) hidden.set(key(h.x, h.y, h.z), h);
        }
        if (unseen || cell.plugs) edges.push(cell);
        cell.unseen = unseen;
    }
    return { best, edges, hidden: [...hidden.values()].filter(h => best.has(key(h.x, h.y, h.z))) };
}

/** Edges that lie together are one opening: groups of them, each with its nearest cell first. */
export function openings(edges) {
    const left = new Map(edges.map(e => [key(e.x, e.y, e.z), e])), groups = [];
    for (const edge of edges) {
        if (!left.delete(key(edge.x, edge.y, edge.z))) continue;
        const group = [edge];
        for (let i = 0; i < group.length; i++) for (let dx = -2; dx <= 2; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -2; dz <= 2; dz++) {
            const k = key(group[i].x + dx, group[i].y + dy, group[i].z + dz), other = left.get(k);
            if (other) { left.delete(k); group.push(other); }
        }
        groups.push(group.sort((a, b) => a.way - b.way));
    }
    return groups;
}

/** The way to a cell of walkable(), from its start on. */
export function wayTo(cell) {
    const way = [];
    for (let c = cell; c; c = c.prev) way.unshift(c);
    return way;
}

// The game makes the portal room from the sixth piece on from the staircase, mostly at the sixth to tenth, while the halls
// go on for twenty and more. In steps on foot that is about this far; a place nearer costs a step for each step, one
// further OUTSIDE steps: with one, the search followed a hall for 90 blocks while the room lay 11 blocks from the staircase.
const RING = { from: 40, to: 75 }, OUTSIDE = 2;
const offTheRing = (way, { from, to, outside = OUTSIDE }) => Math.max(0, from - way, outside * (way - to));

/** How many blocks of floor are missing from here to the stronghold's floor on the other side at height ny, 0 for no such hole. */
function holeAhead(map, x, y, z, a, b, ny) {
    for (let i = 1; i <= WIDEST + 1; i++) {
        const at = (h) => map.at(x + a * i, h, z + b * i), under = at(ny - 1);
        if (!roomy(at(ny)) || !roomy(at(ny + 1)) || i === 1 && !roomy(at(y + 1))) return 0;
        if (under?.brick && under.kind === FULL) return i - 1;
        if (under?.kind !== OPEN) return 0;
    }
    return 0;
}

/**
 * The doorways of iron bars that were seen: a way one wide and two high, bars at both sides of it and over it. The game puts such a one before
 * the portal room every time (41 of 41 saved ones), and before one in five of the other rooms. { x, y, z } is its floor cell, a, b the way through.
 */
export function barredDoors(map) {
    const bar = (x, y, z) => map.at(x, y, z)?.name === 'iron_bars', doors = [];
    for (const { x, y, z } of map.bars?.values() ?? []) for (const [a, b] of [[1, 0], [0, 1]]) {
        if (![0, 1].every(up => bar(x, y + up, z) && bar(x + 2 * a, y + up, z + 2 * b)) || !bar(x + a, y + 2, z + b) || bar(x, y - 1, z)) continue;
        if ([0, 1].some(up => { const c = map.at(x + a, y + up, z + b); return c && !passes(c); })) continue;
        doors.push({ x: x + a, y, z: z + b, a: b, b: a });
    }
    return doors;
}
/**
 * Whether bricks are over a cell, or may be: nothing but air and water up to the height of the highest rooms, or rock, is no roof. On top of the
 * stronghold there are bricks under the feet as well, and from there the search did not find back in.
 */
export function roofed(map, { x, y, z }) {
    for (let up = 2; up <= 11; up++) { const c = map.at(x, y + up, z); if (!c || c.brick) return true; if (c.kind === FULL) return false; }
    return false;
}
const NO_ROOF = 60; // steps that an opening without bricks over it costs more: out onto the roof, or into a cave. With the shaft it is worth half a minute
const OUT = 16; // steps that an opening in a cave may lie from the last cell of the stronghold on the way to it
const HIGH = 0; // steps that an opening 4 blocks or more over the way in costs more: not counted yet
export const AGAIN_AFTER = 600; // s of search after which what was given up is forgotten, and it begins again at the staircase

/** Whether a search that has gone on for so many seconds is to begin again: every ten minutes after it came in. */
export const dueAgain = (run, searched) => !!run.home && searched - (run.fresh ?? searched) >= AGAIN_AFTER;

/** How many steps at the end of the way to a cell lie outside the stronghold: Infinity when the way never was in it. */
function stepsOut(map, cell) {
    let n = 0;
    for (let c = cell; c; c = c.prev, n++) if (inside(map, c.x, c.y, c.z)) return n;
    return Infinity;
}

const THROUGH = 5; // blocks behind a doorway that have to be known before it is no question any more
/** Whether what lies behind a doorway was seen, to both sides: as deep as five blocks, or up to a wall. */
export function seenThrough(map, { x, y, z, a, b }) {
    return [1, -1].every(side => {
        for (let i = 1; i <= THROUGH; i++) { const c = map.at(x + side * a * i, y + 1, z + side * b * i); if (!c) return false; if (c.kind === FULL) return true; }
        return true;
    });
}

/** Whether a place that is gone to for what can be seen from there still has something unseen beside it. Where a wall is to be dug, always. */
export const stillOpen = (map, cell, { lip = false } = {}) => !!cell.dig || walkable(map, cell, { most: 1, lip }).edges.some(e => e.unseen);

/**
 * Where to go next: the opening that costs the least way. One further from the staircase than the bot is gets a little
 * less: the portal room is never among the first pieces. `given_up` holds the cells that were gone to for nothing.
 */
export function nextOpening(map, from, stairs, given_up = new Map(), bias = 0.5, home = null, { cut = [], signs = [], now = 0, ring = RING, barred = BARRED, no_roof = NO_ROOF, lip = false, caves = false, rock = true, high = HIGH, own: holes = true } = {}) {
    const { best, edges, hidden } = walkable(map, from, { lip, own: holes }), spent = (c) => given_up.get(key(c.x, c.y, c.z)) ?? 0;
    const near = (list, c, far) => list.filter(p => Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z) <= far);
    const cuts = (c) => Math.max(0, ...near(cut, c, 3).map(p => p.n));
    const own = edges.filter(e => spent(e) < 2 && cuts(e) < 2 * CUTS && inside(map, e.x, e.y, e.z));
    const out = (p) => Math.hypot(p.x - stairs.x, p.z - stairs.z), here = out(from);
    // how far it is on foot from the staircase: the portal room is neither among the first rooms nor often among the furthest
    const ways = home && walkable(map, home, { most: 9000, far: 900, lip, own: holes }).best;
    const cost = (cell) => cell.way - bias * (out(cell) - here) + (ways ? offTheRing(ways.get(key(cell.x, cell.y, cell.z))?.way ?? out(cell) * 1.5, ring) : 0) + (no_roof && !roofed(map, cell) ? no_roof : 0) + (high && home && cell.y >= home.y + 4 ? high : 0);
    const groups = openings(own.filter(e => e.unseen)).map(([cell]) => ({ cell, cost: cost(cell) }));
    for (const { a, b, ...at } of hidden) if (!spent(at) && cuts(at) < 2 * CUTS) { const cell = { ...best.get(key(at.x, at.y, at.z)), dig: [{ a, b }] }; groups.push({ cell, cost: cost(cell) }); }
    // through bars it may be the portal room itself, behind any other door or opening it never is
    if (barred) for (const door of barredDoors(map)) {
        const cell = [[0, 0], [door.a, door.b], [-door.a, -door.b]].map(([a, b]) => best.get(key(door.x + a, door.y, door.z + b))).filter(Boolean).sort((p, q) => p.way - q.way)[0];
        if (cell && !spent(cell) && cuts(cell) < 2 * CUTS && !seenThrough(map, door)) groups.push({ cell, cost: cost(cell) - barred });
    }
    const doorways = own.filter(e => e.plugs?.some(p => p.doorway)); // filled with rock behind: a room was meant to be there
    for (const [cell] of openings(doorways)) groups.push({ cell: { ...cell, dig: cell.plugs.filter(p => p.doorway) }, cost: cost(cell) + FILLED });
    const none = () => groups.every(g => near(cut, g.cell, 3).some(c => c.until > now));
    // no seen way is left in the stronghold: into a cave that cut it, a little way. Parts of it lie behind such caves, with their floor gone
    // (only for one that came in already: on the way down it is the shaft that leads on)
    if (caves && home && none()) {
        const out = edges.filter(e => e.unseen && spent(e) < 2 && cuts(e) < 2 * CUTS && !inside(map, e.x, e.y, e.z) && stepsOut(map, e) <= OUT);
        for (const [cell] of openings(out)) groups.push({ cell: { ...cell, cave: true }, cost: cost(cell) });
    }
    // through rock when nothing else is left: there is a lot of it, and mostly nothing behind
    if (rock && none()) for (const [cell] of openings(own.filter(e => e.plugs))) groups.push({ cell: { ...cell, dig: cell.plugs, rock: true }, cost: cost(cell) });
    for (const g of groups) {
        g.cost -= Math.max(0, ...near(signs, g.cell, 14).map(p => SIGN - 5 * Math.hypot(p.x - g.cell.x, p.y - g.cell.y, p.z - g.cell.z)));
        // a walk that was cut says nothing of the place: it is tried again, after a while and before it is dear to come back
        for (const c of near(cut, g.cell, 3)) { g.cost += 8 * c.n; if (c.until > now) g.waits = Math.max(g.waits ?? 0, c.until); }
    }
    return groups.sort((a, b) => (a.waits ?? 0) - (b.waits ?? 0) || a.cost - b.cost);
}

export const cellKey = key;

// ---- the frames ----

const FRAME = 'end_portal_frame';
const AHEAD = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };

/**
 * All twelve frames from those that were seen, or null while they leave it open. A frame looks to the middle of the
 * portal, two blocks off: one that looks along x gives the x of the middle, one that looks along z its z. Three in one row
 * give both, for the one between two others stands before the middle.
 * @param {{x: number, y: number, z: number, facing: string}[]} seen
 */
export function ringOf(seen) {
    let x = null, z = null;
    for (const f of seen) {
        const [a, b] = AHEAD[f.facing] ?? [0, 0];
        if (a) x = f.x + 2 * a;
        if (b) z = f.z + 2 * b;
    }
    const span = (k, row) => { const v = row.map(f => f[k]), low = Math.min(...v), high = Math.max(...v); return high - low === 2 ? low + 1 : null; };
    if (x === null && seen.length) x = span('x', seen);
    if (z === null && seen.length) z = span('z', seen);
    if (x === null || z === null || !seen.length) return null;
    const y = seen[0].y, ring = [];
    for (let i = -1; i <= 1; i++) ring.push(new Vec3(x + i, y, z - 2), new Vec3(x + i, y, z + 2), new Vec3(x - 2, y, z + i), new Vec3(x + 2, y, z + i));
    return ring;
}

/** The frames in view or seen before, with the way each looks. */
function framesSeen(bot) {
    return findSeenBlocks(bot, { matching: bot.registry.blocksByName[FRAME].id, maxDistance: 160, count: 12 })
        .map(p => ({ x: p.x, y: p.y, z: p.z, facing: bot.blockAt(p)?.getProperties?.().facing }));
}

/** All twelve frames of the portal, as far as what was seen tells: an empty list when it does not. */
export const knownFrames = (bot) => ringOf(framesSeen(bot)) ?? [];

// ---- the walk ----

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
export const feetOf = (bot) => { const p = bot.entity.position; return { x: Math.floor(p.x), y: Math.floor(p.y + 0.51), z: Math.floor(p.z) }; };
const flatTo = (bot, x, z) => Math.hypot(bot.entity.position.x - x - 0.5, bot.entity.position.z - z - 0.5);
const isAt = (bot, c) => flatTo(bot, c.x, c.z) < 0.8 && Math.abs(bot.entity.position.y - c.y) < 1.2;

/**
 * Where to go to see more of the ring when only a frame or two are in sight: the nearest to them that a walk leads to, four
 * places at most and never two side by side. They may be seen through a gap from where no way leads.
 */
export function nearerPlace(cells, frame, been) {
    const far = (c) => Math.hypot(c.x - frame.x, c.y - frame.y, c.z - frame.z);
    if (been.length >= 4) return null;
    return cells.filter(c => far(c) > 1.5 && been.every(b => Math.hypot(b.x - c.x, b.y - c.y, b.z - c.z) > 3)).sort((a, b) => far(a) - far(b))[0] ?? null;
}

async function look(bot, times = 2) {
    for (let i = 0; i < times; i++) { await wait(120); lookAround(bot); }
}

/** A walk over cells that were seen, nothing dug or placed. */
/**
 * The goal of the pathfinder for a cell of walkable(). On a stair or a slab the bot stands in the cell of that block here, and
 * for the pathfinder in the one over it: the goal was a solid block then, and a walk that ended on a stair never began.
 */
export const goalAt = (bot, { x, y, z }) => new pf.goals.GoalBlock(x, bot.blockAt(new Vec3(x, y, z))?.boundingBox === 'block' ? y + 1 : y, z);

async function walkSeen(bot, to, ms, enough = () => false, extra = null) {
    const moves = new pf.Movements(bot);
    moves.canDig = false; moves.allow1by1towers = false; moves.scafoldingBlocks = []; moves.allowParkour = false;
    moves.exclusionAreasStep = [...(moves.exclusionAreasStep ?? []), (block) => block?.position && !isKnown(bot, block.position) ? 100 : 0];
    if (extra) moves.exclusionAreasStep.push((block) => { const p = block?.position; return p ? Math.min(100, extra(p.x, p.y, p.z)) : 0; });
    bot.pathfinder.setMovements(moves);
    let timer, poll;
    try {
        await Promise.race([bot.pathfinder.goto(goalAt(bot, to)), new Promise((_, no) => {
            timer = setTimeout(() => no(new Error('too long')), ms);
            poll = setInterval(() => { if (bot.interrupt_code || enough()) no(new Error('stopped')); }, 200);
        })]);
        return true;
    } catch (err) {
        bot.pathfinder.setGoal(null);
        return isAt(bot, to);
    } finally { clearTimeout(timer); clearInterval(poll); }
}

/** Breaks what fills a cell. Counts it, and says whether the cell is free now. */
async function open(bot, map, run, x, y, z) {
    const cell = map.at(x, y, z);
    if (!cell || cell.kind === OPEN || cell.kind === LOW || cell.kind === WET) return true;
    if (cell.name === FRAME || cell.name === 'bedrock' || cell.kind === BAD) return false;
    if (/^infested/.test(cell.name)) run.let_out = Date.now();
    await breakBlockAt(bot, x, y, z);
    map.forget(x, y, z);
    cell.kind === SHUT ? run.doors++ : run.dug++;
    await wait(50);
    const now = map.at(x, y, z);
    return !now || now.kind !== FULL && now.kind !== SHUT;
}

/** Puts a block where the floor is missing, from the cell before it: from the middle of that, or its edge, where the side to click is in sight. */
async function putFloor(bot, map, pos) {
    const there = () => bot.blockAt(pos)?.boundingBox === 'block';
    const block = blockFor(bot, false) ?? blockFor(bot, true);
    if (!block || there()) return there();
    let put = await placeAt(bot, pos, block);
    if (!put) { // over the edge, held back from falling as a player does it
        await bot.lookAt(pos.offset(0.5, 1, 0.5), true);
        bot.setControlState('sneak', true);
        bot.setControlState('forward', true);
        try { for (let i = 0; i < 12 && !put && !bot.interrupt_code; i++) { await wait(100); put = await placeAt(bot, pos, block); } }
        finally { bot.setControlState('forward', false); bot.setControlState('sneak', false); }
    }
    map.forget(pos.x, pos.y, pos.z);
    await look(bot, 1);
    console.log(`Portal room search, the floor is missing at ${pos.x}, ${pos.y}, ${pos.z}: ${put ? 'put a block there' : 'could not put a block there'}`);
    return put;
}

/** Walks a way of walkable(), and breaks the doors and webs in it. False when it did not get to its end. */
const PIECE = 24; // steps that are walked in one go, when nothing is in the way: at the end of each the bot comes to a stand

/** `over()` ends the walk early, as if it had come there. */
export async function follow(bot, map, run, way, { extra = null, arrive = false, over = () => false } = {}) {
    const before = arrive ? 0 : framesSeen(bot).length; // a frame known already, and not how the ring lies, ends no walk
    const enough = () => !arrive && (framesSeen(bot).length > before || over());
    for (let i = 1; i < way.length; i++) {
        if (bot.interrupt_code) return false;
        // as far as nothing is in the way, in pieces: the search of the pathfinder stays small, and the bot looks about
        let last = i - 1;
        for (let j = i; j < way.length && j < i + PIECE; j++) {
            const { x, y, z } = way[j], prev = way[j - 1];
            if (map.at(x, y, z)?.kind === SHUT || map.at(x, y + 1, z)?.kind === SHUT || Math.abs(y - prev.y) > 1 || way[j].wide) break;
            last = j;
        }
        if (last >= i) {
            const to = way[last];
            if (!isAt(bot, to) && !await walkSeen(bot, to, 4000 + 600 * (last - i + 1), enough, extra) && !enough()) {
                if (extra) return false; // no way of its own beside lava
                await goToGoal(bot, goalAt(bot, to)).catch(() => {});
                if (!isAt(bot, to)) return false;
            }
            i = last;
            if (enough()) return true;
            continue;
        }
        const { x, y, z } = way[i];
        for (const h of [1, 0]) if (!await open(bot, map, run, x, y + h, z)) return false;
        if (way[i].wide && !await putFloor(bot, map, new Vec3(x, y - 1, z))) return false;
        if (!isAt(bot, way[i]) && !await walkSeen(bot, way[i], 3000, undefined, extra)) {
            if (extra) return false;
            await goToGoal(bot, goalAt(bot, way[i])).catch(() => {}); // up or down more than a step
            if (!isAt(bot, way[i])) return false;
        }
    }
    return true;
}

/** Digs on from a cell where the way is shut, until something opens behind. */
async function digThrough(bot, map, run, cell) {
    const known = () => walkable(map, feetOf(bot)).best.size;
    let whole = true; // whether every block that was to go went
    for (const plug of cell.dig) {
        const before = known();
        for (const c of digPlan(cell, plug)) {
            if (bot.interrupt_code) return false;
            const kind = map.at(c.x, c.y, c.z)?.kind;
            if (kind !== FULL && kind !== SHUT) continue;
            if (!await open(bot, map, run, c.x, c.y, c.z)) { whole = false; break; }
        }
        await look(bot, 2);
        if (known() > before + 4) return true;
    }
    return whole;
}

// ---- down to it ----

const PLACES = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1], [-1, 0], [1, 0], [0, 1]]; // about the middle of the staircase

/**
 * The first free place of the first staircase's lowest floor that a way leads to: where one stands who came down its
 * stairs. The counts of saved strongholds begin there with nothing dug, and find the room more often than from the shaft.
 * @param {Map} best the cells of walkable() from where the bot is
 * @param {number} level the height to stand at on its floor
 */
export function firstPlace(map, stairs, level, best) {
    for (let y = level; y < level + STAIR_HIGH - 2; y++) for (const [dx, dz] of PLACES) {
        const cell = best.get(key(stairs.x + dx, y, stairs.z + dz));
        if (cell && stands(map, cell.x, cell.y, cell.z) && roomy(map.at(cell.x, cell.y, cell.z))) return cell;
    }
    return null;
}

/**
 * After the shaft: onto that place, its own holes within reach shut again, and the search begins with what is seen from
 * there. False when no way leads to such a place: it goes on from where it is then, as before.
 */
async function beginAtFloor(bot, map, run, stairs) {
    const from = feetOf(bot), level = heightsIn(run.bricks, run.from_above)[0];
    const place = firstPlace(map, stairs, level, walkable(map, from).best);
    if (!place) { console.log(`Portal room search, no free place on the staircase's floor at y ${level} from ${Object.values(from).join(', ')}: it begins where it stands`); return false; }
    const way = wayTo(place);
    if (way.length > 1 && !await follow(bot, map, run, way, { arrive: true })) return false;
    const on = new Set(way.flatMap(c => [key(c.x, c.y, c.z), key(c.x, c.y + 1, c.z)])), eye = bot.entity.position.offset(0, 1.6, 0);
    const holes = map.dug.filter(d => map.own.has(key(d.x, d.y, d.z)) && !on.has(key(d.x, d.y, d.z)) && eye.distanceTo(new Vec3(d.x + 0.5, d.y + 0.5, d.z + 0.5)) <= 4).map(d => new Vec3(d.x, d.y, d.z));
    if (holes.length) await closeUp(bot, holes).catch(() => {});
    for (const h of holes) map.forget(h.x, h.y, h.z);
    map.anew();
    await wait(1100); // the sight's clock goes by whole seconds
    await look(bot, 2);
    console.log(`Portal room search, on the staircase's floor at ${place.x}, ${place.y}, ${place.z}: ${holes.length} of ${map.own.size} holes of its own shut, and it begins with what is seen from here`);
    return !bot.interrupt_code;
}

/** Whether the bot stands in the stronghold: room to walk between bricks, and an open way on. On its roof, in the shaft or in a cave, there is not. */
export function isInside(bot, map, stairs) {
    const at = feetOf(bot);
    const walled = SIDES.some(([a, b]) => [1, 2, 3, 4].some(i => map.at(at.x + a * i, at.y + 1, at.z + b * i)?.brick));
    return walled && inside(map, at.x, at.y, at.z) && walkable(map, at, { most: 40 }).best.size >= 6 && nextOpening(map, at, stairs, new Map(), 0.5, null, { own: false }).some(n => !n.cell.dig && !n.cell.cave);
}

const isWater = (bot, y) => [0, 1].some(up => bot.blockAt(bot.entity.position.offset(0, y + up, 0))?.name === 'water');

/** The top of a column as far as it was seen, within a dozen blocks of the bot's height: { y, kind } of its first cell that is not open. */
function topOf(bot, map, x, z) {
    const from = Math.floor(bot.entity.position.y);
    for (let y = from + 12; y > from - 12; y--) { const cell = map.at(x, y, z); if (cell && cell.kind !== OPEN) return { y, kind: cell.kind, name: cell.name }; }
    return null;
}

/** The nearest dry ground to the staircase that was seen, not beside water, or null. */
function landNear(bot, map, stairs) {
    for (let r = 3; r <= 140; r += r < 45 ? 3 : 5) {
        const steps = r < 45 ? 24 : 72;
        for (let i = 0; i < steps; i++) {
            const x = Math.round(stairs.x + r * Math.cos(i * 2 * Math.PI / steps)), z = Math.round(stairs.z + r * Math.sin(i * 2 * Math.PI / steps)), top = topOf(bot, map, x, z);
            if (top?.kind === FULL && !/leaves|_log|ice$/.test(top.name) && SIDES.every(([a, b]) => topOf(bot, map, x + a, z + b)?.kind !== WET)) return { x, y: top.y + 1, z };
        }
    }
    return null;
}

/** The staircase lies under water: from the nearest dry ground by a tunnel to below the bottom of it. False when none is in sight. */
async function underWater(bot, map, stairs) {
    const run = bot.portal_search;
    let dry = landNear(bot, map, stairs);
    const far = 70 * Math.min(3, 1 + (run.rounds ?? 0));
    // out at sea, no land in sight: swim out and look, another way each time
    while (!dry && (run.swims ??= 0) < SWIMS.length && !bot.interrupt_code) {
        const [a, b] = SWIMS[run.swims++];
        console.log(`Portal room search, no land in sight from ${Object.values(feetOf(bot)).join(', ')}: swimming to ${stairs.x + far * a}, ${stairs.z + far * b} to look`);
        const sea = { x: stairs.x + far * a, z: stairs.z + far * b };
        await walkWithin(bot, () => flatTo(bot, sea.x, sea.z), () => goToGoal(bot, new pf.goals.GoalNearXZ(sea.x, sea.z, 4)), { ms: 90000, stall: 25000 });
        await look(bot, 3);
        dry = landNear(bot, map, stairs);
    }
    if (!dry) return false;
    console.log(`Portal room search, from dry land at ${dry.x}, ${dry.y}, ${dry.z}`);
    await walkWithin(bot, () => flatTo(bot, dry.x, dry.z), () => goToGoal(bot, new pf.goals.GoalNear(dry.x, dry.y, dry.z, 1)), { ms: 90000, stall: 25000, gain: 4 });
    if (bot.interrupt_code || isWater(bot, 0)) return false;
    let floor = null;
    for (let y = dry.y; y > dry.y - 45 && floor === null; y--) if (map.at(stairs.x, y, stairs.z)?.kind === FULL) floor = y;
    return await digTunnel(bot, stairs.x, (floor ?? dry.y - 25) - 6, stairs.z, false, 240);
}

/** In a shaft that came through a cave, or from the open: a block over the head, before what lives there comes after the bot. */
async function closeAbove(bot, map) {
    const { x, y, z } = feetOf(bot), over = map.at(x, y + 2, z);
    if (over?.kind !== OPEN || SIDES.some(([a, b]) => [0, 1, 2].some(up => map.at(x + a, y + up, z + b)?.kind !== FULL))) return; // closed round the bot, and round the block
    if (!SIDES.some(([a, b]) => [3, 4, 5].some(up => map.at(x, y + up, z)?.kind === OPEN && map.at(x + a, y + up, z + b)?.kind === OPEN))) return;
    const block = bot.inventory.items().find(i => isBuildingBlock(i.name) && i.name !== 'obsidian');
    if (block) await placeAt(bot, new Vec3(x, y + 2, z), block.name).catch(() => {});
}

/** In a shaft that is closed all round: what comes next may be a cave with something in it, so not on with half the health. */
async function restInShaft(bot, map, tend) {
    const { x, y, z } = feetOf(bot);
    if (bot.health >= REST_TO || SIDES.some(([a, b]) => [0, 1].some(up => map.at(x + a, y + up, z + b)?.kind !== FULL))) return;
    await tend();
    for (const start = Date.now(); bot.health < REST_TO && bot.food >= 18 && Date.now() - start < 30000 && !bot.interrupt_code;) await wait(250);
}
const REST_TO = 16;

// what a player puts round itself, and a stronghold is hardly built of
const OWN = /^(cobblestone|cobbled_deepslate|netherrack|dirt|blackstone|end_stone|.*_planks)$/;

/**
 * Shut in by blocks of its own, as the reflexes close it in when it is badly hurt: which side to open. The one with the
 * fewest blocks to dig, with ground to stand on and no lava or water behind it as far as was seen; null when it is not
 * shut in, or by nothing of its own.
 * @returns {{dig: {x: number, y: number, z: number}[], to: {x: number, y: number, z: number}} | null}
 */
export function wayOutOfCell(map, at, cost = () => 0, { most = 2 } = {}) {
    if (walkable(map, at, { most: 40 }).best.size > most) return null;
    let best = null;
    for (const [a, b] of SIDES) for (const up of [0, 1]) {
        const x = at.x + a, y = at.y + up, z = at.z + b, dig = [];
        if (up && !roomy(map.at(at.x, at.y + 2, at.z))) continue; // no room to step up
        let free = true;
        for (const h of [1, 0]) {
            const cell = map.at(x, y + h, z);
            if (cell && OWN.test(cell.name)) dig.push({ x, y: y + h, z });
            else if (cell && !passes(cell)) free = false;
        }
        if (!free || !dig.length || map.at(x, y - 1, z)?.kind === OPEN) continue;
        const danger = SIDES.some(([c, d]) => [0, 1].some(h => [WET, BAD].includes(map.at(x + c, y + h, z + d)?.kind)));
        const price = dig.length + up + (danger ? 20 : 0) + Math.min(50, cost(x, y, z));
        if (!best || price < best.price) best = { dig, to: { x, y, z }, price };
    }
    return best;
}

/** Out of a cell of its own, when it has health again. True when a side is open. */
export async function leaveOwnCell(bot, map, cost) {
    await look(bot, 1);
    const first = wayOutOfCell(map, feetOf(bot), cost);
    if (!first) return false;
    for (const start = Date.now(); bot.health < REST_TO && bot.food >= 18 && Date.now() - start < 30000 && !bot.interrupt_code;) await wait(250);
    const way = wayOutOfCell(map, feetOf(bot), cost);
    if (!way || bot.interrupt_code) return false;
    for (const { x, y, z } of way.dig) {
        await breakBlockAt(bot, x, y, z).catch(() => {});
        map.forget(x, y, z);
        if (bot.interrupt_code) return false;
    }
    await look(bot, 2);
    const open = way.dig.every(({ x, y, z }) => bot.blockAt(new Vec3(x, y, z))?.boundingBox !== 'block');
    console.log(`Portal room search, shut in by blocks of my own at ${Object.values(feetOf(bot)).join(', ')}, health ${Math.round(bot.health)}: ${open ? 'opened' : 'could not open'} the side to ${way.to.x}, ${way.to.y}, ${way.to.z}`);
    return open;
}

const SWIMS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const SIDE_SHAFTS = 6; // shafts beside water before it says that it can not go on

/**
 * The next place for a shaft beside water: 5 blocks or more from the staircase and 3 from all water seen, not where one was
 * begun already. The nearer to the staircase and the further from the water the better. Null when there is none.
 */
export function besideWater(stairs, wet, used) {
    let best = null;
    for (const r of [5, 8, 11, 14]) for (let i = 0; i < 8; i++) {
        const x = stairs.x + Math.round(r * Math.cos(i * Math.PI / 4)), z = stairs.z + Math.round(r * Math.sin(i * Math.PI / 4));
        const off = Math.min(12, ...wet.map(w => Math.hypot(w.x - x, w.z - z)));
        if (off < 3 || used.some(u => Math.hypot(u.x - x, u.z - z) < 4)) continue;
        const cost = r - 1.5 * off;
        if (!best || cost < best.cost) best = { x, z, cost };
    }
    return best && { x: best.x, z: best.z };
}

/** The water that was seen about the bot and the staircase. */
function waterAbout(bot, map, stairs) {
    const at = feetOf(bot), wet = [];
    for (let dx = -16; dx <= 16; dx++) for (let dz = -16; dz <= 16; dz++) for (let dy = 3; dy >= -14; dy--) {
        const cell = map.at(stairs.x + dx, at.y + dy, stairs.z + dz);
        if (cell?.kind === WET) wet.push({ x: stairs.x + dx, y: at.y + dy, z: stairs.z + dz });
    }
    return wet;
}

/** Stops the water that runs in at the bot with blocks, and waits until it has run off. True when the bot stands dry. */
async function stopWater(bot, map) {
    if (isWater(bot, 0)) await swimToSurface(bot);
    const { x, y, z } = feetOf(bot), wet = [];
    for (const up of [0, 1, 2, -1]) for (const [a, b] of [...SIDES, [0, 0]]) {
        if (!a && !b && up !== 2) continue;
        const pos = new Vec3(x + a, y + up, z + b);
        if (bot.blockAt(pos)?.name === 'water') wet.push(pos);
    }
    if (wet.length) await closeUp(bot, wet);
    for (let i = 0; i < 15 && isWater(bot, 0) && !bot.interrupt_code; i++) await wait(200);
    return !isWater(bot, 0) || await climbOut(bot, map);
}

/**
 * In a hole full of water with rock all round, where no water runs off: over its edge. From the top of the water a cell to
 * the side, two high, that is dug free where it must be, and has a floor. The side without water or lava behind it.
 * @returns {{up: {x: number, y: number, z: number}[], dig: {x: number, y: number, z: number}[], to: {x: number, y: number, z: number}} | null}
 */
export function edgeOfHole(map, at) {
    const up = []; // what the bot put over its own head
    let top = at.y;
    while (top < at.y + 24) {
        const over = map.at(at.x, top + 1, at.z);
        if (over && OWN.test(over.name)) up.push({ x: at.x, y: top + 1, z: at.z });
        else if (over?.kind !== WET) break;
        top++;
    }
    let best = null;
    for (const [a, b] of SIDES) for (const y of [top + 1, top]) { // on the level of the water's top, or a step over it
        const x = at.x + a, z = at.z + b, cells = [{ x, y: y + 1, z }, { x, y, z }], dig = cells.filter(c => map.at(c.x, c.y, c.z)?.kind === FULL);
        const wet = [[0, 0, 0], [0, 1, 0], [a, 0, b], [a, 1, b], [b, 0, a], [b, 1, a], [-b, 0, -a], [-b, 1, -a]].some(([i, j, k]) => [WET, BAD].includes(map.at(x + i, y + j, z + k)?.kind));
        if (wet || dig.some(c => map.at(c.x, c.y, c.z).name === 'bedrock') || map.at(x, y - 1, z)?.kind === OPEN) continue;
        const cost = dig.length + (y === top ? 0.5 : 0);
        if (!best || cost < best.cost) best = { up, dig, to: { x, y, z }, cost };
    }
    return best;
}

async function climbOut(bot, map) {
    await look(bot, 1);
    const from = feetOf(bot), way = edgeOfHole(map, from);
    if (!way) return false;
    bot.setControlState('jump', true); // up to the top of the water, and held there while it digs
    try {
        for (const { x, y, z } of [...way.up, ...way.dig]) {
            for (let i = 0; i < 25 && bot.entity.position.y + 1.6 < y - 3 && !bot.interrupt_code; i++) await wait(200);
            if (bot.interrupt_code) return false;
            const block = bot.blockAt(new Vec3(x, y, z));
            if (block?.boundingBox === 'block') { await bot.tool.equipForBlock(block).catch(() => {}); await bot.dig(block, true).catch(() => {}); }
            map.forget(x, y, z);
        }
        const to = new Vec3(way.to.x + 0.5, way.to.y, way.to.z + 0.5);
        const over = () => flatTo(bot, way.to.x, way.to.z) < 0.35 && bot.entity.position.y > way.to.y - 0.1; // wholly on it, not half over the water
        for (let i = 0; i < 80 && !over() && !bot.interrupt_code; i++) {
            await bot.lookAt(to.offset(0, 1.6, 0), true);
            bot.setControlState('forward', bot.entity.position.y > way.to.y - 1.2);
            await wait(100);
        }
        bot.setControlState('jump', false);
        await wait(300);
    } finally { bot.setControlState('forward', false); bot.setControlState('jump', false); }
    await look(bot, 1);
    const dry = !isWater(bot, 0);
    console.log(`Portal room search, ${dry ? 'out of' : 'did not get out of'} a hole with water at ${Object.values(from).join(', ')}: now at ${Object.values(feetOf(bot)).join(', ')}`);
    return dry;
}

/**
 * Water in the way of the shaft: another shaft some blocks to the side, a new side each time. It goes down there to well
 * under the water, and from there back under the staircase. False when that was done often enough.
 */
const KEEP_BLOCKS = 40; // no more go into the way behind the bot than leaves it so many

/** The cells to shut behind a step from one cell of a tunnel or stair to the next: up to the height of the head. */
export const holeBehind = (from, to) => [0, 1, 2].map(up => new Vec3(from.x, to.y + up, from.z));

/** Whether the way behind is to be shut now: after every second step while there are blocks, and at once with a creeper near. */
export function shutsNow(bot, steps) {
    if (Object.values(bot.entities ?? {}).some(e => e?.name === 'creeper' && e.position?.distanceTo(bot.entity.position) <= 7 && knowsMob(bot, e))) return true;
    return steps % 2 === 0 && bot.inventory.items().filter(i => isBuildingBlock(i.name) && i.name !== 'obsidian').reduce((sum, i) => sum + i.count, 0) > KEEP_BLOCKS;
}

const CREEPER_WAIT = 20000; // ms in a closed cell for a creeper outside to go; it forgets a bot that it does not see
const MOB_BY = 8;

/** The nearest creeper within so many blocks that the bot knows of, or null. */
export function creeperBy(bot, within = MOB_BY) {
    return Object.values(bot.entities ?? {}).filter(e => e?.name === 'creeper' && e.isValid !== false && e.position?.distanceTo(bot.entity.position) <= within && knowsMob(bot, e))
        .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0] ?? null;
}

/** Whether a mob within 8 blocks that the bot knows of has a way to it, or a shot at it: the bot is in the open then. Silverfish have their own answer. */
export function mobHasWay(bot, about = threats(bot, MOB_BY)) {
    return [...about.reach, ...about.shoot].some(e => e.name !== 'silverfish' && mc.isHostile(e) && knowsMob(bot, e));
}

/**
 * With a creeper near, before a way goes on: shut in until it is gone, 20 s at most, and where no cell can be closed the
 * shield up and turned to it until it has blown up or gone. True when it may go on in the open, false when only shut in.
 */
export async function creeperFirst(bot) {
    let creeper = creeperBy(bot);
    if (!creeper) return true;
    const waited = bot.creeper_waited; // not again and again for the same one: a tunnel closed on every side goes on beside it
    if (waited?.id === creeper.id && Date.now() - waited.at < 60000) return false;
    const start = Date.now(), shield = /shield/.test(bot.inventory.slots?.[45]?.name ?? '');
    console.log(`Portal room search, a creeper ${creeper.position.distanceTo(bot.entity.position).toFixed(1)} blocks off: first that`);
    bot.pathfinder?.setGoal?.(null);
    let up = false;
    try {
        while ((creeper = creeperBy(bot)) && Date.now() - start < CREEPER_WAIT && !bot.interrupt_code && bot.health > 0) {
            // (always a pause in each round: wallIn may say closed at once, and without one the whole program stood still)
            const shut = mobHasWay(bot) && !up && await wallIn(bot, { max_ms: 4000 });
            if (!shut && mobHasWay(bot) && shield) {
                await Promise.race([bot.lookAt(creeper.position.offset(0, 1.2, 0), true), wait(100)]);
                if (!up) { bot.activateItem(true); up = true; }
            }
            await wait(200);
        }
    } finally { if (up) bot.deactivateItem(); }
    creeper = creeperBy(bot);
    bot.creeper_waited = creeper ? { id: creeper.id, at: Date.now() } : null;
    console.log(`Portal room search, after ${Math.round((Date.now() - start) / 1000)} s ${creeper ? `it is still there: on in a tunnel closed on every side` : 'it is gone'}`);
    return !creeper;
}

/** Whether bricks of the stronghold were seen about a cell or up to three blocks under it. */
function bricksAbout(map, { x, y, z }) {
    for (let dy = -3; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) if (map.at(x + dx, y + dy, z + dz)?.brick) return true;
    return false;
}

/**
 * A tunnel to a point on the way down. It is shut behind the bot: a creeper came down an open one and blew the bot up. And
 * where it comes out in the open with a mob near, it goes on closed on every side: another went down a stair through the air
 * of a cave with the creeper behind it.
 */
async function digSafe(bot, map, x, y, z, seconds, open = () => digTunnel(bot, x, y, z, false, seconds)) {
    let mob = !await creeperFirst(bot) || mobHasWay(bot), looked = 0;
    if (bot.interrupt_code) return false;
    if (!mob) {
        bot.shut_behind = (from, to, steps) => shutsNow(bot, steps) ? () => closeUp(bot, holeBehind(from, to)) : null;
        bot.dig_stop = () => {
            if (!mob && Date.now() - looked > 250) { looked = Date.now(); mob = !!creeperBy(bot) || mobHasWay(bot); }
            return mob ? 'a mob near' : null;
        };
        let there;
        try { there = await open(); } finally { bot.shut_behind = bot.dig_stop = null; }
        if (!mob || bot.interrupt_code) return there;
        await creeperFirst(bot);
        if (bot.interrupt_code) return false;
    }
    console.log(`Portal room search, a mob near at ${Object.values(feetOf(bot)).join(', ')}: closed on every side to ${x}, ${y}, ${z}`);
    const there = await digTunnel(bot, x, y, z, true, 60);
    await look(bot, 1);
    if (bricksAbout(map, feetOf(bot))) await leaveOwnCell(bot, map); // it came to the stronghold, and may have walled itself in
    return there;
}

/** A lid over the head in a shaft with rock all round: one is enough for all that is above. */
async function lidOver(bot, map) {
    const { x, y, z } = feetOf(bot);
    if (map.at(x, y + 2, z)?.kind !== OPEN || SIDES.some(([a, b]) => [0, 1].some(up => map.at(x + a, y + up, z + b)?.kind === OPEN))) return;
    await closeUp(bot, [new Vec3(x, y + 2, z)]);
    map.forget(x, y + 2, z);
}

async function shaftBeside(bot, map, stairs) {
    const run = bot.portal_search, sides = run.sides ??= [];
    await stopWater(bot, map);
    if (bot.interrupt_code) return true;
    await look(bot, 1);
    const wet = waterAbout(bot, map, stairs), y = Math.floor(bot.entity.position.y);
    const side = sides.filter(s => !s.failed).length < SIDE_SHAFTS ? besideWater(stairs, wet, sides) : null;
    if (!side) { run.side = null; return false; }
    sides.push(side); // before it is begun: when something ends it, the next go takes another side
    const low = wet.length ? wet.reduce((a, b) => b.y < a.y ? b : a) : { ...feetOf(bot), y: y - 2 };
    run.side = { ...side, below: Math.min(y, low.y) - (map.at(low.x, low.y - 1, low.z) ? 3 : 7) };
    const from = bot.entity.position.clone();
    console.log(`Portal room search, water in the way at y ${y}: shaft ${sides.filter(s => !s.failed).length} of ${SIDE_SHAFTS} to the side, at ${side.x}, ${side.z}, down to y ${run.side.below}`);
    const there = await digSafe(bot, map, side.x, Math.max(run.side.below, y - 5), side.z, 60).catch(() => false);
    side.failed = !there && !bot.interrupt_code && bot.entity.position.distanceTo(from) < 3; // it never got away: no shaft
    if (!there && !bot.interrupt_code) console.log(`Portal room search, did not get to the side at ${side.x}, ${side.z}: at ${Object.values(feetOf(bot)).join(', ')}`);
    return true;
}

/**
 * To the first staircase: over its middle, and straight down until bricks are about the bot. Nothing else of the
 * stronghold lies over it, and its middle is a pillar of bricks. When the bot came in below it, up again the same way.
 */
export const LIDS = 2; // caves on the whole way down that are left closed and passed at the side: about 45 s and 80 uses of a pickaxe each
// The first staircase is 11 blocks high. A shaft beside it that goes no deeper than this at a time comes back to its place
// before it can have passed it: one that went 17 down at the side came out under the stronghold and never saw it
export const ASIDE = 9;
const DEEPEST = -45; // to stand at with no brick seen: the lowest of 97 staircases had its floor at -47, and so its top at -37
const PICKS_LEFT = 60; // uses of all pickaxes together, kept to get out again
const ENEMY_BY = 16;

/** Whether an enemy within 16 blocks is known, seen or heard. Silverfish have their own answer. */
export const enemyBy = (bot) => Object.values(bot.entities ?? {}).some(e => e !== bot.entity && e?.position && e.name !== 'silverfish' && e.isValid !== false
    && mc.isHostile(e) && e.position.distanceTo(bot.entity.position) <= ENEMY_BY && knowsMob(bot, e));

/** With an enemy near and a cave to go through: shut in until nobody is near, 20 s at most. True when nobody is. */
export async function nobodyNear(bot, max_ms = CREEPER_WAIT) {
    if (!enemyBy(bot)) return true;
    const start = Date.now();
    bot.pathfinder?.setGoal?.(null);
    while (enemyBy(bot) && Date.now() - start < max_ms && !bot.interrupt_code && bot.health > 0) {
        if (mobHasWay(bot)) await wallIn(bot, { max_ms: 4000 });
        await wait(200);
    }
    console.log(`Portal room search, enemies near a cave: waited ${Math.round((Date.now() - start) / 1000)} s, ${enemyBy(bot) ? 'they are still there' : 'nobody is left'}`);
    return !enemyBy(bot);
}

/** What to do where the shaft hangs over a cave: 'aside' for the first two of the whole way, counted over all commands, then 'through'. */
export const overCave = (run, bricks) => !bricks && !run.side && (run.lids ?? 0) < LIDS ? 'aside' : 'through';

/**
 * Past a cave under the shaft: 8 to 12 blocks aside through the rock over it, down beside it no deeper than the staircase is
 * high, and back to its place. True when it is there again, deeper than before.
 */
async function pastCave(bot, map, run, x, z) {
    const y = Math.floor(bot.entity.position.y), side = besideWater({ x, z }, [{ x, y, z }], run.sides ??= []);
    run.lids = (run.lids ?? 0) + 1; // before it is begun: a command that is cut does not get it again
    if (!side) return false;
    run.sides.push({ ...side, failed: true }); // no shaft beside water: those have their own count
    console.log(`Portal room search, the shaft hangs over a cave at y ${y}: left closed, past it at ${side.x}, ${side.z}, ${run.lids} of ${LIDS}`);
    const tunnel = async (tx, ty, tz) => {
        await digTunnel(bot, tx, ty, tz, true, 60).catch(() => false);
        await look(bot, 1);
        if (bricksAbout(map, feetOf(bot))) await leaveOwnCell(bot, map);
        return flatTo(bot, tx, tz) < 1 && !bot.interrupt_code;
    };
    if (!await tunnel(side.x, y, side.z)) return false;
    while (Math.floor(bot.entity.position.y) > y - ASIDE && !bot.interrupt_code) {
        if (!await creeperFirst(bot) && mobHasWay(bot) || !await onFirmGround(bot) || !await digDown(bot, 1)) break;
        await lidOver(bot, map);
    }
    const low = Math.floor(bot.entity.position.y);
    return low < y && await tunnel(x, low, z);
}

const STAIR_HIGH = 11; // the first staircase, floor and roof with it
const AXIS = 4; // blocks to each side of its middle in which bricks are its own
const TRIES_IN = 6; // ways into bricks that were seen, before it says that it can not get in

/**
 * Keeps from what height to what height bricks were seen about the middle of the first staircase, in run.bricks, from call to call.
 * One dug through them behind its own walls, saw no room, and went on down to the bottom of the world: so what it dug out counts, too.
 * A few bricks of its own in a wall far off do not count: the staircase is no higher than it is.
 */
export function noteBricks(map, stairs, at, run) {
    let low = Infinity, high = -Infinity, n = 0;
    for (let y = at.y - 14; y <= at.y + 14; y++) for (let dx = -AXIS; dx <= AXIS; dx++) for (let dz = -AXIS; dz <= AXIS; dz++) {
        if (!map.at(stairs.x + dx, y, stairs.z + dz)?.brick) continue;
        n++; low = Math.min(low, y); high = Math.max(high, y);
    }
    const dug = (map.dug ?? []).filter(d => Math.abs(d.x - stairs.x) <= AXIS && Math.abs(d.z - stairs.z) <= AXIS && Math.abs(d.y - at.y) <= 14);
    for (const { y } of dug) { n += 2; low = Math.min(low, y); high = Math.max(high, y); }
    const old = run.bricks;
    if (!old && n >= 4) run.bricks = { low: Math.max(low, high - STAIR_HIGH), high };
    else if (old && n) {
        if (Math.max(high, old.high) - old.low <= STAIR_HIGH) old.high = Math.max(high, old.high);
        if (old.high - Math.min(low, old.low) <= STAIR_HIGH) old.low = Math.min(low, old.low);
    }
    return run.bricks ?? null;
}

/** How deep the way down may go: not past the staircase, once bricks of it were seen. */
export const deepest = (lowest, bricks) => bricks ? Math.max(lowest, bricks.high - STAIR_HIGH) : lowest;

/** The first ground under the sky in a column, by what is loaded: leaves, trunks and water are none. */
export function groundOver(bot, x, z) {
    for (let y = 200; y > -60; y--) {
        const block = bot.blockAt(new Vec3(x, y, z), false);
        if (block?.boundingBox === 'block' && !/leaves|_log$|_wood$|ice$/.test(block.name)) return y + 1;
    }
    return 64;
}

/** Up from below: only for one that came in below the staircase, and never higher than the ground over it. */
export const goesUp = (y, ground, top) => top < ground - 12 && y + 6 <= ground - 2;

/** The nearest place to stand between its bricks that was seen and not tried, or null. */
function placeInside(map, stairs, at, { low, high }, tried) {
    let best = null;
    for (let y = low; y <= high; y++) for (let dx = -6; dx <= 6; dx++) for (let dz = -6; dz <= 6; dz++) {
        const x = stairs.x + dx, z = stairs.z + dz;
        if (!stands(map, x, y, z) || !inside(map, x, y, z) || tried.some(t => Math.abs(t.x - x) + Math.abs(t.y - y) + Math.abs(t.z - z) < 3)) continue;
        const far = Math.hypot(x - at.x, 2 * (y - at.y), z - at.z);
        if (!best || far < best.far) best = { x, y, z, far };
    }
    return best;
}

/**
 * The heights to go in at, by the bricks that were seen: the staircase is eleven high, floor and roof with it. From above mostly only
 * its roof was seen, so its floor is counted from there. That floor comes first: the way on into the stronghold begins there, and in at the third
 * block under the roof the search found nothing that led on in 5 of 41 saved strongholds.
 */
export const heightsIn = ({ low, high }, from_above) => from_above ? [high - 9, high - 6, high - 3] : [low + 1, low + 4, low + 7];

/**
 * Whether it stands in the staircase, by the bricks that were seen there. isInside never says so in the shaft's own column: the
 * bricks over it are dug out and its own block is under it. So here the cells beside it count, and ways on that are shut but can be dug.
 */
export function amongBricks(bot, map, stairs, { bricks, given_up }) {
    const at = feetOf(bot);
    if (!bricks) return false;
    const low = Math.min(bricks.low, bricks.high - STAIR_HIGH + 1), high = Math.max(bricks.high, bricks.low + STAIR_HIGH - 1); // as far as it can go
    if (at.y < low || at.y > high - 2 || Math.max(Math.abs(at.x - stairs.x), Math.abs(at.z - stairs.z)) > AXIS + 2) return false;
    const near = [...walkable(map, at, { most: 40 }).best.values()];
    return near.length >= 5 && near.filter(c => c.y >= low && c.y < high && inside(map, c.x, c.y, c.z)).length >= 3 && nextOpening(map, at, stairs, given_up, 0.5, null, { own: false }).length > 0; // as before: the way in is judged without its own holes left out
}

/** Into the staircase from beside, over or under it, by its bricks that were seen: to a place in it, or into its middle, and open to the sides. */
async function intoBricks(bot, map, stairs, run) {
    const { low, high } = run.bricks, nr = run.tries_in = (run.tries_in ?? 0) + 1, at = feetOf(bot);
    if (nr === 1) run.from_above = at.y >= low;
    run.tried_in ??= [];
    // from above only its upper steps were seen: first to its floor all the same
    const place = run.from_above && nr === 1 ? null : placeInside(map, stairs, at, run.bricks, run.tried_in);
    const to = place ?? { x: stairs.x, y: heightsIn(run.bricks, run.from_above)[(nr - 1) % 3], z: stairs.z };
    console.log(`Portal room search, bricks seen from y ${low} to ${high}, and it stands at ${Object.values(at).join(', ')}: ${place ? 'to a place between them' : 'into their middle'} at ${to.x}, ${to.y}, ${to.z}, try ${nr} of ${TRIES_IN}`);
    run.tried_in.push({ x: to.x, y: to.y, z: to.z });
    await digSafe(bot, map, to.x, to.y, to.z, 90).catch(() => false);
    if (bot.interrupt_code) { run.tries_in--; run.tried_in.pop(); return false; } // that was no try
    await look(bot, 2);
    const there = () => isInside(bot, map, stairs) || amongBricks(bot, map, stairs, run);
    if (there()) return true;
    if (Math.abs(feetOf(bot).y - to.y) > 3) return false;
    await leaveOwnCell(bot, map);
    for (const [a, b] of SIDES) {
        if (bot.interrupt_code || there()) break;
        await digThrough(bot, map, run, { ...feetOf(bot), dig: [{ a, b, doorway: false }] });
    }
    return !bot.interrupt_code && there();
}

async function getInside(bot, map, stairs, out_of_time, tend) {
    const bottom = Math.max(DEEPEST, (bot.game.minY ?? -64) + 6);
    for (let round = 0; round < 40 && !bot.interrupt_code && !out_of_time(); round++) {
        await look(bot, 1);
        if (isInside(bot, map, stairs)) return true;
        const run = bot.portal_search, y = Math.floor(bot.entity.position.y), bricks = noteBricks(map, stairs, feetOf(bot), run);
        if (amongBricks(bot, map, stairs, run)) return true;
        const lowest = deepest(bottom, bricks);
        if (flatTo(bot, stairs.x, stairs.z) < 16) run.top = Math.max(run.top ?? y, y);
        if (Object.entries(usesOf(bot)).reduce((sum, [name, { left }]) => sum + (name.endsWith('_pickaxe') ? left : 0), 0) < PICKS_LEFT) { run.no_picks = true; return false; }
        // at its bricks, or past them, and not in it: back to them, before anything else
        if (bricks && y <= bricks.high + 1 && !isWater(bot, 0)) {
            if ((run.tries_in ?? 0) >= TRIES_IN) { run.tries_in = 0; run.tried_in = []; run.shut_out = true; return false; }
            run.side = null;
            if (await intoBricks(bot, map, stairs, run)) return true;
            continue;
        }
        if (run.side && y <= run.side.below) run.side = null; // under the water: back under the staircase
        const [a, b] = [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1]][Math.floor(round / 4) % 5], x = run.side ? run.side.x : stairs.x + a, z = run.side ? run.side.z : stairs.z + b;
        const covered = [2, 3, 4, 5, 6].some(up => bot.blockAt(bot.entity.position.offset(0, up, 0))?.boundingBox === 'block');
        if (isWater(bot, 0) || isWater(bot, -1) || !covered && topOf(bot, map, x, z)?.kind === WET) {
            // a lake or the sea over it: from dry land about it, twice at most. In a shaft of its own, open to the top, it is water in the rock
            const in_shaft = SIDES.filter(([c, d]) => [2, 3, 4].every(up => bot.blockAt(bot.entity.position.offset(c, up, d))?.boundingBox === 'block')).length >= 3;
            if (!covered && !in_shaft && (run.lakes ??= 0) < 2) { run.lakes++; if (await underWater(bot, map, stairs) || bot.interrupt_code) continue; }
            if (!await shaftBeside(bot, map, stairs)) { run.wet = true; return false; }
            continue;
        }
        if (flatTo(bot, x, z) > 2 && covered) await digSafe(bot, map, x, y, z, 90); // in the rock already
        if (flatTo(bot, x, z) > 0.6 && !(covered && (!await creeperFirst(bot) || mobHasWay(bot)))) await walkWithin(bot, () => flatTo(bot, x, z), () => goToGoal(bot, new pf.goals.GoalXZ(x, z)), { ms: 90000, stall: 25000, gain: 3 });
        if (bot.interrupt_code || flatTo(bot, x, z) > 2) continue;
        if (y <= lowest || bot.portal_search.up) {
            // nothing down to the bottom of the world: it lies higher than where the bot came in, if that was below. One that had come
            // down from the land climbed on to 150 blocks over it
            run.up = goesUp(y, groundOver(bot, x, z), run.top ?? y);
            if (!run.up) { run.no_bricks = true; return false; }
            await goToGoal(bot, new pf.goals.GoalNear(x, y + 6, z, 1)).catch(() => {});
            continue;
        }
        let wet = false, cave = false;
        for (let step = 0; step < 100 && !bot.interrupt_code && !out_of_time(); step++) {
            if (run.side && Math.floor(bot.entity.position.y) <= run.side.below) break;
            const near = map.at(x, Math.floor(bot.entity.position.y) - 1, z)?.brick, before = (bot.output ?? '').length;
            if (Math.floor(bot.entity.position.y) <= deepest(bottom, noteBricks(map, stairs, feetOf(bot), run))) break;
            if (!await creeperFirst(bot) && mobHasWay(bot) || bot.interrupt_code) break;
            // on the edge of a block digDown takes the air under the middle for dug, and gets no deeper
            if (!await onFirmGround(bot)) break;
            if (!await digDown(bot, near ? 1 : 2)) {
                const why = (bot.output ?? '').slice(before).trim();
                console.log(`Portal room search, the shaft at y ${Math.floor(bot.entity.position.y)}: ${why}`);
                wet = /water/i.test(why);
                cave = /reached a drop/.test(why);
                break;
            }
            await look(bot, 1);
            if (isInside(bot, map, stairs)) return true;
            if (run.side || shutsNow(bot, 1)) await lidOver(bot, map);
            else await closeAbove(bot, map);
            await restInShaft(bot, map, tend);
        }
        const here = Math.floor(bot.entity.position.y);
        // bricks that came into sight on the way: into them, and not on past them
        if (run.bricks && here <= run.bricks.high + 1 || here <= lowest || bot.interrupt_code || run.side && here <= run.side.below) continue;
        if (wet) { if (!await shaftBeside(bot, map, stairs)) { run.wet = true; return false; } continue; }
        const low = Math.max(lowest, run.side?.below ?? lowest); // beside water no deeper than where that shaft turns back
        if (cave && !bricksAbout(map, feetOf(bot))) {
            if (overCave(run, false) === 'aside' && await pastCave(bot, map, run, x, z)) continue;
            if (bot.interrupt_code || flatTo(bot, x, z) > 2) continue;
            // through it now, open only with nobody near: a bot came down on its own blocks among six zombies
            if (!await nobodyNear(bot)) {
                if (!bot.interrupt_code) await digTunnel(bot, x, Math.max(low, here - 8), z, true, 60).catch(() => false);
                continue;
            }
        }
        // a cave, water or lava in the way: past it through the rock, and on foot only when that does not go
        if (cave || round % 3 < 2 || !await creeperFirst(bot) || mobHasWay(bot)) await digSafe(bot, map, x, Math.max(low, here - 8), z, 60);
        else await goToGoal(bot, new pf.goals.GoalNear(x, here - 6, z, 2)).catch(() => {});
        if (Math.floor(bot.entity.position.y) >= here && !bot.interrupt_code) await digSafe(bot, map, x, Math.max(low, here - 6), z, 40, () => digStairs(bot, here - 6, null, 40));
    }
    return isInside(bot, map, stairs);
}

// ---- the search ----

const CUTS = 3; // times that a walk to one place may be cut before it is left alone for two minutes; twice that, for good
const fishNear = (bot, far) => Object.values(bot.entities ?? {}).some(e => e.name === 'silverfish' && e.isValid !== false && e.position.distanceTo(bot.entity.position) < far);

/** Forgets what was given up and what was cut, once in a search. False when there was nothing to forget. */
export function startAgain(run) {
    if (run.again || !run.given_up.size && !run.cut.length) return false;
    run.again = true;
    run.given_up.clear();
    run.cut.length = 0;
    return true;
}

/**
 * A walk or a digging that was cut, by what came near, by a time limit or by the walk itself, is no look at the place: it
 * is tried again later, after some of them in two minutes, and after twice as many no more. Cuts within some seconds are one: a fight.
 */
function cutShort(bot, run, cell) {
    const now = Date.now(), at = feetOf(bot), fish = fishNear(bot, 8);
    let c = run.cut.find(o => Math.hypot(o.x - cell.x, o.y - cell.y, o.z - cell.z) <= 3); // the place, not each cell of it
    if (!c) run.cut.push(c = { x: cell.x, y: cell.y, z: cell.z, n: 0, last: 0, until: 0 });
    if (now - c.last < 8000) return;
    c.n++;
    c.last = now;
    c.until = c.n >= CUTS ? now + 120000 : fish ? 0 : now + 12000 * c.n; // what holds it has mostly gone after that
    console.log(`Portal room search, cut on the way to ${c.x}, ${c.y}, ${c.z} at ${at.x}, ${at.y}, ${at.z}, time ${c.n}${fish ? ', silverfish near' : ''}: ${c.n < CUTS ? 'again later' : c.n < 2 * CUTS ? 'again in two minutes' : 'given up'}`);
}

/** Keeps where silverfish were seen: with a clear line from the eyes, and not right after a block with one in it was broken. */
function lookForFish(bot, run) {
    if (Date.now() - (run.let_out ?? 0) < 20000) return;
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    for (const e of Object.values(bot.entities ?? {})) {
        if (e.name !== 'silverfish' || e.isValid === false || e.position.distanceTo(eye) > 24) continue;
        const to = e.position.offset(0, 0.2, 0), way = to.minus(eye), far = way.norm();
        let clear = true;
        for (let d = 0.3; d < far - 0.3 && clear; d += 0.3) clear = bot.blockAt(eye.plus(way.scaled(d / far)))?.boundingBox !== 'block';
        if (!clear || run.signs.some(p => Math.hypot(p.x - to.x, p.y - to.y, p.z - to.z) < 3)) continue;
        run.signs.push({ x: Math.floor(to.x), y: Math.floor(to.y), z: Math.floor(to.z) });
        console.log(`Portal room search, silverfish seen at ${to.floored()}: the portal room is near`);
    }
}

/** What was said on the way, without a line for each door, block and walk. What the reflexes said stays. */
export function withoutRoutine(text) {
    return text.split('\n').filter(line => !/^\s*(Broke |Dug |Failed to (break|dig)|Found (non-)?destructive path|You have reached|Skipping |Stairs|Tunnel|Placed |Cannot dig down|Path not found|Could not)/.test(line)).join('\n');
}

/**
 * Finds the portal room of the stronghold whose first staircase is known, by what is seen on the way. Goes on where an
 * earlier call for the same stronghold ended.
 * @param {MinecraftBot} bot
 * @param {{minutes?: number, stairs?: {x: number, z: number}, tend?: () => Promise<void>}} options: `tend` is called at each
 * stop, for what has come near and for the health.
 * @returns {Promise<{found: boolean, frames: Vec3[], reason: string, seconds: number, stops: number, doors: number, dug: number}>}
 */
export async function findPortalRoom(bot, { minutes = 10, stairs = bot.stronghold, tend = async () => {} } = {}) {
    let run = bot.portal_search;
    if (!run || run.stairs.x !== stairs.x || run.stairs.z !== stairs.z) {
        run?.map.end();
        run = bot.portal_search = { stairs: { x: stairs.x, z: stairs.z }, map: new SeenMap(bot), given_up: new Map(), cut: [], signs: [], stops: 0, doors: 0, dug: 0, seconds: 0, up: false, caves: 0 };
    }
    const { map, given_up } = run, start = Date.now(), died = { yes: false };
    const onDeath = () => { died.yes = true; };
    bot.once('death', onDeath);
    const out_of_time = () => died.yes || Date.now() - start > minutes * 60000;
    let frames = [], reason = null, no_way = 0;
    const said = bot.output ?? '', spent = run.spent ??= { looking: 0, choosing: 0, walking: 0, digging: 0, else: 0 };
    const timed = async (what, fn) => { const t = Date.now(); try { return await fn(); } finally { spent[what] += Date.now() - t; } };
    try {
        while (!reason) {
            await timed('looking', () => look(bot)); // and with it real time in each round, whatever comes of the rest
            const seen = framesSeen(bot);
            frames = ringOf(seen) ?? [];
            if (frames.length) { reason = 'found'; break; }
            if (bot.interrupt_code) { reason = 'interrupted'; break; }
            if (died.yes) { reason = 'dead'; break; }
            if (out_of_time()) { reason = 'time'; break; }
            await timed('else', tend);
            const at = feetOf(bot);
            if (seen.length) { // some of them, and not how they lie: nearer
                if (seen.length > (run.near?.seen ?? 0)) run.near = { seen: seen.length, been: [] };
                const near = nearerPlace([...walkable(map, at).best.values()], seen[0], run.near.been);
                if (near) { run.near.been.push({ x: near.x, y: near.y, z: near.z }); await timed('walking', () => follow(bot, map, run, wayTo(near))); continue; }
                // from none of these: by the ways that lead on, those by the frame first
                if (!run.signs.some(p => p.x === seen[0].x && p.z === seen[0].z)) run.signs.push({ x: seen[0].x, y: seen[0].y, z: seen[0].z });
            }
            lookForFish(bot, run);
            const searched = run.seconds + (Date.now() - start) / 1000;
            if (dueAgain(run, searched)) {
                run.fresh = searched;
                given_up.clear(); run.cut.length = 0; run.again = false;
                console.log(`Portal room search, ${Math.round(AGAIN_AFTER / 60)} minutes without the room: what was given up is forgotten, and it begins again at the first staircase`);
                const back = walkable(map, at, { most: 9000, far: 900 }).best.get(key(run.home.x, run.home.y, run.home.z));
                if (back?.prev) await timed('walking', () => follow(bot, map, run, wayTo(back)));
                continue;
            }
            // it came by its shaft: first onto the floor of the staircase, as one who came down its stairs
            if (!run.home && run.bricks && !run.placed) { run.placed = true; await timed('else', () => beginAtFloor(bot, map, run, stairs)); continue; } // from the top: it stands elsewhere now
            const chosen = Date.now();
            const next = nextOpening(map, at, stairs, given_up, run.home ? 0 : 0.5, run.home, { cut: run.cut, signs: run.signs, now: chosen })[0];
            spent.choosing += Date.now() - chosen;
            if (!next) {
                // on the stronghold's floor only: in a shaft its own blocks may hold water back
                if (map.at(at.x, at.y - 1, at.z)?.brick && await leaveOwnCell(bot, map)) continue;
                // before it says that nothing leads on: once more from the first staircase, with nothing given up
                if (run.home && !run.again && startAgain(run)) {
                    console.log(`Portal room search, nothing leads on from ${Object.values(at).join(', ')}: once more from the first staircase, with nothing given up`);
                    const back = walkable(map, at, { most: 9000, far: 900 }).best.get(key(run.home.x, run.home.y, run.home.z));
                    if (back?.prev) await follow(bot, map, run, wayTo(back));
                    continue;
                }
                map.entering = true; // the holes that it leaves in the staircase now are its own
                let in_now = false;
                if (no_way++ < 1) try { in_now = await timed('else', () => getInside(bot, map, stairs, out_of_time, tend)); } finally { map.entering = false; }
                map.entering = false;
                if (in_now) continue;
                if (run.no_picks) { run.no_picks = false; reason = 'no pickaxes'; break; }
                if (run.no_bricks) { run.no_bricks = false; reason = 'no bricks'; break; }
                if (run.shut_out) { run.shut_out = false; reason = 'shut out'; break; }
                if (run.wet) { run.wet = false; reason = 'no dry way'; run.dug_beside = (run.sides ?? []).filter(s => !s.failed).length; run.sides = []; run.lakes = 0; run.swims = 0; run.rounds = (run.rounds ?? 0) + 1; break; } // the next go tries again, and further out
                if (no_way > 1) { reason = 'nothing leads on'; run.again = false; break; } // the next command begins anew
                continue;
            }
            run.stops++;
            run.home ??= at; // where it came in: by the staircase
            run.fresh ??= run.seconds + (Date.now() - start) / 1000;
            const { cell } = next, k = key(cell.x, cell.y, cell.z);
            if (cell.cave && !run.caves++) console.log(`Portal room search, nothing in the stronghold leads on from ${Object.values(at).join(', ')}: into the cave beside it at ${cell.x}, ${cell.y}, ${cell.z}`);
            const got = await timed('walking', () => follow(bot, map, run, wayTo(cell))), where = `${cell.x}, ${cell.y}, ${cell.z}`; // whether it stood there
            if (bot.interrupt_code || died.yes) continue; // not the fault of the place
            if (!got) { cutShort(bot, run, cell); await wait(300); continue; }
            given_up.set(k, (given_up.get(k) ?? 0) + 1);
            if (given_up.get(k) >= 2) console.log(`Portal room search, given up ${where}: stood there twice and saw no way on`);
            no_way = 0;
            if (cell.dig && !ringOf(framesSeen(bot))) {
                if (!await timed('digging', () => digThrough(bot, map, run, cell))) { if (!bot.interrupt_code) cutShort(bot, run, cell); continue; }
                given_up.set(k, 2);
                console.log(`Portal room search, given up ${where}: dug there`);
            }
        }
    } finally { bot.removeListener('death', onDeath); bot.output = said + withoutRoutine((bot.output ?? '').startsWith(said) ? bot.output.slice(said.length) : ''); }
    const seconds = Math.round((Date.now() - start) / 1000);
    run.seconds += seconds;
    const told = `Portal room search: ${{
        found: `the portal frames are in sight, round ${frames.length ? `${frames[0].x + 1}, ${frames[0].y}, ${frames[0].z + 2}` : ''}`,
        interrupted: 'broken off, not found yet', dead: 'not found, you died', time: 'not found yet, the time for one go is over',
        'nothing leads on': 'not found, and nothing seen from here leads on',
        'no bricks': `not found: from y ${run.top} down to ${feetOf(bot).y} beside x ${stairs.x}, z ${stairs.z} there is no brick of a stronghold. Go up to the land and throw the eyes again`,
        'shut out': `its bricks were seen at x ${stairs.x}, z ${stairs.z}, from y ${run.bricks?.low} to ${run.bricks?.high}, but I did not get in between them. It is now at ${Object.values(feetOf(bot)).join(', ')}. Give the command again for another try, or dig into them by hand`,
        'no pickaxes': `broken off on the way down, at ${Object.values(feetOf(bot)).join(', ')}: your pickaxes have fewer than ${PICKS_LEFT} uses left. Make one or two more (stone will do) and give the command again`,
        'no dry way': `not begun: water lies over the first staircase, at x ${stairs.x}, z ${stairs.z}, and I found no dry way in${run.dug_beside ? `, with ${run.dug_beside} shafts beside it` : ''}. It is now at ${Object.values(feetOf(bot)).join(', ')}. By hand: from dry ground dig down to well below the bottom of the water, then a tunnel (digTunnel) to that x and z at that height, and give the command again there. Given again it tries other sides, and out at sea it swims further to look for land. If that does not help either, go to another stronghold`,
    }[reason]} (${run.seconds} s in all, ${run.stops} places looked at, ${run.doors} doors and ${run.dug} blocks broken).${reason === 'time' || reason === 'interrupted' ? ' Give the command again to go on from here.' : ''}`;
    log(bot, told);
    console.log(told.replace('search:', 'search, ended:')); // an interrupted command never shows what it said
    console.log(`Portal room search, where the time went: ${Object.entries(spent).map(([what, ms]) => `${what} ${Math.round(ms / 1000)} s`).join(', ')}, of ${run.seconds} s`);
    return { found: reason === 'found', frames, reason, seconds, stops: run.stops, doors: run.doors, dug: run.dug };
}
