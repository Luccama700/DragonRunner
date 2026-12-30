// Obsidian and the Nether portal: from a lava pool and a bucket of water to standing in the Nether.
// The skills are re-exported by skills.js. What else is exported here is for the unit tests.
import * as skills from './skills.js';
import * as world from './world.js';
import { findSeenBlocks, isHonest, isKnown, knowsMob, lookAround, mobNote } from './sight.js';
import Vec3 from 'vec3';
import { foodFirst, foodWays, mealsShort, fortressFirst, fortressFirstLine, FORTRESS_NEAR, FORTRESS_MEALS } from './nether.js';
import { approach, canSeal, closeIn, digsClosed, enemyNear, isBad, isDeep, nap, tunnelTo } from './closed.js';

const UP = new Vec3(0, 1, 0);
const DOWN = new Vec3(0, -1, 0);
const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
const EYE = 1.62;
const DIG_REACH = 4.4; // a hair inside the 4.5 the server allows
const OBSIDIAN_PICKS = ['netherite_pickaxe', 'diamond_pickaxe'];
// what holes are filled and corners are held with, the cheapest first
const FILLERS = ['cobblestone', 'cobbled_deepslate', 'netherrack', 'dirt', 'andesite', 'diorite', 'granite', 'tuff', 'stone', 'deepslate', 'blackstone', 'basalt', 'oak_planks', 'spruce_planks', 'birch_planks'];
// a click on one of these opens or uses it instead of placing a block against it, and none of them is dug away
const KEEP = /chest|barrel|furnace|smoker|crafting_table|_bed$|door|fence_gate|button|lever|anvil|shulker|spawner|bedrock|portal|obsidian/;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const nameAt = (bot, pos) => bot.blockAt(pos, false)?.name;
const isSolid = (bot, pos) => bot.blockAt(pos, false)?.boundingBox === 'block';
const isLava = (bot, pos) => nameAt(bot, pos) === 'lava';
const isWater = (bot, pos) => skills.isWaterBlock(bot.blockAt(pos, false));
const isSource = (bot, pos) => bot.blockAt(pos, false)?.metadata === 0;
const isOpen = (bot, pos) => {
    const block = bot.blockAt(pos, false);
    return !!block && block.boundingBox !== 'block' && !/lava|fire|powder_snow|cobweb|cactus|berry/.test(block.name);
};
// nothing there that stops a look or a block: a flower or lichen has no body, but a bucket is emptied against it
const isFree = (bot, pos) => /^(cave_|void_)?air$|^water$|^lava$|^bubble_column$|^fire$|^nether_portal$/.test(nameAt(bot, pos) ?? '');
const isDry = (bot, pos) => isOpen(bot, pos) && !isWater(bot, pos);
const count = (bot, name) => world.getInventoryCounts(bot)[name] || 0;
const carried = (bot, names) => names.map(name => bot.inventory.items().find(item => item.name === name)).find(Boolean) ?? null;
const eyes = (bot) => bot.entity.position.offset(0, EYE, 0);
const at = (pos) => `(${pos.x}, ${pos.y}, ${pos.z})`;

/** The cell the bot's feet are in. A little is added to y: on the edge of a block it stands a hair lower. */
function feetCell(bot) {
    const p = bot.entity.position;
    return new Vec3(Math.floor(p.x), Math.floor(p.y + 0.2), Math.floor(p.z));
}

async function until(bot, check, ms) {
    const end = Date.now() + ms;
    while (!check()) {
        if (bot.interrupt_code || Date.now() > end) return check();
        await sleep(50);
    }
    return true;
}

// ---- standing and walking beside lava ----

/**
 * Whether the bot may stand with its feet in this cell: a solid floor, room for the body, and no lava that could
 * touch it. With `edge` lava level with the floor beside it is allowed: the walk sneaks, and does not go over an edge.
 */
export function safeToStandAt(bot, cell, edge = false) {
    if (!isOpen(bot, cell) || !isOpen(bot, cell.plus(UP)) || !isSolid(bot, cell.plus(DOWN))) return false;
    if (/magma|campfire|cactus/.test(nameAt(bot, cell.plus(DOWN)))) return false;
    if (isLava(bot, cell.offset(0, 2, 0))) return false;
    for (const side of SIDES) {
        if (isLava(bot, cell.plus(side)) || isLava(bot, cell.plus(side).plus(UP))) return false;
        if (!edge && isLava(bot, cell.plus(side).plus(DOWN))) return false;
    }
    return true;
}

/** The shortest walk over safe cells, a step up or down at a time, to one that passes the test, or null. */
export function safeRoute(bot, from, test, range = 14) {
    for (const edge of [false, true]) {
        const came = new Map([[from.toString(), null]]);
        const queue = [from];
        for (let i = 0; i < queue.length && i < 900; i++) {
            const cell = queue[i];
            if (test(cell)) {
                const path = [];
                for (let c = cell; c; c = came.get(c.toString())) path.unshift(c);
                return path.slice(1);
            }
            for (const side of SIDES) for (const dy of [0, 1, -1]) {
                const next = cell.plus(side).offset(0, dy, 0);
                const key = next.toString();
                if (came.has(key) || next.distanceTo(from) > range || !safeToStandAt(bot, next, edge)) continue;
                if (dy === 1 && !isOpen(bot, cell.offset(0, 2, 0))) continue;
                if (dy === -1 && !isOpen(bot, next.offset(0, 2, 0))) continue;
                came.set(key, cell);
                queue.push(next);
            }
        }
    }
    return null;
}

/**
 * Walks to the middle of a cell beside this one by the controls, sneaking on the level so as not to go over an edge.
 * With `through` it only passes the cell on its way, at a walk.
 */
async function stepTo(bot, cell, ms = 4000, done = () => false, through = false) {
    const end = Date.now() + ms;
    const off = () => Math.hypot(cell.x + 0.5 - bot.entity.position.x, cell.z + 0.5 - bot.entity.position.z);
    const there = () => off() < (through ? 0.35 : 0.2) && Math.abs(bot.entity.position.y - cell.y) < (isWater(bot, cell) ? 0.6 : 0.1);
    try {
        while (Date.now() < end && !bot.interrupt_code && !done()) {
            if (there()) return true;
            const p = bot.entity.position;
            const low = cell.y - p.y > 0.3;
            const high = p.y - cell.y > 0.5;
            await bot.lookAt(new Vec3(cell.x + 0.5, p.y + EYE, cell.z + 0.5), true);
            bot.setControlState('sneak', !through && !low && !high && !isWater(bot, feetCell(bot)));
            bot.setControlState('jump', low);
            bot.setControlState('forward', off() > 0.12);
            await sleep(50);
        }
        return done() || there();
    } finally {
        bot.clearControlStates();
    }
}

/** Whether there is lava within two blocks of a cell, level with its floor or higher. */
function lavaNear(bot, cell) {
    for (let dx = -2; dx <= 2; dx++) for (let dy = -1; dy <= 2; dy++) for (let dz = -2; dz <= 2; dz++)
        if (isLava(bot, cell.offset(dx, dy, dz))) return true;
    return false;
}

/** Follows the safe route to a cell that passes the test. */
async function walkSafely(bot, test) {
    for (let tries = 0; tries < 3 && !bot.interrupt_code; tries++) {
        const path = safeRoute(bot, feetCell(bot), test);
        if (!path) return false;
        let arrived = true;
        for (const cell of path) {
            const through = cell !== path.at(-1) && !lavaNear(bot, cell);
            if (!safeToStandAt(bot, cell, true) || !await stepTo(bot, cell, 4000, undefined, through)) { arrived = false; break; }
        }
        if (arrived) return true;
    }
    return false;
}

/** Gets to a cell from anywhere: the safe walk when it is near, the pathfinder when it is not. */
/** open: out of a closed tunnel too, where the cell can only be outside it: a portal is never built or stood before in the tunnel itself. */
async function goToCell(bot, cell, open = false) {
    if (feetCell(bot).equals(cell)) return await stepTo(bot, cell);
    if (feetCell(bot).distanceTo(cell) < 10 && await walkSafely(bot, c => c.equals(cell))) return true;
    if (bot.interrupt_code) return false;
    try {
        await skills.goToPosition(bot, cell.x + 0.5, cell.y, cell.z + 0.5, 0.3, open);
    } catch (err) { /* told by where the bot is */ }
    bot.pathfinder.setGoal(null);
    if (bot.interrupt_code) return false;
    return await stepTo(bot, cell) || await walkSafely(bot, c => c.equals(cell));
}

// ---- hands ----

/** Puts a block into a cell from where the bot stands, against whatever solid block is beside the cell. */
async function putBlock(bot, names, cell) {
    for (const side of [DOWN, ...SIDES, UP]) {
        if (isSolid(bot, cell)) return true;
        if (bot.interrupt_code) return false;
        const against = bot.blockAt(cell.plus(side), false);
        if (against?.boundingBox !== 'block' || (KEEP.test(against.name) && !against.name.includes('obsidian'))) continue;
        const item = carried(bot, names);
        if (!item) return false;
        try {
            await bot.equip(item, 'hand');
            await bot.placeBlock(against, side.scaled(-1));
        } catch (err) { /* told by the block */ }
        await until(bot, () => isSolid(bot, cell), 300);
    }
    return isSolid(bot, cell);
}

