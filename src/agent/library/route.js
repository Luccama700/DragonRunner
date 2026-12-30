// A route search for programs the model writes. On 24 December it wrote its own A* more than twenty times, minutes
// of tokens each, and every one ran through the sandbox: a proxy for each position and each block it looked at.
// This one runs on this side of the membrane, on plain numbers, and hands back plain data.

import Vec3 from 'vec3';
import { createRequire } from 'module';
import { log } from './skills.js';

const loadBlocks = createRequire(import.meta.url)('prismarine-block');

// what a cell is to a route, by the state of its block
const OPEN = 0, SOLID = 1, WATER = 2, DEADLY = 3, KEEP = 4, UNLOADED = 5, TRAP = 6;
const REASON = { [WATER]: 'water', [DEADLY]: 'lava or fire', [KEEP]: 'blocks that are not to be dug', [UNLOADED]: 'land that is not loaded', [TRAP]: 'cobwebs and the like' };

const DEADLY_BLOCKS = /^(lava|fire|soul_fire|lava_cauldron)$/;
const WATER_BLOCKS = /^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/;
const TRAP_BLOCKS = /cobweb|powder_snow|sweet_berry|wither_rose|_portal$|^end_gateway$/;
// a fence or wall is a block and a half high: no step leads onto it
const NO_FLOOR = /^(magma_block|cactus|campfire|soul_campfire|pointed_dripstone)$|_(fence|fence_gate|wall)$/;
const LOOSE = /^(sand|red_sand|suspicious_sand|gravel|suspicious_gravel)$|_concrete_powder$|anvil$/;
const NEVER_DUG = /spawner|chest|barrel|shulker_box|obsidian|_bed$|end_portal_frame|vault|^infested_|sculk_(sensor|shrieker)/;

// Cells a search may go through before it gives up: about 100 MB. Without an end, 20 s of searching for a place that
// can not be reached took 600 MB
const MAX_CELLS = 100000;

const WALK = 0.25, CLIMB = 0.15, PLACE = 0.6; // seconds: one block on, one up, one block put down
const FLAT = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const AROUND = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]];

/** Reads cells of the world as one number each, and knows what a kind of block means to a route. */
function reader(bot, keep) {
    const Block = loadBlocks(bot.registry);
    const tools = bot.inventory.items();
    const states = new Map(), cells = new Map(), at = new Vec3(0, 0, 0);
    const low = bot.game?.minY ?? -64, high = low + (bot.game?.height ?? 384);
    const unloaded = { kind: UNLOADED, name: 'unloaded' }, outside = { kind: KEEP, name: 'the edge of the world' };
    const stateOf = (id) => {
        let state = states.get(id);
        if (state) return state;
        const block = Block.fromStateId(id, 0), name = block.name;
        const solid = block.boundingBox === 'block', logged = block.getProperties?.().waterlogged;
        state = { name, kind: OPEN, dig: 0, loose: LOOSE.test(name), bad_floor: NO_FLOOR.test(name) };
        if (DEADLY_BLOCKS.test(name)) state.kind = DEADLY;
        else if (WATER_BLOCKS.test(name) || logged === true || logged === 'true') state.kind = WATER;
        else if (TRAP_BLOCKS.test(name)) state.kind = TRAP;
        else if (solid && (!block.diggable || NEVER_DUG.test(name) || keep.has(name))) state.kind = KEEP;
        else if (solid) {
            state.kind = SOLID;
            // with the best tool that is carried, and a moment to turn to it
            state.dig = 0.1 + Math.min(block.digTime(null, false, false, false, [], {}), ...tools.map(tool => block.digTime(tool.type, false, false, false, [], {}))) / 1000;
        }
        states.set(id, state);
        return state;
    };
    return (x, y, z) => {
        if (y < low || y >= high) return outside;
        const key = cellKey(x, y, z);
        let state = cells.get(key);
        if (state) return state;
        at.x = x; at.y = y; at.z = z;
        state = bot.world.getColumnAt(at) ? stateOf(bot.world.getBlockStateId(at)) : unloaded;
        cells.set(key, state);
        return state;
    };
}

