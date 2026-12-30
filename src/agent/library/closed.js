// Under the ground the bot keeps itself shut in: a lid over its head in the shaft, sealed tunnels, walls while it works at one place.
// With an open shaft or tunnel behind it bots were blown up and shot from full health while they dug.
import * as skills from './skills.js';
import * as mc from '../../utils/mcdata.js';
import { besidePlug, fillerOf, placeInTime, walkTunnel } from './digging.js';
import { leavesFor } from './leaf_rule.js';
import { groundAt, hasRoof } from './search.js';
import { declareWait } from './progress.js';
import { findSeenBlocks, isHonest, isKnown, knowsMob, lookAround } from './sight.js';

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const AROUND = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
const NO_WALL = /furnace|chest|_table|barrel|_bed$|door|lever|button|shulker/; // a click on these opens them
const FILLERS = /^(cobblestone|cobbled_deepslate|andesite|diorite|granite|tuff|stone|deepslate|dirt|moss_block|clay|sandstone|red_sandstone)$/; // the last ones: in a lush cave and under a desert there is nothing else
const PLACE_MS = 1200, SEAL_FROM = 20; // blocks to have for a sealed tunnel: with fewer it would stop at once
const DEEP = 6;

/** Waits for something the interrupt can not call off, but no longer than until it comes. Only for a single click or block, never for a walk or a dig. */
export async function letGo(bot, promise, ms = 5000) {
    let timer;
    const cut = new Promise(resolve => { const end = Date.now() + ms; timer = setInterval(() => { if (bot.interrupt_code || Date.now() > end) resolve(null); }, 25); });
    try { return await Promise.race([Promise.resolve(promise).catch(() => null), cut]); } finally { clearInterval(timer); }
}

/** Waits, but not once the bot is cut. */
export async function nap(bot, ms) {
    for (const end = Date.now() + ms; Date.now() < end && !bot.interrupt_code;) await new Promise(resolve => setTimeout(resolve, Math.min(25, Math.max(1, end - Date.now()))));
}

const solid = (bot, cell) => bot.blockAt(cell, false)?.boundingBox === 'block';
export const fillersOf = (bot) => bot.inventory.items().reduce((all, item) => all + (FILLERS.test(item.name) ? item.count : 0), 0);

const NO_LAND = 50; // far enough under the sea, which stands at 62: what is open to the sky down there is a ravine or the mouth of a cave
/** Whether it is under the ground: rock over it, at the foot of a shaft with the ground high above it on most sides, or deeper than any land lies. */
export function isDeep(bot) {
    const me = bot.entity.position.floored?.();
    if (!me) return false;
    if (hasRoof(bot, me) || (me.y < NO_LAND && String(bot.game?.dimension ?? '').includes('overworld'))) return true;
    return SIDES.filter(([x, z]) => (groundAt(bot, me.x + 4 * x, me.z + 4 * z) ?? -Infinity) > me.y + DEEP).length >= 3;
}

/** Puts a block into a cell. Returns whether something solid is in it. */
export async function plug(bot, cell) {
    if (solid(bot, cell)) return true;
    const leaves = leavesFor(bot, cell); // first, where nothing can light them and no water is beside
    for (const [x, y, z] of AROUND) {
        const against = bot.blockAt(cell.offset(x, y, z), false), item = leaves ?? fillerOf(bot);
        if (!item || bot.interrupt_code) return false;
        if (against?.boundingBox !== 'block' || NO_WALL.test(against.name)) continue;
        if (bot.heldItem?.name !== item.name) await letGo(bot, bot.equip(item, 'hand'), PLACE_MS);
        await placeInTime(bot);
        if (bot.interrupt_code) return false;
        await letGo(bot, bot.placeBlock(against, against.position.minus(cell).scaled(-1)), PLACE_MS);
        if (solid(bot, cell)) return true;
    }
    return false;
}