/** Jumps and puts a block under the feet. The bot then stands one block higher, out of any water on the floor. */
async function stepOnBlock(bot, cell) {
    const item = carried(bot, FILLERS);
    if (!item) return false;
    for (let tries = 0; tries < 3 && !bot.interrupt_code && !isSolid(bot, cell); tries++) {
        const floor = bot.blockAt(cell.plus(DOWN), false);
        await bot.equip(item, 'hand');
        await bot.lookAt(cell.offset(0.5, 0, 0.5), true);
        bot.setControlState('jump', true);
        for (let tick = 0; tick < 12; tick++) {
            await bot.waitForTicks(1);
            if (bot.entity.position.y < cell.y + 1) continue;
            bot.setControlState('jump', false);
            try { await bot.placeBlock(floor, UP); } catch (err) { /* told by the block */ }
            break;
        }
        bot.setControlState('jump', false);
        await until(bot, () => bot.entity.onGround, 1000);
    }
    return isSolid(bot, cell) && feetCell(bot).equals(cell.plus(UP));
}

/** The cells a line from one point to another goes through, in order, without the first. */
function cellsAlong(from, to) {
    const cells = [];
    const steps = Math.ceil(from.distanceTo(to) / 0.04);
    for (let i = 1; i <= steps; i++) {
        const cell = from.plus(to.minus(from).scaled(i / steps)).floored();
        if (!cells.length || !cells.at(-1).equals(cell)) cells.push(cell);
    }
    return cells;
}

const AROUND = [new Vec3(0, 0, 0), ...[0.07, -0.07].flatMap(d => [new Vec3(d, 0, 0), new Vec3(0, d, 0), new Vec3(0, 0, d)])];

/** Whether a line keeps a little away from every block but the one it is meant for. One that grazes an edge ends there on the server. */
function clearOf(bot, from, to, meant = null) {
    const far = from.distanceTo(to);
    for (let d = 0; d < far; d += 0.05) {
        const p = from.plus(to.minus(from).scaled(d / far));
        if (AROUND.map(off => p.plus(off).floored()).some(c => !isFree(bot, c) && !(meant && c.equals(meant)))) return false;
    }
    return true;
}

/** The nth of the points to look at that keep clear of edges, or of all of them when there is none so good. */
function nthAim(bot, eye, aims, nth) {
    let good = 0;
    for (const { aim, meant } of aims) if (clearOf(bot, eye, aim, meant) && good++ === nth) return aim;
    return aims[nth % (aims.length || 1)]?.aim ?? null;
}

/**
 * Where to look to empty a bucket into a cell: a point on a block beside it, on the side toward the cell, that the
 * eyes see through the cell. The server follows the look to the first block and fills the cell before it.
 * `nth` is for another try: the next best point.
 */
export function pourAim(bot, eye, cell, nth = 0) {
    const middle = cell.offset(0.5, 0.5, 0.5);
    const aims = [];
    for (const side of [DOWN, ...SIDES, UP]) {
        if (!isSolid(bot, cell.plus(side)) || KEEP.test(nameAt(bot, cell.plus(side)).replace('obsidian', ''))) continue;
        const across = [new Vec3(1, 0, 0), UP, new Vec3(0, 0, 1)].filter(axis => axis.dot(side) === 0);
        for (const a of [0, 0.2, -0.2, 0.35, -0.35]) for (const b of [0, 0.2, -0.2, 0.35, -0.35]) {
            const aim = middle.plus(side.scaled(0.52)).plus(across[0].scaled(a)).plus(across[1].scaled(b));
            if (eye.distanceTo(aim) > DIG_REACH) continue;
            const way = cellsAlong(eye, aim);
            if (!way.at(-1)?.equals(cell.plus(side)) || !way.at(-2)?.equals(cell) || way.slice(0, -1).some(c => !isFree(bot, c))) continue;
            // the middle of the face, so that a hair's push does not matter
            aims.push({ aim, off: Math.abs(a) + Math.abs(b), meant: cell.plus(side) });
        }
    }
    return nthAim(bot, eye, aims.sort((a, b) => a.off - b.off), nth);
}

/** A point of the liquid in a cell that the eyes see with no block before it, or null. */
export function liquidAim(bot, eye, cell, nth = 0) {
    const aims = [];
    for (const y of [0.5, 0.75, 0.2]) for (const x of [0.5, 0.25, 0.75, 0.1, 0.9]) for (const z of [0.5, 0.25, 0.75, 0.1, 0.9]) {
        const aim = cell.offset(x, y, z);
        if (eye.distanceTo(aim) <= DIG_REACH && cellsAlong(eye, aim).every(c => isFree(bot, c))) aims.push({ aim, meant: null });
    }
    return nthAim(bot, eye, aims, nth);
}

/** Uses a bucket on a point and waits until the check says it did what it was for. The point is looked for each time. */
async function useBucket(bot, bucket, aim, check) {
    for (let tries = 0; tries < 3 && !bot.interrupt_code && !check(); tries++) {
        const item = carried(bot, [bucket]);
        if (!item) return check();
        await bot.equip(item, 'hand');
        // a moment after a sneak the eyes are still low, for the server and for lookAt: aimed from there the water of
        // the first portal cast went into the cell behind the one meant, and the bucket was empty
        await until(bot, () => !(bot.entity.eyeHeight < 1.6), 600);
        const point = aim(tries);
        if (!point) return check();
        await bot.lookAt(point, true);
        await bot.waitForTicks(2); // the look has reached the server before the bucket is used
        bot.activateItem();
        await until(bot, check, 800);
        bot.deactivateItem();
    }
    return check();
}

/** Pours the water bucket out onto the floor of a cell. The place is kept, so that a later call can take it back. */
async function pourWater(bot, cell) {
    const had = count(bot, 'water_bucket');
    const poured = await useBucket(bot, 'water_bucket', (nth) => pourAim(bot, eyes(bot), cell, nth), () => isWater(bot, cell) && isSource(bot, cell));
    // gone from the bucket but not where it was meant to go: it is taken back from wherever it is
    const spring = poured ? cell : count(bot, 'water_bucket') < had &&
        bot.findBlocks({ point: cell, matching: bot.registry.blocksByName.water.id, maxDistance: 4, count: 200 }).find(c => isSource(bot, c));
    if (spring) bot.poured_water = { position: spring, dimension: bot.game.dimension };
    if (spring && !poured) await recoverWater(bot);
    return poured;
}

/** Takes the poured water back into the bucket, and waits until what ran from it is gone. */
async function takeWaterBack(bot) {
    const poured = bot.poured_water;
    if (!poured) return true;
    if (poured.dimension !== bot.game.dimension || !bot.blockAt(poured.position, false)) return false;
    const cell = poured.position;
    if (isWater(bot, cell) && isSource(bot, cell)) {
        const had = count(bot, 'water_bucket');
        if (!await useBucket(bot, 'bucket', (nth) => liquidAim(bot, eyes(bot), cell, nth), () => count(bot, 'water_bucket') > had)) return false;
    }
    bot.poured_water = null;
    await until(bot, () => !bot.findBlocks({ point: cell, matching: bot.registry.blocksByName.water.id, maxDistance: 5, count: 1 }).length, 4000);
    return true;
}

/** Takes back the water of a call that was cut short, if it is still there and near. */
async function recoverWater(bot) {
    if (!bot.poured_water) return;
    const { position, dimension } = bot.poured_water;
    if (dimension !== bot.game.dimension || position.distanceTo(bot.entity.position) > 32 || !isWater(bot, position)) {
        bot.poured_water = null;
        return;
    }
    if (!liquidAim(bot, eyes(bot), position)) await walkSafely(bot, c => liquidAim(bot, c.offset(0.5, EYE, 0.5), position));
    await takeWaterBack(bot);
}

/**
 * One plain dig, standing still. Nothing is touched while it lasts: a changed look, item or step starts the server's
 * count again, and in the live run digs that were steered hung for a minute each.
 */
export async function digStill(bot, cell, tool = null) {
    bot.clearControlStates();
    await until(bot, () => bot.entity.onGround, 1000);
    const block = bot.blockAt(cell);
    if (!block || isFree(bot, cell)) return true;
    if (tool) await bot.equip(tool, 'hand');
    else await bot.tool.equipForBlock(block);
    if (bot.interrupt_code) return false;
    const limit = setTimeout(() => bot.stopDigging(), bot.digTime(block) * 1.5 + 3000);
    try {
        await bot.dig(block, true);
    } catch (err) { /* told by the block */ } finally {
        clearTimeout(limit);
    }
    return bot.blockAt(cell)?.name !== block.name;
}

// ---- obsidian ----

/** Whether a line from the eyes reaches a block with nothing solid before it. */
function seesBlock(bot, eye, cell) {
    return [[0.5, 0.98, 0.5], [0.5, 0.5, 0.5]].some(([x, y, z]) => {
        const aim = cell.offset(x, y, z);
        const far = eye.distanceTo(aim);
        if (far > DIG_REACH) return false;
        for (let d = 0; d < far; d += 0.08) {
            const p = eye.plus(aim.minus(eye).scaled(d / far)).floored();
            if (p.equals(cell)) return true;
            if (isSolid(bot, p)) return false;
        }
        return true;
    });
}

/** Obsidian that is part of a portal, lit or built by the bot, is not for mining. */
function inPortal(bot, cell) {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++)
        if (nameAt(bot, cell.offset(dx, dy, dz)) === 'nether_portal') return true;
    return (bot.portal_frames ?? []).some(frame => frame.dimension === bot.game.dimension && frame.cells.some(c => c.equals(cell)));
}

