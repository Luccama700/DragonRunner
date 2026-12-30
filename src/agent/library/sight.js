// What the bot has seen. The client holds every block of the loaded chunks, also those inside rock, and a player
// does not. With the setting "sight" on "xray" (the default) block searches and lists name every loaded block, as they
// always did. On "honest" they name only what can be seen from where the bot stands, whichever way it faces, or what
// it has seen before, and the texts for the model say so (HONEST_COMMANDS, HONEST_CODE).
//
//   findSeenBlocks  bot.findBlocks, but honest. Everything that looks for blocks goes through it
//   isKnown         whether one block may be named
//   sightNote       ", out of sight, seen 3 min ago", for a list
//   recallPlaces    things worth remembering (ores, chests, portals...) seen before, also where no chunk is loaded now
//   startSight      looks around twice a second, so that what the bot walks past is remembered
//   knowsMob        whether one mob, player or thing lying about may be known of: seen, seen just now, or heard
//   mobNote         ", heard, not seen", for a list
//
// What reads one block with bot.blockAt is not held to this: pathfinding, the reflexes' look at the blocks around the
// bot, and the check a skill makes of the next block for lava before it digs, which a careful player makes with his
// ears. Nor is what isKnown says of a liquid within a few blocks. A search by a reflex (water when on fire) is.
//
// Mobs: what the model is told (lists, places, generated code) is held to knowsMob, and so is a command at its start: for a type
// of mob of which none is known it does nothing. What runs after that is not: a skill, a fight or a reflex picks from all that
// is loaded, so an attack on a type goes to the nearest, and the next after it, whether that one is in view or not. A thing that
// lies within ITEM_NEAR blocks counts as seen, in a hole or behind rock too: a player finds what he has just dug out or killed.
// A mob is only looked at when something asks for it, so "seen a moment ago" counts from the last list or question.
//
// (r4) Held to what was seen since 4.5, on "honest": the ground, roof and depth of a place (search.js groundAt, hasRoof, closed.js isDeep,
// travel.js buried), land and water for a way out (stronghold_way.js dryAbove, afloat.js dryStandNear, skills.js goToSurface, dryGroundToward),
// places to stand, hide or build (nether.js standSites, skills.js coverSpot, nowhereToHide, rankedVantages, obsidian.js frameCost), the chunks a
// search has looked at (chunkSeen), and the mobs that decide a job (stronghold_way.js nearestFoe, recover.js): known ones only.
// Not held to it, and left so: what is within about six blocks of the bot, where a player feels his way (skills.js swimToShore, sourcesAbout,
// recover.js portalExit, afloat.js standToMake, escape.js takeWater), the sky light of the bot's own cell (stronghold_way.js underRock), the
// reflexes, and everything in the End.
//
// Limits: light and fog are not looked at (a dark cave is seen as a lit one, and a mob in the dark as well). The pathfinder
// plans through what is loaded.
//
// KEEP IT CHEAP. A look costs about a millisecond, and tests/unit/sight.test.js holds it to that order. Blocks are
// read as state ids straight from the chunk sections: a Block object for each would cost a hundred times as much.

import { createRequire } from 'module';
import { readFileSync, renameSync, writeFileSync } from 'fs';
import settings from '../settings.js';
import { onTick } from '../../utils/tick.js';

const require = createRequire(import.meta.url);

const LOOK_TICKS = 10; // between two looks around
const LOOK_RAYS = 600; // in one look
const LOOK_RANGE = 64; // how far they go
const NOTICE_RANGE = 48; // how far things worth remembering are noticed one by one
const NOTICE_BUDGET = 300; // how many of those one look checks by themselves. The next look goes on with the rest
const NOTICE_AGAIN = 10; // seconds before one that was seen is checked again
const LOOKS_IN_PLACE = 25; // from one place with nothing changed, after which there is nothing new to see
const MURK_LIMIT = 24; // how much water and leaves can be seen through, see murkOf
const HEARING = 3.5; // a liquid this near to the body, feet to eyes, is heard through rock
const MOB_HEARING = 16; // a mob this near is heard, through rock too
const MOB_MEMORY = 5000; // ms for which one that has gone out of sight is still known of, and where it is
const STAYS = { end_crystal: Infinity, item: 60000 }; // these do not walk off
const ITEM_NEAR = 6; // blocks within which a dropped item is known, in view or not
const MOB_AGAIN = 200; // ms before one in view is looked for again. One that is not in view is looked for every tick
const LIVING = new Set(['hostile', 'mob', 'animal', 'passive', 'water_creature', 'ambient', 'living', 'player']); // what makes a sound
const BOSS_BAR = new Set(['ender_dragon', 'wither']); // the game shows these to every player about, wherever they are
const MAX_SECTIONS = 6000; // of 16x16x16 blocks remembered, 8 KB each
const MAX_PLACES = 3000;
const PRUNE_LOOKS = 20; // every so many looks, places in view that are gone are forgotten
const SAVE_SECONDS = 20; // between two times the places are written to bots/<name>/places.json

