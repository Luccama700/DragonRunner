// Leaves as building blocks: quick to get with shears, and where they may go.
// Read in Paper 1.21.6, tried in tests/challenges/leaves:
// - Shears take a leaf block at one touch and it drops itself: one use of 238 a block. By hand or with a tool it drops none.
// - Leaves burn. Lava sets fire to the air up to 2 over it and 2 to the side when something beside that air burns, so to
//   leaves up to 3 over it and 3 to the side, never under it. Fire goes over into air 1 to the side, 1 below and 4 above
//   it. A blaze's fireball lights what it hits, a ghast's blows leaves apart as it does netherrack.
// - A leaf block that was placed does not decay, no monster comes into being on it, and nothing sees through it.
import Vec3 from 'vec3';
import pf from 'mineflayer-pathfinder';
import { isHonest, isKnown } from './sight.js';

export const isLeaves = (name) => /_leaves$/.test(name ?? '');
const KEEP_OFF = 5; // blocks between leaves and what can light them, on every side
const HOT = /^(lava|fire|soul_fire|lava_cauldron|campfire|soul_campfire|spawner)$|^nether_brick/; // a fortress has blazes
const SHOOTERS = { blaze: 48, ghast: 64, small_fireball: 32, fireball: 48 }; // from how near they rule leaves out

/** The leaves carried, the biggest stack first. */
export const leavesCarried = (bot) => bot.inventory.items().filter(item => isLeaves(item.name)).sort((a, b) => b.count - a.count);
export const leavesCount = (bot) => leavesCarried(bot).reduce((sum, item) => sum + item.count, 0);

/** A block as the bot may know it: lava or fire that it has not seen, nor hears, does not count (settings.sight "honest"). */
function seenBlock(bot, pos) {
    const block = bot.blockAt(pos);
    return block && HOT.test(block.name) && isHonest() && !isKnown(bot, pos) ? { name: 'unseen' } : block;
}

/**
 * Whether leaves may go into a cell, as a function to ask many cells at once: what it read of the world it keeps, so make
 * a new one for each search or placement. No: in the End, with lava, fire or a fortress within 5 blocks, against water,
 * where the world is not loaded, and with a blaze or a ghast about.
 */
export function leafJudge(bot, blockAt = (pos) => seenBlock(bot, pos)) {
    const here = String(bot.game?.dimension ?? '');
    if (here.includes('end')) return () => false;
    const me = bot.entity?.position;
    if (me && Object.values(bot.entities ?? {}).some(e => SHOOTERS[e.name] && e.position?.distanceTo(me) < SHOOTERS[e.name])) return () => false;
    const names = new Map();
    const nameOf = (x, y, z) => {
        const key = `${x},${y},${z}`;
        if (!names.has(key)) names.set(key, blockAt(new Vec3(x, y, z))?.name ?? null);
        return names.get(key);
    };
    return ({ x, y, z }) => {
        for (const [dx, dy, dz] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]])
            if (/water|bubble_column|kelp|seagrass/.test(nameOf(x + dx, y + dy, z + dz) ?? 'water')) return false;
        for (let dy = -KEEP_OFF; dy <= KEEP_OFF; dy++) for (let dx = -KEEP_OFF; dx <= KEEP_OFF; dx++) for (let dz = -KEEP_OFF; dz <= KEEP_OFF; dz++) {
            const name = nameOf(x + dx, y + dy, z + dz);
            if (name === null || HOT.test(name)) return false;
        }
        return true;
    };
}
/** The leaves to put into this cell, or null: none carried, not there, or switched off ("leaves_first": false in the profile). */
export function leavesFor(bot, cell) {
    if (bot.leaves_first === false) return null;
    const item = leavesCarried(bot)[0];
    return item && leafJudge(bot)(cell) ? item : null;
}

/** The leaves that count as blocks to build with where the bot is, for what asks how many blocks there are: none where they may not go. */
export function leavesToUse(bot) {
    if (bot.leaves_first === false || !bot.entity?.position) return 0;
    const count = leavesCount(bot);
    return count && leafJudge(bot)(bot.entity.position.floored()) ? count : 0;
}

const WAYS_FOR_MS = 2000; // how long the count of leaves for a way is good for: a search asks at every start

/**
 * Tells the pathfinder of the leaves carried, for its bridges and pillars. Once, when the bot is made. Nothing in its patch:
 * the two functions of Movements that say what a way is built with are wrapped here, for every Movements that still builds.
 */
export function leavesForWays(bot) {
    bot.leavesForCell = (cell) => leavesFor(bot, cell);
    // how far they go is known only over land: in the Nether a way is planned with the stone alone
    let asked = -Infinity, count = 0;
    bot.leavesToBuild = (now = Date.now()) => {
        if (!String(bot.game?.dimension ?? '').includes('overworld')) return 0;
        if (now - asked > WAYS_FOR_MS) { asked = now; count = leavesToUse(bot); }
        return count;
    };
    wrapWays(pf.Movements.prototype);
}

/** Leaves first in getScaffoldingItem where they may go, and counted in countScaffoldingItems. Done once for a prototype. */
export function wrapWays(proto) {
    if (proto.leaves_wrapped) return;
    const item = proto.getScaffoldingItem, count = proto.countScaffoldingItems;
    proto.getScaffoldingItem = function (pos) {
        return (pos && this.scafoldingBlocks.length && this.bot.leavesForCell?.(pos)) || item.call(this, pos);
    };
    proto.countScaffoldingItems = function () {
        return count.call(this) + (this.scafoldingBlocks.length ? this.bot.leavesToBuild?.() ?? 0 : 0);
    };
    proto.leaves_wrapped = true;
}