/**
 * What becomes of the drop when this obsidian is dug: 'dry' when it lands on a solid floor, at most four blocks down,
 * with no lava at its sides on the way,
 * 'wet' when lava is there but water stands over or beside the block, which gets into the hole before the drop is down
 * and turns the lava to obsidian, and 'burns' when lava gets it.
 */
export function dropFate(bot, cell) {
    const lava = [DOWN, UP, ...SIDES].some(side => isLava(bot, cell.plus(side)));
    if (!lava) {
        let under = cell.plus(DOWN);
        for (let i = 0; i < 4 && isDry(bot, under) && !SIDES.some(side => isLava(bot, under.plus(side))); i++) under = under.plus(DOWN);
        return isSolid(bot, under) ? 'dry' : 'falls';
    }
    return [UP, ...SIDES].some(side => isWater(bot, cell.plus(side))) ? 'wet' : 'burns';
}

/** The obsidian that can be dug from here and whose drop is kept, the nearest to `near` first. */
export function obsidianInReach(bot, eye, fate, near = eye) {
    const found = [];
    const base = eye.floored();
    for (let dx = -5; dx <= 5; dx++) for (let dy = -5; dy <= 4; dy++) for (let dz = -5; dz <= 5; dz++) {
        const cell = base.offset(dx, dy, dz);
        if (nameAt(bot, cell) !== 'obsidian') continue;
        if (dx === 0 && dz === 0 && dy < 0) continue; // the floor it stands on
        if (dropFate(bot, cell) !== fate || inPortal(bot, cell) || !seesBlock(bot, eye, cell)) continue;
        found.push(cell);
    }
    return found.sort((a, b) => a.distanceTo(near) - b.distanceTo(near));
}

/**
 * Places to work a pool or a field of obsidian from, best first. The bot stands on `stand`, on the shore and level with
 * the top of the pool; `pool` is the pool's block beside it, and water poured on top of that runs over the pool.
 * Counts what is in reach from one block above `stand`, which is where the bot works from while the water runs.
 */
export function poolSpots(bot, surface, wanted, from) {
    const ready = new Set(), lava = new Set();
    for (const cell of surface) {
        if (!isOpen(bot, cell.plus(UP))) continue;
        if (nameAt(bot, cell) === 'obsidian') { if (!inPortal(bot, cell)) ready.add(cell.toString()); }
        else if (isLava(bot, cell) && isSource(bot, cell)) lava.add(cell.toString());
    }
    const spots = new Map();
    for (const pool of surface) {
        if (!ready.has(pool.toString()) && !lava.has(pool.toString())) continue;
        for (const side of SIDES) {
            const stand = pool.plus(side).plus(UP);
            const key = stand.toString();
            if (spots.has(key)) continue;
            if (!safeToStandAt(bot, stand, true) || !isDry(bot, stand) || !isDry(bot, stand.plus(UP))) continue;
            let dry = 0, all = 0;
            for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
                if (dx * dx + dz * dz > 12) continue;
                const cell = stand.offset(dx, -1, dz);
                const is_ready = ready.has(cell.toString());
                if (!is_ready && !lava.has(cell.toString())) continue;
                all++;
                if (is_ready && dropFate(bot, cell) === 'dry') dry++;
            }
            // the pour takes a floor beside the shore: one block of the pool is lost to it if that is lava
            const room = isDry(bot, stand.offset(0, 2, 0));
            const yields = Math.max(dry, room ? all - 1 : 0);
            if (yields < 1) continue;
            const walk = Math.abs(stand.x - from.x) + Math.abs(stand.z - from.z) + 2 * Math.abs(stand.y - from.y);
            // a dig is 9 s and a second place costs a walk and a pour, some 15 s: a full reach is worth a longer way
            spots.set(key, { stand, pool, dry, all, room, score: Math.min(yields, wanted) * 4 + Math.min(dry, wanted) - walk * 0.5 });
        }
    }
    return [...spots.values()].sort((a, b) => b.score - a.score);
}

/**
 * Places to dig obsidian from that is no floor: the pillars of a ruined portal, a wall. Same as poolSpots, but the bot
 * stands anywhere safe and dry with some of it in reach, and nothing is poured.
 */
export function readySpots(bot, obsidian, wanted, from) {
    const spots = new Map();
    const near = [...obsidian].sort((a, b) => a.distanceTo(from) - b.distanceTo(from)).filter(cell => !inPortal(bot, cell)).slice(0, 40);
    for (const cell of near) for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = -4; dy <= 1; dy++) {
        const stand = cell.offset(dx, dy, dz);
        const key = stand.toString();
        if (spots.has(key) || !safeToStandAt(bot, stand) || !isDry(bot, stand) || !isDry(bot, stand.plus(UP))) continue;
        const eye = stand.offset(0.5, EYE, 0.5);
        const dry = near.filter(c => !(c.x === stand.x && c.z === stand.z && c.y < stand.y) && dropFate(bot, c) === 'dry' && seesBlock(bot, eye, c)).length;
        const walk = Math.abs(stand.x - from.x) + Math.abs(stand.z - from.z) + 2 * Math.abs(stand.y - from.y);
        spots.set(key, { stand, pool: cell, dry, all: dry, room: false, score: Math.min(dry, wanted) * 5 - walk * 0.5 });
    }
    return [...spots.values()].filter(spot => spot.dry > 0).sort((a, b) => b.score - a.score);
}

/** Obsidian lying about: walks to each over safe ground. Returns how many are left that it could not get to. */
async function fetchObsidian(bot) {
    const tried = new Map();
    const lying = () => Object.values(bot.entities).filter(e => e.name === 'item' && e.position.distanceTo(bot.entity.position) < 14 &&
        e.getDroppedItem?.()?.name === 'obsidian' && !isLava(bot, e.position.floored()));
    while (!bot.interrupt_code) {
        const me = bot.entity.position;
        const drop = lying().filter(e => (tried.get(e.id) ?? 0) < 2).sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
        if (!drop) break;
        tried.set(drop.id, (tried.get(drop.id) ?? 0) + 1);
        const p = drop.position;
        const close = (cell) => Math.abs(cell.x + 0.5 - p.x) < 1 && Math.abs(cell.z + 0.5 - p.z) < 1 && p.y > cell.y - 0.4 && p.y < cell.y + 1.8;
        if (await walkSafely(bot, close)) await until(bot, () => !drop.isValid, 1200);
    }
    return lying().length;
}

export async function collectObsidian(bot, num=10) {
    return await mineObsidian(bot, num);
}

