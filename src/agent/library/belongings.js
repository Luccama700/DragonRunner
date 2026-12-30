// What the bot owns and does not carry: the items it dropped when it died, and what is in the chests it has opened.
// Kept in bots/<name>/belongings.json, so that a restart forgets none of it. recover.js holds the skills that use it.
//
// How long dropped items last: an item vanishes after 6000 ticks, 5 minutes, but it only gets older while its chunk
// is ticked. That is within the server's simulation distance of a player, in the same dimension, and round the
// world's spawn. A bot that died in the nether and wakes up in the overworld has all the time it needs: the clock
// stands still until it is back near them. So the age is counted here in the server's own ticks, and only while they
// lie where time passes.

import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'fs';
import path from 'path';
import { Vec3 } from 'vec3';
import { isHostile } from './mobs.js';

export const ITEM_LIFE = 6000;
// a server goes on with a chunk for a while after the last player has left it: 10 seconds on Paper, measured
const LINGER = 200;
const TRAIL_LENGTH = 1500;
// where each record is kept. Not on the record itself: written code can change what is on the bot, and must not choose
// which file is written
const files = new WeakMap();
const CONTAINERS = ['chest', 'trapped_chest', 'barrel', 'ender_chest'];

const clean = (dimension) => String(dimension ?? '').replace('minecraft:', '');
const cellOf = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
const chunkApart = (a, b) => Math.max(Math.abs((a.x >> 4) - (b.x >> 4)), Math.abs((a.z >> 4) - (b.z >> 4)));
const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Counts of everything held, worn and in the off hand, by name. Not slot 0: what a craft would give is not there yet. */
function held(bot) {
    const counts = {};
    for (const stack of (bot.inventory?.slots ?? []).slice(1)) if (stack?.name) counts[stack.name] = (counts[stack.name] ?? 0) + stack.count;
    return counts;
}
const total = (counts) => Object.values(counts).reduce((sum, n) => sum + n, 0);

// ---- what things are worth: about how many seconds of work it takes to get one again ----

const WORTH = [
    [/^(elytra|totem_of_undying|enchanted_golden_apple)$/, 900], [/^netherite_/, 900], [/^ancient_debris$/, 300],
    [/^ender_eye$/, 180], [/^(ender_pearl|blaze_rod)$/, 100], [/^blaze_powder$/, 50],
    [/^diamond_(chestplate|leggings)$/, 700], [/^diamond_(helmet|boots|pickaxe|axe)$/, 400], [/^diamond_/, 250], [/^diamond_block$/, 900], [/^diamond$/, 100],
    [/^iron_(chestplate|leggings)$/, 120], [/^iron_block$/, 130], [/^(iron|golden)_(helmet|boots|leggings|chestplate|pickaxe|axe|sword|shovel|hoe)$/, 50],
    [/^(bow|crossbow|shield|bucket|water_bucket|lava_bucket|shears|flint_and_steel|golden_apple|trident)$/, 45], [/_bed$/, 40],
    [/^obsidian$/, 30], [/^(iron_ingot|raw_iron|gold_ingot|raw_gold)$/, 14], [/^(chainmail|leather)_/, 25], [/^stone_/, 12],
    [/^(cooked_|bread|baked_potato|golden_carrot)/, 6], [/^(flint|feather)$/, 8], [/_wool$/, 12], [/^(arrow|string)$/, 3], [/_log$|^crafting_table$|^furnace$|^chest$/, 4], [/^coal$|^charcoal$|_planks$/, 1.5],
];
export const worthOf = (name) => WORTH.find(([pattern]) => pattern.test(name))?.[1] ?? 0.2;
export const worthOfAll = (counts) => Object.entries(counts).reduce((sum, [name, n]) => sum + worthOf(name) * n, 0);

/** What is kept for later and hard to get again. Not the tools and armour in use: they are no good in a chest. */
export const isTreasure = (name) => /^(ender_eye|ender_pearl|blaze_rod|blaze_powder|diamond|diamond_block|netherite_ingot|netherite_scrap|ancient_debris|obsidian|elytra|totem_of_undying|enchanted_golden_apple)$/.test(name);

