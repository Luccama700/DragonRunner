// Gives the model a turn when it matters. While a command of the model runs it is not asked anything, and a 100 s
// smelt or a program of two minutes went on while a zombie or a group of piglins killed the bot. So the body is
// watched here, and when it is in danger the command is stopped and its result says why, how far it got and
// what the danger is: the model's next turn starts with that.
//
// It is no mode, because a program can pause the modes, and it keeps nothing on the bot, where a program could
// reach it. It belongs to self_preservation: a command that is given with that mode off is not watched. What a
// program does to the mode, pausing it or turning it off, changes nothing for that program.
//
// The reflexes come first. It looks after the modes have had their round, leaves a command alone that a mode is
// taking over already, and gives the model its turn once the reflex is done, or has had its time.
import * as mc from '../utils/mcdata.js';
import * as skills from './library/skills.js';
import * as world from './library/world.js';
import { threats, gapOpen, wallIn } from './library/escape.js';
import { TRAVEL } from './combat.js';

const REFLEXES = ['mode:self_preservation', 'mode:cowardice', 'mode:self_defense', 'mode:aggression', 'mode:unstuck'];
const REFLEX_MS = 6000; // how long a reflex may keep the model waiting. After that the model thinks while it goes on
const FIGHT_MS = 15000; // and a fight that is not being lost
const ROUND_MS = 350; // a mode that has something to do starts within this
const HIT_WINDOW_MS = 10000;
const HIT_LOSS = 5; // health lost to mobs within the window that is more than a scratch: on normal the second blow, through iron the third
// (r4) a program is dear to write again, may be a fight it was written for, and mostly has a health limit of its own at 12 to
// 14. It is stopped for blows when they have brought it under that, or take half its health in the window. On normal two
// blows are 7, and a program at 13 health that was about to see to itself was cut short for them
const HIT_LOSS_PROGRAM = 6, PROGRAM_BEARS = 12, HIT_LOSS_HEAVY = 10;
const LOW = [10, 6]; // health levels. Falling under each one counts once, until it is 4 over it again
const LOW_AIR = 4; // the reflex goes at 8 or sooner, or at 5 when a dig was nearly done: this is for when it did not
const LOW_AIR_ALONE = 8; // with the reflex paused or off
const CREEPER_NEAR = 5, CREEPER_LIT = 7, CREEPER_LIGHTS = 3; // the last: seen through a slit it lights within this
const GROUP = 3, GROUP_NEAR = 8;
// fights and hunts that were asked for. These do their own healing and shut themselves in
const FIGHTS = ['action:attack', 'action:fightDragon', 'action:bombDragon', 'action:destroyCrystals', 'action:nether'];
// (r4) these two break off, close in and heal by themselves, at 10 health: stopped at 6 the bot stood there while the model thought
const OWN_CARE = ['action:fightDragon', 'action:destroyCrystals'];
const SAVING = ['action:moveAway', 'action:consume']; // hits and low health do not end these: they are the answer to them, and short
const AT_THE_GAP = 3.5; // blocks: one so near is in before that
const OPENED_MS = 1500; // a closed place that opens is not news before this: a slit, or a sealed tunnel on its next step, is shut again by then
const CELL_WORK = ['!newAction', '!digTunnel']; // after these the bot is often in a cell of its own
const GAP_MS = 8000, GAP_CRITICAL_MS = 3000; // between two wakes
const AGAIN_MS = { hit: 20000, creeper: 30000, inside: 20000 }; // before the same danger is news again
const GROUP_GONE_MS = 15000; // a group out of sight for less is still the same one: blazes and piglins come and go

const where = (mob) => mob.at ? ` at ${mob.at}` : '';

/**
 * Decides which dangers are news to the model. It holds what the model was told already and does nothing itself.
 */
export class DangerSense {
    constructor() { this.reset(); }

