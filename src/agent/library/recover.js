// Getting back what a death dropped, and putting what must not be lost in a chest first.
// What was dropped and what is in which chest is known from belongings.js.

import pf from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import * as world from './world.js';
import { isHostile } from './mobs.js';
import { knowsMob } from './sight.js';
import { log, goToGoal, goToPosition, digIn, eatToHeal, swimToSurface, ownAir, isWaterBlock, putInChest, craftRecipe, placeBlock, RETREAT_HEALTH } from './skills.js';
import { thrownAway, FILLER } from './by_hand.js';
import { chestsOf, describeDeath, forgetDeath, isTreasure, judgeDeath, listItems, secondsLeft, timePasses, worthOf, worthOfAll } from './belongings.js';

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const TIERS = ['leather', 'golden', 'chainmail', 'iron', 'diamond', 'netherite'];

/** Runs a walk for so long at most, or until enough() is true, then ends it. True when it got there. */
async function walkFor(bot, ms, walk, enough = () => false) {
    let over = false;
    const end = Date.now() + ms;
    // ended again and again: goToGoal tries more than once by itself. But never a swim up to air
    const timer = setInterval(() => {
        if (bot.surfacing || (Date.now() < end && !enough())) return;
        over = true;
        bot.pathfinder.setGoal(null);
    }, 200);
    try {
        const there = await walk();
        return !over && there !== false;
    } catch {
        return false;
    } finally {
        clearInterval(timer);
    }
}

/** Puts on the best armour carried, and a shield. Quick: nothing is taken off that is as good. */
async function dress(bot) {
    const tier = (name) => TIERS.indexOf(name?.split('_')[0]);
    for (const [slot, part, place] of [[5, 'helmet', 'head'], [6, 'chestplate', 'torso'], [7, 'leggings', 'legs'], [8, 'boots', 'feet']]) {
        const best = bot.inventory.items().filter(item => item.name.endsWith('_' + part)).sort((a, b) => tier(b.name) - tier(a.name))[0];
        const worn = bot.inventory.slots[slot]?.name;
        if (!best || tier(best.name) <= tier(worn) || (worn?.startsWith('golden') && /nether/.test(bot.game?.dimension ?? ''))) continue; // gold keeps piglins calm
        try { await bot.equip(best, place); } catch { /* the armour plugin was putting it on at the same moment */ }
    }
    const shield = bot.inventory.items().find(item => item.name === 'shield');
    if (shield && !bot.inventory.slots[45]) try { await bot.equip(shield, 'off-hand'); } catch { /* next time */ }
}

/** Walls the bot in, eats, and waits for health. Opens the wall again. False when it could not close itself in. */
async function healBehindWalls(bot, seconds, health = 15) {
    if (!await digIn(bot) || bot.interrupt_code) return false;
    log(bot, `Walled in at ${Math.round(bot.health)} health to heal.`);
    const start = Date.now();
    await eatToHeal(bot);
    while (!bot.interrupt_code && bot.health < health && bot.food >= 18 && Date.now() - start < seconds * 1000) {
        await sleep(400);
        if (bot.food < 18) await eatToHeal(bot);
    }
    return true;
}

/** The dropped items about that are wanted, the ones to fetch first at the front: near ones, and precious ones a little further off. */
function dropsAbout(bot, centre, given_up, wanted = () => true) {
    const me = bot.entity.position;
    // the hard things first, and what any wall gives last: the time runs, and the room in the inventory
    const rank = (e) => {
        const worth = worthOf(e.getDroppedItem?.()?.name ?? '');
        return e.position.distanceTo(me) - Math.min(12, worth / 10) + (worth < 1 ? 60 : 0);
    };
    return Object.values(bot.entities)
        .filter(e => e.name === 'item' && !given_up.has(e.id) && Math.min(e.position.distanceTo(me), e.position.distanceTo(centre)) < 40)
        .filter(e => { const name = e.getDroppedItem?.()?.name; return !name || wanted(name); })
        .filter(e => ![0, -1].some(dy => bot.blockAt(e.position.offset(0, dy, 0))?.name === 'lava'))
        .sort((a, b) => rank(a) - rank(b));
}