/** What collectObsidian does. `enough` is asked before each block: with true it ends there, with its water taken back and the drops fetched. */
export async function mineObsidian(bot, num, enough = null) {
    /**
     * Collect obsidian (10 make a Nether portal): what is there already, or made from a lava pool with one water bucket.
     * From a dry block on the shore it pours the water, takes it back, digs what lies dry first and then what has lava
     * under it with the water running, so that no drop burns. Needs a diamond pickaxe, and for lava a water bucket and
     * 3 cobblestone or other cheap blocks. About 10 s a block. Call it again if it was interrupted: it goes on.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} num, the number of obsidian to collect. Defaults to 10.
     * @returns {Promise<boolean>} true if that many were collected.
     * @example
     * await skills.collectObsidian(bot, 10);
     **/
    const pick = () => carried(bot, OBSIDIAN_PICKS);
    if (!pick()) {
        skills.log(bot, `You need a diamond pickaxe to mine obsidian.`);
        return false;
    }
    if (bot.inventory.emptySlotCount() === 0 && !bot.inventory.items().some(item => item.name === 'obsidian' && item.count <= 64 - num)) {
        skills.log(bot, `Your inventory is full, there is no room for obsidian. Discard something first.`);
        return false;
    }
    for (const mode of ['unstuck', 'item_collecting', 'hunting', 'torch_placing', 'elbow_room']) bot.modes.pause(mode);
    const goal = count(bot, 'obsidian') + num;
    const missing = () => goal - count(bot, 'obsidian');
    const nether = String(bot.game.dimension).includes('nether');
    const failed = new Set();
    let left = 0, why = null;

    // what a call that was cut short left behind: its water, and the drops
    await recoverWater(bot);
    left = await fetchObsidian(bot);

    // digs what is in reach until enough is dug. The drops are fetched afterwards
    const digAll = async (fate, near, dug) => {
        while (!bot.interrupt_code && dug.count < dug.wanted) {
            if (enough?.()) { why = 'the time for it was up'; return; }
            const cell = obsidianInReach(bot, eyes(bot), fate, near).find(c => !failed.has(c.toString()));
            if (!cell) return;
            if (!pick()) { why = 'the pickaxe broke'; return; }
            if (await digStill(bot, cell, pick())) dug.count++;
            else if (!bot.interrupt_code) failed.add(cell.toString());
            if (fate === 'wet') await nap(bot, 600); // the water runs into the hole and hardens what is under it
        }
    };

    for (let round = 0; round < 12 && missing() > 0 && !bot.interrupt_code && !why; round++) {
        const has_water = !nether && count(bot, 'water_bucket') > 0 && carried(bot, FILLERS);
        const { obsidian, lava } = bot.registry.blocksByName;
        const surface = findSeenBlocks(bot, { matching: has_water ? [obsidian.id, lava.id] : [obsidian.id], maxDistance: 48, count: 3000 });
        const ready = surface.filter(cell => nameAt(bot, cell) === 'obsidian');
        const spots = [...poolSpots(bot, surface, missing(), bot.entity.position), ...readySpots(bot, ready, missing(), bot.entity.position)]
            .sort((a, b) => b.score - a.score)
            .filter(spot => !failed.has(spot.stand.toString()) && (spot.dry > 0 || (has_water && spot.room)));
        const spot = spots[0];
        if (!spot) {
            why = has_water ? 'no lava pool or obsidian with a safe shore within 48 blocks' :
                nether ? 'no dry obsidian in reach, and water does not work in the Nether' :
                    'no dry obsidian within 48 blocks, and to make it from lava you need a water bucket and a few cobblestone';
            break;
        }
        const { stand, pool } = spot;
        if (!nether && stand.distanceTo(bot.entity.position) > 6 && digsClosed(bot)) await approach(bot, stand, 4, 90);
        if (!await goToCell(bot, stand)) {
            failed.add(stand.toString());
            continue;
        }
        const before = count(bot, 'obsidian');
        const dug = { count: 0, wanted: missing() }; // drops picked up on the way are among those dug
        await digAll('dry', stand, dug);
        if (dug.count < dug.wanted && has_water && spot.room && !bot.interrupt_code && !why) {
            // one block up, so that the water runs under the bot and not against it: wet, a dig takes five times as long
            const spring = pool.plus(UP);
            const poured = await goToCell(bot, stand) && await stepOnBlock(bot, stand) &&
                (isSolid(bot, pool) || await putBlock(bot, FILLERS, pool)) && await pourWater(bot, spring);
            if (poured) {
                const made = () => obsidianInReach(bot, eyes(bot), 'dry').length + obsidianInReach(bot, eyes(bot), 'wet').length;
                for (let last = -1, tries = 0; tries < 6 && !bot.interrupt_code && (tries < 3 || made() !== last); tries++) {
                    last = made();
                    await nap(bot, 700);
                }
                // dry digs first, with the water back in the bucket: running water carries the drops off
                if (await takeWaterBack(bot)) {
                    await digAll('dry', spring, dug);
                    if (dug.count < dug.wanted && !why && obsidianInReach(bot, eyes(bot), 'burns').length > 0 && await pourWater(bot, spring)) {
                        await nap(bot, 2000);
                        await digAll('wet', spring, dug);
                        if (!bot.interrupt_code) await takeWaterBack(bot);
                    }
                }
            }
        }
        // the last drop is known, and down, only a moment after its block is gone. Missed, one more was dug to make up for it
        if (dug.count > 0 && !bot.interrupt_code) await nap(bot, 600);
        if (!bot.interrupt_code) left = await fetchObsidian(bot);
        if (count(bot, 'obsidian') === before) failed.add(stand.toString());
    }
    const got = num - missing();
    skills.log(bot, `Collected ${got} obsidian, you have ${count(bot, 'obsidian')}.` +
        (missing() > 0 && why ? ` Stopped: ${why}.` : '') +
        (left > 0 ? ` ${left} more lie where they could not be reached safely.` : '') +
        (bot.poured_water ? ` Your water is still poured out at ${at(bot.poured_water.position)}.` : ''));
    return missing() <= 0;
}

// ---- the portal ----
// A frame is given by its corner at floor level, the way it runs (`along`) and the way from the bot to it (`into`).
// u counts along it, v up from the floor: obsidian at u 1 and 2 of v 0 and 4, and at u 0 and 3 of v 1 to 3.

const FRAME = [[1, 0], [2, 0], [0, 1], [0, 2], [0, 3], [3, 1], [3, 2], [3, 3], [1, 4], [2, 4]];
const INSIDE = [[1, 1], [2, 1], [1, 2], [2, 2], [1, 3], [2, 3]];
export const frameCell = (site, u, v, out = 0) => site.corner.plus(site.along.scaled(u)).plus(site.into.scaled(-out)).offset(0, v, 0);

// Behind a frame that is cast: what buckets are emptied against at the top, and the two pillars that hold it
const WALL = [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [3, 0], [3, 1], [3, 2], [3, 3], [3, 4], [1, 4], [2, 4]];

/**
 * What it takes to build a frame here, in blocks to dig and to fill, or null when it can not be done safely.
 * With `cast`, blocks for the wall behind it too.
 */
export function frameCost(bot, site, cast = false, seen = new Map(), limit = Infinity) {
    // hundreds of places are compared, over the same few thousand blocks: each is looked at once
    const look = (u, v, out = 0) => {
        const cell = frameCell(site, u, v, out);
        const key = cell.x * 67108864 + cell.z * 4096 + cell.y; // no two cells of a world have the same
        let is = seen.get(key);
        if (!is) {
            // (r4) a cell that was never seen is taken for rock, as a tunnel takes it (digging.js): something to dig, and what is behind it is found out
            // there. Lava or water beside a cell count when they were seen, or are near enough to be heard (isKnown)
            const known = isKnown(bot, cell), block = known ? bot.blockAt(cell, false) : null;
            const wet = [new Vec3(0, 0, 0), UP, DOWN, ...SIDES].some(side => {
                const by = cell.plus(side);
                if (!isKnown(bot, by)) return false;
                const near = bot.blockAt(by, false);
                return !near || near.name === 'lava' || near.name === 'fire' || skills.isWaterBlock(near);
            });
            seen.set(key, is = known ? { cell, wet, name: block?.name, solid: block?.boundingBox === 'block', free: isFree(bot, cell),
                keep: KEEP.test(block?.name ?? '') && block.name !== 'obsidian', diggable: !!block?.diggable }
                : { cell, wet, name: 'unknown', solid: true, free: false, keep: false, diggable: true });
        }
        return is;
    };
    const dig = [], fill = [], wall = [];
    let have = 0;
    // a cell that has to be empty, or that obsidian has to go into
    const clear = ([u, v, out]) => {
        const is = look(u, v, out);
        if (is.wet || is.keep || is.name === 'obsidian') return false;
        if (is.free) return true;
        dig.push(is.cell);
        return is.diggable && dig.length - 50 < limit;
    };
    // the way in, two wide, before the frame itself: what is in the way is dug in this order
    if (![[1, 2, 1], [2, 2, 1], [1, 1, 1], [2, 1, 1], [1, 0, 1], [2, 0, 1]].every(clear)) return null;
    if (cast) {
        // room to see all of the frame from the ground, and the corners, which the water goes into
        for (const cell of [[1, 0, 2], [2, 0, 2], [1, 1, 2], [2, 1, 2], [1, 2, 2], [2, 2, 2]]) if (!clear(cell)) return null;
        for (const v of [4, 3, 2, 1, 0]) for (const u of v < 3 ? [0, 3] : [1, 2, 0, 3]) if (!clear([u, v, 1])) return null;
        if (![[3, 0], [0, 4], [3, 4]].every(clear)) return null;
    }
    for (const [u, v] of FRAME) {
        if (look(u, v).name === 'obsidian') have++;
        else if (!clear([u, v])) return null;
    }
    if (!INSIDE.every(clear)) return null;
    for (const [u, v] of [[0, 0], [3, 0], [0, 4], [3, 4]]) {
        const is = look(u, v);
        if (is.wet) return null;
        // a fungus or a vine stood in a corner of the warped forest: no block goes into it, and the side over the corner had nothing to be put against
        if (!is.solid && !is.free && !cast) dig.push(is.cell);
    }
    for (const [u, out] of [[1, 1], [2, 1], [1, 0], [2, 0]]) {
        const is = look(u, -1, out);
        if (is.name === 'lava' || is.name === 'water') return null;
        if (!is.solid) fill.push(is.cell);
    }
    for (const [u, v] of cast ? WALL : []) {
        const is = look(u, v, -1);
        if (is.wet || is.keep) return null;
        if (is.solid) continue;
        if (!is.free) dig.push(is.cell);
        wall.push(is.cell);
    }
    return { dig, fill, have, wall, cost: dig.length + fill.length * 2 + wall.length * 0.5 - have * 5 };
}

/**
 * The best place near the bot for a portal frame: away from lava and water, with the least to dig and to walk.
 * `pool` is the lava a frame is to be cast from: the water used for that must not get to it.
 */
export function portalSite(bot, from, radius = 8, pool = null, skip = new Set()) {
    let best = null;
    const seen = new Map();
    for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) for (let dy = -3; dy <= 3; dy++) {
        const stand = from.offset(dx, dy, dz);
        const walk = (Math.abs(dx) + Math.abs(dz)) * 0.4 + Math.abs(dy);
        if (best && walk - 50 >= best.cost) continue;
        if (!safeToStandAt(bot, stand) || !isDry(bot, stand) || skip.has(stand.toString())) continue;
        for (const into of SIDES) for (const u of [1, 2]) {
            const along = into.x ? new Vec3(0, 0, 1) : new Vec3(1, 0, 0);
            const site = { stand, into, along, corner: stand.plus(into.scaled(2)).minus(along.scaled(u)) };
            const plan = frameCost(bot, site, !!pool, seen, best ? best.cost - walk : Infinity);
            if (!plan || (best && plan.cost + walk >= best.cost)) continue;
            const near = pool ? Math.min(...pool.map(cell => cell.distanceTo(site.corner.plus(along.scaled(1.5))))) : Infinity;
            // ten buckets there and back: each block further costs some 5 s, and a cell of rock to dig 1 s. One carried its lava over 25 blocks for four minutes
            const cost = plan.cost + walk + Math.max(0, 7 - near) * 4 + (pool ? Math.max(0, near - 7) * 5 : 0) + (lavaNear(bot, stand) ? 5 : 0);
            if (near > 3 && (!best || cost < best.cost)) best = { ...site, ...plan, cost };
        }
    }
    return best;
}

