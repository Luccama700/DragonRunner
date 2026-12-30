// Skills for the Nether: pearls, blaze rods, gold for goods, food, finding a fortress or a forest, and the way back.
// They fight from places nothing can walk into. Where to dig and build is worked out in nether_plan.js.
// (skills.js re-exports this file, so what is taken from it here may only be used inside the functions.)
import settings from "../../../settings.js";  // (4.8) blaze_dash: "off" in box_settings.json ends the dash; the box clears env vars
import process from 'node:process';
import pf from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import * as mc from '../../utils/mcdata.js';
import * as world from './world.js';
import { portalInSight } from '../portals.js';
import * as sight from './sight.js';
import { findSeenBlocks, isHonest } from './sight.js';
import { tourFortress, isFloorName, insideCell, SEEN_FAR, END_FAR, END_MS } from './fortress_tour.js'; // (v5) fortress_tour, tour_ends
import { longWay, trailOf, LONG_MS } from './long_way.js'; // (v5) tour_ends: the walk in legs
import { declareWait, lyingInWait } from './progress.js';
import { log, goToGoal, goToPosition, moveAway, bestWeapon, isSheltered, craftRecipe, collectBlock, bridgeFoe, standOffBridge } from './skills.js';
import { freshPickaxe, pickaxesShort, pickStoneHeld, pickUses, USES_LOW } from './digging.js';
import { bankItems } from './recover.js';
import { huntFor, stillNeeded } from './belongings.js';
import { inSight, canBurrow, burrow as downAndShut } from './escape.js';
import { fightFromCell } from './cell_fight.js';
import { stepDanger, guardMovements } from './nether_safety.js';
import { FLAT, AROUND, up, planStand, planTunnel, planChamber, groundRound, nearHome, nextLeg, withProps } from './nether_plan.js';

// what the stands and tunnels are built of: nothing that falls, and nothing an enderman carries off
const FILLER = /^(netherrack|cobblestone|cobbled_deepslate|nether_bricks|blackstone|basalt|smooth_basalt|stone|deepslate|andesite|diorite|granite|tuff|end_stone|.*_planks)$/;
// what blaze, enderman and hoglin hunts do without while they run: each of these would walk the bot out of its stand
const PAUSED = ['self_defense', 'aggression', 'cowardice', 'unstuck', 'hunting', 'item_collecting', 'torch_placing', 'elbow_room'];
const BAD_FOOD = /rotten_flesh|spider_eye|poisonous_potato|pufferfish|^chicken$|chorus|suspicious/;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const middle = (cell) => cell.offset(0.5, 0, 0.5);
const cellOf = (bot) => bot.entity.position.offset(0, 0.2, 0).floored();
const eyeOf = (bot) => bot.entity.position.offset(0, 1.62, 0);
const solid = (bot, p) => bot.blockAt(p, false)?.boundingBox === 'block';
const reading = (bot) => (p) => bot.blockAt(p, false);
const count = (bot, name) => bot.inventory.items().reduce((sum, item) => sum + (item.name === name ? item.count : 0), 0);
// what is built with first: in a blaze's reach not netherrack, on which a fireball's fire burns for ever
// The stones and planks of the next pickaxes go last of all: five of them, or one in a blaze's reach. They count all the same, a hole is closed with anything.
const PICK_STONE = /^(cobblestone|cobbled_deepslate|blackstone)$/, STONES_KEPT = 15, STONES_BY_FIRE = 3;
export const fillers = (bot) => {
    // (r4) and with a pickaxe short they are no blocks at all (pickStoneHeld): the three it had went into the cell, and none was made
    const held = pickStoneHeld(bot), items = bot.inventory.items().filter(item => FILLER.test(item.name) && item.name !== held), stones = items.reduce((sum, item) => sum + (PICK_STONE.test(item.name) ? item.count : 0), 0);
    const kept = stones <= (bot._fill_last ? STONES_BY_FIRE : STONES_KEPT);
    const rank = (item) => PICK_STONE.test(item.name) && kept ? 3 : /_planks$/.test(item.name) ? 2 : bot._fill_last?.test(item.name) ? 1 : 0;
    return items.sort((a, b) => rank(a) - rank(b));
};
const fillerCount = (bot) => fillers(bot).reduce((sum, item) => sum + item.count, 0);
const burning = (bot) => (Number(bot.entity.metadata?.[0] ?? 0) & 1) !== 0;
const alive = (bot, e) => !!e && bot.entities[e.id] === e && e.isValid !== false;
const HEARD = 16, REMEMBERED = 5000, ITEM_REMEMBERED = 60000, LOOK_AGAIN = 400, IN_VIEW = 64;
/**
 * The rule for mobs of the hunts, where sight.js has none (knowsMob): on "honest" one counts when a line from the eyes reaches
 * its body, whichever way the bot faces, for 5 s after that, or as near as its sounds carry. An item makes none, and stays.
 */
function seenOrHeard(bot, e) {
    if (!isHonest()) return true;
    const book = bot.mobs_seen ??= new WeakMap(), now = Date.now(), off = e.position.distanceTo(bot.entity.position);
    const known = book.get(e) ?? { at: 0, looked: 0 };
    book.set(e, known);
    if (off <= HEARD && e.name !== 'item') known.at = now;
    else if (now - known.looked >= LOOK_AGAIN) {
        known.looked = now;
        if (off <= IN_VIEW && [0.9, 0.5, 0.15].some(h => clearLine(bot, eyeOf(bot), e.position.offset(0, h * (e.height ?? 1.8), 0)))) known.at = now;
    }
    return now - known.at < (e.name === 'item' ? ITEM_REMEMBERED : REMEMBERED);
}
/** Whether the bot can know of a mob. An object, so that a test can say what is seen. */
export const SENSES = { knows: sight.knowsMob ?? seenOrHeard };
const aware = (bot, e) => SENSES.knows(bot, e);
/** The mobs of these kinds that the bot knows of, the nearest first. */
const mobs = (bot, names, range) => Object.values(bot.entities)
    .filter(e => e !== bot.entity && e.position && names.includes(e.name) && e.position.distanceTo(bot.entity.position) <= range && aware(bot, e))
    .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
const at = (p) => `(${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)})`;
// NETHER_TRACE=1: what the hunts do, step by step, on the console (for the test runs)
const trace = (bot, text) => { if (process.env.NETHER_TRACE) console.log(`[${bot.username} ${new Date().toISOString().slice(11, 19)}] ${text}`); };

// where the time of a hunt goes, in ms by what it was spent on: one clock, switched from one thing to the next
function phase(bot, name) {
    const clock = bot.hunt_clock;
    if (!clock || clock.on === name) return;
    clock.spent[clock.on] = (clock.spent[clock.on] ?? 0) + Date.now() - clock.since;
    clock.on = name; clock.since = Date.now();
}
const timeSpent = (bot) => { const on = bot.hunt_clock?.on; phase(bot, ''); phase(bot, on); return Object.entries(bot.hunt_clock?.spent ?? {}).filter(([name, ms]) => name && ms > 500).sort((a, b) => b[1] - a[1]).map(([name, ms]) => `${name} ${Math.round(ms / 1000)}`).join(', '); };

/** Puts out fire in the bot's cell and next to it: a fireball's, on the floor or a wall. */
async function douse(bot) {
    const c = cellOf(bot);
    for (const p of [c, up(c), ...AROUND.map(d => c.plus(d)), ...AROUND.map(d => up(c).plus(d))]) {
        const block = bot.blockAt(p, false);
        if (!/^(soul_)?fire$/.test(block?.name ?? '')) continue;
        trace(bot, `fire at ${at(p)}, put out`);
        await within(800, () => bot.dig(block, true));
    }
}

/** Runs something of the bot's for no longer than ms, whatever becomes of it. True when it went through. */
async function within(ms, run) {
    let timer;
    const done = (async () => { try { await run(); return true; } catch (err) { return false; } })();
    try { return await Promise.race([done, new Promise(resolve => { timer = setTimeout(() => resolve(false), ms); })]); } finally { clearTimeout(timer); }
}

const GIVE_UP_MS = 3000;
// ---- (v5, B8) a walk of ours ends at once when it is cut ----
// One died to wither skeletons while "waiting for code to finish executing" was said 18 times: the tour of the fortress had been cut by a
// reflex, and went on for five seconds more (a cell closed for 3 s and a sleep of 2 s that asked nobody; the walks took the goal away and
// then waited up to 3 s for the pathfinder to say it was over). Now what is cut stops the pathfinder and the digging and returns.
/** Stops the walk and the dig that are going on, now. */
function cutNow(bot) {
    try { bot.pathfinder?.setGoal(null); } catch (err) { /* no walk */ }
    try { bot.pathfinder?.stop?.(); } catch (err) { /* no walk */ }
    try { bot.stopDigging?.(); } catch (err) { /* no dig */ }
    try { bot.clearControlStates?.(); } catch (err) { /* nothing held */ }
}
/** What `run` gives, or 'cut' as soon as the bot is interrupted: asked every 50 ms, and the walk and dig are stopped then. `run` is not waited for. */
export function untilCut(bot, run) {
    const going = Promise.resolve(run).catch(() => undefined);
    if (bot.interrupt_code) { cutNow(bot); return Promise.resolve('cut'); }
    return new Promise(resolve => {
        const watch = setInterval(() => { if (bot.interrupt_code) { clearInterval(watch); cutNow(bot); resolve('cut'); } }, 50);
        going.then(value => { clearInterval(watch); resolve(value); });
    });
}
/** A sleep that ends when the bot is interrupted. */
async function napUnlessCut(bot, ms) { for (const until = Date.now() + ms; Date.now() < until && !bot.interrupt_code;) await sleep(Math.min(50, Math.max(1, until - Date.now()))); }
/** Walks to a goal for no longer than ms, and does not return before the walk has ended (or 3 s after it was called off): a walk left alone goes on. */
async function walk(bot, goal, ms) {
    const end = Date.now() + ms;
    let over = false, there = false;
    goToGoal(bot, goal).then(() => { there = true; }, () => {}).finally(() => { over = true; });
    while (!over && Date.now() < end && !bot.interrupt_code) await sleep(50);
    // (r4 swarm) a walk whose promise never settles is given up 3 s after its goal was taken away: the job hung for good on it
    for (const until = Date.now() + GIVE_UP_MS; !over && Date.now() < until;) { bot.pathfinder.setGoal(null); await sleep(50); }
    return there;
}

/** walk, in the open and with goTo's care for lava and drops, for as long as it is wanted. */
async function walkWithCare(bot, to, near, ms, wanted = () => true) {
    const during = bot.hunt_clock?.on;
    if (during !== 'picking up') phase(bot, 'walking');
    const until = Date.now() + ms, { x, y, z } = to;
    let over = false, called_off = null;
    goToPosition(bot, x, y, z, near, true).catch(() => {}).finally(() => { over = true; });
    while (!over) {
        if (Date.now() > until || bot.interrupt_code || !wanted()) {
            // the care's own way to stop for good: with the goal taken away alone it goes on in hops, or digs down
            if (bot.walk_care) bot.walk_care.broke_off ??= 'called off';
            bot.pathfinder.setGoal(null);
            called_off ??= Date.now();
            if (Date.now() - called_off > GIVE_UP_MS) break;
        }
        await sleep(50);
    }
    phase(bot, during);
}

/** True when a mob's body is in a cell. A block is not placed there: the server refuses it. */
function occupied(bot, p) {
    return Object.values(bot.entities).some(e => {
        if (!e.position || /item|arrow|orb|fireball/.test(e.name ?? '')) return false;
        const w = (e.width ?? 0.6) / 2;
        return e.position.x + w > p.x && e.position.x - w < p.x + 1 && e.position.z + w > p.z && e.position.z - w < p.z + 1
            && e.position.y + (e.height ?? 1.8) > p.y && e.position.y < p.y + 1;
    });
}

/** Where the side of a block that faces the cell p is seen from the eyes within a hand's reach, as a point in the block; or null. */
function seenFace(bot, p, d) {
    const eye = eyeOf(bot), block = p.plus(d);
    for (const a of [0.5, 0.2, 0.8]) for (const b of [0.5, 0.2, 0.8]) {
        const flat = [a, b], on = [d.x, d.y, d.z].map(n => (n > 0 ? 0 : n < 0 ? 1 : flat.shift()));
        const point = block.offset(...on), way = point.minus(eye);
        if (way.norm() > 4.5 || way.x * d.x + way.y * d.y + way.z * d.z <= 0) continue;
        if (clearLine(bot, eye, point.minus(new Vec3(d.x, d.y, d.z).scaled(0.02)))) return new Vec3(...on);
    }
    return null;
}

/** What is not built against: a click opens it, or it is no wall. */
const NOT_AGAINST = /chest|furnace|crafting|barrel|spawner|door|button|lever/;
/** Fills one cell from where the bot stands. last: even when the command has been cut, for a hole that must not stay open. */
async function put(bot, p, last = false) {
    if (solid(bot, p)) return true;
    if (occupied(bot, p)) return false;
    // a fungus is not replaced by a block, and one wall of a stand stayed open where a plant stood
    const plant = bot.blockAt(p, false);
    if (/fungus|roots|sprouts|mushroom|vines/.test(plant?.name ?? '') && (!bot.interrupt_code || last)) await within(1200, () => bot.dig(plant, true));
    const sides = AROUND.map(d => ({ d, against: bot.blockAt(p.plus(d), false) }))
        .filter(({ against }) => against?.boundingBox === 'block' && !NOT_AGAINST.test(against.name))
        .map(o => ({ ...o, delta: seenFace(bot, p, o.d) })).sort((a, b) => !!b.delta - !!a.delta); // a side that is seen first
    // (r4, 29 Dec) a log is never laid: with nothing else to build with it is made into planks first, four for one
    if (!fillers(bot).length && sawable(bot).length && (!bot.interrupt_code || last)) await planksFromLogs(bot, 2);
    // (and no plank beside lava or fire: it burns away, and the hole is open again)
    const hot = AROUND.some(d => /lava|fire/.test(bot.blockAt(p.plus(d), false)?.name ?? ''));
    for (const { d, against, delta } of sides) {
        // (r4) the last block of a cell takes the stone that is kept for a pickaxe when there is nothing else: fillers leaves it out of planned work
        const item = fillers(bot).find(i => !(hot && /_planks$/.test(i.name))) ?? (last ? bot.inventory.items().find(i => i.name === pickStoneHeld(bot)) : null);
        if (!item || (bot.interrupt_code && !last)) return false;
        put.seen = (put.seen ?? 0) + (delta ? 1 : 0); put.hidden = (put.hidden ?? 0) + (delta ? 0 : 1);
        await within(1200, async () => {
            if (bot.heldItem?.type !== item.type) await bot.equip(item, 'hand');
            await bot._placeBlockWithOptions(against, d.scaled(-1), { swingArm: 'right', forceLook: true, ...(delta ? { delta } : {}) });
        });
        if (solid(bot, p)) { if (bot.own_put) bot.own_put.set(String(p), p.clone()); return true; }
    }
    return false;
}

/** An enemy the sword reaches from here, the nearest first. */
const inReach = (bot) => Object.values(bot.entities)
    .filter(e => e !== bot.entity && e.position && e.position.distanceTo(bot.entity.position) < 6 && mc.isHostile(e))
    .map(e => ({ e, d: strikePoint(bot, e)?.d ?? Infinity })).filter(o => o.d <= 2.95).sort((a, b) => a.d - b.d)[0]?.e;

/** Fills cells, again and again while something is in the way, for up to ms. An enemy that is in the way is hit. */
async function putAll(bot, cells, ms = 8000) {
    const end = Date.now() + ms;
    for (;;) {
        for (const p of cells) if (!bot.interrupt_code) await put(bot, p);
        if (cells.every(p => solid(bot, p))) return true;
        if (bot.interrupt_code || Date.now() > end || !fillers(bot).length) return false;
        // one blow, however long the weapon takes to be ready after the block that was in the hand
        const ready = Date.now() + 900;
        for (let foe = inReach(bot); foe && !bot.interrupt_code && Date.now() < ready; foe = inReach(bot)) {
            if (await strike(bot, foe)) break;
            await sleep(40);
        }
        await sleep(50);
    }
}

/** Digs one block from where the bot stands. Not beside lava. */
async function open(bot, p) {
    for (let tries = 0; tries < 3 && solid(bot, p) && !bot.interrupt_code; tries++) {
        if (AROUND.some(d => bot.blockAt(p.plus(d), false)?.name === 'lava')) return false;
        const block = bot.blockAt(p);
        await within(1500, () => bot.tool.equipForBlock(block));
        if (!await within(Math.min(12000, bot.digTime(block) + 1500), () => bot.dig(block, true))) bot.stopDigging();
        await sleep(30);
    }
    return !solid(bot, p);
}

/** Walks a step under direct control to a point in this cell or the next one, sneaking for the last of it. */
async function stepTo(bot, to, ms = 2500, close = 0.12) {
    const end = Date.now() + ms;
    const off = () => Math.hypot(to.x - bot.entity.position.x, to.z - bot.entity.position.z);
    bot.pathfinder.setGoal(null);
    try {
        while (Date.now() < end && !bot.interrupt_code && (off() > close || Math.abs(bot.entity.position.y - to.y) > 0.3)) {
            await bot.lookAt(new Vec3(to.x, bot.entity.position.y + 1.2, to.z), true);
            const near = off() < 0.45, below = to.y - bot.entity.position.y > 0.4;
            bot.setControlState('sneak', near && !below);
            bot.setControlState('forward', off() > close * 0.8);
            bot.setControlState('jump', below && bot.entity.onGround);
            await sleep(50);
        }
    } finally { bot.clearControlStates(); }
    return off() <= close + 0.15 && Math.abs(bot.entity.position.y - to.y) < 0.4;
}

/**
 * The point of a mob's body to strike at and how far it is from the eyes, or null: the one sight test of escape.js, by which
 * bot.attack lets a blow through or holds it back. opened: blocks to be taken for gone.
 */
export function strikePoint(bot, e, opened = []) {
    const view = !opened.length ? bot : { entity: bot.entity, blockAt: (p, ...rest) => opened.some(o => o.equals(p.floored())) ? null : bot.blockAt(p, ...rest) };
    let p = inSight(view, e);
    // an enderman is never looked at above the chest: that angers it, and one stared at from near teleports off
    if (p && e.name === 'enderman') p = inSight(view, { position: e.position, width: e.width, height: 1.9 });
    return p && { p, d: p.distanceTo(eyeOf(bot)) };
}

function clearLine(bot, from, to, opened = []) {
    const delta = to.minus(from), steps = Math.max(1, Math.ceil(delta.norm() / 0.1));
    const wall = (p) => solid(bot, p) && !opened.some(o => o.equals(p));
    let last = null;
    for (let i = 0; i <= steps; i++) {
        const p = from.plus(delta.scaled(i / steps)).floored();
        if (i > 0 && i < steps && wall(p)) return false;
        // over the corner between two walls that touch there is no way
        if (last && last.x !== p.x && last.z !== p.z && wall(new Vec3(p.x, p.y, last.z)) && wall(new Vec3(last.x, p.y, p.z))) return false;
        last = p;
    }
    return true;
}

async function holdWeapon(bot) {
    const weapon = bestWeapon(bot);
    if (!weapon || bot.heldItem?.type === weapon.type) return;
    await within(1000, () => bot.equip(weapon, 'hand'));
    bot._last_swing = Date.now(); // a weapon just taken in the hand has to recover as after a blow
}

const swingMs = (bot) => /_axe$/.test(bot.heldItem?.name ?? '') ? 1150 : 640;

/** One blow at a mob, if it is in reach and in sight and the weapon has recovered. */
async function strike(bot, e) {
    await holdWeapon(bot);
    if (Date.now() - (bot._last_swing ?? 0) < swingMs(bot)) return false;
    const aim = strikePoint(bot, e);
    if (!aim || aim.d > 2.95) return false;
    await bot.lookAt(aim.p, true);
    if (!alive(bot, e)) return false;
    mc.noteAggro(e, 20000);
    bot.attack(e);
    bot._last_swing = Date.now();
    return true;
}

/** (r4) As skills.hungry: a meal for hunger at 14 or lower, or under 18 when health is missing. */
const hungry = (bot) => bot.food <= 14 || (bot.food <= 17 && bot.health < 20);

async function eat(bot) {
    if (bot.food >= 20) return false;
    const foods = bot.registry.foodsByName;
    const food = bot.inventory.items().filter(i => foods[i.name] && !BAD_FOOD.test(i.name)).sort((a, b) => foods[b.name].foodPoints - foods[a.name].foodPoints)[0];
    if (!food) return false;
    await within(1000, () => bot.equip(food, 'hand'));
    return await within(3000, () => bot.consume());
}

/** Closes what is open around the cell the bot stands in: sides, floor and roof. */
/**
 * The cells to fill in an order in which each has something to be placed against, with what has to go first for that:
 * a roof over open air hangs on a block put on top of a wall. keep: cells no block may go in.
 */
function propped(bot, cells, keep = []) {
    const need = cells.filter(p => !solid(bot, p)), banned = new Set([...cells, ...keep].map(String));
    const may = (q) => !banned.has(String(q)) && !!bot.blockAt(q, false) && !solid(bot, q) && !/lava|fire/.test(bot.blockAt(q, false).name) && !occupied(bot, q);
    // (under a spawner's edge the hole over the head had only the spawner beside it: that was taken for a wall, and the cell never closed)
    return withProps(need, (p) => solid(bot, p) && !NOT_AGAINST.test(bot.blockAt(p, false).name), may) ?? need;
}

async function sealIn(bot, ms = 6000) {
    // (r4, 29 Dec) on a stair or a slab, as a spawner's room has them, the body stands half a block up IN the block's own cell: its head is then
    // in the cell the roof goes into, nothing closes, and no way leaves it (one stood so for 4 minutes: seven ways ended where they began, four
    // calls ended "could not close the cell"). The half block is taken from under the feet first
    const on = cellOf(bot);
    if (bot.entity.position.y - on.y > 0.3 && solid(bot, on) && !bot.interrupt_code && await open(bot, on)) for (let t = 0; t < 12 && bot.entity.position.y - Math.floor(bot.entity.position.y + 0.2) > 0.3; t++) await sleep(50);
    const c = cellOf(bot);
    // a body that sticks out into the next cell keeps the wall there from being placed (0.3 to each side of its middle)
    const off = () => Math.max(Math.abs(bot.entity.position.x - c.x - 0.5), Math.abs(bot.entity.position.z - c.z - 0.5));
    if (off() > 0.18 && solid(bot, up(c, -1)) && !bot.interrupt_code) await stepTo(bot, middle(c), 900, 0.1);
    const shell = [up(c, -1), ...FLAT.map(d => c.plus(d)), ...FLAT.map(d => up(c.plus(d))), up(c, 2)];
    await putAll(bot, propped(bot, shell, [c, up(c)]), ms);
    return shell.every(p => solid(bot, p)) && !shutIn(bot);
}

/** An enemy whose body is in the bot's own two cells: walls keep it in, not out. One was shut in with a bot at 8 health, and killed it. */
function shutIn(bot) {
    const c = cellOf(bot);
    return Object.values(bot.entities).find(e => e !== bot.entity && e.position && mc.isHostile(e) && alive(bot, e) && bodyIn(e, c, 0.02));
}

/** Whether a mob's body reaches into the cell c or the one over it, by more than `by`. */
function bodyIn(e, c, by = 0) {
    const w = (e.width ?? 0.6) / 2, { x, y, z } = e.position;
    return x + w > c.x + by && x - w < c.x + 1 - by && z + w > c.z + by && z - w < c.z + 1 - by && y + (e.height ?? 1.8) > c.y + by && y < c.y + 2 - by;
}

/** Digs down out of the cell the bot stands in, into rock, and closes the hole over its head. */
async function burrow(bot) {
    const from = cellOf(bot);
    for (let i = 0; i < 3 && !bot.interrupt_code; i++) {
        const c = cellOf(bot), under = up(c, -1);
        const rock = [up(c, -2), ...FLAT.map(d => under.plus(d))].every(p => solid(bot, p));
        if (!rock || !await open(bot, under)) break;
        for (let t = 0; t < 20 && cellOf(bot).y > under.y; t++) await sleep(50);
        await put(bot, up(cellOf(bot), 2));
        if (isSheltered(bot)) break;
    }
    return cellOf(bot).y < from.y;
}

// (not "get food": there is none in a fortress or in a warped forest)
const FOR_FOOD = 'Meat is on hoglins, in a crimson forest: nether job "find_crimson_forest", then "hoglins" at 18 health or more, with the shield. Cook it in the furnace you carry (never throw away your one furnace and the coal); raw it can be eaten too, it heals a quarter as much. With no crimson forest near, the one trip home for food is the step.';
const HUNT_MEALS = 12, PEARL_MEALS = 8; // what the rods and the pearls take together, and what the pearls take alone: about three in ten minutes, and two for the way on
const TOLD_MS = 300000;                 // before it is said again
/** The meals there are and those that what is still to be got over here takes, when they are too few. Else null. */
export function mealsShort(bot) {
    const { rods, pearls } = stillNeeded(bot), need = rods > 0 ? HUNT_MEALS : pearls > 0 ? PEARL_MEALS : 0, meals = mealsOf(bot);
    return meals < need ? { meals, need } : null;
}

export const FORTRESS_NEAR = 150, FORTRESS_MEALS = 3;
/**
 * (r4) Whether the fortress comes before food: one is seen or known within FORTRESS_NEAR blocks and there are FORTRESS_MEALS meals or more.
 * One with 5 meals and a fortress 50 blocks from its portal was sent for food first, walked 440 blocks over the lava sea for a crimson
 * forest and died there. The search for food is for when no fortress is known, or with nearly nothing to eat.
 */
export const fortressBeforeFood = (meals, fortress_blocks) => meals >= FORTRESS_MEALS && fortress_blocks !== null && fortress_blocks !== undefined && fortress_blocks <= FORTRESS_NEAR;
/** The fortress in sight, or the one noted on a search, when it is within `within` blocks. Else null. */
export function fortressNear(bot, within = FORTRESS_NEAR) {
    const me = bot.entity?.position;
    if (!me || !String(bot.game?.dimension ?? '').includes('nether')) return null;
    const seen = [placeInSight(bot, 'fortress'), bot.nether_search?.places?.fortress].filter(p => p && p.distanceTo(me) <= within)
        .sort((a, b) => a.distanceTo(me) - b.distanceTo(me));
    return seen[0] ?? null;
}
/** The near fortress that comes before food for this bot (fortressBeforeFood) while rods are still to be got, or null. */
export function fortressFirst(bot) {
    if (!(stillNeeded(bot).rods > 0)) return null;
    const fortress = fortressNear(bot);
    return fortress && fortressBeforeFood(mealsOf(bot), fortress.distanceTo(bot.entity.position)) ? fortress : null;
}
/** What is said where food would have been sent for and the fortress comes first. */
export const fortressFirstLine = (bot, fortress) => `THE FORTRESS FIRST, food after the rods: a fortress is known at ${at(fortress)}, ${Math.round(fortress.distanceTo(bot.entity.position))} blocks from here, and you have ${mealsOf(bot)} meals, which is enough to begin with. Go there and get the rods (nether job "blazes"). Hoglins only when one is in sight on the way.`;

/**
 * (r4, 4.8) Whether food is short enough to break off a job for it: under 2 meals and the food bar under 14. One with 20 health, a full
 * bar and 4 meals was told "FOOD FIRST", left its search for a crimson forest, and lost 15 minutes and its pickaxes under the lava sea.
 */
export const FOOD_BREAK_MEALS = 2, FOOD_BREAK_BAR = 14;
export const foodBreakOff = (meals, bar) => meals < FOOD_BREAK_MEALS && bar < FOOD_BREAK_BAR;

/** The food in sight that foodFirst would speak of, and the meals: { few, hoglin, forest }, or null when nothing is to be said. */
function foodSeen(bot) {
    const few = String(bot.game?.dimension ?? '').includes('nether') ? mealsShort(bot) : null;
    if (!few || Date.now() - (bot.hoglins_told ?? -Infinity) < TOLD_MS) return null;
    if (fortressFirst(bot)) return null; // (r4) the fortress is near and there is something to eat: the rods first
    const hoglin = mobs(bot, ['hoglin'], 40)[0], forest = hoglin ? null : placeInSight(bot, 'crimson_forest');
    return hoglin || forest ? { few, hoglin, forest } : null;
}
/**
 * (r4, 4.8) Whether an open walk (nothing dug, nothing laid) goes to the food in sight: { hoglin } or { forest }, true or false. Only such a
 * place is named: a forest named without one sent a goTo with open down through the rock, 12 blocks under it.
 */
export async function foodWays(bot) {
    const seen = foodSeen(bot);
    if (!seen) return {};
    const open = async (p) => !!await wayTo(bot, [{ position: p }], 3, false, 1500);
    return seen.hoglin ? { hoglin: await open(seen.hoglin.position) } : { forest: await open(seen.forest) };
}
/**
 * With too few meals for what is still to come, and food in sight: what to do about it, in words, once in five minutes. Else null. One that
 * went in with half of what it takes had one meal left after the rods, went for the pearls with it, and had to break off and walk home.
 * (r4, 4.8) It is advice for the end of a job, and stops none: "break off" only with foodBreakOff. A place is named only where `open`
 * (foodWays) found a walk to it.
 */
export function foodFirst(bot, open = {}) {
    const seen = foodSeen(bot);
    if (!seen) return null;
    bot.hoglins_told = Date.now();
    const { few, hoglin, forest } = seen, bar = bot.food ?? 20;
    const where = hoglin ? (open.hoglin ? `A hoglin is ${Math.round(hoglin.position.distanceTo(bot.entity.position))} blocks away at ${at(hoglin.position)}, and a way on foot to it was found.` : 'A hoglin was seen, no way on foot known.')
        : open.forest ? `A crimson forest is in sight at ${at(forest)}, where the hoglins are, and a way on foot to it was found.` : 'A crimson forest was seen, no way on foot known.';
    const hunt = `nether job "hoglins", num ${Math.max(4, few.need - few.meals)}, and cook the pork in the furnace you carry (planks burn)`;
    if (foodBreakOff(few.meals, bar)) return `FOOD FIRST: ${few.meals} meals and the food bar at ${bar}, and what is still to be got here takes some ${few.need}. ${where} Break off for food now: ${bot.health < 18 ? 'eat until you have 18 health, then ' : ''}${hunt}. Then give the job again.`;
    return `FOOD, as advice for after this job: ${few.meals} meals, and what is still to be got here takes some ${few.need}. ${where} Do not break off for it: that is only with under ${FOOD_BREAK_MEALS} meals and the food bar under ${FOOD_BREAK_BAR}. When this job is done, if food is on your way: ${hunt}.`;
}
/** foodFirst with the open walks looked for: the food advice for the end of a job, or null. */
export async function foodAdvice(bot) {
    return foodFirst(bot, await foodWays(bot));
}

/** Why healing did not work, in words. */
function unhealed(bot) {
    const foods = bot.registry.foodsByName ?? {};
    if (!bot.inventory.items().some(i => foods[i.name] && !BAD_FOOD.test(i.name))) return 'too hurt to go on, and no food to heal with';
    if (burning(bot)) return 'on fire and could not put it out';
    if (!isSheltered(bot) && fillerCount(bot) < 10) return `too hurt to go on, with food but only ${fillerCount(bot)} blocks to close up with`;
    return isSheltered(bot) ? 'too hurt to go on, and the time ran out healing' : 'too hurt to go on, and could not close up to heal';
}
/** What to do about it, for the end of a report: what is really missing, not "get food" to one that carries plenty. */
function adviceAfter(bot, why) {
    if (/no food/.test(why)) return FOR_FOOD;
    if (/meals left/.test(why)) return count(bot, 'ender_pearl') >= 12 ? 'With the pearls you have go on to the stronghold with that.' : FOR_FOOD;
    // (not "none of the blazes within 32 blocks": that is a distance)
    if (/not enough blocks|only \d+ blocks/.test(why)) return `You carry ${fillerCount(bot)} blocks.${mendFor('blocks')} Then give this job again.`;
    if (/fire/.test(why)) return 'Get out of the fire and close yourself in before anything else.';
    if (/hurt/.test(why)) return `Close yourself in and heal first: you are at ${bot.health.toFixed(0)} health.`;
    return null;
}

/** About how many blocks a closed way takes out of the pack: one for every open side of every cell it goes through, less half of what it digs. */
function blocksFor(bot, way) {
    const own = new Set(way.flatMap(p => [String(p), String(up(p))])), need = new Set();
    for (const p of way) for (const q of [up(p, -1), up(p, 2), ...FLAT.flatMap(d => [p.plus(d), up(p.plus(d))])]) if (!own.has(String(q)) && !solid(bot, q)) need.add(String(q));
    const dug = way.flatMap(p => [p, up(p)]).filter(q => solid(bot, q)).length;
    return Math.max(0, Math.round(need.size - dug / 2));
}