/** The cells round the bot that are open, the one over its head first: what falls down a shaft is the worst. */
export function gaps(bot) {
    const feet = bot.entity.position.floored();
    return [feet.offset(0, 2, 0), ...[1, 0].flatMap(up => SIDES.map(([x, z]) => feet.offset(x, up, z))), feet.offset(0, -1, 0)].filter(cell => !solid(bot, cell));
}

/** Shuts the bot in where it stands. Returns whether it is shut. */
export async function closeIn(bot) {
    for (let i = 0; i < 20 && !bot.entity.onGround && !bot.interrupt_code; i++) await new Promise(resolve => setTimeout(resolve, 50));
    for (const cell of gaps(bot)) {
        if (bot.interrupt_code) return false;
        await plug(bot, cell);
    }
    return !gaps(bot).length;
}

/** In a shaft, after a piece of it: a lid over the head once it is deep enough, and a new one when a side has opened since the last. */
export async function lidOn(bot, from_y, shaft) {
    const feet = bot.entity.position.floored();
    if (shaft.top - feet.y < 3) return;
    let open = !shaft.lid;
    for (let y = feet.y; y <= from_y + 1 && !open; y++) open = SIDES.some(([x, z]) => !solid(bot, feet.offset(x, y - feet.y, z)));
    if (open && fillersOf(bot)) shaft.lid = await closeIn(bot) || solid(bot, feet.offset(0, 2, 0));
}

const CROWD = 2, CROWD_NEAR = 12, MANY = 3, MANY_NEAR = 16;

const BAD = /^sculk|^calibrated_sculk|^(trial_spawner|vault|spawner|chiseled_tuff_bricks|tuff_bricks|waxed_copper_bulb|waxed_oxidized_cut_copper)$/;
/** So far a bot keeps from places it is not to be in: a sculk sensor hears steps for eight blocks, and a spawner wakes at sixteen. */
export const BAD_NEAR = 16;
/** Whether a cell is by sculk or a spawner that it has seen: no way leads there, for no lava either. */
export const isBad = (bot, cell, range = BAD_NEAR) => (bot.bad_places ?? []).some(at => at.distanceTo(cell) < range);

/**
 * Notes what it sees of the deep dark and of rooms with spawners, for good. A bot in full armour sprinted over sculk to its lava and a
 * Warden killed it from full health; another was killed in a trial chamber, which sends out monsters as long as somebody is there.
 * Returns whether there was something new.
 */
export function noteBad(bot, find = findSeenBlocks) {
    const known = bot.bad_places ??= [], me = bot.entity.position;
    const ids = bot.bad_ids ??= Object.values(bot.registry?.blocksByName ?? {}).filter(block => BAD.test(block.name)).map(block => block.id);
    const seen = ids.length ? find(bot, { matching: ids, maxDistance: 40, count: 60 }) : [];
    if (/deep_dark/.test(bot.blockAt(me, false)?.biome?.name ?? '')) seen.push(me.floored());
    let news = false;
    for (const at of seen) if (!known.some(old => old.distanceTo(at) < 4)) { known.push(at); news = true; }
    return news;
}

/** With the shield on the arm and a chestplate on. Fourteen of fifteen deaths on open ways came before both were. */
export function isArmed(bot) {
    const worn = (slot) => bot.inventory.slots?.[slot]?.name ?? '';
    return worn(45) === 'shield' && /^(iron|diamond|netherite)_chestplate$/.test(worn(6));
}

const OPEN_FROM = 0; // the height from which up open ways are taken: iron and coal are there, and below it are the deep dark and most of the lava
/** Whether open ways are taken under the ground: armed, for what lies above y 0, and nowhere near sculk or a spawner. "open_when_armed": false in the profile turns it off. A creeper and a Warden killed bots in full armour on open ways further down. */
export function goesOpen(bot) {
    if (!bot.open_when_armed || bot.entity.position.y < OPEN_FROM || isBad(bot, bot.entity.position, BAD_NEAR + 8)) return false;
    // (r4) under CAVE_HEALTH never, whatever is worn and whatever "caves" says: one went on along open ways at 9 health with nothing to eat
    if ((bot.health ?? 20) < CAVE_HEALTH) return false;
    return oldCaves(bot) ? isArmed(bot) : hasShield(bot);
}

