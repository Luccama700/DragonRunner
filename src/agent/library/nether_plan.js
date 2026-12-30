// Where the Nether skills (nether.js) dig and build, worked out from the blocks alone, with no bot: each planner is
// given blockAt(position) and answers with cells. Tested in tests/unit/nether.test.js.
import { Vec3 } from 'vec3';

export const FLAT = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
export const AROUND = [new Vec3(0, -1, 0), ...FLAT, new Vec3(0, 1, 0)];
const RING = [];
for (const x of [-1, 0, 1]) for (const z of [-1, 0, 1]) if (x || z) RING.push(new Vec3(x, 0, z));

// never dug: it cannot be, it is worth keeping, or it angers piglins
const KEEP = /bedrock|obsidian|spawner|chest|barrel|portal|gold|ancient_debris|furnace|crafting_table|_bed$/;
// soul sand does not fall (it only slows): it is ground to walk and stand on like any other
const FALLS = /^(sand|red_sand|gravel)$|concrete_powder/;
const HOT = /lava|fire|magma/;

const key = (p) => `${p.x},${p.y},${p.z}`;
export const up = (p, n = 1) => p.offset(0, n, 0);

/** Reads blocks for a planner, each of them once. A block that is not loaded counts as one that cannot be used. */
export function reader(blockAt) {
    const known = new Map();
    const at = (p) => {
        const k = key(p);
        if (!known.has(k)) known.set(k, blockAt(p));
        return known.get(k);
    };
    const solid = (p) => at(p)?.boundingBox === 'block';
    const lava = (p) => /lava/.test(at(p)?.name ?? '');
    return {
        at, solid, lava,
        free: (p) => !!at(p) && !solid(p) && !HOT.test(at(p).name),
        // may be opened: nothing worth keeping, no lava behind it, nothing that would run down into the hole
        diggable: (p) => !!at(p) && !KEEP.test(at(p).name) && !lava(p) && !AROUND.some(d => lava(p.plus(d))) && !FALLS.test(at(up(p))?.name ?? '') && !FALLS.test(at(p).name),
    };
}

/**
 * Tells for open cells whether a mob could come or shoot out of them. Not out of a closed hollow with nobody in it:
 * the bot's own cell, a tunnel it has dug and walled up, a pit with its lid back on.
 * @param {Vec3[]} mobs - where the mobs are.
 */
export function exposure(blockAt, mobs, limit = 200) {
    const { at, solid } = reader(blockAt);
    const known = new Map(), taken = new Set(mobs.flatMap(m => [key(m.offset(0, 0.1, 0).floored()), key(m.offset(0, 1.1, 0).floored())]));
    return (cell) => {
        if (known.has(key(cell))) return known.get(key(cell));
        const inside = new Map([[key(cell), cell]]);
        let out = false;
        for (const p of inside.values()) { // grows as it goes
            if (!at(p) || taken.has(key(p)) || inside.size > limit || known.get(key(p))) { out = true; break; }
            for (const d of AROUND) { const n = p.plus(d); if (!solid(n)) inside.set(key(n), n); }
        }
        for (const k of inside.keys()) known.set(k, out);
        return out;
    };
}

/** Puts cells to fill in an order in which each has something solid beside it. null when there is no such order. */
export function placingOrder(cells, solid) {
    const done = new Set(), left = [...cells], order = [];
    while (left.length) {
        const i = left.findIndex(p => AROUND.some(d => solid(p.plus(d)) || done.has(key(p.plus(d)))));
        if (i < 0) return null;
        const [p] = left.splice(i, 1);
        done.add(key(p));
        order.push(p);
    }
    return order;
}

/**
 * placingOrder, with a block added beside a cell that has nothing to be placed against, where that block has: a roof
 * over open air hangs on one put on top of a wall. may(cell): whether a block may go there. null when it cannot be done.
 */