/** One number for a cell: exact for the whole world in y, and for any two cells within 65,536 of each other. */
const cellKey = (x, y, z) => ((x & 0xffff) * 65536 + (z & 0xffff)) * 1024 + (y + 512);

/** The cells that have to be open for a step, the top one first. A step up needs headroom before it, one down after. */
function cellsOfStep(x, y, z, nx, ny, nz) {
    if (ny > y) return [[x, y + 2, z], [nx, ny + 1, nz], [nx, ny, nz]];
    if (ny < y) return [[nx, ny + 2, nz], [nx, ny + 1, nz], [nx, ny, nz]];
    return [[nx, ny + 1, nz], [nx, ny, nz]];
}

/** A heap of nodes, the one with the least f on top. */
class Heap {
    constructor() { this.nodes = []; }
    push(node) {
        const nodes = this.nodes;
        let i = nodes.push(node) - 1;
        for (let up; i > 0 && nodes[up = (i - 1) >> 1].f > node.f; i = up) nodes[i] = nodes[up];
        nodes[i] = node;
    }
    pop() {
        const nodes = this.nodes, top = nodes[0], last = nodes.pop();
        if (nodes.length === 0) return top;
        let i = 0;
        for (let child; (child = 2 * i + 1) < nodes.length; i = child) {
            if (child + 1 < nodes.length && nodes[child + 1].f < nodes[child].f) child++;
            if (nodes[child].f >= last.f) break;
            nodes[i] = nodes[child];
        }
        nodes[i] = last;
        return top;
    }
}