async function recover(bot, health, end) {
    let open_since = null, failed = 0;
    phase(bot, 'healing');
    while (!bot.interrupt_code && Date.now() < end && (bot.health < health || burning(bot))) {
        // a mob in an opening keeps it from being closed. Waiting beside it to heal was a death: down, away from it
        if (!isSheltered(bot)) {
            open_since ??= Date.now();
            // no blocks and no rock to go into: standing here is no way to heal, and the reflexes are paused meanwhile
            if (Date.now() - open_since > 6000) return false;
            // (three or four blows kill a blaze, sooner than a hole is dug, so it is fought first)
            await sealIn(bot, 500);
            if (!isSheltered(bot) && Date.now() - open_since > (inReach(bot) ? 2800 : bot.health < 8 ? 0 : 1500)) await burrow(bot);
            await sleep(50);
            continue;
        }
        open_since = null;
        // walled in together with a mob: it is killed, there is nowhere to go
        const guest = shutIn(bot);
        if (guest) { await strike(bot, guest); await sleep(40); continue; }
        await douse(bot);
        // (a meal is cut short by a blow or a full hand: three in a row are no accident)
        if (bot.food < 18 && !await eat(bot) && bot.food < 18) { if (++failed > 2 || !mealsOf(bot)) return false; } else failed = 0;
        await sleep(250);
    }
    return bot.health >= health;
}

/** Pauses the modes that would end a skill of this file, and gives back a function that gives back those that were on. */
function pauseModes(bot, more = []) {
    const paused = [...PAUSED, ...more].filter(mode => !bot.modes.isPaused?.(mode));
    for (const mode of paused) bot.modes.pause(mode);
    return () => { for (const mode of paused) bot.modes.unpause?.(mode); };
}

/** Runs a skill that lies in wait with those modes paused, for `ms` at most. In a program they stayed paused for all of the rest of it. */
async function inPeace(bot, what, ms, more, skill) {
    const restore = pauseModes(bot, more);
    try { return await lyingInWait(bot, what, ms, skill); } finally { restore(); }
}

// ---- the stand ----

/** The cells two off, all round: where what is fought from a stand dies. */
const RING16 = [];
for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) if (Math.max(Math.abs(x), Math.abs(z)) === 2) RING16.push(new Vec3(x, 0, z));

/** The best cells for a stand near the bot: little to build, level round about, a view of what is hunted. */
function standSites(bot, prey, radius = 9) {
    const me = cellOf(bot), found = [], eye = (c) => c.offset(0.5, 1.62, 0.5);
    for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) for (let dy = -4; dy <= 4; dy++) {
        const c = me.offset(dx, dy, dz);
        if (solid(bot, c) || !solid(bot, up(c, -1))) continue;
        if (!sight.isKnown(bot, up(c, -1))) continue; // (r4) ground that was seen: a stand is not planned on a ledge behind a wall
        const plan = planStand(reading(bot), c);
        if (!plan) continue;
        // what is killed drops what it had round the stand, and on a slope or a ledge that goes down it, out of reach
        const falls = RING16.filter(d => !solid(bot, up(c.plus(d), -1)) && !solid(bot, up(c.plus(d), -2)) && !solid(bot, c.plus(d))).length;
        if (falls > 4) continue;
        // endermen that are to come have to be near its height: a stand above its prey gets none
        if (prey[0]?.name === 'enderman' && !prey.some(e => Math.abs(e.position.y - c.y) <= 3 && e.position.distanceTo(eye(c)) < 24)) continue;
        const near = prey.filter(e => e.position.distanceTo(eye(c)) < 40 && Math.abs(e.position.y - c.y) < 4 && clearLine(bot, eye(c), e.position.offset(0, (e.height ?? 1.8) * 0.85, 0))).length;
        found.push({ ...plan, score: plan.cost + Math.hypot(dx, dz) + 2 * Math.abs(dy) + 3 * falls - 6 * Math.min(3, near) });
    }
    return found.sort((a, b) => a.score - b.score);
}

/**
 * The sites for a stand against endermen, the best first: on ground they can walk over to it. A shelf, a pillar or the top
 * of a cliff has little of that, and there a stand sees many and gets none. 80 cells is a tenth of the round of 16.
 */
async function openSites(bot, sites, prey) {
    const good = [];
    for (const site of sites.slice(0, 10)) {
        await sleep(0); // some thousand blocks each: no reflex runs meanwhile
        const ground = groundRound(reading(bot), site.centre);
        if (ground.size < 80) continue;
        // and room for them all round it, where the sword reaches: on a ridge between drops three stood by angry for a minute and
        // never came to a slit. That stand had 3 such places of 16, those that killed had 12 or more
        if (prey[0]?.name === 'enderman' && RING16.filter(d => [1, 0, -1].some(h => ground.has(String(site.centre.plus(d).offset(0, h, 0))))).length < 10) continue;
        const come = prey.filter(e => [0, 1, -1].some(dy => ground.has(String(e.position.offset(0, dy + 0.1, 0).floored())))).length;
        good.push({ ...site, score: site.score - 8 * Math.min(5, come) });
    }
    return good.sort((a, b) => a.score - b.score);
}

async function buildStand(bot, prey, barren = []) {
    const have = fillerCount(bot);
    let tried = 0;
    let sites = standSites(bot, prey).filter(site => !barren.some(q => q.at.distanceTo(site.centre) < OWN_SPOT));
    if (prey[0]?.name === 'enderman') sites = await openSites(bot, sites, prey);
    for (const site of sites) {
        if (bot.interrupt_code || tried >= 3) break;
        if (site.place.length > have) continue;
        const { centre } = site;
        if (!cellOf(bot).equals(centre)) {
            const mv = new pf.Movements(bot);
            mv.canDig = false; mv.allow1by1towers = false; mv.scafoldingBlocks = [];
            tried++;
            if (!await within(12000, () => { bot.pathfinder.setMovements(mv); return bot.pathfinder.goto(new pf.goals.GoalBlock(centre.x, centre.y, centre.z)); })) {
                bot.pathfinder.setGoal(null);
                continue;
            }
        }
        await stepTo(bot, middle(centre));
        for (const p of site.dig) await open(bot, p);
        if (await putAll(bot, site.place, 12000)) return { centre, walls: site.place };
        log(bot, `Could not close the stand at ${at(centre)}.`);
    }
    return null;
}

const shellOf = (centre) => [0, 2].flatMap(y => [-1, 0, 1].flatMap(x => [-1, 0, 1].map(z => centre.offset(x, y, z)))).filter(p => !p.equals(centre));
const slitsOf = (centre) => FLAT.map(d => up(centre.plus(d)));
// Of an enderman, "creepy": it is after somebody. Not "stared at" (18), which comes on with the first look, five ticks
// earlier: a bot that looked away then was forgotten, and the mark stayed on, so that it counted as coming ever after
// (a dead one lies there as angry as it was for another second)
const isAngry = (e) => e.metadata?.[17] === true && !e.died_at && !(e.metadata[9] <= 0);

/** Looks an enderman in the eyes until it has turned on the bot, then away. */
async function provoke(bot, e) {
    const end = Date.now() + 4000;
    while (Date.now() < end && !bot.interrupt_code && alive(bot, e) && !isAngry(e)) {
        const eyes = e.position.offset(0, 2.55, 0);
        if (!clearLine(bot, eyeOf(bot), eyes)) break;
        if (world.getNearestEntityWhere(bot, o => o !== e && mc.isHostile(o), 3)) break; // that one first
        await bot.lookAt(eyes, true);
        await sleep(50);
    }
    // twice: a server was seen to miss a single look, and it stands as long as it takes itself for stared at
    await bot.look(bot.entity.yaw, -1.2, true);
    await sleep(100);
    await bot.look(bot.entity.yaw, -1.25, true);
    return alive(bot, e) && isAngry(e);
}

const dropsOf = (bot, name, centre, range) => Object.values(bot.entities).filter(e => {
    if (e.name !== 'item' || !(e.position.distanceTo(centre) < range)) return false;
    try { return e.getDroppedItem()?.name === name; } catch (err) { return false; }
});

/**
 * Out of the stand by one side for what lies near it, and back in. What lies against the wall is taken from under the
 * roof, in a second: for that only what is close by is a danger. Further out goes nobody with an enemy about.
 * @param {(range: number) => boolean} danger - whether anything within the range would come at the bot.
 */
async function fetchDrops(bot, stand, name, danger, lying) {
    const { centre } = stand, home = middle(centre);
    const drops = lying.filter(e => alive(bot, e)).sort((a, b) => a.position.distanceTo(home) - b.position.distanceTo(home))
        .filter(e => !danger(e.position.distanceTo(home) < 3.4 ? 5 : 16));
    if (!drops.length) return false;
    const to = drops[0].position;
    const side = [...FLAT].sort((a, b) => middle(centre.plus(a)).distanceTo(to) - middle(centre.plus(b)).distanceTo(to))
        .find(d => {
            const wall = centre.plus(d), out = wall.plus(d);
            return !solid(bot, up(wall)) && !solid(bot, up(out)) && (solid(bot, up(out, -1)) || solid(bot, up(out, -2)));
        });
    if (!side) return false;
    const wall = centre.plus(side);
    if (!await open(bot, wall)) { await put(bot, wall); return false; }
    const mv = new pf.Movements(bot);
    mv.canDig = false; mv.allow1by1towers = false; mv.scafoldingBlocks = []; mv.maxDropDown = 2;
    const before = count(bot, name);
    try {
        await stepTo(bot, middle(wall), 1200, 0.2);
        for (const drop of drops) {
            const range = drop.position.distanceTo(home) < 3.4 ? 5 : 16;
            if (bot.interrupt_code || danger(range)) break;
            for (let i = 0; i < 6 && alive(bot, drop) && range === 5; i++) await sleep(50);
            if (!alive(bot, drop)) continue;
            bot.pathfinder.setMovements(mv);
            const p = drop.position.offset(0, 0.1, 0).floored();
            const walk = within(6000, () => bot.pathfinder.goto(new pf.goals.GoalNear(p.x, p.y, p.z, 1)));
            let there = false;
            walk.then(() => { there = true; });
            while (!there && !danger(range) && !bot.interrupt_code && alive(bot, drop)) await sleep(50);
            bot.pathfinder.setGoal(null);
            // the last step is onto it
            if (alive(bot, drop) && !danger(range) && bot.entity.position.distanceTo(drop.position) < 2) await stepTo(bot, new Vec3(drop.position.x, bot.entity.position.y, drop.position.z), 900, 0.3);
            for (let i = 0; i < 8 && alive(bot, drop) && !danger(range); i++) await sleep(50);
        }
    } finally {
        bot.pathfinder.setGoal(null);
        if (cellOf(bot).equals(wall)) await stepTo(bot, home, 1200);
        for (let i = 0; i < 3 && !cellOf(bot).equals(centre) && !bot.interrupt_code; i++) {
            bot.pathfinder.setMovements(mv);
            await within(6000, () => bot.pathfinder.goto(new pf.goals.GoalBlock(centre.x, centre.y, centre.z)));
            bot.pathfinder.setGoal(null);
        }
        if (cellOf(bot).equals(centre)) await stepTo(bot, home, 1200);
        await putAll(bot, [wall], 4000);
    }
    return count(bot, name) > before;
}

/**
 * Hunts one kind of mob from a stand until the bot has gained `want` of an item. Ends sealed in.
 * @returns {Promise<{gained: number, kills: number, why: string}>}
 */
const huntFromStand = (bot, hunt) => inPeace(bot, `${hunt.prey}s to come to the stand`, hunt.seconds * 1000, [], () => huntStands(bot, hunt));

async function huntStands(bot, { prey, item, want, seconds, lure = null, home = bot.entity.position.clone(), quiet = [], stands: most = 3 }) {
    const end = Date.now() + seconds * 1000, sum = { gained: 0, kills: 0, why: '' }, barren = [...quiet];
    // not where a stand has just stood for nothing
    const next = (but = []) => {
        const all = mobs(bot, [prey], 80).filter(e => nearHome(home, bot.entity.position, e.position) && !but.includes(e) && !isQuiet({ quiet: barren }, e));
        if (prey !== 'enderman') return all[0];
        // into the middle of them, not to the nearest at the edge: the one with most others about it at its height
        const worth = (e) => 6 * all.filter(o => o !== e && Math.hypot(o.position.x - e.position.x, o.position.z - e.position.z) < 16 && Math.abs(o.position.y - e.position.y) <= 4).length - e.position.distanceTo(bot.entity.position) - 3 * Math.max(0, e.position.y - bot.entity.position.y - 2);
        return all.map(e => ({ e, worth: worth(e) })).sort((a, b) => b.worth - a.worth)[0]?.e;
    };
    // of the best groups the one with the shortest way
    const walkable = async (pick) => {
        const best = [];
        for (let e = pick(best); e && best.length < 5; e = pick(best)) best.push(e);
        if (best[0]?.position.distanceTo(bot.entity.position) <= 12) return { e: best[0], rough: false };
        return await wayTo(bot, best, 5) ?? await wayTo(bot, best, 5, true);
    };
    if (String(bot.game.dimension).includes('nether') && !await wearGold(bot)) log(bot, 'No gold armour on: piglins will attack on sight.');
    for (let stands = 0; stands < most && !bot.interrupt_code; stands++) {
        // near enough to be come for. The last stand is dug out of on the way, when it was closed
        const near = prey === 'hoglin' ? 10 : 12;
        for (let tries = 0; tries < 3 && !bot.interrupt_code; tries++) {
            const way = prey === 'enderman' ? await walkable(next) : null, first = prey === 'enderman' ? way?.e : next();
            if (prey === 'enderman' && !way) return { ...sum, why: 'none that can be walked to' };
            // (level with them too: a stand above its prey gets none, and what falls lies below)
            const level = prey !== 'enderman' || !first || Math.abs(first.position.y - bot.entity.position.y) <= 4;
            if (!first || (level && first.position.distanceTo(bot.entity.position) <= near)) break;
            const { x, y, z } = first.position;
            trace(bot, `to a ${prey} at ${at(first.position)}, ${level ? 'level' : 'not level'} with me at ${at(bot.entity.position)}`);
            if (prey === 'enderman') {
                // one that is angry comes at the bot on its way, and a blow beside a drop is a fall: that one first
                await walkWay(bot, first.position.clone(), level ? near - 4 : 5, way.rough, 25000, () => !angryNear(bot));
                if (angryNear(bot)) return { ...sum, why: 'one got angry on the way' };
            }
            else await walk(bot, new pf.goals.GoalNear(x, y, z, near - 4), 25000);
        }
        const one = await huntHere(bot, { prey, item, want: want - sum.gained, end, lure, home, barren });
        sum.gained += one.gained; sum.kills += one.kills; sum.why = one.why;
        if (one.gained === 0) barren.push({ at: cellOf(bot), r: prey === 'enderman' ? OWN_SPOT : ROUND });
        // nobody came in a minute: that is reported, not tried again next to it
        if (prey === 'enderman' && one.kills === 0 && /has come/.test(one.why)) break;
        if (!one.moveOn || end - Date.now() < 45000 || !next()) break;
        log(bot, `${one.why}: on to another place.`);
    }
    return sum;
}

/** The hunt from one stand. moveOn: it is worth trying from another. */
async function huntHere(bot, { prey, item, want, end, lure, home = null, barren = [] }) {
    const before = count(bot, item);
    const gained = () => count(bot, item) - before;
    const grown = (e) => !(prey === 'hoglin' && e.metadata?.[16] === true);
    const seen = (range = 48) => mobs(bot, [prey], range).filter(grown);
    const struck = new Set();
    let kills = 0, why = '', moveOn = false;
    const onDead = (e) => { if (struck.delete(e.id)) kills++; };
    bot.on('entityDead', onDead);
    try {
        phase(bot, 'building');
        const stand = await buildStand(bot, seen(), barren);
        phase(bot, 'waiting in the stand');
        if (!stand) return { gained: 0, kills: 0, moveOn: prey === 'enderman', why: bot.interrupt_code ? 'interrupted' : `no place for a stand here (it takes a level spot with open ground about it and up to 18 blocks like cobblestone or netherrack, I have ${fillerCount(bot)})` };
        const { centre } = stand;
        // the stand has its own way with wounds and fire: self_preservation would end the hunt to eat, or walk out
        bot.modes.pause('self_preservation');
        log(bot, `Stand built at ${at(centre)}: roof two up, walls at foot height.`);
        await holdWeapon(bot);
        const angry = (e) => prey !== 'enderman' || isAngry(e);
        // nobody goes out for a drop with anything about that would follow it in
        const danger = (range) => burning(bot) || bot.health < 14 || seen(range).some(angry)
            || !!world.getNearestEntityWhere(bot, e => e.name !== prey && mc.isHostile(e) && !/ghast|phantom/.test(e.name), Math.min(range, 12));
        const passed = new Map(); // prey that did not come, and until when it is left alone
        // only a blow, or one that is after the bot and near at the stand's height, is getting on. (One that could be looked at
        // somewhere counted too, and a stand high over them went on for as long as it was given, and made one after another angry)
        let last_seen = Date.now(), last_gain = Date.now(), had = 0, mended = 0, told = Date.now();
        const BARREN = ENDERMAN_WAY.barren, EMPTY = 120000;
        // somebody may still come: one was struck, is angry and near, or can be looked at from here. With nobody left of these
        // the stand is left at once when there are others: half of a hunt in a real forest was spent waiting for nobody
        let hope = Date.now();
        const looks = new Map(); // how often each was looked at from here
        const others = () => home && seen(64).some(e => nearHome(home, bot.entity.position, e.position));
        const missed = new Map(), came = new Map(); // drops not got, and until when they are let lie; who has come, and when first
        while (!bot.interrupt_code && Date.now() < end && gained() < want) {
            if (!cellOf(bot).equals(centre)) { why = 'I am out of the stand'; moveOn = true; break; }
            // a ghast's fireball or an enderman takes a block out of it
            const hole = shellOf(centre).find(p => !solid(bot, p));
            if (hole && Date.now() - mended > 1500) { await put(bot, hole); mended = Date.now(); await holdWeapon(bot); }
            if (Math.hypot(centre.x + 0.5 - bot.entity.position.x, centre.z + 0.5 - bot.entity.position.z) > 0.15) await stepTo(bot, middle(centre), 800, 0.1);
            if (bot.health < 11 || burning(bot)) {
                await putAll(bot, slitsOf(centre), 4000);
                log(bot, `Closed the stand at ${bot.health.toFixed(0)} health to heal.`);
                if (!await recover(bot, 17, end)) { why = unhealed(bot); break; }
                for (const p of slitsOf(centre)) await open(bot, p);
                continue;
            }
            // whatever is in reach: a small one that got in over the wall, the prey, or what has turned on the bot
            // and stands about. None of them reaches it, and it can not go out for a drop while they are there
            const reached = Object.values(bot.entities).filter(e => e !== bot.entity && e.position && e.position.distanceTo(bot.entity.position) < 6 && (e.name === prey ? grown(e) && angry(e) : mc.isHostile(e)))
                .map(e => ({ e, aim: strikePoint(bot, e) })).filter(o => o.aim?.d <= 2.95)
                .sort((a, b) => (b.aim.d < 1) - (a.aim.d < 1) || (b.e.name === prey) - (a.e.name === prey) || a.aim.d - b.aim.d);
            const near = reached[0]?.e;
            phase(bot, near ? 'blows' : 'waiting in the stand');
            if (near) {
                if (near.name === prey) last_seen = hope = Date.now();
                if (await strike(bot, near) && near.name === prey) struck.add(near.id);
                await sleep(30);
                continue;
            }
            if (Date.now() - told > 20000) {
                told = Date.now();
                const all = dropsOf(bot, item, middle(centre), 24);
                trace(bot, `stand: ${kills} killed, ${gained()} in hand, lying at ${all.map(e => e.position.distanceTo(middle(centre)).toFixed(1)).join(' ') || 'none'}; angry within 5: ${seen(5).filter(angry).length}, 16: ${seen(16).filter(angry).length}; others near: ${Object.values(bot.entities).filter(e => e.position && e.name !== prey && mc.isHostile(e) && e.position.distanceTo(bot.entity.position) < 12).length}; health ${bot.health.toFixed(0)}; calm within 24: ${seen(24).filter(e => !angry(e)).length}, 48: ${seen(48).filter(e => !angry(e)).length}, in view: ${seen(48).filter(e => !angry(e) && clearLine(bot, eyeOf(bot), e.position.offset(0, 2.55, 0))).length}, looked at: ${[...looks.values()].join(' ') || 'none'}`);
            }
            // one that could not be got is let lie for a while, not every drop after it too
            const lying = dropsOf(bot, item, middle(centre), 9).filter(e => !(missed.get(e.id) > Date.now()) && !danger(e.position.distanceTo(middle(centre)) < 3.4 ? 5 : 16));
            if (lying.length) {
                phase(bot, 'picking up');
                const got_it = await fetchDrops(bot, stand, item, danger, lying);
                trace(bot, `stand: ${lying.length} ${item} lay about, ${got_it ? 'got' : 'not got'}, ${gained()} in hand`);
                if (!got_it) for (const e of lying) missed.set(e.id, Date.now() + 15000);
                continue;
            }
            if (hungry(bot) && !seen(8).some(angry)) await eat(bot);
            await holdWeapon(bot);
            const coming = seen(24).filter(e => angry(e) && !(passed.get(e.id) > Date.now()));
            if (coming.length) {
                const e = coming[0];
                // it counts as one that has come once and not again: one that stands by out of reach kept a stand going for six
                // minutes, and nothing was fetched in its sight
                if (!came.has(e.id)) came.set(e.id, Date.now());
                if (Date.now() - came.get(e.id) < 15000) hope = Date.now();
                if (Date.now() - came.get(e.id) < 15000 && e.position.distanceTo(bot.entity.position) < 6 && Math.abs(e.position.y - centre.y) <= 3) last_seen = Date.now();
                e.came_since ??= Date.now();
                if (Date.now() - e.came_since > 15000) { passed.set(e.id, Date.now() + 30000); e.came_since = null; }
            }
            // nobody is called while something lies about that is not fetched for one that is angry: they forget in 20 to 40 s
            else if (lure && seen(24).filter(angry).length < (dropsOf(bot, item, middle(centre), 9).some(e => !(missed.get(e.id) > Date.now())) ? 0 : 3)) {
                const calm = seen(48).filter(e => !angry(e) && e.position.distanceTo(bot.entity.position) > 3.7 && !(passed.get(e.id) > Date.now()) && !(looks.get(e.id) >= 3)
                    && clearLine(bot, eyeOf(bot), e.position.offset(0, 2.55, 0)))[0];
                if (calm) {
                    looks.set(calm.id, (looks.get(calm.id) ?? 0) + 1);
                    if (await lure(bot, calm)) hope = Date.now(); else passed.set(calm.id, Date.now() + 5000);
                }
            }
            if (prey === 'enderman' && Date.now() - hope > (others() ? ENDERMAN_WAY.quiet : ENDERMAN_WAY.alone)) { why = 'nobody more comes to the stand'; moveOn = true; break; }
            if (Date.now() - last_seen > (prey === 'enderman' ? BARREN : 25000)) { why = `no ${prey} has come for ${prey === 'enderman' ? BARREN / 1000 : 25} s`; moveOn = true; break; }
            if (gained() > had) { had = gained(); last_gain = Date.now(); }
            if (Date.now() - last_gain > EMPTY) { why = `nothing more in hand for ${EMPTY / 60000} minutes`; moveOn = true; break; }
            await sleep(60);
        }
        why ||= bot.interrupt_code ? 'interrupted' : gained() >= want ? 'done' : 'time is up';
        if (!bot.interrupt_code) await sealIn(bot);
    } finally {
        bot.removeListener('entityDead', onDead);
        bot.pathfinder.setGoal(null);
        bot.clearControlStates();
        bot.modes.unpause('self_preservation');
    }
    return { gained: gained(), kills, why, moveOn };
}

export async function huntHoglins(bot, meat=4, seconds=180) {
    /**
     * Get porkchops from hoglins, from the same closed stand as huntEndermen: hoglins run at the bot and cannot reach it. One must be within 40 blocks (crimson forest: findInNether). Takes 18 blocks like cobblestone or netherrack and a sword. Ends sealed in. The meat is raw.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} meat, how many more raw porkchops to get. Defaults to 4.
     * @param {number} seconds, the time limit. Defaults to 180.
     * @returns {Promise<boolean>} true if that many were gained.
     * @example
     * await skills.huntHoglins(bot, 6);
     **/
    if (!mobs(bot, ['hoglin'], 40).length) {
        log(bot, 'No hoglin within 40 blocks. They live in crimson forests: find one first.');
        return false;
    }
    const { gained, kills, why } = await huntFromStand(bot, { prey: 'hoglin', item: 'porkchop', want: meat, seconds });
    log(bot, `Hoglin hunt over (${why}): ${gained} porkchops from ${kills} kills. ${bot.health.toFixed(0)} health, ${isSheltered(bot) ? 'sealed in' : 'NOT sealed in'} at ${at(bot.entity.position)}.`);
    return gained >= meat;
}

// ---- closed tunnels ----

/**
 * Digs a closed tunnel to a cell, one wide and two high: every opening beside it is filled, and behind the bot it is
 * walled up again. False when there is no way that keeps clear of lava, or something stands in it.
 * @param {() => boolean} wanted - asked at each step: false when there is no more reason to go there.
 */
async function tunnel(bot, to, end, avoid = [], wanted = () => true, fearful = () => true, comes = () => false) {
    for (let plans = 0; plans < 5 && !bot.interrupt_code && Date.now() < end; plans++) {
        if (cellOf(bot).equals(to)) return await sealIn(bot);
        if (bot.health < 12) {
            await sealIn(bot, 1500);
            if (!await recover(bot, 17, end)) return false;
        }
        const foes = Object.values(bot.entities).filter(e => e.position && mc.isHostile(e) && fearful(e) && e.position.distanceTo(bot.entity.position) < 32 && aware(bot, e)).map(e => e.position);
        const way = planTunnel(reading(bot), cellOf(bot), to, { avoid, fear: foes });
        if (!way) { trace(bot, `tunnel: no way from ${at(bot.entity.position)} to ${at(to)}, plan ${plans}`); return false; }
        let steps = 0, last = null;
        for (const p of way) {
            const cur = cellOf(bot);
            if (bot.interrupt_code || Date.now() > end || !wanted()) return false;
            const over = p.y > cur.y ? [up(cur, 2)] : p.y < cur.y ? [up(p, 2)] : [];
            const cells = [...over, up(p), p];
            const inTheWay = () => cells.some(q => occupied(bot, q) && !q.equals(up(cur)));
            for (let i = 0; i < 40 && inTheWay() && !bot.interrupt_code; i++) {
                const foe = world.getNearestEntityWhere(bot, e => mc.isHostile(e), 3.5);
                if (foe) await strike(bot, foe);
                await sleep(100);
            }
            // never opened into: the way goes round it
            if (inTheWay()) { trace(bot, `tunnel: something stands at ${at(p)}`); avoid = [...avoid, ...cells]; break; }
            if (bot.health < 12) break;
            let ok = true;
            for (const q of cells) {
                // one that walks up while the step is dug: shut again, before it is there
                if (ok && !bot.interrupt_code && comes()) { await putAll(bot, cells, 1500); return false; }
                ok = ok && await open(bot, q);
            }
            if (!ok) { trace(bot, `tunnel: could not dig at ${at(p)}`); break; }
            const own = [cur, up(cur), ...cells, ...(last ?? [])];
            const shell = [up(p, -1), ...cells.flatMap(q => AROUND.map(d => q.plus(d)))].filter(q => !own.some(o => o.equals(q)));
            // out in the open a step up or down has nothing beside its floor: a block next to it comes first
            const floor = up(p, -1);
            if (!await put(bot, floor)) for (const n of AROUND.map(d => floor.plus(d))) {
                if (!own.some(o => o.equals(n)) && !solid(bot, n) && await put(bot, n) && await put(bot, floor)) break;
            }
            // what cannot be closed with a mob near that walks is shut again, and the way goes elsewhere
            const ahead = way.slice(way.indexOf(p)).flatMap(q => [q, up(q), up(q, 2)]);
            if (!await putAll(bot, propped(bot, shell, [...own, ...ahead]), 1200) && world.getNearestEntityWhere(bot, e => mc.isHostile(e) && fearful(e), 8)) {
                await putAll(bot, cells, 1500);
                trace(bot, `tunnel: not closed at ${at(p)} with a mob near`);
                avoid = [...avoid, p];
                break;
            }
            if (!solid(bot, floor) || !await stepTo(bot, middle(p))) break;
            last = [cur, up(cur), ...over];
            if (steps++ % 3 === 0) await sealIn(bot, 1500);
        }
    }
    return cellOf(bot).equals(to) && await sealIn(bot);
}

/** (r4 swarm) Whether a way asked for as a closed tunnel is walked instead: in the open, four steps or more, and three in five of them open. */
export const walkFirst = (steps, open_steps, shut_in = false) => !shut_in && steps >= 4 && open_steps >= steps * 0.6;
/** (r4 swarm) The blocks a closed tunnel takes before it begins: about three for each step through the open, none in rock, and four for its end. */
/** (r4 swarm) No budget is asked under 12 health, with a hostile mob within 8 blocks, or for a way of 6 steps or fewer. */
export const budgetAsked = (steps, health, foe_near) => steps > 6 && health >= 12 && !foe_near;
export const tunnelBlocks = (steps, open_steps) => 4 + 3 * Math.min(steps, open_steps);
export async function tunnelTo(bot, x, y, z, seconds=180) {
    /**
     * Go to a cell. Where the way is mostly open ground and nobody hostile is near it WALKS there, lays no block and ends NOT sealed in. Else through a closed tunnel, dug as the bot goes: sides, floor and roof are filled where they are open and the way behind is walled up, so nothing gets in. Slow (about a second a block in netherrack), and safe where walking is not: under a fortress, past a lava lake, out of a fight. Keeps clear of lava and gravel. Takes a pickaxe and blocks, about three for each step through the open: with too few it does not begin and says how many (not when it is hurt or a mob is near). For up to about 40 blocks. A tunnel ends sealed in.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} x, the x coordinate of the cell to stand in.
     * @param {number} y, the y coordinate of the bot's feet there.
     * @param {number} z, the z coordinate of the cell to stand in.
     * @param {number} seconds, the time limit. Defaults to 180.
     * @returns {Promise<boolean>} true if the bot stands there: sealed in after a tunnel, in the open after a walk.
     * @example
     * await tunnelTo(bot, 100, 64, 100);
     **/
    const to = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
    // (r4 swarm) walk first, and a block budget. Twelve closed tunnels laid 1,069 blocks on 584 steps, most of them through the open. With nobody
    // near that strikes, a way that is mostly open is walked; and a closed one does not begin with fewer blocks than its open steps take
    const striker = world.getNearestEntityWhere(bot, e => mc.isHostile(e) && aware(bot, e), 16) || bot.health < 12;
    const planned = striker || bot.interrupt_code ? null : planTunnel(reading(bot), cellOf(bot), to, { avoid: [], fear: [] });
    if (planned?.length) {
        const open_steps = planned.filter(p => !solid(bot, p) && !solid(bot, up(p))).length;
        if (walkFirst(planned.length, open_steps, isSheltered(bot))) {
            await walkWithCare(bot, to, 2, Math.min(seconds * 1000, 60000));
            if (bot.interrupt_code) return false;
            if (bot.entity.position.distanceTo(middle(to)) <= 3.5) { log(bot, `Walked to ${at(to)}: ${open_steps} of the ${planned.length} steps were open ground, no tunnel was needed and no block laid. NOT sealed in.`); return true; }
            trace(bot, `tunnelTo: the walk ended at ${at(bot.entity.position)}, on by tunnel`);
        } else {
            const need = tunnelBlocks(planned.length, open_steps), have = fillerCount(bot);
            // a budget never holds up getting away: one at 3 health with magma cubes 4 off was stopped by a question of blocks
            if (have < need && budgetAsked(planned.length, bot.health, !!world.getNearestEntityWhere(bot, e => mc.isHostile(e), 8))) {
                log(bot, `Not tunnelling to ${at(to)}: ${open_steps} of its ${planned.length} steps go through the open and a closed way there takes about ${need} blocks, you carry ${have}. Walk the open part (goTo), or get the blocks first: collectBlocks "netherrack" ${Math.max(need - have, 32)} from solid rock beside you, never out of your own floor or tunnel.`);
                return false;
            }
        }
    }
    const there = await inPeace(bot, 'the tunnel', seconds * 1000, ['self_preservation'], () => tunnel(bot, to, Date.now() + seconds * 1000));
    if (there) log(bot, `Tunnelled to ${at(to)}, sealed in.`);
    else {
        if (!bot.interrupt_code) await sealIn(bot);
        log(bot, `Did not get to ${at(to)} by tunnel: at ${at(bot.entity.position)}, ${isSheltered(bot) ? 'sealed in' : 'NOT sealed in'}, ${fillerCount(bot)} blocks to fill with. No way clear of lava, no blocks left, or out of time.`);
    }
    return there;
}

// how blazes are fought at a spawner: 'cell', a closed cell that goes to them, or 'chamber' (nether_plan.js, planChamber)
// (io: what the walk to a known spawner does in the world, see blazeIo. A test plays it.)
// (post: where the cell at a spawner stands. 'outside': out of the box the spawner spawns in, see outsidePosts. 'edge': under the spawner's
// edge, as it was until 29 Dec, kept for the scene that plays the old cell against the new)
// (4.8, 29 Dec) The new cell outside the spawn box and the rod dash are written and unit-tested, but no game scene has run them yet,
// so 4.8 plays the old cell; BLAZE_POST=outside turns the new one on. The dash is on (29 Dec: to see what works); BLAZE_DASH=off ends it.
export const BLAZE_WAY = { spawner: 'cell', io: null, post: process.env.BLAZE_POST ?? 'edge', dash: process.env.BLAZE_DASH ?? 'on' };