export function withProps(cells, solid, may) {
    const need = [...cells];
    for (let props = 0; props < 6; props++) {
        const order = placingOrder(need, solid);
        if (order) return order;
        const done = new Set(), has = new Set(need.map(key));
        const held = (p) => AROUND.some(d => solid(p.plus(d)) || done.has(key(p.plus(d))));
        for (let grew = true; grew;) {
            grew = false;
            for (const p of need) if (!done.has(key(p)) && held(p)) { done.add(key(p)); grew = true; }
        }
        let prop = null;
        for (const stuck of need.filter(p => !done.has(key(p)))) {
            prop = AROUND.map(d => stuck.plus(d)).find(q => !has.has(key(q)) && may(q) && held(q));
            if (prop) break;
        }
        if (!prop) return null;
        need.push(prop);
    }
    return placingOrder(need, solid);
}

/**
 * A hunting stand around a cell: a 3x3 roof two above the floor, and a block at foot height on all eight sides. What
 * is left open is a slit one block high at the bot's head. An enderman (2.9) does not fit under the roof, a piglin
 * (1.95) not over the wall, and from the outside neither reaches the middle, while the bot's sword reaches them.
 * @returns {{centre, place, dig, open, cost} | null} what to place, in order, what to dig, how many sides see out.
 */
export function planStand(blockAt, centre) {
    const { at, solid, free, lava, diggable } = reader(blockAt);
    if (!solid(up(centre, -1)) || HOT.test(at(up(centre, -1)).name)) return null;
    const dig = [];
    for (const p of [centre, up(centre)]) {
        if (free(p)) continue;
        if (!diggable(p)) return null;
        dig.push(p);
    }
    const walls = RING.map(d => centre.plus(d)), slits = walls.map(p => up(p));
    const roof = [up(centre, 2), ...walls.map(p => up(p, 2))];
    if ([...walls, ...slits, ...roof].some(p => !at(p) || HOT.test(at(p).name) || AROUND.some(d => lava(p.plus(d))))) return null;
    const open = slits.filter(p => !solid(p)).length;
    const sides = FLAT.filter(d => !solid(up(centre.plus(d)))).length;
    if (sides < 2) return null;
    const need = [...walls, ...roof].filter(p => !solid(p));
    // the roof starts from a wall or, in the open, from one corner of the slit that is filled and stays so
    let place = placingOrder(need, solid);
    if (!place) {
        const corner = slits.find((p, i) => RING[i].x && RING[i].z);
        place = placingOrder([...walls.filter(p => !solid(p)), corner, ...roof.filter(p => !solid(p))], solid);
    }
    if (!place) return null;
    return { centre, place, dig, open, cost: place.length + 2 * dig.length + 2 * (8 - open) };
}

/**
 * A closed pit under a blaze that stands on a floor, to be dug from below. The pit is the column under it, three deep
 * with the floor block. Three blocks to one side is the post the bot stands in, and between them a window two long at
 * the height of its head. A blaze strikes at whoever is within 2 blocks of its middle, and a sword reaches 3 to its side:
 * from two blocks away one that pressed up to the window hit the bot, from three it cannot.
 *   floor      F   . lid .  ceiling  ceiling  ceiling      (the blaze stands on the lid)
 *              F-1   pit    window   window   post (head)
 *              F-2   pit    sill     sill     post (feet)
 * @param {Vec3[]} lids - the floor blocks the blaze stands on: one, or more where it stands across an edge.
 * @returns {{lids, pit, window, sill, post, fill, dig, cost} | null} the cheapest side to have the post on.
 */
