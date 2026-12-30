// (r4) String for the bow, taken on the way. A bow takes three, only spiders and cobwebs give it in the Overworld, and it is what runs were
// short of the longest. So while there is no bow, a spider or a cobweb that the bot
// sees close by is worth a short stop: with a shield, in good health, and with nobody else about.
// What it asks for is honest: mobs that are in view (knowsMob), blocks that were seen (findSeenBlocks).

import pf from 'mineflayer-pathfinder';
import { attackEntity, log, pickupNearbyItems } from './skills.js';
import { zoneAt } from './keep_off.js';
import { findSeenBlocks, knowsMob, onlyHeard } from './sight.js';
import { isHostile } from './mobs.js';

export const STRING_FOR_BOW = 3;
const WITHIN = 16; // blocks
const LEVEL = 5; // and as much up or down
const HEALTH = 16;
const STEPS = 40; // the longest way there
const WALK_MS = 12000;
const AGAIN_MS = 600000; // one that could not be had is left alone so long
const ALL_MS = 180000; // for all the stops of a life together

const count = (bot, fits) => bot.inventory.items().reduce((sum, item) => sum + (fits(item.name) ? item.count : 0), 0);
const swordOf = (bot) => ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden'].map(kind => bot.inventory.items().find(item => item.name === `${kind}_sword`)).find(item => item) ?? null;
const near = (bot, pos) => pos.distanceTo(bot.entity.position) <= WITHIN && Math.abs(pos.y - bot.entity.position.y) <= LEVEL;
const triedOf = (bot) => (bot.string_tried ??= new Map()); // by id or place: until when it is left alone
const droppedName = (e) => { try { return e.getDroppedItem?.()?.name ?? null; } catch (err) { return null; } };
const leftAlone = (bot, key) => (triedOf(bot).get(key) ?? 0) > Date.now();

/** Whether string is still missing for the bow, and the bot is one that can go and get it: in the Overworld, well, with sword and shield. */
export function wantsString(bot) {
    return String(bot.game?.dimension).includes('overworld') && !count(bot, name => name === 'bow') && count(bot, name => name === 'string') < STRING_FOR_BOW
        && bot.health >= HEALTH && bot.inventory.slots?.[45]?.name === 'shield' && !!swordOf(bot) && !bot.entity.isInWater && (bot.string_ms ?? 0) < ALL_MS;
}

/** The nearest string that lies there, spider or cobweb that is worth the stop now: {item}, {spider} or {web}, or null. Not with another mob about that is after the bot. */
export function stringNear(bot) {
    if (!wantsString(bot)) return null;
    const known = Object.values(bot.entities).filter(e => e !== bot.entity && e.position && e.isValid !== false && e.position.distanceTo(bot.entity.position) <= WITHIN && knowsMob(bot, e));
    const spiders = known.filter(e => e.name === 'spider');
    if (spiders.length > 2 || known.some(e => e.name !== 'spider' && isHostile(e))) return null;
    const found = spiders.filter(e => near(bot, e.position) && !onlyHeard(bot, e) && !leftAlone(bot, e.id)).map(e => ({ spider: e, at: e.position }));
    for (const e of known) if (e.name === 'item' && near(bot, e.position) && droppedName(e) === 'string' && !leftAlone(bot, e.id)) found.push({ item: e, at: e.position });
    const id = bot.registry.blocksByName.cobweb?.id;
    for (const pos of id === undefined ? [] : findSeenBlocks(bot, { matching: id, maxDistance: WITHIN, count: 8 }))
        // (4.8.1) not the webs at a spawner that is not for blazes: those are a cave spider's
        if (near(bot, pos) && !leftAlone(bot, String(pos)) && !zoneAt(bot, pos) && bot.blockAt(pos)?.name === 'cobweb') found.push({ web: pos, at: pos });
    return found.sort((a, b) => a.at.distanceTo(bot.entity.position) - b.at.distanceTo(bot.entity.position))[0] ?? null;
}

/** On foot to within 2 blocks of a place, with nothing dug and nothing built. False when there is no such way, or it is a long one. */
async function walkBeside(bot, pos) {
    const feet = new pf.Movements(bot), goal = new pf.goals.GoalNear(pos.x, pos.y, pos.z, 2);
    Object.assign(feet, { canDig: false, scafoldingBlocks: [], allow1by1towers: false, allowParkour: false });
    const way = bot.pathfinder.getPathTo(feet, goal, 500);
    if (way.status !== 'success' || way.path.length > STEPS) return false;
    bot.pathfinder.setMovements(feet);
    let late;
    try {
        await Promise.race([bot.pathfinder.goto(goal), new Promise((_, reject) => { late = setTimeout(() => reject(new Error('too long')), WALK_MS); })]);
        return true;
    } catch (err) {
        bot.pathfinder.setGoal(null);
        return false;
    } finally { clearTimeout(late); }
}

/**
 * Takes string from what stringNear finds, until there is enough for a bow, nothing is left, or it is no longer fit for it.
 * Returns how much was gained.
 */
export async function takeString(bot) {
    const have = () => count(bot, name => name === 'string'), before = have(), start = Date.now();
    const from = [];
    for (let i = 0; i < 8 && !bot.interrupt_code; i++) {
        const next = stringNear(bot);
        if (!next) break;
        const { spider, web, item } = next, had = have(), began = Date.now();
        triedOf(bot).set((spider ?? item)?.id ?? String(web), Date.now() + AGAIN_MS);
        try {
            if (!await walkBeside(bot, next.at)) continue;
            if (spider) {
                if (bot.entities[spider.id] !== spider) continue;
                // it does not go on to fight others with the reflex off once this one is dead
                const paused = bot.modes?.isPaused?.('self_defense');
                await attackEntity(bot, spider, true);
                if (!paused) for (const mode of ['self_defense', 'aggression']) bot.modes?.unpause?.(mode);
            } else if (web) {
                const block = bot.blockAt(web);
                if (block?.name !== 'cobweb') continue;
                await bot.equip(swordOf(bot), 'hand');
                await bot.dig(block, true);
            }
            if (!bot.interrupt_code) await pickupNearbyItems(bot);
        } catch (err) {
            if (bot.interrupt_code) break;
        } finally { bot.string_ms = (bot.string_ms ?? 0) + Date.now() - began; }
        if (have() > had) from.push(spider ? 'a spider' : web ? 'a cobweb' : 'the ground');
    }
    const gained = have() - before;
    if (triedOf(bot).size && Date.now() - start > 500)
        log(bot, `Stopped ${Math.round((Date.now() - start) / 1000)} s for string: ${gained ? `${gained} from ${[...new Set(from)].join(' and ')}` : 'got none'}, now ${have()} of the ${STRING_FOR_BOW} a bow takes.`);
    return gained;
}

/** For a long walk (walkFar): whether a stop is due, asked twice a second and looked up once in two, and the stop. */
export function stringErrand(bot) {
    let looked = 0, due = false;
    return {
        due: () => { if (Date.now() - looked > 1000) { looked = Date.now(); due = !!stringNear(bot); } return due; },
        run: async () => { due = false; looked = Date.now(); return await takeString(bot); },
    };
}