/**
 * (r4) Whether a walk of the pathfinder that is on is to end: under the ground, under CAVE_HEALTH, and going further than a few steps.
 * goesOpen is asked when a way begins. This is for a walk that began in good health, and for those that never ask.
 */
export function walksTooWeak(bot) {
    if (!((bot.health ?? 20) < CAVE_HEALTH) || !bot.pathfinder?.isMoving?.() || !String(bot.game?.dimension ?? '').includes('overworld')) return false;
    const goal = bot.pathfinder.goal, me = bot.entity.position;
    const far = !goal || ![goal.x, goal.z].every(Number.isFinite) || Math.hypot(goal.x - me.x, goal.z - me.z) + Math.abs((Number.isFinite(goal.y) ? goal.y : me.y) - me.y) > WEAK_STEPS;
    return far && isDeep(bot);
}
const WEAK_STEPS = 5; // to a furnace or a table in its own cell it still walks

// "caves" in the profile, for what is searched under the ground. From y 0 up a shield and health do for an open way, unless it is "old".
//   closed - below y 0 only closed ways
//   look   - there too, but from each cave that a tunnel meets it looks out once, from its opening, and shuts it again
//   walk   - below y 0 it walks through caves, with a shield and a chestplate
//   old    - as before there was this choice: caves only from y 0 up, with both, and no look
export const CAVES = ['closed', 'look', 'walk', 'old'];
const oldCaves = (bot) => !CAVES.includes(bot.caves) || bot.caves === 'old';
export const CAVE_HEALTH = 16; // two hard blows, and it can still shut itself in
const hasShield = (bot) => bot.inventory.slots?.[45]?.name === 'shield';
// (r4) on honest sight the biome is known where the bot stands (it reads it as its own coordinates), not at a place it has not been to
const inDeepDark = (bot, cell) => (!isHonest() || cell.distanceTo(bot.entity.position) <= 8) && /deep_dark/.test(bot.blockAt(cell, false)?.biome?.name ?? '');
/** Whether a place under the ground is one no open way leads to: by sculk or a spawner, or in the deep dark. */
export const noCaveFor = (bot, cell) => isBad(bot, cell, BAD_NEAR + 8) || inDeepDark(bot, cell);

/** How a search takes the caves it meets, where the bot is now: 'walk', 'look' or 'closed'. */
export function caveWay(bot) {
    if (goesOpen(bot)) return 'walk';
    if (oldCaves(bot) || (bot.health ?? 20) < CAVE_HEALTH || noCaveFor(bot, bot.entity.position)) return 'closed';
    if (bot.entity.position.y >= OPEN_FROM) return 'look';
    return bot.caves === 'walk' && bot.open_when_armed && isArmed(bot) ? 'walk' : bot.caves === 'closed' ? 'closed' : 'look';
}

const ROOMY = 6; // open cells round an opening that make a cave of it, and not a hole in the rock
/** Whether an opening leads into something with room in it, as far as was seen. */
export function isRoomy(bot, cell) {
    let open = 0;
    for (let x = -2; x <= 2; x++) for (let y = -1; y <= 1; y++) for (let z = -2; z <= 2; z++) {
        const at = cell.offset(x, y, z), block = bot.blockAt(at, false);
        if (block?.boundingBox === 'empty' && !/water|lava/.test(block.name) && isKnown(bot, at)) open++;
    }
    return open >= ROOMY;
}

const FOE_BY = 8; // blocks: with an enemy so near nobody puts its head out
/**
 * Out of the closed tunnel into the opening of a cave that was walled up beside it, a look all round, back, and shut again. From inside
 * the tunnel a hole of one block shows a small part of the cave only. Not beside a liquid, nor with an enemy by. Returns whether it looked.
 */