/** The nearest spawner of a fortress in sight: one with nether bricks about it. A bastion's makes magma cubes. */
function fortressSpawner(bot, range = 64) {
    const id = bot.registry.blocksByName.spawner?.id;
    if (id === undefined) return null;
    const found = findSeenBlocks(bot, { matching: id, maxDistance: range, count: 6 });
    return found.filter(p => {
        let bricks = 0, black = 0;
        for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 1; dy++) for (let dz = -2; dz <= 2; dz++) {
            const name = bot.blockAt(p.offset(dx, dy, dz), false)?.name ?? '';
            if (/nether_brick/.test(name)) bricks++;
            else if (/blackstone|basalt/.test(name)) black++;
        }
        return bricks >= black;
    }).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0] ?? null;
}

/**
 * The chamber (planChamber): by a closed tunnel to a post one out from the spawner and one down, everything about the
 * spawner where a blaze would fit filled from there, but one cell beside it, which opens to the post's head by its
 * feet. Every blaze then comes into that cell, about two a minute; it is struck through the face, its eyes do not
 * reach the bot's, and its rod falls where the bot picks it up. Closes the face and heals under 13. Ends closed in.
 */
async function chamberAt(bot, spawner, { end, want, gained, struck }) {
    const plan = planChamber(reading(bot), spawner, cellOf(bot));
    if (!plan) return { why: `no place for a chamber at the spawner at ${at(spawner)}`, ok: false };
    const [C, C2] = plan.cell, keep = [spawner, ...plan.cell, plan.post, plan.face];
    if (fillerCount(bot) < plan.fill.length * 0.8 + 20) return { why: `not enough blocks for the chamber (${plan.fill.length} needed, ${fillerCount(bot)} carried)`, ok: false };
    log(bot, `To a chamber at the spawner at ${at(spawner)}: post at ${at(plan.post)}, ${plan.fill.length} blocks to fill round it.`);
    const began = Date.now(), had = fillerCount(bot);
    if (!cellOf(bot).equals(plan.post) && !await tunnel(bot, plan.post, end, [spawner, ...plan.cell], () => true, () => false))
        return { why: `no closed way to the post at ${at(plan.post)}`, ok: false };
    await stepTo(bot, middle(plan.post), 1200, 0.1);
    // the cell is shut while filling: nothing comes in, and nothing comes out at the bot
    await putAll(bot, [C], 3000);
    const fillReach = async (ms) => {
        const cells = plan.reach(eyeOf(bot)).filter(p => !solid(bot, p));
        if (cells.length) await putAll(bot, propped(bot, cells, keep), ms);
        return plan.fill.filter(p => !solid(bot, p));
    };
    let left = await fillReach(Math.min(90000, end - Date.now()));
    // what the post does not reach is on the far side: there by a crawl at the post's height round the spawner, two
    // out, in which only the bot's own cell is open (each one left is filled again), and back the same way
    if (left.length && Date.now() < end) {
        const d = plan.dir, e = new Vec3(d.z, 0, d.x), S = spawner;
        const cellAt = (a, b) => up(S.plus(d.scaled(a)).plus(e.scaled(b)), -1);
        for (const b of [2, -2]) {
            const way = [[2, Math.sign(b)], [2, b], [1, b], [0, b], [-1, b], [-2, b], [-2, Math.sign(b)], [-2, 0]].map(([x, y]) => cellAt(x, y));
            if (way.some(p => !solid(bot, up(p, -1)) || [p, up(p)].some(q => /lava|fire|spawner/.test(bot.blockAt(q, false)?.name ?? '')))) continue;
            // the steps taken, so that the way back is the same
            const crawl = async (steps, safe = true) => {
                let done = 0;
                for (const n of steps) {
                    const from = cellOf(bot);
                    if (bot.interrupt_code || Date.now() > end || (safe && bot.health < 13)) break;
                    if (!await open(bot, n) || !await open(bot, up(n))) break;
                    if (!await stepTo(bot, middle(n), 2500, 0.15)) break;
                    await putAll(bot, [from], 2500); // the cell behind: no room for a blaze in it
                    done++;
                }
                return done;
            };
            // hurt while filling (it was, 8 to 13 health in the first tries): healed first, in the closed post
            if (bot.health < 16 && !await recover(bot, 18, end)) break;
            const went = await crawl(way);
            if (went === way.length) { left = await fillReach(Math.min(60000, end - Date.now())); await sealIn(bot, 2000); }
            log(bot, `Crawled ${went} of ${way.length} steps toward the far side of the spawner; ${left.length} places still open.`);
            const back = [...way.slice(0, Math.max(0, went - 1))].reverse().concat([plan.post]);
            await crawl(back, false);
            if (!cellOf(bot).equals(plan.post)) {
                await sealIn(bot, 3000);
                return { why: `could not crawl back to the chamber's post at ${at(plan.post)}`, ok: false };
            }
            await stepTo(bot, middle(plan.post), 1200, 0.1);
            break;
        }
    }
    log(bot, `Chamber filled: ${had - fillerCount(bot)} blocks in ${((Date.now() - began) / 1000).toFixed(0)} s, ${left.length} places left open out of reach.`);
    const openFace = async () => { for (const p of [C, C2]) if (solid(bot, p) && !p.equals(spawner)) await open(bot, p); await holdWeapon(bot); };
    const shut = async () => { await putAll(bot, [C], 2500); return solid(bot, C); };
    await openFace();
    const inCell = (e) => Math.floor(e.position.x) === C.x && Math.floor(e.position.z) === C.z && Math.abs(e.position.y - C.y) < 1.2;
    let why = '', last_seen = Date.now(), mended = Date.now();
    try {
        while (!bot.interrupt_code) {
            if (Date.now() > end) { why = 'time is up'; break; }
            if (gained() >= want) { why = 'done'; break; }
            if (!cellOf(bot).equals(plan.post)) { await stepTo(bot, middle(plan.post), 1500, 0.12); if (!cellOf(bot).equals(plan.post)) { why = 'I was pushed out of the post'; break; } }
            if (bot.health < 13 || burning(bot)) {
                await shut();
                log(bot, `Shut the chamber at ${bot.health.toFixed(0)} health to heal.`);
                if (!await recover(bot, 18, end)) { why = unhealed(bot); break; }
                await openFace();
                continue;
            }
            const blaze = mobs(bot, ['blaze'], 4).find(inCell);
            if (blaze) {
                last_seen = Date.now();
                if (await strike(bot, blaze)) struck.add(blaze.id);
                await sleep(30);
                continue;
            }
            // what was in the way while filling: again, now and then
            if (Date.now() - mended > 8000) { mended = Date.now(); left = await fillReach(3000); await openFace(); }
            if (bot.food <= 14 || (bot.food < 18 && bot.health < 18)) { await eat(bot); await holdWeapon(bot); }
            if (Date.now() - last_seen > 100000) { why = 'no blaze came into the chamber for 100 s'; break; }
            await sleep(80);
        }
    } finally {
        if (!bot.interrupt_code) await shut();
    }
    return { why, ok: true };
}

// ---- the closed cell that moves: 'cell' ----

const ROD_NAME = 'blaze_rod';
/** Where a blaze looks from. */
const blazeEye = (e) => e.position.offset(0, 1.53, 0);

/** An enemy that walks and comes with a weapon: not a blaze or a ghast, and not one behind rock. Sight is taken with the bot's own walls gone. */
function walkerNear(bot, range = 5) {
    const c = cellOf(bot), walls = [up(c, 2), ...FLAT.map(d => c.plus(d)), ...FLAT.map(d => up(c.plus(d)))];
    return Object.values(bot.entities).find(e => e !== bot.entity && e.position && !/blaze|ghast/.test(e.name ?? '') && mc.isHostile(e) && alive(bot, e)
        && e.position.distanceTo(bot.entity.position) <= range && Math.abs(e.position.y - c.y) <= 3
        && [0.3, 1.2, (e.height ?? 1.8) * 0.9].some(h => clearLine(bot, eyeOf(bot), e.position.offset(0, h, 0), walls)));
}

/**
 * The one block to take out of the wall of the bot's closed cell to have an enemy within the sword's reach, or null.
 * What walks cannot reach through a wall of one block, hole or no hole, and the sword can. A walker is taken first.
 * One block and no more: a blaze is two high and cannot come in by it. Best is an opening by which it does not see the
 * bot: a blaze that hangs or stands a block higher than the bot's feet is hit in the legs, and its eyes are behind the
 * wall over the hole, so that it neither strikes nor shoots.
 */
function openingFor(bot) {
    const c = cellOf(bot);
    let best = null;
    const foes = Object.values(bot.entities).filter(e => e !== bot.entity && e.position && e.position.distanceTo(bot.entity.position) < 5 && mc.isHostile(e) && e.name !== 'ghast' && alive(bot, e));
    for (const e of foes) for (const d of FLAT) for (const p of [up(c.plus(d)), c.plus(d)]) {
        if ([p, ...AROUND.map(n => p.plus(n))].some(q => /lava/.test(bot.blockAt(q, false)?.name ?? ''))) continue;
        if (/spawner|chest|obsidian|bedrock/.test(bot.blockAt(p, false)?.name ?? '')) continue;
        const aim = strikePoint(bot, e, [p]);
        if (!aim || aim.d > 2.8) continue;
        const seen = e.name === 'blaze' && clearLine(bot, blazeEye(e), eyeOf(bot), [p]);
        // (one killed over open air drops its rod down there: one over a floor first)
        const score = aim.d + (seen ? 1.5 : 0) + (floorUnder(bot, e) ? 0 : 1) - (e.name === 'blaze' ? 0 : 2);
        if (!best || score < best.score) best = { p, e, seen, score };
    }
    return best;
}

/** Whether what a mob drops comes to lie on something within four blocks under it. */
function floorUnder(bot, e) {
    const p = e.position.floored();
    for (let dy = 1; dy <= 4; dy++) if (solid(bot, up(p, -dy))) return true;
    return false;
}

/** Strikes what is in reach through the hole at p until nothing has been for a moment or the bot is hurt, and shuts it. */
async function strikeThrough(bot, p, { end, struck, floor, linger = 1200 }) {
    if (!await open(bot, p)) return false;
    await holdWeapon(bot);
    let last = Date.now();
    while (!bot.interrupt_code && Date.now() < end && bot.health >= floor && !burning(bot) && Date.now() - last < linger) {
        const foe = inReach(bot);
        if (foe) {
            last = Date.now();
            if (await strike(bot, foe)) struck.add(foe.id);
        }
        await sleep(30);
    }
    // cut by an alarm, the hole is shut all the same
    if (bot.interrupt_code) { for (let i = 0; i < 3 && !await put(bot, p, true); i++) await sleep(50); return solid(bot, p); }
    return await putAll(bot, [p], 3000);
}

/**
 * Cells from which a rod is picked up with every wall shut: an item is taken from one block to the side of the body and
 * half a block over it, walls or no walls. So from under the floor it lies on, or from behind the wall beside it.
 */
function rodCells(bot, rod) {
    const r = rod.position, cells = [];
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let dy = -2; dy <= 0; dy++) {
        const c = new Vec3(Math.floor(r.x) + dx, Math.floor(r.y + 0.1) + dy, Math.floor(r.z) + dz);
        const side = Math.max(Math.abs(r.x - c.x - 0.5), Math.abs(r.z - c.z - 0.5));
        if (side > 1.2 || r.y > c.y + 2.2) continue;
        cells.push(c);
    }
    return cells;
}

// ---- (r4, 29 Dec) the box a spawner spawns in is kept free ----
// A spawner puts a mob only where its body fits: up to 4 blocks off on x and z, feet one below to one above the spawner (measured on the
// server, see planChamber in nether_plan.js; the probe's spawner has SpawnRange 4 and RequiredPlayerRange 16, as fortresses have). A blaze is
// 1.8 high, so that is 9 by 9 columns and the 4 layers from one below the spawner to two above. Each block of ours in there is a place less
// for a blaze: lane B stood one block from its spawner, and the last rods took long.
export const SPAWN_RANGE = 4, SPAWN_DOWN = 1, SPAWN_UP = 2, PLAYER_RANGE = 16, POST_OFF = 6;
/** Whether a block is in the box, or within `grow` blocks of it to the sides: a tunnel beside it would lay its wall in it. */
export const inSpawnBox = (spawner, p, grow = 0) => Math.abs(p.x - spawner.x) <= SPAWN_RANGE + grow && Math.abs(p.z - spawner.z) <= SPAWN_RANGE + grow && p.y >= spawner.y - SPAWN_DOWN && p.y <= spawner.y + SPAWN_UP;
/** The cells no way of ours goes through: the box and one more to each side. Under it a tunnel has its feet 3 below the spawner or lower. */
export function spawnBoxCells(spawner, grow = 1) {
    const cells = [];
    for (let dx = -SPAWN_RANGE - grow; dx <= SPAWN_RANGE + grow; dx++) for (let dz = -SPAWN_RANGE - grow; dz <= SPAWN_RANGE + grow; dz++) for (let dy = -SPAWN_DOWN; dy <= SPAWN_UP; dy++) cells.push(spawner.offset(dx, dy, dz));
    return cells;
}
/**
 * Where a cell may stand at a spawner, the best first: POST_OFF blocks from it, so that its walls are outside the box too, in the floor of the
 * platform or on it, and with a way on foot from it onto the platform for the dash (planDash, no gap). All of them are within the 16 blocks
 * in which a player keeps the spawner running.
 * @returns {{cell: Vec3, walk: boolean, cost: number}[]} walk: whether the platform is reached on foot from it.
 */
export function outsidePosts(blockAt, spawner, from = null) {
    const at = (p) => blockAt(p), name = (p) => at(p)?.name ?? '', solid = (p) => at(p)?.boundingBox === 'block', found = [];
    const bad = (p) => !at(p) || /lava|fire|magma|spawner|chest|bedrock|obsidian/.test(name(p));
    for (const d of FLAT) for (let side = -2; side <= 2; side++) for (const dy of [-1, 0, -2]) {
        const across = new Vec3(d.z, 0, d.x), cell = spawner.plus(d.scaled(POST_OFF)).plus(across.scaled(side)).offset(0, dy, 0);
        const shell = [up(cell, -1), up(cell, 2), ...FLAT.flatMap(f => [cell.plus(f), up(cell.plus(f))])];
        if ([cell, up(cell), ...shell].some(bad) || [cell, up(cell)].some(p => AROUND.some(n => /lava/.test(name(p.plus(n)))))) continue;
        // something to lay the first wall against
        if (!shell.some(solid)) continue;
        const walk = [3, 2, 4].some(off => planDash(blockAt, cell, { position: spawner.plus(d.scaled(off)).offset(0.5, 0, 0.5) }).way);
        const cost = (walk ? 0 : 100) + 1.5 * shell.filter(p => !solid(p)).length + [cell, up(cell)].filter(solid).length + Math.abs(side) + (dy === -1 ? 0 : dy === 0 ? 2 : 8) + (from ? cell.distanceTo(from) / 2 : 0);
        found.push({ cell, walk, cost });
    }
    return found.sort((a, b) => a.cost - b.cost);
}
/** Our own blocks that stand in the box and are to come out again: those above the floor layer. A block of ours in that layer is floor: blazes stand on it, and rods fall onto it. */
export function boxClutter(blockAt, spawner, placed) {
    return [...placed].filter(p => inSpawnBox(spawner, p) && p.y >= spawner.y && blockAt(p)?.boundingBox === 'block' && !/spawner/.test(blockAt(p).name));
}

// ---- (r4, 29 Dec) the dash for a rod: out of the cell on foot, the rod, and back by the same way ----
// Rods were fetched only at 16 health, only into a cell no blaze sees, only by a dug way: 3 rods of 9 blazes on lane B. And one bot died 10 s
// into a long way in the open. So the dash is short, on ground that is known, and every guard ends it.
export const DASH_MOST = 8, DASH_MS = 5000, DASH_DROP = 3, DASH_BACK_HEALTH = 8, DASH_HITS = 2, ROD_LIES_MS = 300000, DASH_CROWD = 3;
/** The health a dash begins with: 12 on easy, 16 on any other difficulty or when it is not known. */
export const dashHealth = (bot) => (bot.game?.difficulty === 'easy' ? 12 : 16);
const NOT_FULL = /slab|stairs|fence|wall|pane|bars|carpet|chest|soul_sand|magma|campfire|spawner|trapdoor|door|rod$/;
/**
 * The way on foot from a cell to a rod, or why there is none. The rod has to lie still on a full block with two of air over it; every step
 * stands on a full block with room for the body, and has no lava, no fire and no drop of more than DASH_DROP beside it. Only the first step
 * may be dug, out of the cell's own wall. At most `most` steps.
 * @param {{position: Vec3, velocity?: Vec3}} rod
 * @returns {{way: Vec3[]|null, why: string}} way: the cells to stand in, the cell itself left out, the last one where the rod lies.
 */
export function planDash(blockAt, cell, rod, { most = DASH_MOST } = {}) {
    const at = (p) => blockAt(p), name = (p) => at(p)?.name ?? '', solid = (p) => at(p)?.boundingBox === 'block', free = (p) => !!at(p) && !solid(p);
    const full = (p) => solid(p) && !NOT_FULL.test(name(p)) && !(at(p).shapes?.length && (at(p).shapes.length > 1 || at(p).shapes[0][4] < 1));
    const r = rod.position, goal = new Vec3(Math.floor(r.x), Math.floor(r.y + 0.1), Math.floor(r.z)), under = up(goal, -1);
    const speed = rod.velocity ? Math.hypot(rod.velocity.x, rod.velocity.y, rod.velocity.z) : 0;
    if (speed > 0.05 || r.y - goal.y > 0.3) return { way: null, why: 'it does not lie still yet' };
    if (!solid(under)) return { way: null, why: 'it lies over a gap, on no block' };
    if (!full(under)) return { way: null, why: `it lies on ${name(under)}, which is no full block to walk onto` };
    if (!free(goal) || !free(up(goal))) return { way: null, why: 'there are no 2 blocks of air over it' };
    const hot = (p) => /lava|fire/.test(name(p));
    const fall = (p) => { for (let k = 1; k <= DASH_DROP + 1; k++) if (solid(p.offset(0, -k, 0))) return k - 1; return Infinity; };
    const safe = (p) => ![up(p, -1), p, up(p)].some(q => hot(q) || AROUND.some(d => hot(q.plus(d)))) && !FLAT.some(d => { const n = p.plus(d); return !n.equals(cell) && free(n) && free(up(n)) && fall(n) > DASH_DROP; });
    const search = (careful) => {
        const seen = new Map([[String(cell), null]]);
        let edge = [cell];
        for (let steps = 1; steps <= most && edge.length; steps++) {
            const next = [];
            // (out of a cell in the floor the first step goes up onto the floor the rod lies on, not on through the floor)
            for (const cur of edge) for (const dy of [0, 1, -1].sort((a, b) => Math.abs(cur.y + a - goal.y) - Math.abs(cur.y + b - goal.y))) for (const d of FLAT) {
                const p = cur.plus(d).offset(0, dy, 0), first = cur.equals(cell);
                if (seen.has(String(p)) || !full(up(p, -1))) continue;
                const room = [p, up(p), ...(dy === 1 ? [up(cur, 2)] : dy === -1 ? [up(p, 2)] : [])];
                // out of the cell the wall is dug, and nothing else is: not a spawner, a chest or what does not break
                if (room.some(q => !at(q) || (solid(q) && (!first || /spawner|chest|obsidian|bedrock/.test(name(q)))))) continue;
                if (careful && !safe(p)) continue;
                seen.set(String(p), cur);
                if (p.equals(goal)) { const way = []; for (let q = p; q && !q.equals(cell); q = seen.get(String(q))) way.unshift(q); return way; }
                next.push(p);
            }
            edge = next;
        }
        return null;
    };
    const way = search(true);
    if (way) return { way, why: '' };
    return { way: null, why: search(false) ? `lava, fire or a drop of more than ${DASH_DROP} lies beside the way to it` : `no way on foot to it within ${most} blocks` };
}
/** Whether blazes are at their volley now: one that sees the place is alight for it, or a fireball is in the air near. Between two there is a gap of some seconds. */
function volley(bot, place) {
    if (Object.values(bot.entities).some(e => /fireball/.test(e.name ?? '') && e.position?.distanceTo(bot.entity.position) < 24)) return true;
    return blazesOn(bot, place).some(e => (Number(e.metadata?.[16] ?? 0) & 1) !== 0);
}
/** The blazes that see a place: a clear line from their eyes to a body standing there. */
const blazesOn = (bot, place) => mobs(bot, ['blaze'], 48).filter(e => clearLine(bot, blazeEye(e), place.offset(0.5, 1, 0.5), [cellOf(bot), up(cellOf(bot))]));
/**
 * Out of the cell for a rod that lies in front of it, and back in. Returns what became of it: { got } or { why }, why '' while it waits
 * for a gap between volleys. Turns back at once under DASH_BACK_HEALTH, at the second hit, alight, or when half of DASH_MS is gone;
 * the shield is up while a blaze that sees the bot is at its volley, and the cell is closed again whatever happened.
 */
async function dashForRod(bot, rod, { lies_until, act = null }) {
    const cell = cellOf(bot), plan = planDash(reading(bot), cell, rod);
    if (!plan.way) return { why: plan.why };
    const least = dashHealth(bot);
    if (bot.health < least) return { why: `health ${Math.floor(bot.health)}, under the ${least} a dash takes` };
    if (burning(bot)) return { why: 'alight' };
    if (fillerCount(bot) < 3) return { why: 'under 3 blocks to close the cell with after it' };
    const goal = plan.way[plan.way.length - 1], crowd = blazesOn(bot, goal).length;
    // three or more: only in the gap between their volleys, for as long as the rod lies
    if (crowd >= DASH_CROWD && volley(bot, goal) && Date.now() < lies_until - DASH_MS) return { why: '' };
    const first = plan.way[0], had = count(bot, ROD_NAME), began = Date.now(), health = bot.health;
    const out = [...(first.y > cell.y ? [up(cell, 2)] : first.y < cell.y ? [up(first, 2)] : []), up(first), first];
    for (const q of out) if (!await open(bot, q)) { await sealIn(bot, 4000); return { why: 'the cell did not open toward it' }; }
    let hits = 0, last = bot.health, back = '';
    const turn = () => {
        if (bot.health < last - 0.4) hits++;
        last = bot.health;
        return bot.interrupt_code ? 'interrupted' : bot.health < DASH_BACK_HEALTH ? `health ${Math.floor(bot.health)}` : hits >= DASH_HITS ? 'hit twice' : burning(bot) ? 'alight' : '';
    };
    const run = async (to, ms, watch) => {
        const until = Date.now() + ms, off = () => Math.hypot(to.x + 0.5 - bot.entity.position.x, to.z + 0.5 - bot.entity.position.z);
        while (Date.now() < until && (off() > 0.3 || Math.abs(bot.entity.position.y - to.y) > 0.6)) {
            if (watch && (back = turn())) return false;
            // the shield only while it stops something: held up, the body walks at a fifth of its speed
            const shield = !!shieldOn(bot) && volley(bot, cellOf(bot));
            guard(bot, shield);
            await bot.lookAt(new Vec3(to.x + 0.5, bot.entity.position.y + 1.2, to.z + 0.5), true);
            bot.setControlState('forward', true);
            bot.setControlState('sprint', !shield);
            bot.setControlState('jump', to.y - bot.entity.position.y > 0.4 && bot.entity.onGround !== false);
            await sleep(40);
        }
        return off() <= 0.5;
    };
    let reached = 0, done = false;
    try {
        for (const p of plan.way) {
            if (Date.now() - began > DASH_MS / 2) { back = 'half of its 5 s were gone'; break; }
            if (!await run(p, 1500, true)) { back ||= 'the way was not walked'; break; }
            reached++;
            if (count(bot, ROD_NAME) > had) break;
        }
        if (act && !back && reached === plan.way.length) done = await act();
        for (let i = 0; i < 6 && !act && !back && count(bot, ROD_NAME) === had && alive(bot, rod); i++) await sleep(50);
        // back by the same way, whatever it was that turned it
        for (const p of [...plan.way.slice(0, Math.max(0, reached - 1)).reverse(), cell]) await run(p, 1500, false);
    } finally {
        guard(bot, false);
        bot.clearControlStates();
    }
    if (cellOf(bot).equals(cell)) await stepTo(bot, middle(cell), 600, 0.15);
    const shut = await sealIn(bot, 5000), got = act ? done : count(bot, ROD_NAME) > had;
    trace(bot, `dash: rod at ${at(rod.position)} ${got ? 'got' : `not got (${back})`}, ${plan.way.length} steps, ${Date.now() - began} ms, health ${health.toFixed(0)} to ${bot.health.toFixed(0)}, ${hits} hits, ${shut ? 'shut' : 'OPEN'} at ${at(bot.entity.position)}`);
    console.log(`ROD DASH: rod ${got ? 'fetched' : `not fetched (${back})`}, ${((Date.now() - began) / 1000).toFixed(1)} s, health ${health.toFixed(0)} before and ${bot.health.toFixed(0)} after, ${hits} hits, cell ${shut ? 'shut' : 'OPEN'}`);  // (4.8) one line per dash, to count them
    return got ? { got: true } : { why: `turned back: ${back || 'it was gone'}` };
}

/** How open a cell to be closed is: the walls that are missing. Infinity where one cannot be. */
function openness(bot, c) {
    const shell = [up(c, -1), up(c, 2), ...FLAT.map(d => c.plus(d)), ...FLAT.map(d => up(c.plus(d)))];
    if ([c, up(c), ...shell].some(p => !bot.blockAt(p, false) || /lava|fire|bedrock/.test(bot.blockAt(p, false).name))) return Infinity;
    if ([c, up(c)].some(p => /spawner|chest/.test(bot.blockAt(p, false).name))) return Infinity;
    return shell.filter(p => !solid(bot, p)).length;
}

/**
 * (r4) Brick out of the solid beside a closed cell, with the cell shut all the while: down by up to two blocks, then a way one wide into the
 * brick, each block of it one whose other sides are all solid, and left open behind. Only a hollow left in the solid gains blocks: a step that
 * is walled up again gives back what it dug. Ends closed, some steps from where it began. About one block for each pickaxe use.
 * @returns {Promise<number>} the blocks gained.
 */
export async function brickBeside(bot, want, avoid = []) {
    if (!isSheltered(bot) || want <= 0) return 0;
    const had = fillerCount(bot), from = cellOf(bot), gain = () => fillerCount(bot) - had;
    const takes = (p) => FILLER.test(bot.blockAt(p, false)?.name ?? '');
    const firm = (p, own) => AROUND.every(d => { const q = p.plus(d); return own.some(o => o.equals(q)) || solid(bot, q); });
    let own = [from, up(from)];
    const aside = (c) => FLAT.find(f => [c.plus(f), up(c.plus(f))].every(q => takes(q) && firm(q, [...own, c.plus(f), up(c.plus(f))])));
    // (r4, 29 Dec) a cell in the floor of a platform near its edge has no such brick beside it or under it: one stood there with 8 blocks for 7
    // minutes, "8 to 8 blocks" every 32 s, nether brick all about. Then first by a closed way to the nearest cell that lies wholly in the
    // solid and has more of it beside, up to 4 off and 5 down, and the brick is taken there
    const under = up(from, -1);
    if (!aside(from) && !(takes(under) && firm(under, own))) {
        const rich = (c) => [c, up(c)].every(takes) && openness(bot, c) === 0 && FLAT.some(f => [c.plus(f), up(c.plus(f))].every(q => takes(q) && firm(q, [c, up(c), c.plus(f), up(c.plus(f))])));
        const spots = [];
        for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) for (let dy = -5; dy <= 0; dy++) {
            const c = from.offset(dx, dy, dz);
            if (!avoid.some(a => Math.abs(a.x - c.x) + Math.abs(a.z - c.z) <= 1 && a.y - c.y <= 2 && a.y >= c.y) && rich(c)) spots.push(c);
        }
        spots.sort((a, b) => a.distanceTo(from) - b.distanceTo(from));
        for (const c of spots.slice(0, 3)) {
            await sleep(0);
            if (bot.interrupt_code || !planTunnel(reading(bot), cellOf(bot), c, { avoid, max_cells: 4000 })) continue;
            await tunnel(bot, c, Date.now() + 25000, avoid, () => fillerCount(bot) >= 2, () => false);
            break;
        }
        if (!bot.interrupt_code && !isSheltered(bot)) await sealIn(bot, 4000);
        if (!isSheltered(bot)) { trace(bot, `brick beside the cell: no shut cell at ${at(bot.entity.position)} on the way into the solid, ${fillerCount(bot)} blocks`); return gain(); }
        own = [cellOf(bot), up(cellOf(bot))];
    }
    // (a cell in the floor of a platform has open air over the brick beside its head: down until there is solid on every side)
    for (let i = 0; i < 4 && gain() < want && !aside(cellOf(bot)) && !bot.interrupt_code; i++) {
        const c = cellOf(bot), under = up(c, -1);
        if (!takes(under) || !firm(under, own) || !await open(bot, under)) break;
        own.push(under);
        for (let t = 0; t < 20 && cellOf(bot).y > under.y; t++) await sleep(50);
        await sleep(150); // what was dug is picked up
    }
    for (let steps = 0, turned = 0; steps < 8 && turned < 4 && gain() < want && !bot.interrupt_code;) {
        const c = cellOf(bot);
        const d = aside(c);
        if (!d) break;
        const p = c.plus(d);
        if (!await open(bot, up(p)) || !await open(bot, p)) { turned++; continue; }
        own.push(p, up(p));
        if (!await stepTo(bot, middle(p), 2500, 0.2)) break;
        await sleep(100);
        steps++;
    }
    if (!bot.interrupt_code) await sealIn(bot, 4000);
    trace(bot, `brick beside the cell: ${had} to ${fillerCount(bot)} blocks, from ${at(from)} to ${at(bot.entity.position)}, ${isSheltered(bot) ? 'shut' : 'OPEN'}`);
    return gain();
}

/** The next cell to fight from: two blocks beside a blaze and one lower than it, the nearer and the more in rock the better. */
function cellBeside(bot, tried, centre) {
    const me = cellOf(bot), found = new Map();
    for (const e of mobs(bot, ['blaze'], 24)) {
        // the floor under it: one in the air over a floor comes down to it, one over nothing is not gone for
        const b = e.position.floored();
        for (const d of [...FLAT, ...FLAT.map(f => f.scaled(2))]) for (const dy of [-1, 0]) {
            const c = b.plus(d).offset(0, dy, 0), k = String(c);
            if (tried.get(k) > Date.now() || c.distanceTo(me) < 0.5 || (centre && c.distanceTo(centre) > 12)) continue;
            const open_sides = openness(bot, c);
            if (open_sides > 7 || occupied(bot, c) || occupied(bot, up(c))) continue;
            const cost = c.distanceTo(me) + 1.2 * open_sides + (dy ? 0 : 2);
            if (!found.has(k) || cost < found.get(k).cost) found.set(k, { c, cost });
        }
    }
    return [...found.values()].sort((a, b) => a.cost - b.cost).slice(0, 5).map(o => o.c);
}

/**
 * Blazes from a closed cell that goes to them. Nothing of it is open while the bot waits, so they lose sight of it and
 * drift near; when one is in reach behind a wall, one block of that wall is taken out, it is struck, and the hole is
 * shut. With nobody in reach the cell goes on, by a closed tunnel, to beside the next one. A crowd is no hindrance: it
 * is what brings them near. Rods are fetched from under the floor or behind a wall. Heals to 18 whenever it is under 14.
 */