    reset() {
        this.hits = []; // {at, loss, by}
        this.told_hit = -Infinity;
        this.told_low = new Set();
        this.told_air = false;
        this.told_creepers = new Map();
        this.told_group = { seen: -Infinity, count: 0 };
        this.told_inside = -Infinity;
        this.shut_at = -Infinity; // when it last was where none of the mobs near could get at it
    }

    /** Health lost to a mob. What a fall, hunger or fire takes counts for the health levels only. */
    hit(now, loss, by) { this.hits.push({ at: now, loss, by }); }

    /**
     * The dangers the model has not been told of, the worst first.
     * @param {number} now - the time in ms.
     * @param {{health: number, air: number, head_wet: boolean, reflex: boolean, label: string, fighting: boolean,
     *   creepers: {id: number, distance: number, lit: boolean}[], group: {name: string, distance: number}[]}} body -
     *   the bot as it is now. creepers and group (hostile mobs near) are the ones in sight, the nearest first.
     *   reflex is false when self_preservation is paused or off. A mob in group says with reach whether it can get at
     *   the bot, and with shoots whether it can hurt it from outside, by a shot or through a gap (neither given: it counts). inside: the mobs
     *   shut in with the bot. shut: there are mobs near and none can get at the bot (escape.threats).
     * @returns {{kind: string, critical: boolean, text: string, level?: number, ids?: number[], count?: number}[]}
     */
    look(now, body) {
        const news = [];
        this.hits = this.hits.filter(hit => now - hit.at < HIT_WINDOW_MS);
        for (const level of LOW) if (body.health >= level + 4) this.told_low.delete(level);
        if (body.air >= 12) this.told_air = false;
        // (r4) who can not get at the bot is no danger, however near: in run 3 this stopped its fights from a closed cell
        // until it turned the modes off. One that shoots or strikes through a slit counts once that costs health
        const stung = this.hits.length > 0;
        const group = body.group.filter(mob => mob.distance <= GROUP_NEAR && (mob.reach !== false || (mob.shoots && stung)));
        if (body.shut) this.shut_at = now;
        if (group.length >= 2) this.told_group.seen = now;
        else if (now - this.told_group.seen >= GROUP_GONE_MS) this.told_group.count = 0;

        if (body.head_wet && body.air <= (body.reflex === false ? LOW_AIR_ALONE : LOW_AIR) && !this.told_air)
            news.push({ kind: 'air', critical: true, text: `your head is under water with ${body.air} of 20 air left` });
        // a fight that was asked for costs health, and is broken off only when it is being lost
        const fight = body.fighting || FIGHTS.includes(body.label);
        const level = OWN_CARE.includes(body.label) ? Infinity : Math.min(...LOW.filter(level => body.health <= level && !this.told_low.has(level) && !(fight && level !== LOW.at(-1))));
        if (level !== Infinity)
            news.push({ kind: 'low', level, critical: level === LOW.at(-1), text: `your health is down to ${Math.round(body.health)} of 20` });
        if (fight) return news;

        const loss = this.hits.reduce((sum, hit) => sum + hit.loss, 0);
        const heavy = body.label === 'action:newAction' ? loss >= HIT_LOSS_HEAVY || (loss >= HIT_LOSS_PROGRAM && body.health <= PROGRAM_BEARS) : loss >= HIT_LOSS;
        if (heavy && now - this.told_hit >= AGAIN_MS.hit) {
            const by = [...new Set(this.hits.map(hit => hit.by).filter(Boolean))].join(', ');
            news.push({ kind: 'hit', critical: false, text: `you were hit for ${Math.round(loss)} health in the last ${HIT_WINDOW_MS / 1000} s${by ? ` by ${by}` : ''}` });
        }
        if (body.inside?.length && now - this.told_inside >= AGAIN_MS.inside)
            news.push({ kind: 'inside', critical: true, text: `${body.inside.length > 1 ? `${body.inside.length} mobs are` : `a ${body.inside[0].name} is`} shut in with you, ${body.inside[0].distance.toFixed(0)} blocks away${where(body.inside[0])}` });
        const creepers = body.creepers.filter(creeper => creeper.distance <= (creeper.lit ? CREEPER_LIT : creeper.reach === false ? CREEPER_LIGHTS : CREEPER_NEAR)
            && now - (this.told_creepers.get(creeper.id) ?? -Infinity) >= AGAIN_MS.creeper);
        if (creepers.length)
            news.push({ kind: 'creeper', ids: creepers.map(creeper => creeper.id), critical: false, text: `a creeper is ${creepers[0].distance.toFixed(0)} blocks away${where(creepers[0])}${creepers[0].lit ? ' and about to blow up' : ''}` });
        if (group.length >= GROUP && (now - this.shut_at >= OPENED_MS || group.some(mob => mob.reach && mob.distance < AT_THE_GAP)) && (this.told_group.count === 0 || group.length >= this.told_group.count + GROUP)) {
            const names = {};
            for (const mob of group) names[mob.name] = (names[mob.name] ?? 0) + 1;
            news.push({ kind: 'group', count: group.length, critical: false, text: `a group is close: ${Object.entries(names).map(([name, count]) => `${count} ${name}`).join(', ')}, the nearest ${group[0].distance.toFixed(0)} blocks away${where(group[0])}` });
        }
        return news;
    }

