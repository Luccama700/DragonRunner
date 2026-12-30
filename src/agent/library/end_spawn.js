// Before the End: a respawn point by the portal, and a check of what to carry in.
// In run 2, after the first death in the End, most of the time went on long walks back from the world spawn, because no
// bed had been used near the stronghold. Later the bot stepped into the open portal by accident while
// it made room for a bed. So the bed goes into a closed cell well away from the portal, and every walk here is one that
// can not get nearer the portal than it already is.
// What the server says was measured on Paper 1.21.6 (see setSpawnNearPortal).
import pf from 'mineflayer-pathfinder';
import Vec3 from 'vec3';
import * as mc from '../../utils/mcdata.js';
import { log, craftRecipe, bestWeapon, defendSelf } from './skills.js';
import { inSight } from './escape.js';
import { goToBedPlace, takeBackWater } from './by_the_portal.js';
import { findSeenBlocks, isHonest } from './sight.js';

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const countOf = (bot, test) => bot.inventory.items().filter(i => test(i.name)).reduce((sum, i) => sum + i.count, 0);
const dimensionOf = (bot) => String(bot.game?.dimension ?? '');
const inEnd = (bot) => dimensionOf(bot).includes('end');
const inNether = (bot) => dimensionOf(bot).includes('nether');

/** What endReadiness asks for. Health 19.5 is full, with room for the halves the server sends. */
export const READY = { health: 19.5, food: 18, arrows: 28, pickaxes: 2, blocks: 64, spawn_within: 48 };

/** How far the cell keeps from every end_portal and end_portal_frame block: the room the bot sleeps and stands in, its walls. */
export const GAP = 5;
const WALL_GAP = 4;

/** Blocks to build with: the ones end.js towers with, and planks. */
const BUILDING = ['end_stone', 'cobblestone', 'cobbled_deepslate', 'dirt', 'netherrack', 'stone', 'blackstone', 'andesite',
    'diorite', 'granite', 'tuff', 'deepslate', 'stone_bricks', 'mossy_cobblestone', 'sandstone', 'obsidian'];
export const isBuildingBlock = (name) => BUILDING.includes(name) || name.endsWith('_planks');
const isArrow = (name) => name === 'arrow' || name === 'spectral_arrow' || name === 'tipped_arrow';

// ---- ready for the End? ----

/** The end portal and its frames in the loaded chunks near the bot, as Vec3s, or an empty list. */
export function portalBlocks(bot, within = 64) {
    const ids = ['end_portal', 'end_portal_frame'].map(name => bot.registry?.blocksByName?.[name]?.id).filter(id => id !== undefined);
    if (ids.length === 0 || !bot.findBlocks) return [];
    const search = { matching: ids, maxDistance: within, count: 64 }, seen = findSeenBlocks(bot, search);
    if (!isHonest() || !seen.length) return seen;
    // a ring of which a part shows is there as a whole: what is seen of it alone would put its middle elsewhere, and a bed too near
    return bot.findBlocks(search).filter(p => seen.some(q => p.y === q.y && Math.abs(p.x - q.x) <= 4 && Math.abs(p.z - q.z) <= 4));
}

/** The middle of a set of portal blocks: the frames are a ring around it. */
export function middleOf(blocks) {
    if (blocks.length === 0) return null;
    const mid = (k) => Math.floor((Math.min(...blocks.map(f => f[k])) + Math.max(...blocks.map(f => f[k]))) / 2);
    return new Vec3(mid('x'), Math.min(...blocks.map(f => f.y)), mid('z'));
}

/** Whether the respawn point the bot set last, with setSpawnNearPortal or any other bed, is good for the portal in sight. */
export function spawnState(bot) {
    const spawn = bot.end_spawn;
    if (!spawn?.pos) return { ok: false, why: 'no bed by the portal is known to be your respawn point: in the portal room (openEndPortal takes you there), use !setSpawnNearPortal, or a death in the End can send you back to the world spawn' };
    let middle = null;
    try { middle = middleOf(portalBlocks(bot, 128)); } catch (err) { /* no world to look at */ }
    const from = middle ?? bot.entity?.position;
    if (from) {
        const far = Math.hypot(spawn.pos.x - from.x, spawn.pos.z - from.z);
        if (far > READY.spawn_within) return { ok: false, why: `the respawn point you set is ${Math.round(far)} blocks from ${middle ? 'this portal' : 'you'}: set it again by this portal with !setSpawnNearPortal` };
    }
    let bed = null;
    try { bed = bot.blockAt?.(spawn.pos); } catch (err) { /* not loaded */ }
    if (spawn.bed !== false && bed && !bed.name.endsWith('_bed')) return { ok: false, why: 'the bed of your respawn point is gone: set it again with !setSpawnNearPortal' };
    try { if (bedHasRoom(bot) === false) return { ok: false, why: 'the place to stand beside your bed is filled with blocks, and then a death takes the respawn point away: !setSpawnNearPortal digs it free' }; } catch (err) { /* not loaded */ }
    return { ok: true };
}

/**
 * Whether the bot is ready to go into the End, and if not, what it is missing, the most important first: a respawn point
 * set with a bed by the portal (bot.end_spawn, which setSpawnNearPortal keeps), a bow and 28 arrows, 64 blocks to build
 * with, a spare pickaxe, full health, and food at 18. In the End (the way out is the exit portal) nothing is checked.
 * With { spawn: false } the respawn point is left out: before the portal room, where it can not be set yet. With
 * { health } less of it will do.
 * Never throws: a check that breaks is not ready, with the error as the reason.
 * @returns {{ready: boolean, missing: string[], text: string}}
 */
export function endReadiness(bot, { spawn = true, health = READY.health } = {}) {
    try {
        if (inEnd(bot)) return { ready: true, missing: [], text: 'Ready: in the End there is nothing to check before the exit portal.' };
        const missing = [];
        const respawn = spawn ? spawnState(bot) : { ok: true };
        if (!respawn.ok) missing.push(respawn.why);
        const arrows = countOf(bot, isArrow);
        const lack = READY.arrows - arrows, more = `${lack} more arrows (${arrows} of ${READY.arrows}: ${Math.ceil(lack / 4)} craft${lack > 4 ? 's' : ''} of 4, each of a flint, a stick and a feather)`;
        const bow = countOf(bot, name => name === 'bow') > 0;
        if (!bow) missing.push(`a bow (for the crystals)${arrows < READY.arrows ? `, and ${more}` : ''}`);
        else if (arrows < READY.arrows) missing.push(more);
        const blocks = countOf(bot, isBuildingBlock);
        if (blocks < READY.blocks) missing.push(`${READY.blocks - blocks} more blocks to build with (${blocks} of ${READY.blocks}: the way to the island can be over the void)`);
        const pickaxes = countOf(bot, name => name.endsWith('_pickaxe'));
        if (pickaxes < READY.pickaxes) missing.push(pickaxes === 0 ? 'a pickaxe, and a spare one' : 'a spare pickaxe (you have only the one)');
        if ((bot.health ?? 0) < health) missing.push(`full health (${Math.round(bot.health ?? 0)} of 20: eat and wait)`);
        if ((bot.food ?? 0) < READY.food) missing.push(`food at ${READY.food} or more (${bot.food ?? 0} of 20: eat)`);
        const ready = missing.length === 0;
        const text = ready ? `Ready for the End: ${spawn ? 'respawn point by the portal, ' : ''}bow and arrows, blocks, a spare pickaxe, full health and food.`
            : `Not ready for the End: ${missing[0]}.` + (missing.length > 1 ? ` All that is missing: ${missing.join('; ')}.` : '');
        return { ready, missing, text };
    } catch (err) {
        const why = `the check itself broke (${err.message})`;
        return { ready: false, missing: [why], text: `Not ready for the End: ${why}.` };
    }
}