const NOTABLE = /_ore$|^ancient_debris$|chest$|^barrel$|spawner$|portal|_bed$|obsidian$|^nether_bricks$|^(crafting_table|furnace|blast_furnace|smoker|smithing_table|enchanting_table|brewing_stand|anvil|lava)$/;
// what the ground is made of anywhere: that there is some in the rock around tells nothing
const COMMON = /^(air|cave_air|void_air|water|bedrock|stone|deepslate|granite|diorite|andesite|tuff|calcite|dripstone_block|dirt|coarse_dirt|grass_block|podzol|clay|mud|sand|red_sand|sandstone|red_sandstone|terracotta|gravel|snow|snow_block|ice|packed_ice|netherrack|basalt|blackstone|soul_sand|soul_soil|magma_block|end_stone)$|_log$|_leaves$/;
const IN_MASSES = /^(lava|nether_bricks|obsidian)$/; // remembered where a ray meets them, but too many to check one by one

/** Whether the bot is held to what it can see. */
export function isHonest() {
    return settings.sight === 'honest';
}

// What the model is told of it, on "honest" only. The manual of each command and function is written for "xray"
const HONEST_COMMANDS = 'Blocks are found and listed only if you can see them from where you are, whichever way you face, or saw them before. What is inside rock is not listed, or shown as hidden: dig or walk to where it shows. Mobs and players are listed only if you can see them, saw them within the last 5 seconds or hear them within 16 blocks, and a command for a type of mob does nothing if you know of none. Dropped items only if you see them, saw them in the last minute, or are or were within 6 blocks of them.\n';
const HONEST_CODE = "Blocks are found only if the bot can see them from where it is or has seen them before. Any other is named 'unknown' by bot.blockAt and world.getBlockAtPosition: it is neither solid nor empty, so go and look, or dig towards it, before you count on it. Lava and water within 3 blocks are named even then. bot.entities, bot.nearestEntity and the entity functions of world hold only what the bot can see, saw within the last 5 seconds or hears within 16 blocks, and dropped items within 6 blocks.\n";
/** A line for the command docs ('commands') or the code docs ('code') on what is not shown. Empty on "xray". */
export function sightRule(docs) {
    if (!isHonest()) return '';
    return docs === 'code' ? HONEST_CODE : HONEST_COMMANDS;
}

// ---- what can be seen through ----
// For each block state, filled in when it is first met: the faces it covers whole (one bit each: -x +x -y +y -z +z),
// how much it dims the view, and whether it is worth remembering.
const tables = new Map(); // by game version

function tableFor(registry) {
    const key = registry.version?.minecraftVersion ?? registry;
    if (tables.has(key)) return tables.get(key);
    const Block = require('prismarine-block')(registry);
    const size = registry.blocksArray.reduce((most, block) => Math.max(most, block.maxStateId), 0) + 1;
    const table = { registry, Block, met: new Uint8Array(size), covers: new Uint8Array(size), murk: new Uint8Array(size), notable: new Uint8Array(size), common: new Uint8Array(size) };
    tables.set(key, table);
    return table;
}

function meet(table, state) {
    const block = table.Block.fromStateId(state, 0);
    table.met[state] = 1;
    table.covers[state] = coversOf(block, table.registry.blocksByStateId[state]?.filterLight);
    table.murk[state] = murkOf(block.name);
    table.common[state] = COMMON.test(block.name) ? 1 : 0;
    const notable = NOTABLE.test(block.name) && (block.name !== 'lava' || block.metadata === 0);
    table.notable[state] = !notable ? 0 : IN_MASSES.test(block.name) ? 1 : 2; // 2: also noticed one by one
}

function coversOf(block, filter_light) {
    if (block.name === 'lava' || block.name === 'powder_snow') return 63;
    if (block.transparent) return 0;
    if (filter_light === 15) return 63; // also soul sand and mud, which look whole and are a little lower to stand on
    let covers = 0;
    for (const [x1, y1, z1, x2, y2, z2] of block.shapes ?? []) {
        const x = x1 <= 0 && x2 >= 1, y = y1 <= 0 && y2 >= 1, z = z1 <= 0 && z2 >= 1;
        if (y && z) covers |= (x1 <= 0 ? 1 : 0) | (x2 >= 1 ? 2 : 0);
        if (x && z) covers |= (y1 <= 0 ? 4 : 0) | (y2 >= 1 ? 8 : 0);
        if (x && y) covers |= (z1 <= 0 ? 16 : 0) | (z2 >= 1 ? 32 : 0);
    }
    return covers;
}

function murkOf(name) {
    if (name.endsWith('_leaves')) return 5;
    return /^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass|cobweb)$/.test(name) ? 1 : 0;
}

const placeKey = (name, x, y, z) => `${name} ${x >> 3} ${y >> 3} ${z >> 3}`;
const sectionKey = (sx, sy, sz) => ((sx + 1048576) * 2097152 + (sz + 1048576)) * 64 + (sy + 16);

class Sight {
    constructor(bot) {
        this.bot = bot;
        this.table = tableFor(bot.registry);
        this.born = Date.now();
        this.worlds = {}; // by dimension: { seen: section key -> when each of its blocks was seen, places }
        this.notables = new WeakMap(); // chunk section -> its blocks worth remembering, as [x, y, z, ...]
        this.tags = new Float64Array(64); // the columns read last, by the low bits of where they are
        this.columns = new Array(64);
        this.places_file = `./bots/${bot.username}/places.json`;
        this.saved_at = 0;
        this.unsaved = false;
        if (settings.load_memory) this.load(); // a restart in the same world, like the rest of the memory
        this.ray_count = 0;
        this.look_from = '';
        this.looks_here = 0;
        this.looks = 0;
        this.notice_from = 0;
        this.mobs = new Map(); // entity id -> { entity, seen_at, looked_at, at }
        this.begin();
        bot.on?.('blockUpdate', (before, after) => { if (isHonest()) this.changed(before, after); });
        bot.on?.('blockPlaced', (before, after) => { if (isHonest()) this.placed(after.position); });
    }

