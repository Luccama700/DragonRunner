// (4.9, key snowballs) Snowballs are kept and named for the crystals. In 1.21.6 a thrown snowball breaks an End crystal:
// live try 5 broke them so, 10 of 10, with no arrows; try 4 had thrown 16 away and then fought short of arrows. No
// throwing by itself yet: that is a version of its own, from try 5's program.
import { on } from './v5_switch.js';

export const SNOWBALLS_KEPT = 16;
export const snowballsOn = () => on('snowballs', 'on');
export const CRYSTAL_SNOWBALLS = 'Without arrows, snowballs break open crystals too (throw them at it); the caged ones only after the iron bars before them are broken.';

/** The items to throw away with the snowballs cut down to what is above the kept ones, and a line when some were kept. */
export function keepSnowballs(bot, items) {
    if (!snowballsOn() || !items?.snowball) return { items, said: '' };
    const have = (bot.inventory?.items?.() ?? []).filter(i => i.name === 'snowball').reduce((n, i) => n + i.count, 0);
    const may = Math.max(0, Math.min(items.snowball, have - SNOWBALLS_KEPT));
    const rest = { ...items }; if (may > 0) rest.snowball = may; else delete rest.snowball;
    return { items: rest, said: `Kept ${Math.min(have, SNOWBALLS_KEPT)} snowball: they break End crystals when there are no arrows.` };
}