async function clearCells(bot, cells) {
    for (const cell of cells) {
        // sand and gravel come down after each other
        for (let tries = 0; tries < 6 && !isFree(bot, cell) && nameAt(bot, cell) !== 'obsidian' && !bot.interrupt_code; tries++) {
            await digStill(bot, cell);
            await sleep(100);
        }
    }
}

/** Something to light a portal with, made from flint and an iron ingot when the bot has none. */
async function lighter(bot) {
    const lights = ['flint_and_steel', 'fire_charge'];
    if (!carried(bot, lights) && count(bot, 'flint') > 0 && count(bot, 'iron_ingot') > 0)
        await skills.craftRecipe(bot, 'flint_and_steel', 1);
    return carried(bot, lights);
}

async function lightFrame(bot, site) {
    const inside = frameCell(site, 1, 1);
    const lit = () => nameAt(bot, inside) === 'nether_portal';
    for (let tries = 0; tries < 4 && !lit() && !bot.interrupt_code; tries++) {
        const item = await lighter(bot);
        if (!item) return false;
        await bot.equip(item, 'hand');
        try {
            await bot.lookAt(inside.offset(0.5, 0, 0.5), true);
            await bot.activateBlock(bot.blockAt(frameCell(site, 1, 0)), UP);
        } catch (err) { /* told by the block */ }
        await until(bot, lit, 1000);
    }
    return lit();
}

/** Whether a lit portal is near, and says so: a second one beside it would only lead to the same place. */
function standsAlready(bot) {
    const gate = nearestPortal(bot, 16)[0];
    if (gate) skills.log(bot, `A lit Nether portal already stands at ${at(gate)}. Use enterNetherPortal.`);
    return !!gate;
}

export async function buildNetherPortal(bot, x=null, y=null, z=null) {
    /**
     * Build a Nether portal from 10 obsidian, or by casting it from a lava pool with buckets, and light it.
     * Finds a place near the bot away from lava and water, and clears it if it has to, so it also works in a tunnel. The corners are held with 3 cheap blocks. Needs 10 obsidian,
     * flint and steel (or flint and an iron ingot) and a few cobblestone or dirt. A frame that is partly there already is finished.
     * With less obsidian, a water bucket and an empty bucket it is cast from a lava pool: see castNetherPortal.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} x, the x coordinate to build near. Defaults to where the bot is.
     * @param {number} y, the y coordinate to build near.
     * @param {number} z, the z coordinate to build near.
     * @returns {Promise<boolean>} true if a lit portal stands there.
     * @example
     * if (await skills.buildNetherPortal(bot)) await skills.enterNetherPortal(bot);
     **/
    if (String(bot.game.dimension).includes('end')) {
        skills.log(bot, `A Nether portal can not be lit in the End.`);
        return false;
    }
    if (!await lighter(bot)) {
        skills.log(bot, `You need flint and steel to light a portal, or flint and an iron ingot to make it.`);
        return false;
    }
    for (const mode of ['unstuck', 'item_collecting', 'hunting', 'torch_placing', 'elbow_room']) bot.modes.pause(mode);
    if (x !== null) await skills.goToPosition(bot, x, y, z, 2);
    if (bot.interrupt_code) return false;
    if (standsAlready(bot)) return true;
    // a frame that was begun is gone on with, however far a fight has led the bot away from it
    const begun = bot.portal_build;
    const from = begun && x === null && begun.dimension === bot.game.dimension && begun.stand.distanceTo(bot.entity.position) < 48 ? begun.stand : feetCell(bot);
    const site = portalSite(bot, from) ?? portalSite(bot, from, 16);
    if (!site) {
        skills.log(bot, `Found no safe place for a portal within 16 blocks: it needs 4 by 5 blocks away from lava and water. Go somewhere else.`);
        return false;
    }
    const cells = FRAME.map(([u, v]) => frameCell(site, u, v));
    const absent = () => cells.filter(cell => nameAt(bot, cell) !== 'obsidian');
    if (absent().length > count(bot, 'obsidian')) {
        if (count(bot, 'water_bucket') > 0 && count(bot, 'bucket') + count(bot, 'lava_bucket') > 0) return await castNetherPortal(bot);
        skills.log(bot, `A portal takes ${absent().length} obsidian, you have ${count(bot, 'obsidian')}.`);
        return false;
    }
    if (!await goToCell(bot, site.stand, true)) {
        skills.log(bot, `Could not get to ${at(site.stand)}, where the portal was to be built from.`);
        return false;
    }
    if (!bot.portal_frames) bot.portal_frames = [];
    bot.portal_frames.push({ dimension: bot.game.dimension, cells });
    bot.portal_build = { dimension: bot.game.dimension, stand: site.stand };

    await clearCells(bot, site.dig);
    for (const cell of site.fill) if (!bot.interrupt_code) await putBlock(bot, FILLERS, cell);
    // from the floor up, each block against the last. The corners at the floor and one at the top only hold the others
    const order = [['fill', 0, 0], [null, 1, 0], [null, 2, 0], ['fill', 3, 0], [null, 0, 1], [null, 0, 2], [null, 0, 3],
        [null, 3, 1], [null, 3, 2], [null, 3, 3], ['fill', 0, 4], [null, 1, 4], [null, 2, 4]];
    for (let round = 0; round < 3 && absent().length > 0 && !bot.interrupt_code; round++) {
        for (const [filler, u, v] of order) {
            if (bot.interrupt_code) break;
            await putBlock(bot, filler ? FILLERS : ['obsidian'], frameCell(site, u, v));
        }
    }
    if (bot.interrupt_code) return false;
    if (absent().length > 0 && !carried(bot, FILLERS)) {
        skills.log(bot, `The portal frame is not whole: you have no cobblestone or other cheap block left to hold its corners. Get 4 and call this again.`);
        return false;
    }
    if (absent().length > 0) {
        skills.log(bot, `The portal frame is not whole: no obsidian at ${absent().map(at).join(', ')}. Clear those places and call this again.`);
        return false;
    }
    const gate = frameCell(site, 1, 1);
    if (!await lightFrame(bot, site)) {
        skills.log(bot, `Built a portal frame at ${at(gate)}, but it did not light.`);
        return false;
    }
    bot.portal_build = null;
    skills.log(bot, `Built and lit a Nether portal at ${at(gate)} in the ${bot.game.dimension}.`);
    return true;
}

/** The lowest block of the portal this block belongs to, in its own column. */
function portalFoot(bot, cell) {
    while (nameAt(bot, cell.plus(DOWN)) === 'nether_portal') cell = cell.plus(DOWN);
    return cell;
}

export function nearestPortal(bot, range) {
    const found = findSeenBlocks(bot, { matching: bot.registry.blocksByName.nether_portal.id, maxDistance: range, count: 40 });
    const feet = bot.entity.position;
    const feet_of = new Map(found.map(cell => portalFoot(bot, cell)).map(cell => [cell.toString(), cell])); // each column once
    return [...feet_of.values()].sort((a, b) => a.distanceTo(feet) - b.distanceTo(feet));
}

export async function enterNetherPortal(bot) {
    /**
     * Go through the nearest lit Nether portal and wait until the other side has loaded. Works both ways.
     * Says where both ends of the portal are, and what is dangerous near the exit. Portals used are kept in bot.portals.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {Promise<boolean>} true if the bot is in the other dimension.
     * @example
     * await skills.enterNetherPortal(bot);
     **/
    const from = String(bot.game.dimension);
    const changed = () => String(bot.game.dimension) !== from;
    for (const mode of ['unstuck', 'item_collecting', 'hunting', 'torch_placing', 'elbow_room']) bot.modes.pause(mode);
    const gates = nearestPortal(bot, 64);
    if (gates.length === 0) {
        skills.log(bot, `No lit Nether portal within 64 blocks.`);
        return false;
    }
    let gate = null, way_in = null;
    for (const cell of gates.slice(0, 4)) {
        if (bot.interrupt_code) return false;
        // from the floor before it: level with the portal, or a step lower when the frame stands on the floor
        const { axis } = bot.blockAt(cell).getProperties();
        const fronts = (axis === 'x' ? [SIDES[2], SIDES[3]] : [SIDES[0], SIDES[1]])
            .flatMap(side => [0, -1, 1].map(dy => cell.plus(side).offset(0, dy, 0)))
            .filter(front => safeToStandAt(bot, front, true))
            .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
        // it may stand in the portal already, having just come out of it: out first, or it is not taken
        if (nameAt(bot, feetCell(bot)) === 'nether_portal' && fronts[0]) await stepTo(bot, fronts[0]);
        for (const front of fronts) {
            if (!await goToCell(bot, front, true)) continue;
            gate = cell;
            way_in = front;
            break;
        }
        if (gate) break;
    }
    if (!gate) {
        if (!bot.interrupt_code) skills.log(bot, `Found a portal at ${at(gates[0])} but no safe way into it.`);
        return false;
    }
    for (let tries = 0; tries < 2 && !changed() && !bot.interrupt_code; tries++) {
        // a portal takes nobody who came out of one in the last half second, and staying in it starts that again
        await stepTo(bot, way_in);
        await nap(bot, 700);
        await stepTo(bot, gate, 4000, changed);
        await until(bot, changed, 8000); // four seconds in the portal, standing still
    }
    if (!changed()) {
        if (!bot.interrupt_code) skills.log(bot, `Stood in the portal at ${at(gate)}, but it did not take you.`);
        return false;
    }
    bot.clearControlStates();
    await until(bot, () => bot.blockAt(feetCell(bot).plus(DOWN), false) && nearestPortal(bot, 8).length > 0, 15000);
    const exit = nearestPortal(bot, 8)[0] ?? feetCell(bot);
    const to = String(bot.game.dimension);
    if (!bot.portals) bot.portals = [];
    const ends = { [from]: { x: gate.x, y: gate.y, z: gate.z }, [to]: { x: exit.x, y: exit.y, z: exit.z } };
    bot.portals.push(ends);
    const { lava, fire } = bot.registry.blocksByName;
    const hot = findSeenBlocks(bot, { matching: [lava.id, fire.id], maxDistance: 8, count: 1 })[0];
    const mobs = Object.values(bot.entities).filter(e => e.type === 'hostile' && e.position.distanceTo(bot.entity.position) < 24 && knowsMob(bot, e))
        .map(e => `${e.name} ${Math.round(e.position.distanceTo(bot.entity.position))} blocks away${mobNote(bot, e)}`);
    const few = to.includes('nether') ? mealsShort(bot) : null;
    // (r4, 4.8) a place to eat is named only with an open walk to it (foodWays)
    const food = !few ? '' : ` ${arrivalFood(bot, few, await foodWays(bot))}`;
    skills.log(bot, `Went through the portal: ${from} ${at(gate)} <-> ${to} ${at(exit)}. You stand in its ${to} end, and it does not take you back until you have stepped out of it.` +
        (hot ? ` ${nameAt(bot, hot)} at ${at(hot)}.` : '') + (mobs.length ? ` Near: ${mobs.slice(0, 5).join(', ')}.` : '') + food);
    return true;
}

