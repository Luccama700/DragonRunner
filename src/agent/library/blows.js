// (r4) No blow through a wall. The server takes any blow at a mob near enough, whatever is between; a player's own game
// sends none unless the mob is under the crosshair. Some twenty places hit something, and not all of them look first, so it
// is looked at in the one place that all of them go through: bot.attack.
import { inSight } from './escape.js';

const LIVING = new Set(['hostile', 'mob', 'animal', 'passive', 'water_creature', 'ambient', 'living', 'player']);
const TELL_MS = 30000; // at most one line in so long

/** Whether a blow at this is one that a player could make. What is no living thing, and the dragon, is not looked at. */
export function fairBlow(bot, target) {
    if (!target?.position || !LIVING.has(target.type) || target.name === 'ender_dragon') return true;
    return !!inSight(bot, target);
}

/** The file and line in src that asked for a blow. */
const caller = () => new Error().stack.split('\n').map(line => line.match(/([\w.-]+\.js:\d+):\d+\)?$/)?.[1]).find(at => at && !at.startsWith('blows.js')) ?? 'code of the model';

/** Has bot.attack leave out the blows that go through a wall or too far, and count them. Called once, when the bot is there. */
export function gateBlows(bot) {
    if (bot.blows_held || typeof bot.attack !== 'function') return;
    const attack = bot.attack, held = bot.blows_held = { count: 0, by: {} };
    let told = null;
    bot.attack = (target, ...rest) => {
        if (fairBlow(bot, target)) return attack.call(bot, target, ...rest);
        const by = caller();
        held.count++;
        held.by[by] = (held.by[by] ?? 0) + 1;
        told ??= setTimeout(() => { told = null; console.log(`Blows held back so far, out of reach or behind a block: ${held.count} (${Object.entries(held.by).map(([at, n]) => `${at} ${n}`).join(', ')})`); }, TELL_MS);
        told.unref?.();
    };
}