    /** Called before a round of reading: takes up where the eyes are, and forgets columns that may have been unloaded. */
    begin() {
        const { bot } = this;
        this.tags.fill(NaN);
        const p = bot.entity.position;
        this.ex = p.x; this.ey = p.y + (bot.entity.eyeHeight ?? 1.62); this.ez = p.z;
        const world = this.worlds[bot.game?.dimension ?? ''] ??= { seen: new Map(), places: new Map() };
        if (world !== this.world) this.mark_key = null;
        this.world = world;
        this.now = Math.min(65535, Math.floor((Date.now() - this.born) / 1000) + 1);
    }

    // ---- reading blocks ----

    column(cx, cz) {
        const slot = (cx & 7) | (cz & 7) << 3, tag = cx * 4194304 + cz;
        if (this.tags[slot] !== tag) {
            this.tags[slot] = tag;
            this.columns[slot] = this.bot.world.getColumn(cx, cz);
        }
        return this.columns[slot];
    }

    /** The state id of a block, or -1 where no chunk is loaded. */
    state(x, y, z) {
        const column = this.column(x >> 4, z >> 4);
        if (!column) return -1;
        const min_y = column.minY ?? 0;
        if (y < min_y) return -1;
        const section = column.sections?.[(y - min_y) >> 4];
        if (section?.data?.get && column.minY !== undefined) return this.met(section.data.get((y & 15) << 8 | (z & 15) << 4 | (x & 15)));
        if (y >= min_y + (column.worldHeight ?? 256)) return this.met(0);
        return this.met(column.getBlockStateId({ x: x & 15, y, z: z & 15 }));
    }

    met(state) {
        if (this.table.met[state] === 0) meet(this.table, state);
        return state;
    }

    // ---- what is in view ----

    /** Whether nothing stands between the eyes and a point in block (gx, gy, gz). With `mark`, all on the way is taken as seen. */
    reaches(tx, ty, tz, gx, gy, gz, mark = false) {
        const { covers, murk } = this.table;
        const { ex, ey, ez } = this;
        let x = Math.floor(ex), y = Math.floor(ey), z = Math.floor(ez);
        const dx = tx - ex, dy = ty - ey, dz = tz - ez;
        const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1;
        const stepx = dx === 0 ? Infinity : Math.abs(1 / dx), stepy = dy === 0 ? Infinity : Math.abs(1 / dy), stepz = dz === 0 ? Infinity : Math.abs(1 / dz);
        let nextx = dx === 0 ? Infinity : (dx > 0 ? x + 1 - ex : ex - x) * stepx;
        let nexty = dy === 0 ? Infinity : (dy > 0 ? y + 1 - ey : ey - y) * stepy;
        let nextz = dz === 0 ? Infinity : (dz > 0 ? z + 1 - ez : ez - z) * stepz;
        let covered = 0, dim = 0; // the block the eyes are in hides nothing
        for (;;) {
            if (x === gx && y === gy && z === gz) return true;
            let out, into;
            if (nextx <= nexty && nextx <= nextz) {
                if (nextx > 1) return false;
                x += sx; nextx += stepx; out = sx > 0 ? 2 : 1; into = 3 - out;
            } else if (nexty <= nextz) {
                if (nexty > 1) return false;
                y += sy; nexty += stepy; out = sy > 0 ? 8 : 4; into = 12 - out;
            } else {
                if (nextz > 1) return false;
                z += sz; nextz += stepz; out = sz > 0 ? 32 : 16; into = 48 - out;
            }
            if (covered & out) return false;
            const state = this.state(x, y, z);
            if (state < 0) return false;
            if (mark) this.mark(x, y, z, state);
            covered = covers[state];
            if (covered & into) return x === gx && y === gy && z === gz;
            dim += murk[state];
            if (dim > MURK_LIMIT) return x === gx && y === gy && z === gz;
        }
    }

    /** The faces of a block that are turned to the eyes and not covered by the block next to them. 64 if the eyes are in it. */
    openFaces(x, y, z) {
        const { covers } = this.table;
        const { ex, ey, ez } = this;
        const open = (nx, ny, nz, covering) => { const state = this.state(nx, ny, nz); return state >= 0 && !(covers[state] & covering); };
        let faces = 0, outside = false;
        if (ex < x) { outside = true; if (open(x - 1, y, z, 2)) faces |= 1; }
        else if (ex > x + 1) { outside = true; if (open(x + 1, y, z, 1)) faces |= 2; }
        if (ey < y) { outside = true; if (open(x, y - 1, z, 8)) faces |= 4; }
        else if (ey > y + 1) { outside = true; if (open(x, y + 1, z, 4)) faces |= 8; }
        if (ez < z) { outside = true; if (open(x, y, z - 1, 32)) faces |= 16; }
        else if (ez > z + 1) { outside = true; if (open(x, y, z + 1, 16)) faces |= 32; }
        return outside ? faces : 64;
    }