/** "7 blaze_rod, 3 diamond and 12 more kinds", the most precious first. */
export function listItems(counts, most = 8) {
    const names = Object.keys(counts).filter(name => counts[name] > 0).sort((a, b) => worthOf(b) * counts[b] - worthOf(a) * counts[a]);
    return names.slice(0, most).map(name => `${counts[name]} ${name}`).join(', ') + (names.length > most ? ` and ${names.length - most} more kinds` : '');
}

// ---- keeping the record ----

/**
 * Start keeping the record. Called once, before the bot has logged in: the server says its simulation distance and
 * the hash of its seed only then, and the hash is how a record of another world is known.
 * @param {string|null} file - where it is kept. null keeps it in memory only.
 */
export function watchBelongings(bot, file = null) {
    if (bot.belongings) return;
    const own = bot.belongings = { world: null, age: null, simulation: 10, deaths: [], chests: [], trail: [], eyes: { rods: false, pearls: false, filled: null } };
    files.set(own, file);
    bot._client?.on('login', (packet) => {
        if (packet.simulationDistance) own.simulation = packet.simulationDistance;
        own.world = String(packet.worldState?.hashedSeed ?? packet.hashedSeed ?? '');
    });
    bot._client?.on('simulation_distance', (packet) => { if (packet.distance) own.simulation = packet.distance; });

    // the server may have emptied the inventory by the time it says that the bot is dead, so what it held a moment
    // ago is kept: the fullest of the last two looks
    let looks = [];
    let saved_at = 0, dirty = false, bare = 0;
    const save = () => { saved_at = Date.now(); dirty = false; write(own); };
    const look = () => {
        if (!(bot.health > 0) || !bot.entity) return;
        looks = [held(bot), ...looks].slice(0, 2);
        if (leaveCrumb(bot, own)) dirty = true;
        if (noteEnough(bot)) dirty = true;
    };
    const every = setInterval(look, 500);
    every.unref?.();
    bot.once?.('end', () => { clearInterval(every); if (own.age !== null) save(); });

    bot.on('time', () => {
        const now = bot.time?.age;
        if (!Number.isFinite(now)) return;
        if (own.age === null) read(own, now);
        const passed = own.age === null ? 0 : now - own.age;
        own.age = now;
        for (const death of own.deaths) {
            if (passed <= 0) continue;
            if (timePasses(bot, death)) death.near_at = now;
            else if (now - (death.near_at ?? -Infinity) > LINGER) continue;
            death.aged += passed;
            dirty = true;
        }
        const before = own.deaths.length;
        // standing where they lay with not one item in sight, five looks in a row: they were picked up, or are lost
        const here = own.deaths.find(death => clean(bot.game?.dimension) === death.dimension && bot.health > 0 && apart(bot.entity.position, death.at) < 10);
        const seen = here && Object.values(bot.entities).some(e => e.name === 'item' && apart(e.position, here.at) < 48);
        bare = here && !seen ? bare + 1 : 0;
        if (bare >= 5) forgetDeath(bot, here);
        own.deaths = own.deaths.filter(death => death.aged < ITEM_LIFE);
        if (own.deaths.length !== before || (dirty && Date.now() - saved_at > 15000)) save();
    });

    bot.on('death', () => {
        const items = [held(bot), ...looks].sort((a, b) => total(b) - total(a))[0];
        looks = [];
        if (!total(items) || !bot.entity) return;
        // what is lost here is not had any more: it may be hunted for again, up to the full number
        if (items.blaze_rod || items.blaze_powder || items.ender_eye) own.eyes.rods = false;
        if (items.ender_pearl || items.ender_eye) own.eyes.pearls = false;
        const p = bot.entity.position, p0 = p.clone?.() ?? { ...p };
        const near = (dx, dy, dz) => { try { return bot.blockAt(p.offset(dx, dy, dz))?.name ?? ''; } catch { return ''; } };
        const death = {
            at: cellOf(p), dimension: clean(bot.game?.dimension), time: Date.now(), aged: 0, near_at: own.age, items, tries: 0,
            lava: near(0, 0, 0) === 'lava',
            by_lava: [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(at => near(...at) === 'lava'),
            wet: /water|seagrass|kelp/.test(near(0, 0, 0)),
            void: p.y < (bot.game?.minY ?? -64),
            mobs: Object.values(bot.entities).filter(e => e !== bot.entity && isHostile(e) && apart(e.position, p) < 16).map(e => e.name),
        };
        // died on the way back to an earlier one: that way is more dangerous than it looked
        for (const earlier of own.deaths) if (Date.now() - (earlier.going ?? 0) < 180000) { earlier.tries++; earlier.going = 0; }
        own.deaths.push(death);
        // which things on the ground are this death's: they come in the moment after it. A rod from a blaze killed beside
        // them later is another one
        const dropped = (entity) => { if (entity.name === 'item' && apart(entity.position, p0) < 6) (death.ids ??= []).push(entity.id); };
        bot.on('entitySpawn', dropped);
        setTimeout(() => bot.removeListener('entitySpawn', dropped), 1000).unref?.();
        // the least worth goes, not the oldest: a few deaths with bare hands must not push out the one with the rods
        if (own.deaths.length > 6) own.deaths.splice(own.deaths.indexOf(own.deaths.toSorted((a, b) => worthOfAll(a.items) - worthOfAll(b.items))[0]), 1);
        if (own.age !== null) save();
        // with keepInventory on nothing was dropped: it is all still there when the bot is up again
        bot.once('spawn', () => setTimeout(() => {
            const kept = held(bot);
            if (total(kept) < total(items) / 2) return;
            own.deaths = own.deaths.filter(other => other !== death);
            if (own.age !== null) save();
        }, 1500));
    });

    // what is picked up where a death's things lie is struck off, whatever the bot was doing there: digging past, or
    // stepping on it before a command to fetch it had begun. That command counted from its own start, and said that
    // nothing had been found
    bot.on('playerCollect', (collector, collected) => {
        if (collector !== bot.entity) return;
        let stack = null;
        try { stack = collected.getDroppedItem?.(); } catch { /* not known what it was */ }
        if (!stack) return;
        let left = stack.count ?? 1;
        for (const death of own.deaths.filter(d => d.dimension === clean(bot.game?.dimension) && d.items[stack.name] > 0 && (d.ids ? d.ids.includes(collected.id) : apart(collected.position ?? bot.entity.position, d.at) < 10))) {
            const back = Math.min(left, death.items[stack.name]);
            death.back = { ...death.back, [stack.name]: (death.back?.[stack.name] ?? 0) + back };
            death.items = { ...death.items, [stack.name]: death.items[stack.name] - back };
            if (!death.items[stack.name]) delete death.items[stack.name];
            left -= back;
            dirty = true;
            if (Object.keys(death.items).length === 0) forgetDeath(bot, death);
            if (left <= 0) break;
        }
    });

    // every chest is opened through these, by a skill or by written code. mineflayer adds them just before the login
    if (typeof bot.openContainer === 'function') watchChests(bot);
    else bot.once('login', () => watchChests(bot));
}

function watchChests(bot) {
    const own = bot.belongings;
    for (const name of ['openContainer', 'openChest']) {
        const open = bot[name];
        if (typeof open !== 'function') continue;
        bot[name] = async (block, ...rest) => {
            const window = await open(block, ...rest);
            if (block?.position && CONTAINERS.includes(block.name)) {
                const note = () => { noteChest(bot, block, window.containerItems()); if (own.age !== null) write(own); };
                note();
                window.once?.('close', note);
            }
            return window;
        };
    }
}

/** Whether things get older at a place: near enough to the bot, or round the world's spawn. */
export function timePasses(bot, { at, dimension }) {
    if (!bot.entity || clean(bot.game?.dimension) !== dimension) return false;
    if (chunkApart(at, bot.entity.position) <= bot.belongings.simulation) return true;
    return dimension === 'overworld' && !!bot.spawnPoint && chunkApart(at, bot.spawnPoint) <= 1;
}

/** Seconds the items of a death have left, once time passes where they lie. */
export const secondsLeft = (death) => Math.max(0, (ITEM_LIFE - death.aged) / 20);

export function forgetDeath(bot, death) {
    const own = bot.belongings;
    own.deaths = own.deaths.filter(other => other !== death);
    if (own.age !== null) write(own);
}

function noteChest(bot, block, stacks) {
    const own = bot.belongings;
    // the two halves of a double chest are one: known by the lower corner
    const properties = block.getProperties?.() ?? {};
    const at = cellOf(block.position);
    if (properties.type === 'left' || properties.type === 'right') {
        const [dx, dz] = { north: [1, 0], east: [0, 1], south: [-1, 0], west: [0, -1] }[properties.facing] ?? [0, 0];
        const sign = properties.type === 'left' ? 1 : -1;
        at.x = Math.min(at.x, at.x + dx * sign);
        at.z = Math.min(at.z, at.z + dz * sign);
    }
    const items = {};
    for (const stack of stacks) if (stack) items[stack.name] = (items[stack.name] ?? 0) + stack.count;
    const dimension = clean(bot.game?.dimension);
    own.chests = own.chests.filter(chest => !(chest.dimension === dimension && chest.at.x === at.x && chest.at.y === at.y && chest.at.z === at.z));
    own.chests.push({ at, dimension, kind: block.name, items, time: Date.now() });
    if (own.chests.length > 60) own.chests.shift();
}

/** The chests that are known, nearest first and those of this dimension before the others. One that is seen to be gone is forgotten. */
export function chestsOf(bot) {
    const own = bot.belongings;
    if (!own || !bot.entity) return [];
    const here = clean(bot.game?.dimension);
    own.chests = own.chests.filter(chest => {
        if (chest.dimension !== here || apart(chest.at, bot.entity.position) > 64) return true;
        const block = bot.blockAt(new Vec3(chest.at.x, chest.at.y, chest.at.z));
        return !block || CONTAINERS.includes(block.name);
    });
    return own.chests.map(chest => ({ ...chest, distance: chest.dimension === here ? apart(chest.at, bot.entity.position) : Infinity }))
        .sort((a, b) => a.distance - b.distance);
}

function read(own, age) {
    const file = files.get(own);
    if (!file) return;
    let kept;
    try { kept = JSON.parse(readFileSync(file, 'utf8')); } catch { return; }
    // another world, or the same seed begun again: none of it is there
    if (kept.world !== own.world || !(kept.age <= age)) return;
    const whole = (list, more) => (Array.isArray(list) ? list : []).filter(entry => entry && Number.isFinite(entry.at?.x + entry.at?.y + entry.at?.z) && entry.items && more(entry));
    const deaths = whole(kept.deaths, death => Number.isFinite(death.aged) && Array.isArray(death.mobs));
    // when the bot left, the server went on for a moment with where it was
    for (const death of deaths) if (kept.age - (death.near_at ?? -Infinity) <= LINGER) death.aged += Math.min(LINGER, age - kept.age);
    own.deaths.unshift(...deaths);
    own.chests.unshift(...whole(kept.chests, chest => chest.kind));
    const { rods, pearls, filled } = kept.eyes ?? {};
    own.eyes = { rods: own.eyes.rods || rods === true, pearls: own.eyes.pearls || pearls === true, filled: own.eyes.filled ?? (Number.isInteger(filled) ? filled : null) };
    if (Array.isArray(kept.trail)) own.trail.unshift(...kept.trail.filter(Array.isArray));
}

function write(own) {
    const file = files.get(own);
    if (!file) return;
    try {
        mkdirSync(path.dirname(file), { recursive: true });
        const { world, age, deaths, chests, trail, eyes } = own;
        writeFileSync(file + '.new', JSON.stringify({ world, age, deaths, chests, trail, eyes }));
        renameSync(file + '.new', file);
    } catch (err) {
        console.warn('Could not save the belongings:', err.message);
    }
}

// ---- how many rods and pearls are enough ----

const FRAMES = 12;      // of the End portal, an eye in each
const SPARE_EYES = 2;   // so many break on the way to the stronghold at most

/** Rods, powder, pearls and eyes carried and in the known chests. What a death dropped is not had until it is picked up. */
function eyeGoods(bot) {
    const sum = { blaze_rod: 0, blaze_powder: 0, ender_pearl: 0, ender_eye: 0 };
    for (const items of [held(bot), ...chestsOf(bot).map(chest => chest.items)]) for (const name in sum) sum[name] += items[name] ?? 0;
    return sum;
}

/**
 * How many blaze rods and ender pearls are still to be got: for 14 eyes, that is 7 rods and 14 pearls, and never more. An eye
 * counts as its pearl and its half of a rod. Once there was enough, an eye that broke is not made up for while there are 12,
 * and when the frames of the portal have been seen, what they still lack is all that is needed.
 * @returns {{rods: number, pearls: number, had: object}}
 */
export function stillNeeded(bot) {
    const had = eyeGoods(bot), { rods, pearls, filled } = bot.belongings?.eyes ?? {};
    const eyes = (enough) => Number.isInteger(filled) ? FRAMES - filled : enough ? FRAMES : FRAMES + SPARE_EYES;
    return {
        rods: Math.max(0, Math.ceil((eyes(rods) - had.ender_eye - had.blaze_powder) / 2 - had.blaze_rod)),
        pearls: Math.max(0, eyes(pearls) - had.ender_eye - had.ender_pearl),
        had,
    };
}

/** Notes when there is enough for 14 eyes. Not while a chest is open: what is taken out of it would count twice. */
function noteEnough(bot) {
    const { eyes } = bot.belongings;
    if (bot.currentWindow || (eyes.rods && eyes.pearls)) return false;
    const { blaze_rod, blaze_powder, ender_pearl, ender_eye } = eyeGoods(bot), before = { ...eyes };
    eyes.rods ||= 2 * blaze_rod + blaze_powder + ender_eye >= FRAMES + SPARE_EYES;
    eyes.pearls ||= ender_pearl + ender_eye >= FRAMES + SPARE_EYES;
    return eyes.rods !== before.rods || eyes.pearls !== before.pearls;
}

/** Notes how many frames of the End portal have an eye. */
export function noteFrames(bot, filled) {
    const own = bot.belongings;
    if (!own?.eyes || own.eyes.filled === filled) return;
    own.eyes.filled = filled;
    if (own.age !== null) write(own);
}

/**
 * What a hunt may still bring: the number asked for, or what is needed when that is less.
 * @param {'rods'|'pearls'} what
 * @returns {{want: number, line: string}} line says why when it is less than asked for, else it is empty.
 */
export function huntFor(bot, what, asked) {
    const needed = stillNeeded(bot), want = Math.min(asked, needed[what]);
    if (want >= asked) return { want: asked, line: '' };
    const name = what === 'rods' ? 'blaze rod' : 'ender pearl', had = listItems(needed.had);
    return { want, line: want === 0
        ? `No hunt: you have all the ${name}s you need${had ? `, with ${had} carried and in the chests you know` : ', the portal has its eyes'}. Go on with the next thing.`
        : `${want} more ${name}${want > 1 ? 's' : ''} and it is enough${had ? `, with ${had} carried and in the chests you know` : ''}: the hunt stops there, not at ${asked}.` };
}

// ---- the way back ----

/** Notes where the bot is, every few blocks. Entries are [x, y, z, dimension, 1 when it was walked to from the one before]. */
function leaveCrumb(bot, own) {
    const p = bot.entity.position;
    if (!bot.entity.onGround && !bot.entity.isInWater) return false;
    const last = own.trail.at(-1);
    const dimension = clean(bot.game?.dimension);
    const step = last && last[3] === dimension ? Math.hypot(last[0] + 0.5 - p.x, last[1] - p.y, last[2] + 0.5 - p.z) : Infinity;
    if (step < 4) return false;
    own.trail.push([Math.floor(p.x), Math.floor(p.y + 0.01), Math.floor(p.z), dimension, step < 14 ? 1 : 0]);
    if (own.trail.length > TRAIL_LENGTH) own.trail.shift();
    return true;
}

/**
 * The best way from one place to another over ground the bot has walked before. A search for a path down a mine or
 * a stair it dug itself takes long and often fails, where the way it came is known. Getting onto the trail, or
 * going straight there, counts for more than walking along it, and climbing or sinking off it for more again.
 * @param {number} climb - what a block up or down off the trail costs: much for a bot with nothing to dig with.
 * @returns {{points: {x: number, y: number, z: number}[], cost: number}} the places to go through, the last being the target.
 */
export function wayBack(trail, from, to, dimension, climb = 2) {
    const off = (a, b) => Math.hypot(a.x - b.x, a.z - b.z) * 1.3 + Math.abs(a.y - b.y) * climb;
    const nodes = trail.filter(crumb => crumb[3] === dimension);
    const at = nodes.map(([x, y, z]) => ({ x, y, z }));
    const links = at.map(() => []);
    const join = (i, j) => { const d = apart(at[i], at[j]); links[i].push([j, d]); links[j].push([i, d]); };
    const cells = new Map();
    for (let i = 0; i < at.length; i++) {
        if (i > 0 && nodes[i][4]) join(i - 1, i);
        // where the trail comes by again, it can be left out what lies between
        const cx = at[i].x >> 2, cz = at[i].z >> 2;
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++)
            for (const j of cells.get(`${cx + dx},${at[i].y + dy},${cz + dz}`) ?? [])
                if (j < i - 1 && apart(at[i], at[j]) <= 3) join(j, i);
        // the last few visits to a cell are enough: they are joined to the ones before them
        const key = `${cx},${at[i].y},${cz}`;
        cells.set(key, [...(cells.get(key) ?? []).slice(-3), i]);
    }
    // from the target outward, over the trail
    const cost = at.map(p => off(p, to)), next = at.map(() => -1), done = at.map(() => false);
    for (;;) {
        let i = -1;
        for (let j = 0; j < at.length; j++) if (!done[j] && (i < 0 || cost[j] < cost[i])) i = j;
        if (i < 0) break;
        done[i] = true;
        for (const [j, d] of links[i]) if (cost[i] + d < cost[j]) { cost[j] = cost[i] + d; next[j] = i; }
    }
    let first = -1, best = off(from, to);
    for (let i = 0; i < at.length; i++) if (cost[i] + off(from, at[i]) < best) { best = cost[i] + off(from, at[i]); first = i; }
    const points = [];
    for (let i = first; i >= 0; i = next[i]) points.push(at[i]);
    points.push(cellOf(to));
    return { points, cost: best };
}

