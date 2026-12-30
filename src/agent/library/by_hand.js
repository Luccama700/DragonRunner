// Small jobs a bot does with its hands where it stands, without a path search: the crafting table it carries put down and
// taken up again, flint out of gravel, junk thrown away. By the general skills (a free space within 6 blocks, a walk to
// it, another to the drop) the table was 5 to 6 s for each craft, and in a tunnel, with no free space but the one the bot
// stands in, it did not work at all.

import Vec3 from 'vec3';
import * as mc from '../../utils/mcdata.js';
import { pickupNearbyItems } from './skills.js'; // skills.js imports this file: only read inside functions

const REACH = 4.2; // blocks from the eyes to the middle of a cell
const SIDES = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]; // the floor first
const GIVES_WAY = /^(air|cave_air|void_air|short_grass|tall_grass|fern|dead_bush|snow|vine)$/;
const OPENS = /chest|shulker|barrel|furnace|smoker|crafting_table|door|gate|button|lever|_bed$|anvil|_table$|loom|cutter|grindstone|hopper|dispenser|dropper|bell|beacon|respawn_anchor|note_block|cake|repeater|comparator|command|spawner|portal/;
const FALLS = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel)$|concrete_powder$/;

/** Full blocks to close a hole or a cell with. */
export const FILLER = /^(cobblestone|cobbled_deepslate|netherrack|dirt|stone|deepslate|blackstone|basalt|end_stone|nether_bricks|andesite|diorite|granite|tuff)$/;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const solid = (block) => !!block && block.boundingBox === 'block';
const wet = (block) => !block || /^(lava|water|bubble_column)$/.test(block.name);
const tables = (bot) => bot.inventory.items().reduce((sum, item) => sum + (item.name === 'crafting_table' ? item.count : 0), 0);

/** Whether a block in this cell would be in the bot or in another creature: the server refuses it then. */
function occupied(bot, cell) {
    return [bot.entity, ...Object.values(bot.entities ?? {})].some(entity => {
        if (!entity?.position || /^(item|arrow|experience_orb)$/.test(entity.name ?? '')) return false;
        const { x, y, z } = entity.position, half = (entity.width ?? 0.6) / 2, tall = entity.height ?? 1.8;
        return x + half > cell.x && x - half < cell.x + 1 && z + half > cell.z && z - half < cell.z + 1 && y + tall > cell.y && y < cell.y + 1;
    });
}

/**
 * What to click to put a block into a cell: a side of a solid block beside it, with a spot on it that is in sight from
 * the eyes and within reach. Null when there is none: a player could not put one there.
 */
export function aim(bot, cell) {
    const eye = bot.entity.position.offset(0, 1.62, 0);
    for (const [x, y, z] of SIDES) {
        const against = bot.blockAt(cell.offset(x, y, z)), face = new Vec3(-x, -y, -z);
        if (!solid(against) || OPENS.test(against.name)) continue;
        for (const a of [0.5, 0.2, 0.8]) for (const b of [0.5, 0.2, 0.8]) {
            const delta = x ? new Vec3(x < 0 ? 1 : 0, a, b) : y ? new Vec3(a, y < 0 ? 1 : 0, b) : new Vec3(a, b, z < 0 ? 1 : 0);
            const way = against.position.plus(delta).minus(eye), far = way.norm();
            if (far > REACH + 0.3 || way.dot(face) >= 0) continue; // too far, or seen from behind
            let clear = true;
            for (let d = 0.1; d < far - 0.03 && clear; d += 0.1) clear = !solid(bot.blockAt(eye.plus(way.scaled(d / far)).floored()));
            if (clear) return { cell, against, face, delta };
        }
    }
    return null;
}