    /** Whether any part of a block is in view: the middles of its open faces, then their corners. */
    inView(x, y, z, faces = this.openFaces(x, y, z)) {
        if (faces === 0) return false;
        if (faces === 64) return true;
        for (const [a, b] of FACE_POINTS) {
            if (faces & 3 && this.reaches(x + (faces & 1 ? 0.01 : 0.99), y + a, z + b, x, y, z)) return true;
            if (faces & 12 && this.reaches(x + a, y + (faces & 4 ? 0.01 : 0.99), z + b, x, y, z)) return true;
            if (faces & 48 && this.reaches(x + a, y + b, z + (faces & 16 ? 0.01 : 0.99), x, y, z)) return true;
        }
        return false;
    }

    // ---- what is remembered ----

    times(x, y, z, make = false) {
        const key = sectionKey(x >> 4, y >> 4, z >> 4);
        if (key === this.mark_key) return this.mark_times;
        const { seen } = this.world;
        let times = seen.get(key);
        if (!times) {
            if (!make) return null;
            if (seen.size >= MAX_SECTIONS) seen.delete(seen.keys().next().value);
            seen.set(key, times = new Uint16Array(4096));
            (this.world.chunks ??= new Set()).add(`${x >> 4},${z >> 4}`); // (r4) the chunks of which something was seen, see chunkSeen
        }
        this.mark_key = key;
        return this.mark_times = times;
    }

    mark(x, y, z, state) {
        this.times(x, y, z, true)[(y & 15) << 8 | (z & 15) << 4 | (x & 15)] = this.now;
        if (this.table.notable[state] > 0) this.keepPlace(x, y, z, state);
    }

    /** When a block was last seen, in seconds since this bot started and not 0, or 0 if never. */
    markedAt(x, y, z) {
        return this.times(x, y, z)?.[(y & 15) << 8 | (z & 15) << 4 | (x & 15)] ?? 0;
    }

    /** Whether a loaded block was seen before, in this session or, if it is worth remembering, in one before it. */
    isRemembered(x, y, z, state) {
        if (this.markedAt(x, y, z) > 0) return true;
        if (state < 0 || this.table.notable[state] === 0) return false;
        const place = this.world.places.get(placeKey(this.table.Block.fromStateId(state, 0).name, x, y, z));
        return !!place && place.x === x && place.y === y && place.z === z;
    }

    /** Whether a loaded block is in view, or was seen before. */
    isSeen(x, y, z, faces) {
        if (this.isRemembered(x, y, z, this.state(x, y, z))) return true;
        if (!this.inView(x, y, z, faces)) return false;
        this.mark(x, y, z, this.state(x, y, z));
        return true;
    }

    /** One place is kept for each kind of block in a cube of 8, the last one seen there. */
    keepPlace(x, y, z, state) {
        const { places } = this.world;
        const name = this.table.Block.fromStateId(state, 0).name;
        const key = placeKey(name, x, y, z);
        places.delete(key); // so that the oldest stay in front
        places.set(key, { name, x, y, z, at: this.now });
        this.unsaved = true;
        if (places.size > MAX_PLACES) places.delete(places.keys().next().value);
    }

    /** Writes the places down, for after a restart. Does nothing where the bot has no folder, as in the tests. */
    save() {
        this.saved_at = this.now;
        const all = {};
        for (const [dimension, { places }] of Object.entries(this.worlds))
            all[dimension] = [...places.values()].map(({ name, x, y, z, at }) => [name, x, y, z, Math.round(this.born / 1000 + at)]);
        try {
            writeFileSync(`${this.places_file}.new`, JSON.stringify(all));
            renameSync(`${this.places_file}.new`, this.places_file); // whole or not at all, if the process ends here
            this.unsaved = false;
        } catch { /* next time */ }
    }

    load() {
        try {
            for (const [dimension, list] of Object.entries(JSON.parse(readFileSync(this.places_file, 'utf8')))) {
                const places = new Map(list.map(([name, x, y, z, at]) => [placeKey(name, x, y, z), { name, x, y, z, at: at - Math.round(this.born / 1000) }]));
                this.worlds[dimension] = { seen: new Map(), places };
            }
        } catch { /* none, or not one of ours: start with nothing */ }
    }

    /** A block that turned into another is known if that was seen, and otherwise no longer known. */
    changed(before, after) {
        const p = (after ?? before)?.position;
        if (!p || !this.bot.entity?.position) return;
        this.begin();
        const section = this.column(p.x >> 4, p.z >> 4)?.sections?.[(p.y - (this.column(p.x >> 4, p.z >> 4).minY ?? 0)) >> 4];
        if (section) this.notables.delete(section);
        if (before && after && before.type === after.type) return;
        this.looks_here = 0;
        if (before) {
            const key = placeKey(before.name, p.x, p.y, p.z), place = this.world.places.get(key);
            if (place && place.x === p.x && place.y === p.y && place.z === p.z) { this.world.places.delete(key); this.unsaved = true; }
        }
        const state = this.state(p.x, p.y, p.z);
        const known = this.markedAt(p.x, p.y, p.z) > 0;
        if (state >= 0 && this.inView(p.x, p.y, p.z)) this.mark(p.x, p.y, p.z, state);
        else if (known) this.times(p.x, p.y, p.z)[(p.y & 15) << 8 | (p.z & 15) << 4 | (p.x & 15)] = 0;
    }

    /** What the bot puts down itself it knows of, also behind a corner. Comes after the blockUpdate of it. */
    placed({ x, y, z }) {
        this.begin();
        const state = this.state(x, y, z);
        if (state >= 0) this.mark(x, y, z, state);
    }