// ---- judging ----

/**
 * Whether the items of a death are worth going back for.
 * @returns {{go: boolean, why: string, left: number, seconds: number, distance: number, points: object[], possible: boolean, lost: boolean}}
 *   left: seconds the items have, once time passes where they lie; seconds: how long the way takes; possible: it can
 *   be gone to from here, worth it or not; lost: they are gone for good.
 */
export function judgeDeath(bot, death) {
    const left = secondsLeft(death);
    const items = death.lava ? Object.fromEntries(Object.entries(death.items).filter(([name]) => /^netherite_|^ancient_debris$/.test(name))) : death.items;
    const verdict = (go, why, more = {}) => ({ go, why, left, seconds: 0, distance: Infinity, points: [], possible: go, lost: false, ...more });
    const lost = { lost: true };
    if (death.void) return verdict(false, 'they fell into the void', lost);
    if (left <= 0) return verdict(false, 'they have vanished', lost);
    if (!total(items)) return verdict(false, 'you died in lava, which burns what falls into it', lost);
    if (clean(bot.game?.dimension) !== death.dimension)
        return verdict(false, `they lie in the ${death.dimension}. Their time stands still while you are in another dimension, so get gear and food first and then go there`);
    const me = bot.entity.position;
    const can_dig = Object.keys(held(bot)).some(name => name.endsWith('_pickaxe'));
    const { points, cost } = wayBack(bot.belongings.trail, me, death.at, death.dimension, can_dig ? 2 : 6);
    const distance = apart(me, death.at);
    const seconds = cost / 4;
    // the clock only runs on the last part of the way
    const range = bot.belongings.simulation * 16;
    const running = timePasses(bot, death) ? seconds : Math.min(seconds, range / 4);
    const more = { seconds, distance, points };
    if (running > left) return verdict(false, `they vanish about ${Math.round(running - left)} seconds before you can be there`, more);

    const armed = Object.keys(held(bot)).some(name => /_sword$|_axe$/.test(name));
    const dangers = [];
    let danger = 0;
    if (death.mobs.length) { danger += Math.min(6, death.mobs.length) * (armed ? 15 : 35); dangers.push(`${[...new Set(death.mobs)].join(', ')} near them when you died`); }
    if (death.lava || death.by_lava) { danger += 60; dangers.push('lava'); }
    if (death.wet) { danger += 20; dangers.push('water'); }
    if (death.tries > 0) { danger += 80 * death.tries; dangers.push(`you died ${death.tries === 1 ? 'once' : `${death.tries} times`} on the way back to them`); }
    if (bot.health < 10) { danger += 60; dangers.push(`your health is ${Math.round(bot.health)}`); }
    const worth = worthOfAll(items);
    const price = 2 * seconds + danger;
    const said = dangers.length ? ` Dangers: ${dangers.join('; ')}.` : '';
    return verdict(worth >= price, worth >= price
        ? `worth about ${Math.round(worth)} seconds of work, for ${Math.round(seconds)} seconds of way.${said}`
        : `they are worth only about ${Math.round(worth)} seconds of work, and the way takes ${Math.round(seconds)} seconds.${said}`, { ...more, possible: true });
}

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** One line on the items of a death: what, where, how long they last, and whether to go. */
export function describeDeath(bot, death) {
    const verdict = judgeDeath(bot, death);
    const running = timePasses(bot, death);
    const time = verdict.left <= 0 || death.void ? '' : running
        ? ` They vanish in ${clock(verdict.left)}.`
        : ` Their clock stands still while you are ${clean(bot.game?.dimension) === death.dimension ? `more than ${bot.belongings.simulation * 16} blocks away` : 'in another dimension'}: ${clock(verdict.left)} left once you are near.`;
    const far = Number.isFinite(verdict.distance) ? `, ${Math.round(verdict.distance)} blocks away` : '';
    return `Dropped when you died at (${death.at.x}, ${death.at.y}, ${death.at.z}) in the ${death.dimension}${far}: ${listItems(death.items)}.${time} ` +
        `${verdict.go ? 'Worth fetching with recoverItems' : 'Not worth fetching now'}: ${verdict.why.replace(/\.$/, '')}.`;
}