const COMING = 12, WAIT_IN_ALL = 30000;
async function fromCell(bot, { end, want, gained, struck, spawner = null, post_at = null, tally = { seen: new Map(), left: new Map() } }) {
    const tried = new Map(), rods = new Map();
    let why = '', open_since = null, last_blaze = Date.now(), last_blow = Date.now();
    // (post_at: another side of the spawner than the cell it is in, which gave the same twice)
    const outside = !!spawner && BLAZE_WAY.post === 'outside';
    if (outside) bot.own_put ??= new Map();
    // (r4, 29 Dec) the cell stands outside the box the spawner spawns in, and no way of ours goes through it. Out of a cell that is in it the
    // way out has to: then only the spawner itself is kept clear of
    const in_box = () => outside && inSpawnBox(spawner, cellOf(bot), 1);
    const around = () => (!spawner ? [] : outside && !in_box() ? spawnBoxCells(spawner) : [spawner]);
    const post = post_at ?? (outside ? outsidePosts(reading(bot), spawner, cellOf(bot))[0]?.cell : spawner && planChamber(reading(bot), spawner, cellOf(bot))?.post);
    // (r4) never on with fewer than three blocks: one fetched a rod with 7, stood in the open with none, and the job then refused for good
    const go = async (to, ms, wanted, comes) => await tunnel(bot, to, Math.min(end, Date.now() + ms), around(), () => fillerCount(bot) >= 3 && wanted(), () => false, comes);
    // on the way out there: two wither skeletons that walked up to the first step of the tunnel killed a bot in 12 s. So the
    // way stops, closed, when one that walks is near, and that one is killed through a hole first
    // (r4, 29 Dec) and from a cell that has rock between it and the spawner, however near: that one is no place to wait in (waitsAt)
    let to_post = post && (post.distanceTo(cellOf(bot)) > (post_at ? 1 : 7) || !waitsAt(bot, spawner) || (in_box() && !post.equals(cellOf(bot)))), waited_for = null;
    if (to_post) {
        const way = planTunnel(reading(bot), cellOf(bot), post, { avoid: around(), max_cells: 20000 });
        // (r4) too few blocks for it ended the job here, again at each call: it sets out, and takes brick on the way when they run low
        if (way) log(bot, `To the spawner at ${at(spawner)} by a closed tunnel, to fight from a cell ${outside ? `${POST_OFF} blocks from it, outside the space it spawns in,` : 'under its edge'} at ${at(post)}.`);
        else { to_post = false; log(bot, `No closed way to the spawner at ${at(spawner)} was found from here${waitsAt(bot, spawner) ? ': fighting from where I am' : ''}.`); }
    }
    let nearest = post ? post.distanceTo(cellOf(bot)) : 0;
    const left_be = new Map();
    // (one that was let be counts again when it has come nearer)
    const bothers = (range = 5) => { const e = walkerNear(bot, range), left = e && left_be.get(e.id); return e && !(left?.until > Date.now() && e.position.distanceTo(bot.entity.position) > left.off - 2) ? e : null; };
    // for half a minute in all it waits for those that are still on their way, then only for one at the wall: it is to get on
    let ways = 0, waited = 0;
    const far = (most) => to_post && waited < WAIT_IN_ALL ? most : 5;
    // (r4) one number for the blocks, FIGHT_BLOCKS: under it brick is taken from beside the cell, and when none is to be had the cell stays where
    // it is and fights on through its window. It ended at once under 12 while the job let it begin with 8: 387 reports in one turn, 0.0 min each.
    // The same under CELL_USES of the pickaxes: the cell stays, and the window goes on down to WINDOW_USES
    let held = '', no_brick = 0, rod_again = 0, stuck_moves = 0;
    const dash_again = new Map();
    let tidy_again = 0;
    while (!bot.interrupt_code) {
        if (gained() >= want) { why = 'done'; break; }
        if (Date.now() > end) { why = 'time is up'; break; }
        if (fillerCount(bot) < 1) { why = 'only 0 blocks left to close the cell with'; break; }
        if (mealsOf(bot) < 3 && count(bot, 'blaze_rod') === 0 && bot.health < 12) { why = `only ${mealsOf(bot)} meals left and not one rod: out for food first, nether job "hoglins"`; break; }
        // (r4) shut in, with the pickaxes nearly worn out: new ones first, and without them no more of this cell
        const few = blazeUses(spawnerOff(bot, spawner));
        // (new ones are made under 150 all the same, when there is something to make them of: the 30 are what the cell takes, and the way off
        // from here is a closed tunnel at two uses a step)
        if (pickaxesShort(bot) && isSheltered(bot) && !await freshPickaxe(bot, { shut: true }) && pickaxesShort(bot, few)) { why = pickaxesShort(bot, few); break; }
        if (!await sealIn(bot, 2500)) {
            open_since ??= Date.now();
            const foe = shutIn(bot) ?? inReach(bot);
            if (foe && await strike(bot, foe)) struck.add(foe.id);
            if (Date.now() - open_since > 6000) { await burrow(bot); }
            if (Date.now() - open_since > 20000) { why = 'could not close the cell'; break; }
            continue;
        }
        open_since = null;
        if (bot.health < 14 || burning(bot)) {
            if (!await recover(bot, 18, end)) { why = unhealed(bot); break; }
            continue;
        }
        const hole = openingFor(bot);
        if (hole) {
            last_blaze = last_blow = Date.now();
            const before = bot.health;
            await strikeThrough(bot, hole.p, { end, struck, floor: 11 });
            if (bot.health < before - 0.5) trace(bot, `cell: ${before.toFixed(1)} to ${bot.health.toFixed(1)} health at a hole ${hole.seen ? 'in its sight' : 'out of its sight'}`);
            continue;
        }
        // on the way out there also one that is still coming: a step takes about four seconds to dig and close, and it walks ten blocks in that
        const walker = bothers(far(COMING));
        if (walker) {
            // closed, until it stands at the wall. One that does not come is let be for a while
            if (waited_for?.id !== walker.id) waited_for = { id: walker.id, since: Date.now() };
            if (Date.now() - waited_for.since > 12000) { left_be.set(walker.id, { until: Date.now() + 15000, off: walker.position.distanceTo(bot.entity.position) }); waited_for = null; }
            await sleep(80);
            waited += 80;
            continue;
        }
        // shut in, and nobody at the wall: the table goes into the wall, and what it leaves open there is closed by the next round
        if (isSheltered(bot) && (await freshPickaxe(bot, { shut: true }) || !isSheltered(bot))) continue;
        const worn = !!pickaxesShort(bot, CELL_USES);
        // (r4) twice in a row nothing: the job ends and says so, with the command that gets brick. It waited 7 minutes in a cell that could not
        // move, with nothing in reach: the model can mend that, this loop cannot
        if (fillerCount(bot) < FIGHT_BLOCKS && !worn && isSheltered(bot) && (bot.brick_none ?? 0) >= 2) { why = `only ${fillerCount(bot)} blocks left, and no brick to be had from beside the cell`; break; }
        if (fillerCount(bot) < FIGHT_BLOCKS && !worn && Date.now() > no_brick && isSheltered(bot)) {
            const got = await brickBeside(bot, 2 * FIGHT_BLOCKS - fillerCount(bot), spawner ? [spawner] : []);
            bot.brick_none = got > 0 ? 0 : (bot.brick_none ?? 0) + 1;
            no_brick = Date.now() + (got > 2 ? 15000 : 4000);
            // back to the spawner from where the brick was
            if (got > 0 && post && post.distanceTo(cellOf(bot)) > 7) { to_post = true; nearest = post.distanceTo(cellOf(bot)); ways = 0; }
            continue;
        }
        held = worn ? `the pickaxes have ${pickUses(bot)} uses left, fewer than the ${CELL_USES} a cell that moves takes` : fillerCount(bot) < FIGHT_BLOCKS ? `only ${fillerCount(bot)} blocks, and no brick to be had beside the cell` : '';
        if (to_post && !held) {
            const from = Date.now(), there = await go(post, 90000, () => !bothers(far(8)) && !openingFor(bot), () => !!bothers(far(8)));
            trace(bot, `cell: way to the spawner ${there ? 'done' : `stopped at ${at(bot.entity.position)}`}, ${((Date.now() - from) / 1000).toFixed(0)} s, health ${bot.health.toFixed(0)}, ${fillerCount(bot)} blocks`);
            const off = post.distanceTo(cellOf(bot));
            if (off < nearest - 0.5) { nearest = off; ways = 0; } else ways++;
            if (there || off < 4 || ways >= 8) to_post = false;
            if (!to_post && BLAZE_WAY.spawner === 'chamber') return await chamberAt(bot, spawner, { end, want, gained, struck });
            continue;
        }
        // (r4, 29 Dec) no waiting for blazes far from the spawner: none comes there. It sat shut in 32 blocks short of one for a minute, twice, and
        // said "no blaze came for 60 s". With no closed way on and no blaze about, the cell ends at once and says where it is
        if (spawner && !waitsAt(bot, spawner) && !(post && post.distanceTo(cellOf(bot)) < 1.5) && !mobs(bot, ['blaze'], 32).length) {
            why = `no closed way on to the spawner from this cell${held ? ` (${held})` : ''}, and so far from it no blaze comes: nothing was waited for`;
            held = '';
            break;
        }
        const rod = dropsOf(bot, ROD_NAME, bot.entity.position, 14).filter(e => !(rods.get(e.id) >= 3))
            .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0];
        // (r4, 29 Dec) first the dash: out on foot for one that lies on ground the bot can walk onto, and back. Where that is not to be had, or
        // not yet, the old way below, with its own conditions. Each rod is counted, and why it was left
        for (const e of dropsOf(bot, ROD_NAME, bot.entity.position, 14)) if (!tally.seen.has(e.id)) tally.seen.set(e.id, Date.now());
        if (BLAZE_WAY.dash === 'on' && settings.blaze_dash !== 'off' && rod && Date.now() > (dash_again.get(rod.id) ?? 0) && rod.position.distanceTo(bot.entity.position) > 1.5) {
            const had = count(bot, ROD_NAME), dash = await dashForRod(bot, rod, { lies_until: tally.seen.get(rod.id) + ROD_LIES_MS });
            if (dash.got || count(bot, ROD_NAME) > had) { tally.left.delete(rod.id); continue; }
            // (waiting for a gap between volleys is asked again at once; what the ground forbids, not for a while)
            if (dash.why) { tally.left.set(rod.id, dash.why); dash_again.set(rod.id, Date.now() + (/turned back/.test(dash.why) ? 4000 : 15000)); }
            if (/turned back/.test(dash.why)) continue;
        }
        // (r4) held in place a rod is fetched all the same, while there are the 3 blocks a way takes and 12 pickaxe uses: three kills gave no rod.
        // And never into a blaze's sight: one died 10 s into such a way, 20 health to none, with 0 rods. Only at 16 health or more, only to a
        // cell no blaze within 12 has a clear line into (or the one it is in), and the way ends when the health falls under 14
        if (rod && bot.health >= 16 && Date.now() > rod_again && (!held || (fillerCount(bot) >= 3 && !pickaxesShort(bot, 3 * WINDOW_USES)))) {
            const had = count(bot, ROD_NAME);
            const hidden = (c) => c.equals(cellOf(bot)) || !mobs(bot, ['blaze'], 12).some(e => clearLine(bot, blazeEye(e), c.offset(0.5, 1, 0.5), [c, up(c)]));
            const spots = rodCells(bot, rod).filter(hidden).filter(c => !outside || c.equals(cellOf(bot)) || !inSpawnBox(spawner, c, 1)).map(c => ({ c, cost: 1.5 * openness(bot, c) + c.distanceTo(cellOf(bot)) })).filter(o => o.cost < 40).sort((a, b) => a.cost - b.cost);
            if (!spots.length) rod_again = Date.now() + 3000; else rods.set(rod.id, (rods.get(rod.id) ?? 0) + 1);
            await sleep(0);
            const spot = spots.slice(0, 3).find(o => o.c.equals(cellOf(bot)) || planTunnel(reading(bot), cellOf(bot), o.c, { avoid: around(), max_cells: 4000 }));
            if (spot) await go(spot.c, 20000, () => alive(bot, rod) && !bothers() && bot.health >= 14);
            for (let i = 0; i < 10 && count(bot, ROD_NAME) === had; i++) await sleep(50);
            if (count(bot, ROD_NAME) > had) tally.left.delete(rod.id);
            if (spots.length) trace(bot, `cell: rod at ${at(rod.position)} ${count(bot, ROD_NAME) > had ? 'got' : 'not got'}, ${spot ? `from ${at(spot.c)}` : 'no cell for it'}`);
            if (spots.length) continue;
        }
        if (mobs(bot, ['blaze'], 32).length) last_blaze = Date.now();
        // (r4, 29 Dec) with no blaze in sight what we laid in the spawner's box comes out again: from the cell what the hand reaches, else by a
        // dash to beside it. Not from a cell that is in the box itself: its own walls are what stands there
        if (outside && !in_box() && Date.now() > tidy_again && !mobs(bot, ['blaze'], 32).length && isSheltered(bot)) {
            tidy_again = Date.now() + 3000;
            const clutter = boxClutter(reading(bot), spawner, bot.own_put.values()).sort((a, b) => a.distanceTo(cellOf(bot)) - b.distanceTo(cellOf(bot)))[0];
            const gone = (p) => { bot.own_put.delete(String(p)); tally.cleared = (tally.cleared ?? 0) + 1; };
            if (clutter && clutter.offset(0.5, 0.5, 0.5).distanceTo(eyeOf(bot)) < 4 && clearLine(bot, eyeOf(bot), clutter.offset(0.5, 0.5, 0.5), [clutter, ...ownCells(cellOf(bot))])) {
                // through its own wall the hand does not reach: the wall toward it is opened for it, and shut after
                const wall = FLAT.map(d => up(cellOf(bot).plus(d))).sort((a, b) => a.distanceTo(clutter) - b.distanceTo(clutter))[0];
                if (await open(bot, wall) && await open(bot, clutter)) gone(clutter);
                await putAll(bot, [wall], 3000);
                continue;
            }
            if (clutter) {
                const stand = FLAT.flatMap(d => [clutter.plus(d), up(clutter.plus(d), -1)]).map(c => ({ c, plan: planDash(reading(bot), cellOf(bot), { position: c.offset(0.5, 0, 0.5) }) })).filter(o => o.plan.way).sort((a, b) => a.plan.way.length - b.plan.way.length)[0];
                const out = stand ? await dashForRod(bot, { position: stand.c.offset(0.5, 0, 0.5) }, { lies_until: Infinity, act: async () => await open(bot, clutter) }) : { why: 'no way on foot to beside it' };
                if (out.got) gone(clutter); else if (out.why) { tidy_again = Date.now() + 20000; trace(bot, `box: our block at ${at(clutter)} stays, ${out.why}`); }
                continue;
            }
        }
        // closed and with nobody in reach is the time to eat and heal: the rest is waiting
        if (hungry(bot) || bot.health < 17) { await eat(bot); }
        const patience = Date.now() + 4000;
        while (Date.now() < patience && !openingFor(bot) && !bot.interrupt_code && isSheltered(bot)) await sleep(80);
        if (openingFor(bot)) continue;
        if (Date.now() - last_blaze > 60000) { why = 'no blaze came for 60 s'; break; }
        if (Date.now() - last_blow > (spawner ? 150000 : 60000)) { const left = mobs(bot, ['blaze'], 32), over = left.filter(e => !floorUnder(bot, e)).length; why = `none of the ${left.length} blazes within 32 blocks came in reach${over ? `, ${over} of them hang over open air` : ''}`; break; }
        if (held) continue;
        if (stuck_moves >= 2) { why = `the cell could not leave ${at(cellOf(bot))}: two ways in a row ended where they began`; break; }
        for (const c of cellBeside(bot, tried, spawner).filter(c => !outside || !inSpawnBox(spawner, c, 1))) {
            tried.set(String(c), Date.now() + 30000);
            await sleep(0); // a search of thousands of cells: no reflex runs meanwhile
            if (!planTunnel(reading(bot), cellOf(bot), c, { avoid: around(), max_cells: 4000 })) continue;
            const from = Date.now(), cell_before = cellOf(bot), blows_before = last_blow;
            await go(c, 25000, () => !openingFor(bot) && !bothers());
            // (cut short for a blaze at the wall it is no failure)
            stuck_moves = cellOf(bot).equals(cell_before) && !openingFor(bot) && last_blow === blows_before && Date.now() - from > 4000 ? stuck_moves + 1 : 0;
            trace(bot, `cell: moved to ${at(bot.entity.position)} for ${at(c)}, ${((Date.now() - from) / 1000).toFixed(0)} s, health ${bot.health.toFixed(0)}`);
            break;
        }
    }
    if (held && why && why !== 'done' && !/blocks left/.test(why)) why += `; the cell stayed where it was: ${held}`;
    trace(bot, `cell: over (${why}), ${fillerCount(bot)} blocks, placed against a side in sight ${put.seen ?? 0}, out of sight ${put.hidden ?? 0}`);
    // it ends closed in and well: whoever called it goes on from here
    if (!bot.interrupt_code) {
        await sealIn(bot, 8000);
        if (bot.health < 16 && !/hurt|fire/.test(why)) await recover(bot, 18, Date.now() + 40000);
    }
    return { why: why || 'interrupted', short: post ? post.distanceTo(cellOf(bot)) : spawner && !waitsAt(bot, spawner) ? spawner.distanceTo(cellOf(bot)) : 0, post: post || null, ok: true };
}

/**
 * (r4, 29 Dec) The same outcome twice in a row, from the same place, is said as such: the job cannot mend it by being given again, the model can.
 * One stood 5 minutes in a cell it could not leave, and four calls in a row ended "could not close the cell" after 37 s each; refusals came
 * 50 and 387 times. Numbers in the words do not count. Returns the sentence for the second time and after, else ''.
 * @param {{what: string, at: Vec3}|null} memo - bot.blaze_same, kept by this
 */
export function sameTwice(bot, what, cell = cellOf(bot)) {
    const key = String(what).replace(/-?\d+(\.\d+)?/g, '#').slice(0, 80), old = bot.blaze_same;
    const again = !!old && old.key === key && old.at.distanceTo(cell) <= 2;
    bot.blaze_same = { key, at: cell.clone(), times: again ? old.times + 1 : 1 };
    // (r4, 29 Dec: it named a sealed tunnel of 8 blocks, which digTunnel then refused in open air. Now the next call does the other thing itself)
    return again ? ` THE SAME ${bot.blaze_same.times} TIMES IN A ROW at ${at(cell)}: "${String(what).slice(0, 90)}". It is not done a third time from here: given again, this job goes nearer to its spawner or to another side of it, or says why it cannot. What it names as missing is yours to get first.` : '';
}
/**
 * (r4, 29 Dec) What the last blaze calls ended with from where the bot stands now, or null. Twice the same was said, and the third call did the
 * same again: two minutes shut in at one place, a minute each. Read at the start of a call, which then does something else.
 * @returns {{key: string, at: Vec3, times: number}|null}
 */
export function sameBefore(bot, cell = cellOf(bot)) {
    const old = bot.blaze_same;
    return old && old.at.distanceTo(cell) <= 2 ? old : null;
}
/** Whether that was a hunt that ended the same way twice: what is refused for a thing that is missing says so itself, each time. */
export const notAThirdTime = (same) => !!same && same.times >= 2 && !/^(lacking|pickaxes worn)/.test(same.key);
/** Another place at the spawner to fight from than the cell the bot is in: the post of another side of it, the nearest. */
function otherPost(bot, spawner) {
    if (BLAZE_WAY.post === 'outside') return outsidePosts(reading(bot), spawner, cellOf(bot)).find(o => o.cell.distanceTo(cellOf(bot)) > 4)?.cell ?? null;
    const me = cellOf(bot), posts = FLAT.map(d => up(spawner.plus(d.scaled(2)), -1)), read = reading(bot);
    // (planChamber gives the best side only: asked once for each side, with the posts of the others taken as not there)
    const found = posts.map(mine => planChamber((p) => (posts.some(o => !o.equals(mine) && o.equals(p)) ? null : read(p)), spawner, me)?.post).filter(p => p && p.distanceTo(me) > 2.5);
    return found.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0] ?? null;
}

/** (r4, 29 Dec) The count of a hunt's rods: seen lying, fetched, and left with the reason for each. '' when none was seen. */
export function rodLine(kills, tally, fetched) {
    if (!tally.seen.size) return '';
    const left = Math.max(0, tally.seen.size - fetched), whys = new Map();
    for (const why of tally.left.values()) whys.set(why, (whys.get(why) ?? 0) + 1);
    const told = [...whys].map(([why, n]) => `${n} ${why}`).join('; ');
    return ` Rods: ${kills} kills, ${tally.seen.size} seen lying, ${fetched} fetched, ${left} left${left && told ? ` (${told})` : ''}.`;
}
/** (r4, 29 Dec) What of ours still stands in the spawner's box at the end of a hunt, and what was taken out of it. '' with neither. */
export function boxLine(bot, spawner, tally) {
    const still = spawner && bot.own_put ? boxClutter(reading(bot), spawner, bot.own_put.values()).length : 0;
    return still || tally.cleared ? ` In the space the spawner spawns in: ${tally.cleared ?? 0} of our blocks taken out again, ${still} still there.` : '';
}

/** (r4, 29 Dec) What is said when a hunt ended short of its spawner: how much nearer it got, why no further, and the one command when it got nowhere. */
function shortLine(bot, { spawner, post, came, nearer }) {
    const walked = came?.why ? ` The walk in the open ended for this: ${came.why}.` : '';
    if (nearer >= 3) return `It got ${Math.round(nearer)} blocks nearer and not to the spawner.${walked} Call it again to go on toward it.`;
    const to = post ?? spawner;
    return `It got NO nearer to the spawner from here.${walked} Mend it with one command: goTo, to (${to.x}, ${to.y}, ${to.z}), closeness 4, open true, and then this job there. It is not to be given again from this place.`;
}

export async function undermineBlazes(bot, rods=1, seconds=300) {
    /**
     * Get blaze rods from a closed cell. To a spawner in sight it walks first, in the open, and closes itself in only within about 10 blocks of it (earlier only when it is shot at, hurt, or no way on foot is found: then it goes on by a closed tunnel, and where that finds no way it ends at once and says so). With no spawner in sight it fights the blazes about where it is. The cell opens one block of its wall only while a blaze is in the sword's reach, moves on by closed tunnel when none is, and fetches the rods: by a dash out of the cell and back for one that lies still on ground it can walk onto within 8 blocks (12 health on easy, 16 else), else from under the floor or behind a wall. Its end counts the rods seen, fetched and left, with why. A crowd of blazes is no hindrance. Below 14 health it stays shut, eats and heals. A blaze drops a rod about half the time. Takes a pickaxe, a sword, 3 meals or more and 30 blocks, more for a way through the open: it says so at once when something is missing. Ends closed in.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} rods, how many more blaze rods to get. Defaults to 1. Stops by itself at 7 in all, with powder, eyes and known chests counted: 14 eyes take no more.
     * @param {number} seconds, the time limit. Defaults to 300.
     * @returns {Promise<boolean>} true if that many were gained, or no more are needed.
     * @example
     * await skills.undermineBlazes(bot, 7, 300);
     **/
    const need = huntFor(bot, 'rods', rods);
    if (need.line) log(bot, need.line);
    if (need.want === 0) return true;
    // (r4) only with under 6 meals, and never when it stands in the fortress already: one with 8 meals was sent off to a crimson forest in sight
    const brick_id = bot.registry.blocksByName.nether_bricks?.id, in_fortress = brick_id !== undefined && findSeenBlocks(bot, { matching: brick_id, maxDistance: 8, count: 1 }).length > 0;
    // (r4, 4.8) and only with food really short (foodBreakOff): else the food is advice in the answer, and the hunt goes
    const meat = foodBeforeBlazes(mealsOf(bot), in_fortress) && foodBreakOff(mealsOf(bot), bot.food ?? 20) ? await foodAdvice(bot) : null;
    if (meat) { log(bot, `Not going for blazes yet. ${meat}`); return false; }
    rods = need.want;
    const ROD = 'blaze_rod', end = Date.now() + seconds * 1000, before = count(bot, ROD), began = Date.now(), health = bot.health;
    const gained = () => count(bot, ROD) - before;
    // (r4) at the spawner, shut in and at 16 health or more, it fights with what it has: a refusal there sent the player off into programs of its own
    const seen = fortressSpawner(bot), seen_off = spawnerOff(bot, seen);
    const near = seen_off !== null && seen_off <= AT_SPAWNER, at_post = isSheltered(bot) && bot.health >= 16 && near;
    // few blocks: brick out of the wall beside it first, by itself
    if (!at_post && fillerCount(bot) < 30) { for (let i = 0; i < 3 && fillerCount(bot) < LOW_ON_WAY && !bot.interrupt_code; i++) await brickFromWall(bot, 10); }
    // (r4) shut in at the spawner the brick comes out of the solid beside the cell: brickFromWall does nothing with a blaze within 8, which is always
    // (and with next to none in the open by it: down into the brick it stands on, which gives the first ones)
    if (near && !isSheltered(bot) && fillerCount(bot) < 3 && !mobs(bot, ['blaze', 'wither_skeleton'], 5).length) await burrow(bot);
    if (fillerCount(bot) >= FIGHT_BLOCKS) bot.brick_none = 0;
    if (near && isSheltered(bot) && fillerCount(bot) < FIGHT_BLOCKS && !pickaxesShort(bot, CELL_USES)) bot.brick_none = await brickBeside(bot, 2 * FIGHT_BLOCKS - fillerCount(bot), seen ? [seen] : []) > 0 ? 0 : (bot.brick_none ?? 0) + 1;
    // (but not with no weapon, no pickaxe at all or no block for the window: each time it is opened by hand a block is gone, and the
    // cell then stands open to the blazes). Within 16 blocks of the spawner, shut in or not, it asks for no more than that: the rest it gets there
    const lack = near ? lacking(bot, POST_NEEDS) : lacking(bot, { blocks: 30, food: 3, pickaxe: true });
    if (lack) {
        log(bot, `Not going for blazes yet: ${lack}.${mendFor(lack)}${sameTwice(bot, `lacking: ${lack}`)}`);
        return false;
    }
    // (r4) the pickaxes before anything is dug: the way to the spawner and the cell take many, and a job that ends for them costs none
    const few = blazeUses(spawnerOff(bot, fortressSpawner(bot)));
    if (pickaxesShort(bot, few)) {
        await freshPickaxe(bot, { shut: isSheltered(bot) });
        const worn = pickaxesShort(bot, few);
        if (worn) { log(bot, `Not going for blazes yet: ${worn}.${bot.pick_why ? ` Why none was made: ${bot.pick_why}.` : ''}${mendFor('pickaxe')}${sameTwice(bot, 'pickaxes worn')}`); return false; }
    }
    // (v5, mend 16) a blaze seen with no spawner in sight is no reason to shut in and wait: in a fortress the tour goes on to the spawner. One
    // found its fortress, met single blazes, shut itself in for each and had no spawner 8 minutes later
    const touring = (settings.fortress_tour ?? 'on') === 'on';
    if (!fortressSpawner(bot) && (!mobs(bot, ['blaze'], 32).length || (touring && inFortress(bot)))) {
        const far = fortressSpawner(bot, 128);
        if (far) {
            log(bot, `The spawner is at ${at(far)}, ${Math.round(far.distanceTo(bot.entity.position))} blocks off: walk to about 40 blocks from it, then call this again, it walks the rest itself.`);
            return false;
        }
        // (v5, item 24) in a fortress the job tours it from inside, on foot, until a spawner is in sight (fortress_tour.js). It closes no cell on
        // that way but to heal, and ends when a blaze is near: from there the job goes on as it does with blazes about. fortress_tour "off":
        // the line of 4.8, which sends the model along the fortress
        if (!touring || !inFortress(bot)) {
            // (r4, 29 Dec: the search walk of the fortress is switched off for the runs of 4.5: on c5d3f3a it shut itself in 46 blocks short of the spawner
            // and did that for ever. walkFortress stays for the next try; this is the line of 1affd40 again)
            log(bot, 'No blaze within 32 blocks and no spawner in sight: go along the fortress until one is, then call it again.');
            return false;
        }
        const tour_began = Date.now(), toured = await tourFortress(bot, Math.min(end, Date.now() + SPAWNER_SEARCH_S * 1000), tourIo(bot, end));
        console.log(`FORTRESS TOUR: ${bot.username} ${toured.found ? `spawner in sight at ${at(toured.found)}` : `no spawner (${toured.why})`}, ${toured.legs} legs, ${toured.ends ?? 0} of them to an end not walked, ${((Date.now() - tour_began) / 1000).toFixed(0)} s, ${toured.walked} places walked, at ${at(bot.entity.position)}`);
        if (bot.interrupt_code) return false;
        if (!toured.found) {
            // (no cell to wait in: closed only for the model's next thought when a blaze is that near, and the next call tours on from here)
            const blazes = mobs(bot, ['blaze'], 16).length;
            if (blazes) await sealIn(bot, 3000);
            log(bot, `Toured the fortress for ${((Date.now() - tour_began) / 1000).toFixed(0)} s, ${toured.legs} legs, and no spawner came in sight (${toured.why}): now at ${at(bot.entity.position)}, ${toured.walked} places of it walked${blazes ? `, ${blazes} blazes within 16 blocks, ${isSheltered(bot) ? 'sealed in' : 'NOT sealed in'}` : ''}. ${/every floor/.test(toured.why) ? 'Nothing seen is left to walk here: go to another part of the fortress (nether job "find_fortress" names what is in sight), then this again.' : 'Call it again: the tour goes on from here. Blazes on the way are no reason to wait for them: the spawner is where they come from.'}`);
            return false;
        }
        log(bot, `Toured the fortress: a spawner is in sight at ${at(toured.found)}, after ${toured.legs} legs.`);
    }
    if (armourPoints(bot) < 11) log(bot, THIN);
    // (r4, 29 Dec) a spawner that is known and not at hand is walked to first, in the open: the cell is made at it. Before, the job shut itself in
    // where it stood, up to 64 blocks off, and went on by closed tunnel only; where that found no way it waited there for blazes
    let spawner = fortressSpawner(bot), came = null, post_at = null;
    const off_before = spawnerOff(bot, spawner), same = sameBefore(bot), was_shut = isSheltered(bot);
    if (spawner && !waitsAt(bot, spawner)) {
        came = await toSpawner(bot, spawner, end, (BLAZE_WAY.io ?? blazeIo)(bot, end, spawner));
        trace(bot, `to the spawner: ${Math.round(came.from)} to ${Math.round(came.off)} blocks off, ${came.near ? 'there' : came.why}`);
        if (bot.interrupt_code) return false;
    }
    // (r4, 29 Dec) the same twice from this place, and the body still here: not a third time. Far from the spawner the walks were the other thing,
    // and they got nowhere; at it the cell goes to another side; with a blaze at hand it fights, which is not the same. Else it says why, and ends
    const still = sameBefore(bot);
    if (notAThirdTime(same) && still && !mobs(bot, ['blaze'], 16).length) {
        const here = spawner && waitsAt(bot, spawner);
        if (here) post_at = otherPost(bot, spawner);
        if (!post_at) {
            still.times++;
            // closed again only where it was closed before, or with something about: a cell here is for nothing else
            if (was_shut || bot.health < 14 || world.getNearestEntityWhere(bot, e => mc.isHostile(e) && aware(bot, e), 16)) await sealIn(bot, 3000);
            const said = `"${same.key.replace(/#/g, 'N')}"`;
            log(bot, !spawner ? `No blaze hunt from here a third time: twice it ended ${said} at this place, no spawner is in sight and no blaze within 16 blocks. Go along the fortress until a spawner is in sight (nether job "find_fortress" names them), then give it there.`
                : here ? `No blaze hunt from this cell a third time: twice it ended ${said}, and no other side of the spawner at ${at(spawner)} has a place for a cell. Another spawner of the fortress, if there is one (nether job "find_fortress" names them).`
                    : `Not shut in here a third time: twice the hunt ended ${said} at this place, ${Math.round(spawnerOff(bot, spawner))} blocks from the spawner at ${at(spawner)}, and this time the walk got no nearer${came?.why ? ` (${came.why})` : ''}. Mend it with one command: goTo, to (${spawner.x}, ${spawner.y}, ${spawner.z}), closeness 4, open true, and then this job there. ${isSheltered(bot) ? 'Sealed in' : 'NOT sealed in'} at ${at(bot.entity.position)}.`);
            return false;
        }
        log(bot, `Twice the same from this cell ("${same.key.replace(/#/g, 'N')}"): to another side of the spawner, a cell at ${at(post_at)}.`);
    }
    // self_preservation too: fire is put out and wounds are healed behind the closed window here, not by running
    const restore = pauseModes(bot, ['self_preservation']);
    const struck = new Set();
    let kills = 0, why = '', where = 'with no spawner in sight', short = false, post = null;
    const tally = { seen: new Map(), left: new Map() };
    const onDead = (e) => { if (struck.delete(e.id)) { kills++; trace(bot, `killed a ${e.name} at ${at(e.position)}`); } };
    bot._fill_last = /^netherrack$|_planks$/;
    bot.on('entityDead', onDead);
    const waited = declareWait(bot, 'blazes to come to the post', seconds * 1000);
    try {
        await sealIn(bot, 3000);
        where = spawner ? `at the spawner at ${at(spawner)}` : 'from a closed cell';
        const over = await fromCell(bot, { end, want: rods, gained, struck, spawner, post_at, tally });
        why = over.why;
        post = over.post;
        if (spawner && over.short > 14) { where = `on the way to the spawner at ${at(spawner)}, ${Math.round(over.short)} blocks short of it`; short = true; }
        if (gained() >= rods) why = 'done';
        if (!bot.interrupt_code) await sealIn(bot);
    } finally {
        bot._fill_last = null;
        restore();
        waited();
        bot.removeListener('entityDead', onDead);
        bot.clearControlStates();
    }
    const minutes = (Date.now() - began) / 60000;
    // (r4, 4.8) the crimson forest noted is named after the hunt only with an open walk to it
    const crimson = gained() >= rods && mealsShort(bot) ? bot.nether_search?.places?.crimson_forest : null;
    const crimson_open = !!crimson && !bot.interrupt_code && !!await wayTo(bot, [{ position: crimson }], 3, false, 1500);
    const next = gained() >= rods ? `Enough rods. ${onward(bot, crimson_open)}` : adviceAfter(bot, why) ?? (/time is up/.test(why) ? 'Call it again to go on from here.'
        : /could not close/.test(why) ? `${mobs(bot, ['blaze'], 32).length} blazes are within 32 blocks and the cell is ${isSheltered(bot) ? 'shut now: call it again' : 'OPEN: get down into solid rock and close it there, then call it again'}.`
        : short ? shortLine(bot, { spawner, post, came, nearer: off_before - spawnerOff(bot, spawner) })
        : spawner ? 'Nothing comes here now: another spawner of the fortress, if there is one, is better than waiting.'
            : 'No spawner is in sight from here: go along the fortress until one is (they stand on a platform with a fence round it), then call it again there. A crowd of blazes is no hindrance.');
    // (r4) ten minutes at one spawner and not a rod: said, with what else to do there
    if (spawner && !short && count(bot, ROD) === 0) bot.spawner_ms = (bot.spawner_ms ?? 0) + Date.now() - began; else if (count(bot, ROD) > 0) bot.spawner_ms = 0;
    const stale = (bot.spawner_ms ?? 0) >= SPAWNER_STAY_MS ? ` TEN MINUTES at this spawner and no rod: this cell does not do. Another place at the same spawner: above it, not beside (the blazes come out over the platform), by a closed tunnel, then this job again.` : '';
    log(bot, `Blaze hunt ${where} over (${why}): ${gained()} rods gained from ${kills} blazes killed in ${minutes.toFixed(1)} min, ${count(bot, ROD)} rods in all.${rodLine(kills, tally, gained())}${boxLine(bot, spawner, tally)} Health ${health.toFixed(0)} to ${bot.health.toFixed(0)}, ${isSheltered(bot) ? 'sealed in' : 'NOT sealed in'} at ${at(bot.entity.position)}. ${next}${stale}${wayOffNote(bot)}${gained() > 0 || /^(done|time is up|interrupted)$/.test(why) ? (bot.blaze_same = null, '') : sameTwice(bot, why)}`);
    return gained() >= rods;
}