/** Goes to one dropped item until it is picked up. Returns '' then, or why it was left. */
async function fetchDrop(bot, item) {
    const there = () => bot.entities[item.id] === item;
    const under = () => isWaterBlock(bot.blockAt(bot.entity.position.offset(0, 1.62, 0)));
    ownAir(bot);
    // under water it turns back while the air still lasts for the way it swam in, which may be round many corners: a
    // full breath is 20, one of it lasts three quarters of a second, and it swims 1.5 blocks in a second. That is a
    // little before self_preservation would end this
    let swum = 0, last = bot.entity.position.clone(), choked = false;
    const airLow = () => {
        const p = bot.entity.position;
        swum = under() ? Math.max(swum + last.distanceTo(p), bot.lastAirPlace?.distanceTo(p) ?? 0) : 0;
        last = p.clone();
        if (swum === 0 || (bot.oxygenLevel ?? 20) >= Math.max(9, Math.ceil((swum / 1.5 + 2) / 0.75) + 1)) return false;
        return choked = true;
    };
    // not goToGoal into the water: when that is stopped there it swims at the nearest bank for ten seconds, wall or no wall
    const go = async (goal) => {
        if (!isWaterBlock(bot.blockAt(item.position))) return await goToGoal(bot, goal);
        const movements = new pf.Movements(bot);
        movements.canDig = false;
        bot.pathfinder.setMovements(movements);
        try { await bot.pathfinder.goto(goal); } finally { bot.pathfinder.setGoal(null); }
    };
    const breathe = async () => {
        if (!under() && !choked) return;
        await swimToSurface(bot);
        for (let i = 0; i < 40 && !under() && (bot.oxygenLevel ?? 20) < 19 && !bot.interrupt_code; i++) await sleep(100);
    };
    await walkFor(bot, 15000, () => go(new pf.goals.GoalFollow(item, 1)), airLow);
    const stack = item.getDroppedItem?.();
    // twice, since something else that lies about may take the free place first
    for (let n = 0; n < 2 && stack && there() && !choked && !bot.interrupt_code && bot.entity.position.distanceTo(item.position) < 2.5 && fullFor(bot, stack); n++) {
        if (!await makeRoom(bot, stack, item)) break;
        for (let i = 0; i < 8 && there(); i++) await sleep(100);
    }
    for (let i = 0; i < 4 && there() && !choked; i++) await sleep(100);
    if (there() && !bot.interrupt_code) {
        if (choked) await breathe();
        const at = item.position.floored();
        await walkFor(bot, 8000, () => go(new pf.goals.GoalBlock(at.x, at.y, at.z)), airLow);
        for (let i = 0; i < 4 && there() && !under(); i++) await sleep(100);
    }
    if (!bot.interrupt_code && (choked || (bot.oxygenLevel ?? 20) < 10)) await breathe();
    return !there() ? '' : choked ? 'too far under water for one breath' : 'out of reach';
}

const KEPT = /_(sword|pickaxe|axe|shovel|helmet|chestplate|leggings|boots|boat|raft|wool|bed)$|^(shield|bow|shears|flint_and_steel|bucket|water_bucket|lava_bucket|crafting_table|furnace|blaze_rod|blaze_powder|ender_pearl|ender_eye|obsidian)$/; // (r4) the lighter, buckets, table, furnace, rods, powder, pearls, eyes and obsidian went out for a stack of food or ingots
/** How many blocks to build a shelter with are carried. */
const fillers = (bot) => bot.inventory.items().reduce((sum, item) => sum + (FILLER.test(item.name) ? item.count : 0), 0);

/** The carried stack that is worth least, when it is worth less than this one. The last 64 blocks to close up with
 * are kept, two stacks of leaves (leaf_rule.js), and what beds are made of: wool, and planks for eight. */
export function lessThan(bot, stack) {
    if (worthOf(stack.name) < 1) return null; // what any wall gives is not worth a stack of anything
    const worth = (s) => worthOf(s.name) * s.count, items = bot.inventory.items();
    const left = (s, kind) => items.reduce((sum, other) => sum + (other !== s && kind.test(other.name) ? other.count : 0), 0);
    const kept = (s) => KEPT.test(s.name) || (FILLER.test(s.name) && left(s, FILLER) < 64) || (/_leaves$/.test(s.name) && left(s, /_leaves$/) < 128) || (/_planks$/.test(s.name) && left(s, /_planks$/) < 24);
    const least = items.filter(s => !kept(s)).sort((a, b) => worth(a) - worth(b))[0];
    return least && worth(least) < worth(stack) ? least : null;
}