    /** Remembers that the model has been told of these. */
    told(now, news) {
        for (const { kind, level, ids, count } of news) {
            if (kind === 'air') this.told_air = true;
            else if (kind === 'low') LOW.filter(l => l >= level).forEach(l => this.told_low.add(l));
            else if (kind === 'hit') this.told_hit = now;
            else if (kind === 'creeper') ids.forEach(id => this.told_creepers.set(id, now));
            else if (kind === 'inside') this.told_inside = now;
            else if (kind === 'group') this.told_group = { seen: now, count };
        }
        // whatever it was told of, the hits so far led up to it
        if (news.length) this.hits = [];
    }
}

const SHELTER_CREEPER = 5, SHELTER_HEALTH = 6;
/**
 * (r4) Whether the alarm goes through though the bot is closing itself in against an archer (bot.sheltering): a creeper within 5 blocks, which
 * blows the wall away, or health under 6, where one more hit is the last.
 */
export function shelterBroken(bot) {
    if ((bot.health ?? 20) < SHELTER_HEALTH) return true;
    const me = bot.entity?.position;
    return !!me && Object.values(bot.entities ?? {}).some(e => e?.name === 'creeper' && e.position && e.isValid !== false && e.position.distanceTo(me) <= SHELTER_CREEPER);
}

export class WakeUp {
    constructor(agent) {
        this.agent = agent;
        this.sense = new DangerSense();
        this.listening = 0; // commands of the model that are running or being reported on: it gets their result
        this.watched = false; // whether self_preservation was on when the command that is running was given
        this.answering = false; // the model is writing its answer to a danger it was told of
        this.last_wake = -Infinity;
        const bot = agent.bot;
        let health = bot.health, struck = { at: -Infinity, by: '' };
        // the server says who struck the bot before it says what health is left
        bot.on('entityHurt', (entity, source) => {
            if (entity === bot.entity && source && source !== bot.entity) struck = { at: Date.now(), by: source.username ?? source.name };
        });
        bot.on('health', () => {
            const loss = health - bot.health;
            health = bot.health;
            if (loss > 0 && Date.now() - struck.at < 500) this.sense.hit(Date.now(), loss, struck.by);
        });
        bot.on('death', () => this.sense.reset());
        endWaitsWhenInterrupted(bot);
    }

    /** The dangers the model does not know of yet. None if it can not look: an error here would end the goal loop. */
    news() {
        try {
            return this._look();
        } catch (err) {
            console.error('Could not look for dangers:', err);
            return [];
        }
    }