export async function peekOut(bot, { dig = cell => skills.breakBlockAt(bot, cell.x, cell.y, cell.z), look = () => lookAround(bot), walk = cell => skills.goToPosition(bot, cell.x + 0.5, cell.y, cell.z + 0.5, 0) } = {}) {
    const feet = bot.entity.position.floored(), plugged = (cell) => !!bot.cave_plugs?.has(`${cell.x},${cell.y},${cell.z}`);
    const liquid = (cell) => AROUND.some(([x, y, z]) => /water|lava/.test(bot.blockAt(cell.offset(x, y, z), false)?.name ?? ''));
    const door = SIDES.map(([x, z]) => feet.offset(x, 0, z)).find(cell => [cell, cell.offset(0, 1, 0)].some(plugged) && ![cell, cell.offset(0, 1, 0)].some(liquid));
    if (!door || !canSeal(bot) || enemyNear(bot, FOE_BY)) return false;
    try {
        for (const up of [1, 0]) if (!bot.interrupt_code && solid(bot, door.offset(0, up, 0))) await dig(door.offset(0, up, 0));
        if (bot.interrupt_code) return false;
        look();
        if (solid(bot, door.offset(0, -1, 0)) && ![door, door.offset(0, 1, 0)].some(cell => solid(bot, cell)) && !enemyNear(bot, FOE_BY)) {
            await walk(door);
            for (let i = 0; i < 3 && !bot.interrupt_code && !enemyNear(bot, FOE_BY); i++) { look(); await nap(bot, 150); }
            if (!bot.interrupt_code) await walk(feet);
        }
    } finally {
        // an interrupt lets no block be placed: whoever cuts it finds the opening beside it, as with every tunnel that is cut
        if (!bot.interrupt_code) { for (const up of [1, 0]) await plug(bot, door.offset(0, up, 0)); await closeIn(bot); }
    }
    return true;
}

const CAVE_CELLS = 3, OFF_WAY = 1.5, LEG_BEGUN = 3;
/**
 * (r4, 29 Dec) What an open tunnel has broken into: the nearest open cell within two blocks that is none of the leg it digs (from: where that began),
 * when there are three such or more. A sealed leg is told of a cave by the wall it puts up; an open one puts up none, and went on past.
 */
export function caveBeside(bot, from) {
    const feet = bot.entity.position.floored(), a = from.floored(), way = feet.minus(a), len = way.x * way.x + way.y * way.y + way.z * way.z;
    if (len < LEG_BEGUN * LEG_BEGUN) return null; // round its start is the leg before it
    const off = (cell) => cell.distanceTo(a.plus(way.scaled(Math.max(0, Math.min(1, cell.minus(a).dot(way) / len)))));
    const open = [];
    for (let x = -2; x <= 2; x++) for (let y = -1; y <= 2; y++) for (let z = -2; z <= 2; z++) {
        const cell = feet.offset(x, y, z), block = bot.blockAt(cell, false);
        if (block?.boundingBox === 'empty' && !/water|lava/.test(block.name) && isKnown(bot, cell) && off(cell) > OFF_WAY) open.push(cell);
    }
    return open.length >= CAVE_CELLS ? open.sort((p, q) => p.distanceTo(feet) - q.distanceTo(feet))[0] : null;
}

/**
 * (r4, 29 Dec) Into the mouth of a cave that a bot may walk in: the wall of a sealed leg over it is opened, a look, a step into it where one can stand, a
 * look all round from there, and it stays open: the cave is the next leg. Not beside a liquid, nor with an enemy by. Returns whether it looked.
 * peekOut wants a plug of a closed tunnel right beside the feet, and a bot that walks caves digs no such tunnel: seven caves were met and none looked into.
 */