/**
 * (r4) What openEndPortal says of what the End still takes: it is said, and is no reason not to go down. The way down, the search for the
 * portal room and the eyes in the frames need none of it; only the step into the End asks (enterEndPortal). '' when all is there.
 */
export function goingDownNote(bot) {
    const { missing } = endReadiness(bot, { spawn: false, health: 0 });
    return missing.length ? `Down to the portal room all the same: what the End takes is asked only at the step into it. Still missing for that: ${missing.join('; ')}. String from cobwebs, and arrows and food from chests, are worth taking where the search passes them, with no detour.` : '';
}

// ---- the cell, worked out on paper ----

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const key = (p) => `${p.x},${p.y},${p.z}`;
const v = (x, y, z) => new Vec3(x, y, z);

/**
 * The cell for a bot standing at `stand` with its bed toward [dx, dz]: inside it the place to stand (two high) and the
 * bed, foot then head, with two free blocks over it (a solid block over a bed is "obstructed" and sets nothing). The
 * shell is every block that touches the inside by a face: three floor, three roof, two at each end, six on each side.
 * `door` are the two at the bot's back, the way out.
 */
export function cellPlan(stand, [dx, dz]) {
    const a = v(stand.x, stand.y, stand.z);
    const foot = a.offset(dx, 0, dz), head = a.offset(2 * dx, 0, 2 * dz);
    const row = [a, foot, head];
    const inside = row.flatMap(p => [p, p.offset(0, 1, 0)]);
    const [px, pz] = [dz, dx]; // across
    const door = [a.offset(-dx, 0, -dz), a.offset(-dx, 1, -dz)];
    const shell = [
        ...row.map(p => p.offset(0, -1, 0)), // floor
        ...row.map(p => p.offset(0, 2, 0)), // roof
        ...door, head.offset(dx, 0, dz), head.offset(dx, 1, dz),
        ...row.flatMap(p => [0, 1].flatMap(up => [p.offset(px, up, pz), p.offset(-px, up, -pz)])),
    ];
    return { stand: a, foot, head, inside, shell, door, dir: [dx, dz] };
}

/** The distance from a block to the nearest of the portal blocks, Infinity with none. */
export function gapTo(pos, portal) {
    let least = Infinity;
    for (const p of portal) least = Math.min(least, Math.hypot(pos.x - p.x, pos.y - p.y, pos.z - p.z));
    return least;
}

/**
 * What a walk must keep away from: the open portal, or where it opens (the three by three inside the frames).
 */
export function hazardOf(portal, open) {
    if (open.length > 0) return open;
    const middle = middleOf(portal);
    if (!middle) return [];
    return [-1, 0, 1].flatMap(i => [-1, 0, 1].map(j => v(middle.x + i, middle.y, middle.z + j)));
}

/**
 * Whether a step of a walk is allowed. Within 2 blocks of the open portal (hazard) only a step that gets further from
 * it: never up onto the frames, never into the portal. So a bot that starts by the portal, or on a frame, can walk out,
 * and no walk can take it in. Along the frames it may go: in a real portal room the only way to the door is past them.
 */
export function keepsAway(from, to, portal, gap = GAP, hazard = portal) {
    const near = (p, set) => Math.min(gapTo(p, set), gapTo(v(p.x, p.y + 1, p.z), set));
    if (near(to, portal) >= gap) return true;
    const there = near(to, hazard), here = near(from, hazard);
    return there >= 2 || there > here + 0.01;
}

const FALLING = ['sand', 'red_sand', 'gravel', 'suspicious_sand', 'suspicious_gravel', 'anvil', 'chipped_anvil', 'damaged_anvil', 'pointed_dripstone'];
const LIQUID = ['water', 'lava', 'bubble_column'];
/** Blocks with a silverfish in them: as a wall they are as good as any, broken they let it out. */
const isInfested = (name) => name.startsWith('infested_');
const NEVER = ['end_portal', 'end_portal_frame', 'spawner', 'bedrock', 'fire', 'soul_fire', 'chest', 'trapped_chest', 'barrel', 'ender_chest', 'reinforced_deepslate', 'barrier'];
const isAir = (b) => !!b && (b.name === 'air' || b.name === 'cave_air');
const isWall = (b) => !!b && b.boundingBox === 'block' && !/door|gate|_bed$|shulker_box/.test(b.name) && !LIQUID.includes(b.name);
const isPassage = (b) => !!b && /door|gate/.test(b.name);
/** A block that comes off by hand and drops: no harvest tools named for it, like dirt and planks. */
const byHand = (b) => !!b && !b.harvestTools;

/**
 * What a cell would cost where `at(pos)` says what is in the world, or null where it can not be: water or lava in it,
 * the portal, a spawner, a chest, sand over it, too near the portal, or a way out that does not come off by hand (after a
 * death in the End the bot wakes in the cell with nothing: goToGoal and breakBlockAt leave alone what they can not
 * harvest). `places` are the blocks of the shell that are not there yet, `door` those of them in the way out; `digs`
 * the blocks inside that are there. `from` is where to walk to: the place to stand, or the way out of a cell that
 * is dug into a wall.
 */