export function planPit(blockAt, lids) {
    const { at, solid, diggable } = reader(blockAt);
    if (!lids.length || lids.some(p => !solid(p) || !diggable(p))) return null;
    let best = null;
    for (const lid of lids) for (const d of FLAT) {
        // every column has to be in reach of the sword: none behind another, none two to the side
        if (lids.some(p => (p.x - lid.x) * d.x + (p.z - lid.z) * d.z !== 0 || p.distanceTo(lid) > 1)) continue;
        const pit = [lid, ...lids.filter(p => p !== lid)].flatMap(p => [up(p, -1), up(p, -2)]);
        // the nearer to the post first
        const sill = [up(lid.plus(d.scaled(2)), -2), up(lid.plus(d), -2)], window = sill.map(p => up(p)), post = sill[0].plus(d);
        const inside = [...pit, ...window, post, up(post)];
        const own = new Set([...inside, ...lids].map(key));
        const shell = new Map();
        for (const p of [...inside, ...sill]) for (const n of AROUND) if (!own.has(key(p.plus(n)))) shell.set(key(p.plus(n)), p.plus(n));
        const walls = [...shell.values()];
        if ([...walls, ...inside].some(p => !at(p) || HOT.test(at(p).name))) continue;
        if (inside.some(p => solid(p) && !diggable(p))) continue;
        const fill = walls.filter(p => !solid(p));
        const dig = inside.filter(p => solid(p));
        const cost = dig.length + 2 * fill.length;
        if (fill.length <= 30 && (!best || cost < best.cost)) best = { lids, pit, window, sill, post, fill, dig, cost };
    }
    return best;
}

/**
 * A chamber at a blaze spawner, measured on the server (tests/challenges/courses/lab/experimental/blaze_spawner_probe.js):
 * the spawner puts a blaze only where its body fits (0.6 wide, 1.8 high, feet one below to one above the spawner, up
 * to 4 off on x and z, light 11 or less), and when there is no such place it tries again every tick. So when all of
 * that is filled but one cell 1x1x2 beside it, every blaze comes into the cell, about 5 s after the spawner's delay.
 * The post is one further out and one lower: the bot's head is beside the blaze's feet, the face between is the only
 * opening, the roof over the bot's head keeps the blaze's eyes from the bot's, and its rod falls where the bot picks
 * it up without moving.
 * @returns {{dir, cell, post, face, dig, fill, reach}|null} fill: every cell to be made solid, props first;
 *   reach(eye): the cells of fill the bot can place from an eye there.
 */
export function planChamber(blockAt, spawner, from = null) {
    const { at, solid, lava, diggable } = reader(blockAt);
    const S = spawner, plans = [];
    for (const d of FLAT) {
        const C = S.plus(d), post = up(S.plus(d.scaled(2)), -1);
        const open = [C, up(C), post, up(post)];
        if (open.some(p => !at(p) || HOT.test(at(p).name) || (solid(p) && !diggable(p)) || AROUND.some(n => lava(p.plus(n))))) continue;
        const need = new Map();
        const want = (p) => { if (!open.some(o => o.equals(p)) && !p.equals(S)) need.set(key(p), p); };
        for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) {
            const col = S.offset(x, 0, z);
            if (col.equals(C)) { want(up(C, -1)); want(up(C, 2)); continue; }
            if (col.equals(up(post))) { want(up(post, -1)); want(up(post, 2)); continue; }
            want(up(col));                       // feet at the spawner's height or one above: no room
            if (!solid(up(col, -1))) want(col);  // feet one below: no room either
        }
        // the post's walls and the cell's, but for the face between them and the spawner
        for (const p of [post, up(post), C, up(C)]) for (const n of AROUND) want(p.plus(n));
        const fill = [...need.values()].filter(p => !solid(p));
        if (fill.some(p => !at(p))) continue; // not loaded
        const dig = open.filter(p => solid(p));
        const cost = fill.length + 2 * dig.length + (from ? post.distanceTo(from) : 0);
        plans.push({ dir: d, cell: [C, up(C)], post, face: up(post), dig, fill, cost });
    }
    if (!plans.length) return null;
    const best = plans.sort((a, b) => a.cost - b.cost)[0];
    // what a player's hand reaches: 4.5 from the eye to the block
    const reach = (eye) => best.fill.filter(p => {
        const dx = Math.max(p.x - eye.x, 0, eye.x - p.x - 1), dy = Math.max(p.y - eye.y, 0, eye.y - p.y - 1), dz = Math.max(p.z - eye.z, 0, eye.z - p.z - 1);
        return Math.hypot(dx, dy, dz) < 4.5;
    });
    return { ...best, reach };
}

