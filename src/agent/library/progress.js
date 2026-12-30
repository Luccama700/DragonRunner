// Notices a program (generated code, coder.js) that gets nowhere, says which line it is on, and gets it to end.
//
// In the first 88 minutes of a live run the model's programs spent 14 minutes standing still. The worst two were
// not silent: one asked the pathfinder the same question for 195 s and logged "No full path" every 15 s, the other
// began and lost the same dig for 423 s. So what counts here is the outcome, not being busy:
//
//   - a new place, a changed block nearby, a changed item count, health, food or experience gained, or a line in
//     the log unlike the ones before it is progress. 20 s without any and the program is stopped.
//   - saying the same thing again (numbers aside) or going back and forth is only a sign of life. 60 s of nothing
//     else and the program is stopped too.
//   - a dig in progress, sleeping, and a wait that was declared (skills.waitUntil) stop the clock, up to a limit.
//     Good programs do stand still for minutes, in a trap for blazes for example, and they have to say so.

import { Linter } from 'eslint';

const STILL_MS = 20000;
const REPEATING_MS = 60000;
const MAX_DIG_MS = 90000; // digging that has changed nothing yet. obsidian under water takes 47 s
const MAX_DECLARED_MS = 300000; // waiting on purpose with nothing coming of it
const MAX_FROZEN_MS = 8000; // a loop that lets nothing else run: no reflex, no packet, not even the timer that ends it
const SETTLE_MS = 2500; // how long a block change has to hold
const PLACE = 2; // blocks. less than this is the same place
const LOOP_TYPES = ['ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement'];
const STOPPED = 'This program was stopped';

/**
 * Says that the bot stands still on purpose until `ms` from now. Returns the function that takes it back. A skill that can
 * stand for 20 s with nothing gained, like one that lies in wait, has to call this, or a program that uses it is stopped.
 */
export function declareWait(bot, what, ms) {
    const waiting = { what, until: Date.now() + ms };
    const around = bot.declared_wait ?? null; // a check of waitUntil may wait a little itself
    bot.declared_wait = waiting;
    return () => { if (bot.declared_wait === waiting) bot.declared_wait = around; };
}

/** Runs a skill that may stand still for up to `ms` on purpose: see declareWait. What it returns or throws is passed on. */
export async function lyingInWait(bot, what, ms, skill) {
    const done = declareWait(bot, what, ms);
    try { return await skill(); } finally { done(); }
}

/**
 * Gives a time limit to the two calls of the bot that have none (windows, crafting, eating, digging and placing do).
 * A turn of the head is over at the next physics tick, and there is none while the bot is dead or its chunk is not
 * loaded: whatever looked at something at that moment hung for good. Its yaw and pitch are set by then, so it goes on.
 * A fish takes up to half a minute to bite, longer without open sky, and whoever fishes stands still on purpose.
 */
export function limitAwaits(bot, { look = 3000, fish = 60000 } = {}) {
    const limited = (name, ms, onTime, what = null) => {
        const real = bot[name];
        if (typeof real !== 'function') return;
        bot[name] = (...args) => new Promise((resolve, reject) => {
            const done = what ? declareWait(bot, what, ms) : () => {};
            const timer = setTimeout(() => { done(); onTime(resolve, reject); }, ms);
            real.apply(bot, args).finally(() => { clearTimeout(timer); done(); }).then(resolve, reject);
        });
    };
    limited('look', look, (resolve) => resolve());
    limited('fish', fish, (_resolve, reject) => {
        reject(new Error(`Nothing bit in ${fish / 1000} s.`));
        bot.activateItem?.(); // takes the line in: the next cast would do that instead of casting
    }, 'a fish to bite');
}

const lineShape = (line) => line.replace(/-?\d+(\.\d+)?/g, '#').trim();
// blocks that come and go by themselves
const RESTLESS = new Set(['air', 'cave_air', 'void_air', 'water', 'lava', 'bubble_column', 'fire', 'soul_fire']);