    _look() {
        const { bot, actions } = this.agent;
        const on = bot.modes.isOn('self_preservation');
        if (!(this.listening ? this.watched : on) || !(bot.health > 0) || ['creative', 'spectator'].includes(bot.game?.gameMode)) return [];
        const eye = bot.entity.position.offset(0, 1.62, 0);
        const about = Object.values(bot.entities)
            .filter(entity => entity !== bot.entity && entity.position && entity.position.distanceTo(bot.entity.position) <= GROUP_NEAR && mc.isHostile(entity));
        const { reach, shoot, inside } = about.length ? threats(bot, GROUP_NEAR) : { reach: [], shoot: [], inside: [] };
        const told = (entity) => ({ id: entity.id, name: entity.name, distance: entity.position.distanceTo(bot.entity.position), at: entity.position.floored().toString(), lit: (entity.metadata?.[16] ?? -1) > 0, reach: reach.includes(entity), shoots: shoot.includes(entity) });
        const near = about.filter(entity => inSight(bot, eye, entity)).map(told).sort((a, b) => a.distance - b.distance);
        return this.sense.look(Date.now(), {
            health: bot.health,
            air: bot.oxygenLevel ?? 20,
            head_wet: skills.isWaterBlock(bot.blockAt(eye)),
            reflex: on && !bot.modes.isPaused('self_preservation'),
            label: actions.currentActionLabel,
            fighting: !!bot.in_combat,
            creepers: near.filter(mob => mob.name === 'creeper'),
            group: near,
            inside: inside.map(told),
            shut: about.length > 0 && !reach.length,
        });
    }

    /** Called after every round of the modes: stops the model's command when there is a danger it should know of. */
    update() {
        const { bot, actions } = this.agent;
        // only a command the model gave: one a player gave is theirs to end, and has no turn of the model behind it
        if (!this.listening || !actions.executing || actions.waiting || !actions.currentActionLabel.startsWith('action:')) return;
        // the command is saving the bot already: on its way to air, behind its shield, up its pillar
        // (r4/start) or closing the side an archer shoots from and eating behind it (getReadyForNether, shelterFirst): for 20 s at the most
        // (r4) but not from a creeper close by, nor with health under 6: walls against an arrow are none against those
        if (bot.sheltering && Date.now() - bot.sheltering < 20000 && !shelterBroken(bot)) return;
        if (bot.shielding_creeper || bot.towering || (bot.surfacing && Date.now() - bot.surfacing < 6000)) return;
        const since = Date.now() - this.last_wake;
        if (since < GAP_CRITICAL_MS) return;
        // a fight that has broken off is getting the bot safe and healed by itself, and goes on after. Woken in the middle of
        // that the model took it out of its flight, and the bot stood there hurt while it thought
        const news = this.news().filter(danger => (danger.critical || since >= GAP_MS) && (!bot.breaking_off || danger.kind === 'air'));
        if (!news.length) return;
        // shot at on its way with nowhere to hide, going on is the best there is (combat.js). Stopped, it would stand
        // in the open while the model thinks
        if (news.every(danger => danger.kind === 'hit' || danger.kind === 'low')
            && (SAVING.includes(actions.currentActionLabel) || (TRAVEL.includes(actions.currentActionLabel) && skills.nowhereToHide(bot)))) return;
        this.last_wake = Date.now();
        console.log(`Waking the model during ${actions.currentActionLabel}: ${news.map(danger => danger.text).join('; ')}`);
        this.woken_by = news;
        this.sense.told(Date.now(), news);
        actions.stop('danger').catch(err => console.error('Could not stop for a danger:', err));
    }