const middle = (p) => p.offset(0.5, 0, 0.5);

/** The floor blocks under a mob's feet, for a mob that stands on them. Empty for one in the air. */
export function standsOn(blockAt, mob) {
    const { solid } = reader(blockAt);
    const { x, y, z } = mob.position, w = (mob.width ?? 0.6) / 2 - 0.01;
    if (y - Math.floor(y + 0.01) > 0.15) return [];
    const found = new Map();
    for (const dx of [-w, w]) for (const dz of [-w, w]) {
        const p = new Vec3(Math.floor(x + dx), Math.floor(y + 0.01) - 1, Math.floor(z + dz));
        if (solid(p)) found.set(key(p), p);
    }
    return [...found.values()];
}

/**
 * A way for a closed tunnel, one wide and two high, from cell to cell (feet positions), up and down by stairs.
 * It keeps clear of lava and water and from under gravel, and rather goes through rock than through the open. Near a mob
 * (`fear`: where they are) it goes through nothing but rock: an opening there is closed too late.
 * @returns {Vec3[] | null} the cells to stand in one after another, without the first.
 */
export function planTunnel(blockAt, from, to, { max_cells = 9000, avoid = [], fear = [] } = {}) {
    const { at, solid, diggable } = reader(blockAt);
    const banned = new Set(avoid.map(key)), exposed = exposure(blockAt, fear);
    const cellCost = (cells) => {
        let cost = 0;
        for (const p of cells) {
            const block = at(p);
            if (!block || banned.has(key(p)) || HOT.test(block.name)) return Infinity;
            if (AROUND.some(d => /lava|water/.test(at(p.plus(d))?.name ?? ''))) return Infinity;
            if (!solid(p)) continue;
            if (!diggable(p)) return Infinity;
            cost += 1;
        }
        return cost;
    };
    const guess = (p) => 3 * (Math.abs(p.x - to.x) + Math.abs(p.z - to.z)) + 2 * Math.max(0, Math.abs(p.y - to.y) - Math.abs(p.x - to.x) - Math.abs(p.z - to.z));
    const start = { p: from, g: 0, f: guess(from), before: null };
    const best = new Map([[key(from), start]]), closed = new Set();
    const heap = [start];
    const push = (n) => { heap.push(n); for (let i = heap.length - 1; i > 0;) { const j = (i - 1) >> 1; if (heap[j].f <= heap[i].f) break; [heap[i], heap[j]] = [heap[j], heap[i]]; i = j; } };
    const pop = () => {
        const top = heap[0], last = heap.pop();
        if (heap.length) {
            heap[0] = last;
            for (let i = 0; ;) {
                let s = i;
                for (const c of [2 * i + 1, 2 * i + 2]) if (c < heap.length && heap[c].f < heap[s].f) s = c;
                if (s === i) break;
                [heap[i], heap[s]] = [heap[s], heap[i]]; i = s;
            }
        }
        return top;
    };
    while (heap.length && closed.size < max_cells) {
        const cur = pop(), k = key(cur.p);
        if (closed.has(k)) continue;
        closed.add(k);
        if (cur.p.equals(to)) {
            const way = [];
            for (let n = cur; n.before; n = n.before) way.unshift(n.p);
            return way;
        }
        for (const d of FLAT) for (const dy of [0, 1, -1]) {
            const p = cur.p.plus(d).offset(0, dy, 0), pk = key(p);
            if (closed.has(pk)) continue;
            const cells = [p, up(p)];
            if (dy === 1) cells.push(up(cur.p, 2));
            if (dy === -1) cells.push(up(p, 2));
            const dug = cellCost(cells);
            if (dug === Infinity || !at(up(p, -1)) || HOT.test(at(up(p, -1)).name)) continue;
            // each side that is open has to be filled
            const open = [up(p, -1), up(p, 2), ...FLAT.flatMap(s => [p.plus(s), up(p.plus(s))])].filter(q => !solid(q));
            // (on stairs a third cell is dug: under a pit with a live blaze in it, that one let it down on the bot)
            const beside = cells.length > 2 ? cells.flatMap(q => AROUND.map(s => q.plus(s))).filter(q => !solid(q) && !cells.some(c => c.equals(q))) : open;
            const top = Math.max(...cells.map(q => q.y));
            // (one that stands on the floor over the tunnel does not see into it)
            if (beside.length && fear.some(m => m.distanceTo(p) < 7 && m.y - top < 1.9) && beside.some(exposed)) continue;
            const g = cur.g + 2 + dug + open.length * 1.5;
            const known = best.get(pk);
            if (known && known.g <= g) continue;
            const next = { p, g, f: g + guess(p), before: cur };
            best.set(pk, next);
            push(next);
        }
    }
    return null;
}