export async function stepIn(bot, cave, { dig = cell => skills.breakBlockAt(bot, cell.x, cell.y, cell.z), look = () => lookAround(bot), walk = cell => skills.goToPosition(bot, cell.x + 0.5, cell.y, cell.z + 0.5, 0) } = {}) {
    const feet = bot.entity.position.floored();
    const liquid = (cell) => [[0, 0, 0], ...AROUND].some(([x, y, z]) => /water|lava/.test(bot.blockAt(cell.offset(x, y, z), false)?.name ?? ''));
    if (!cave || liquid(cave) || enemyNear(bot, FOE_BY) || crowdNear(bot)) return false;
    if (solid(bot, cave) && !bot.interrupt_code) await dig(cave);
    if (bot.interrupt_code) return false;
    look();
    // where to stand in it: the opening or under it, no more than a step up or two down
    const stand = [0, -1, -2, 1].map(up => cave.offset(0, up, 0)).find(cell => (cell.x !== feet.x || cell.z !== feet.z) && cell.y - feet.y <= 1 && feet.y - cell.y <= 2 &&
        solid(bot, cell.offset(0, -1, 0)) && !solid(bot, cell) && !solid(bot, cell.offset(0, 1, 0)) && !liquid(cell));
    if (stand && !enemyNear(bot, FOE_BY)) {
        await walk(stand);
        for (let i = 0; i < 2 && !bot.interrupt_code && !enemyNear(bot, FOE_BY); i++) { look(); await nap(bot, 150); }
    }
    return true;
}

/** Whether it stands on magma, in water or not. */
// (r4) in the Nether too, where most of it lies: one walked and then shut itself in on it there, and died of the floor. Not in the End
export const onMagma = (bot) => !/end/.test(bot.game?.dimension ?? '') && !!bot.entity?.position && bot.blockAt(bot.entity.position.offset(0, -0.3, 0), false)?.name === 'magma_block';
/**
 * On magma it sneaks, which keeps it from burning, and digs the block away: under water that ends the column of bubbles that holds a
 * bot down. One stood in such a column and burned from full health to nothing in 25 s, while every way out was refused.
 * Looks for itself, also while something else has the bot: the reflexes stood there with it.
 */
export async function offMagma(bot, state) {
    if (!onMagma(bot)) {
        if (state.sneaks) { bot.setControlState('sneak', false); state.sneaks = false; }
        return;
    }
    if (!state.sneaks) state.sneaks = true;
    bot.setControlState('sneak', true);
    if (state.digs) return;
    state.digs = true;
    try {
        const pick = bot.inventory.items().find(item => /_pickaxe$/.test(item.name));
        if (bot.targetDigBlock && bot.targetDigBlock.name !== 'magma_block') bot.stopDigging();
        if (pick && !/_pickaxe$/.test(bot.heldItem?.name ?? '')) await letGo(bot, bot.equip(pick, 'hand'), 1000);
        const under = bot.blockAt(bot.entity.position.offset(0, -0.3, 0), false);
        const beneath = under && bot.blockAt(under.position.offset(0, -1, 0), false);
        if (under?.name === 'magma_block' && beneath && !/lava|^(cave_)?air$/.test(beneath.name)) await letGo(bot, bot.dig(under, true), 8000);
    } catch { /* cut by another dig: once more */ } finally { state.digs = false; }
}
export function watchMagma(bot) {
    if (bot.magma_watch || typeof bot.once !== 'function') return;
    const state = {};
    bot.magma_watch = setInterval(() => { try { offMagma(bot, state).catch(() => {}); } catch { /* between two worlds */ } }, 50);
    bot.magma_watch.unref?.();
    bot.once('end', () => clearInterval(bot.magma_watch));
}

/** Two enemies or more that it knows of near by, three a little further off, or one creeper: that opening is shut, armed or not. A creeper killed a bot with shield, chestplate and leggings at one blow. */
export const crowdNear = (bot) => {
    const about = Object.values(bot.entities).filter(e => e !== bot.entity && e.position && mc.isHostile(e) && e.position.distanceTo(bot.entity.position) < MANY_NEAR && knowsMob(bot, e));
    const near = about.filter(e => e.position.distanceTo(bot.entity.position) < CROWD_NEAR);
    return about.length >= MANY || near.length >= CROWD || near.some(e => e.name === 'creeper');
};