    /** How far the middle of a block is from the body, at the nearest height between feet and eyes. */
    nearness(x, y, z) {
        const feet = this.bot.entity.position.y;
        return Math.hypot(x + 0.5 - this.ex, y + 0.5 - Math.min(Math.max(y + 0.5, feet), this.ey), z + 0.5 - this.ez);
    }

    // ---- mobs ----

    /** Whether any part of a mob is in view: its head, its middle, its feet, and the sides of a broad one. */
    mobInView(entity) {
        this.begin();
        const { x, y, z } = entity.position, height = entity.height ?? 1.8, side = (entity.width ?? 0.6) / 2 - 0.05;
        const sees = (px, py, pz) => this.reaches(px, py, pz, Math.floor(px), Math.floor(py), Math.floor(pz));
        if (sees(x, y + height * 0.85, z) || sees(x, y + height * 0.5, z) || sees(x, y + Math.min(0.1, height / 2), z)) return true;
        return side > 0.35 && [[side, 0], [-side, 0], [0, side], [0, -side]].some(([dx, dz]) => sees(x + dx, y + height * 0.5, z + dz));
    }

    /** What the bot knows of a mob: 'seen' (in view, or was a moment ago), 'heard', or null. */
    mobState(entity) {
        const now = Date.now();
        let known = this.mobs.get(entity.id);
        if (known?.entity !== entity) {
            for (const [id, { entity: gone }] of this.mobs) if (this.bot.entities?.[id] !== gone) this.mobs.delete(id);
            this.mobs.set(entity.id, known = { entity, seen_at: -Infinity, looked_at: -Infinity, at: null });
        }
        if (now - known.looked_at >= (known.seen_at === known.looked_at ? MOB_AGAIN : 50)) {
            known.looked_at = now;
            if (this.mobInView(entity) || (entity.name === 'item' && entity.position.distanceTo(this.bot.entity.position) <= ITEM_NEAR)) known.seen_at = now;
        }
        const state = now - known.seen_at <= (STAYS[entity.name] ?? MOB_MEMORY) || BOSS_BAR.has(entity.name) ? 'seen'
            : LIVING.has(entity.type) && entity.name !== 'armor_stand' && entity.position.distanceTo(this.bot.entity.position) <= MOB_HEARING ? 'heard' : null;
        if (known.seen_at === known.looked_at || state === 'heard') known.at = entity.position.clone();
        return state;
    }

    // ---- looking around ----

    /** One look: rays all around, never twice the same, and each ore, chest and the like near enough to notice. */
    look() {
        if (!this.bot.world?.getColumn || !this.bot.entity?.position) return;
        this.begin();
        if (this.unsaved && this.now - this.saved_at >= SAVE_SECONDS) this.save();
        const from = `${Math.floor(this.ex)},${Math.floor(this.ey)},${Math.floor(this.ez)}`;
        if (from !== this.look_from) { this.look_from = from; this.looks_here = 0; }
        if (++this.looks_here > LOOKS_IN_PLACE) return;
        for (let i = 0; i < LOOK_RAYS; i++) {
            const n = ++this.ray_count;
            const up = 1 - 2 * (n * 0.7548776662466927 % 1), turn = 2 * Math.PI * (n * 0.5698402909980532 % 1);
            const flat = Math.sqrt(1 - up * up) * LOOK_RANGE;
            this.reaches(this.ex + Math.cos(turn) * flat, this.ey + up * LOOK_RANGE, this.ez + Math.sin(turn) * flat, NaN, NaN, NaN, true);
        }
        this.notice();
        if (++this.looks % PRUNE_LOOKS === 0) this.prune();
    }

    /** Forgets places that something else stands at now, where that can be seen: the block changed while no chunk was loaded. */
    prune() {
        for (const [key, { name, x, y, z }] of this.world.places) {
            const state = this.state(x, y, z);
            if (state < 0 || this.table.Block.fromStateId(state, 0).name === name || !this.inView(x, y, z)) continue;
            this.world.places.delete(key);
            this.unsaved = true;
        }
    }

    /** Checks the ores, chests and the like nearby, a part of them in each look if there are many. */
    notice() {
        const { ex, ey, ez } = this, R = NOTICE_RANGE;
        let index = 0, checked = 0;
        for (let cx = Math.floor(ex - R) >> 4; cx <= Math.floor(ex + R) >> 4; cx++)
            for (let cz = Math.floor(ez - R) >> 4; cz <= Math.floor(ez + R) >> 4; cz++) {
                const column = this.column(cx, cz);
                if (!column?.sections || column.minY === undefined) continue;
                const last = Math.min(column.sections.length - 1, (Math.floor(ey + R) - column.minY) >> 4);
                for (let i = Math.max(0, (Math.floor(ey - R) - column.minY) >> 4); i <= last; i++) {
                    const list = this.notablesOf(column.sections[i], cx << 4, column.minY + (i << 4), cz << 4);
                    for (let n = 0; n < list.length; n += 3) {
                        const x = list[n], y = list[n + 1], z = list[n + 2];
                        if (Math.abs(x - ex) > R || Math.abs(y - ey) > R || Math.abs(z - ez) > R) continue;
                        if (index++ < this.notice_from) continue;
                        const at = this.markedAt(x, y, z);
                        if (at && this.now - at < NOTICE_AGAIN) continue;
                        const faces = this.openFaces(x, y, z);
                        if (!faces) continue;
                        if (++checked > NOTICE_BUDGET) { this.notice_from = index - 1; return; }
                        if (this.inView(x, y, z, faces)) this.mark(x, y, z, this.state(x, y, z));
                    }
                }
            }
        this.notice_from = 0;
    }