export function siteCost(at, plan, portal) {
    if (plan.inside.some(p => gapTo(p, portal) < GAP) || plan.shell.some(p => gapTo(p, portal) < WALL_GAP)) return null;
    const ground = at(plan.stand.offset(0, -1, 0));
    if (!isWall(ground) || ground.name === 'spawner') return null;
    // walked to, so it must be open: the place to stand itself, or its way out, from which the whole cell is dug into a wall
    const open = (p) => isAir(at(p)) && isAir(at(p.offset(0, 1, 0)));
    const pocket = !open(plan.stand);
    if (pocket && (!open(plan.door[0]) || !isWall(at(plan.door[0].offset(0, -1, 0))))) return null;
    const digs = [], places = [];
    for (const p of plan.inside) {
        const b = at(p);
        if (!b || LIQUID.includes(b.name) || NEVER.includes(b.name) || isPassage(b) || b.name.endsWith('_bed')) return null;
        if (!isAir(b)) { if (b.diggable === false || isInfested(b.name) || FALLING.includes(b.name)) return null; digs.push(p); }
    }
    for (const p of plan.shell) {
        const b = at(p);
        if (!b || LIQUID.includes(b.name) || NEVER.includes(b.name) || isPassage(b) || b.name.endsWith('_bed')) return null;
        if (p.y === plan.stand.y + 2 && FALLING.includes(b.name)) return null; // it would come down inside
        const way_out = plan.door.some(d => d.equals(p));
        if (isWall(b)) { if (way_out && !byHand(b)) return null; continue; }
        if (!isAir(b)) return null; // a torch, a ladder, grass: in the way of a block, and no wall
        places.push(p);
    }
    // a block of the roof goes against the side of one beside it, or the under side of one over it: all that is seen of a
    // roof from inside. So at least one end of a missing roof has rock beside it or over it, and the rest goes on from there
    const roof = places.filter(p => p.y === plan.stand.y + 2), held = new Set();
    for (let more = true; more;) {
        more = false;
        for (const p of roof) if (!held.has(key(p)) && [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]].some(([x, y, z]) => { const q = p.offset(x, y, z); return held.has(key(q)) || isWall(at(q)); })) { held.add(key(p)); more = true; }
    }
    if (held.size < roof.length) return null;
    // (lava further out is no matter: what is dug inside touches only the shell, and lava by an open block flows into it)
    return { digs, places, door: places.filter(p => plan.door.some(d => d.equals(p))), from: pocket ? plan.door[0] : plan.stand };
}

/**
 * Every place the bot can walk to from `start` without digging, placing or jumping a gap: a step to the side, one up or as
 * far as three down, `allowed(from, to)` permitting. By key, as long as they are within `radius` of `middle`.
 */
export function walkableFrom(at, start, middle, allowed = () => true, { radius = 28, most = 6000 } = {}) {
    const free = (p) => { const b = at(p); return !!b && (b.boundingBox !== 'block' || isPassage(b) && !b.name.startsWith('iron')) && !LIQUID.includes(b.name) && !/fire|cobweb|end_portal/.test(b.name); };
    const stand = (p) => { const under = at(p.offset(0, -1, 0)); return free(p) && free(p.offset(0, 1, 0)) && !!under && under.boundingBox === 'block' && !/end_portal|magma/.test(under.name); };
    const found = new Map([[key(start), start]]), queue = [start];
    for (let i = 0; i < queue.length && found.size < most; i++) {
        const here = queue[i];
        for (const [dx, dz] of DIRS) for (const dy of [0, 1, -1, -2, -3]) {
            const to = here.offset(dx, dy, dz);
            if (found.has(key(to)) || Math.hypot(to.x - middle.x, to.z - middle.z) > radius) continue;
            if (!stand(to) || dy === 1 && !free(here.offset(0, 2, 0))) continue;
            if (dy < 0) { let open = true; for (let y = 1; y >= dy + 2; y--) if (!free(here.offset(dx, y, dz))) open = false; if (!open) continue; }
            if (!allowed(here, to)) continue;
            found.set(key(to), to);
            queue.push(to);
        }
    }
    return found;
}

/**
 * The cells near the portal, the cheapest first: few blocks to place, then few to dig, then a short walk. One with its
 * way out toward the portal is worth two blocks more: a walk to the portal later digs out through it, not the bed.
 * With `reach` (from walkableFrom) only those that can be walked to. No two of them are close together: when one can not
 * be got to after all, neither can its neighbour.
 */
export function planSites(at, portal, middle, from, { radius = 16, below = 7, above = 5, most = 6, reach = null } = {}) {
    const sites = [];
    const add = (stand, dir) => {
        const plan = cellPlan(stand, dir);
        const cost = siteCost(at, plan, portal);
        if (!cost || reach && !reach.has(key(cost.from))) return;
        const { x, y, z } = stand;
        const walk = Math.hypot(x + 0.5 - from.x, z + 0.5 - from.z) + 2 * Math.abs(y - Math.floor(from.y));
        const out = -dir[0] * (middle.x - x) - dir[1] * (middle.z - z) > 0 ? 0 : 6;
        sites.push({ ...plan, ...cost, score: cost.places.length * 3 + cost.digs.length + walk * 0.25 + out });
    };
    for (let x = middle.x - radius; x <= middle.x + radius; x++) for (let z = middle.z - radius; z <= middle.z + radius; z++) {
        for (let y = middle.y - below; y <= middle.y + above; y++) {
            const open = v(x, y, z);
            if (!isAir(at(open)) || reach && !reach.has(key(open))) continue;
            for (const dir of DIRS) {
                if (gapTo(open, portal) >= GAP) add(open, dir);
                add(open.offset(dir[0], 0, dir[1]), dir); // dug into the wall from here
            }
        }
    }
    sites.sort((a, b) => a.score - b.score);
    const apart = [];
    for (const site of sites) {
        if (apart.length >= most) break;
        if (apart.every(s => Math.hypot(s.stand.x - site.stand.x, s.stand.y - site.stand.y, s.stand.z - site.stand.z) >= 3)) apart.push(site);
    }
    return apart;
}

/** Where `to` is from `from`, in words: "9 blocks south and 2 west of the portal, 1 down". */
export function whereFrom(from, to, what = 'the portal') {
    const dx = Math.round(to.x - from.x), dz = Math.round(to.z - from.z), dy = Math.round(to.y - from.y);
    const parts = [];
    if (dz) parts.push(`${Math.abs(dz)} ${dz > 0 ? 'south' : 'north'}`);
    if (dx) parts.push(`${Math.abs(dx)} ${dx > 0 ? 'east' : 'west'}`);
    const flat = parts.length ? `${parts.join(' and ')} of ${what}` : `right by ${what}`;
    const n = Math.round(Math.hypot(dx, dz));
    return `${n} block${n === 1 ? '' : 's'} from ${what} (${flat}${dy ? `, ${Math.abs(dy)} ${dy > 0 ? 'up' : 'down'}` : ''})`;
}

/**
 * What a message from the server says of a bed, from its translation key (the third argument of 'messagestr' is the
 * message itself) or else its English text. Null for anything else.
 */
export function bedReply(text, message) {
    const keyOf = (m) => m?.translate ?? m?.json?.translate;
    const k = keyOf(message) ?? '';
    const s = String(text ?? '');
    if (k === 'block.minecraft.set_spawn' || /^Respawn point set/i.test(s)) return 'set';
    if (k === 'block.minecraft.bed.no_sleep' || /sleep only at night|only sleep at night/i.test(s)) return 'day';
    if (k === 'block.minecraft.bed.not_safe' || /may not rest now; there are monsters/i.test(s)) return 'unsafe';
    if (k === 'block.minecraft.bed.obstructed' || /bed is obstructed/i.test(s)) return 'obstructed';
    if (k === 'block.minecraft.bed.too_far_away' || /may not rest now; the bed is too far/i.test(s)) return 'far';
    if (k === 'block.minecraft.bed.occupied' || /bed is occupied/i.test(s)) return 'occupied';
    return null;
}