/** Watches one program's outcomes through the bot. check() is called a few times a second, and `stalled` says how. */
export class ProgressWatch {
    constructor(bot, { still = STILL_MS, repeating = REPEATING_MS, settle = SETTLE_MS } = {}) {
        this.bot = bot;
        this.limits = { still, repeating, settle };
        this.began = this.last = Date.now();
        this.shapes = new Set();
        this.read = 0; // how much of the log has been looked at
        this.seen = this._body();
        this.changes = new Map(); // place -> { was, position, since, t } of a block change that has yet to hold
        this.onBlock = (before, after) => {
            const at = after?.position ?? before?.position;
            if (!at || before?.name === after?.name || (RESTLESS.has(before?.name) && RESTLESS.has(after?.name))) return;
            if (!bot.entity || at.distanceTo(bot.entity.position) >= 8) return;
            const t = Date.now(), first = this.changes.get(at.toString());
            this.changes.set(at.toString(), { was: first?.was ?? before?.name, position: at, since: first?.since ?? t, t });
        };
        bot.on?.('blockUpdate', this.onBlock);
        this._progress();
    }

    close() {
        this.bot.removeListener?.('blockUpdate', this.onBlock);
    }

    /** Looks once. Returns null, or what is wrong: { kind: 'still' | 'repeating', secs }. */
    check() {
        const now = Date.now();
        const passed = Math.min(now - this.last, 1000); // when the process hung, that was not the program's time
        this.last = now;

        const body = this._body();
        const gained = body.items !== this.seen.items && body.window === this.seen.window // opening a chest is not a gain
            || body.hand === this.seen.hand && body.worn > this.seen.worn // a hit on a mob shows nowhere else
            || body.health > this.seen.health || body.food > this.seen.food || body.experience > this.seen.experience
            || body.dimension !== this.seen.dimension;
        this.seen = body;
        const { fresh, repeated } = this._log();
        const moved = this._moved(now);

        const built = this._built(now);
        if (gained || built) this._progress();
        else if (fresh || moved === 'new') this.idle = this.repeating = 0;
        else {
            if (repeated || moved === 'again' || this.bot.in_combat) this.idle = 0;
            if (!this._allowed(passed)) {
                this.idle += passed;
                this.repeating += passed;
            }
        }
        // soon known, unless it changes back and forth all the time
        if ([...this.changes.values()].some(change => now - change.since < this.limits.settle * 2)) return null;
        if (this.idle >= this.limits.still) return { kind: 'still', secs: Math.round(this.idle / 1000) };
        if (this.repeating >= this.limits.repeating) return { kind: 'repeating', secs: Math.round(this.repeating / 1000) };
        return null;
    }

    _progress() {
        this.idle = this.repeating = 0;
        this.dig_ms = this.declared_ms = 0;
        this.digs = new Map(); // block -> how much longer it may take
        this.places = this.bot.entity ? [{ at: this.bot.entity.position.clone(), t: Date.now() }] : [];
    }

    /** Whether a block changed and is not what it was again. A dig the server refuses is air here for a moment only. */
    _built(now) {
        let held = false;
        for (const [key, { was, position, t }] of this.changes) {
            if (now - t < this.limits.settle) continue;
            this.changes.delete(key);
            const block = this.bot.blockAt?.(position);
            if (!block || block.name !== was && !(RESTLESS.has(block.name) && RESTLESS.has(was))) held = true;
        }
        return held;
    }

    _body() {
        const { bot } = this;
        const window = bot.currentWindow ?? bot.inventory;
        const slots = window?.slots ?? bot.inventory?.items?.() ?? [];
        const counts = {};
        for (const item of slots) if (item) counts[item.name] = (counts[item.name] ?? 0) + item.count;
        return {
            window: bot.currentWindow?.id ?? 0,
            items: JSON.stringify(Object.entries(counts).sort()),
            // taking another tool is nothing done, wearing one off is
            hand: `${bot.quickBarSlot} ${bot.heldItem?.name}`, worn: bot.heldItem?.durabilityUsed ?? 0,
            health: bot.health ?? 0, food: bot.food ?? 0, dimension: bot.game?.dimension,
            experience: (bot.experience?.level ?? 0) * 1000 + (bot.experience?.progress ?? 0),
        };
    }

    _log() {
        const output = this.bot.output ?? '';
        if (output.length < this.read) this.read = 0;
        const lines = output.slice(this.read).split('\n').filter(line => line.trim());
        this.read = output.length;
        const known = this.shapes.size;
        for (const line of lines) this.shapes.add(lineShape(line));
        return { fresh: this.shapes.size > known, repeated: lines.length > 0 };
    }