    notablesOf(section, x0, y0, z0) {
        let list = this.notables.get(section);
        if (list) return list;
        list = [];
        const palette = section.palette ?? (section.data.value !== undefined ? [section.data.value] : null);
        if (!palette || palette.some(state => this.table.notable[this.met(state)] === 2))
            for (let i = 0; i < 4096; i++)
                if (this.table.notable[this.met(section.data.get(i))] === 2) list.push(x0 + (i & 15), y0 + (i >> 8), z0 + (i >> 4 & 15));
        this.notables.set(section, list);
        return list;
    }

    // ---- searching ----

    /** See findSeenBlocks. Works outwards section by section, and stops when no unread section can hold a nearer one. */
    find({ matching, point, maxDistance = 16, count = 1 }) {
        this.begin();
        const { bot, table } = this;
        const at = (point ?? bot.entity.position).floored();
        const by_function = typeof matching === 'function';
        const ids = by_function ? null : new Set(Array.isArray(matching) ? matching : [matching]);
        const kinds = new Map(); // state id -> whether blocks of it can match
        const kindFits = (state) => {
            let fits = kinds.get(state);
            if (fits === undefined) {
                const block = table.Block.fromStateId(state, 0);
                kinds.set(state, fits = by_function ? !!matching(block) : ids.has(block.type));
            }
            return fits;
        };
        // a function is not asked about anything but common ground before one is seen: it could tell generated code of it
        const mayFit = (state) => by_function && !table.common[this.met(state)] && !kinds.has(state) || kindFits(state);

        const sections = [];
        const gap = (low, value) => Math.max(low - value, 0, value - low - 15); // from a point to a section, along one axis
        for (let cx = (at.x - maxDistance) >> 4; cx <= (at.x + maxDistance) >> 4; cx++)
            for (let cz = (at.z - maxDistance) >> 4; cz <= (at.z + maxDistance) >> 4; cz++) {
                const column = bot.world.getColumn(cx, cz);
                if (!column) continue;
                const min_y = column.minY ?? 0;
                for (let i = 0; i < (column.sections?.length ?? 0); i++) {
                    const section = column.sections[i], y0 = min_y + (i << 4);
                    if (!section) continue;
                    const distance = Math.hypot(gap(cx << 4, at.x), gap(y0, at.y), gap(cz << 4, at.z));
                    if (distance <= maxDistance) sections.push({ section, distance, x0: cx << 4, y0, z0: cz << 4 });
                }
            }
        sections.sort((a, b) => a.distance - b.distance);

        const found = [];
        const waiting = []; // candidates by whole blocks of distance
        let settled = 0;
        const settle = (up_to) => { // every candidate nearer than up_to is known by now
            for (; settled < up_to && found.length < count; settled++) {
                const ring = waiting[settled];
                if (!ring) continue;
                ring.sort((a, b) => a[0] - b[0]);
                for (const [, x, y, z, faces] of ring) {
                    const state = this.state(x, y, z);
                    if (!mayFit(state) || !this.isSeen(x, y, z, faces) || !kindFits(state)) continue;
                    const position = at.offset(x - at.x, y - at.y, z - at.z);
                    if (by_function && !matching(bot.blockAt(position, false))) continue;
                    found.push(position);
                    if (found.length >= count) return;
                }
                waiting[settled] = undefined;
            }
        };
        for (const { section, distance, x0, y0, z0 } of sections) {
            settle(Math.floor(distance));
            if (found.length >= count) break;
            const palette = section.palette ?? (section.data?.value !== undefined ? [section.data.value] : null);
            if (palette && !palette.some(mayFit)) continue;
            for (let i = 0; i < 4096; i++) {
                const x = x0 + (i & 15), y = y0 + (i >> 8), z = z0 + (i >> 4 & 15);
                const state = section.data?.get ? section.data.get(i) : this.state(x, y, z);
                if (!mayFit(state)) continue;
                const far = Math.hypot(x - at.x, y - at.y, z - at.z);
                if (far > maxDistance) continue;
                const faces = this.openFaces(x, y, z);
                if (faces === 0 && !this.isRemembered(x, y, z, this.met(state))) continue;
                (waiting[Math.floor(far)] ??= []).push([far, x, y, z, faces]);
            }
        }
        settle(waiting.length);
        return found;
    }
}

// where on a face to aim: its middle, then near its corners
const FACE_POINTS = [[0.5, 0.5], [0.1, 0.1], [0.9, 0.9], [0.1, 0.9], [0.9, 0.1]];

const sights = new WeakMap(); // not on the bot, where generated code could reach it

/** The memory of a bot, or null when it is not to be used: the setting is "xray", or the bot has no world yet. */
function sightOf(bot) {
    if (!isHonest() || !bot.world?.getColumn || !bot.registry || !bot.entity?.position) return null;
    if (!sights.has(bot)) sights.set(bot, new Sight(bot));
    return sights.get(bot);
}

/** Has a bot look around twice a second from now on. Called once, by initBot. */
export function startSight(bot) {
    let ticks = 0;
    onTick(bot, 'sight', () => { if (++ticks % LOOK_TICKS === 0) sightOf(bot)?.look(); });
}

/** One look around right now. */
export function lookAround(bot) {
    sightOf(bot)?.look();
}