/**
 * Whether the bed has set the respawn point, from the replies to one use of it. The server sets the point before it
 * looks at the time and at monsters near, and says "Respawn point set" only when the point moves: a bed that was the
 * respawn point already says no more than "You can sleep only at night". "Obstructed" and "too far" come before it, and
 * set nothing.
 */
export function bedSetSpawn(replies, slept = false) {
    if (replies.includes('set')) return true;
    if (replies.includes('obstructed') || replies.includes('far') || replies.includes('occupied')) return false;
    return slept || replies.includes('day') || replies.includes('unsafe');
}

// ---- in the world ----

/** Movements that dig, place and jump over nothing, and that can not take the bot nearer the portal (keepsAway). */
function awayMovements(bot, portal) {
    const open_id = bot.registry.blocksByName.end_portal?.id;
    const hazard = hazardOf(portal, portal.filter(p => bot.blockAt(p)?.type === open_id));
    const movements = new pf.Movements(bot);
    movements.canDig = false; movements.allow1by1towers = false; movements.scafoldingBlocks = []; movements.allowParkour = false;
    for (const name of ['end_portal', 'end_portal_frame']) {
        const id = bot.registry.blocksByName[name]?.id;
        if (id !== undefined) { movements.blocksToAvoid.add(id); movements.blocksCantBreak.add(id); }
    }
    const neighbors = movements.getNeighbors.bind(movements);
    movements.getNeighbors = (node) => neighbors(node).filter(next => keepsAway(node, next, portal, GAP, hazard));
    return movements;
}

/** A short walk by awayMovements. False when there is no such way or it took too long. */
async function walkAway(bot, goal, portal, ms = 12000) {
    bot.pathfinder.setMovements(awayMovements(bot, portal));
    let timer;
    try {
        await Promise.race([bot.pathfinder.goto(goal), new Promise((_, no) => { timer = setTimeout(() => no(new Error('too long')), ms); })]);
        return true;
    } catch (err) {
        bot.pathfinder.setGoal(null);
        return false;
    } finally { clearTimeout(timer); }
}

/** Into the middle of the block it stands in, sneaking, so that the blocks around it can go in. */
async function center(bot, cell) {
    const middle = cell.offset(0.5, 0, 0.5);
    const off = () => Math.hypot(bot.entity.position.x - middle.x, bot.entity.position.z - middle.z);
    try {
        for (let i = 0; i < 30 && off() > 0.12 && !bot.interrupt_code; i++) {
            await bot.lookAt(middle.offset(0, bot.entity.eyeHeight ?? 1.62, 0), true);
            bot.setControlState('sneak', true);
            bot.setControlState('forward', true);
            await wait(50);
            bot.setControlState('forward', false);
            await wait(50);
        }
    } finally {
        bot.setControlState('forward', false);
        bot.setControlState('sneak', false);
    }
    await wait(150);
    return off() <= 0.25;
}

/** Breaks one block from where the bot stands, with the best tool it has. */
async function digAt(bot, pos) {
    const block = bot.blockAt(pos);
    if (isAir(block)) return true;
    if (!block || block.diggable === false || bot.interrupt_code) return false;
    try {
        if (bot.tool?.equipForBlock) await bot.tool.equipForBlock(block);
        else {
            const pick = bot.inventory.items().find(i => i.name.endsWith('_pickaxe'));
            if (pick) await bot.equip(pick, 'hand');
        }
        await bot.dig(block, true);
    } catch (err) { return false; }
    return isAir(bot.blockAt(pos));
}

const FACES = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];

const REACH = 4.5;

/**
 * Where to click on the side `face` of the block at pos: a point of that side, from 0 to 1 in the block, that is seen
 * from the eyes and in reach. Null when it is turned away, covered or too far: a player could not click it either.
 */
export function clickable(at, eye, pos, face) {
    const across = [0.5, 0.2, 0.8], free = [0, 1, 2].filter(i => [face.x, face.y, face.z][i] === 0);
    for (const a of across) for (const b of across) {
        const to = [face.x, face.y, face.z].map(n => (n > 0 ? 1 : 0));
        to[free[0]] = a; to[free[1]] = b;
        const point = pos.offset(...to), way = point.minus(eye), far = way.norm();
        if (far > REACH || way.x * face.x + way.y * face.y + way.z * face.z >= 0) continue;
        let clear = true;
        for (let d = 0.05; d < far - 0.02 && clear; d += 0.05) clear = !isWall(at(eye.plus(way.scaled(d / far)).floored()));
        if (clear) return v(...to);
    }
    return null;
}

/** Puts a block at pos against a side of a solid block beside it that is in sight, without a step. */
export async function placeAt(bot, pos, item_name) {
    if (isWall(bot.blockAt(pos))) return true;
    const item = bot.inventory.items().find(i => i.name === item_name);
    if (!item) return false;
    for (const [x, y, z] of FACES) {
        const against = bot.blockAt(pos.offset(x, y, z)), face = v(-x, -y, -z);
        if (!isWall(against)) continue;
        const delta = clickable(p => bot.blockAt(p), bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0), against.position, face);
        if (!delta) continue;
        try {
            if (bot.heldItem?.name !== item_name) await bot.equip(item, 'hand');
            await bot._placeBlockWithOptions(against, face, { delta, forceLook: true, swingArm: 'right' });
        } catch (err) { /* seen below */ }
        if (isWall(bot.blockAt(pos))) return true;
    }
    return false;
}

/** Whether a block item comes off by hand once placed (dirt, planks): what the way out is made of. */
const softItem = (bot, name) => !bot.registry.blocksByName[name]?.harvestTools;
/** How many blocks for the way out are carried. */
export const softCarried = (bot) => countOf(bot, n => isBuildingBlock(n) && n !== 'obsidian' && softItem(bot, n));

/**
 * The block to build with, from what is carried. The way out only from blocks that come off by hand; the rest from
 * stone first, and from soft ones only beyond the `keep` the way out still needs. Never obsidian.
 */
export function blockFor(bot, way_out, keep = 0) {
    const carried = [...new Set(bot.inventory.items().map(i => i.name))].filter(n => isBuildingBlock(n) && n !== 'obsidian');
    const soft = carried.filter(n => softItem(bot, n)).sort((a, b) => (b === 'dirt') - (a === 'dirt') || countOf(bot, n => n === b) - countOf(bot, n => n === a));
    if (way_out) return soft[0] ?? null;
    const hard = carried.filter(n => !softItem(bot, n)).sort((a, b) => (a === 'end_stone') - (b === 'end_stone'));
    if (hard.length > 0) return hard[0];
    return softCarried(bot) > keep ? soft[0] ?? null : null;
}

/**
 * The block for the way out: one that comes off by hand, and without any the one that is dug soonest with empty hands.
 * By hand the game takes five seconds for each point of hardness: 2 s for netherrack, 10 for cobblestone. That is slow after
 * a death, but far better than no respawn point.
 */