/** Whether there is no room for a stack. */
const fullFor = (bot, stack) => bot.inventory.emptySlotCount() === 0 && !bot.inventory.items().some(held => held.name === stack.name && held.count < held.stackSize);

/**
 * Throws out the stack that is worth least, away from the item it makes room for and only once the bot stands beside
 * that. Thrown from further off it lay on the way there, was picked up again, and the item found no room after all.
 */
async function makeRoom(bot, stack, item) {
    const least = lessThan(bot, stack);
    if (!least) return false;
    const me = bot.entity.position, off = me.minus(item.position), flat = Math.hypot(off.x, off.z);
    const way = flat > 0.1 ? [off.x / flat, off.z / flat] : [-Math.sin(bot.entity.yaw), -Math.cos(bot.entity.yaw)];
    try {
        await bot.lookAt(me.offset(way[0] * 4, 2.2, way[1] * 4), true);
        await sleep(60); // the server takes the look with the next tick
        await bot.tossStack(least);
    } catch { return false; }
    (bot.thrown_away ??= new Map()).set(least.name, Date.now() + 120000);
    log(bot, `Threw out ${least.count} ${least.name} to make room for ${stack.count} ${stack.name}.`);
    return true;
}

export async function recoverItems(bot, force=false) {
    /**
     * Go back for the items dropped at the last death and pick them up: along the way walked before where that is best, on one breath under water, armour put on at once, walled in to heal when hurt.
     * Judges first whether it is worth it. Dropped items last 5 minutes, but that time only passes while you are near them, so far away or in another dimension they wait much longer. Works again after an interruption.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {boolean} force, go even when it does not look worth it. Defaults to false.
     * @returns {Promise<boolean>} true if items were recovered, false otherwise.
     * @example
     * await skills.recoverItems(bot);
     **/
    const deaths = bot.belongings?.deaths ?? [];
    if (deaths.length === 0) {
        log(bot, 'Nothing of yours is known to lie anywhere: no death since it was last fetched, or the items have vanished.');
        return false;
    }
    // the best of them that can be gone to: what it is worth against what it costs
    const judged = deaths.map(death => ({ death, verdict: judgeDeath(bot, death) }));
    const open = judged.filter(({ verdict }) => verdict.go || (force && verdict.possible))
        .sort((a, b) => worthOfAll(b.death.items) / (b.verdict.seconds + 30) - worthOfAll(a.death.items) / (a.verdict.seconds + 30));
    if (open.length === 0) {
        for (const { death, verdict } of judged) log(bot, describeDeath(bot, death) + (verdict.possible ? ' With force it goes anyway.' : ''));
        return false;
    }
    const { death, verdict } = open[0];
    const target = new Vec3(death.at.x + 0.5, death.at.y, death.at.z + 0.5);
    log(bot, `Going back for ${listItems(death.items)}, ${Math.round(verdict.distance)} blocks away: ${verdict.why}`);
    const before = world.getInventoryCounts(bot);
    death.going = Date.now();
    const back_before = death.back ?? {};
    // whoever died on the way back has more than one heap about here: they are fetched, and struck off, together
    const about = [death, ...deaths.filter(other => other !== death && other.dimension === death.dimension
        && target.distanceTo(new Vec3(other.at.x, other.at.y, other.at.z)) < 24)].map(record => ({ record, dropped: { ...record.items } }));
    // what is back is taken off the record at once, so that it is right whatever ends this. It never grows again:
    // what was used up or lost since does not lie there
    const tally = () => {
        const now = world.getInventoryCounts(bot);
        const back = (name) => Math.max(0, (now[name] ?? 0) - (before[name] ?? 0));
        const counted = {};
        for (const { record, dropped } of about) {
            const lying = {};
            for (const [name, count] of Object.entries(dropped)) {
                const of_this = Math.min(count, back(name) - (counted[name] ?? 0));
                counted[name] = (counted[name] ?? 0) + of_this;
                const left = Math.min(record.items[name] ?? 0, count - of_this);
                if (left > 0) lying[name] = left;
            }
            record.items = lying;
            if (Object.keys(lying).length === 0) forgetDeath(bot, record);
        }
    };
    // its own things only, and not whatever else lies within forty blocks
    const wanted = (name) => about.some(({ record }) => record.items[name] > 0)
        && (FILLER.test(name) ? fillers(bot) < 64 : !thrownAway(bot, name) && (worthOf(name) >= 1 || (world.getInventoryCounts(bot)[name] ?? 0) < 64));

    // the clock stands still out here, so a hurt bot heals before it goes near
    if (bot.health < 12 && (!timePasses(bot, death) || secondsLeft(death) > verdict.seconds + 60)) await healBehindWalls(bot, 40);

    // over the trail in legs of about twenty blocks, each a search that ends quickly
    const near = () => bot.entity.position.distanceTo(target) < 8;
    const points = verdict.points;
    let missed = 0;
    for (let i = 0; i < points.length - 1 && !near() && !bot.interrupt_code && missed < 3;) {
        let to = i;
        const from = bot.entity.position;
        while (to < points.length - 2 && Math.hypot(points[to].x - from.x, points[to].y - from.y, points[to].z - from.z) < 20) to++;
        const p = points[to];
        if (i === 0 && to === 0 && from.distanceTo(new Vec3(p.x, p.y, p.z)) > 32) await goToPosition(bot, p.x, p.y, p.z, 2);
        else if (!await walkFor(bot, 30000, () => goToGoal(bot, new pf.goals.GoalNear(p.x, p.y, p.z, 2)))) missed++;
        i = to + 1;
        if (secondsLeft(death) <= 0) break;
    }
    if (!near() && !bot.interrupt_code) {
        if (dropsAbout(bot, target, new Set(), wanted).length === 0 || bot.entity.position.distanceTo(target) > 24)
            await goToPosition(bot, target.x, target.y, target.z, 3);
    }
    if (bot.interrupt_code) return false;

    // pick up until none is left that can be had
    const given_up = new Map();
    let quiet_since = Date.now(), healed = 0, may_heal = true;
    while (!bot.interrupt_code) {
        const hunted = world.getNearestEntityWhere(bot, e => isHostile(e) && knowsMob(bot, e), 8); // (r4) known mobs only, here and below
        // with nothing to build with there are no walls: tried again when something more has been picked up
        if (bot.health < RETREAT_HEALTH && may_heal && healed < 2) {
            may_heal = false;
            await dress(bot);
            if (await healBehindWalls(bot, Math.min(30, secondsLeft(death) / 2))) healed++;
            quiet_since = Date.now();
            if (bot.interrupt_code) return false;
        }
        const item = dropsAbout(bot, target, given_up, wanted)[0];
        if (!item) {
            // the server tells of items a moment after the bot has come near
            if (Date.now() - quiet_since > 1500) break;
            await sleep(100);
            continue;
        }
        const stack = item.getDroppedItem?.();
        if (stack && fullFor(bot, stack) && !lessThan(bot, stack)) {
            given_up.set(item.id, `${stack.count} ${stack.name}: no room in your inventory`);
            continue;
        }
        const problem = await fetchDrop(bot, item);
        if (problem) given_up.set(item.id, `${stack?.count ?? ''} ${stack?.name ?? 'item'} at ${item.position.floored()}: ${problem}`);
        else if (hunted || /_(helmet|chestplate|leggings|boots)$|^shield$/.test(stack?.name ?? '')) await dress(bot);
        if (!problem) { may_heal = true; tally(); }
        quiet_since = Date.now();
    }
    if (bot.interrupt_code) return false;
    await dress(bot);

    tally();
    const after = world.getInventoryCounts(bot);
    const got = {}, missing = death.items;
    for (const name of Object.keys(after)) if (after[name] > (before[name] ?? 0)) got[name] = after[name] - (before[name] ?? 0);
    const found = Object.keys(got).length > 0;
    const arrived = bot.entity.position.distanceTo(target) < 24;
    const earlier = Object.keys(back_before).length ? ` You had picked up before: ${listItems(back_before, 12)}.` : '';
    log(bot, found ? `Recovered ${listItems(got, 20)}.${earlier}` : arrived ? `Found nothing more of it now.${earlier}` : `Could not get to the place, you are ${Math.round(bot.entity.position.distanceTo(target))} blocks from it.`);
    if (Object.keys(missing).length > 0 && found) log(bot, `Still missing: ${listItems(missing, 12)}.`);
    for (const id of given_up.keys()) if (!bot.entities[id]) given_up.delete(id); // it came along after all
    if (given_up.size > 0) log(bot, `Left lying: ${[...given_up.values()].slice(0, 8).join('; ')}.`);
    if (arrived && given_up.size === 0) for (const { record } of about) forgetDeath(bot, record);
    if (bot.health < 12 && !bot.interrupt_code) await healBehindWalls(bot, 30);
    return found;
}