/** bot.findBlocks with the same options, but only of blocks in view or seen before: positions, nearest first. */
export function findSeenBlocks(bot, options) {
    const sight = sightOf(bot);
    return sight ? sight.find(options) : bot.findBlocks(options);
}

/** (r4) Whether any block of a chunk was ever in view of this bot, in this session. True for all on "xray". */
export function chunkSeen(bot, cx, cz) {
    const sight = sightOf(bot);
    if (!sight) return true;
    sight.begin();
    return !!sight.world.chunks?.has(`${cx},${cz}`);
}

/**
 * Whether the bot may name the block at a position: it is in view, was seen before, or is a liquid so near that it
 * is heard. True for all on "xray", and where nothing is loaded, which every caller has its own words for.
 */
export function isKnown(bot, position) {
    const sight = sightOf(bot);
    if (!sight) return true;
    sight.begin();
    const x = Math.floor(position.x), y = Math.floor(position.y), z = Math.floor(position.z);
    const state = sight.state(x, y, z);
    if (state < 0 || sight.isSeen(x, y, z)) return true;
    if (sight.nearness(x, y, z) > HEARING) return false;
    return /^(water|lava)$/.test(sight.table.Block.fromStateId(state, 0).name);
}

/** The clock of the sight: whole seconds since this bot started, as blocks are marked with. 0 where no memory is used. */
export function sightClock(bot) {
    const sight = sightOf(bot);
    if (!sight) return 0;
    sight.begin();
    return sight.now;
}

/**
 * Whether a block was seen at or after `since` (of sightClock), or is in view now. For a search that begins with what it
 * sees from a place, as if it had not been anywhere before. True for all on "xray".
 */
export function seenSince(bot, position, since) {
    const sight = sightOf(bot);
    if (!sight) return true;
    sight.begin();
    const x = Math.floor(position.x), y = Math.floor(position.y), z = Math.floor(position.z);
    if (sight.markedAt(x, y, z) >= since) return true;
    const state = sight.state(x, y, z);
    if (state < 0 || !sight.inView(x, y, z)) return false;
    sight.mark(x, y, z, state);
    return true;
}

/**
 * Whether the bot may know of a mob, a player or a thing lying about: it has a clear line to it from its eyes, whichever way
 * it faces, or had one a moment ago (MOB_MEMORY), or hears it (MOB_HEARING: living things only). True for all on "xray".
 */
export function knowsMob(bot, entity) {
    const sight = entity === bot.entity || !entity?.position ? null : sightOf(bot);
    return !sight || sight.mobState(entity) !== null;
}

const HEARD = ', heard, not seen';
/** What to add to a mob in a list: nothing if it is in view, otherwise how the bot knows of it. Empty on "xray". */
export function mobNote(bot, entity) {
    const sight = entity === bot.entity || !entity?.position ? null : sightOf(bot);
    if (!sight) return '';
    const state = sight.mobState(entity), { seen_at, looked_at } = sight.mobs.get(entity.id);
    if (seen_at === looked_at || state === null) return state === null ? ', out of sight' : '';
    if (seen_at === -Infinity || state === 'heard') return BOSS_BAR.has(entity.name) ? ', out of sight' : HEARD;
    return `, out of sight, seen ${ago((Date.now() - seen_at) / 1000)}`;
}

/**
 * Where a mob is, as far as the bot knows: where it is if it is in view or heard, where it was last if it went out of sight.
 * Where it is on "xray", and for a boss never seen. NaN for one the bot does not know of and never did.
 */
export function mobPlace(bot, entity) {
    const sight = entity === bot.entity || !entity?.position ? null : sightOf(bot);
    if (!sight) return entity.position;
    const state = sight.mobState(entity), { seen_at, looked_at, at } = sight.mobs.get(entity.id);
    if (seen_at === looked_at || state === 'heard') return entity.position;
    return at?.clone() ?? (state ? entity.position : entity.position.scaled(NaN));
}

/** Whether a mob is only heard: a list then says about where, and not the place. False on "xray". */
export function onlyHeard(bot, entity) {
    return mobNote(bot, entity) === HEARD;
}

/** For the end of an answer that a mob was not found. Empty on "xray". */
export function unseenMobHint() {
    return isHonest() ? ' Only what you can see, saw within the last 5 seconds or hear within 16 blocks is found.' : '';
}

/** bot.findBlock, for a block that the bot has in view or saw before. */
export function findSeenBlock(bot, options) {
    if (!sightOf(bot)) return bot.findBlock(options);
    const [first] = findSeenBlocks(bot, { ...options, count: 1 });
    return first ? bot.blockAt(first) : null;
}

/** The nearest mob that fits and that the bot knows of, as bot.nearestEntity gives it. */
export function nearestKnown(bot, fits = () => true, range = Infinity) {
    let best = null, least = range;
    for (const entity of Object.values(bot.entities)) {
        if (entity === bot.entity || !entity.position) continue;
        const distance = entity.position.distanceTo(bot.entity.position);
        if (distance >= least || !knowsMob(bot, entity) || !fits(entity)) continue;
        best = entity; least = distance;
    }
    return best;
}

const ago = (seconds) => seconds < 90 ? `${Math.max(1, Math.round(seconds))} s ago` : `${Math.round(seconds / 60)} min ago`;