export function doorBlock(bot) {
    const hardness = (n) => bot.registry.blocksByName[n]?.hardness ?? 9;
    return blockFor(bot, true) ?? [...new Set(bot.inventory.items().map(i => i.name))].filter(n => isBuildingBlock(n) && n !== 'obsidian')
        .sort((a, b) => hardness(a) - hardness(b))[0] ?? null;
}

/** Builds the shell: each block against one already there whose side is in sight, the floor first and the roof last. */
const NO_BODY = /^(item|experience_orb|.*arrow|trident|snowball|egg|ender_pearl|eye_of_ender|experience_bottle|.*potion|.*fireball|fishing_bobber|area_effect_cloud|lightning_bolt|marker|.*display|interaction|painting|.*item_frame|leash_knot|player)$/;
/**
 * The mobs whose body reaches into one of these cells: no block goes in there. Mobs climb: with only the lower block of the
 * way out put down, what comes after the bot stands on it, right where the upper one belongs.
 */
export function inTheWay(entities, cells) {
    return entities.filter(e => {
        if (!e?.position || e.isValid === false || NO_BODY.test(e.name ?? 'item')) return false;
        const w = (e.width || 0.6) / 2, h = e.height || 1, p = e.position;
        return cells.some(c => p.x + w > c.x && p.x - w < c.x + 1 && p.z + w > c.z && p.z - w < c.z + 1 && p.y + h > c.y && p.y < c.y + 1);
    });
}

/** Strikes what stands in these cells, and any enemy at arm's length, from where the bot is. Returns the names of what it struck. */
async function clearCell(bot, cells, ms = 9000) {
    const struck = new Set(), start = Date.now(), me = () => bot.entity.position;
    while (Date.now() - start < ms && !bot.interrupt_code) {
        const others = Object.values(bot.entities).filter(e => e !== bot.entity && e.position && e.position.distanceTo(me()) < 6);
        const creeper = others.find(e => e.name === 'creeper' && Math.abs(e.position.y - me().y) < 2.5 && inSight(bot, e));
        if (creeper) { // the shield, or a blow and a step back: that has its own way
            struck.add('creeper');
            await defendSelf(bot, 6).catch(() => {});
            continue;
        }
        const body = inTheWay(others, cells), about = others.filter(e => mc.isHostile(e) && e.name !== 'creeper');
        const mob = [...body, ...about].find(e => inSight(bot, e));
        if (!mob) { if (!body.length) break; await wait(200); continue; }
        struck.add(mob.name);
        const weapon = bestWeapon(bot, true);
        if (weapon && bot.heldItem?.type !== weapon.type) await bot.equip(weapon, 'hand').catch(() => {});
        await bot.lookAt(inSight(bot, mob) ?? mob.position, true);
        try { bot.attack(mob); } catch (err) { /* gone */ }
        await wait(620);
    }
    return [...struck];
}

async function buildShell(bot, plan) {
    const door = new Set(plan.door.map(key));
    let left = plan.shell.filter(p => !isWall(bot.blockAt(p)));
    let used = 0;
    for (let round = 0; round < 4 && left.length > 0 && !bot.interrupt_code; round++) {
        left.sort((a, b) => a.y - b.y);
        for (const p of left) {
            if (bot.interrupt_code) break;
            const keep = plan.door.filter(d => !isWall(bot.blockAt(d))).length;
            const name = door.has(key(p)) ? doorBlock(bot) : blockFor(bot, false, keep);
            if (!name) continue;
            if (await placeAt(bot, p, name)) used++;
        }
        left = left.filter(p => !isWall(bot.blockAt(p)));
    }
    return { used, left };
}

/**
 * Uses the bed and listens to what the server says of it. At night the bot sleeps: then it lets the night go by, which
 * takes 5 seconds when every player sleeps, and gets up after 7 when not.
 */
async function useBed(bot, bed) {
    const replies = [];
    const heard = (text, position, message) => { const r = bedReply(text, message); if (r) replies.push(r); };
    bot.on('messagestr', heard);
    let slept = false, morning = false;
    const onSleep = () => { slept = true; };
    bot.once('sleep', onSleep);
    try {
        try { await bot.activateBlock(bed); } catch (err) { /* the replies tell */ }
        for (let i = 0; i < 30 && !replies.some(r => r !== 'set') && !slept; i++) await wait(100);
        await wait(400); // "Respawn point set" and the reason it can not sleep come together
        if (slept || bot.isSleeping) {
            slept = true;
            // the night goes by when every player sleeps; otherwise get up
            for (let i = 0; i < 70 && bot.isSleeping; i++) await wait(100);
            morning = !bot.isSleeping;
            if (bot.isSleeping) { try { await bot.wake(); } catch (err) { /* already up */ } await wait(300); }
        }
    } finally {
        bot.removeListener('messagestr', heard);
        bot.removeListener('sleep', onSleep);
    }
    return { replies, slept, morning, set: bedSetSpawn(replies, slept) };
}

const BED = /_bed$/;
const WOOLS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];

/** A bed from the inventory, or one made from 3 wool of one colour and 3 planks when no walk is needed for it. */
async function bedItem(bot, portal) {
    const bed = bot.inventory.items().find(i => BED.test(i.name));
    if (bed) return bed.name;
    const colour = WOOLS.find(c => countOf(bot, n => n === `${c}_wool`) >= 3);
    const planks = countOf(bot, n => n.endsWith('_planks'));
    if (!colour || planks < 3) return null;
    const table = bot.findBlock?.({ matching: bot.registry.blocksByName.crafting_table.id, maxDistance: 16 });
    const by_table = table && table.position.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position) < 4;
    const own_table = !table && (countOf(bot, n => n === 'crafting_table') > 0 || planks >= 7);
    if (!by_table && !own_table) return null;
    // craftRecipe can put a table down and step aside for it: never by the portal
    if (gapTo(bot.entity.position.floored(), portal) < 8) return null;
    await craftRecipe(bot, `${colour}_bed`, 1);
    return bot.inventory.items().find(i => BED.test(i.name))?.name ?? null;
}

/** The modes that would walk the bot off while it builds: put back as they were at the end. */
const MOVING = ['unstuck', 'item_collecting', 'elbow_room', 'torch_placing', 'idle_staring', 'hunting', 'cowardice', 'aggression'];
export async function stayingPut(bot, part) {
    const known = (m) => { try { bot.modes.isOn(m); return true; } catch (err) { return false; } };
    const modes = bot.modes ? MOVING.filter(m => known(m) && !bot.modes.isPaused(m)) : [];
    for (const m of modes) bot.modes.pause(m);
    try { return await part(); } finally { for (const m of modes) bot.modes.unpause(m); }
}

/**
 * Keeps bot.end_spawn true from the start of the bot: whatever bed the server says is the respawn point now, used by a
 * command, a program or a walk past it, is the one. spawnState looks at whether that is near the portal. Called once.
 */