/** The cells round the bot a table can go in, the best first: beside it on a floor, so that the drop comes to it. */
export function tableCells(bot) {
    const feet = bot.entity.position.floored(), eye = bot.entity.position.offset(0, 1.62, 0), cells = [];
    for (let dx = -3; dx <= 3; dx++) for (let dy = -1; dy <= 2; dy++) for (let dz = -3; dz <= 3; dz++) {
        const cell = feet.offset(dx, dy, dz), middle = cell.offset(0.5, 0.5, 0.5);
        if (!GIVES_WAY.test(bot.blockAt(cell)?.name ?? '') || eye.distanceTo(middle) > REACH || occupied(bot, cell)) continue;
        const away = Math.hypot(middle.x - bot.entity.position.x, middle.z - bot.entity.position.z);
        const floor = solid(bot.blockAt(cell.offset(0, -1, 0)));
        // seen from the eyes, or it is behind a wall: a player could not put it there, and would not get its drop
        if (bot.world.raycast(eye, middle.minus(eye).unit(), Math.max(0, eye.distanceTo(middle) - 0.9))) continue;
        cells.push({ cell, cost: away + (floor ? 0 : 4) + (dy < 0 || dy > 1 ? 1 : 0) });
    }
    return cells.sort((a, b) => a.cost - b.cost);
}

/** A block of the wall beside the bot that a table can take the place of, with rock all round it: nothing is let in. */
function niche(bot) {
    const feet = bot.entity.position.floored();
    for (const dy of [0, 1]) for (const [dx, , dz] of SIDES.slice(1, 5)) {
        const cell = feet.offset(dx, dy, dz), block = bot.blockAt(cell);
        if (!solid(block) || !block.diggable || !(block.hardness >= 0 && block.hardness <= 5) || OPENS.test(block.name) || /infested|obsidian|sculk/.test(block.name)) continue;
        const round = SIDES.filter(([x, y, z]) => !(x === -dx && y === 0 && z === -dz)).map(([x, y, z]) => bot.blockAt(cell.offset(x, y, z)));
        if (round.some(beside => wet(beside) || !solid(beside)) || FALLS.test(bot.blockAt(cell.offset(0, 1, 0)).name)) continue;
        return block;
    }
    return null;
}

/**
 * Puts the carried crafting table down within reach. Where there is no room, in a tunnel, it takes the place of a
 * block of the wall. cell: there and nowhere else. walled: only in the wall, for a bot in a closed cell with an enemy round it.
 * @returns {Promise<Block | null>} the table, or null.
 */
export async function putTable(bot, { cell: only = null, walled = false } = {}) {
    const item = () => bot.inventory.findInventoryItem('crafting_table');
    const put = async ({ cell, against, face, delta }) => {
        if (!item() || bot.interrupt_code) return null;
        const there = () => bot.blockAt(cell)?.name === 'crafting_table';
        try {
            await bot.equip(item(), 'hand');
            await Promise.race([bot._placeBlockWithOptions(against, face, { delta, swingArm: 'right', forceLook: true }), sleep(1500)]);
        } catch (err) { /* what stands there says whether it worked */ }
        for (let waited = 0; !there() && waited < 400; waited += 20) await sleep(20);
        return there() ? bot.blockAt(cell) : null;
    };
    if (only) {
        const place = aim(bot, only);
        return place ? await put(place) : null;
    }
    let tries = 0;
    for (const { cell } of walled ? [] : tableCells(bot)) {
        const place = tries < 3 ? aim(bot, cell) : null;
        if (!place) continue;
        tries++;
        const table = await put(place);
        if (table) return table;
    }
    const wall = bot.interrupt_code ? null : niche(bot);
    if (!wall) return null;
    const cell = wall.position;
    try {
        await bot.tool.equipForBlock(wall);
        await bot.dig(wall, true);
    } catch (err) { return null; }
    const place = aim(bot, cell);
    return place ? await put(place) : null;
}