// ---- endermen ----

export async function huntEndermen(bot, pearls=4, seconds=300, bank=false) {
    /**
     * Hunt endermen for ender pearls. Call it in the warped forest, down among them: it goes from one to the next by itself, within 48 blocks and 16 up or down, and on through the forest by itself when nobody is left to be seen. One that stands alone is fought with the sword, the shield up when its blow is due, at 18 health or more, with no other one angry, and only where the ground lets the bot dig straight down: there it goes, closed in, as soon as a second one turns on it. Anywhere else, for two or more close together, and with health or food short, it is a stand they cannot get into (a roof of nine two blocks up, a slit at head height), left as soon as nobody more can come. Heals closed in between. About half the endermen drop a pearl. Takes a sword, a shield, 3 meals and 24 blocks (better 128: a stand takes up to 18, and they stay there). A shield stops about 42 of their blows, enough for six or seven of them: with iron ingots on you (3 for a hunt of 14 pearls) it makes the next one by itself, of stems of the forest, before the old one breaks. Without a good one it fights from a stand or a closed cell. Two meals are kept for the way on; begun with no more than that and 16 health it goes from stands alone. Ends sealed in.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} pearls, how many more pearls to get. Defaults to 4. Stops by itself at 14 in all, with eyes and known chests counted.
     * @param {number} seconds, the time limit. Defaults to 300.
     * @param {boolean} bank, put pearls and rods in a chest after every few. Defaults to false: they stay on you, and no chest is needed.
     * @returns {Promise<boolean>} true if that many pearls were gained, or no more are needed.
     * @example
     * await skills.huntEndermen(bot, 6);
     **/
    const need = huntFor(bot, 'pearls', pearls);
    if (need.line) log(bot, need.line);
    if (need.want === 0) return true;
    pearls = need.want;
    if (!mobs(bot, ['enderman'], 64).length && !forestGround(bot, bot.entity.position).length) {
        log(bot, 'No enderman within 64 blocks. In the Nether they are in warped forests: find one first.');
        return false;
    }
    // (r4) the pickaxes before anything is dug, so that a hunt that is refused costs no use: given 118 times with 124 uses, each call opened its
    // cell and the pickaxe went down to nothing
    if (pickaxesShort(bot, HUNT_USES)) {
        await pickaxeForHunt(bot);
        const worn = pickaxesShort(bot, HUNT_USES);
        if (worn) { log(bot, `Not hunting endermen yet: ${worn}.${bot.pick_why ? ` Why none was made: ${bot.pick_why}.` : ''}`); return false; }
    }
    // begun with hardly any food it is a hunt from stands alone, and only in good health: nothing gets at the bot there
    const hungry = mealsOf(bot) <= HOME_MEALS;
    if (fillerCount(bot) < HUNT_BLOCKS && rockAbout(bot)) await fetchBlocks(bot);
    const lack = lacking(bot, { blocks: 24, food: hungry && bot.health >= HUNGRY_HEALTH ? 0 : 3 });
    if (lack) { log(bot, `Not hunting endermen yet: ${lack}.${hungry ? ` ${FOR_FOOD} Or begin with 16 health or more, then it goes from a stand alone.` : ''}`); return false; }
    const began = Date.now(), end = began + seconds * 1000, before = count(bot, 'ender_pearl'), health = bot.health;
    const tally = { kills: 0, banked: 0, lost: 0, bank, ways: {} };
    let home = bot.entity.position.clone(), moves = 0, rounds = 0;
    const got = () => count(bot, 'ender_pearl') + tally.banked - before;
    let why = '';
    if (armourPoints(bot) < 11) log(bot, THIN);
    // the rods of a fortress first: they are not carried into the next fight
    await bankSome(bot, tally, 3);
    // where a stand has just stood for nothing, and who could not be fought: also for the next call, for as long as it holds
    bot.hunt_clock = { spent: {}, on: 'looking for one', since: Date.now() };
    const memo = bot.enderman_memo ??= { quiet: [], given_up: new Map() };
    // what a hunt that was cut short has left lying
    await inPeace(bot, 'what lies about', 30000, [], () => fetchLoose(bot, home));
    for (let misses = 0, first = true; misses < 3 && !bot.interrupt_code && got() < pearls && (first || end - Date.now() > 20000); first = false) {
        memo.quiet = memo.quiet.filter(q => q.until > Date.now());
        // begun down there, or driven down
        if (waitsAbove(bot)) await angryFromCell(bot, tally, memo);
        if (waitsAbove(bot)) { why = 'an enderman above is still angry'; break; }
        const kills = tally.kills, before_way = { at: Date.now(), pearls: got(), health: bot.health, meals: mealsOf(bot) };
        phase(bot, 'looking for one');
        // no walk to anybody while hurt, and out of the cell again when that is done: nothing is to be seen or walked to from in there
        if (bot.health < 14 && !angryNear(bot, 20) && !await healUp(bot, end, tally) && bot.health < 14) { why = unhealed(bot); break; }
        // (r4) before the cell is opened: none could be made, so home while one still digs. The hunt digs little, see HUNT_USES
        if (!anyAngry(bot, 32) && pickaxesShort(bot, HUNT_USES)) {
            guard(bot, false);
            await pickaxeForHunt(bot);
            if (pickaxesShort(bot, HUNT_USES)) { why = `${pickaxesShort(bot, HUNT_USES)}${bot.pick_why ? `. Why none was made: ${bot.pick_why}` : ''}`; break; }
        }
        if (!angryNear(bot, 20)) await betweenFights(bot, () => openUp(bot));
        if (hungry && bot.health < HUNGRY_HEALTH && !angryNear(bot, 20)) { why = `only ${mealsOf(bot)} meals left, and ${bot.health.toFixed(0)} health`; break; }
        if (!angryNear(bot, 20)) await renewShield(bot, memo);
        if (!anyAngry(bot, 32)) { guard(bot, false); await inPeace(bot, 'a new pickaxe', 20000, [], () => freshPickaxe(bot, { shut: isSheltered(bot) })); }
        if (fillerCount(bot) < LOW_BLOCKS && !anyAngry(bot, 32) && !(memo.no_rock > Date.now())) { await fetchBlocks(bot); if (fillerCount(bot) < LOW_BLOCKS) memo.no_rock = Date.now() + 60000; }
        const state = await whatIsAbout(bot, home, memo), way = wayToHunt({ ...state, hungry });
        if (!hungry && !state.angry && state.meals <= HOME_MEALS) { why = `only ${state.meals} meals left, kept for the way on`; break; }
        if (way !== 'sword') guard(bot, false);
        if (way === 'none') {
            // they come up again all the time, but not at once
            why = state.blocks < 12 ? `only ${state.blocks} blocks left` : !state.about ? 'no enderman to be seen on the forest ground about here' : 'no enderman here that a stand draws or that can be fought alone on firm ground';
            if (state.blocks < 12) break;
            // nobody left in this round: on from here, when there is one to walk to. Not without end, it is to stay in its forest
            if (moves < MOVES && home.distanceTo(bot.entity.position) > 12) {
                const from_here = bot.entity.position.clone();
                if ((await whatIsAbout(bot, from_here, memo)).single) { home = from_here; moves++; trace(bot, `on from ${at(home)}`); continue; }
            }
            if (rounds++ < 20 && await betweenFights(bot, () => lookRound(bot, home, memo))) continue;
            // all of this round has been looked at: the next one is about where the bot is now
            if (moves < MOVES) {
                const elsewhere = home.distanceTo(bot.entity.position) > 20;
                home = bot.entity.position.clone(); moves++; trace(bot, `on from ${at(home)}`);
                if (elsewhere || await betweenFights(bot, () => lookRound(bot, home, memo, true))) continue;
            }
            misses++;
            await sleep(2500);
            continue;
        }
        if (way === 'stand') {
            const stand = await huntFromStand(bot, { prey: 'enderman', item: 'ender_pearl', want: pearls - got(), seconds: (end - Date.now()) / 1000, lure: provoke, home, quiet: memo.quiet, stands: 1 });
            tally.kills += stand.kills;
            why = stand.why;
            if (stand.why === 'none that can be walked to') for (const e of mobs(bot, ['enderman'], 64)) memo.quiet.push({ at: e.position.clone(), r: ROUND, until: Date.now() + 20000 });
            // its own spot only: the others about can be had from another one, or in the open. All of it where there is no room for one
            else if (stand.why !== 'one got angry on the way') memo.quiet.push({ at: cellOf(bot), r: /^no place/.test(stand.why) ? ROUND : OWN_SPOT, until: Date.now() + 120000 });
            trace(bot, `stand over: ${why}, ${stand.gained} pearls from ${stand.kills}, at ${at(bot.entity.position)}`);
            if (bot.interrupt_code || /hurt|fire|gold/.test(why)) break;
            await inPeace(bot, 'what lies about', 30000, [], () => fetchLoose(bot, home));
        } else {
            why = await inPeace(bot, 'the next enderman', end - Date.now(), [], () => oneAlone(bot, { end, tally, memo, next: state.next }));
            if (/hurt|fire|gold/.test(why)) break;
            if (why === 'from a cell') {
                if (bot.under_ground !== undefined && !angryNear(bot, 20)) await betweenFights(bot, () => openUp(bot));
                if (waitsAbove(bot)) { why = 'an enderman above is still angry'; break; }
                await inPeace(bot, 'what lies about', 30000, [], () => fetchLoose(bot, home));
            }
        }
        const sum = tally.ways[why === 'from a cell' ? 'cell' : way] ??= { kills: 0, pearls: 0, seconds: 0, lost: 0, meals: 0 };
        sum.kills += tally.kills - kills; sum.pearls += got() - before_way.pearls; sum.seconds += Math.round((Date.now() - before_way.at) / 1000);
        sum.lost += Math.max(0, Math.round(before_way.health - bot.health)); sum.meals += before_way.meals - mealsOf(bot);
        trace(bot, `ways so far: ${JSON.stringify(tally.ways)}; seconds: ${timeSpent(bot)}`);
        await bankSome(bot, tally, 1);
        if (tally.kills > kills) rounds = 0;
        misses = tally.kills > kills ? 0 : misses + (way === 'stand' ? 0.5 : 0.25);
    }
    // the reason that holds now, not what the last round came to
    if (got() >= pearls) why = 'done';
    else if (bot.interrupt_code) why = 'interrupted';
    else if (!/hurt|fire|gold|meals|blocks left|still angry|pickaxes are nearly/.test(why)) why = Date.now() > end - 21000 ? 'time is up' : /^no enderman/.test(why) ? why : 'no other enderman here that can be got at';
    if (!bot.interrupt_code) await inPeace(bot, 'health to come back', 45000, ['self_preservation'], async () => { await sealIn(bot); if (bot.health < 16) await recover(bot, 16, Date.now() + 40000); });
    trace(bot, `hunt over (${why}), seconds: ${timeSpent(bot)}`);
    bot.hunt_clock = null;
    const lying = dropsOf(bot, 'ender_pearl', bot.entity.position, 24).filter(e => aware(bot, e));
    log(bot, `Enderman hunt over (${why || 'interrupted'}): ${got()} pearls from ${tally.kills} endermen in ${((Date.now() - began) / 60000).toFixed(1)} min, ${count(bot, 'ender_pearl')} carried${tally.chest ? `, ${tally.banked}${tally.rods ? ` and ${tally.rods} blaze rods` : ''} put in the chest at ${tally.chest}: take them out before you leave for good` : ''}.`
        + `${lying.length ? ` Not fetched: ${lying.length} pearls at ${lying.map(e => at(e.position)).join(', ')}.` : ''}${shieldLine(bot)}${swordLine(bot)}`
        + ` Health ${health.toFixed(0)} to ${bot.health.toFixed(0)}. ${isSheltered(bot) ? 'Sealed in' : 'NOT sealed in'} at ${at(bot.entity.position)}. ${waitsAbove(bot) ? `${ABOVE} ` : ''}${got() >= pearls ? `Enough pearls.${homeLine(bot)}` : waitsAbove(bot) ? '' : adviceAfter(bot, why) ?? (/time is up/.test(why) && got() > 0 ? 'Call it again to go on.' : nextGroup(bot))}`);
    return got() >= pearls;
}

// how endermen are hunted: from a stand where there is level ground, or only one by one in the open
// way: 'both': a single one with the sword, where the bot can go straight down when a second one comes, else a stand. 'stand' and
// 'sword' for only the one of them: stands alone took twice as long for a kill in a real forest, and 57 blocks each.
// barren: a stand to which nobody comes, with no others known.
// quiet: one with nobody left who may come, while others are about
export const ENDERMAN_WAY = { way: process.env.ENDERMAN_WAY ?? 'both', barren: 60000, quiet: 6000, alone: 12000 };
const OWN_SPOT = 4, ROUND = 14; // blocks about a stand that drew nobody that are closed for the next, and that count as tried
const HOME_MEALS = 2; // not fought for: food for the way on
const HUNGRY_HEALTH = 16; // a hunt with no more food than that begins with this much health, from stands
const MOVES = 6; // how often it goes on to another part of the forest by itself
const START_HEALTH = 18; // of 23 fights by hand all that began at 18 or more but one were won, and half of those below 17

function mealsOf(bot) {
    const foods = bot.registry.foodsByName ?? {};
    return bot.inventory.items().filter(i => foods[i.name] && !BAD_FOOD.test(i.name)).reduce((n, i) => n + i.count, 0);
}

/** What the choice between the two ways hangs on. crowd: how many could come at once, where the next to fight stands. */
/** Ground of the warped forest that the bot has seen, 12 blocks off or more, with room to stand on it: the places to go on to. */
function forestGround(bot, home) {
    const id = bot.registry.blocksByName.warped_nylium?.id, me = bot.entity.position;
    if (id === undefined) return [];
    return findSeenBlocks(bot, { matching: id, maxDistance: 64, count: 8000 })
        .filter(p => p.distanceTo(me) >= 12 && nearHome(home, me, p) && !solid(bot, up(p)) && !solid(bot, up(p, 2)) && !solid(bot, up(p, 3)))
        .map(p => up(p));
}
/**
 * Goes on through the forest to where it has not been, looking about, and stops as soon as one shows that it did not know of
 * or that can be looked at from there. False when there is nowhere left to go to in this round. far: all of it has been walked,
 * so to its far end, where more of the forest comes into view.
 */
async function lookRound(bot, home, memo, far = false) {
    const been = memo.been ??= [], free = (e) => nearHome(home, bot.entity.position, e.position) && !(memo.given_up.get(e.id) > Date.now()) && !isQuiet(memo, e);
    been.push({ at: bot.entity.position.clone(), until: Date.now() + 180000 });
    while (been.length > 40 || been[0].until < Date.now()) been.shift();
    const me = bot.entity.position, new_there = (p) => Math.min(32, ...been.map(b => b.at.distanceTo(p)));
    const picks = [];
    for (const p of forestGround(bot, home).map(p => ({ p, worth: new_there(p) + (far ? 0.5 : -0.3) * p.distanceTo(me) })).filter(o => far || new_there(o.p) >= 12).sort((a, b) => b.worth - a.worth)) {
        if (picks.length >= 8) break;
        if (picks.every(q => q.position.distanceTo(p.p) > 6)) picks.push({ position: p.p.offset(0.5, 0, 0.5) });
    }
    const way = await wayTo(bot, picks, 2) ?? await wayTo(bot, picks, 2, true);
    if (!way) return false;
    // (one that could be looked at from here already was no reason to stay)
    const before = new Set(mobs(bot, ['enderman'], 80).map(e => e.id)), could = new Set(mobs(bot, ['enderman'], 28).filter(e => canDraw(bot, e)).map(e => e.id));
    let looked = 0, found = null;
    await walkWay(bot, way.e.position, 2, way.rough, 5000 + 450 * way.steps, () => {
        if (Date.now() - looked < 300) return !found;
        looked = Date.now();
        found = mobs(bot, ['enderman'], 80).find(e => free(e) && (!before.has(e.id) || (!could.has(e.id) && canDraw(bot, e))));
        return !found && !angryNear(bot);
    });
    trace(bot, `looked round: ${way.steps} steps${way.rough ? ', rough' : ''}, ${found ? `one at ${at(found.position)}, ${found.position.distanceTo(bot.entity.position).toFixed(0)} blocks off` : 'nobody'}, I am at ${at(bot.entity.position)}`);
    return true;
}
const isQuiet = (memo, e) => memo.quiet.some(q => q.at.distanceTo(e.position) < (q.r ?? ROUND));
async function whatIsAbout(bot, home, memo) {
    const all = mobs(bot, ['enderman'], 64).filter(e => nearHome(home, bot.entity.position, e.position));
    const angry = angryOnes(bot, 20), next = angry.length ? null : await betweenFights(bot, () => toFight(bot, home, memo));
    return {
        about: all.length, next, single: !!next, angry: angry.length, health: bot.health, meals: mealsOf(bot), blocks: fillerCount(bot), shield: shieldForFight(bot),
        crowd: next ? all.filter(e => e.position.distanceTo(next.e.position) < 8).length : 0,
        // somebody no stand has stood by yet, and who has not been given up on: 23 stands in three real forests stood for nobody, 263 s
        drawn: all.some(e => !(memo.given_up.get(e.id) > Date.now()) && !isQuiet(memo, e)),
        // and a stand near the next one has drawn nobody
        stood: !!next && memo.quiet.some(q => q.at.distanceTo(next.e.position) < ROUND),
    };
}

/**
 * Which way next: 'sword', one of them in the open, 'stand', or 'none'. In a real forest one or two are near at a time, and to have
 * one come takes less time than to wait for them; a stand costs no health and so no food. So it is for two or more that could come
 * at once, and for when health, food or the shield is short.
 */
export function wayToHunt({ about, single, crowd, angry, meals, blocks, drawn, stood = false, hungry = false, shield = true }) {
    if (angry) return 'sword'; // it is coming: fought or shut out, there is no time to build
    const stand = drawn && blocks >= 24 && ENDERMAN_WAY.way !== 'sword', sword = single && about > 0 && meals > HOME_MEALS && blocks >= 12 && ENDERMAN_WAY.way !== 'stand';
    if (stand && (!sword || hungry || !shield || (crowd > 1 && !stood) || meals <= HOME_MEALS + 1)) return 'stand';
    return sword ? 'sword' : 'none';
}

/** The endermen near that are after somebody, but for those that were waited for and did not come. */
// (one given up on for not coming counts again when it is near and has a line to the bot after all: in a real forest
// 12 and 8 health were lost to such a one, on walks with the back to it)
const angryOnes = (bot, range) => mobs(bot, ['enderman'], range).filter(e => isAngry(e) && (!(bot.enderman_memo?.given_up.get(e.id) > Date.now())
    || (e.position.distanceTo(bot.entity.position) < 8 && Math.abs(e.position.y - bot.entity.position.y) < 3 && clearLine(bot, eyeOf(bot), e.position.offset(0, 1.3, 0)))));
/** An enderman near that is after somebody. */
const angryNear = (bot, range = 14) => angryOnes(bot, range).length > 0;

/** What a walk to an enderman may do. rough: along drops too, and with a little digging and building; never beside lava. */
function hunterMoves(bot, rough) {
    const mv = new pf.Movements(bot);
    let known = new Map();
    const look = (x, y, z) => {
        const key = `${x},${y},${z}`;
        if (!known.has(key)) known.set(key, bot.blockAt(new Vec3(x, y, z), false));
        return known.get(key);
    };
    look.reset = () => { known = new Map(); };
    if (rough) mv.digCost = mv.placeCost = 2;
    else { mv.canDig = false; mv.allow1by1towers = false; mv.scafoldingBlocks = []; }
    return guardMovements(mv, look, { ledges: rough, escape: !rough });
}

/** The one of these that is the shortest way off, and how: { e, steps, rough }, or null when no way is found that is worth going. */
export async function wayTo(bot, ones, near, rough = false, ms = 900) {
    if (!ones.length) return null;
    try {
        const goals = ones.map(e => { const { x, y, z } = e.position.floored(); return new pf.goals.GoalNear(x, y, z, near); });
        for (const { result } of bot.pathfinder.getPathFromTo(hunterMoves(bot, rough), bot.entity.position, goals.length > 1 ? new pf.goals.GoalCompositeAny(goals) : goals[0], { timeout: ms })) {
            if (result.status === 'success') {
                const end = result.path.at(-1) ?? bot.entity.position, work = result.path.reduce((n, move) => n + (move.toBreak?.length ?? 0) + (move.toPlace?.length ?? 0), 0);
                if (result.path.length > 90 || work > 14) return null; // (the shortest: the others are further)
                const off = (e) => Math.hypot(e.position.x - end.x, e.position.y - end.y, e.position.z - end.z);
                return { e: [...ones].sort((a, b) => off(a) - off(b))[0], steps: result.path.length, rough, end: new Vec3(end.x, end.y, end.z) };
            }
            if (result.status !== 'partial' || bot.interrupt_code) return null;
            await sleep(0);
        }
    } catch (err) { /* none found */ }
    return null;
}

// Every blow a shield stops wears it by the damage and one: 8 of its 336 uses for an enderman's on normal. That is 42 blows, six
// or seven fights. In a fight it went unnoticed, and three blows came through in 2.5 s
const SHIELD_USES = 336, ONE_FIGHT = 64, KEPT_USES = 160; // kept: about half a shield, for the way after the hunt
const shieldOn = (bot) => { const item = bot.inventory.slots?.[45]; return /shield/.test(item?.name ?? '') ? item : null; };
const spareShields = (bot) => bot.inventory.items().filter(i => i.name === 'shield').sort((a, b) => usesLeft(b) - usesLeft(a));
const usesLeft = (shield) => shield ? (shield.maxDurability ?? SHIELD_USES) - (shield.durabilityUsed ?? 0) : 0;
/** Whether a fight in the open can be had: a shield on that lasts through it, and enough left over after it. Iron counts as the shield it will be. */
export function shieldForFight(bot) {
    const all = [shieldOn(bot), ...spareShields(bot)].reduce((n, s) => n + usesLeft(s), 0) + SHIELD_USES * count(bot, 'iron_ingot');
    return usesLeft(shieldOn(bot)) >= ONE_FIGHT && all - ONE_FIGHT >= KEPT_USES;
}
/** Puts on the best shield that is carried. Returns whether there is one on after it. */
async function bestShieldOn(bot) {
    const best = spareShields(bot)[0], on = shieldOn(bot);
    if (best && usesLeft(best) > usesLeft(on)) await within(3000, async () => {
        // the worn one off first: the client takes two shields for one stack, so after a swap it went on seeing the worn one
        // there, and swapped again before the next fight
        if (on) {
            const free = bot.inventory.firstEmptySlotRange(9, 45);
            await (free === null ? bot.tossStack(on) : bot.moveSlotItem(45, free));
        }
        await bot.equip(best, 'off-hand');
    });
    return !!shieldOn(bot);
}
const isLog = (name) => /_(log|stem)$/.test(name) && !/mushroom/.test(name);
const planksOf = (log_name) => log_name.replace(/^stripped_/, '').replace(/_(log|stem)$/, '_planks');
/**
 * What a shield still needs of wood: six planks of one kind (its recipe is not found for a mixture), and four more of any for a
 * crafting table when none is carried. have: { name: count } of the pack.
 * @returns {{ done: boolean, saw: string|null, stems: number }} saw: the log to make planks of next. stems: how many of `stem` to fetch first.
 */
export function shieldWood(have, stem = 'warped_stem') {
    const need = have.crafting_table ? 6 : 10;
    const step = (bag) => {
        const planks = Object.keys(bag).filter(name => /_planks$/.test(name)), all = planks.reduce((n, name) => n + bag[name], 0);
        const logs = Object.keys(bag).filter(name => isLog(name) && bag[name] > 0);
        if (planks.some(name => bag[name] >= 6)) return all >= need ? { done: true, saw: null } : { done: false, saw: logs[0] ?? null };
        const saw = logs.filter(name => (bag[planksOf(name)] ?? 0) + 4 * bag[name] >= 6).sort((a, b) => (bag[planksOf(b)] ?? 0) - (bag[planksOf(a)] ?? 0))[0] ?? null;
        return { done: false, saw };
    };
    const enough = (bag) => {
        bag = { ...bag };
        for (;;) {
            const { done, saw } = step(bag);
            if (done || !saw) return done;
            bag[saw]--; bag[planksOf(saw)] = (bag[planksOf(saw)] ?? 0) + 4;
        }
    };
    let stems = 0;
    while (stems < 3 && !enough({ ...have, [stem]: (have[stem] ?? 0) + stems })) stems++;
    return { ...step(have), stems };
}
/** Also one that was given up on: it is still after the bot, and comes when the bot cuts wood with its back to it. */
const anyAngry = (bot, range) => mobs(bot, ['enderman'], range).some(isAngry);
// (r4) pickaxe uses under which a hunt is not begun or gone on with. Far fewer than the 150 of a blaze cell or a long tunnel: a kill by the sword
// digs nothing, and a way down from two angry ones and up again is some eight uses. Forty are five of those, and it is the number at which
// a new stone pickaxe is made anyway (PICK_LOW in digging.js). With the 150 a scene with one new stone pickaxe (131) never hunted at all
export const HUNT_USES = 40;
// (r4) at the spawner the cell is all the digging there is: a window opened and shut. One sat sealed in under its spawner with 131 uses and 15 blazes
// outside, the job ended for want of 150, and its own programs then got one kill and no rod in twelve minutes
export const CELL_USES = 30, AT_SPAWNER = 16;
// (r4, 29 Dec) the one number of blocks for the fight in the cell: with fewer it takes brick from beside it, and with none to be had it stays in
// its cell and goes on through the window. And the uses a window still takes: at the spawner the job begins with these, where it
// asked for 30 and said "MAKE STONE PICKAXES FIRST" 356 times to one that had nothing to make them of
export const FIGHT_BLOCKS = 12, WINDOW_USES = 4;
// (r4) In a fortress with no spawner seen the blaze job looks for it itself. One was told "go along the fortress", stayed 23 minutes where it had
// seen one blaze pass, and the spawner was 90 blocks the other way
export const SPAWNER_SEARCH_S = 480, ARM_APART = 12, LOW_ON_WAY = 40, SPAWNER_STAY_MS = 600000;
/**
 * Where to go next: to blazes that hover in a place or are several together, else to the nearest floor of the fortress that was seen and is not
 * near anywhere it has been, on as it was going before back. Seen things only.
 * @param {{me: Vec3, floors: Vec3[], walked: Vec3[], heading: number[]|null, hints: Vec3[]}} seen
 * @returns {{to: Vec3, hint: boolean}|null} null when every floor in sight was walked
 */
export function nextInFortress({ me, floors, walked, heading = null, hints = [] }) {
    const fresh = (cell) => !walked.some(old => old.distanceTo(cell) < ARM_APART);
    const hint = hints.filter(fresh).sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0];
    if (hint) return { to: hint, hint: true };
    // back the way it came counts as half as far again: an arm is walked to its end before the other one
    const cost = (cell) => cell.distanceTo(me) * (heading && (cell.x - me.x) * heading[0] + (cell.z - me.z) * heading[1] < 0 ? 1.5 : 1);
    const to = floors.filter(cell => fresh(cell) && cell.distanceTo(me) >= ARM_APART / 2).sort((a, b) => cost(a) - cost(b))[0];
    return to ? { to, hint: false } : null;
}
/** Blazes that are a hint: two or more within 8 blocks of each other, or one that was within 3 blocks of where it is five seconds ago and more. One that passes is none. */
export function blazeHints(blazes, seen, now = Date.now()) {
    const hints = [];
    for (const blaze of blazes) {
        const old = seen.get(blaze.id);
        if (!old || old.at.distanceTo(blaze.position) > 3) seen.set(blaze.id, { at: blaze.position.clone(), when: now });
        const stays = now - seen.get(blaze.id).when >= 5000, many = blazes.some(other => other !== blaze && other.position.distanceTo(blaze.position) < 8);
        if (stays || many) hints.push(blaze.position.floored());
    }
    return hints;
}
/** Brick out of the wall beside it, a few seconds at a time, when the blocks run low on the way. */
export const brickFromWallHere = (shut_in) => !shut_in;
/** (r4 swarm) The blocks the bot stands on and in: its floor, and all that touches its two cells, with the corners. Never taken as blocks. */
export function ownCells(cell) {
    const own = [];
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 2; dy++) own.push(cell.offset(dx, dy, dz));
    return own;
}
async function brickFromWall(bot, secs = 10) {
    if (fillerCount(bot) >= LOW_ON_WAY || mobs(bot, ['wither_skeleton', 'blaze', 'magma_cube'], 8).length) return;
    // (r4 swarm) never out of its own floor or tunnel: shut in, the nearest brick is the wall it laid (lane A dug 34 bricks back out of its own
    // tunnel). Then nothing is taken here: the cell at the spawner has brickBeside, and anywhere else the job names the blocks it lacks
    if (!brickFromWallHere(isSheltered(bot))) return;
    const had = fillerCount(bot), rock = bot.registry.blocksByName.netherrack?.id;
    // netherrack where some is seen: it breaks five times as fast as brick
    const type = rock !== undefined && findSeenBlocks(bot, { matching: rock, maxDistance: 16, count: 1 }).length ? 'netherrack' : 'nether_bricks';
    // and in the open, on a floor or in an open tunnel of its own: not the block under its feet nor any that touches where it stands
    const own = ownCells(cellOf(bot));
    try { await collectBlock(bot, type, LOW_ON_WAY + 8 - had, own, secs); } catch (err) { /* none in reach */ }
    // netherrack in sight may lie across a drop: then the brick at hand after all
    if (type === 'netherrack' && fillerCount(bot) <= had && !bot.interrupt_code) { try { await collectBlock(bot, 'nether_bricks', LOW_ON_WAY + 8 - had, own, secs); } catch (err) { /* none in reach */ } }
    trace(bot, `bricks on the way: ${had} to ${fillerCount(bot)}`);
}
export const HUNTED_WAIT_MS = 20000;
/**
 * Walks the fortress until a spawner is seen or the time is up, and goes on from where it was at the next call (bot.fortress_walk).
 * On foot first, which costs no pickaxe. Closed only while something hunts it: a wither skeleton within 10 blocks is waited out shut in for
 * HUNTED_WAIT_MS, then left by a closed tunnel towards where the search goes on. From a cell that is shut it opens the side first, or tunnels.
 * A place counts as walked only when the bot got some blocks on towards it, or tried from an open place.
 * @param {object} io - what it does in the world, see fortressIo: the test plays it on a made-up floor.
 * @returns {Promise<{found: Vec3|null, done?: boolean, far?: Vec3|null}>} done: nothing in sight is left to walk to; far: the farthest floor seen then.
 */