    /** 'new' for a place it has not been to in the last minute, 'again' for one it has, null for standing still. */
    _moved(now) {
        const at = this.bot.entity?.position;
        if (!at) return null;
        const here = this.places.at(-1);
        if (here && here.at.distanceTo(at) <= PLACE) return null;
        this.places = this.places.filter(place => now - place.t < 60000);
        const known = this.places.find(place => place.at.distanceTo(at) <= PLACE);
        this.places.push({ at: at.clone(), t: now });
        return known ? 'again' : 'new';
    }

    /** Whether the bot has a reason to stand still right now. Each reason lasts only so long without progress. */
    _allowed(passed) {
        const { bot } = this;
        if (bot.isSleeping) return true;
        const waiting = bot.declared_wait;
        if (waiting && Date.now() < waiting.until && this.declared_ms < MAX_DECLARED_MS) {
            this.declared_ms += passed;
            return true;
        }
        const block = bot.targetDigBlock;
        if (block?.position && this.dig_ms < MAX_DIG_MS) {
            const key = block.position.toString();
            if (!this.digs.has(key)) {
                let ms = 0;
                try { ms = bot.digTime(block); } catch (err) { /* no longer there */ }
                this.digs.set(key, Math.min(ms * 1.5 + 5000, MAX_DIG_MS));
            }
            // the time is the block's, not the try's: a dig that is lost and begun again gets no more of it
            const left = this.digs.get(key);
            if (left > 0) {
                this.digs.set(key, left - passed);
                this.dig_ms += passed;
                return true;
            }
        }
        return false;
    }
}

/**
 * Marks every await and every loop of a script, so that a program can be asked what it waits for and be made to
 * stop waiting. No line moves. The marks are the functions of makeTracer.
 * @param {string} src - a complete script, like the filled in execTemplate.
 * @returns {string} the script with the marks, or as it was if it can't be parsed.
 */
export function traceAwaits(src) {
    const linter = new Linter();
    const messages = linter.verify(src, { languageOptions: { ecmaVersion: 'latest', sourceType: 'script' } });
    if (messages.some(m => m.fatal)) return src;
    const inserts = [];
    const visit = (node, parent) => {
        const line = node.loc?.start.line;
        if (node.type === 'AwaitExpression') {
            inserts.push({ pos: node.range[0] + 'await'.length, text: ` __on(__at(${line}), ` });
            for (const key in node) if (key === 'argument') visit(node[key], node);
            inserts.push({ pos: node.range[1], text: ')' });
            return;
        }
        const loop = LOOP_TYPES.includes(parent?.type) && parent.body === node;
        if (loop) inserts.push(node.type === 'BlockStatement'
            ? { pos: node.range[0] + 1, text: `__turn(${line});` } : { pos: node.range[0], text: `{__turn(${line});` });
        for (const key in node) {
            if (key === 'parent') continue;
            const child = node[key];
            if (Array.isArray(child)) child.forEach(c => c && typeof c.type === 'string' && visit(c, node));
            else if (child && typeof child.type === 'string') visit(child, node);
        }
        if (loop && node.type !== 'BlockStatement') inserts.push({ pos: node.range[1], text: '}' });
    };
    visit(linter.getSourceCode().ast, null);

    inserts.forEach((insert, i) => insert.order = i);
    inserts.sort((a, b) => a.pos - b.pos || a.order - b.order);
    let result = '';
    let last = 0;
    for (const insert of inserts) {
        result += src.slice(last, insert.pos) + insert.text;
        last = insert.pos;
    }
    return result + src.slice(last);
}

// Runs inside the program's own compartment, so that what it awaits never crosses the membrane: only line numbers do.
const TRACER = `((enter, leave, beat) => {
    const waiting = new Map();
    const { now } = Date;
    let asked = 0;
    return {
        at: (line) => enter(line),
        on: (id, value) => {
            if (!value || typeof value.then !== 'function') { leave(id); return value; }
            return new Promise((resolve, reject) => {
                waiting.set(id, reject);
                const done = () => { waiting.delete(id); leave(id); };
                Promise.resolve(value).then((v) => { done(); resolve(v); }, (err) => { waiting.delete(id); leave(id, true); reject(err); });
            });
        },
        turn: (line) => { const t = now(); if (t - asked > 20) { asked = t; beat(line); } },
        begun: () => [...waiting.keys()],
        halt: (message) => { for (const reject of [...waiting.values()]) reject(new Error(message)); waiting.clear(); },
    };
})`;