/**
 * (r4) What is said about food on arrival in the Nether with too few meals. A fortress near and 3 meals or more: the fortress first. One with
 * 5 meals was told "FOOD IS YOUR FIRST JOB ... the search for the fortress stops for them", searched 440 blocks for a crimson forest with a
 * fortress 50 blocks from its portal, and died on the way.
 */
export function arrivalFood(bot, few, open = {}) {
    const fortress = fortressFirst(bot);
    if (fortress) return fortressFirstLine(bot, fortress);
    const now = foodFirst(bot, open);
    if (now) return now;
    if (few.meals < FORTRESS_MEALS) return `FOOD IS YOUR FIRST JOB: ${few.meals} meals, and the rods and the pearls take some ${few.need}. As soon as a hoglin or a crimson forest is in sight: nether job "hoglins", before the rods. With none in sight: nether job "find_crimson_forest".`;
    return `FOOD IS SHORT: ${few.meals} meals, and the rods and the pearls take some ${few.need}. The rule: a fortress seen or known within about ${FORTRESS_NEAR} blocks comes FIRST while you have ${FORTRESS_MEALS} meals or more, and food after the rods. No fortress is known yet: look for one (nether job "find_fortress"), and take pork on the way where a hoglin or a crimson forest is in sight (nether job "hoglins"). A search for a crimson forest is only for when no fortress is known, and it ends where one comes in sight.`;
}

// ---- finding a pool ----

/** Whether nothing solid is over a cell, up to the sky or as far as looked. */
function underSky(bot, cell) {
    for (let up = 1; up <= 60; up++) if (isSolid(bot, cell.offset(0, up, 0))) return false;
    return true;
}

/**
 * The lava pools of at least `wanted` sources that are open above, within `range`, the quickest to get to first. The cost
 * is about the seconds of the way: a walk to one under the sky, stairs through the rock to one in a cave. A pool in the open
 * by night is the last resort: the casting takes minutes, with every monster of the plain about.
 * Lakes in caves and in the open are found in most places, so nobody has to go down to the bottom of the world for one.
 * @returns {{near: Vec3, cells: Vec3[], cost: number, open: boolean}[]} `near` is the source nearest to the bot.
 */
export function lavaPools(bot, wanted = 10, range = 128, from = bot.entity.position) {
    const open = findSeenBlocks(bot, { matching: bot.registry.blocksByName.lava.id, maxDistance: range, count: 40000 })
        .filter(cell => isSource(bot, cell) && isOpen(bot, cell.plus(UP)));
    const left = new Map(open.map(cell => [cell.toString(), cell]));
    const pools = [], found = [];
    for (const [key, first] of left) {
        if (!left.delete(key)) continue;
        const cells = [first];
        for (let i = 0; i < cells.length; i++) for (const side of SIDES) {
            const next = cells[i].plus(side), next_key = next.toString();
            if (left.has(next_key)) { cells.push(left.get(next_key)); left.delete(next_key); }
        }
        found.push(cells);
    }
    // lava in rock lies in steps, with a strip between them that can not be opened, and the buckets are filled from all that is about:
    // small ones two blocks and one step apart are one pool
    const small = found.filter(cells => cells.length < wanted && cells.length > 0);
    const joined = (a, b) => a.some(p => b.some(q => Math.abs(p.x - q.x) <= 2 && Math.abs(p.z - q.z) <= 2 && Math.abs(p.y - q.y) <= 1));
    if (small.length < 60) for (let i = 0; i < small.length; i++) for (let j = 0; j < small.length; j++) {
        if (i === j || !small[i].length || !small[j].length || !joined(small[i], small[j])) continue;
        small[i].push(...small[j].splice(0));
        j = -1; // with those it may reach others
    }
    for (const cells of found) {
        if (!cells.length || cells.length < wanted || cells.some(cell => isBad(bot, cell))) continue; // by sculk or a spawner it is no pool
        const near = cells.reduce((a, b) => a.distanceTo(from) <= b.distanceTo(from) ? a : b);
        const sky = underSky(bot, near), level = Math.hypot(near.x - from.x, near.z - from.z), height = Math.abs(near.y - from.y);
        const night = bot.time?.timeOfDay > 12500 && bot.time.timeOfDay < 23000;
        pools.push({ near, cells, open: sky, cost: sky ? 0.3 * level + 0.7 * height + (night ? 90 : 0) : 2 * height + 1.3 * Math.max(0, level - height) });
    }
    return pools.sort((a, b) => a.cost - b.cost);
}

/**
 * Where a shore can be dug at a pool with rock all round it, the nearest first: a cell level with the top of the lava,
 * beside it, with a solid floor, and rock or air with no liquid at it where the body is to be.
 */
export function shoresToDig(bot, cells, from, most = 6) {
    const found = new Map();
    const dry = (cell, but = null) => {
        const block = bot.blockAt(cell, false);
        if (!block || isLava(bot, cell) || isWater(bot, cell) || (block.boundingBox === 'block' && (!block.diggable || KEEP.test(block.name) || /sand$|gravel/.test(block.name)))) return false;
        return [UP, ...SIDES].every(side => { const next = cell.plus(side); return (but && next.equals(but)) || !(isLava(bot, next) || isWater(bot, next)); });
    };
    for (const cell of cells) for (const side of SIDES) {
        const stand = cell.plus(side).plus(UP), key = stand.toString();
        if (found.has(key) || !isSolid(bot, stand.plus(DOWN)) || !dry(stand) || !dry(stand.plus(UP))) continue;
        found.set(key, stand);
    }
    return [...found.values()].sort((a, b) => a.distanceTo(from) - b.distanceTo(from)).slice(0, most);
}

/**
 * A walled tunnel to a shore ends with the pool walled off: opens the cells over the lava beside the bot, and the one over its own
 * head, which the bucket needs. The rest of the rock stays shut. Nothing is opened that a liquid stands beside.
 */
export async function openShore(bot, stand, cells, dig = cell => digStill(bot, cell)) {
    const liquid = (cell) => isLava(bot, cell) || isWater(bot, cell), lava = new Set(cells.map(String));
    const open = async (cell, below = null) => {
        if (!isSolid(bot, cell)) return !liquid(cell);
        if (KEEP.test(nameAt(bot, cell)) || [UP, DOWN, ...SIDES].some(side => { const by = cell.plus(side); return !(below && by.equals(below)) && liquid(by); })) return false;
        await dig(cell);
        return !isSolid(bot, cell);
    };
    if (!await open(stand.offset(0, 2, 0))) return false;
    let opened = 0;
    for (const side of SIDES) {
        const pool = stand.plus(side).plus(DOWN);
        if (bot.interrupt_code || !lava.has(pool.toString())) continue;
        if (await open(pool.plus(UP), pool) && await open(pool.offset(0, 2, 0))) opened++;
    }
    return opened > 0;
}

/** Runs something that digs a way, and lets that keep off the lava where there is another way. */
async function sparing(bot, run) {
    bot.spare_lava = true;
    try { return await run(); } finally { bot.spare_lava = false; }
}

/**
 * Lava that was heard through the rock mostly has a roof of it, and only a source with air over it can be taken up with a bucket. From a
 * shore, dug to in a walled tunnel, the roof is taken off two blocks high over what is in reach, until there are enough. Five bots of
 * six dug on past a pool one or two blocks off, because nothing of it was ever open. `heard` is all
 * of it that was heard on the way: right over the middle of a lake there is no shore near, but there was one where the tunnel came in.
 * Returns whether there is a pool now, or null when no shore is known yet.
 */