export async function walkFortress(bot, end, io) {
    const walk = bot.fortress_walk ??= { walked: [], heading: null, blazes: new Map(), legs: 0 };
    walk.start ??= io.me();
    const farthest = (floors, me) => floors.slice().sort((x, y) => y.distanceTo(me) - x.distanceTo(me))[0] ?? null;
    let said = io.now(), hunted_since = null;
    while (io.now() < end && !bot.interrupt_code) {
        const found = io.spawner();
        if (found) return { found };
        const me = io.me();
        if (!walk.walked.some(old => old.distanceTo(me) < ARM_APART / 2)) walk.walked.push(me);
        if (io.now() - said >= 60000) { said = io.now(); io.say(`Looking for the spawner: at ${at(me)}, ${walk.walked.length} places of the fortress walked, ${walk.legs} legs.`); }
        // a blaze that near: the spawner is near, and the job goes on from a closed cell
        if (io.stop?.()) break;
        const floors = io.floors();
        const next = nextInFortress({ me, floors, walked: walk.walked, heading: walk.heading, hints: blazeHints(io.blazes(), walk.blazes, io.now()) });
        const got_on = (to) => {
            const now = io.me(), far = Math.hypot(now.x - me.x, now.z - me.z);
            if (far >= 3) { walk.heading = [(now.x - me.x) / far, (now.z - me.z) / far]; walk.fails = 0; return true; }
            // no way to it by tunnel either, three times: then it is left
            if (to && (walk.fails = (walk.fails ?? 0) + 1) >= 3) { walk.walked.push(to); walk.fails = 0; }
            return false;
        };
        const hunter = io.hunter();
        if (hunter) {
            hunted_since ??= io.now();
            if (io.now() - hunted_since < HUNTED_WAIT_MS) { await io.seal(); await io.sleep(2000); continue; }
            // it stays: away by a closed tunnel, towards where the search goes on, or straight away from it
            const off = Math.hypot(me.x - hunter.position.x, me.z - hunter.position.z) || 1;
            const to = next?.to ?? me.offset(Math.round(16 * (me.x - hunter.position.x) / off), 0, Math.round(16 * (me.z - hunter.position.z) / off));
            walk.legs++;
            await io.tunnel(to, 30);
            if (got_on(to)) hunted_since = null;
            continue;
        }
        hunted_since = null;
        if (io.hurt()) { if (!await io.heal()) break; continue; }
        await io.bricks();
        if (!next) {
            // nothing left, and hardly moved: the list was filled by ways that failed. Once more from an empty one, by tunnel along the longest floor seen
            const far = farthest(floors, me);
            if (walk.start.distanceTo(me) < ARM_APART && !walk.cleared && far && far.distanceTo(me) >= ARM_APART) {
                walk.cleared = true;
                walk.walked = [];
                walk.legs++;
                // (r4 swarm) on foot first along the floor that is seen; the tunnel only where the walk got nowhere
                if (!io.shut()) await io.walk(far);
                if (!got_on(null)) { await io.tunnel(far, 60); got_on(null); }
                continue;
            }
            return { found: io.spawner(), done: true, far };
        }
        walk.legs++;
        let shut = io.shut();
        if (shut) { await io.open(next.to); shut = io.shut(); }
        // the leg ends when it is shot at: the place is not booked for that, unless it was shot at on the way to it twice
        const cut = shut ? (await io.tunnel(next.to, 20), null) : await io.walk(next.to);
        if (cut) {
            if (/hurt|alight/.test(cut)) {
                const key = String(next.to), times = (walk.shot ??= new Map()).get(key) ?? 0;
                walk.shot.set(key, times + 1);
                if (times >= 1) walk.walked.push(next.to);
                await io.heal();
            }
            continue;
        }
        if (!got_on(shut ? next.to : null) && !shut) walk.walked.push(next.to); // tried from an open place: no way to it inside
    }
    return { found: io.spawner() };
}
/** What walkFortress does in the world. */
function fortressIo(bot, end) {
    const brick = bot.registry.blocksByName.nether_bricks?.id, open = (cell) => bot.blockAt(cell)?.boundingBox === 'empty';
    let cells = new Map(), mv = null;
    const look = (x, y, z) => { const key = `${x},${y},${z}`; if (!cells.has(key)) cells.set(key, bot.blockAt(new Vec3(x, y, z), false)); return cells.get(key); };
    look.reset = () => { cells = new Map(); };
    // (made at the first leg: a call that walks nowhere makes none)
    const moves = () => {
        if (mv) return mv;
        mv = new pf.Movements(bot);
        mv.canDig = false; mv.allow1by1towers = false; mv.scafoldingBlocks = [];
        // no jump over a gap, and no step into lava or beside it: a fortress is bridges and balconies over the lava sea. Drops are left to the
        // pathfinder, as on the other walks of a fortress (guardMovements, ledges)
        mv.allowParkour = false;
        guardMovements(mv, look, { ledges: true });
        return mv;
    };
    const blazeOff = () => Math.min(Infinity, ...mobs(bot, ['blaze'], 48).map(e => e.position.distanceTo(bot.entity.position)));
    return {
        now: () => Date.now(), sleep, me: () => bot.entity.position.floored(), say: (text) => log(bot, text),
        spawner: () => fortressSpawner(bot),
        stop: () => { const near = blazeOff() <= BLAZE_STOP && !burning(bot) && bot.health >= 14; if (near) trace(bot, `spawner search: a blaze ${Math.round(blazeOff())} blocks off, no further on foot`); return near; },
        floors: () => (brick === undefined ? [] : findSeenBlocks(bot, { matching: brick, maxDistance: 48, count: 3000 }).filter(cell => open(cell.offset(0, 1, 0)) && open(cell.offset(0, 2, 0))).map(cell => cell.offset(0, 1, 0))),
        blazes: () => mobs(bot, ['blaze'], 48),
        hunter: () => mobs(bot, ['wither_skeleton'], 10)[0] ?? null,
        hurt: () => bot.health < 14 || burning(bot),
        heal: async () => { await sealIn(bot, 3000); await sleep(2000); return await recover(bot, 16, Math.min(end, Date.now() + 20000)); },
        seal: () => sealIn(bot, 3000), shut: () => isSheltered(bot), open: () => openUp(bot), bricks: () => brickFromWall(bot),
        tunnel: async (to, secs) => { try { await tunnelTo(bot, to.x, to.y, to.z, secs); } catch (err) { /* said by the tunnel */ } },
        // returns why the leg was cut: hurt by 4 or more, alight, or a blaze that near. Else null
        // (blaze_stop: how near a blaze ends it; near: how near the goal it stops; until: what else ends it, as no cut)
        walk: async (to, { blaze_stop = BLAZE_STOP, near = 2, until = null } = {}) => {
            const was = bot.health;
            let cut = null;
            // (v5, B8) no leg is begun when it is cut already, and one that is cut ends at once
            if (bot.interrupt_code) return null;
            const watch = setInterval(() => { cut ??= legCut({ was, health: bot.health, burning: burning(bot), blaze_off: blazeOff(), blaze_stop }); if (cut || until?.() || bot.interrupt_code) bot.pathfinder.setGoal(null); }, 250);
            try { await untilCut(bot, within(20000, async () => { bot.pathfinder.setMovements(moves()); await bot.pathfinder.goto(new pf.goals.GoalNear(to.x, to.y, to.z, near)); })); } finally { clearInterval(watch); }
            bot.pathfinder.setGoal(null);
            if (cut) trace(bot, `spawner search: leg to ${at(to)} cut, ${cut}`);
            return cut;
        },
    };
}
/** (v5) Whether the bot is in a fortress: 12 bricks or more seen within 24 blocks. (v481plus: own_bricks is not in this build, so bricks it laid count too) */
function inFortress(bot) {
    const ids = ['nether_bricks', 'nether_brick_fence'].map(name => bot.registry.blocksByName[name]?.id).filter(id => id !== undefined);
    return findSeenBlocks(bot, { matching: ids, maxDistance: 24, count: 12 }).length >= 12;
}
/** (v5, item 24) What the tour of a fortress does in the world: the walk of fortressIo, on floors that were seen and are inside it. */
function tourIo(bot, end) {
    const io = fortressIo(bot, end), ids = Object.values(bot.registry.blocksByName).filter(b => isFloorName(b.name)).map(b => b.id);
    // (honest: a cell that was never seen is neither floor, wall nor roof)
    const known = (p) => (sight.isKnown(bot, p) ? bot.blockAt(p, false) : null), free = (p) => known(p)?.boundingBox === 'empty';
    return {
        ...io, stopped: () => !!bot.interrupt_code, open: () => untilCut(bot, openUp(bot)),
        // (v5, B8) none of these outlasts a cut: the cell, the sleep and the healing end with it
        sleep: (ms) => napUnlessCut(bot, ms), seal: () => untilCut(bot, sealIn(bot, 3000)),
        heal: async () => { if (await untilCut(bot, sealIn(bot, 3000)) === 'cut') return false; await napUnlessCut(bot, 2000); if (bot.interrupt_code) return false; const healed = await untilCut(bot, recover(bot, 16, Math.min(end, Date.now() + 20000))); return healed === true; },
        bricks: () => untilCut(bot, brickFromWall(bot)),
        // (inside ones; `any`: also the roofs and rims, for one that stands on the outer wall with nothing inside in sight)
        floors: (any = false, far_too = false) => findSeenBlocks(bot, { matching: ids, maxDistance: far_too ? END_FAR : SEEN_FAR, count: far_too ? 6000 : 3000 }).filter(c => free(c.offset(0, 1, 0)) && free(c.offset(0, 2, 0))).map(c => c.offset(0, 1, 0)).filter(c => any || insideCell(known, c)),
        // (the leg ends when a spawner comes in sight, and marks where it passes. No blaze ends it, however near: mend 16)
        walk: (to, mark) => io.walk(to, { blaze_stop: -1, near: 1, until: () => { mark(); return !!fortressSpawner(bot); } }),
        // (v5, key tour_ends) to an end of the fortress that was seen and not walked: in legs, on foot first, bridged and dug where there is no
        // way on foot. tour_ends "off": a tour ends when every floor near was walked, as it did
        ...((settings.tour_ends ?? 'on') !== 'off' ? { far: (to, mark) => bot.interrupt_code ? null : goLongWay(bot, to, { near: 3, ms: Math.min(END_MS, Math.max(1000, end - Date.now())), until: () => { mark(); return !!fortressSpawner(bot); } }) } : {}),
        // a foe within the sword's reach is struck in passing: no stop for it
        strike: async () => { const foe = bot.interrupt_code ? null : inReach(bot); if (foe) await strike(bot, foe); },
    };
}
/**
 * (r4, 29 Dec) Where a cell may wait for blazes: within CELL_NEAR blocks of the spawner, with no rock between the two but the cell's own walls.
 * One shut itself in 32 blocks short of a spawner it knew of and waited a minute for blazes, twice: at that distance a spawner makes none, and
 * none comes. A cell further off is for healing and for getting away, and the job goes on from it.
 */
export const CELL_NEAR = 10;
export function waitsAt(bot, spawner, cell = cellOf(bot)) {
    if (!spawner || cell.distanceTo(spawner) > CELL_NEAR) return false;
    // (a fence or a wall round the platform is no rock: it is seen through)
    const view = { blockAt: (p, ...more) => { const b = bot.blockAt(p, ...more); return b && /fence|wall$|bars|pane/.test(b.name) ? { ...b, boundingBox: 'empty' } : b; } };
    return clearLine(view, cell.offset(0.5, 1.62, 0.5), spawner.offset(0.5, 0.5, 0.5), [spawner, ...ownCells(cell)]);
}
/**
 * (r4, 29 Dec) To a spawner that is known, on foot and in the open, until a cell there may wait for blazes (io.near). First the walk of the
 * fortress, which digs nothing; where that gets nowhere, goTo's walk with its care for lava and drops. What ended the walks before ends these:
 * hurt by 4 or alight (healed shut in, and the second time the walk is over), a blaze at CELL_NEAR, a wither skeleton within 10, low health.
 * @param {object} io - see blazeIo: the test plays it.
 * @returns {Promise<{near: boolean, why: string, from: number, off: number}>} why: what ended it short of the spawner, '' when it is there;
 *   from and off: the blocks to the spawner before and after.
 */
export const WALK_LEGS = 16, GOT_ON = 2;
export async function toSpawner(bot, spawner, end, io) {
    const off = () => io.me().distanceTo(spawner), from = off(), ways = ['walk', 'careful'];
    let way = 0, shot = 0, why = '';
    for (let legs = 0; !why && !bot.interrupt_code && !io.near(); legs++) {
        if (io.now() >= end) { why = 'the time was up'; break; }
        if (legs >= WALK_LEGS) { why = `${WALK_LEGS} legs were walked`; break; }
        if (io.hurt()) { if (!await io.heal()) why = 'hurt, and not healed in a cell'; continue; }
        if (io.hunter()) { why = 'a wither skeleton within 10 blocks'; break; }
        if (io.shut()) { await io.open(); if (io.shut()) { why = 'the cell it stood in did not open'; break; } }
        const before = off();
        const cut = await io[ways[way]](spawner, { blaze_stop: CELL_NEAR, near: SPAWN_RANGE + 3, until: io.near });
        if (cut) {
            // shot at: healed shut in, and on. The second time the open way is over
            if (/hurt|alight/.test(cut)) { await io.heal(); if (++shot >= 2) why = `shot at twice on the way (${cut})`; } else why = cut;
            continue;
        }
        if (off() > before - GOT_ON && !io.near() && ++way >= ways.length) why = 'no way on foot was found';
    }
    return { near: io.near(), why, from, off: off() };
}
/** What toSpawner does in the world: the walk of the fortress, and goTo's. */
function blazeIo(bot, end, spawner) {
    const io = fortressIo(bot, end);
    return {
        ...io, near: () => waitsAt(bot, spawner),
        careful: async (to, { blaze_stop = BLAZE_STOP, near = 2, until = null } = {}) => {
            const was = bot.health, blazeOff = () => Math.min(Infinity, ...mobs(bot, ['blaze'], 48).map(e => e.position.distanceTo(bot.entity.position)));
            let cut = null;
            await walkWithCare(bot, to, near, 60000, () => { cut ??= legCut({ was, health: bot.health, burning: burning(bot), blaze_off: blazeOff(), blaze_stop }); return !cut && !until?.(); });
            if (cut) trace(bot, `to the spawner: the walk with care was cut, ${cut}`);
            return cut;
        },
    };
}
/** (r4) Whether food is asked for before the blazes. */
export const foodBeforeBlazes = (meals, in_fortress) => meals < 6 && !in_fortress;
/** (r4) What mends a refusal of the blaze job, as the one command to give. */
export function mendFor(lack) {
    if (/block/.test(lack)) return ' Mend it with one command: collectBlocks, type "netherrack", num 100, max_seconds 60, from solid rock beside you. Nether bricks only when no netherrack is in sight, and never out of the walls of your own tunnel or cell. Once: after that blocks are fetched again only when you have under 40.';
    if (/meal|food|eat/.test(lack)) return ' Mend it with one command: nether, job "hoglins" (or "find_crimson_forest" first when none is in sight).';
    if (/pickaxe/.test(lack)) return ' Mend it with one command: craftRecipe, recipe_name "stone_pickaxe" (3 cobblestone, cobbled deepslate or blackstone, 2 sticks, the table you carry).';
    return '';
}
/**
 * (r4) What the pickaxes still do for the way off from a spawner, said at the end of a hunt there: the cell is fought from with 30 uses, but the
 * way off is a closed tunnel at two uses a step, 30 blocks of it. '' with uses for that.
 */
export const WAY_OFF_USES = 60;
export function wayOffNote(bot) {
    const uses = pickUses(bot);
    if (!String(bot.game?.dimension ?? '').includes('nether') || uses >= WAY_OFF_USES) return '';
    return ` YOUR PICKAXES have ${uses} uses left, and a closed tunnel takes two a step: ${Math.floor(uses / 2)} steps, fewer than the 30 away from the spawner. Make a stone pickaxe before you leave this cell (craftRecipe "stone_pickaxe": 3 cobblestone, cobbled deepslate or blackstone, 2 sticks, the table you carry); nether brick is no stone for one. With nothing for it, go by the tunnel you came by, where nothing is dug.`;
}

/**
 * (r4) Why a leg of the walk through the fortress ends before it is there, or null: hurt by 4 or more since it began, alight, or a blaze within
 * BLAZE_STOP blocks. Nothing looked after the bot on that walk, and it went to where blazes are.
 */
export const BLAZE_STOP = 24;
export function legCut({ was, health, burning = false, blaze_off = Infinity, blaze_stop = BLAZE_STOP }) {
    if (burning) return 'alight';
    if (health <= was - 4) return `hurt, health ${Math.round(was)} to ${Math.round(health)}`;
    if (blaze_off <= blaze_stop) return `a blaze ${Math.round(blaze_off)} blocks off`;
    return null;
}

/** The pickaxe uses the blaze job asks for, by how far the spawner is: null when none is known. */
export const blazeUses = (off) => (off !== null && off <= AT_SPAWNER ? WINDOW_USES : USES_LOW);
const spawnerOff = (bot, spawner) => (spawner ? spawner.distanceTo(bot.entity.position) : null);
/**
 * (r4) A new pickaxe for a hunt that has too few uses left: where the bot stands, and when that does not do, shut in first and made in there.
 * It was told to the player as the thing to do, and the hunt did not do it itself: with the stones, the sticks and a table in the bag it was
 * turned away 301 times. Not with an angry one about.
 */
export async function pickaxeForHunt(bot) {
    if (anyAngry(bot, 32)) { bot.pick_why = 'an angry enderman is about'; return false; }
    const make = (shut) => { bot.pick_again = 0; return inPeace(bot, 'a new pickaxe', 20000, [], () => freshPickaxe(bot, { shut })); }; // the hunt's own try: the pause after one that failed is for the others
    const shut = isSheltered(bot);
    if (await make(shut)) return true;
    // a cell that was built in the open has no wall with rock behind it for the table, and no room for it inside: that was the line. Nobody is
    // after the bot, so out of the cell, and made beside it. The hunt opens it next anyway
    if (!shut || bot.interrupt_code || anyAngry(bot, 32)) return false;
    await betweenFights(bot, () => openUp(bot));
    if (isSheltered(bot) || bot.interrupt_code || anyAngry(bot, 32)) return false;
    return await make(false);
}
// (r4) blocks before the search for a fortress: under SEARCH_FROM it takes netherrack up to SEARCH_BLOCKS
export const SEARCH_FROM = 100, SEARCH_BLOCKS = 160;
// (r4) once: after that only under LOW_BLOCKS. Every search that began under 100 filled up to 160 again
export const blocksFirst = (what, blocks, stocked = false) => what === 'fortress' && blocks < (stocked ? LOW_BLOCKS : SEARCH_FROM);
const HUNT_BLOCKS = 64, LOW_BLOCKS = 40; // a stand takes up to 18: three of them to begin with, and two always in hand
/** Whether there is netherrack to be dug, and nobody near. (Nor a calm one: two blows came through on a bot that dug, before it had stopped.) */
function rockAbout(bot, name = 'netherrack') {
    const id = bot.registry.blocksByName[name]?.id;
    return id !== undefined && !anyAngry(bot, 32) && !mobs(bot, ['enderman'], 16).length && findSeenBlocks(bot, { matching: id, maxDistance: 16, count: 1 }).length > 0;
}
/** Netherrack out of the ground about, for the next stands. Stops as soon as one is angry. */
async function fetchBlocks(bot, want = HUNT_BLOCKS, secs = 45, what = 'A hunt needs about 64 blocks for its stands and cells') {
    const rock = rockAbout(bot) ? 'netherrack' : rockAbout(bot, 'blackstone') ? 'blackstone' : null;
    if (!rock) return;
    const have = fillerCount(bot);
    log(bot, `${what}, I have ${have}: getting ${rock} first.`);
    guard(bot, false);
    phase(bot, 'getting blocks');
    let cut = false;
    const watch = setInterval(() => { if (!cut && !bot.interrupt_code && (anyAngry(bot, 24) || mobs(bot, ['enderman'], 8).length)) cut = bot.interrupt_code = true; }, 100);
    try { await inPeace(bot, 'blocks for the stands', (secs + 15) * 1000, [], () => collectBlock(bot, rock, want - have, null, secs)); } finally { clearInterval(watch); if (cut) bot.interrupt_code = false; }
    trace(bot, `blocks: ${have} before, ${fillerCount(bot)} now`);
}
/** Between two fights: the spare one on, or a new one made, when that in hand lasts for no other fight. Wood is taken from the stems about. */
export async function renewShield(bot, memo) {
    if (usesLeft(shieldOn(bot)) >= ONE_FIGHT) return;
    await bestShieldOn(bot);
    if (usesLeft(shieldOn(bot)) >= ONE_FIGHT || memo.no_shield > Date.now() || !count(bot, 'iron_ingot') || bot.health < 14 || anyAngry(bot, 32)) return;
    const from = Date.now(), had = spareShields(bot).length + (shieldOn(bot) ? 1 : 0);
    guard(bot, false);
    phase(bot, 'making a shield');
    await inPeace(bot, 'a new shield', 60000, [], async () => {
        const stop = () => bot.interrupt_code || anyAngry(bot, 24), wood = (stem) => shieldWood(world.getInventoryCounts(bot), stem);
        for (const stem of ['warped_stem', 'crimson_stem']) {
            const { stems } = wood(stem), id = bot.registry.blocksByName[stem]?.id;
            if (stop() || !stems) break;
            if (id !== undefined && findSeenBlocks(bot, { matching: id, maxDistance: 24, count: 1 }).length) {
                let cut = false;
                const watch = setInterval(() => { if (!cut && !bot.interrupt_code && anyAngry(bot, 16)) cut = bot.interrupt_code = true; }, 100);
                try { await collectBlock(bot, stem, stems, null, 10 + 8 * stems); } finally { clearInterval(watch); if (cut) bot.interrupt_code = false; }
            }
        }
        if (wood().stems) return;
        for (let left = 4, next; left-- > 0 && !stop() && (next = wood().saw);) if (!await craftRecipe(bot, planksOf(next), 1)) break;
        // (with no table in the pack it makes one of the planks left over, and takes it along)
        if (wood().done && !stop()) await craftRecipe(bot, 'shield', 1);
    });
    await bestShieldOn(bot);
    const made = usesLeft(shieldOn(bot)) >= ONE_FIGHT;
    if (!made) memo.no_shield = Date.now() + 60000;
    trace(bot, `a new shield: ${made ? 'made' : 'not made'} in ${((Date.now() - from) / 1000).toFixed(0)} s, ${had} before, ${count(bot, 'iron_ingot')} iron left`);
}
/**
 * With all rods and pearls in hand the way home is next. It bridges its gaps, 7 blocks for 10 of straight distance on a long one,
 * and one that set out with too few stood on its own bridge over a chasm with none left: so they are dug before it. '' until then.
 */
export function homeLine(bot) {
    const { rods, pearls } = stillNeeded(bot), portal = bot.known_portals?.[bot.game?.dimension];
    if (rods || pearls || !String(bot.game?.dimension).includes('nether')) return '';
    if (count(bot, 'obsidian') >= 10 && bot.inventory.items().some(i => /^(diamond|netherite)_pickaxe$/.test(i.name)))
        return ` Rods and pearls are complete, and you carry ${count(bot, 'obsidian')} obsidian: next is nether job "stronghold" (seconds=900), from right here. Do not go home first, it builds its own portal near you, and that saves about ten minutes.`;
    const off = portal ? Math.round(bot.entity.position.distanceTo(portal)) : null, have = fillerCount(bot), need = off === null ? 256 : Math.min(256, Math.ceil(0.8 * off));
    const way = `Rods and pearls are complete. Home is next${portal ? `, to the portal at ${at(portal)}, ${off} blocks off` : ''}: nether job "portal"`;
    return have >= need ? ` ${way}. You have ${have} blocks for its bridges, enough.`
        : ` ${way}. BEFORE you set out get ${need - have} more blocks here, in the rock: its bridges take about ${need} and you have ${have}, and out on one there is nothing to dig. digStairs down gives up to 3 a step.`;
}
/** What is left of the swords, for the end of a hunt: each blow wears one by one, and the fights after this take a good one. */
function swordLine(bot) {
    const swords = bot.inventory.items().filter(i => /_sword$/.test(i.name)).sort((a, b) => usesLeft(b) - usesLeft(a));
    return ` Sword: ${swords.map(i => `${i.name}${i.maxDurability ? ` good for ${usesLeft(i)} more blows` : ''}`).join(', ') || 'none left'}.`;
}
/** What is left of the shield, for the end of a hunt. */
function shieldLine(bot) {
    const blows = Math.floor(usesLeft(shieldOn(bot)) / 8), spare = spareShields(bot).length, iron = count(bot, 'iron_ingot');
    if (shieldForFight(bot) && blows >= KEPT_USES / 8) return '';
    return ` Shield: ${shieldOn(bot) ? `takes about ${blows} more blows` : 'none on'}, ${spare} spare. ${iron ? `One more takes 6 planks of one kind (warped stems) and 1 iron ingot, you have ${iron}.` : 'One more takes 6 planks of one kind (warped stems) and 1 iron ingot, and you have no iron: without it endermen are fought from a stand or a closed cell.'}`;
}

/** The shield counts a quarter of a second after it is raised: up at once when one that is angry is near, whatever is decided next. */
const guard = (bot, on) => {
    if (!on) bot.deactivateItem?.();
    else if (shieldOn(bot)) bot.activateItem?.(true);
};
/** Whether the bot could go straight down where it stands. The last such place is kept: it is gone back to when it is near. */
const noteHole = (bot) => { const can = canBurrow(bot); if (can) bot.hole_spot = bot.entity.position.clone(); return can; };
/** Onto ground it can go down in: where it stands, or the last such place when that is a step or three off on the level. */
async function toHole(bot) {
    if (noteHole(bot)) return true;
    const spot = bot.hole_spot, me = bot.entity.position;
    if (!spot || Math.hypot(spot.x - me.x, spot.z - me.z) > 3.5 || Math.abs(spot.y - me.y) > 1.2) return false;
    await stepTo(bot, middle(spot.offset(0, 0.1, 0).floored()), 1000, 0.25);
    return canBurrow(bot);
}
/** Walks such a way for as long as it is wanted. */
async function walkWay(bot, p, near, rough, ms, wanted) {
    phase(bot, 'walking');
    guard(bot, false);
    const { x, y, z } = p.floored(), end = Date.now() + ms, health = bot.health;
    let over = false, felt = 0;
    bot.pathfinder.setMovements(hunterMoves(bot, rough));
    bot.pathfinder.goto(new pf.goals.GoalNear(x, y, z, near)).catch(() => {}).finally(() => { over = true; });
    while (!over) {
        if (Date.now() - felt > 150) { felt = Date.now(); noteHole(bot); }
        // struck on the way: not walked on with the back to it
        if (Date.now() > end || bot.interrupt_code || bot.health < health - 2 || !wanted()) bot.pathfinder.setGoal(null);
        await sleep(50);
    }
    bot.clearControlStates();
    if (angryNear(bot, 8)) guard(bot, true);
}

/** What is missing for a hunt, in words, or null: it is said before the bot goes out, not found out when it is hurt. */
/** What the blaze job still asks for shut in at the spawner, where it refuses for nothing else: a weapon, a pickaxe, and blocks for the window. */
export const POST_NEEDS = { blocks: 1, food: 0, pickaxe: true };
export function lacking(bot, { blocks, food, pickaxe = false }) {
    const items = bot.inventory.items(), foods = bot.registry.foodsByName;
    const meals = !foods ? food : items.filter(i => foods[i.name] && !BAD_FOOD.test(i.name)).reduce((n, i) => n + i.count, 0);
    const lack = [];
    if (!items.some(i => /_(sword|axe)$/.test(i.name))) lack.push('no sword');
    if (pickaxe && !items.some(i => i.name.endsWith('_pickaxe'))) lack.push('no pickaxe');
    if (fillerCount(bot) < blocks) lack.push(`only ${fillerCount(bot)} blocks to close yourself in with, ${blocks} or more needed (mine netherrack from solid rock)`);
    if (meals < food) lack.push(`only ${meals} meals to heal with, ${food} or more needed`);
    return lack.length ? lack.join('; ') : null;
}

/** Where a finished blaze hunt leads: on to the endermen with the rods on the body, and what has to be put in order before, here. */
export function onward(bot, crimson_open = false) {
    const home = homeLine(bot);
    if (home) return `Keep the rods on you, and do not stay at the spawner: straight down into solid brick or rock.${home}`;
    const first = [];
    if (bot.health < 16) first.push(`heal there, you are at ${bot.health.toFixed(0)} health`);
    // (r4) no stock asked for again and again: one had 1,090 blocks laid and its pickaxes worn out on closed tunnels and on filling up for them
    if (fillerCount(bot) < LOW_BLOCKS) first.push(`take netherrack from solid rock beside you on the way, you have ${fillerCount(bot)} blocks`);
    const seen = bot.nether_search?.places?.warped_forest, few = mealsShort(bot), crimson = bot.nether_search?.places?.crimson_forest;
    // before the forest is named: with the food at the end of the line a player went on to the endermen with one meal.
    // (r4, 4.8) "first" only with food really short, and the forest named only with an open walk to it (crimson_open)
    const where = !crimson ? '' : crimson_open ? `A crimson forest was seen at ${at(crimson)}, and a way on foot to it was found: nether job "hoglins" there.` : 'A crimson forest was seen, no way on foot known.';
    const food = !few ? '' : foodBreakOff(few.meals, bot.food ?? 20)
        ? `FOOD FIRST, before the endermen: you have ${few.meals} meals and the food bar at ${bot.food ?? 20}, and the pearls take some ${few.need}. ${where || 'Nether job "find_crimson_forest", then "hoglins"; if none is found in one search, the one trip home for food is now, not in the middle of the hunt.'} Cook the pork in the furnace you carry, planks burn. `
        : `Food, as advice: you have ${few.meals} meals, and the pearls take some ${few.need}.${where ? ` ${where}` : ''} Take pork on the way where a hoglin is in sight (nether job "hoglins"), but do not break off for it. `;
    return `${food}Keep the rods on you, and do not stay at the spawner: out of sight of the blazes by the shortest safe way, walking where nothing hostile is near, and closed in only while something is after you${first.length ? `, and ${first.join('; ')}` : ''}. Then the warped forest and the endermen, not back to a chest: ${seen ? `a warped forest was seen at ${at(seen)}, go there` : 'nether job "find_warped_forest", an open walk that stops when one is in sight'}.`;
}

const ARMOUR = { helmet: { leather: 1, golden: 2, chainmail: 2, iron: 2, turtle: 2, diamond: 3, netherite: 3 }, chestplate: { leather: 3, golden: 5, chainmail: 5, iron: 6, diamond: 8, netherite: 8 },
    leggings: { leather: 2, golden: 3, chainmail: 4, iron: 5, diamond: 6, netherite: 6 }, boots: { leather: 1, golden: 1, chainmail: 1, iron: 2, diamond: 3, netherite: 3 } };
/** The armour points of what is worn: 15 is full iron, 14 full iron with golden boots. */
const armourPoints = (bot) => [5, 6, 7, 8].reduce((sum, slot) => { const [stuff, part] = (bot.inventory.slots[slot]?.name ?? '').split('_'); return sum + (ARMOUR[part]?.[stuff] ?? 0); }, 0);
const THIN = 'Your armour is thin for this: chestplate or leggings missing. No way back for iron: heal to 18 before each fight.';

/** Only when the hunt was told to (tally.bank): puts rods and pearls in a chest once `least` or more are carried, when there is a chest (or the planks for one) and nobody about. */
async function bankSome(bot, tally, least = 3) {
    const pearls = count(bot, 'ender_pearl'), rods = count(bot, 'blaze_rod');
    if (!tally.bank || pearls + rods < least || bot.interrupt_code || tally.no_chest >= 2) return false;
    const planks = bot.inventory.items().filter(i => /_planks$/.test(i.name)).reduce((n, i) => n + i.count, 0);
    if (!tally.chest && !bot.inventory.items().some(i => i.name === 'chest') && !(planks >= 8 && count(bot, 'crafting_table'))) { tally.no_chest = 2; log(bot, 'Told to put them in a chest, but carrying none: a chest, or 8 planks and a crafting table.'); return false; }
    if (world.getNearestEntityWhere(bot, e => mc.isHostile(e) || /^piglin/.test(e.name), 16)) return false;
    await bankItems(bot, { ...(pearls ? { ender_pearl: pearls } : {}), ...(rods ? { blaze_rod: rods } : {}) });
    const put_away = pearls - count(bot, 'ender_pearl') + rods - count(bot, 'blaze_rod');
    tally.banked += pearls - count(bot, 'ender_pearl');
    tally.rods = (tally.rods ?? 0) + rods - count(bot, 'blaze_rod');
    if (put_away) { const chest = world.getNearestBlock(bot, 'chest', 6); if (chest) tally.chest = at(chest.position); } else tally.no_chest = (tally.no_chest ?? 0) + 1;
    return put_away > 0;
}

// what a sword fight in the open takes to go well: one at a time, nobody else to come, nowhere to be knocked down
export const ONE_BY_ONE = 'a single one on your level, no other one angry, no drop or lava within 3 blocks of it, no more than three others within 16, 18 health or more at the start, and heal before the next';
/**
 * One next thing to do when a hunt has ended here: the group of endermen that is worth going to, by its place.
 * Only endermen a player would know of: with a clear line from the eyes, or within 32 blocks, where the model is told of them anyway.
 * (The server tells the bot of more, through rock.) On foot: a closed tunnel there cost a whole pickaxe for 21 blocks, and ended
 * where nobody could be fought. One that is calm does nothing to a bot that walks by and does not look at it.
 */
export function nextGroup(bot) {
    const me = bot.entity.position, off = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
    const known = (e) => isHonest() || e.position.distanceTo(me) <= 32 || [0.3, 1.5, 2.6].some(h => clearLine(bot, eyeOf(bot), e.position.offset(0, h, 0)));
    const others = mobs(bot, ['enderman'], 128).filter(e => off(e.position, me) > 20 && known(e));
    const by_hand = `By hand (attack) only like this: ${ONE_BY_ONE}.`;
    if (!others.length) return `Next: no other enderman is in sight, so go about 60 blocks on through the forest, to a side where you have not been, and call this again there. ${by_hand}`;
    const about = (e) => others.filter(o => off(o.position, e.position) < 16 && Math.abs(o.position.y - e.position.y) <= 4).length;
    const best = others.map(e => ({ e, n: about(e) })).sort((a, b) => (b.n * 20 - off(b.e.position, me)) - (a.n * 20 - off(a.e.position, me)))[0];
    const { x, y, z } = best.e.position.floored();
    return `Next: ${best.n > 1 ? `${best.n} endermen are` : 'one is'} about (${x}, ${y}, ${z}), ${Math.round(off(best.e.position, me))} blocks away. With 18 health or more and none angry, goTo there with closeness 12 and open=true, and call this again there. ${by_hand}`;
}

/** The pearls that lie about where one was killed and could not be fetched with another about. */
/**
 * What a hunt for endermen does between two fights: without the modes that would take an angry enderman on by themselves, which
 * ended the hunt. For any other enemy that is near, or a blow with no enderman about, they are back on at once, and answer it.
 */