export async function findRoute(bot, x, y, z, options = {}) {
    /**
     * Find a safe route for your own code to follow, without moving: through open air and through rock, in steps to a cell beside, at most one up or down. It only looks. Never touches lava or fire, and goes round water, falling blocks, chests and spawners. Use this instead of writing a path search: it is far faster.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} x, the x coordinate of the cell your feet should end in.
     * @param {number} y, the y coordinate of that cell.
     * @param {number} z, the z coordinate of that cell.
     * @param {object} options, all optional: {from: position to start from (default your feet), near: how far from the goal is good enough (default 0), dig: false to only walk, place: false to never need a block for a floor, water: true to allow water, sealed: true for a tunnel closed on all sides, keep: [names of blocks not to dig], avoid: [positions, or boxes {x1, y1, z1, x2, y2, z2}, to stay out of], max_seconds: time to search (default 3)}
     * @returns {Promise<object>} {status, steps, seconds, digs, places, reason, end}. status is 'found', 'partial' (the search ran out of time or cells: steps lead to the nearest cell found), 'blocked' (there is no such route: steps lead to the nearest cell, reason says what is in the way) or 'interrupted'. Each step is {x, y, z, dig, place, close}: the cell for your feet, the blocks to dig first ({x, y, z, name}, in order), the cells that need a block for a floor, and for sealed the open cells to fill once you stand there. seconds is about how long it takes to do.
     * @example
     * const route = await skills.findRoute(bot, 120, 40, -35, {keep: ['diamond_ore']});
     * for (const step of route.steps) {
     *     for (const b of step.dig) if (!await skills.breakBlockAt(bot, b.x, b.y, b.z)) return;
     *     for (const p of step.place) await skills.placeBlock(bot, 'cobblestone', p.x, p.y, p.z);
     *     await bot.pathfinder.goto(new goals.GoalBlock(step.x, step.y, step.z));
     *     for (const p of step.close) await skills.placeBlock(bot, 'cobblestone', p.x, p.y, p.z);
     * }
     **/
    // options come from generated code, through a proxy: read each once
    const wanted = { near: Number(options?.near ?? 0), dig: options?.dig !== false, place: options?.place !== false, water: options?.water === true, sealed: options?.sealed === true };
    let max_ms = Math.min(20, Number(options?.max_seconds ?? 3) || 3) * 1000;
    const from = options?.from ?? bot.entity.position.offset(0, 0.01, 0);
    const start = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) };
    const goal = { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
    if (![goal.x, goal.y, goal.z, start.x, start.y, start.z, wanted.near].every(Number.isFinite)) {
        log(bot, `findRoute needs numbers, given x:${x} y:${y} z:${z}.`);
        return { status: 'blocked', steps: [], seconds: 0, digs: 0, places: 0, reason: 'no coordinates', end: start };
    }
    const boxes = [...(options?.avoid ?? [])].map(a => ({
        x1: Math.floor(Math.min(a.x1 ?? a.x, a.x2 ?? a.x)), x2: Math.floor(Math.max(a.x1 ?? a.x, a.x2 ?? a.x)),
        y1: Math.floor(Math.min(a.y1 ?? a.y, a.y2 ?? a.y)), y2: Math.floor(Math.max(a.y1 ?? a.y, a.y2 ?? a.y)),
        z1: Math.floor(Math.min(a.z1 ?? a.z, a.z2 ?? a.z)), z2: Math.floor(Math.max(a.z1 ?? a.z, a.z2 ?? a.z)),
    }));
    const shut = (cx, cy, cz) => boxes.some(b => cx >= b.x1 && cx <= b.x2 && cy >= b.y1 && cy <= b.y2 && cz >= b.z1 && cz <= b.z2);
    const cell = reader(bot, new Set(options?.keep ?? []));
    const refused = new Map(); // what kept the search out, by cell: said when there is no route
    const refuse = (why, cx, cy, cz) => { refused.set(cellKey(cx, cy, cz), why); return Infinity; };

    // what it costs to have a cell open, in seconds. kept: a cell is asked for by many steps
    const costs = new Map();
    const openCost = (cx, cy, cz) => {
        const key = cellKey(cx, cy, cz);
        let cost = costs.get(key);
        if (cost === undefined) costs.set(key, cost = countOpenCost(cx, cy, cz));
        return cost;
    };
    const countOpenCost = (cx, cy, cz) => {
        const here = cell(cx, cy, cz);
        if (shut(cx, cy, cz)) return refuse('places to stay out of', cx, cy, cz);
        if (here.kind === WATER ? !wanted.water : here.kind > WATER) return refuse(REASON[here.kind], cx, cy, cz);
        if (here.kind === SOLID && !wanted.dig) return refuse('rock, with digging off', cx, cy, cz);
        let cost = here.kind === SOLID ? here.dig : here.kind === WATER ? WALK : 0;
        for (const [dx, dy, dz] of AROUND) {
            const beside = cell(cx + dx, cy + dy, cz + dz);
            // lava runs in from beside and above, and the bot could step into what is under it
            if (beside.kind === DEADLY) return refuse(REASON[DEADLY], cx + dx, cy + dy, cz + dz);
            if (here.kind === SOLID) {
                if (beside.kind === WATER && dy >= 0 && !wanted.water) return refuse(REASON[WATER], cx + dx, cy + dy, cz + dz);
                if (beside.kind === UNLOADED) return refuse(REASON[UNLOADED], cx + dx, cy + dy, cz + dz);
                if (dy === 1 && beside.loose) return refuse('sand or gravel that would fall in', cx + dx, cy + dy, cz + dz);
            }
            if (wanted.sealed && beside.kind !== SOLID && beside.kind !== KEEP) cost += PLACE;
        }
        return cost;
    };
    const holds = (cx, cy, cz) => { const kind = cell(cx, cy, cz).kind; return kind === SOLID || kind === KEEP; };
    // the floor of a step: 0 when there is one, PLACE where one can be put, or Infinity
    const floorCost = (nx, ny, nz, level) => {
        const floor = cell(nx, ny - 1, nz);
        if (holds(nx, ny - 1, nz)) return floor.bad_floor ? refuse(floor.name, nx, ny - 1, nz) : 0;
        if (floor.kind === WATER && wanted.water) return 0;
        if (floor.kind !== OPEN && floor.kind !== WATER) return refuse(REASON[floor.kind], nx, ny - 1, nz);
        if (!wanted.place) return refuse('drops, with placing off', nx, ny - 1, nz);
        // it is put against the floor the bot stands on, or something else beside it
        if (level || AROUND.some(([dx, dy, dz]) => dy <= 0 && holds(nx + dx, ny - 1 + dy, nz + dz))) return PLACE;
        return refuse('drops with nothing to build on', nx, ny - 1, nz);
    };

    // seconds are at least this: every step is one block across, so the way is as long as the longer of the two
    const apart = (n) => Math.max(Math.abs(n.x - goal.x) + Math.abs(n.z - goal.z), Math.abs(n.y - goal.y));
    // A search that hopes for open air all the way, where it is rock, looks at everything before it gets there. So
    // it hopes for what lies on the straight line, and a fifth more: on a way with much lava that was 9 times as fast
    // for a route 1.5 % longer
    let looked = 0, digging = 0;
    for (let i = 0; i <= 40 && wanted.dig; i++) {
        const on = (a, b) => Math.round(a + (b - a) * i / 40);
        const { kind, dig } = cell(on(start.x, goal.x), on(start.y, goal.y), on(start.z, goal.z));
        if (kind === UNLOADED) continue;
        looked++;
        if (kind === SOLID) digging += Math.min(dig, 2);
    }
    const HOPE = 1.2 * (WALK + (looked > 0 ? 2 * digging / looked : 0));
    const heap = new Heap(), best = new Map(), closed = new Set();
    const first = { x: start.x, y: start.y, z: start.z, g: 0, f: 0, prev: null };
    heap.push(first);
    best.set(cellKey(start.x, start.y, start.z), 0);
    // a goal nobody can stand in (lava beside it, bedrock, a block to keep) is known at once. Looking for a way to it
    // would go through everything there is, so only the nearest cell is looked for, and not for long
    let goal_shut = null;
    if (wanted.near < 1 && cellKey(goal.x, goal.y, goal.z) !== cellKey(start.x, start.y, start.z) && cell(goal.x, goal.y, goal.z).kind !== UNLOADED &&
        openCost(goal.x, goal.y, goal.z) + openCost(goal.x, goal.y + 1, goal.z) + floorCost(goal.x, goal.y, goal.z, true) === Infinity) {
        goal_shut = [...refused.values()][0];
        max_ms = Math.min(max_ms, 300);
    }
    const reach = (n) => Math.hypot(n.x - goal.x, n.y - goal.y, n.z - goal.z);
    let nearest = first, status = 'blocked', slice = performance.now();
    const began = slice;
    while (heap.nodes.length > 0) {
        if (closed.size % 64 === 0 && performance.now() - slice > 25) {
            // the reflexes and the connection get their turn between slices
            await new Promise(resolve => setTimeout(resolve, 0));
            slice = performance.now();
            if (bot.interrupt_code) { status = 'interrupted'; break; }
            if (slice - began > max_ms) { status = 'partial'; break; }
        }
        const node = heap.pop(), key = cellKey(node.x, node.y, node.z);
        if (closed.has(key)) continue;
        if (closed.size >= MAX_CELLS) { status = 'partial'; break; }
        closed.add(key);
        if (reach(node) < reach(nearest)) nearest = node;
        if (reach(node) <= wanted.near) { status = 'found'; break; }
        for (const [dx, dz] of FLAT) for (let dy = -1; dy <= 1; dy++) {
            const nx = node.x + dx, ny = node.y + dy, nz = node.z + dz, next_key = cellKey(nx, ny, nz);
            if (closed.has(next_key)) continue;
            const cut = cellsOfStep(node.x, node.y, node.z, nx, ny, nz);
            // not through the floor of the steps just taken, which is the way back, and not onto a cell they opened
            let g = node.g + WALK + (dy > 0 ? CLIMB : 0);
            for (let back = node, n = 0; back && n < 4; back = back.prev, n++) {
                if (cut.some(([cx, cy, cz]) => cx === back.x && cy === back.y - 1 && cz === back.z)) g = Infinity;
                if (back.prev && cellsOfStep(back.prev.x, back.prev.y, back.prev.z, back.x, back.y, back.z)
                    .some(([cx, cy, cz]) => cx === nx && cy === ny - 1 && cz === nz)) g = Infinity;
            }
            for (const [cx, cy, cz] of cut) if (g !== Infinity) g += openCost(cx, cy, cz);
            if (g !== Infinity) g += floorCost(nx, ny, nz, dy === 0);
            if (g === Infinity || g >= (best.get(next_key) ?? Infinity)) continue;
            best.set(next_key, g);
            const next = { x: nx, y: ny, z: nz, g, f: 0, prev: node };
            next.f = g + HOPE * apart(next);
            heap.push(next);
        }
    }
    if (goal_shut && status === 'partial') status = 'blocked';

    const nodes = [];
    for (let n = nearest; n.prev; n = n.prev) nodes.unshift(n);
    const opened = new Set([cellKey(start.x, start.y, start.z), cellKey(start.x, start.y + 1, start.z)]);
    const cuts = nodes.map(n => cellsOfStep(n.prev.x, n.prev.y, n.prev.z, n.x, n.y, n.z));
    for (const cut of cuts) for (const c of cut) opened.add(cellKey(...c));
    const built = new Set(), dug = new Set();
    const steps = nodes.map((n, i) => {
        const step = { x: n.x, y: n.y, z: n.z, dig: [], place: [], close: [] };
        const floor = cellKey(n.x, n.y - 1, n.z), gone = dug.has(floor); // a long way round can cross itself
        for (const [cx, cy, cz] of cuts[i]) {
            const key = cellKey(cx, cy, cz);
            if (cell(cx, cy, cz).kind === SOLID && !dug.has(key)) step.dig.push({ x: cx, y: cy, z: cz, name: cell(cx, cy, cz).name });
            dug.add(key);
        }
        if ((gone || !holds(n.x, n.y - 1, n.z)) && !built.has(floor) && !(wanted.water && cell(n.x, n.y - 1, n.z).kind === WATER)) {
            step.place.push({ x: n.x, y: n.y - 1, z: n.z });
            built.add(floor);
        }
        if (wanted.sealed) for (const [cx, cy, cz] of cuts[i]) for (const [dx, dy, dz] of AROUND) {
            const key = cellKey(cx + dx, cy + dy, cz + dz);
            if (opened.has(key) || built.has(key) || holds(cx + dx, cy + dy, cz + dz)) continue;
            step.close.push({ x: cx + dx, y: cy + dy, z: cz + dz });
            built.add(key);
        }
        return step;
    });
    const digs = steps.reduce((sum, step) => sum + step.dig.length, 0);
    const places = steps.reduce((sum, step) => sum + step.place.length + step.close.length, 0);
    const counts = new Map();
    for (const why of refused.values()) counts.set(why, (counts.get(why) ?? 0) + 1);
    const in_the_way = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([why]) => why).join('; ');
    const reason = status === 'found' ? null : status === 'interrupted' ? 'interrupted'
        : goal_shut ? `nobody can stand at the goal: ${goal_shut} there. Give another, or a \`near\``
        : status === 'partial' ? (closed.size >= MAX_CELLS ? `no whole route in the ${MAX_CELLS} cells searched` : `no whole route in ${max_ms / 1000} s of searching`) : `no route: in the way are ${in_the_way || 'nothing but rock'}`;
    const end = { x: nearest.x, y: nearest.y, z: nearest.z };
    const seconds = Math.round(nearest.g * 10) / 10;
    log(bot, (status === 'found' ? `Route to ${end.x}, ${end.y}, ${end.z}` : `No whole route to ${goal.x}, ${goal.y}, ${goal.z} (${reason}). The nearest cell is ${end.x}, ${end.y}, ${end.z}`) +
        `: ${steps.length} steps, ${digs} blocks to dig, ${places} to place, about ${seconds} s.`);
    return { status, steps, seconds, digs, places, reason, end };
}