export async function uncoverPool(bot, heard, wanted = 10, { go = cell => sparing(bot, () => skills.digTunnel(bot, cell.x, cell.y, cell.z, canSeal(bot), 60)), dig = cell => digStill(bot, cell), known = isKnown } = {}) {
    const rise = (cell) => { while (isLava(bot, cell.plus(UP))) cell = cell.plus(UP); return cell; };
    const told = new Map(), tell = (cell) => { const top = rise(cell); if (isSource(bot, top) && !isBad(bot, top)) told.set(top.toString(), top); };
    heard.forEach(tell);
    const liquid = (cell) => isLava(bot, cell) || isWater(bot, cell);
    const open = async (cell, below = null) => {
        if (!isSolid(bot, cell)) return !liquid(cell);
        if (KEEP.test(nameAt(bot, cell)) || [UP, DOWN, ...SIDES].some(side => { const by = cell.plus(side); return !(below && by.equals(below)) && liquid(by); })) return false;
        await dig(cell);
        return !isSolid(bot, cell) && !liquid(cell);
    };
    const enough = () => lavaPools(bot, wanted, 24).length > 0, tried = new Set();
    // lava in rock lies in steps, and a pool is what lies level: first the shore with the most of it in reach that can be opened. By the
    // nearest alone all four stood round a step of six sources, with twenty beside it one block lower
    const room = (stand) => [...told.values()].filter(cell => cell.y === stand.y - 1 && isSolid(bot, cell.plus(UP)) && Math.hypot(cell.x - stand.x, cell.z - stand.z) <= 3.5 && SIDES.every(side => !liquid(cell.plus(UP).plus(side)))).length;
    const next_shore = () => {
        // what it hears from here, with the steps below the one that was opened first
        const me = bot.entity.position, feet = me.floored();
        for (let x = -4; x <= 4; x++) for (let y = -4; y <= 5; y++) for (let z = -4; z <= 4; z++) { const by = feet.offset(x, y, z); if (isLava(bot, by) && known(bot, by)) tell(by); }
        const cost = (stand) => stand.distanceTo(me) - 2 * Math.min(room(stand), wanted);
        return shoresToDig(bot, [...told.values()], me, 60).filter(stand => !tried.has(stand.toString())).sort((a, b) => !room(a) - !room(b) || cost(a) - cost(b))[0];
    };
    for (let round = 0; round < 8 && !enough() && !bot.interrupt_code; round++) {
        const stand = next_shore();
        if (!stand) { if (!round) return null; break; }
        tried.add(stand.toString());
        if (!bot.entity.position.floored().equals(stand)) await go(stand);
        if (bot.interrupt_code || !bot.entity.position.floored().equals(stand) || !await open(stand.offset(0, 2, 0))) continue;
        const near = SIDES.map(side => stand.plus(side).plus(DOWN)), asked = new Set(near.map(String));
        for (let i = 0; i < near.length && !bot.interrupt_code; i++) {
            const cell = near[i];
            if (!isLava(bot, cell) || !isSource(bot, cell) || !(told.has(cell.toString()) || known(bot, cell)) || !await open(cell.plus(UP), cell)) continue;
            await open(cell.offset(0, 2, 0));
            for (const side of SIDES) {
                const next = cell.plus(side);
                if (Math.hypot(next.x - stand.x, next.z - stand.z) > 3.5 || asked.has(next.toString())) continue;
                asked.add(next.toString());
                near.push(next);
            }
            lookAround(bot);
        }
    }
    return enough();
}

/** Gets to a shore of a pool: over land to one in the open, by stairs through the rock to one in a cave. */
export const goToPool = (bot, pool, wanted) => sparing(bot, () => toPool(bot, pool, wanted));
async function toPool(bot, { near, cells, open }, wanted) {
    const from = bot.entity.position;
    const by = () => poolSpots(bot, cells, wanted, bot.entity.position)[0]?.stand ?? null;
    const there = () => { const shore = by(); return !!shore && shore.distanceTo(bot.entity.position) < 6; };
    const walk = async (goal, close) => { if (!bot.interrupt_code) await skills.goToPosition(bot, goal.x + 0.5, goal.y, goal.z + 0.5, close); };
    if (there()) return true;
    const closed = !open && /overworld/.test(bot.game?.dimension ?? '') && isDeep(bot) && canSeal(bot); // whatever it wears
    const sealed = () => /overworld/.test(bot.game?.dimension ?? '') && canSeal(bot); // near lava also where open ways are taken
    if (open) await walk(by() ?? near.plus(UP), by() ? 1 : 3);
    // the stairs go round water and caves, where a shaft straight down ends in them, and they are a way up again
    for (const goal of open ? [] : [by(), ...shoresToDig(bot, cells, from, 3)].filter(Boolean)) {
        if (there() || bot.interrupt_code) break;
        const walled = sealed();
        if (closed) await approach(bot, goal, 1, 200);
        else await skills.digTunnel(bot, goal.x, goal.y, goal.z, walled, 200);
        if (!bot.interrupt_code && walled && !by() && bot.entity.position.floored().equals(goal)) await openShore(bot, goal, cells);
        if (!bot.interrupt_code && by() && goal.distanceTo(bot.entity.position) < 6) return true;
    }
    // the last blocks are in the open: not with an enemy there
    if (closed && !there() && enemyNear(bot, 16)) { await closeIn(bot); return false; }
    if (!there()) await walk(by() ?? near.plus(UP), by() ? 1 : 3);
    // beside a pool with no shore yet
    if (!there() && !bot.interrupt_code && near.distanceTo(bot.entity.position) < 24) {
        const goal = shoresToDig(bot, cells, bot.entity.position, 1)[0];
        if (goal) await (closed ? tunnelTo(bot, goal, 60) : skills.digTunnel(bot, goal.x, goal.y, goal.z, sealed(), 60));
    }
    return !bot.interrupt_code && near.distanceTo(bot.entity.position) < 24;
}

// ---- the portal without a diamond pickaxe ----
// Lava emptied into a cell that has water beside or over it is obsidian at once, where it is wanted. So the frame is
// cast block by block: the water first, then the lava, then the water back into its bucket before it runs far.

// each block of the frame, and the cell the water goes into for it. In this order every one can be seen from the ground
// before the frame: the top is done while the right side is still open
export const CASTS = [[[1, 0], [2, 0]], [[2, 0], [3, 0]], [[0, 1], [1, 1]], [[0, 2], [0, 3]], [[0, 3], [0, 4]], [[1, 4], [2, 4]],
    [[2, 4], [3, 4]], [[3, 1], [2, 1]], [[3, 2], [3, 3]], [[3, 3], [3, 4]]];

/** Fills the empty buckets from the pool, as many as are needed. */
async function fetchLava(bot, pool, near, wanted) {
    const failed = new Set();
    while (!bot.interrupt_code && failed.size < 3 && count(bot, 'lava_bucket') < wanted && count(bot, 'bucket') > 0) {
        const source = pool.filter(cell => isLava(bot, cell) && isSource(bot, cell) && isOpen(bot, cell.plus(UP)) && !failed.has(cell))
            .sort((a, b) => a.distanceTo(near) - b.distanceTo(near))[0];
        if (!source) break;
        const had = count(bot, 'lava_bucket');
        await skills.useToolOnBlock(bot, 'bucket', bot.blockAt(source));
        if (count(bot, 'lava_bucket') <= had) failed.add(source);
    }
    return count(bot, 'lava_bucket') > 0;
}

export async function castBlock(bot, site, [u, v], [wu, wv]) {
    const cell = frameCell(site, u, v), spring = frameCell(site, wu, wv);
    const cast = () => nameAt(bot, cell) === 'obsidian';
    if (cast()) return true;
    if (count(bot, 'obsidian') > 0 && !isLava(bot, cell)) {
        await putBlock(bot, ['obsidian'], cell);
        return cast(); // something else that fell into the cell is a block there too, and no block of the frame
    }
    const poured = await pourWater(bot, spring);
    if (!poured && !bot.interrupt_code) skills.log(bot, `Could not pour the water at ${at(spring)} for the block at ${at(cell)}.`);
    const lavaBy = () => bot.findBlocks({ point: cell, matching: bot.registry.blocksByName.lava.id, maxDistance: 5, count: 200 }).filter(c => isSource(bot, c));
    const lava_before = new Set(lavaBy().map(String));
    if (poured && !isLava(bot, cell))
        await useBucket(bot, 'lava_bucket', (nth) => pourAim(bot, eyes(bot), cell, nth), () => cast() || isLava(bot, cell));
    if (poured && !await until(bot, cast, 1500) && !bot.interrupt_code)
        skills.log(bot, `${isLava(bot, cell) ? 'The lava did not harden' : 'Could not pour the lava'} at ${at(cell)}.`);
    // lava that went elsewhere or did not harden is not left to run
    const stray = !cast() && !isLava(bot, cell) ? lavaBy().find(c => !lava_before.has(c.toString())) : null;
    if (stray) await useBucket(bot, 'bucket', (nth) => liquidAim(bot, eyes(bot), stray, nth), () => !isLava(bot, stray));
    if (!cast() && isLava(bot, cell)) await useBucket(bot, 'bucket', (nth) => liquidAim(bot, eyes(bot), cell, nth), () => !isLava(bot, cell));
    if (!bot.interrupt_code && !await takeWaterBack(bot)) await recoverWater(bot);
    return cast();
}