/** What to add to a block in a list: nothing if it is in view, otherwise how long ago it was. */
export function sightNote(bot, position) {
    const sight = sightOf(bot);
    if (!sight) return '';
    sight.begin();
    const { x, y, z } = position;
    if (sight.inView(x, y, z)) return '';
    let at = sight.markedAt(x, y, z);
    if (!at) { // from before a restart
        const state = sight.state(x, y, z);
        if (state >= 0 && sight.isRemembered(x, y, z, state)) at = sight.world.places.get(placeKey(sight.table.Block.fromStateId(state, 0).name, x, y, z)).at;
    }
    return at ? `, out of sight, seen ${ago(sight.now - at)}` : ', out of sight';
}

/**
 * Places of a kind of block that were seen before, for where no chunk is loaded to look in now. Nearest first.
 * @returns {{name: string, position: Vec3, distance: number, note: string}[]}
 */
export function recallPlaces(bot, name, range = 512, count = 3) {
    const sight = sightOf(bot);
    if (!sight) return [];
    sight.begin();
    const here = bot.entity.position;
    return [...sight.world.places.values()]
        .filter(place => place.name === name && sight.state(place.x, place.y, place.z) < 0)
        .map(place => {
            const position = here.floored().offset(place.x - Math.floor(here.x), place.y - Math.floor(here.y), place.z - Math.floor(here.z));
            return { name, position, distance: here.distanceTo(position), note: `seen ${ago(sight.now - place.at)}` };
        })
        .filter(place => place.distance <= range)
        .sort((a, b) => a.distance - b.distance).slice(0, count);
}

/** For a search that found nothing: that there may be some out of sight. Empty on "xray", where there is none. */
export function unseenHint(bot) {
    return sightOf(bot) ? ' Only what you can see from here or have seen before counts: what is inside rock or behind it shows when you dig or go there.' : '';
}

// ---- for generated code ----
// It gets the bot itself (sandbox.js), so the bot is honest too: a block it does not know reaches it as one named
// "unknown", and the ways to read the map raw are closed.

const RAW_WORLD = new Set(['getColumn', 'getColumns', 'getColumnAt', 'getLoadedColumn', 'getLoadedColumnAt', 'columns', 'storageProvider']);
const RAW_READS = new Set(['getBlockStateId', 'getBlockType', 'getBlockData', 'getBlockLight', 'getSkyLight']);

/** Whether an object is another one, or something that one inherits from: a method taken from there works on it too. */
const isOrInherited = (object, by) => !!by && (object === by || object !== Object.prototype && Object.prototype.isPrototypeOf.call(object, by));

/** What generated code gets for a property of a host object, if that is not the property itself. */
export function honestProperty(bot, object, prop) {
    if (object === bot) {
        if (prop === 'findBlocks') return (options) => findSeenBlocks(bot, options);
        if (prop === 'findBlock') return (options) => { const [first] = findSeenBlocks(bot, { ...options, count: 1 }); return first ? bot.blockAt(first) : null; };
        if (isHonest()) {
            if (prop === 'entities' && bot.entities) return Object.fromEntries(Object.entries(bot.entities).filter(([, entity]) => knowsMob(bot, entity)));
            if (prop === 'nearestEntity') return (fits) => nearestKnown(bot, fits);
            if (prop === 'players' && bot.players) return Object.fromEntries(Object.entries(bot.players).map(([name, player]) =>
                [name, player.entity && !knowsMob(bot, player.entity) ? { ...player, entity: null } : player]));
        }
        if (prop === 'digTime') return (block) => !block?.position || isKnown(bot, block.position) ? bot.digTime(block) : Infinity; // how long it takes tells what it is
        return undefined;
    }
    if (!isHonest()) return undefined;
    // a mob that a program has hold of, or gets from an event, moves on where the bot does not see it
    if (prop === 'position' && object !== bot.entity && object.id !== undefined && bot.entities?.[object.id] === object) {
        const place = mobPlace(bot, object);
        return place === object.position ? undefined : place;
    }
    if (prop === 'findFromVein' && isOrInherited(object, bot.collectBlock)) // it follows an ore into the rock
        return (...args) => bot.collectBlock.findFromVein(...args).filter(block => isKnown(bot, block.position));
    const world = bot.world;
    if (!RAW_WORLD.has(prop) && !RAW_READS.has(prop) || !isOrInherited(object, world) && !isOrInherited(object, world?.async)) return undefined;
    if (RAW_WORLD.has(prop)) return () => { throw new Error(`bot.world.${prop} is not available in generated code: it reads blocks you have not seen. Use bot.blockAt or world.getNearestBlocks.`); };
    if (RAW_READS.has(prop)) return (position) => isKnown(bot, position) ? world[prop](position) : prop === 'getBlockStateId' || prop === 'getBlockType' ? -1 : 0; // 0 is air
    return undefined;
}

/** What generated code gets for a value of the host: for a block the bot does not know, one that only says where it is, and nothing of a chunk. */
export function honestValue(bot, value) {
    if (Array.isArray(value.sections) && typeof value.getBlockStateId === 'function' && isHonest()) return {};
    if (typeof value.stateId !== 'number' || typeof value.getProperties !== 'function' || !value.position) return value;
    if (isKnown(bot, value.position)) return value;
    return {
        position: value.position, name: 'unknown', displayName: 'Unknown, not seen yet', type: -1, stateId: -1, metadata: 0,
        // neither 'block' nor 'empty': called solid, a hole behind the next block was dug into as if it were floor
        boundingBox: 'unknown', shapes: [], transparent: false, diggable: true, hardness: null, material: null, drops: [],
        getProperties: () => ({}), canHarvest: () => true,
    };
}