export async function betweenFights(bot, skill) {
    const restore = pauseModes(bot);
    let held = true, health = bot.health;
    const release = () => { if (held) { held = false; restore(); } };
    const look = () => {
        const other = Object.values(bot.entities).some(e => e !== bot.entity && e.position && e.name !== 'enderman' && e.position.distanceTo(bot.entity.position) < 8 && mc.isHostile(e) && aware(bot, e));
        if (other || (bot.health < health - 0.5 && !mobs(bot, ['enderman'], 8).some(isAngry))) release();
        health = bot.health;
    };
    look();
    const watch = setInterval(look, 100);
    try { return await skill(); } finally { clearInterval(watch); release(); }
}
async function fetchLoose(bot, home) {
    phase(bot, 'picking up');
    const left = new Set(), end = Date.now() + 30000;
    while (!bot.interrupt_code && Date.now() < end && bot.health >= 14 && !mobs(bot, ['enderman'], 16).some(isAngry)) {
        const pearl = dropsOf(bot, 'ender_pearl', bot.entity.position, 24).find(e => !left.has(e.id) && aware(bot, e) && nearHome(home, bot.entity.position, e.position));
        if (!pearl) return;
        left.add(pearl.id);
        await fetchPearl(bot, pearl.position.clone());
    }
}

/** No lava within three blocks of a place, and no drop of four or more within two: a blow knocks a bot a block or two. */
function firmGround(bot, p) {
    const c = p.offset(0, 0.1, 0).floored(), look = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false);
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) for (let dy = -2; dy <= 1; dy++) if (bot.blockAt(c.offset(dx, dy, dz), false)?.name === 'lava') return false;
    // the cells round it that a body can be in, a step up or down too, and what is beside each of them
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const dy of [0, 1, -1, -2, -3]) {
        const q = c.offset(dx, dy, dz);
        if (solid(bot, q) || !solid(bot, up(q, -1))) continue;
        if (stepDanger(look, q.x, q.y, q.z)) return false;
        break;
    }
    return true;
}

/** Whether one that is looked at from here can be waited for here: firm ground with room for it, its head in view, not far. */
const canDraw = (bot, e) => e.position.distanceTo(bot.entity.position) < 28 && clearLine(bot, eyeOf(bot), e.position.offset(0, 2.55, 0))
    && firmGround(bot, bot.entity.position) && groundRound(reading(bot), cellOf(bot), 8).size >= 30;

/**
 * The one to fight next in the open, and how, or null: with nobody else at its side whom the sword would hit too, and no more than
 * three others about it. First one that can be looked at from here (canDraw) where the bot can go straight down: it comes by itself, and
 * the place is the bot's. Both forest turns that ended in the open had their last fight where it could not. Then the
 * one with the shortest way, a safe one, and last one along a drop or with a little digging. In a real forest most of the nearest
 * stand on another ledge, and beyond 16 blocks hardly any is in view: the way counts, not how far off they are.
 */
async function toFight(bot, home, memo) {
    const all = mobs(bot, ['enderman'], 80), me = bot.entity.position;
    const others = (e, range) => all.filter(o => o !== e && o.position.distanceTo(e.position) < range).length;
    const quiet = (e) => !world.getNearestEntityWhere(bot, o => o !== e && o.name !== 'enderman' && mc.isHostile(o) && o.position.distanceTo(e.position) < 10 && aware(bot, o), 80);
    const fit = all.filter(e => nearHome(home, me, e.position) && !(memo.given_up.get(e.id) > Date.now()) && !(memo.no_hole?.get(e.id) > Date.now()) && others(e, 3.5) === 0 && others(e, 16) <= 3 && quiet(e));
    const seen = noteHole(bot) && fit.find(e => canDraw(bot, e));
    if (seen) return { e: seen, how: 'draw' };
    for (const rough of [false, true]) {
        const way = await wayTo(bot, fit.slice(0, 8), 3, rough);
        if (way) return { ...way, how: rough ? 'rough way' : 'walk' };
    }
    return null;
}

/**
 * One enderman in the open: one picked beforehand, on firm ground that the bot can go straight down in, at 18 health or more, with no other one angry. It is looked at
 * until it comes, or walked to, and its pearl fetched at once. Before it the bot heals, closed in, and two or more that are angry, or one where a blow would knock
 * the bot down, are fought from a closed cell.
 * @returns {Promise<string>} how it went.
 */
const NEAR = 16; // blocks: an angry one is there in two seconds
/**
 * With angry ones near: where it stands, behind the shield, one after the other, until none is near any more. The shield stops nine
 * blows of ten, and none while the bot digs or builds. False when it can not be had: no shield that lasts, or no firm ground.
 */
async function fightOn(bot, tally) {
    const near = () => mobs(bot, ['enderman'], NEAR).filter(isAngry).sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
    if (!near().length || burning(bot) || !firmGround(bot, bot.entity.position) || bot.health < ON_FLOOR) return false;
    const from = Date.now(), health = bot.health, sum = { blows: 0, blocked: 0, hits: 0 };
    let kills = 0, idle = 0;
    const wounds = new Map(), next = () => { const all = near(), at_it = all.filter(e => e.position.distanceTo(bot.entity.position) < 5); return at_it.sort((a, b) => (wounds.get(b.id) ?? 0) - (wounds.get(a.id) ?? 0))[0] ?? all[0]; };
    while (!bot.interrupt_code && near().length && idle < 2 && Date.now() - from < 60000 && bot.health >= ON_FLOOR) {
        if (usesLeft(shieldOn(bot)) < 16 && !(await bestShieldOn(bot) && usesLeft(shieldOn(bot)) >= 16)) break;
        guard(bot, true);
        const fight = { blows: 0, blocked: 0, hits: 0 }, e = next();
        if (await inPeace(bot, 'the enderman to fall', 30000, ['self_preservation'], () => duel(bot, e, fight, 0, ON_FLOOR))) kills++;
        for (const k in sum) sum[k] += fight[k];
        wounds.set(e.id, (wounds.get(e.id) ?? 0) + fight.blows);
        if (sum.hits >= 2 && !sum.blocked) break;
        idle = fight.blows + fight.blocked + fight.hits ? 0 : idle + 1;
    }
    tally.kills += kills;
    trace(bot, `on behind the shield: ${kills} killed in ${((Date.now() - from) / 1000).toFixed(0)} s, ${JSON.stringify(sum)}, health ${health.toFixed(1)} to ${bot.health.toFixed(1)}, ${near().length} angry within ${NEAR}`);
    return (!near().length && bot.health >= ON_FLOOR) || bot.interrupt_code;
}
/** Those that are angry, from a closed cell where the bot is, through a slit at head height: they come to it, and nobody is knocked down there. */
async function angryFromCell(bot, tally, memo) {
    guard(bot, false);
    phase(bot, 'fight from a cell');
    const from = Date.now(), angry = angryOnes(bot, 20).length, dead = new Set();
    // straight down where the ground lets it: the sides of a hole are rock already. A cell in the open did not close with an
    // enderman in the way of a block, or with the bot knocked out of it by each blow, and two forest turns ended in one
    // (in one already, with them still about: it stays)
    const down = bot.under_ground !== undefined && isSheltered(bot);
    if (!down) bot.under_ground = undefined;
    // Not with one of them near: three blocks take two to three seconds with the shield down, and it follows into the hole before
    // the lid is on. In a scene that closed in 1 of 8 tries, and a run lost all it carried that way, from 20 health
    if (!down && await fightOn(bot, tally)) return 'from a cell';
    if (down || (await toHole(bot) && await inPeace(bot, 'the hole to close', 8000, ['self_preservation'], async () => {
        const c = cellOf(bot);
        await stepTo(bot, middle(c), 500, 0.15); // over the edge of the hole it would not fall in
        const shut = await downAndShut(bot);
        if (shut) bot.under_ground = c.y;
        return shut;
    }))) {
        const leave = (ms) => { for (const e of mobs(bot, ['enderman'], 24).filter(isAngry)) memo.given_up.set(e.id, Date.now() + ms); };
        leave(30000);
        // they lose it when they do not see it: healed meanwhile, and not out again to one that waits above
        await inPeace(bot, 'them to go', 90000, ['self_preservation'], async () => {
            if (bot.health < START_HEALTH) await recover(bot, START_HEALTH, Date.now() + 40000);
            // (also those that are still on their way: up again at once it met them at the top)
            for (const shut = Date.now(); Date.now() < from + 45000 && !bot.interrupt_code && (Date.now() - shut < 2000 || anyAngry(bot, 20));) await sleep(200);
            if (bot.health < UP_HEALTH && mealsOf(bot)) await recover(bot, UP_HEALTH, Date.now() + 40000);
        });
        leave(15000);
        trace(bot, `down into the ground from ${angry} angry in ${((Date.now() - from) / 1000).toFixed(0)} s, health ${bot.health.toFixed(1)}, I am at ${at(bot.entity.position)}`);
        return 'from a cell';
    }
    const onDead = (e) => { if (e.name === 'enderman' && e.position.distanceTo(bot.entity.position) < 6) dead.add(e.id); };
    bot.on('entityDead', onDead);
    // it can not be closed where one stands in a wall's place: 17 health went in 12 s in a cell that stayed open. Then the shield
    const health = bot.health;
    let open_still = false;
    const watch = setInterval(() => { if (!open_still && !bot.interrupt_code && (bot.health <= health - 6 || (bot.health < 10 && bot.health < health - 1)) && !isSheltered(bot)) open_still = bot.interrupt_code = true; }, 50);
    try { await inPeace(bot, 'those that are angry', 60000, ['self_preservation'], () => fightFromCell(bot)); } finally { clearInterval(watch); bot.removeListener('entityDead', onDead); }
    if (open_still) {
        bot.interrupt_code = false;
        guard(bot, true);
        const e = mobs(bot, ['enderman'], 8).find(o => isAngry(o));
        if (e) {
            const fight = { blows: 0, blocked: 0, hits: 0 };
            if (await inPeace(bot, 'the enderman to fall', 30000, ['self_preservation'], () => duel(bot, e, fight, 0))) dead.add(e.id);
            trace(bot, `the cell did not close, fought with the shield: ${dead.has(e.id) ? 'killed' : 'not killed'}, ${JSON.stringify(fight)}`);
        }
    }
    tally.kills += dead.size;
    for (const e of mobs(bot, ['enderman'], 24).filter(isAngry)) memo.given_up.set(e.id, Date.now() + 30000);
    trace(bot, `from a cell: ${dead.size} killed in ${((Date.now() - from) / 1000).toFixed(0)} s, ${angry} were angry, health ${bot.health.toFixed(1)}`);
    return 'from a cell';
}
/** Closes itself in and heals to what a fight takes. Returns whether it came to that. */
async function healUp(bot, end, tally) {
    phase(bot, 'healing');
    // one that was given up on is still after the bot: it came while the walls were built, and health went from 14 to 7
    if (!isSheltered(bot)) await fightOn(bot, tally);
    guard(bot, false);
    const from = Date.now();
    const well = await inPeace(bot, 'health to come back', 60000, ['self_preservation'], async () => {
        await sealIn(bot, 5000);
        return bot.health >= START_HEALTH && !burning(bot) ? true : await recover(bot, START_HEALTH, Math.min(end, Date.now() + 45000));
    });
    trace(bot, `healed for ${((Date.now() - from) / 1000).toFixed(0)} s, health ${bot.health.toFixed(1)}`);
    return well;
}
const UP_HEALTH = 16; // with food it does not come up with less
/** Down in its own hole with one that is known to be angry near: it stays there. */
const waitsAbove = (bot) => bot.under_ground !== undefined && isSheltered(bot) && anyAngry(bot, 20);
const ABOVE = 'An enderman above you is STILL ANGRY: you are closed in under the ground, do not walk or dig up to it. Waiting does not calm it while you are near. Eat and heal here, then leave below ground with a long sealed digTunnel to a side away from it, and look who is about before you open it.';
/** Up out of a hole of its own, to a height a few blocks up: a step into the side at a time, each dug from below. Returns whether it is there. */
async function climbOut(bot, top) {
    let last = null;
    for (const end = Date.now() + 20000; cellOf(bot).y < top && Date.now() < end && !bot.interrupt_code;) {
        if (anyAngry(bot, 20)) { await sealIn(bot); break; } // one has come since
        const c = cellOf(bot), cells = (d) => [up(c, 2), up(c.plus(d), 2), up(c.plus(d))]; // room to jump, then the step's head and feet
        // on in the same direction, and never beside lava
        const ways = FLAT.filter(d => solid(bot, c.plus(d)) && cells(d).every(p => !AROUND.some(a => bot.blockAt(p.plus(a), false)?.name === 'lava')))
            .sort((a, b) => (b === last) - (a === last) || cells(a).filter(p => solid(bot, p)).length - cells(b).filter(p => solid(bot, p)).length);
        let on = false;
        for (const d of ways) {
            on = true;
            for (const p of cells(d)) on &&= !solid(bot, p) || await open(bot, p);
            on &&= await stepTo(bot, middle(up(c.plus(d))), 2000, 0.25);
            if (on) { last = d; break; }
        }
        if (!on) break;
    }
    return cellOf(bot).y >= top;
}
/** Out of a closed cell: one side of it, where there is ground and room beyond. */
async function openUp(bot) {
    if (!isSheltered(bot)) return;
    // down in the hole it went into from two of them there is no side to open: up to the height it stood at
    const top = bot.under_ground;
    if (top !== undefined && top > cellOf(bot).y && top - cellOf(bot).y <= 4) {
        // not to one that still waits up there, however long it takes: 20 health went in six seconds that way. Nor while hurt
        if (anyAngry(bot, 20)) return;
        if (bot.health < UP_HEALTH && mealsOf(bot) && !await recover(bot, UP_HEALTH, Date.now() + 40000)) return;
        const from = Date.now(), there = await climbOut(bot, top);
        if (there) bot.under_ground = undefined; // cut short, it goes on at the next call
        trace(bot, `up out of the ground: ${there ? 'there' : 'not there'} in ${((Date.now() - from) / 1000).toFixed(0)} s, I am at ${at(bot.entity.position)}`);
        return;
    }
    bot.under_ground = undefined;
    const c = cellOf(bot), to = mobs(bot, ['enderman'], 40)[0]?.position ?? bot.entity.position;
    const side = FLAT.map(d => c.plus(d)).filter(p => solid(bot, up(p, -1)) || solid(bot, up(p, -2)))
        .map(p => ({ p, room: FLAT.map(d => p.plus(d)).filter(q => !q.equals(c) && !solid(bot, q) && !solid(bot, up(q))).length })).sort((a, b) => b.room - a.room || a.p.distanceTo(to) - b.p.distanceTo(to))[0];
    if (!side?.room) return;
    for (const p of [up(side.p), side.p]) if (solid(bot, p)) await open(bot, p);
    if (solid(bot, up(side.p, -1)) && !solid(bot, side.p) && !solid(bot, up(side.p))) await stepTo(bot, middle(side.p), 900, 0.3);
}
async function oneAlone(bot, { end, tally, memo, next }) {
    const about = (range) => mobs(bot, ['enderman'], range);
    const from = Date.now(), angry = angryOnes(bot, 20);
    if (usesLeft(shieldOn(bot)) < ONE_FIGHT) await bestShieldOn(bot);
    const fit = shieldForFight(bot);
    const shut = angry.length > 1 || (angry.length === 1 && (!fit || bot.health < 12 || !firmGround(bot, bot.entity.position)));
    if (shut && !burning(bot)) return await angryFromCell(bot, tally, memo);
    if (bot.health < (angry.length ? 12 : START_HEALTH) || burning(bot)) {
        const well = await healUp(bot, end, tally);
        return !well && bot.health < 14 ? unhealed(bot) : 'healed';
    }
    if (String(bot.game.dimension).includes('nether') && !await wearGold(bot) && mobs(bot, ['piglin'], 24).length) return 'no gold armour on, and piglins about';
    await makeRoom(bot);
    const target = angry[0] ?? next?.e;
    if (!target || !alive(bot, target)) return 'gone';
    // it came on a walk: met where the bot can go down, when that is a step or two back and there is time for it
    if (angry.length && target.position.distanceTo(bot.entity.position) > 7) await toHole(bot);
    const health = bot.health, other = () => about(14).some(e => e !== target && isAngry(e)), off = () => target.position.distanceTo(bot.entity.position);
    let how = angry.length ? 'draw' : next.how;
    const was = at(target.position);
    // it walks about: gone to again where it is by then. No further than to where it can be drawn from
    for (let i = 0; i < 2 && how !== 'draw' && !bot.interrupt_code && alive(bot, target) && !other() && !isAngry(target) && off() > 4.5; i++) {
        const { x, y, z } = target.position;
        let looked = 0;
        const here = () => { if (Date.now() - looked < 150) return false; looked = Date.now(); return noteHole(bot) && canDraw(bot, target); };
        await walkWay(bot, target.position, 3, next.rough, 15000, () => alive(bot, target) && !other() && !isAngry(target) && (!aware(bot, target) || target.position.distanceTo(new Vec3(x, y, z)) <= 8) && !here());
        // gone out of sight, and not found where it was
        if (alive(bot, target) && !aware(bot, target)) break;
        if (alive(bot, target) && noteHole(bot) && canDraw(bot, target)) how += ', then drawn';
        if (/drawn/.test(how)) break;
    }
    if (alive(bot, target) && !other() && (/draw/.test(how) || isAngry(target))) {
        // it comes to the bot, which stands on firm ground, with the shield
        phase(bot, 'looking at one');
        const angered = isAngry(target) || await provoke(bot, target);
        phase(bot, 'waiting for an angry one');
        // it teleports: the first blow came through with the shield still down
        if (angered) guard(bot, true);
        if (angered) for (const until = Date.now() + 10000; Date.now() < until && !bot.interrupt_code && alive(bot, target) && isAngry(target) && !other() && off() > 9;) await sleep(50);
    }
    if (bot.interrupt_code) return 'interrupted';
    // a second one is after it: straight down at once. (Both were put down as not met here, so they did not count as angry any
    // more: the bot walked off to build a stand, and was dead six seconds later)
    if (other() && !burning(bot)) {
        if (about(14).filter(isAngry).length > 1) return await angryFromCell(bot, tally, memo);
        for (const e of about(14).filter(isAngry)) memo.given_up.delete(e.id); // that one is next
        return 'another one is angry';
    }
    // with no shield for it, it is made angry and waited for in a closed cell
    if (!fit && alive(bot, target) && isAngry(target) && !burning(bot)) return await angryFromCell(bot, tally, memo);
    // calm still, and no ground to go down in where it stands: for a stand, or left
    if (alive(bot, target) && !isAngry(target) && off() <= 5 && !canBurrow(bot)) {
        (memo.no_hole ??= new Map()).set(target.id, Date.now() + 60000);
        trace(bot, `lone enderman at ${was}: no ground to go down in at ${at(bot.entity.position)}, ${((Date.now() - from) / 1000).toFixed(0)} s`);
        return 'no ground to go down in';
    }
    if (!fit || !alive(bot, target) || !aware(bot, target) || other() || off() > (isAngry(target) ? 10 : 5) || !(firmGround(bot, bot.entity.position) || (!isAngry(target) && firmGround(bot, target.position)))) {
        memo.given_up.set(target.id, Date.now() + 30000);
        trace(bot, `lone enderman at ${was}: not met (${how}), ${((Date.now() - from) / 1000).toFixed(0)} s, ${alive(bot, target) ? `${off().toFixed(0)} blocks off, ${isAngry(target) ? 'angry' : 'calm'}` : 'gone'}${other() ? ', another one angry' : ''}, I am at ${at(bot.entity.position)}`);
        return 'not met';
    }
    const fell = target.position.clone(), met = Date.now(), fight = { blows: 0, blocked: 0, hits: 0 };
    phase(bot, 'blows');
    const track = setInterval(() => { if (alive(bot, target)) fell.update(target.position); }, 50);
    let killed = false;
    try { killed = await inPeace(bot, 'the enderman to fall', 30000, [], () => duel(bot, target, fight)); } finally { clearInterval(track); }
    if (killed) tally.kills++;
    // also when it is dead: it lies there, still angry, for another second, and was fought once more
    memo.given_up.set(target.id, Date.now() + 30000);
    const fought = (Date.now() - met) / 1000, second = other();
    if (killed && !second) {
        phase(bot, 'picking up');
        await fetchPearl(bot, fell);
    }
    trace(bot, `lone enderman at ${at(fell)}: ${killed ? 'killed' : 'not killed'}, ${((met - from) / 1000).toFixed(0)} s to meet it (${how}), ${fought.toFixed(1)} s fought, ${fight.blows} blows, ${fight.hits} hits taken, ${fight.blocked} stopped by the shield, health ${health.toFixed(1)} to ${bot.health.toFixed(1)}, ${count(bot, 'ender_pearl')} pearls`);
    // a second one has come: straight down, and what fell is fetched after it
    if (second && !bot.interrupt_code && !burning(bot)) return await angryFromCell(bot, tally, memo);
    if (killed) return 'killed';
    // broken off with it still after the bot: at once into a cell, which it is fought from, and healed in
    if (!bot.interrupt_code && (bot.health < 14 || !shieldOn(bot)) && mobs(bot, ['enderman'], 16).some(isAngry) && !burning(bot)) return await angryFromCell(bot, tally, memo);
    return 'got away';
}

const STANDS_THERE = 2500; // ms: one that can get at the bot strikes every second
const QUICK_AFTER = 200;    // ms after a blow was heard in which the sword may come out, with others in reach
const NEXT_NOT_DUE = 560;   // ms since another one's last blow: its next is 940 after that, the shield takes 250 to count, and the turn some 100
const NO_STRIKER = 1500;    // ms without a blow: that one is not striking
const AFTER_BLOW = 600;     // ms after its own blow that the bot does not walk after the enderman
const ON_FLOOR = 8;         // health under which the fight behind the shield is broken off for a closed cell: two blows that come through
/**
 * A sword fight with one enderman. It is never looked at above the chest: one that is stared at from less than four blocks
 * teleports away, wounded, up to 32 blocks.
 * Its blows are a second apart, and a raised shield takes one whole from anywhere in front once it has been up for a quarter of a
 * second, and pushes it back. So the shield is up from when it comes until its first blow, and again half a second after each: raised
 * later than that it was too late for half of them on a server. The sword has the half second after each of its blows.
 * @param {{blows, blocked, hits}} fight - counted here.
 * @returns {Promise<boolean>} true when it is dead.
 */
async function duel(bot, e, fight = { blows: 0, blocked: 0, hits: 0 }, floor = 12, low = 0) {
    const look = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false);
    let shield = !!shieldOn(bot) && !!bot.activateItem;
    const began = Date.now();
    let dead = false, last_near = Date.now(), raised = 0, swung = 0, struck = 0, close_since = Date.now(), reached_since = Date.now(), health = bot.health;
    const lower = () => { if (raised) { bot.deactivateItem(); raised = 0; } };
    const raise = () => { if (shield && !raised) { bot.activateItem(true); raised = Date.now(); } };
    if (isAngry(e)) raise();
    const onDead = (o) => { if (o === e || o.id === e.id) dead = true; };
    // with a second one in reach its blows fall just when the shield is down after the first one's: both are kept count of
    const swings = new Map(), arrived = new Map(), inArm = () => mobs(bot, ['enderman'], 3.5).filter(o => o !== e && isAngry(o));
    const onSwing = (o) => {
        if (o?.name === 'enderman') swings.set(o.id, Date.now());
        if (o?.id !== e.id) return;
        swung = Date.now();
        const was = health, up_for = raised ? Date.now() - raised : 0, d = e.position.minus(bot.entity.position);
        // how far to the side of where the bot looks: the shield covers 90 degrees to each side
        const side = Math.round(Math.abs(Math.atan2(Math.sin(bot.entity.yaw - Math.atan2(-d.x, -d.z)), Math.cos(bot.entity.yaw - Math.atan2(-d.x, -d.z)))) * 180 / Math.PI);
        setTimeout(() => { if (bot.health < was - 0.5) { fight.hits++; trace(bot, `hit through: shield up for ${up_for} ms, ${side} degrees off, ${Math.hypot(d.x, d.z).toFixed(1)} blocks, ${d.y.toFixed(1)} up, ${mobs(bot, ['enderman'], 5).filter(isAngry).length} angry within 5`); } else if (up_for > 200) fight.blocked++; health = bot.health; }, 150);
    };
    bot.on('entityDead', onDead);
    bot.on('entitySwingArm', onSwing);
    try {
        for (const until = Date.now() + 30000; Date.now() < until && !dead && !bot.interrupt_code && alive(bot, e);) {
            // neither gets at the other, as with a wall or a ledge between: two such fights took half a minute each
            if (Date.now() - Math.max(began, swung, struck) > 4500) break;
            // worn out in the middle of it: the spare one, or into the cell. Never on behind nothing
            if (shield && !shieldOn(bot)) {
                raised = 0;
                shield = await bestShieldOn(bot);
                trace(bot, `the shield broke: ${shield ? 'the spare one is on' : floor ? 'broken off' : 'fought on without'}`);
                if (!shield && floor) break;
                if (shield) raise();
            }
            const others = mobs(bot, ['enderman'], 10).filter(o => o !== e && isAngry(o)), off = e.position.distanceTo(bot.entity.position);
            if (floor && others.length) break;
            // (r4) behind the shield among several (fightOn): with health low it is broken off, and closed in
            if (low && bot.health < low) break;
            // the shield stops nothing at all: not on behind that
            if (!floor && fight.hits >= 2 && !fight.blocked) break;
            // it has gone off and another one is at the bot: that one. Else the one begun with: seven blows kill one, and eight on two none
            if (!floor && off > 5 && others.some(o => o.position.distanceTo(bot.entity.position) < 4)) break;
            // hurt, it is fought on where the shield holds: a cell takes three seconds with it down
            if (floor && bot.health < floor && (!shield || fight.hits > fight.blocked)) break;
            const me = bot.entity.position, dist = Math.hypot(e.position.x - me.x, e.position.z - me.z);
            if (me.y - e.position.y > 6 || dist > 24) break; // teleported off: not gone after down there
            if (dist > 5 || Math.abs(e.position.y - me.y) > 1.6) {
                if (Date.now() - last_near > 9000) break;
                // one that is angry comes by itself, and is met with the shield up. Never walked to, which takes the shield down: on a
                // slope three blows in 3 s came through on such a walk. If it does not come, the fight is over (above)
                if (isAngry(e)) {
                    bot.clearControlStates();
                    raise();
                    await bot.lookAt(e.position.offset(0, 1.3, 0), true);
                    await sleep(50);
                    continue;
                }
                lower();
                bot.clearControlStates();
                await walkWithCare(bot, e.position, 2, 2500, () => alive(bot, e) && !dead);
                continue;
            }
            last_near = Date.now();
            if (dist > 2.2) close_since = Date.now();
            if (dist > 2.8) reached_since = Date.now();
            await holdWeapon(bot);
            // due: its next blow may come before the shield would be up again. One that does not strike is not waited for
            const due = shield && (Date.now() - swung > 450 || inArm().some(o => Date.now() - (swings.get(o.id) ?? 0) > 450)) && !(raised && Date.now() - Math.max(raised, close_since) > 1500)
                // one that stands in the sword's reach, 2.5 blocks off, and neither comes nearer nor strikes was waited for until the fight was given up
                && !(raised && Date.now() - Math.max(raised, reached_since, swung) > STANDS_THERE);
            const crowd = shield && isAngry(e) ? inArm() : [];
            if (crowd.length) {
                // (r4) two or more at it: their blows fall half a second apart at the worst, and a shield that comes down for the sword and up
                // again a turn later is no shield for a third of a second, every second and a half. So the sword has one moment only: right
                // after a blow was heard, when nobody's next one is due before the shield has been up again for its quarter of a second,
                // and the shield goes up in the same turn. With nobody striking at all it is as with one that stands there
                const now = Date.now(), lastOf = (o) => swings.get(o.id) ?? 0, heard = Math.max(swung, ...crowd.map(lastOf));
                for (const id of [...arrived.keys()]) if (!crowd.some(o => o.id === id)) arrived.delete(id);
                for (const o of crowd) if (!arrived.has(o.id)) arrived.set(o.id, now);
                // one whose last blow is fresh is not due yet, and one that has stood in reach that long without a blow is not striking.
                // Any other may strike at any moment: one that has only just come strikes at once
                const notDue = (last, here) => now - last <= NEXT_NOT_DUE || (now - last > NO_STRIKER && now - here > NO_STRIKER);
                const clear = now - heard < QUICK_AFTER && notDue(swung, reached_since) && crowd.every(o => notDue(lastOf(o), arrived.get(o.id)));
                const idle = raised && now - heard > NO_STRIKER && crowd.every(o => now - arrived.get(o.id) > NO_STRIKER) && (now - Math.max(raised, close_since) > NO_STRIKER || now - Math.max(raised, reached_since) > STANDS_THERE);
                const aim = clear || idle ? strikePoint(bot, e) : null;
                if (aim && aim.d <= 2.95 && now - (bot._last_swing ?? 0) >= swingMs(bot) && bot.heldItem?.type === bestWeapon(bot)?.type) {
                    lower();
                    if (await strike(bot, e)) { fight.blows++; struck = Date.now(); }
                    raise();
                } else {
                    raise();
                    await holdWeapon(bot);
                    await bot.lookAt(e.position.offset(0, 1.3, 0), true);
                }
            } else if (due && isAngry(e)) {
                raise();
                await bot.lookAt(e.position.offset(0, 1.3, 0), true);
            } else {
                // its hands are a player's: no blow from behind the shield
                if (Date.now() - (bot._last_swing ?? 0) >= swingMs(bot)) lower();
                if (await strike(bot, e)) {
                    fight.blows++; struck = Date.now();
                    // (r4) its answer comes as soon as it is in reach again, within a third of a second of the first blow at a calm one: the
                    // shield goes up in this turn, not in the next
                    if (shield && Date.now() - swung > 450) raise();
                } else await bot.lookAt(e.position.offset(0, 1.3, 0), true);
            }
            const away = new Vec3(me.x - e.position.x, 0, me.z - e.position.z).scaled(0.9 / Math.max(0.1, dist)), back = me.plus(away).offset(0, 0.1, 0).floored();
            const room = dist < 2.3 && !solid(bot, back) && !solid(bot, up(back)) && !stepDanger(look, back.x, back.y, back.z);
            const ahead = me.minus(away).offset(0, 0.1, 0).floored();
            bot.setControlState('back', room && !raised);
            // (r4) not after it right upon a blow: it comes back by itself, and the bot walked into its answer
            bot.setControlState('forward', dist > 2.8 && Date.now() - struck > AFTER_BLOW && !stepDanger(look, ahead.x, ahead.y, ahead.z)?.deadly);
            bot.setControlState('jump', dist > 2.8 && solid(bot, ahead) && bot.entity.onGround);
            await sleep(50);
        }
        for (let i = 0; i < 6 && !dead; i++) await sleep(50);
    } finally {
        lower();
        bot.removeListener('entityDead', onDead);
        bot.removeListener('entitySwingArm', onSwing);
        bot.clearControlStates();
        bot.pathfinder.setGoal(null);
    }
    return dead;
}

/** The pearls that lie about where one died: walked onto, down a slope too, but not into lava or over an edge. */
async function fetchPearl(bot, place) {
    for (let i = 0; i < 10 && !dropsOf(bot, 'ender_pearl', place, 12).length && !bot.interrupt_code; i++) await sleep(50);
    for (let tries = 0; tries < 4 && !bot.interrupt_code; tries++) {
        const pearl = dropsOf(bot, 'ender_pearl', place, 12)[0];
        if (!pearl) return;
        const { x, y, z } = pearl.position.offset(0, 0.1, 0).floored();
        if (stepDanger((bx, by, bz) => bot.blockAt(new Vec3(bx, by, bz), false), x, y, z)?.deadly) return;
        await walkWithCare(bot, new Vec3(x + 0.5, y, z + 0.5), 0.6, 9000, () => alive(bot, pearl));
        for (let i = 0; i < 6 && alive(bot, pearl); i++) await sleep(50);
    }
}

/** A free place for what is dropped: with none, a stack of filling blocks over the first two is thrown away. */
async function makeRoom(bot) {
    if (bot.inventory.emptySlotCount() > 0) return;
    const spare = bot.inventory.items().filter(i => FILLER.test(i.name)).sort((a, b) => a.count - b.count);
    if (spare.length > 2) await within(2000, () => bot.tossStack(spare[0]));
}

// ---- bartering ----

const GOLD_ARMOUR = [['golden_helmet', 'head'], ['golden_boots', 'feet'], ['golden_leggings', 'legs'], ['golden_chestplate', 'torso']];
const wearsGold = (bot) => [5, 6, 7, 8].some(slot => bot.inventory.slots[slot]?.name?.startsWith('golden_'));

/** Puts a piece of gold armour on, if none is worn. True when the bot wears one: then piglins leave it alone. */
async function wearGold(bot) {
    for (const [name, part] of GOLD_ARMOUR) {
        if (wearsGold(bot)) break;
        const item = bot.inventory.items().find(i => i.name === name);
        if (item) await within(2000, () => bot.equip(item, part));
    }
    // mobs.js looks at what is worn every two seconds, and takes piglins for enemies until then
    for (let i = 0; i < 25 && wearsGold(bot) && !mc.isNeutral({ name: 'piglin' }) && !bot.interrupt_code; i++) await sleep(100);
    return wearsGold(bot);
}