    /**
     * Runs a command for the model. If it was cut short, waits for the reflexes and returns what happened in
     * place of the command's own result.
     * @param {string} name - the command's name, with its !.
     * @param {Function} run - runs it.
     * @returns {Promise<string | undefined>} the result for the model.
     */
    async run(name, run) {
        const { bot, actions } = this.agent;
        const given_at = Date.now();
        if (!this.listening) this.watched = bot.modes.isOn('self_preservation');
        this.listening++;
        this.woken_by = null;
        try {
            const result = await run();
            const cut = actions.cut;
            // the one that was cut may be the same command given by someone else, which this one ended
            if (!cut || cut.label !== `action:${name.substring(1)}` || cut.began < given_at) {
                if (CELL_WORK.includes(name)) await this.closeGap();
                return typeof result === 'string' ? result + this.after(name) : result;
            }
            // whoever else ended it is waited for by nobody: a goal that is being stopped would go on for a turn
            if (cut.by === 'danger') await this.closeGap();
            if (cut.by === 'danger' || cut.by.startsWith('mode:')) await this.reflexes();
            return this.report(cut);
        } finally {
            this.listening--;
        }
    }

    /**
     * (r4) A command that ended in a cell with a gap in it, with mobs about: the gap is closed before the model is asked. In
     * run 3 the alarm stopped the bot's fights four times with the wall open, and it stood there while the model thought.
     */
    async closeGap() {
        const { bot, actions } = this.agent;
        try {
            if (!(bot.health > 0) || actions.executing || actions.waiting || bot.breaking_off || !gapOpen(bot)) return;
            await actions.runAction('mode:self_preservation', async () => {
                const closed = await wallIn(bot, { max_ms: 3000 });
                bot.modes.behavior_log += closed ? 'Closed the gap in the cell.\n' : 'Could not close the gap in the cell: it is OPEN.\n';
            });
        } catch (err) { console.error('Could not close the gap:', err); }
    }

    /** What the model should know when its own work is over: which of the modes that keep it alive are off, and who is in its cell. */
    after(name) {
        try {
            const { bot } = this.agent, lines = [];
            const inside = threats(bot, GROUP_NEAR).inside;
            if (inside.length) lines.push(`SHUT IN WITH YOU: ${inside.map(mob => `${mob.name} (id ${mob.id})`).join(', ')}.`);
            const off = ['self_preservation', 'self_defense'].filter(mode => !bot.modes.isOn(mode));
            if (off.length && name === '!newAction') lines.push(`Still OFF by setMode: ${off.join(', ')}.`);
            return lines.length ? `\n${lines.join('\n')}` : '';
        } catch (err) { return ''; }
    }

