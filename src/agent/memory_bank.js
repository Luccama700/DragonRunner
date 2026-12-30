import { readFileSync, existsSync } from 'fs';
import { writeSafely } from '../utils/safe_file.js';
import { clockLine, heard, newClock, seen } from './run_clock.js';

// The facts of a run that must not be lost: places, portals, chests and what is in them, the bed, deaths, how long
// it has gone on. The program writes them down as they happen, so they do not depend on the model noting them, and
// no summary touches them. They are in every prompt, at the top of the notes (see replaceStrings in prompter.js),
// and in bots/<name>/facts.json, which is written at every change and so is there after a crash.

const LOOK_MS = 500;
const RESPAWN_WAIT_MS = 10000;
const SETTLE_MS = 700; // the new body's position and empty inventory come a few packets after its health
const CLOCK_SAVE_MS = 10000; // a crash loses no more of the clock than this
const MAX_NAMED = 60;
const MAX_AUTO = { portal: 20, chest: 60, bed: 1 };
const CONTAINER = /^(trapped_)?chest$|^barrel$|shulker_box$|^ender_chest$/;
const DIRECTIONS = ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east'];

/** How long ago or how long, in words: 45 s, 12 min, 3 h 5 min. */
export function duration(ms) {
    const seconds = Math.max(0, Math.round(ms / 1000));
    if (seconds < 90) return `${seconds} s`;
    const minutes = Math.round(seconds / 60);
    return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const coordinates = (place) => `(${place.x}, ${place.y}, ${place.z})`;
const flat = (place, position) => Math.hypot(place.x - position.x, place.z - position.z);

/** Items as text, the most of one kind first: "64 cobblestone, 8 lapis_lazuli". */
function itemsText(items, most) {
    const kinds = Object.entries(items ?? {}).sort((a, b) => b[1] - a[1]);
    if (kinds.length === 0) return 'nothing';
    const text = kinds.slice(0, most).map(([name, count]) => `${count} ${name}`).join(', ');
    return kinds.length > most ? `${text} and ${kinds.length - most} more kinds` : text;
}

/** What is in some slots, as counts by name. */
function count(slots) {
    const counts = {};
    for (const item of slots ?? []) if (item?.name) counts[item.name] = (counts[item.name] ?? 0) + item.count;
    return counts;
}
/** The cells a chest takes up: its own, and its other half's when it is a double chest (as chestCells in skills.js has it). */
function chestCells(block) {
    const { type, facing } = block.getProperties?.() ?? {};
    const clockwise = { north: [1, 0], east: [0, 1], south: [-1, 0], west: [0, -1] }[facing];
    if (!clockwise || (type !== 'left' && type !== 'right')) return [block.position];
    const sign = type === 'left' ? 1 : -1;
    return [block.position, block.position.offset(clockwise[0] * sign, 0, clockwise[1] * sign)];
}
const total = (counts) => Object.values(counts).reduce((sum, n) => sum + n, 0);

export class MemoryBank {
    constructor(agent) {
        this.agent = agent;
        this.fp = `./bots/${agent.name}/facts.json`;
        // {started, restarts, restarted, next, places: {name: place}, deaths: [], note_times: {key: time}, clock}. The clock is
        // null until the bot has been in the world, then as run_clock.js has it. A place is
        // {kind: named|portal|chest|bed, x, y, z, dimension, at} and may have a note, items, or leads (a portal's other end)
        this.data = { started: Date.now(), restarts: 0, restarted: null, next: 1, places: {}, deaths: [], note_times: {}, clock: null };
        this.ticked = null; // when the clock was last moved on
        this.bot = null;
        this.seen = []; // the last two looks at the living body: {at, dimension, position, items}
        this.crossing = null;
        this.cause = null;
        this.dying = null;
        this.onDeath = null; // is given the report of a death, once the bot stands at its respawn point
    }

    /** Takes up the facts on disk, after a restart. */
    load() {
        if (!existsSync(this.fp)) {
            // a run from before there were facts: when it began is not known
            if (existsSync(`./bots/${this.agent.name}/memory.json`)) this.data.started = null;
            return;
        }
        try {
            this.data = { ...this.data, ...JSON.parse(readFileSync(this.fp, 'utf8')) };
        } catch (err) {
            console.error('Could not read the facts:', err.message);
            return;
        }
        this.data.restarts++;
        this.data.restarted = Date.now();
        this.save();
    }

    save() {
        try {
            writeSafely(this.fp, JSON.stringify(this.data, null, 1));
        } catch (err) {
            console.error('Could not save the facts:', err.message);
        }
    }

    // ---- the clock of the run ----

    /** Moves the clock on to now. It stands while the bot is not in the world. Null before it first was. */
    tick() {
        const now = Date.now(), { clock } = this.data;
        if (clock && this.ticked !== null) {
            clock.ms += Math.max(0, now - this.ticked);
            this.ticked = now;
        }
        return clock;
    }

    /** The time of the run, what is to beat and what is due next, in a line for the model. Empty when there is no clock. */
    clockLine() {
        const clock = this.tick();
        return clock ? clockLine(clock) : '';
    }

    startClock(bot) {
        if (!this.data.clock) {
            // facts from before there was a clock: as good as they know it, with the stops in it
            const { started, restarts, restarted } = this.data;
            if (!started) return; // it is not known, and a clock from now on would say what is not so
            this.data.clock = { ...newClock(), ms: restarts && started ? Math.max(0, restarted - started) : 0 };
            if (Object.values(this.data.places).some(place => place.dimension === 'the_nether')) seen(this.data.clock, { items: {}, dimension: 'the_nether' });
        }
        this.ticked = Date.now();
        bot.runMs = () => this.tick().ms;
        let saved = Date.now();
        const timer = setInterval(() => {
            this.tick();
            if (Date.now() - saved < CLOCK_SAVE_MS) return;
            saved = Date.now();
            this.save();
        }, 1000);
        bot.on('messagestr', message => { if (heard(this.tick(), this.agent.name, String(message))) this.save(); });
        bot.once('end', () => {
            clearInterval(timer);
            this.tick();
            this.ticked = null;
            this.save();
        });
    }

    // ---- places by name ----

    /** Remembers a place under a name the model chose. Returns what to tell it. */
    remember(name, position, dimension, note = '') {
        name = String(name).trim().slice(0, 40);
        if (!name) return 'Not saved: the place needs a name.';
        name = Object.keys(this.data.places).find(key => key.toLowerCase() === name.toLowerCase()) ?? name;
        const old = Object.hasOwn(this.data.places, name) ? this.data.places[name] : null;
        if (old && old.kind !== 'named') return `Not saved: ${name} is a ${old.kind} the program keeps. Use another name.`;
        if (!old && this.ofKind('named').length >= MAX_NAMED) return `Not saved: ${MAX_NAMED} places is the most. Forget one first.`;
        const { x, y, z } = position;
        const place = { kind: 'named', x: Math.floor(x), y: Math.floor(y), z: Math.floor(z), dimension, at: Date.now() };
        if (note) place.note = String(note).slice(0, 200);
        this.data.places[name] = place;
        this.save();
        return `Remembered ${name} at ${coordinates(place)} in ${dimension}${old ? `, in place of ${coordinates(old)} in ${old.dimension}` : ''}.`;
    }

    /** Forgets a place. Returns what to tell the model. */
    forget(name) {
        const found = this.find(name);
        if (!found || found.kind === 'death') return `There is no place called ${name}. ${this.names()}`;
        delete this.data.places[found.name];
        this.save();
        return `Forgot ${found.name}.`;
    }

    /** A place by its name, whatever its case: one the model named, one the program keeps, or death_1. Null if there is none. */
    find(name) {
        const wanted = String(name).trim().toLowerCase();
        const key = Object.keys(this.data.places).find(key => key.toLowerCase() === wanted);
        if (key) return { name: key, ...this.data.places[key] };
        const death = this.data.deaths[Number(wanted.match(/^death_(\d+)$/)?.[1]) - 1];
        return death ? { name: wanted, kind: 'death', ...death } : null;
    }

    names() {
        const names = Object.keys(this.data.places);
        return names.length ? `The places you know: ${names.join(', ')}.` : 'You know no places yet.';
    }

    ofKind(kind) {
        return Object.entries(this.data.places).filter(([, place]) => place.kind === kind).map(([name, place]) => ({ name, ...place }));
    }

    /** Keeps a place the program saw itself. One of the same kind within `within` blocks of it, or in one of `cells`, is that place, and is updated. */
    keep(kind, position, dimension, more = {}, within = 0, cells = [position]) {
        const { x, y, z } = position;
        const place = { kind, x: Math.floor(x), y: Math.floor(y), z: Math.floor(z), dimension, at: Date.now(), ...more };
        const same = this.ofKind(kind).find(old => old.dimension === dimension && cells.some(cell => flat(old, { x: Math.floor(cell.x), z: Math.floor(cell.z) }) <= within && Math.abs(old.y - Math.floor(cell.y)) <= within));
        let name = same?.name ?? (kind === 'bed' ? 'bed' : null);
        while (!name || (!same && kind !== 'bed' && this.find(name))) name = `${kind}_${this.data.next++}`; // not one the model gave to a place
        this.data.places[name] = same ? { ...this.data.places[name], ...place } : place;
        const all = this.ofKind(kind).sort((a, b) => a.at - b.at);
        for (const old of all.slice(0, Math.max(0, all.length - MAX_AUTO[kind]))) delete this.data.places[old.name];
        this.save();
        return name;
    }

    // ---- what the program sees by itself ----

    /** Starts watching the bot. Called once, when it is in the world. */
    watch(bot) {
        this.bot = bot;
        this.startClock(bot);
        this.save();
        let looks = 0;
        const timer = setInterval(() => {
            try {
                this.look();
                if (++looks % 10 === 0) this.check();
            } catch (err) {
                console.error('Error while looking for facts:', err);
            }
        }, LOOK_MS);
        bot.once('end', () => clearInterval(timer));
        bot.on('death', () => this.died());
        // at a change of dimension the body is still where it left the old one, which the last look may have missed:
        // it was up to half a second before, and a portal takes a body in creative mode, or into the End, at once
        bot.on('game', () => {
            const last = this.seen[0];
            // only the first of these: the server sends more once the body has arrived
            if (!last || last.left || last.dimension === bot.game.dimension || !bot.entity?.position) return;
            last.position = bot.entity.position.floored();
            last.left = true;
        });
        bot.on('sleep', () => this.keep('bed', bot.entity.position, bot.game.dimension));

        // a window does not say which block it belongs to, so that is noted where it is opened
        const opened = new WeakMap();
        const open = bot.openContainer;
        bot.openContainer = bot.openChest = async (target, ...args) => {
            const window = await open(target, ...args);
            if (target?.position && CONTAINER.test(target.name)) opened.set(window, { block: target, dimension: bot.game.dimension });
            return window;
        };
        bot.on('windowClose', (window) => {
            const from = window && opened.get(window);
            if (!from) return;
            const { block, dimension } = from;
            this.keep('chest', block.position, dimension, { block: block.name, items: count(window.containerItems()) }, 0, chestCells(block));
        });
    }

    /** One look at the body: where it is, what it carries, and whether it came through a portal since the last. */
    look() {
        const bot = this.bot;
        if (!bot.entity?.position || !bot.isAlive || !(bot.health > 0)) return;
        const now = { at: Date.now(), dimension: bot.game.dimension, position: bot.entity.position.floored(), items: count(bot.inventory?.slots) };
        const { eyes } = bot.belongings ?? {};
        if (this.data.clock && seen(this.tick(), { ...now, enough: eyes, frames: Number.isInteger(eyes?.filled) })) this.save();
        const last = this.seen[0];
        if (last && last.dimension !== now.dimension) {
            if (last.dimension === 'overworld' && now.dimension === 'the_end') this.keep('portal', last.position, 'overworld', { note: 'the END portal, in the stronghold' }, 6);
            else if (now.dimension !== 'the_end' && last.dimension !== 'the_end') this.crossing = { from: last, looks: 0 };
        }
        this.seen = [now, last].filter(Boolean);
        if (this.crossing) this.arrive(now);
    }

    /** Writes down both ends of a nether portal, once the one the bot came out of is in sight. */
    arrive(now) {
        const { from } = this.crossing;
        const gate = this.portalNear(8);
        if (gate) {
            this.keep('portal', from.position, from.dimension, { leads: { x: gate.x, y: gate.y, z: gate.z, dimension: now.dimension }, lit: true }, 4);
            this.keep('portal', gate, now.dimension, { leads: { x: from.position.x, y: from.position.y, z: from.position.z, dimension: from.dimension }, lit: true }, 4);
        }
        // with no portal there it was moved some other way, which is no fact to keep
        if (gate || ++this.crossing.looks > 20) this.crossing = null;
    }

    portalNear(distance, point = this.bot.entity.position) {
        const id = this.bot.registry.blocksByName.nether_portal?.id;
        return this.bot.findBlock({ matching: id, maxDistance: distance, point })?.position ?? null;
    }

    /** Whether there may be a bed about where the bot lay: true as well when not all of it is loaded. */
    bedNear({ x, y, z }) {
        const at = this.bot.entity.position.floored();
        for (let dx = -3; dx <= 3; dx++) for (let dy = -2; dy <= 2; dy++) for (let dz = -3; dz <= 3; dz++) {
            const block = this.bot.blockAt(at.set(x + dx, y + dy, z + dz), false);
            if (!block || block.name.endsWith('_bed')) return true;
        }
        return false;
    }

    /** Looks whether the chests, the bed and the portals in sight are still there. */
    check() {
        const bot = this.bot, here = bot.entity?.position;
        if (!here || !bot.isAlive) return;
        let changed = false;
        for (const [name, place] of Object.entries(this.data.places)) {
            if (place.kind === 'named' || place.dimension !== bot.game.dimension || flat(place, here) > 24) continue;
            const block = bot.blockAt(here.floored().set(place.x, place.y, place.z));
            if (!block) continue; // not loaded
            if (place.kind === 'chest' && !CONTAINER.test(block.name)) delete this.data.places[name];
            else if (place.kind === 'bed' && !this.bedNear(block.position)) delete this.data.places[name];
            else if (place.kind === 'portal' && place.lit !== undefined) {
                const lit = block.name === 'nether_portal' || !!this.portalNear(3, block.position);
                if (lit === place.lit) continue;
                this.data.places[name].lit = lit;
            } else continue;
            changed = true;
        }
        if (changed) this.save();
    }

    // ---- deaths ----

    /** The game's words for a death. They come just before the death itself or just after. */
    deathMessage(message) {
        const last = this.data.deaths.at(-1);
        if (last && !last.cause && Date.now() - last.at < 3000) {
            last.cause = message;
            this.save();
        } else this.cause = { message, at: Date.now() };
    }

    died() {
        const bot = this.bot, now = Date.now();
        const position = bot.entity.position.floored();
        // the server may empty the inventory before it says that the health is gone, so the fuller of the last looks
        const carried = [{ items: count(bot.inventory?.slots) }, ...this.seen.filter(look => now - look.at < 3000)].map(look => look.items);
        const items = carried.reduce((most, items) => total(items) > total(most) ? items : most);
        const death = { at: now, x: position.x, y: position.y, z: position.z, dimension: bot.game.dimension, items };
        if (this.cause && now - this.cause.at < 3000) death.cause = this.cause.message;
        this.cause = null;
        this.seen = []; // a respawn in another dimension is no portal
        this.crossing = null;
        this.data.deaths.push(death);
        this.save(); // before anything is waited for
        const dying = this.respawned(death).catch(err => console.error('Error after a death:', err)).finally(() => {
            if (this.dying === dying) this.dying = null;
        });
        this.dying = dying;
    }

    async respawned(death) {
        const bot = this.bot, end = Date.now() + RESPAWN_WAIT_MS;
        while (Date.now() < end && !(bot.isAlive && bot.health > 0)) await new Promise(resolve => setTimeout(resolve, 50));
        await new Promise(resolve => setTimeout(resolve, SETTLE_MS));
        // not waited for: it may prompt the model, and a prompt waits for this to be over
        this.onDeath?.(this.deathReport(death));
    }

    /** Resolves at once, or after a death when the bot stands at its respawn point: before that its position, health and inventory are the dead body's. */
    async settled() {
        while (this.dying) await this.dying;
    }

    deathReport(death) {
        const bot = this.bot, here = bot.entity.position.floored(), dimension = bot.game.dimension;
        const kept = count(bot.inventory?.slots);
        const [bed] = this.ofKind('bed');
        let text = `You died: ${death.cause ?? 'the game did not say how'}. It was at ${coordinates(death)} in ${death.dimension}, and is death ${this.data.deaths.length} of this run. Previous actions were stopped.`;
        text += bot.isAlive ? ` You have respawned at ${coordinates(here)} in ${dimension} with ${Math.round(bot.health)} health, carrying ${itemsText(kept, 12)}.` : ' You have not respawned yet.';
        if (bot.isAlive && bed && (bed.dimension !== dimension || flat(bed, here) > 8)) {
            delete this.data.places[bed.name];
            this.save();
            text += ` That is not at your bed at ${coordinates(bed)}: it is gone or blocked, so sleep in one again.`;
        }
        if (total(kept) < total(death.items)) text += ` You had ${itemsText(death.items, 24)}. What you dropped lies where you died and vanishes after 5 minutes in which that place is loaded: with you far away or in another dimension that clock stands still. Your stats say what lies where, how long it has and whether it is worth fetching, and recoverItems fetches it.`;
        return `${text} What was said before this about your position, health and inventory is no longer true. Write a note on what to do differently.`;
    }

    // ---- the block in the prompt ----

    /** Where a place is, with how far and which way when it is in the bot's dimension. */
    where(place) {
        const here = this.bot?.entity?.position;
        let text = `${coordinates(place)} ${place.dimension}`;
        if (!here || place.dimension !== this.bot.game.dimension) return text;
        const distance = Math.round(flat(place, here));
        if (distance < 3) return `${text}, here`;
        // atan2 with south at 0 and west after it, as the game counts yaw
        const turn = Math.round(Math.atan2(here.x - place.x, place.z - here.z) / (Math.PI / 4) + 8) % 8;
        return `${text}, ${distance} blocks ${DIRECTIONS[turn]}`;
    }

    /** The facts as text, for the prompt. */
    facts() {
        const { started, restarts, restarted, deaths } = this.data, clock = this.tick();
        const now = Date.now(), here = this.bot?.entity?.position;
        const near = (a, b) => (a.dimension !== this.bot?.game?.dimension) - (b.dimension !== this.bot?.game?.dimension) || (here ? flat(a, here) - flat(b, here) : 0);
        const lines = [`- Run: ${clock ? `${duration(clock.ms)} since the start` : started ? `${duration(now - started)} since the start` : 'start time not known'}, ${deaths.length} death${deaths.length === 1 ? '' : 's'}.`];
        if (restarts) lines[0] += ` The program was restarted ${restarts === 1 ? 'once' : `${restarts} times`}, last ${duration(now - restarted)} ago.`;
        // a stop in the middle of a death: the report of it was never given
        const before = deaths.findLast(death => death.at <= restarted);
        if (restarts && before && restarted - before.at < 60000) lines[0] += ` You died ${duration(restarted - before.at)} before that, so look at what you still carry.`;
        else if (restarts) lines[0] += ' That is not a death: you kept your place and your items.';
        for (const place of this.ofKind('named').sort(near)) lines.push(`- ${place.name}: ${this.where(place)}${place.note ? `. ${place.note}` : ''}`);
        for (const place of this.ofKind('portal').sort(near)) {
            const leads = place.leads ? `, leads to ${coordinates(place.leads)} ${place.leads.dimension}` : '';
            lines.push(`- ${place.name}: ${this.where(place)}${leads}${place.note ? `. ${place.note}` : ''}${place.lit === false ? '. NOT LIT when last seen' : ''}`);
        }
        for (const place of this.ofKind('bed')) lines.push(`- bed: ${this.where(place)}, slept in ${duration(now - place.at)} ago, so you respawn there`);
        const chests = this.ofKind('chest').sort(near);
        for (const place of chests.slice(0, 12)) lines.push(`- ${place.name} (${place.block}): ${this.where(place)}. Had ${itemsText(place.items, 10)} when closed ${duration(now - place.at)} ago`);
        if (chests.length > 12) lines.push(`- and ${chests.length - 12} chests further away: ${chests.slice(12).map(place => place.name).join(', ')}`);
        deaths.slice(-8).forEach((death, i, shown) => {
            const newest = i === shown.length - 1;
            lines.push(`- death_${deaths.length - shown.length + i + 1}: ${this.where(death)}, ${duration(now - death.at)} ago. ${death.cause ?? 'Cause unknown'}${newest ? `. You had ${itemsText(death.items, 12)}` : ''}`);
        });
        const { forgotten, unsummarized } = this.agent.history ?? {};
        if (forgotten) lines.push(`- ${forgotten} older messages are no longer in the conversation below${unsummarized ? `, and ${unsummarized} of them were never summarized` : ''}. The recall command searches them.`);
        return lines.join('\n');
    }

    /** Remembers when a note was written, so that an old plan does not look like a new one. */
    noted(key, there) {
        if (there) this.data.note_times[key] = Date.now();
        else delete this.data.note_times[key];
        this.save();
    }

    /** What the prompt has in place of $NOTES: the facts, and then the model's own notes with their age. */
    promptBlock() {
        const notes = Object.entries(this.agent.history.notes());
        const age = (key) => this.data.note_times[key] ? ` (written ${duration(Date.now() - this.data.note_times[key])} ago)` : '';
        const lines = notes.map(([key, text]) => `- ${key}${age(key)}: ${text}`);
        if (!notes.some(([key]) => /plan/i.test(key))) lines.push('- no plan noted. Write one with writeNote under the key plan: what you are doing now and the next milestone');
        return `Facts the program keeps for you, true as of now:\n${this.facts()}\nNotes you wrote:\n${lines.join('\n')}`;
    }
}