export async function bankItems(bot, items=null) {
    /**
     * Put what must not be lost in a chest before risky work: the nearest known chest within 48 blocks, or when there is none or it is full a new one placed here, from the inventory or made of 8 planks. Remembers what is in it, also after a restart.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {Object} items, how many of each item, like {"blaze_rod": 5}. Defaults to all blaze rods, pearls, eyes, diamonds, obsidian and netherite carried. Not the tools and armour in use.
     * @returns {Promise<boolean>} true if everything was put away, false otherwise.
     * @example
     * await skills.bankItems(bot, {"blaze_rod": 5, "ender_pearl": 8});
     **/
    const carried = {};
    for (const stack of bot.inventory.items()) carried[stack.name] = (carried[stack.name] ?? 0) + stack.count;
    const wanted = Object.entries(items ?? Object.fromEntries(Object.entries(carried).filter(([name]) => isTreasure(name))))
        .map(([name, count]) => [name, Math.min(count, carried[name] ?? 0)]).filter(([, count]) => count > 0);
    if (wanted.length === 0) {
        log(bot, items ? 'You carry none of that.' : 'You carry nothing that is hard to replace.');
        return false;
    }
    // opening a chest in sight of piglins turns them on whoever opens it, gold armour or not
    const piglin = world.getNearestEntityWhere(bot, e => (e.name === 'piglin' || e.name === 'piglin_brute') && knowsMob(bot, e), 16);
    // a chest takes two seconds, and what is carried is lost with a death: a single enemy some steps off is no reason to
    // carry it on, for one in good health. A creeper is, and so is a second one
    const enemies = Object.values(bot.entities).filter(e => e !== bot.entity && e.position && isHostile(e) && knowsMob(bot, e) && e.position.distanceTo(bot.entity.position) < 10);
    const enemy = piglin ?? (bearable(enemies, bot.health, bot.entity.position) ? null : world.getNearestEntityWhere(bot, e => isHostile(e) && knowsMob(bot, e), 10));
    if (enemy) {
        log(bot, `Not now: a ${enemy.name} is ${Math.round(enemy.position.distanceTo(bot.entity.position))} blocks away.${piglin ? ' Opening a chest near piglins makes them attack.' : ''}`);
        return false;
    }
    const holds = (name) => bot.inventory.items().filter(stack => stack.name === name).reduce((sum, stack) => sum + stack.count, 0);
    const left = () => Object.fromEntries(wanted.map(([name, count]) => [name, count - (carried[name] - holds(name))]).filter(([, count]) => count > 0));
    const done = () => Object.keys(left()).length === 0;
    // puts what is still to be put away in a chest, and says what went in: only what is seen to be gone
    const fillUp = async (chest) => {
        const went = {};
        for (const [name, count] of Object.entries(left())) {
            if (bot.interrupt_code) break;
            const had = holds(name);
            await putInChest(bot, name, count, chest);
            if (holds(name) < had) went[name] = had - holds(name);
        }
        const { x, y, z } = chest.position;
        if (Object.keys(went).length > 0) log(bot, `Banked ${listItems(went)} in the ${chest.name} at (${x}, ${y}, ${z}) in the ${bot.game.dimension}.`);
    };
    const known = chestsOf(bot).find(chest => chest.distance < 48 && chest.kind !== 'ender_chest');
    if (known) {
        if (known.distance > 4) await goToPosition(bot, known.at.x, known.at.y, known.at.z, 2);
        const chest = bot.blockAt(new Vec3(known.at.x, known.at.y, known.at.z));
        if (/chest|barrel/.test(chest?.name ?? '')) await fillUp(chest);
    } else {
        const chest = world.getNearestBlock(bot, 'chest', 16);
        if (chest) await fillUp(chest);
    }
    if (!done() && !bot.interrupt_code) {
        const chest = await placeChest(bot);
        if (chest) await fillUp(chest);
    }
    if (!done()) log(bot, `You still carry ${listItems(left())}.`);
    return done();
}

