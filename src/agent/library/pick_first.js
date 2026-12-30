// (4.9.1, key diamond_pick_first) The first diamonds make a pickaxe, never a sword. The record run (1:55:28) made a
// diamond sword of its first three diamonds at about minute 40; without a diamond pickaxe 4.8.1 cannot take the first
// portal's frame along (stronghold_way.js frameLater), so it walks home through the Nether instead of building a portal
// near the stronghold, as live try 4 did (End portal open 11 min after the 14th pearl, against 30 in the record run).
import { on } from './v5_switch.js';

export const SWORD_AND_PICK = 5; // 2 for the sword, 3 for the pickaxe: with five or more both can be had

const count = (bot, name) => (bot.inventory?.items?.() ?? []).filter(i => i.name === name).reduce((n, i) => n + i.count, 0);

/** What to craft instead of the recipe asked for, with the reason; null when the recipe stands. */
export function pickFirst(bot, recipe_name) {
    if (recipe_name !== 'diamond_sword' || !on('diamond_pick_first', 'on')) return null;
    if (count(bot, 'diamond_pickaxe') > 0 || count(bot, 'diamond') >= SWORD_AND_PICK) return null;
    return { recipe: 'diamond_pickaxe', why: `A diamond_pickaxe is crafted instead of the diamond_sword: the first diamonds make the pickaxe, for it takes the obsidian of the first portal along and so builds a portal of its own near the stronghold (no walk home). A diamond sword can follow from ${SWORD_AND_PICK} diamonds on.` };
}