/** Clears the place of a frame and builds what holds it. Returns what is not as it should be, or null. */
async function prepareCast(bot, site) {
    if (!await goToCell(bot, site.stand)) return `could not get to ${at(site.stand)}`;
    await clearCells(bot, site.dig.filter(cell => !site.wall.some(c => c.equals(cell)) || !isSolid(bot, cell)));
    for (const cell of [...site.fill, ...site.wall]) if (!bot.interrupt_code) await putBlock(bot, FILLERS, cell);
    const shut = site.dig.find(cell => !isFree(bot, cell) && !site.wall.some(c => c.equals(cell)) && nameAt(bot, cell) !== 'obsidian' &&
        !cell.equals(frameCell(site, 3, 0)));
    if (shut) return `${nameAt(bot, shut)} at ${at(shut)} is in the way`;
    const open = [...site.fill, ...site.wall].find(cell => !isSolid(bot, cell));
    return open ? `no block could be placed at ${at(open)}` : null;
}

export async function castNetherPortal(bot) {
    /**
     * Build a Nether portal from a lava pool with buckets, without a diamond pickaxe or any obsidian, and light it.
     * Casts each block of the frame where it belongs: water, then lava, then the water back. Needs a water bucket and at
     * least one empty bucket (with more it walks less), flint and steel (or flint and an iron ingot), 25 cobblestone or
     * other cheap blocks and a lava pool of 10 sources within about 128 blocks, to which it goes by itself, digging if
     * it has to. Obsidian you carry is used too. Overworld only.
     * Call it again if it was interrupted: it goes on.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {Promise<boolean>} true if a lit portal stands there.
     * @example
     * if (await skills.castNetherPortal(bot)) await skills.enterNetherPortal(bot);
     **/
    return await castFrame(bot);
}

/** How many blocks a frame that was begun near by still lacks, or null when there is none. */
export function frameShort(bot) {
    const work = bot.portal_cast;
    if (!work || work.dimension !== bot.game.dimension || work.site.stand.distanceTo(bot.entity.position) > 48) return null;
    return FRAME.filter(([u, v]) => nameAt(bot, frameCell(work.site, u, v)) !== 'obsidian').length;
}

/**
 * What castNetherPortal does. With `cast_ms` it is tried at one place, and lava is poured for so long and no more, nor after
 * the bot was called away from it: the frame then waits for mined obsidian (bot.portal_cast.no_more_lava says why).
 * With `place_only` just that is done: the frame that was begun is filled from the pack and lit, and no lava is fetched.
 */
export async function castFrame(bot, { cast_ms = null, place_only = false } = {}) {
    const limited = cast_ms !== null || place_only;
    if (!String(bot.game.dimension).includes('overworld')) {
        skills.log(bot, `A portal can only be cast in the overworld.`);
        return false;
    }
    for (const mode of ['unstuck', 'item_collecting', 'hunting', 'torch_placing', 'elbow_room']) bot.modes.pause(mode);
    await recoverWater(bot);
    if (standsAlready(bot)) return true;
    const lacks = [];
    if (!place_only && count(bot, 'water_bucket') < 1) lacks.push('a water bucket');
    if (!place_only && count(bot, 'bucket') + count(bot, 'lava_bucket') < 1) lacks.push('an empty bucket for the lava');
    if (!await lighter(bot)) lacks.push('flint and steel, or flint and an iron ingot');
    if (lacks.length) {
        skills.log(bot, `To cast a portal you still need ${lacks.join(' and ')}.`);
        return false;
    }
    // places that turned out not to do. (r4/start) Kept from call to call: a second try at the same pool begins at another place, not at the one that failed
    const bad = bot.cast_bad ??= new Set();
    const fillers = () => FILLERS.reduce((sum, name) => sum + count(bot, name), 0);
    const sources = () => findSeenBlocks(bot, { matching: bot.registry.blocksByName.lava.id, maxDistance: 48, count: 3000 })
        .filter(cell => isSource(bot, cell) && isOpen(bot, cell.plus(UP)) && !isBad(bot, cell));
    let trouble = null;
    const visited = []; // pools that were gone to already
    for (let place = 0; place < (limited ? 1 : 3) && !bot.interrupt_code; place++) {
        // a frame that was begun is gone on with
        let work = bot.portal_cast;
        if (work && (work.dimension !== bot.game.dimension || work.site.stand.distanceTo(bot.entity.position) > 48)) work = null;
        if (!work && place_only) {
            skills.log(bot, 'There is no frame near by that was begun.');
            return false;
        }
        if (!work) {
            const wanted = Math.max(1, 10 - count(bot, 'obsidian') - count(bot, 'lava_bucket'));
            const pickSite = async () => {
                const surface = sources();
                for (const spot of poolSpots(bot, surface, wanted, bot.entity.position).slice(0, 5)) {
                    const pool = surface.filter(cell => cell.distanceTo(spot.pool) < 10);
                    if (pool.length < wanted || bot.interrupt_code || !await goToCell(bot, spot.stand)) continue;
                    const site = portalSite(bot, spot.stand, 12, pool, bad);
                    if (site) return { dimension: bot.game.dimension, site, pool };
                }
                return null;
            };
            // the easiest pool first, wherever it is; once there, the best shore of what is about
            const pools = lavaPools(bot, wanted);
            for (const pool of pools.slice(0, 4)) {
                if (work || bot.interrupt_code) break;
                if (visited.some(cell => cell.distanceTo(pool.near) < 6)) continue;
                visited.push(pool.near);
                if (await goToPool(bot, pool, wanted)) work = await pickSite();
            }
            if (!work && !bot.interrupt_code) work = await pickSite();
            if (bot.interrupt_code) return false;
            if (!work) {
                skills.log(bot, trouble ?? (pools.length ? `Could not get to a shore with room for a portal at the ${pools.length} lava pools of ${wanted} sources within 128 blocks, the nearest at ${at(pools[0].near)}.` :
                    `${isHonest() ? `You have seen no lava pool of ${wanted} sources yet. That is no sign that there is none near: a tunnel shows only what lies right beside it. Look into caves` : `No lava pool of ${wanted} sources in the land that is loaded, about 128 blocks around you. Go on some 150 blocks and try again`}, or dig down to y -54, where there are lakes of it.`));
                return false;
            }
        }
        const { site, pool } = work;
        const holds = [[0, 0], [3, 0]].map(([u, v]) => frameCell(site, u, v));
        const blocks = [...site.fill, ...site.wall, ...holds].filter(cell => !isSolid(bot, cell)).length;
        if (fillers() < blocks) {
            skills.log(bot, `Casting the portal takes ${blocks} cobblestone or other cheap blocks, you have ${fillers()}.`);
            return false;
        }
        bot.portal_cast = work;
        if (!bot.portal_frames) bot.portal_frames = [];
        bot.portal_frames.push({ dimension: bot.game.dimension, cells: FRAME.map(([u, v]) => frameCell(site, u, v)) });
        const gate = frameCell(site, 1, 1);
        const left = () => CASTS.filter(([[u, v]]) => nameAt(bot, frameCell(site, u, v)) !== 'obsidian');
        const from = Date.now(); // the way to the pool is behind it: that has to be gone for mining too
        const wrong = await prepareCast(bot, site);
        for (let failures = 0; !wrong && left().length > 0 && failures < 3 && !bot.interrupt_code;) {
            if (cast_ms !== null && Date.now() - from > cast_ms) work.no_more_lava ??= `${Math.round(cast_ms / 1000)} s of casting were up`;
            if ((place_only || work.no_more_lava && limited) && count(bot, 'obsidian') === 0) break;
            const [cell, spring] = left()[0];
            if (cell[1] > 0) for (const hold of holds) await putBlock(bot, FILLERS, hold);
            if (count(bot, 'water_bucket') === 0) await recoverWater(bot); // before a bucket meant for it is filled with lava
            const lava_there = isLava(bot, frameCell(site, ...cell));
            if (!lava_there && count(bot, 'obsidian') + count(bot, 'lava_bucket') === 0 && !await fetchLava(bot, pool, site.stand, left().length)) {
                if (!bot.interrupt_code) skills.log(bot, `Could not fill a bucket with lava for the next block.`);
                break;
            }
            if (!await goToCell(bot, site.stand) || !await castBlock(bot, site, cell, spring)) failures++;
        }
        if (bot.interrupt_code) {
            if (cast_ms !== null) work.no_more_lava ??= 'it was called away, by a mob most likely';
            return false;
        }
        if (!wrong && left().length === 0) {
            if (!limited) bot.portal_cast = null;
            if (!await goToCell(bot, site.stand) || !await lightFrame(bot, site)) {
                skills.log(bot, `Cast a portal frame at ${at(gate)}, but it did not light.`);
                return false;
            }
            bot.portal_cast = null;
            skills.log(bot, `Cast and lit a Nether portal at ${at(gate)} in the ${bot.game.dimension}.`);
            return true;
        }
        if (limited && !wrong) {
            work.no_more_lava ??= 'no more lava could be fetched or poured';
            skills.log(bot, `${10 - left().length} of the 10 blocks of a portal frame stand at ${at(gate)}: ${work.no_more_lava}. The other ${left().length} take mined obsidian.`);
            return false;
        }
        // this place will not do: another, if what is needed is still there
        trouble = `Cast ${10 - left().length} of the 10 blocks of a portal frame at ${at(gate)}` + (wrong ? `: ${wrong}.` : '.');
        bad.add(site.stand.toString());
        bot.portal_cast = null;
        if (count(bot, 'water_bucket') === 0) break;
    }
    if (trouble && !bot.interrupt_code) skills.log(bot, trouble);
    return false;
}