/** Goes to a place: under the ground through a sealed tunnel, by its own old ones where they lead there, else as always. */
export async function goClosed(bot, { x, y, z }, near = 2, max_seconds = 60) {
    if (!isDeep(bot) || (goesOpen(bot) && !crowdNear(bot))) return await skills.goToPosition(bot, x, y, z, near);
    // without blocks it stays where it is. It walked then, with a shield and no armour, through the cave that had taken its blocks, and was killed
    if (!canSeal(bot)) { skills.log(bot, `Not gone to ${x}, ${y}, ${z}: too few blocks to close the way with, and no armour for an open one.`); return false; }
    return await tunnelTo(bot, { x, y, z }, Math.min(60, max_seconds));
}

/** A sealed tunnel that keeps out of caves. From a place that is open all round there is no such way: then as a walled tube through it. */
export async function tunnelTo(bot, to, max_seconds) {
    // bot.aside: something that is taken whenever it comes into sight (start.js). The tunnel stops for it, and goes on from there
    const until = Date.now() + max_seconds * 1000, stop = bot.dig_stop, aside = bot.aside;
    if (!aside || aside.busy) return await closedTunnel(bot, to, max_seconds);
    let took = 0;
    bot.dig_stop = () => stop?.() ?? (aside.due() ? aside.what : null);
    try {
        for (let round = 0; ; round++) {
            const there = await closedTunnel(bot, to, Math.max(5, Math.round((until + took - Date.now()) / 1000)));
            if (bot.interrupt_code || round >= 6 || !aside.due()) return there;
            const began = Date.now();
            await aside.take();
            took += Date.now() - began;
            if (bot.interrupt_code || there || stop?.()) return there;
        }
    } finally { bot.dig_stop = stop; }
}
async function closedTunnel(bot, { x, y, z }, max_seconds) {
    const from = bot.entity.position.clone(), began = Date.now();
    bot.keep_to_rock = true;
    try { if (await skills.digTunnel(bot, x, y, z, true, max_seconds) || bot.interrupt_code) return !bot.interrupt_code; } finally { bot.keep_to_rock = false; }
    const left = max_seconds - Math.round((Date.now() - began) / 1000);
    if (bot.entity.position.distanceTo(from) > 1.5 || left < 5 || bot.interrupt_code || !(gaps(bot).length || besidePlug(bot))) return false;
    await closeIn(bot);
    return bot.interrupt_code ? false : await skills.digTunnel(bot, x, y, z, true, left);
}

export const canSeal = (bot) => fillersOf(bot) >= SEAL_FROM;
/** Whether the blocks do for a tunnel of a leg that runs through a cave: three a step. With fewer it stocks up while it still stands in rock. */
export const LEG_BLOCKS = 40;
export const hasLeg = (bot) => fillersOf(bot) >= LEG_BLOCKS;

const wet = (bot, cell) => /water|kelp|seagrass|bubble/.test(bot.blockAt(cell, false)?.name ?? '');
/** Whether its feet or its head are in water. */
export const inWater = (bot) => [0, 1].some(up => wet(bot, bot.entity.position.floored().offset(0, up, 0)));

/**
 * Out of water under the ground where no dry floor is known: into the rock beside it, two blocks high, and the water shut out behind.
 * No tunnel begins in water, and a bot stood in a flooded cave for minutes with all it needed. Returns whether it stands dry.
 */