export function watchSpawn(bot) {
    if (bot.end_spawn_watched) return;
    bot.end_spawn_watched = true;
    bot.on('messagestr', (text, position, message) => {
        if (bot.end_spawn_setting || bedReply(text, message) !== 'set') return;
        let bed = null;
        try {
            const ids = Object.values(bot.registry.blocksByName).filter(b => BED.test(b.name)).map(b => b.id);
            bed = bot.findBlocks({ matching: ids, maxDistance: 6, count: 8 }).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0] ?? null;
        } catch (err) { /* no world to look at */ }
        bot.end_spawn = { pos: (bed ?? bot.entity.position.floored()).clone(), at: Date.now(), bed: !!bed };
    });
    bot.on('spawnReset', () => { bot.end_spawn = null; });
}

/** A bed the bot can use from where it stands, far enough from the portal: the one of an earlier call. */
function bedInReach(bot, portal) {
    const feet = bot.entity.position;
    const ids = Object.values(bot.registry.blocksByName).filter(b => BED.test(b.name)).map(b => b.id);
    return bot.findBlocks({ matching: ids, maxDistance: 4, count: 4 })
        .filter(p => gapTo(p, portal) >= GAP && Math.abs(p.x + 0.5 - feet.x) <= 2.5 && Math.abs(p.z + 0.5 - feet.z) <= 2.5 && Math.abs(p.y - feet.y) <= 1)
        .map(p => bot.blockAt(p)).find(Boolean) ?? null;
}

export async function setSpawnNearPortal(bot) {
    /**
     * In the portal room of a stronghold (or by an open end portal): make a small closed cell at least 5 blocks from the
     * portal, put a bed in it and use it, so that a death in the End brings the bot back here and not to the world spawn.
     * By day too: the respawn point is set even when it is too early to sleep. Needs a bed (or 3 wool of one colour and
     * 3 planks) and up to 20 blocks, best with 2 dirt or planks for the way out (after a death in the End the bot wakes in
     * the cell with empty hands); a pocket in a wall takes fewer. Overworld only: beds explode in the Nether and the End.
     * The bot is left in the cell: the two blocks at its back, toward the portal, are the way out. Never break the bed.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {Promise<boolean>} true if the respawn point is by the portal.
     * @example
     * if (await skills.setSpawnNearPortal(bot)) await skills.enterEndPortal(bot);
     **/
    if (inNether(bot) || inEnd(bot)) { log(bot, 'Beds explode in the Nether and the End. Set the respawn point by the end portal in the overworld, before you go in.'); return false; }
    watchSpawn(bot);
    const portal = portalBlocks(bot, 48);
    const middle = middleOf(portal);
    if (!middle) { log(bot, 'No end portal or portal frame within 48 blocks. Go to the portal room of the stronghold first: openEndPortal takes you there.'); return false; }
    const far = Math.hypot(bot.entity.position.x - middle.x - 0.5, bot.entity.position.z - middle.z - 0.5);
    if (far > 24 || Math.abs(bot.entity.position.y - middle.y) > 10) {
        log(bot, `The end portal is ${Math.round(far)} blocks away${Math.abs(bot.entity.position.y - middle.y) > 10 ? `, ${Math.round(Math.abs(bot.entity.position.y - middle.y))} up or down` : ''}. Get into its room first (openEndPortal takes you there), then set the spawn.`);
        return false;
    }
    const had = bot.end_spawn?.pos;
    if (had && Math.hypot(had.x - middle.x, had.z - middle.z) < READY.spawn_within && bot.blockAt(v(had.x, had.y, had.z))?.name?.endsWith('_bed')) {
        const where = whereFrom(middle, bot.end_spawn.pos);
        if (bedHasRoom(bot) === false && !await makeRoom(bot)) {
            const { stand } = cellOf(bot);
            log(bot, `The bed ${where} is there, but the place to stand beside it is filled with blocks, and I could not dig it free. A death would take the respawn point away. Dig out ${stand.x}, ${stand.y}, ${stand.z} and the block over it, then give this again.`);
            return false;
        }
        log(bot, `The respawn point is set already, at the bed ${where}.`);
        return true;
    }
    bot.end_spawn_setting = true;
    try {
        return await stayingPut(bot, () => setSpawn(bot, portal, middle));
    } finally { bot.end_spawn_setting = false; }
}

// ---- a place to stand up beside the bed ----
// After a death the server puts the player beside the bed: on one of the ten cells round it with a floor and two free
// blocks, or on the bed with two free blocks over it (its code, BedBlock.findStandUpPosition). It finds none: the respawn
// point is deleted, and the player stands at the world spawn. In a closed cell that was one place, and a bot that left
// through the roof, on dirt it put under its own feet, had filled it: after three deaths of six it stood at the world spawn.

const DANGER = /lava|fire|magma|cactus|sweet_berry|wither_rose|powder_snow/;

/** The cells round a bed at which the server would let a player stand up, as far as they are free now. */
export function standPlaces(at, head, foot) {
    const f = v(head.x - foot.x, 0, head.z - foot.z), s = v(f.z, 0, f.x);
    const round = [-1, 0, 1, 2].flatMap(back => (back === -1 || back === 2 ? [0, 1, -1] : [1, -1]).map(side => head.offset(-f.x * back + s.x * side, 0, -f.z * back + s.z * side)));
    const free = (p) => { const b = at(p); return !!b && b.boundingBox !== 'block' && !DANGER.test(b.name); };
    const on_floor = round.filter(p => { const floor = at(p.offset(0, -1, 0)); return isWall(floor) && !DANGER.test(floor.name) && free(p) && free(p.offset(0, 1, 0)); });
    const on_bed = [head, foot].filter(p => free(p.offset(0, 1, 0)) && free(p.offset(0, 2, 0)));
    return [...on_floor, ...on_bed];
}

/** Whether a place beside the one to stand can be dug out without opening the cell or letting anything in. */
export function nicheFits(at, stand, p, portal) {
    if (gapTo(p, portal) < WALL_GAP || !isWall(at(p.offset(0, -1, 0))) || !isWall(at(p.offset(0, 2, 0))) || FALLING.includes(at(p.offset(0, 2, 0)).name)) return false;
    for (const q of [p, p.offset(0, 1, 0)]) {
        const b = at(q);
        if (!isWall(b) || b.diggable === false || isInfested(b.name) || FALLING.includes(b.name) || NEVER.includes(b.name)) return false;
        for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const n = q.offset(x, 0, z); if (!(n.x === stand.x && n.z === stand.z) && !isWall(at(n))) return false; }
    }
    return true;
}

/** The two blocks of the way out put back, from outside or inside. No harm when it does not work: the bed counts all the same. */
async function shutDoor(bot, door) {
    for (const p of door) { const name = doorBlock(bot); if (name && !isWall(bot.blockAt(p))) await placeAt(bot, p, name); }
}