export async function barterWithPiglins(bot, gold=8, wanted='', seconds=180) {
    /**
     * Trade gold ingots with piglins: puts gold armour on first (better have it on before they see you: one that is angry already stays so, and then this stops), gives an ingot to each grown piglin in reach, waits the 6 seconds it looks at it, and picks up what it throws. Stops when an enemy comes near. Several piglins trade at once. Says what came of it: ender pearls (2 to 4 of them, but only about 1 trade in 47: endermen are the way to get pearls), obsidian, fire resistance, string, iron nuggets and more. Never opens a chest or mines gold near them, and neither should you.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} gold, how many ingots to spend at most. Defaults to 8.
     * @param {string} wanted, stop as soon as one of this item came, like "ender_pearl". Defaults to spending all.
     * @param {number} seconds, the time limit. Defaults to 180.
     * @returns {Promise<boolean>} true if anything was traded, or with wanted, if that came.
     * @example
     * await skills.barterWithPiglins(bot, 16, 'ender_pearl');
     **/
    const have = () => count(bot, 'gold_ingot');
    if (!have()) {
        log(bot, 'No gold ingots to trade.');
        return false;
    }
    if (!await wearGold(bot)) {
        log(bot, 'Not wearing gold, and no gold armour carried: piglins would attack. Craft golden_boots (4 ingots) or a golden_helmet (5) first.');
        return false;
    }
    return await inPeace(bot, 'the piglins to trade', seconds * 1000, [], () => barter(bot, gold, wanted, seconds, have));
}

async function barter(bot, gold, wanted, seconds, have) {
    const counts = () => world.getInventoryCounts(bot);
    const start = counts(), first = have();
    const busy = new Map(); // piglin id -> until when it looks at its ingot
    const grown = (range) => mobs(bot, ['piglin'], range).filter(e => !mc.isBabyPiglin(e) && !mc.isHostile(e));
    const free = (range) => grown(range).filter(e => !(busy.get(e.id) > Date.now()));
    const came = () => wanted && (counts()[wanted] ?? 0) > (start[wanted] ?? 0);
    const lying = () => Object.values(bot.entities).filter(e => e.name === 'item' && e.position.distanceTo(bot.entity.position) < 6);
    const end = Date.now() + seconds * 1000, tried = new Map(); // drops, and how often each was gone for
    let given = 0, why = '', refused = 0, waited = 0;
    while (!bot.interrupt_code) {
        if (Date.now() > end) { why = 'time is up'; break; }
        if (came()) { why = `got ${wanted}`; break; }
        if (!wearsGold(bot) && !await wearGold(bot)) { why = 'the gold armour is gone'; break; }
        if (mobs(bot, ['piglin', 'piglin_brute'], 12).some(e => mc.isHostile(e))) { why = 'a piglin has turned on me'; break; }
        // self_defense is paused in here: with anything else after the bot this ends, and the modes are back
        const foe = world.getNearestEntityWhere(bot, e => mc.isHostile(e) && clearLine(bot, eyeOf(bot), e.position.offset(0, (e.height ?? 1.8) * 0.85, 0)), 8);
        if (foe || bot.health < 10) { why = foe ? `a ${foe.name} is ${Math.round(foe.position.distanceTo(bot.entity.position))} blocks away` : `only ${bot.health.toFixed(0)} health`; break; }
        // on a slow server it looks at the ingot, in its other hand, for longer than the 6 seconds. And what it throws takes a moment to be seen
        if ([...busy].some(([id, until]) => until > Date.now() || (until + 8000 > Date.now() && bot.entities[id]?.equipment?.[1]?.name === 'gold_ingot'))) waited = Date.now();
        const waiting = Date.now() - waited < 600;
        // one that does not come after two tries lies out of reach, or the inventory is full
        const drop = lying().find(e => !(tried.get(e.id) >= 2) && bot.entity.position.distanceTo(e.position) > 1.2);
        if ((given >= gold || !have()) && !waiting && !drop) { why = 'gold spent'; break; }
        const next = given < gold && have() ? free(3)[0] : null;
        if (next) {
            const before = have();
            await within(1000, () => bot.equip(bot.registry.itemsByName.gold_ingot.id, 'hand'));
            await bot.lookAt(next.position.offset(0, 1.4, 0), true);
            await within(1000, () => bot.useOn(next));
            for (let i = 0; i < 12 && have() === before; i++) await sleep(50);
            // one that does not take it is let be for a while
            if (have() < before) { given++; busy.set(next.id, Date.now() + 7000); }
            else { busy.set(next.id, Date.now() + 1500); if (++refused > 20) { why = 'they take no gold'; break; } }
            continue;
        }
        if (drop) {
            tried.set(drop.id, (tried.get(drop.id) ?? 0) + 1);
            await walk(bot, new pf.goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 1), 4000);
            // the last step is onto it
            if (alive(bot, drop) && bot.entity.position.distanceTo(drop.position) < 2.5) await stepTo(bot, new Vec3(drop.position.x, bot.entity.position.y, drop.position.z), 900, 0.3);
            await sleep(200);
            continue;
        }
        if (waiting) { await sleep(150); continue; }
        const far = free(32)[0];
        if (!far) { why = grown(32).length ? 'the piglins are busy' : 'no grown piglin within 32 blocks'; break; }
        await walk(bot, new pf.goals.GoalNear(far.position.x, far.position.y, far.position.z, 2), 12000);
        if (alive(bot, far) && far.position.distanceTo(bot.entity.position) > 4) busy.set(far.id, Date.now() + 5000);
        if (++refused > 20) { why = 'could not get to a piglin'; break; }
    }
    bot.pathfinder.setGoal(null);
    const after = counts();
    const got = Object.keys(after).filter(name => name !== 'gold_ingot' && after[name] > (start[name] ?? 0)).map(name => `${after[name] - (start[name] ?? 0)} ${name}`);
    log(bot, `Bartering over (${why || 'interrupted'}): ${first - have()} gold ingots for ${got.join(', ') || 'nothing'}. ${have()} ingots left.`);
    return wanted ? !!came() : got.length > 0;
}

// ---- finding the way ----

const LOOKED_FOR = {
    fortress: ['nether_bricks', 'nether_brick_fence'],
    warped_forest: ['warped_nylium', 'warped_stem'],
    crimson_forest: ['crimson_nylium', 'crimson_stem'],
    bastion: ['polished_blackstone_bricks', 'gilded_blackstone'],
};

/** The nearest block of a place looked for, in what the bot has loaded. */
function placeInSight(bot, what) {
    const ids = LOOKED_FOR[what].map(name => bot.registry.blocksByName[name]?.id).filter(id => id !== undefined);
    const found = findSeenBlocks(bot, { matching: ids, maxDistance: 128, count: 24 });
    // a few blocks alone may be a ruined portal's, or a player's
    return found.length >= 12 ? found[0] : null;
}

/** Notes where each of the places is that are in sight now, also those not looked for: the forest seen on the way to a fortress is the next to go to. */
function notePlaces(bot, places) {
    for (const kind of Object.keys(LOOKED_FOR)) {
        const place = placeInSight(bot, kind);
        if (place && (!places[kind] || place.distanceTo(bot.entity.position) < places[kind].distanceTo(bot.entity.position))) places[kind] = place.clone();
    }
}
const placesSeen = (bot, but) => Object.entries(bot.nether_search?.places ?? {}).filter(([kind]) => kind !== but).map(([kind, p]) => `${kind} at ${at(p)}`).join(', ');

export function noteChunks(bot, seen, looked = (cx, cz) => sight.chunkSeen(bot, cx, cz)) {
    // (what is loaded further off was not looked at by one who sees 64 blocks)
    // (r4) and of what is loaded near by, a chunk counts as looked at when something of it was in view: behind a wall of the Nether it was
    // struck off as searched, though nothing of it had been seen (sight.js chunkSeen; all of them on xray)
    const { x, z } = bot.entity.position, r = isHonest() ? 4 : 8;
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
        const cx = Math.floor(x / 16) + dx, cz = Math.floor(z / 16) + dz;
        if (!seen.has(`${cx},${cz}`) && bot.world.getColumn(cx, cz) && looked(cx, cz)) seen.add(`${cx},${cz}`);
    }
}

/** Alight, and out of the lava: nothing puts it out in the Nether, so it closes itself in where it is, eats, and burns out there instead of on the way. */
const alight = (bot) => burning(bot) && !bot.entity.isInLava;
/** Fire in the bot's own two cells: it burns on in there however well the walls are closed. */
const inFire = (bot) => [cellOf(bot), up(cellOf(bot))].some(p => /^(soul_)?fire$/.test(bot.blockAt(p, false)?.name ?? ''));
async function sitOutFire(bot) {
    const health = bot.health;
    let down = false, left = false;
    await inPeace(bot, 'the fire to go out', 45000, [], async () => {
        // the fire that set it alight may stand in its own cell or beside it (a ghast's, netherrack alight): out first, or it is walled in with it
        await douse(bot);
        await sealIn(bot, 4000);
        for (const end = Date.now() + 16000; alight(bot) && !bot.interrupt_code && Date.now() < end;) {
            await douse(bot);
            // a fire in its own place that does not go out, or low health where the cell did not close: down out of it, once.
            // Where that is no way either it is broken off, and the walk takes it out of the fire
            if (inFire(bot) || (bot.health < 8 && !isSheltered(bot))) {
                if (!down) { down = true; await burrow(bot); }
                if (inFire(bot)) { left = true; break; }
                // low and still open after that: nobody defends it in here, so it is broken off and the reflexes have it again
                if (bot.health < 8 && !isSheltered(bot)) { left = true; break; }
            }
            if (bot.food < 20) await eat(bot);
            await sleep(200);
        }
        if (isSheltered(bot) && bot.health < 14 && mealsOf(bot)) await recover(bot, 14, Date.now() + 20000);
    });
    trace(bot, `search: ${left ? 'left a fire that did not go out, or a cell that did not close' : 'burned out'} at ${at(bot.entity.position)}, ${isSheltered(bot) ? 'closed in' : 'not closed in'}${down ? ', gone down' : ''}, health ${health.toFixed(1)} to ${bot.health.toFixed(1)}`);
}

// ---- (r4, 29 Dec) no log is built with, and no way begins with too few blocks ----
// A search for the warped forest laid 10 oak logs, 7 planks and 38 cobbled deepslate in 97 s, and stood on a bridge of logs with fireballs
// about. The logs were laid by the pathfinder's own bridging: its list of what it builds with names every log and stem, after the planks
// (patches/mineflayer-pathfinder+2.4.5.patch, lines 1626 to 1631). That file is not changed here: for the jobs of the Nether the logs are
// kept out of it by bot.reserved_blocks, which it asks, and made into planks while there is little else. Ten logs are forty planks.
const LOG = /_(log|stem|wood|hyphae)$/;
// (craft: how planks are made, craftRecipe when null: a test plays it. kept: logs that stay logs with under 4 sticks in the pack, for the
// sticks and the table of the next stone pickaxes, which makeStonePickaxe makes of them. low: the other blocks under which logs are sawn)
export const WOOD = { craft: null, kept: 1, low: 32, minutes: 10 };
/** The logs that may be sawn, with how many of each: all but the one kept for sticks. */
export function sawable(bot) {
    const logs = bot.inventory.items().filter(i => LOG.test(i.name)).map(i => ({ name: i.name, count: i.count }));
    let keep = count(bot, 'stick') >= 4 ? 0 : WOOD.kept;
    for (const log of logs) { const held = Math.min(keep, log.count); log.count -= held; keep -= held; }
    return logs.filter(log => log.count > 0);
}
/** Planks out of logs, by hand: no table is needed. Returns how many crafts were made, each of one log into four planks. */
export async function planksFromLogs(bot, most = Infinity) {
    let made = 0;
    for (const log of sawable(bot)) for (let i = 0; i < log.count && made < most && !bot.interrupt_code; i++) {
        if (!await (WOOD.craft ?? craftRecipe)(bot, log.name.replace(/^stripped_/, '').replace(LOG, '_planks'), 1)) break;
        made++;
    }
    return made;
}
/** Before a way that the pathfinder may bridge: every log is kept out of its bridges, and with few other blocks the logs are sawn first. */
export async function woodForWay(bot) {
    bot.reserved_blocks ??= new Map();
    for (const item of bot.inventory.items()) if (LOG.test(item.name)) bot.reserved_blocks.set(item.name, Date.now() + WOOD.minutes * 60000);
    return fillerCount(bot) < WOOD.low ? await planksFromLogs(bot) : 0;
}
// (r4, 29 Dec) blocks before a way out of the fortress to a forest: lane B set out for the warped forest with 38 cobbled deepslate
export const LEAVE_BLOCKS = 64, LEAVE_FILL = 128, LEAVE_LEAST = 40;
/** What a search that is not for a fortress does about its blocks before it sets out: 'go', 'fill' (rock is taken first), or 'stop' (too few, and said once in five minutes). */
export function leaveCheck({ what, blocks, filled = false, told_ago = Infinity }) {
    if (what === 'fortress' || blocks >= LEAVE_BLOCKS) return 'go';
    if (!filled) return 'fill';
    return blocks < LEAVE_LEAST && told_ago >= TOLD_MS ? 'stop' : 'go';
}

// ---- (r4, 29 Dec) a leg of a search is walked, and dug only where there is no way on foot ----
// (io: what a leg does in the world. A test plays it.)
export const SEARCH_WAY = { io: null };
export const FOOT_GAIN = 8, DETOUR_OFF = 50, DETOUR_FAR = 32, DUG_MOST = 24, FOOT_MS = 20000, DUG_MS = 25000;
/** The two detours of a leg: to each side of its line by DETOUR_OFF degrees, DETOUR_FAR blocks on at the most. */
export function detours(me, leg) {
    const far = Math.min(DETOUR_FAR, Math.hypot(leg.x - me.x, leg.z - me.z)), line = Math.atan2(leg.z - me.z, leg.x - me.x);
    return [1, -1].map(side => { const a = line + side * DETOUR_OFF * Math.PI / 180; return new Vec3(Math.round(me.x + far * Math.cos(a)), me.y, Math.round(me.z + far * Math.sin(a))); });
}
/**
 * One leg of a search. On foot toward it; where that gets on by fewer than FOOT_GAIN blocks, on foot by a detour to each side; and only when
 * none of the three got on, the walk that digs and bridges, for DUG_MOST blocks dug at the most. That one says why and how long it was, and
 * the next leg begins on foot again.
 * @param {object} io - me, stop, say, foot(goal), dig(goal, most): the last returns {dug, laid}.
 * @returns {Promise<{how: 'foot'|'detour'|'dug'|'stopped', dug?: number, laid?: number}>}
 */
export async function searchLeg(leg, io) {
    const from = io.me(), moved = () => Math.hypot(io.me().x - from.x, io.me().z - from.z);
    const goals = [leg, ...detours(from, leg)];
    for (const goal of goals) {
        await io.foot(goal);
        if (io.stop()) return { how: 'stopped' };
        if (moved() >= FOOT_GAIN) return { how: goal === leg ? 'foot' : 'detour' };
    }
    const { dug, laid } = await io.dig(leg, DUG_MOST);
    io.say(`Tunnelled and bridged toward (${Math.round(leg.x)}, ${Math.round(leg.z)}): ${dug} blocks dug, ${laid} laid, ${Math.round(moved())} blocks on. The reason: no way on foot got ${FOOT_GAIN} blocks on from (${Math.floor(from.x)}, ${Math.floor(from.y)}, ${Math.floor(from.z)}), straight or by a detour to either side. The next leg is on foot again.`);
    return { how: 'dug', dug, laid };
}
/** The walk of a search on foot: nothing dug, nothing laid, no gap jumped, off lava, drops as the other walks of the Nether take them. */
function footMoves(bot) {
    const mv = new pf.Movements(bot);
    mv.canDig = false; mv.allow1by1towers = false; mv.scafoldingBlocks = []; mv.allowParkour = false;
    let cells = new Map();
    const look = (x, y, z) => { const key = `${x},${y},${z}`; if (!cells.has(key)) cells.set(key, bot.blockAt(new Vec3(x, y, z), false)); return cells.get(key); };
    look.reset = () => { cells = new Map(); };
    guardMovements(mv, look, { ledges: true });
    return mv;
}

/**
 * (v5, key long_way) To a far place in legs of about 56 blocks, along the points the bot walked before where they lead there (long_way.js).
 * (v481plus) Here only for tour_ends: no trail is recorded in this build, so each leg goes straight toward the place.
 * Each leg is a leg of a search: on foot, by a detour to each side, and dug through for a short way only where none of those got on.
 * It ends there, when no leg gets on, or after 4 minutes, and its answer says which.
 * @param {object} [o] - near: blocks from the place that count as there; until: what else ends it (the place in sight); ms: its clock.
 * @returns {Promise<{there: boolean, why: string, legs: number, left: number, by_trail: number, ms: number}>}
 */
async function goLongWay(bot, to, { near = 24, until = null, ms = LONG_MS } = {}) {
    // (under 10 health it ends, as a search does: this walk carries the rods and the pearls)
    const end = Date.now() + ms, stop = () => (bot.interrupt_code ? 'interrupted' : until?.() ? 'in sight' : bot.health < 10 ? `health ${Math.floor(bot.health)}: heal first` : '');
    const walk = async (start, most_ms, more = () => false) => {
        let over = false;
        const went = start().catch(() => {}).finally(() => { over = true; });
        const leg_end = Math.min(end, Date.now() + most_ms);
        while (!over && Date.now() < leg_end && !stop() && !more()) await sleep(50);
        // (v5, B8) cut: the walk and the dig are stopped, and nothing is waited for
        if (bot.interrupt_code) { cutNow(bot); return; }
        for (const give_up = Date.now() + GIVE_UP_MS; !over && Date.now() < give_up && !bot.interrupt_code;) { bot.pathfinder.setGoal(null); await sleep(100); }
        if (bot.interrupt_code) { cutNow(bot); return; }
        if (over) await went;
    };
    const goalOf = (goal) => (goal.y === null || goal.y === undefined ? new pf.goals.GoalNearXZ(goal.x, goal.z, 4) : new pf.goals.GoalNear(goal.x, goal.y, goal.z, 3));
    const io = {
        me: () => bot.entity.position.clone(), now: () => Date.now(), stop, trail: () => trailOf(bot),
        leg: async (goal) => {
            if (bot.interrupt_code) return;
            await woodForWay(bot);
            if (bot.interrupt_code) return;
            await searchLeg(goal, {
                me: () => bot.entity.position.clone(), stop: () => !!stop(), say: (text) => log(bot, text),
                foot: (g) => { const was = bot.health; return walk(async () => { bot.pathfinder.setMovements(footMoves(bot)); await bot.pathfinder.goto(g === goal ? goalOf(goal) : new pf.goals.GoalNearXZ(g.x, g.z, 4)); }, LONG_FOOT_MS, () => !!legCut({ was, health: bot.health })); },
                dig: async (g, most) => {
                    let dug = 0;
                    const had = fillerCount(bot), count_dug = () => { dug++; };
                    bot.on('diggingCompleted', count_dug);
                    bot.keep_off_lava = true;
                    try { await walk(() => goToGoal(bot, new pf.goals.GoalNearXZ(g.x, g.z, 6)), DUG_MS, () => dug >= most); } finally { bot.keep_off_lava = false; bot.removeListener('diggingCompleted', count_dug); }
                    return { dug, laid: Math.max(0, had - fillerCount(bot)) };
                },
            });
            if (alight(bot) && !bot.interrupt_code) await sitOutFire(bot);
        },
    };
    const over = await longWay(to, io, { near, ms });
    console.log(`LONG WAY: ${bot.username} to ${at(to)} ${over.there ? 'there' : `not there (${over.why})`}, ${over.legs} legs, ${over.by_trail} along the trail, ${(over.ms / 1000).toFixed(0)} s, ${over.left} blocks left, at ${at(bot.entity.position)}`);
    return over;
}
const LONG_FOOT_MS = 25000;

export async function findInNether(bot, what='fortress', seconds=240) {
    /**
     * Look for a place in the Nether: walks on to where nothing has been seen yet, and stops when it is in sight. Remembers what it has seen, so calling it again goes on with the search. There is a fortress or a bastion in every 432 by 432 blocks, a fortress in 2 of 5. Wear gold armour, carry food and 30 blocks or more.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} what, "fortress", "warped_forest" (endermen), "crimson_forest" (hoglins, food) or "bastion".
     * @param {number} seconds, the time limit. Defaults to 240.
     * @returns {Promise<Vec3 | null>} the nearest block of it, or null if it was not found in the time.
     * @example
     * let place = await skills.findInNether(bot, 'warped_forest');
     * if (place) await skills.goToPosition(bot, place.x, place.y + 1, place.z, 3);
     **/
    const place = await lookInNether(bot, what, seconds);
    // (r4, 4.8) food is said after the search's own answer, as advice: it stops the search no more
    const meat = what === 'crimson_forest' || bot.interrupt_code ? null : await foodAdvice(bot);
    if (meat) log(bot, meat);
    return place;
}
async function lookInNether(bot, what, seconds) {
    if (!Object.hasOwn(LOOKED_FOR, what)) {
        log(bot, `Can not look for ${what}, only for ${Object.keys(LOOKED_FOR).join(', ')}.`);
        return null;
    }
    if (!String(bot.game.dimension).includes('nether')) {
        log(bot, 'Not in the Nether.');
        return null;
    }
    await wearGold(bot);
    // (r4) before the search for a fortress begins: blocks, of the netherrack about, while it is quiet. The way to one 52 blocks off took about 120,
    // five rods another 60, and one stood at the fortress with 22, where magma cubes cut every tunnel
    if (blocksFirst(what, fillerCount(bot), !!bot.search_stocked)) {
        const had = fillerCount(bot);
        await fetchBlocks(bot, SEARCH_BLOCKS, 60, `The way to a fortress and the blazes take about ${SEARCH_BLOCKS} blocks`);
        // (r4 swarm) stocked only when the stock is there: it was booked before the fetch, and a fetch that got nothing was never made again
        if (fillerCount(bot) >= SEARCH_FROM) bot.search_stocked = true;
        if (bot.interrupt_code) return null;
        if (fillerCount(bot) > had) log(bot, `Took ${fillerCount(bot) - had} netherrack before the search: ${fillerCount(bot)} blocks now.`);
        else log(bot, `No netherrack could be taken here in peace: ${had} blocks for the way, fewer than the ${SEARCH_FROM} it should begin with. Take some as soon as rock is beside you.`);
    }
    const end = Date.now() + seconds * 1000;
    const search = bot.nether_search ??= { seen: new Set(), failed: [], heading: null };
    search.places ??= {};
    // seen before, on the way to something else
    const known = search.places[what];
    if (known && !placeInSight(bot, what)) {
        if (known.distanceTo(bot.entity.position) > 24) {
            log(bot, `A ${what} was seen before: nearest block at ${at(known)}, ${Math.round(known.distanceTo(bot.entity.position))} blocks from here. Go there; if it is not what you need, call this again there and the search goes on.`);
            return known;
        }
        delete search.places[what];
    }
    const from = bot.entity.position.clone();
    let legs = 0, noted = 0;
    const noteAll = () => { if (Date.now() - noted > 3000) { notePlaces(bot, search.places); noted = Date.now(); } };
    const also = () => { const others = placesSeen(bot, what); return others ? ` Seen on the way too: ${others}.` : ''; };
    while (!bot.interrupt_code) {
        noteChunks(bot, search.seen);
        noteAll();
        // (r4) the search for food ends where a fortress is near: once in five minutes, so that it can be asked for again and goes on then
        const rods_first = what === 'crimson_forest' && Date.now() - (bot.fortress_told ?? -Infinity) >= TOLD_MS ? fortressFirst(bot) : null;
        if (rods_first) { bot.fortress_told = Date.now(); log(bot, `${legs ? 'Stopped looking' : 'Not looking'} for a crimson forest. ${fortressFirstLine(bot, rods_first)} If you want the forest all the same, give this again.${also()}`); return null; }
        const place = placeInSight(bot, what);
        if (place) {
            const spawners = what !== 'fortress' ? [] : findSeenBlocks(bot, { matching: bot.registry.blocksByName.spawner.id, maxDistance: 128, count: 4 });
            log(bot, `Found a ${what}: nearest block at ${at(place)}, ${Math.round(place.distanceTo(bot.entity.position))} blocks away.${spawners.length ? ` Spawners at ${spawners.map(at).join(', ')}.` : ''}${also()}`);
            return place;
        }
        if (Date.now() > end || bot.health < 10) break;
        // (r4 swarm) between two legs the walk's own guard does not run: the first piglin blow of 4.5B came here, while a pickaxe was crafted at
        // the edge. So the same question is asked before each leg, and it stands the mob off first or ends
        let foe = null;
        try { foe = bridgeFoe(bot); } catch (err) { /* nothing to be read here: on */ }
        if (foe && !await standOffBridge(bot, foe)) { log(bot, `Stopped the search for a ${what} after ${legs} legs: a ${foe.mob?.name} stays near at an edge.${also()}`); return null; }
        if (bot.interrupt_code) break;
        // a search digs its way through the rock for a long time: a new pickaxe before the last one is gone
        await freshPickaxe(bot, { shut: isSheltered(bot) });
        if (bot.interrupt_code) break;
        // (r4) none could be made: the search ends while there is a pickaxe for the way home
        if (pickaxesShort(bot)) { log(bot, `Stopped the search for a ${what} after ${legs} legs: ${pickaxesShort(bot)}.${bot.pick_why ? ` Why none was made: ${bot.pick_why}.` : ''}${also()}`); return null; }
        // (r4, 29 Dec) no log goes into a bridge, and the blocks are filled up on the way where rock is at hand and nobody is near
        await woodForWay(bot);
        // a way to a forest begins with 64 blocks or more: under that, rock is taken first, and with under 40 after it the way is not begun.
        // That is said once in five minutes: asked again, it goes
        if (leaveCheck({ what, blocks: fillerCount(bot) }) === 'fill') {
            const had = fillerCount(bot);
            await fetchBlocks(bot, legs ? LEAVE_BLOCKS + 32 : LEAVE_FILL, legs ? 20 : 60, `The way to a ${what} takes about ${LEAVE_FILL} blocks`);
            if (bot.interrupt_code) break;
            const now = fillerCount(bot);
            if (!legs && leaveCheck({ what, blocks: now, filled: true, told_ago: Date.now() - (bot.leave_told ?? -Infinity) }) === 'stop') {
                bot.leave_told = Date.now();
                log(bot, `Not setting out for a ${what} with ${now} blocks${now > had ? ` (${had} before)` : ''}: the way bridges and closes cells, and with under ${LEAVE_LEAST} it ends on a bridge with nothing left. No rock could be taken here in peace. Mend it with one command: collectBlocks, type "netherrack" (or "blackstone", or "nether_bricks" where there is nothing else), num ${LEAVE_FILL - now}, max_seconds 60, from solid ground. Then this again. Given again without them, it goes all the same.`);
                return null;
            }
            if (now > had) log(bot, `Took ${now - had} blocks for the way: ${now} now.`);
        }
        const leg = nextLeg(search.seen, bot.entity.position, search.heading, search.failed);
        if (!leg) { search.failed = []; break; }
        const began = bot.entity.position.clone(), leg_began = Date.now();
        legs++;
        // what ends a leg before it is there: the place in sight, fire, a fortress near. (r4, 4.8) Not a hoglin: food stops no search
        const ends = () => bot.interrupt_code || Date.now() > end || alight(bot) || !!placeInSight(bot, what)
            || (what === 'crimson_forest' && Date.now() - (bot.fortress_told ?? -Infinity) >= TOLD_MS && !!fortressFirst(bot));
        // a walk, watched: it is called off when the leg ends or its time is up, and what is seen on it is written down
        const watched = async (start, ms, more = () => false) => {
            let over = false;
            const walk = start().catch(() => {}).finally(() => { over = true; });
            const leg_end = Math.min(end, Date.now() + ms);
            while (!over && Date.now() < leg_end && !ends() && !more()) {
                noteChunks(bot, search.seen);
                noteAll();
                for (let i = 0; i < 10 && !over && !bot.interrupt_code; i++) await sleep(100);
            }
            // (v5, B8) cut: the walk and the dig are stopped, and nothing is waited for
            if (bot.interrupt_code) { cutNow(bot); return; }
            // a walk tries again by itself until its goal is taken away
            for (const until = Date.now() + GIVE_UP_MS; !over && Date.now() < until && !bot.interrupt_code;) { bot.pathfinder.setGoal(null); await sleep(100); }
            if (bot.interrupt_code) { cutNow(bot); return; }
            if (over) await walk;
        };
        // (r4, 29 Dec) on foot first, straight and by two detours, and nothing is dug or laid on those; only where none of them got on, the
        // walk that digs and bridges, for a short way, with its reason and its length said. Lane B went under the crimson forest by tunnel
        await searchLeg(leg, SEARCH_WAY.io?.(bot) ?? {
            me: () => bot.entity.position.clone(), stop: ends, say: (text) => log(bot, text),
            foot: (goal) => watched(async () => { bot.pathfinder.setMovements(footMoves(bot)); await bot.pathfinder.goto(new pf.goals.GoalNearXZ(goal.x, goal.z, 8)); }, FOOT_MS),
            dig: async (goal, most) => {
                let dug = 0;
                const had = fillerCount(bot), count = () => { dug++; };
                bot.on('diggingCompleted', count);
                bot.keep_off_lava = true;
                try { await watched(() => goToGoal(bot, new pf.goals.GoalNearXZ(goal.x, goal.z, 8)), DUG_MS, () => dug >= most); } finally { bot.keep_off_lava = false; bot.removeListener('diggingCompleted', count); }
                return { dug, laid: Math.max(0, had - fillerCount(bot)) };
            },
        });
        // (r4) a mob at the bridge or the edge that did not go: the search ends there and says so, and no next leg bridges on beside it
        if (!bot.interrupt_code && (bot.bridge_stopped?.at ?? 0) >= leg_began) { log(bot, `Stopped the search for a ${what} after ${legs} legs.${also()}`); return null; }
        if (alight(bot) && !bot.interrupt_code) await sitOutFire(bot);
        if (bot.entity.position.xzDistanceTo(began) < 20) search.failed.push(`${Math.floor(leg.x / 16)},${Math.floor(leg.z / 16)}`);
        else search.heading = Math.atan2(bot.entity.position.z - began.z, bot.entity.position.x - began.x);
    }
    log(bot, `No ${what} found yet: ${legs} legs, ${Math.round(from.distanceTo(bot.entity.position))} blocks from where I started, ${search.seen.size} chunks seen in all, ${bot.health.toFixed(0)} health. Call it again to go on: it walks in the open and digs only where it finds no way on foot, so dig no tunnel for the search yourself.${also()}`);
    return null;
}

export async function returnToPortal(bot, x=null, y=null, z=null) {
    /**
     * Go to the Nether portal and through it, to the other dimension. Without coordinates: the nearest one in sight, or the one the bot came out of here.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} x, the x coordinate of the portal, if you know it.
     * @param {number} y, the y coordinate of the portal.
     * @param {number} z, the z coordinate of the portal.
     * @returns {Promise<boolean>} true if the bot is in the other dimension.
     * @example
     * await skills.returnToPortal(bot, 100, 64, 100);
     **/
    const dimension = bot.game.dimension;
    const target = x !== null && y !== null && z !== null ? new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)) : portalInSight(bot, 128) ?? bot.known_portals?.[dimension];
    if (!target) {
        log(bot, 'No portal in sight and none remembered here. Look in your notes for its coordinates, go near it, and do this again.');
        return false;
    }
    if (String(dimension).includes('nether')) {
        // what was collected is kept out of the walk's bridges for five minutes, and for this way it was collected
        for (const name of [...(bot.reserved_blocks?.keys() ?? [])]) if (FILLER.test(name)) bot.reserved_blocks.delete(name);
        await woodForWay(bot); // (r4, 29 Dec) no log into a bridge on the way back either
        await wearGold(bot);
    }
    for (let tries = 0; tries < 4 && !bot.interrupt_code; tries++) {
        const portal = portalInSight(bot, 48);
        const to = portal && portal.distanceTo(target) < 24 ? portal : target;
        if (portal && portal.equals(to) && bot.entity.position.distanceTo(middle(to)) < 4) break;
        try { await goToGoal(bot, new pf.goals.GoalNear(to.x, to.y, to.z, bot.entity.position.distanceTo(to) > 48 ? 24 : 2)); } catch (err) { /* nearer than before, perhaps: again */ }
    }
    const portal = !bot.interrupt_code && portalInSight(bot, 5);
    if (!portal) {
        log(bot, `Did not get to a lit portal at ${at(target)}: at ${at(bot.entity.position)}, ${Math.round(bot.entity.position.distanceTo(target))} blocks from it.`);
        return false;
    }
    for (let tries = 0; tries < 3 && !bot.interrupt_code && bot.game.dimension === dimension; tries++) {
        // who came out of a portal is not taken back while still standing in it: out of it first, then in again
        if (bot.blockAt(cellOf(bot), false)?.name === 'nether_portal') {
            try { await moveAway(bot, 3); } catch (err) { /* no room: another try at standing in it */ }
            await sleep(1000);
        }
        try { await goToGoal(bot, new pf.goals.GoalBlock(portal.x, portal.y, portal.z)); } catch (err) { /* straight at it, then */ }
        if (bot.game.dimension === dimension) await stepTo(bot, middle(portal), 2500, 0.25);
        // four seconds in it, in survival. It stands still for them
        for (let i = 0; i < 80 && !bot.interrupt_code && bot.game.dimension === dimension; i++) await sleep(100);
    }
    const through = bot.game.dimension !== dimension;
    log(bot, through ? `Through the portal: in ${bot.game.dimension} at ${at(bot.entity.position)}.` : `Stood in the portal at ${at(portal)} and was not taken through.`);
    return through;
}

// what stronghold_way.js builds its closed room with
export { solid, count, cellOf, middle, sleep, at, stepTo, putAll, propped, recover, fillerCount, put as layBlock };