/** Breaks the table and waits for its drop. True when the bot has it again. */
export async function takeTable(bot, position) {
    const had = tables(bot), block = bot.blockAt(position);
    if (block?.name !== 'crafting_table') return false;
    try {
        await bot.tool.equipForBlock(block);
        await bot.dig(block, true);
    } catch (err) { return false; }
    const got = () => tables(bot) > had;
    for (let waited = 0; !got() && waited < 900 && !bot.interrupt_code; waited += 20) await sleep(20);
    return got();
}

/** Whether what the model has given to do next crafts at a table again, with nothing before it that leaves the place. */
export function craftsAgain(bot) {
    for (const step of bot.coming_steps ?? []) {
        if (step.commandName === '!craftRecipe') {
            const id = mc.getItemId(step.params?.recipe_name);
            if (id != null && bot.recipesAll(id, null, null).length === 0) return true;
        }
        else if (!['!equip', '!writeNote', '!rememberPlace', '!setMode', '!inventory', '!stats', '!discard', '!startSmelting'].includes(step.commandName)) return false;
    }
    return false;
}

/** Puts a block of an item into a cell. True when it stands there. */
async function putInto(bot, name, cell) {
    const item = bot.inventory.findInventoryItem(name), place = aim(bot, cell);
    if (!item || !place) return false;
    try {
        if (bot.heldItem?.name !== name) await bot.equip(item, 'hand');
        await Promise.race([bot._placeBlockWithOptions(place.against, place.face, { delta: place.delta, swingArm: 'right', forceLook: true }), sleep(1000)]);
    } catch (err) { /* what stands there says whether it worked */ }
    for (let waited = 0; bot.blockAt(cell)?.name !== name && waited < 300; waited += 20) await sleep(20);
    return bot.blockAt(cell)?.name === name;
}

export async function flintFromGravel(bot, num = 1, max_seconds = 90) {
    /**
     * Get flint out of gravel you carry: puts it down beside you, digs it and takes the drop, again and again. One dig in ten gives a flint and uses that gravel up; the others give the gravel back, so carry one gravel for each flint, and a few more. With a shovel that is about 6 s a flint, by hand several times that.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} num, how many more flint you want.
     * @param {number} max_seconds, when to stop and report.
     * @returns {Promise<boolean>} true if that many were gained.
     * @example
     * await skills.flintFromGravel(bot, 4);
     **/
    const count = (name) => bot.inventory.items().reduce((sum, item) => sum + (item.name === name ? item.count : 0), 0);
    const say = (text) => { bot.output += text + '\n'; };
    const began = Date.now(), had = count('flint'), gravel_before = count('gravel');
    const gained = () => count('flint') - had;
    let digs = 0, fails = 0, why = null, niched = false;
    if (!gravel_before) { say('You carry no gravel to get flint out of.'); return false; }
    let place_at = bot.entity.position.clone();
    // not every drop comes to the bot by itself: without this two gravel of three were left lying
    const gather = async () => {
        const said = bot.output, lies = Object.values(bot.entities).some(e => e.name === 'item' && e.position.distanceTo(bot.entity.position) < 6);
        if (!lies || bot.interrupt_code) return;
        bot.thrown_away?.delete('gravel');
        try { await pickupNearbyItems(bot); } catch (err) { /* out of reach */ }
        bot.output = said;
        place_at = bot.entity.position.clone();
    };
    while (gained() < num) {
        if (bot.interrupt_code) { why = 'interrupted'; break; }
        if (Date.now() - began > max_seconds * 1000) { why = `the ${max_seconds} s were up`; break; }
        if (bot.entity.position.distanceTo(place_at) > 3) { why = 'you were moved from the place'; break; }
        if (!count('gravel')) {
            await sleep(500); // the last drops are on their way
            await gather();
            if (!count('gravel') && gained() < num) { why = 'no gravel is left'; break; }
            continue;
        }
        // on a floor, or it falls away, and right beside the bot, where the drop comes to it by itself
        const place = tableCells(bot).find(({ cell, cost }) => cost < 2.2 && solid(bot.blockAt(cell.offset(0, -1, 0))));
        if (!place) {
            // (r4) in a tunnel or a closed cell there is none: a block of its own wall is taken out, with rock all round it, and the gravel goes there
            const wall = niched ? null : niche(bot);
            niched = true;
            if (wall) {
                try { await bot.tool.equipForBlock(wall); await bot.dig(wall, true); await sleep(250); await gather(); continue; } catch (err) { /* no niche then */ }
            }
            why = 'there is no level ground beside you to put the gravel on, and no block of the wall that could be taken out for it';
            break;
        }
        if (!await putInto(bot, 'gravel', place.cell)) {
            if (++fails >= 5) { why = 'the gravel could not be put down here'; break; }
            await sleep(150);
            continue;
        }
        try {
            const block = bot.blockAt(place.cell);
            await bot.tool.equipForBlock(block);
            await bot.dig(block, true);
            digs++;
            fails = 0;
        } catch (err) { if (++fails >= 5) { why = 'the gravel did not break'; break; } }
    }
    if (!bot.interrupt_code) await gather();
    for (let waited = 0; !why && count('gravel') + gained() < gravel_before && waited < 700; waited += 50) await sleep(50);
    say(`Got ${gained()} flint out of ${digs} digs in ${Math.round((Date.now() - began) / 1000)} s, ${count('gravel')} gravel left.` + (why ? ` Stopped: ${why}.` : ''));
    return gained() >= num;
}