export async function outOfWater(bot, { dig = cell => skills.breakBlockAt(bot, cell.x, cell.y, cell.z), walk = cell => skills.goToPosition(bot, cell.x + 0.5, cell.y, cell.z + 0.5, 0) } = {}) {
    for (let tries = 0; tries < 3 && inWater(bot) && !bot.interrupt_code; tries++) {
        const feet = bot.entity.position.floored();
        const sides = SIDES.map(([x, z]) => feet.offset(x, 0, z)).filter(cell => [0, 1, -1].every(up => solid(bot, cell.offset(0, up, 0))) &&
            // nothing that runs in from another side
            [0, 1].every(up => [...SIDES, [0, 0]].every(([x, z]) => { const by = cell.offset(x, up + (x || z ? 0 : 1), z); return (by.x === feet.x && by.z === feet.z) || solid(bot, by); })));
        const cell = sides[tries % Math.max(1, sides.length)];
        if (!cell || !fillersOf(bot)) return false;
        for (const up of [1, 0]) if (!bot.interrupt_code) await dig(cell.offset(0, up, 0));
        if (bot.interrupt_code) return false;
        await walk(cell);
        if (bot.entity.position.floored().equals(cell)) await closeIn(bot);
        await nap(bot, 600); // what ran in is gone once it is cut off
    }
    return !inWater(bot);
}

/** Whether ways are dug closed here: under the ground of the overworld, with blocks for it. */
export const digsClosed = (bot) => String(bot.game?.dimension ?? '').includes('overworld') && isDeep(bot) && canSeal(bot) && !goesOpen(bot);

/** Under the ground: closed to within `near` blocks of a place, for as long as that brings it nearer. Returns whether it is there. */
export async function approach(bot, to, near = 5, max_seconds = 150) {
    const end = Date.now() + max_seconds * 1000, away = () => to.distanceTo(bot.entity.position);
    for (let last = Infinity; away() > near && away() < last - 2 && Date.now() < end - 5000 && !bot.interrupt_code && canSeal(bot);) {
        last = away();
        await tunnelTo(bot, to, Math.min(60, Math.round((end - Date.now()) / 1000)));
    }
    return away() <= near;
}

const FATIGUE = 3, GUARDED = 60, FATIGUE_MS = 310000; // an elder guardian casts it over 50 blocks, through rock, for five minutes, again and again

/** Mining Fatigue: a block takes minutes then, and a tunnel stood still for ten without a word. */
export const isFatigued = (bot) => !!bot.entity.effects?.[FATIGUE];

/**
 * Away from an elder guardian: back through what it has dug, out of its reach, shut in, and waited until the bot can dig again.
 * been: the places it has come by, the oldest first. Returns whether it can dig.
 */
export async function shakeFatigue(bot, been) {
    const here = bot.entity.position.clone();
    const far = been.filter(at => at.distanceTo(here) >= GUARDED).at(-1) ?? been.reduce((a, b) => !a || b.distanceTo(here) > a.distanceTo(here) ? b : a, null);
    skills.log(bot, `MINING FATIGUE at ${here.floored()}: an elder guardian within 50 blocks, so there is a sea monument near and no block can be dug for five minutes. Going back${far ? ` toward ${far}` : ''} and waiting until it is over.`);
    if (far) {
        const { there } = await walkTunnel(bot, far.x, far.y, far.z, 2);
        if (!there && !bot.interrupt_code) await skills.goToPosition(bot, far.x, far.y, far.z, 2);
    }
    if (bot.interrupt_code) return false;
    await closeIn(bot);
    const done = declareWait(bot, 'the Mining Fatigue to be over', FATIGUE_MS);
    try { for (const end = Date.now() + FATIGUE_MS; isFatigued(bot) && Date.now() < end && !bot.interrupt_code;) await nap(bot, 500); } finally { done?.(); }
    return !isFatigued(bot);
}

/** An enemy the bot knows of within so many blocks. */
export const enemyNear = (bot, range) => Object.values(bot.entities).find(e => e !== bot.entity && e.position && mc.isHostile(e) && e.position.distanceTo(bot.entity.position) < range && knowsMob(bot, e)) ?? null;