/**
 * Where to walk next when looking for something: of the points around the bot, the one from which most is seen that
 * has not been seen yet. Straight on is preferred to turning back.
 * @param {Set<string>} seen - the chunks seen so far, as "x,z".
 * @param {{x, z}} here - where the bot is, in blocks. heading: the way it went last, in radians, or null.
 * @param {string[]} failed - points that could not be reached, as "x,z" in chunks.
 */
export function nextLeg(seen, here, heading = null, failed = [], { step = 56, view = 6 } = {}) {
    let best = null;
    for (let i = 0; i < 16; i++) {
        const angle = (heading ?? 0) + i * Math.PI / 8;
        const x = Math.round(here.x + Math.cos(angle) * step), z = Math.round(here.z + Math.sin(angle) * step);
        const cx = Math.floor(x / 16), cz = Math.floor(z / 16);
        if (failed.some(f => { const [fx, fz] = f.split(',').map(Number); return Math.hypot(fx - cx, fz - cz) < 1.5; })) continue;
        let fresh = 0;
        for (let dx = -view; dx <= view; dx++) for (let dz = -view; dz <= view; dz++) {
            if (Math.hypot(dx, dz) <= view && !seen.has(`${cx + dx},${cz + dz}`)) fresh++;
        }
        const turn = Math.min(i, 16 - i) / 8;
        const score = fresh - (heading === null ? 0 : 20 * turn);
        if (!best || score > best.score) best = { x, z, heading: angle, fresh, score };
    }
    return best;
}

/**
 * The ground from which an enderman can walk up to the cell c: every cell within the radius that leads there by steps of
 * one up or three down, with room for its three blocks of height. As strings of positions.
 */
export function groundRound(blockAt, c, radius = 16) {
    const seen = new Set([String(c)]), queue = [c];
    const full = (p) => blockAt(p)?.boundingBox === 'block';
    const room = (p) => !full(p) && !full(p.offset(0, 1, 0)) && !full(p.offset(0, 2, 0)) && !/lava|fire/.test(blockAt(p)?.name ?? 'lava');
    for (let i = 0; i < queue.length && i < 1200; i++) for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let dy = 3; dy >= -1; dy--) {
        const p = queue[i].offset(x, dy, z);
        if (Math.hypot(p.x - c.x, p.z - c.z) > radius || seen.has(String(p)) || !full(p.offset(0, -1, 0)) || !room(p)) continue;
        // one that drops, or steps up, needs the air over the lower of the two
        const [low, high] = dy > 0 ? [queue[i], p] : [p, queue[i]];
        if (Array.from({ length: high.y - low.y + 3 }, (_, h) => h).some(h => full(low.offset(0, h, 0)))) continue;
        seen.add(String(p));
        queue.push(p);
    }
    return seen;
}

/**
 * Whether prey at p is gone after: within 48 blocks of where the hunt began and 16 up or down, of there and of the bot.
 * One followed from sight to sight leads out of its forest, up a cliff, or (goToPosition digs, more than 16 below) down a shaft.
 */
export function nearHome(home, me, p) {
    return Math.hypot(p.x - home.x, p.z - home.z) <= 48 && Math.abs(p.y - home.y) <= 16 && Math.abs(p.y - me.y) <= 16;
}