// ---- throwing away ----

const THROWN_MS = 300000; // what was thrown away on purpose is not picked up by itself for so long

/** Whether the bot threw this kind of item away a short while ago. */
export const thrownAway = (bot, name) => (bot.thrown_away?.get(name) ?? 0) > Date.now();

/** How many blocks an item thrown from the eyes in a direction flies free, up to 4: it lands about 3 blocks off. */
function freeFlight(bot, dx, dz) {
    const eye = bot.entity.position.offset(0, 1.5, 0);
    for (let far = 0.5; far <= 4; far += 0.5)
        if (solid(bot.blockAt(eye.offset(dx * far, 0, dz * far))) || (far > 1 && solid(bot.blockAt(eye.offset(dx * far, -1, dz * far))))) return far - 0.5;
    return 4;
}

/** Two blocks deep into the wall beside the bot, in rock on all sides: room for what is thrown away in a closed place. */
function deadEnd(bot) {
    const feet = bot.entity.position.floored(), held = bot.inventory.items().map(item => item.type);
    for (const [dx, , dz] of SIDES.slice(1, 5)) {
        const [near, far] = [1, 2].map(n => feet.offset(dx * n, 1, dz * n));
        const quick = (cell) => { const b = bot.blockAt(cell); return solid(b) && b.diggable && b.hardness >= 0 && b.hardness <= 3 && !OPENS.test(b.name) && (!b.harvestTools || held.some(type => b.harvestTools[type])); };
        const shut = [near, far].every(cell => SIDES.every(([x, y, z]) => {
            const beside = cell.offset(x, y, z);
            return beside.equals(near) || beside.equals(far) || (beside.x === feet.x && beside.z === feet.z) || (solid(bot.blockAt(beside)) && !(y === 1 && FALLS.test(bot.blockAt(beside).name)));
        }));
        if (quick(near) && quick(far) && shut) return { near, far, dx, dz };
    }
    return null;
}