let busy = 0, looked = 0; // ms since the process last got round to its timers, and when that was last added to
let heartbeat = null;
function startHeartbeat() {
    const beat = () => { busy = 0; looked = Date.now(); };
    beat();
    heartbeat ??= setInterval(beat, 100);
    heartbeat.unref?.();
}
/** One long gap is not a loop: the PC slept, or the process hung on something else. It counts for 2 s at most. */
function busyFor() {
    const now = Date.now();
    busy += Math.min(now - looked, 2000);
    looked = now;
    return busy;
}

const lent = new Set(); // tracers of programs that are over, with a function that was left on the bot and is in use

/**
 * The tracer of one run of one program: gives its compartment the marks traceAwaits put in, and knows what it waits for.
 * @returns {{ attach: Function, waiting: Function, drop: Function, halt: Function, close: Function, frozen: string|null, failed: number }}
 */
export function makeTracer({ cap = null, describe = (line) => `line ${line}`, max_frozen = MAX_FROZEN_MS, onFrozen = () => {} } = {}) {
    const lines = new Map(); // await -> its line, in the order they began: the last one is the innermost
    let next = 0, halted = false, over = false, guest = null, failure = null;
    startHeartbeat();
    const beat = (line, what = 'the loop with') => {
        try { cap?.check(); } catch (err) { onFrozen(err.message); throw err; }
        if (busyFor() < max_frozen) return;
        const message = `${what} ${describe(line)} ran for ${Math.round(max_frozen / 1000)} s without letting anything else happen. Put an await in it, like await skills.wait(bot, 50), and make sure it ends.`;
        onFrozen(message);
        throw new Error(message);
    };
    const tracer = {
        frozen: null, // what was wrong, if a loop let nothing else run
        /** The line of the await that the last error came out of. */
        get failed() { return failure?.line; },
        /** compartment is the program's, wrap the membrane's. Call before the program is evaluated. */
        attach(compartment, wrap) {
            guest = compartment.evaluate(TRACER)(
                wrap((line) => {
                    if (halted) throw new Error(`${STOPPED}, and with it what it left on the bot: define it again.`);
                    beat(line, 'what goes round at');
                    // a function it left on the bot may be called by a later program, which has its own lines
                    if (over) lent.add(tracer);
                    else lines.set(next + 1, line);
                    return ++next;
                }),
                wrap((id, failed) => {
                    // an error goes up through the awaits around the one it came from: the first of them is the one to name
                    if (failed && !(failure && id < failure.id && Date.now() - failure.t < 50)) failure = { id, line: lines.get(id), t: Date.now() };
                    lines.delete(id);
                }),
                wrap((line) => beat(line)));
            const { at, on, turn } = guest;
            for (const [name, value] of Object.entries({ __at: at, __on: on, __turn: turn })) // not for the program to change
                Object.defineProperty(compartment.globalThis, name, { value, writable: false, configurable: false });
        },
        /** The lines it waits at, the innermost first. */
        waiting() {
            const begun = new Set(guest?.begun()); // what comes after an await can throw, and then it never waited
            return [...new Set([...lines].filter(([id]) => begun.has(id)).map(([, line]) => line).reverse())];
        },
        /** Ends every await of the program that goes on now, also one on a promise that will never settle, and those
         *  in functions of earlier programs. The program can still clean up after itself.
         *  What rejects with nobody waiting for it is only reported: SES sees to that once lockdown() has run. */
        drop() {
            guest?.halt(`${STOPPED}.`);
            const others = [...lent];
            lent.clear();
            for (const other of others) if (other !== tracer) other.drop();
        },
        /** The same, and no await of the program ever begins again. */
        halt() {
            halted = true;
            tracer.drop();
        },
        /** The program has ended. */
        close() { over = true; lines.clear(); },
    };
    return tracer;
}