/** Whether a chest can be used with these enemies within ten blocks: one alone, no creeper, five blocks off or more, at 14 health. */
export const bearable = (enemies, health, me) => enemies.length === 1 && health >= 14 && enemies[0].name !== 'creeper' && enemies[0].position.distanceTo(me) >= 5;

/** Where to step out to from the portal the feet stand in: the nearest firm cell with no portal in it or beside it. Null when not in one, or none. */
export function portalExit(blockAt, me) {
    const name = (p) => blockAt(p)?.name ?? '', inside = (p) => [0, 1].some(dy => name(p.offset(0, dy, 0)) === 'nether_portal');
    if (!inside(me)) return null;
    const spots = [];
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) for (let dy = -1; dy <= 1; dy++) {
        const p = me.offset(dx, dy, dz);
        if (!/air$/.test(name(p)) || !/air$/.test(name(p.offset(0, 1, 0))) || blockAt(p.offset(0, -1, 0))?.boundingBox !== 'block') continue;
        if ([[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([x, z]) => inside(p.offset(x, 0, z)) || /lava|fire|magma/.test(name(p.offset(x, 0, z)) + name(p.offset(x, -1, z))))) continue;
        spots.push(p);
    }
    return spots.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0] ?? null;
}

/** Places a chest beside the bot, made first when none is carried. */
async function placeChest(bot) {
    const has = (name) => bot.inventory.items().some(item => item.name === name);
    if (!has('chest') && !await craftRecipe(bot, 'chest', 1)) {
        log(bot, 'No chest with room near and none to place: carry a chest, or 8 planks and a crafting table.');
        return null;
    }
    const name = (p) => bot.blockAt(p)?.name ?? '';
    // a chest is not placed from inside a portal: the server refuses it
    const out = portalExit((p) => bot.blockAt(p), bot.entity.position.floored());
    if (out) await goToPosition(bot, out.x, out.y, out.z, 0);
    const me = bot.entity.position.floored();
    const spots = [];
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) for (let dy = -1; dy <= 1; dy++) {
        const p = me.offset(dx, dy, dz);
        if (dx === 0 && dz === 0) continue;
        // on firm ground, with air over it so that the lid opens, and no lava by it
        if (!/air$/.test(name(p)) || !/air$/.test(name(p.offset(0, 1, 0))) || bot.blockAt(p.offset(0, -1, 0))?.boundingBox !== 'block') continue;
        if ([[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]].some(d => /lava|fire|magma|nether_portal/.test(name(p.offset(...d))))) continue;
        spots.push(p);
    }
    spots.sort((a, b) => a.distanceTo(me) - b.distanceTo(me));
    for (const p of spots.slice(0, 3)) {
        if (bot.interrupt_code) return null;
        if (await placeBlock(bot, 'chest', p.x, p.y, p.z)) return bot.blockAt(p);
    }
    log(bot, 'Found no place for a chest here.');
    return null;
}

export function knownChests(bot) {
    /**
     * The chests you have opened and what was in them the last time, also from before a restart. Nearest first, those in other dimensions last.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {{position: Vec3, dimension: string, distance: number, items: Object}[]} items maps names to counts, distance is Infinity in another dimension.
     * @example
     * const chest = skills.knownChests(bot).find(chest => chest.items.blaze_rod > 0);
     **/
    return chestsOf(bot).map(({ at, dimension, distance, items }) => ({ position: new Vec3(at.x, at.y, at.z), dimension, distance, items: { ...items } }));
}