export async function throwAway(bot, items) {
    /**
     * Throw things away from where you stand, out of the way, and do not pick them up again by yourself for five minutes. In a closed cell or tunnel they go into a hole in the wall, which is shut again.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {Object} items, how many of each item, like {"dirt": 64, "rotten_flesh": 3}.
     * @returns {Promise<boolean>} true if all of it was thrown away, false otherwise.
     * @example
     * await skills.throwAway(bot, {"dirt": 64, "granite": 32});
     **/
    const say = (text) => { bot.output += text + '\n'; };
    const count = (name) => bot.inventory.items().reduce((sum, item) => sum + (item.name === name ? item.count : 0), 0);
    const list = Object.entries(items).map(([name, num]) => [name, Math.min(Number(num), count(name))]);
    const lacking = list.filter(([, num]) => !(num > 0)).map(([name]) => name);
    if (lacking.length) say(`You do not have any ${lacking.join(', ')} to discard.`);
    const wanted = list.filter(([, num]) => num > 0);
    if (!wanted.length) return true; // none of it is carried, which is what was asked for

    // the way that flies furthest; the level of the bot's back as good as its front
    const ways = [...Array(16)].map((_, i) => { const a = i * Math.PI / 8; return { dx: Math.sin(a), dz: Math.cos(a) }; }).map(way => ({ ...way, free: freeFlight(bot, way.dx, way.dz) }));
    let way = ways.sort((a, b) => b.free - a.free)[0], hole = null;
    if (way.free < 3 && (hole = deadEnd(bot))) {
        try {
            for (const cell of [hole.near, hole.far]) {
                const block = bot.blockAt(cell);
                await bot.tool.equipForBlock(block);
                await bot.dig(block, true);
            }
            way = hole;
        } catch (err) { /* thrown as far as it goes then */ }
    }
    if (bot.interrupt_code) return false;
    if (way !== hole && way.free < 2) { // it would lie at the feet, and be picked up again after two seconds
        say('Nothing was thrown away: there is no room for it here, it would come right back. Stand where two or three blocks are open on one side, or in rock at least two blocks thick.');
        return false;
    }
    const eye = bot.entity.position.offset(0, 1.62, 0);
    await bot.lookAt(eye.offset(way.dx * 4, hole ? 0 : 1.2, way.dz * 4), true);
    await sleep(60); // the server takes the look with the next tick
    bot.thrown_away ??= new Map();
    for (const [name, num] of wanted) {
        bot.thrown_away.set(name, Date.now() + THROWN_MS);
        for (let left = num; left > 0 && !bot.interrupt_code;) {
            const stack = bot.inventory.items().find(item => item.name === name);
            if (!stack) break;
            const part = Math.min(left, stack.count);
            if (part === stack.count) await bot.tossStack(stack);
            else await bot.toss(stack.type, null, part);
            left -= part;
        }
    }
    if (hole && !bot.interrupt_code) {
        await sleep(300); // it flies to the far end
        const fill = bot.inventory.items().find(item => FILLER.test(item.name) && !thrownAway(bot, item.name));
        if (!fill || !await putInto(bot, fill.name, hole.near)) say('The hole in the wall it went into is NOT shut: you had no other block for it.');
    }
    say(`Threw away ${wanted.map(([name, num]) => `${num} ${name}`).join(', ')}.` + (hole ? ' It is shut in the wall.' : ''));
    return !bot.interrupt_code;
}

// ---- armour ----

/**
 * Puts on a piece of armour just made or picked up, when it is better than what is worn. Only that piece: putting on the best of
 * everything after each craft took off the gold that keeps piglins calm.
 */
export async function wearIfBetter(bot, name) {
    const [, tier, part] = name.match(/^(leather|golden|chainmail|iron|diamond|netherite)_(helmet|chestplate|leggings|boots)$/) ?? [];
    if (!part) return;
    const [slot, place] = { helmet: [5, 'head'], chestplate: [6, 'torso'], leggings: [7, 'legs'], boots: [8, 'feet'] }[part];
    const tiers = ['leather', 'golden', 'chainmail', 'iron', 'diamond', 'netherite'], worn = bot.inventory.slots[slot]?.name;
    if (worn && (tiers.indexOf(tier) <= tiers.indexOf(worn.split('_')[0]) || (/nether/.test(bot.game?.dimension ?? '') && worn.startsWith('golden')))) return;
    const piece = bot.inventory.items().find(item => item.name === name);
    try { if (piece) await bot.equip(piece, place); } catch (err) { /* it is carried, and can be put on later */ }
}