/** The bed of the respawn point with its cell, read from the blocks: after a restart nothing of it is remembered. */
function cellOf(bot, near = 0) {
    let bed = bot.end_spawn?.pos ? bot.blockAt(bot.end_spawn.pos) : null;
    if (!BED.test(bed?.name ?? '') && near) {
        const ids = Object.values(bot.registry.blocksByName).filter(b => BED.test(b.name)).map(b => b.id);
        const p = bot.findBlocks({ matching: ids, maxDistance: near, count: 1 })[0];
        bed = p ? bot.blockAt(p) : null;
    }
    if (!bed || !BED.test(bed.name)) return null;
    const is_head = bed.getProperties?.().part === 'head', off = headOffset(bed);
    const head = is_head ? bed.position : bed.position.plus(off), foot = is_head ? bed.position.minus(off) : bed.position;
    const stand = foot.minus(off), back = v(-off.x, 0, -off.z), door = [stand.plus(back), stand.plus(back).offset(0, 1, 0)];
    const outside = [door[0].plus(back), door[0].offset(back.z, 0, back.x), door[0].offset(-back.z, 0, -back.x)];
    return { head, foot, stand, back, door, outside };
}
const canStand = (bot, p) => isAir(bot.blockAt(p)) && isAir(bot.blockAt(p.offset(0, 1, 0))) && isWall(bot.blockAt(p.offset(0, -1, 0)));

/** Out of the cell by its way out, which is shut behind the bot. Nothing is put inside. True when it is out, or was not in it. */
export async function leaveCell(bot) {
    const cell = cellOf(bot, 4);
    if (!cell) return true;
    const { stand, back, door, outside } = cell;
    const here = bot.entity.position.offset(0, 0.01, 0).floored(), across = (here.x - stand.x) * back.x + (here.z - stand.z) * back.z;
    // in a cell of ours: beside the bed or on it, under a roof, with the way out closed
    if (across >= 1 || across < -2 || Math.abs(here.y - stand.y) > 1 || bot.entity.position.distanceTo(stand.offset(0.5, 0, 0.5)) > 3) return true;
    if (!isWall(bot.blockAt(stand.offset(0, 2, 0))) || !door.some(p => isWall(bot.blockAt(p)))) return true;
    const portal = portalBlocks(bot, 48);
    await center(bot, stand);
    for (const p of [door[1], door[0]]) if (!await digAt(bot, p)) return false;
    const out = outside.find(p => canStand(bot, p));
    if (!out || !await walkAway(bot, new pf.goals.GoalBlock(out.x, out.y, out.z), portal, 6000)) return false;
    await center(bot, out);
    await shutDoor(bot, door);
    return true;
}

/** Whether a player can stand up by the bed of the respawn point. Null when the bed is not loaded, or not known. */
export function bedHasRoom(bot) {
    const cell = bot.end_spawn?.pos ? cellOf(bot) : null;
    return cell ? standPlaces(p => bot.blockAt(p), cell.head, cell.foot).length > 0 : null;
}

/** Digs the place to stand by the bed free again, from its way out, and shuts that. */
export async function makeRoom(bot) {
    const cell = cellOf(bot);
    if (!cell) return false;
    const { stand, door, outside } = cell, portal = portalBlocks(bot, 48);
    for (const p of outside.filter(q => canStand(bot, q))) {
        if (bot.interrupt_code || !await walkAway(bot, new pf.goals.GoalBlock(p.x, p.y, p.z), portal)) continue;
        for (const q of [door[1], door[0]]) await digAt(bot, q);
        if (!await walkAway(bot, new pf.goals.GoalBlock(door[0].x, door[0].y, door[0].z), portal, 5000)) continue;
        for (const q of [stand.offset(0, 1, 0), stand]) await digAt(bot, q);
        await walkAway(bot, new pf.goals.GoalBlock(p.x, p.y, p.z), portal, 5000);
        await center(bot, p);
        await shutDoor(bot, door);
        break;
    }
    return bedHasRoom(bot) === true;
}

/** Once more, when the room has no place for the bed: without the water that was poured out in it, and then out in a corridor. */
async function elsewhere(bot, portal, middle, tried) {
    if (!tried.water && await takeBackWater(bot, middle)) return await setSpawn(bot, portal, middle, middle, { water: true });
    if (tried.corridor || bot.interrupt_code) return null;
    const place = await goToBedPlace(bot, portal, middle);
    return place ? await setSpawn(bot, portal, middle, place, { water: true, corridor: true }) : null;
}