    /** Waits until no reflex is acting or about to, for REFLEX_MS at most, or FIGHT_MS while a fight goes well. */
    async reflexes() {
        const began = Date.now();
        let quiet_since = began;
        const { bot, actions } = this.agent;
        while (Date.now() - began < (bot.in_combat && bot.health > LOW[0] ? FIGHT_MS : REFLEX_MS) && Date.now() - quiet_since < ROUND_MS) {
            if (actions.waiting || REFLEXES.includes(actions.currentActionLabel)) quiet_since = Date.now();
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    }

    /** What the model is told of a command that was cut short. */
    report(cut) {
        const { bot, actions } = this.agent;
        const reflex = cut.by.startsWith('mode:') ? cut.by.substring(5) : null;
        const news = this.news();
        this.sense.told(Date.now(), news);
        const dangers = [...(this.woken_by ?? []).filter(danger => !news.some(other => other.kind === danger.kind)), ...news].map(danger => danger.text);
        this.woken_by = null;
        if (dangers.length || reflex) {
            this.last_wake = Date.now();
            this.answering = true;
        }
        const who = reflex ? `interrupted by ${reflex}, a reflex of yours`
            : cut.by === 'danger' ? 'stopped because you are in danger'
            : cut.by === 'death' ? 'ended by your death'
            : cut.by.startsWith('action:') ? `ended by another command, ${cut.by.substring(7)}` : 'stopped';
        const lines = [`Your command ${cut.label.substring(7)} was ${who}, after ${cut.seconds} s. It is INTERRUPTED: it did not finish and does not go on by itself.`];
        if (dangers.length) lines.push(`Danger: ${dangers.join('; ')}.`);
        lines.push(`How far it got: ${cut.output || 'it reported nothing.'}${cut.gained ? `\nInventory since it began: ${cut.gained}.` : ''}`);
        const said = bot.modes.flushBehaviorLog().trim().split('\n').slice(-6).join(' ');
        if (said) lines.push(`Reflexes: ${said}`);
        if (REFLEXES.includes(actions.currentActionLabel)) lines.push(`${actions.currentActionLabel.substring(5)} is still acting. ${this.waitFor(actions.currentActionLabel)}`);
        const p = bot.entity.position;
        lines.push(`Now: health ${Math.round(bot.health)}/20, food ${bot.food}/20, air ${bot.oxygenLevel ?? 20}/20, at (${p.x.toFixed(0)}, ${p.y.toFixed(0)}, ${p.z.toFixed(0)}).`);
        return lines.join('\n');
    }

    /** What a command does to the reflex that acts now: the rules of ActionManager._executeAction and _letFightEnd. */
    waitFor(label) {
        const { bot } = this.agent;
        if (bot.in_combat) return 'A command you give now waits for that fight, for up to 8 s. An attack does not wait.';
        if (label !== 'mode:self_preservation') return 'A command you give now ends it.';
        return `A command you give now waits for it, for ${bot.oxygenLevel < 10 ? 'up to 30 s while your air is low' : 'up to 12 s'}.`;
    }

    /** For a prompt that is about to start: the dangers the model does not know of, as a line of text, or ''. */
    tell() {
        const news = this.news();
        if (!news.length) return '';
        this.sense.told(Date.now(), news);
        this.last_wake = Date.now();
        this.answering = true;
        return `Danger: ${news.map(danger => danger.text).join('; ')}.`;
    }

    /**
     * True while the model is hearing of the danger in the result of its command, or answers to it. A reflex that
     * starts then leaves the goal loop and that answer alone: the command in it waits for the reflex.
     */
    handling() { return this.listening > 0 || this.answering; }
}

/**
 * Makes bot.waitForTicks return when the action is interrupted. A program that waited 600 ticks in one go could not
 * be stopped, and an action that has not stopped after 10 seconds gets the whole process killed. Some ticks are
 * always waited: a loop that waits a tick at a time and does not look for the interrupt would hang the process.
 */
export function endWaitsWhenInterrupted(bot) {
    const waitForTicks = bot.waitForTicks;
    if (!waitForTicks) return;
    bot.waitForTicks = async (ticks) => {
        let left = Math.ceil(ticks); // mineflayer counts down to exactly 0, and 22.5 never gets there
        do {
            await waitForTicks(Math.min(5, left));
            left -= 5;
        } while (left > 0 && !bot.interrupt_code);
    };
}

/** What a command changed in the inventory, like "+3 raw_iron, -1 torch". Empty if nothing. */
export function inventoryChange(before, after) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .map(name => [name, (after[name] ?? 0) - (before[name] ?? 0)])
        .filter(([, change]) => change !== 0)
        .map(([name, change]) => `${change > 0 ? '+' : ''}${change} ${name}`).join(', ');
}

/** The bot's inventory as counts by name, or nothing if it can not be read now. */
export function inventoryNow(bot) {
    try { return world.getInventoryCounts(bot); } catch { return {}; }
}

/** True when no full block stands between the eyes and the mob, at its middle or its head. */
function inSight(bot, eye, entity) {
    const height = entity.height ?? 1.8;
    return [height / 2, height * 0.9].some(up => {
        const to = entity.position.offset(0, up, 0).minus(eye);
        const steps = Math.ceil(to.norm() * 3);
        for (let i = 1; i < steps; i++)
            if (bot.blockAt(eye.plus(to.scaled(i / steps)))?.boundingBox === 'block') return false;
        return true;
    });
}