const ON_THE_WAY = 24; // blocks

/** What is said to the model when it carries hard to replace things into danger, or null. */
export function treasureHint(bot) {
    const own = bot.belongings;
    if (!own || !bot.entity || bot.game?.gameMode === 'creative') return null;
    const dimension = clean(bot.game?.dimension);
    if (dimension === 'the_end') return null; // what it carries there is for there
    const treasure = Object.fromEntries(Object.entries(held(bot)).filter(([name]) => isTreasure(name)));
    // eyes are carried to the stronghold: that is what they are for
    if (dimension === 'overworld') delete treasure.ender_eye;
    if (worthOfAll(treasure) < 300) return null;
    const danger = dimension === 'the_nether' ? 'in the nether' : bot.health <= 8 ? `at ${Math.round(bot.health)} health`
        : bot.entity.position.y < 40 ? 'deep underground' : bot.time?.timeOfDay > 13000 && bot.time.timeOfDay < 23000 ? 'out at night' : null;
    if (!danger) return null;
    const chest = chestsOf(bot).find(known => known.distance < 200);
    // (r4) in the nether rods and pearls stay on the body: only a chest that is on the way is worth a word there
    if (dimension === 'the_nether' && !(chest?.distance < ON_THE_WAY)) return null;
    return `You carry ${listItems(treasure, 5)} ${danger}, and a death here loses them. ` +
        `bankItems puts them in a chest: ${chest ? `the nearest you know is ${Math.round(chest.distance)} blocks away at (${chest.at.x}, ${chest.at.y}, ${chest.at.z})` : 'you know none near, it places one if you carry a chest or 8 planks'}.`;
}

/** The lines of !stats about all this. Empty when there is nothing to say. */
export function belongingsLines(bot) {
    const own = bot.belongings;
    if (!own || !bot.entity) return [];
    // junk is not worth a line, and what is lost for good is said for the first minutes only
    const told = own.deaths.filter(death => {
        if (worthOfAll(death.items) < 30) return false;
        if (Date.now() - death.time < 180000) return true;
        const { lost, possible } = judgeDeath(bot, death);
        return !lost && (possible || death.dimension !== clean(bot.game?.dimension));
    });
    const lines = told.sort((a, b) => worthOfAll(b.items) - worthOfAll(a.items)).slice(0, 3).map(death => describeDeath(bot, death));
    const hint = treasureHint(bot);
    if (hint) lines.push(hint);
    return lines;
}