async function setSpawn(bot, portal, middle, around = middle, tried = {}) {
    const keep = (head, foot, stand) => {
        bot.end_spawn = { pos: head.clone(), foot: foot.clone(), stand: stand.clone(), portal: middle.clone(), at: Date.now() };
    };
    // the bed of an earlier call, from inside its cell (after a restart nothing of it is remembered)
    const old = bedInReach(bot, portal);
    if (old) {
        const use = await useBed(bot, old);
        if (use.set) {
            const is_head = old.getProperties?.().part === 'head';
            const head = is_head ? old.position : old.position.plus(headOffset(old));
            const foot = is_head ? old.position.minus(headOffset(old)) : old.position;
            keep(head, foot, foot.minus(headOffset(old)));
            log(bot, `Respawn point set at the bed you are by, ${whereFrom(middle, head)}.`);
            return true;
        }
    }

    const bed_name = await bedItem(bot, portal);
    if (bot.interrupt_code) return false;
    if (!bed_name) {
        const wool = WOOLS.some(c => countOf(bot, n => n === `${c}_wool`) >= 3);
        const ids = Object.values(bot.registry.blocksByName).filter(b => BED.test(b.name)).map(b => b.id);
        const placed = findSeenBlocks(bot, { matching: ids, maxDistance: 32, count: 8 }).find(p => gapTo(p, portal) >= GAP && p.distanceTo(middle) < READY.spawn_within);
        const there = placed ? ` There is a bed ${whereFrom(middle, placed)}, at ${placed.x}, ${placed.y}, ${placed.z}: get in beside it (into its cell by its way out) and give this again.` : '';
        log(bot, (wool ? 'No bed. You have the wool and planks for one: craft it away from the portal (a crafting table is needed), then try again.' : 'No bed, and not 3 wool of one colour and 3 planks to make one. Wool comes from sheep.') + there);
        return false;
    }

    const cache = new Map();
    const at = (p) => { const k = key(p); if (!cache.has(k)) cache.set(k, bot.blockAt(p)); return cache.get(k); };
    const carried = countOf(bot, n => isBuildingBlock(n) && n !== 'obsidian');
    const feet = bot.entity.position.offset(0, 0.01, 0).floored();
    const open_id = bot.registry.blocksByName.end_portal?.id;
    const hazard = hazardOf(portal, portal.filter(p => at(p)?.type === open_id));
    const reach = walkableFrom(at, feet, around, (from, to) => keepsAway(from, to, portal, GAP, hazard));
    const found = planSites(at, portal, around, bot.entity.position, { reach });
    const sites = found.filter(s => s.places.length + 1 <= carried);
    if (found.length === 0) {
        const set = await elsewhere(bot, portal, middle, tried);
        if (set !== null || bot.interrupt_code) return !!set;
    }
    if (sites.length === 0) {
        if (found.length) log(bot, `Carry more blocks: the cheapest cell here takes ${Math.min(...found.map(s => s.places.length + 1))}, and you have ${carried}. Dig some stone or cobblestone here, away from the portal, and try again.`);
        else log(bot, `Found no place for a cell 5 blocks from the portal among the ${reach.size} places you can walk to from here without digging. Go out into a corridor of the stronghold, up to 40 blocks from the portal: any bed used there counts as well.`);
        return false;
    }

    const failed = [];
    for (const site of sites) {
        if (bot.interrupt_code) return false;
        const pocket = !site.from.equals(site.stand), name = `${site.stand.x}, ${site.stand.y}, ${site.stand.z}`;
        if (!await walkAway(bot, new pf.goals.GoalBlock(site.from.x, site.from.y, site.from.z), portal) || !bot.entity.position.floored().equals(site.from)) {
            failed.push(`${name}: did not get there`);
            continue;
        }
        if (pocket) {
            // from the way out: the place to stand first, then in
            await center(bot, site.from);
            let dug = true;
            for (const p of [site.stand.offset(0, 1, 0), site.stand]) dug = dug && await digAt(bot, p);
            if (bot.interrupt_code) return false;
            if (!dug || !await walkAway(bot, new pf.goals.GoalBlock(site.stand.x, site.stand.y, site.stand.z), portal, 5000) || !bot.entity.position.floored().equals(site.stand)) {
                failed.push(`${name}: ${dug ? 'did not get in' : `could not dig out ${at(site.stand)?.name}`}`);
                continue;
            }
        }
        await center(bot, site.stand);

        for (const p of site.inside) {
            if (!p.equals(site.stand) && !await digAt(bot, p)) { failed.push(`${name}: could not dig out ${bot.blockAt(p)?.name}`); break; }
        }
        if (bot.interrupt_code) return false;
        if (site.inside.some(p => !isAir(bot.blockAt(p)))) continue;
        // a mob in the last gap keeps it open: struck, and the block put in again
        let used = 0, left = [], struck = [];
        for (let round = 0; round < 3 && !bot.interrupt_code; round++) {
            struck.push(...await clearCell(bot, [...site.inside, ...site.shell.filter(p => !isWall(bot.blockAt(p)))]));
            if (!bot.entity.position.floored().equals(site.stand) && !await walkAway(bot, new pf.goals.GoalBlock(site.stand.x, site.stand.y, site.stand.z), portal, 5000)) break;
            await center(bot, site.stand); // pushed off the middle, its own body is in the way of the walls
            const built = await buildShell(bot, site);
            used += built.used; left = built.left;
            if (!left.length && !inTheWay(Object.values(bot.entities).filter(e => e !== bot.entity), site.inside).length) break;
            const there = left.map(p => `${p.x}, ${p.y}, ${p.z} (${inTheWay(Object.values(bot.entities), [p]).map(e => e.name).join(', ') || `no mob, ${bot.blockAt(p)?.name}`})`);
            console.log(`The cell at ${name}, round ${round + 1}: ${there.length ? `open at ${there.join('; ')}` : 'closed, with a mob in it'}; bot at ${bot.entity.position.toArray().map(n => n.toFixed(2)).join(', ')}`);
        }
        if (bot.interrupt_code) return false;
        left = site.shell.filter(p => !isWall(bot.blockAt(p)));
        if (left.length > 0) {
            struck = [...new Set(struck)];
            failed.push(`${name}: ${left.length} blocks of its walls did not go in${struck.length ? `, with ${struck.join(' and ')} about` : ''}${blockFor(bot, false) ? '' : ', and you have run out of blocks'}`);
            for (const p of [...site.door].reverse()) await digAt(bot, p); // out again, to the next place
            continue;
        }
        if (!bot.entity.position.floored().equals(site.stand)) { log(bot, 'Was pushed out of the cell while building it. Try again.'); return false; }

        // one or two more places to stand up at, beside this one, where the rock behind them is whole: with a single one
        // one block in the wrong place deletes the respawn point
        const [sx, sz] = [site.dir[1], site.dir[0]];
        let dug_more = 0;
        for (const p of [site.stand.offset(sx, 0, sz), site.stand.offset(-sx, 0, -sz)]) {
            if (bot.interrupt_code || !nicheFits(q => bot.blockAt(q), site.stand, p, portal)) continue;
            for (const q of [p.offset(0, 1, 0), p]) if (await digAt(bot, q)) dug_more++;
        }
        await center(bot, site.stand);

        // the bed: its foot in front of the bot, the head one further, as the bot faces
        const floor = bot.blockAt(site.foot.offset(0, -1, 0));
        try {
            await bot.equip(bot.inventory.items().find(i => i.name === bed_name), 'hand');
            await bot.placeBlock(floor, v(0, 1, 0));
        } catch (err) { /* looked at below */ }
        await wait(200);
        const foot = bot.blockAt(site.foot), head = bot.blockAt(site.head);
        if (!BED.test(foot?.name ?? '') || !BED.test(head?.name ?? '')) {
            log(bot, `Could not put the bed down in the cell (${foot?.name} and ${head?.name} there).`);
            return false;
        }
        const use = await useBed(bot, foot);
        const where = whereFrom(middle, site.head);
        if (!use.set) {
            const why = use.replies.find(r => r !== 'set') ?? 'nothing';
            log(bot, `Put the bed down ${where}, but the server did not set the respawn point (it said: ${why}). Try again.`);
            return false;
        }
        keep(site.head, site.foot, site.stand);
        const night = use.morning ? ' Slept until the server ended the night.' : use.slept ? ' Slept, and got up again: the night goes on.' : '';
        log(bot, `Respawn point set: the bed is ${where}, in a closed cell (${used} blocks used${site.digs.length + dug_more ? `, ${site.digs.length + dug_more} dug` : ''}).${night} `
            + `A death in the End now brings you back here. You are in the cell: its way out is the two blocks at ${site.door[0].x}, ${site.door[0].y}, ${site.door[0].z} and over it, toward the portal (enterEndPortal opens it and shuts it behind you); never break the bed, and put no block beside it. `
            + `After a death you wake here with empty hands and dig out by hand${site.door.some(p => bot.registry.blocksByName[bot.blockAt(p)?.name]?.harvestTools) ? ', which takes some seconds for each of the two blocks: they are of stone, for you had no dirt or planks' : ''}.`);
        return true;
    }
    if (!bot.interrupt_code && !tried.corridor) {
        const set = await elsewhere(bot, portal, middle, tried);
        if (set !== null) return set;
    }
    if (!bot.interrupt_code) log(bot, `No cell could be made at the ${failed.length} places tried (${failed.join('; ')}). Go out into a corridor of the stronghold, up to 40 blocks from the portal, and try there: any bed used there counts as well.`);
    return false;
}

/** From the foot of a bed to its head. */
function headOffset(bed) {
    const facing = bed.getProperties?.().facing;
    const [x, z] = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }[facing] ?? [0, 0];
    return v(x, 0, z);
}
