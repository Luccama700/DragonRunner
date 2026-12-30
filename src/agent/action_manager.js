import assert from 'assert';
import { AsyncLocalStorage } from 'async_hooks';
import * as mc from '../utils/mcdata.js';
import { inventoryChange, inventoryNow } from './wake.js';
import { ProgressWatch } from './library/progress.js';
import { on as v5on } from './library/v5_switch.js';
const MAX_OUTPUT_CHARS = 2000;

// (r4) The net under every action. A command waited on a promise that never settled (a dig, as a portal took the bot)
// and the agent stood for five minutes: no timeout, since commands had none, and no interrupt, since nobody was
// asked. So every action has a ceiling, and one that gets nowhere for a minute is given up and the model asked anew.
export const NET = {
    ceiling: 40, // minutes, for an action that names none: more than the longest a command may ask for (fightDragon, 30)
    still: 60000, // ms without a move, a gain, a new line in the log or a call of the model
    still_by_mobs: 300000, // the same with hostile mobs about: walled in or on a pillar it waits for them, and says nothing
    let_go: 5000, // ms an action that was told to stop has to end by itself, before it is left behind
    look: 1000, // ms between two looks at it
};
const LEFT_BEHIND = Symbol('left behind');
// The action a piece of code runs for. One that was left behind and wakes up later reads the interrupt as set for
// good: the next action has cleared the bot's, and the two would move the one body.
const running = new AsyncLocalStorage();
// (cut_net) and one that ended cut: what it started and did not wait for (a walk it took the goal from, a cell it was closing) wakes later too
const isBehind = (run) => !!run && (!!run.left_behind || (!!run.over && cutNetOn()));
function keepStopped(bot) {
    if (!bot || bot.keeps_stopped) return;
    let code = bot.interrupt_code;
    try {
        Object.defineProperty(bot, 'interrupt_code', { configurable: true, enumerable: true, get: () => code || isBehind(running.getStore()), set: (value) => { code = value; } });
        Object.defineProperty(bot, 'keeps_stopped', { value: true });
    } catch (err) { /* a bot that does not let itself be changed */ }
}

// (v5, key cut_net) The net under a reflex that waits. Two runs died while "waiting for code to finish executing" was said: the action a
// reflex had cut went on for seconds. After CUT_NET_MS the walk, the dig and the keys are let go, the action is left behind where it is
// (as one that was given up), and the reflex goes ahead. What was left behind ends when it ends, and can not steer the body any more:
// the calls below do nothing for it (it is known by the store it runs in, as in keepStopped; a listener of the bot's own runs in none).
export const CUT_NET_MS = 500;
export const cutNetOn = () => v5on('cut_net', 'on');  // 4.9: on by default
const STEERS = { bot: ['dig', 'placeBlock', 'lookAt', 'look', 'attack', 'setControlState', 'clearControlStates', 'activateItem'], pathfinder: ['goto', 'setGoal', 'setMovements', 'stop'] };
const ASYNC_STEERS = ['dig', 'placeBlock', 'lookAt', 'look', 'goto'];
function keepHandsOff(bot) {
    if (!bot || bot.keeps_hands_off) return;
    for (const [where, names] of Object.entries(STEERS)) {
        const owner = where === 'bot' ? bot : bot.pathfinder;
        for (const name of names) {
            const real = owner?.[name];
            if (typeof real !== 'function') continue;
            try {
                owner[name] = function (...args) {
                    if (!cutNetOn() || !isBehind(running.getStore())) return real.apply(this, args);
                    if (!ASYNC_STEERS.includes(name)) return undefined;
                    const refused = Promise.reject(new Error(`${name}: this action was left behind, and the body is not its own any more`));
                    refused.catch(() => {}); // one that is not waited for (a look thrown in passing) must not end the process
                    return refused;
                };
            } catch (err) { /* a bot that does not let itself be changed */ }
        }
    }
    try { Object.defineProperty(bot, 'keeps_hands_off', { value: true }); } catch (err) { /* the same */ }
}
/** Lets go of the walk, the dig and the keys, now: the goal is taken away (a stop waits for the next step of the path, up to a second). */
function letGoOfBody(bot) {
    for (const act of [() => bot.pathfinder?.setGoal?.(null), () => bot.stopDigging?.(), () => bot.clearControlStates?.()]) { try { act(); } catch (err) { /* none under way */ } }
}

/** Whether the bot stands still on purpose in a way the progress watch does not know of: a wait it declared, or a fight. */
function standsOnPurpose(bot) {
    if (Date.now() < (bot.declared_wait?.until ?? 0)) return true;
    return !!(bot.in_combat || bot.in_duel || bot.towering || bot.breaking_off || bot.escaping || bot.shielding_creeper || bot.surfacing || bot.falling_to_water || bot.usingHeldItem);
}
function mobsAbout(bot) {
    const me = bot.entity?.position;
    try { return !!me && Object.values(bot.entities ?? {}).some(e => e !== bot.entity && e.position && e.isValid !== false && e.position.distanceTo(me) < 16 && mc.isHostile(e)); }
    catch (err) { return false; }
}

/**
 * Shortens the log of an action for the model. Runs of lines that only differ in their numbers, like repeated
 * block placements, are collapsed first. If that is not enough, the middle is cut and most of the end is kept,
 * since results and errors are logged last.
 * @param {string} output - everything logged during the action.
 * @returns {string} the summary to show the model.
 */
export function summarizeOutput(output) {
    output = output.toString();
    if (output.length <= MAX_OUTPUT_CHARS)
        return 'Action output:\n' + output;

    const shape = (line) => line.replace(/-?\d+(\.\d+)?/g, '#');
    const lines = output.split('\n');
    let collapsed = [];
    for (let i = 0; i < lines.length;) {
        let end = i;
        while (end + 1 < lines.length && shape(lines[end + 1]) === shape(lines[i])) end++;
        if (end - i >= 3) {
            collapsed.push(lines[i], `(...${end - i - 1} more lines like this...)`, lines[end]);
        } else {
            collapsed.push(...lines.slice(i, end + 1));
        }
        i = end + 1;
    }
    let summary = collapsed.join('\n');
    if (summary.length > MAX_OUTPUT_CHARS) {
        const head = Math.floor(MAX_OUTPUT_CHARS / 4);
        summary = summary.substring(0, head) + '\n(...skipping the middle of the output...)\n' + summary.substring(summary.length - (MAX_OUTPUT_CHARS - head));
    }
    return `Action output was long (${output.length} chars) and has been shortened:\n${summary}`;
}

/** What a command that was cut short had said: lines said again and again once, and of the rest the start and the end. */
function shortened(output, most = 1600) {
    const text = output.split('\n').filter((line, i, all) => all.indexOf(line) === i).join('\n');
    return text.length > most ? text.substring(0, most / 4) + '\n(...)\n' + text.substring(text.length - most * 3 / 4) : text;
}

function agentInterrupt(agent) {
    agent.bot.interrupt_code = true; // first: what follows may throw on a bot that is half gone
    agent.requestInterrupt();
}

export class ActionManager {
    constructor(agent) {
        this.agent = agent;
        this.executing = false;
        this.currentActionLabel = '';
        this.currentActionFn = null;
        this.starting = Promise.resolve(); // settles when the last action that asked to start has taken over
        this.waiting = 0; // actions that asked to start and have not taken over yet
        this.timedout = false;
        this.finished = Promise.resolve(); // settles when the running action has ended
        this.outcome = null; // how the last action that was not a mode ended: {ok, interrupted}
        this.resume_func = null;
        this.resume_name = '';
        this.last_action_time = 0;
        this.recent_action_counter = 0;
        this.stopped_by = ''; // who asked the running action to stop first: an action's label, 'danger' or 'death'
        this.began = null; // when the running action took over, and with what in the inventory
        this.called_off = 0; // how often everything was called off, by a death or a player: what still waited does not start then
        this.cut = null; // the last command that was cut short: {label, by, began, seconds, output, gained}
        this.net = { ...NET };
        this.run = null; // the action that runs: {label, began, given_up, left_behind, leave(why)}
        this.left = []; // actions that were left behind and have not ended: [{label, at}]
    }

    /**
     * Looks at the running action once a second, on a timer of its own: the modes and the model may be waiting on the
     * very thing that hangs. Returns the function that ends the looking.
     */
    _watch(run) {
        const { agent } = this, { bot } = agent;
        let watch = null, model_at = Date.now(), prompts = agent.prompts_started;
        // the watch of the programs (progress.js), for what it counts as progress: here only how long there was none is read
        try { watch = new ProgressWatch(bot, { still: Infinity, repeating: Infinity }); } catch (err) { /* a bot with too little on it to be watched */ }
        const timer = setInterval(() => {
            if (this.run !== run || run.given_up || !watch) return;
            try { watch.check(); } catch (err) { return; }
            const now = Date.now();
            // the model at work is no stall: a program is being written, or the next turn is planned while this runs
            if (agent.prompting > 0 || agent.prompter?.awaiting_coding || agent.prompts_started !== prompts) model_at = now;
            prompts = agent.prompts_started;
            model_at = Math.max(model_at, agent.prompter?.last_prompt_time ?? 0);
            if (standsOnPurpose(bot)) { watch.idle = 0; return; }
            if (watch.idle < (mobsAbout(bot) ? this.net.still_by_mobs : this.net.still) || now - model_at < this.net.still) return;
            this._giveUp(run, `nothing came of it for ${Math.round(watch.idle / 1000)} s: no move, nothing gained, nothing new said`);
        }, this.net.look);
        // not unref'd: with the action waiting on what never comes, this timer is all that keeps the process going until it is given up
        return () => { clearInterval(timer); watch?.close(); };
    }

    /** Ends an action that gets nowhere: it is told to stop, and if it does not it is left behind where it hangs. */
    _giveUp(run, why) {
        if (this.run !== run || run.given_up) return;
        run.given_up = why;
        console.warn(`GIVEN UP: ${run.label} after ${Math.round((Date.now() - run.began) / 1000)} s, ${why}. It is told to stop.`);
        this.timedout = true; // what it said so far is for the model, as with one that ran out of time
        this.stopped_by ||= 'stall';
        try { agentInterrupt(this.agent); } catch (err) { console.error('Could not interrupt:', err); }
        const timer = setTimeout(() => {
            if (this.run !== run) return;
            console.warn(`LEFT BEHIND: ${run.label} did not stop in ${this.net.let_go / 1000} s. It waits on something that does not come: going on without it.`);
            run.leave('it did not answer the stop either, and was left where it hung');
        }, this.net.let_go);
        // nor this one, for the same reason
    }

    async resumeAction(actionFn, timeout) {
        return this._executeResume(actionFn, timeout);
    }

    async runAction(actionLabel, actionFn, { timeout, resume = false } = {}) {
        if (resume) {
            return this._executeResume(actionLabel, actionFn, timeout);
        } else {
            return this._executeAction(actionLabel, actionFn, timeout);
        }
    }

    async stop(by = '') {
        if (by === '' || by === 'death') this.called_off++;
        if (!this.executing) return;
        this.stopped_by ||= by;
        // these are meant for the running action, and not for one that takes over before this has looked again
        const running = ['danger', 'timeout', 'check'].includes(by) ? this.began : null;
        // prevent modes from starting a new action during the poll gap while stop() waits for executing to clear
        this.waiting++;
        const timeout = setTimeout(() => {
            this.agent.cleanKill('Code execution refused stop after 10 seconds. Killing process.');
        }, 10000);
        const waited_from = Date.now(), run = this.run;
        try {
            while (this.executing && (!running || this.began === running)) {
                this.agent.requestInterrupt();
                console.log('waiting for code to finish executing...');
                await Promise.race([this.finished, new Promise(resolve => setTimeout(resolve, 100))]);
                // (cut_net) a reflex does not wait longer than this for what it cut
                if (this.executing && run?.leave && this.run === run && !run.left_behind && String(by).startsWith('mode:') && Date.now() - waited_from >= CUT_NET_MS && cutNetOn()) {
                    console.warn(`CUT NET: ${run.label} did not let go ${Date.now() - waited_from} ms after ${by} cut it: the walk, the dig and the keys are let go, and it is left behind.`);
                    keepHandsOff(this.agent.bot);
                    letGoOfBody(this.agent.bot);
                    run.leave(`it did not let go when ${by} cut it, and was left behind`);
                    await new Promise(resolve => setTimeout(resolve, 0)); // the action manager takes note of it, and the loop ends
                }
            }
        } finally {
            clearTimeout(timeout);
            this.waiting--;
        }
    } 

    cancelResume() {
        this.resume_func = null;
        this.resume_name = null;
    }

    async _executeResume(actionLabel = null, actionFn = null, timeout = 10) {
        const new_resume = actionFn != null;
        if (new_resume) { // start new resume
            this.resume_func = actionFn;
            assert(actionLabel != null, 'actionLabel is required for new resume');
            this.resume_name = actionLabel;
        }
        if (this.resume_func != null && (this.agent.isIdle() || new_resume) && (!this.agent.self_prompter.isActive() || new_resume)) {
            this.currentActionLabel = this.resume_name;
            let res = await this._executeAction(this.resume_name, this.resume_func, timeout);
            this.currentActionLabel = '';
            return res;
        } else {
            return { success: false, message: null, interrupted: false, timedout: false };
        }
    }

    async _executeAction(actionLabel, actionFn, timeout = 10) {
        let TIMEOUT;
        let finish = () => {};
        let unwatch = () => {}, run = null;
        try {
            if (this.last_action_time > 0) {
                let time_diff = Date.now() - this.last_action_time;
                if (time_diff < 20) {
                    this.recent_action_counter++;
                }
                else {
                    this.recent_action_counter = 0;
                }
                if (this.recent_action_counter > 3) {
                    console.warn('Fast action loop detected, cancelling resume.');
                    this.cancelResume(); // likely cause of repetition
                }
                if (this.recent_action_counter > 5) {
                    console.error('Infinite action loop detected, shutting down.');
                    this.agent.cleanKill('Infinite action loop detected, shutting down.');
                    return { success: false, message: 'Infinite action loop detected, shutting down.', interrupted: false, timedout: false };
                }
            }
            this.last_action_time = Date.now();
            console.log('executing code...\n');

            // await current action to finish (executing=false), with 10 seconds timeout
            // also tell agent.bot to stop various actions
            // actions take over in the order they asked to. stop() only looks every 300 ms, and without the line a
            // mode that sees an idle agent in that gap gets in first, again and again, while the action still waits
            const called_off = this.called_off;
            await this._letFightEnd(actionLabel); // before it takes its place in line: see there
            const ahead = this.starting;
            let started;
            this.starting = new Promise(resolve => { started = resolve; });
            this.waiting++;
            try {
                await ahead;
                // a command does not cut in on the bot saving its own life. self_preservation only runs to get to
                // air, out of lava or fire, or away at low health, and a command that ended it was taking the place of
                // the swim to air every few seconds: the bot drowned with both of them unfinished. The command
                // waits for it, for twelve seconds at most, or thirty while the air is still low: the model is asked while
                // a swim goes on (wake.js), and its answer must not end one that takes long
                if (this.executing && this.currentActionLabel === 'mode:self_preservation' && !this.agent.bot?.in_combat && !actionLabel.startsWith('mode:')) {
                    const waited_from = Date.now();
                    while (this.executing && this.currentActionLabel === 'mode:self_preservation' && !this.agent.bot?.in_combat && Date.now() - waited_from < (this.agent.bot?.oxygenLevel < 10 ? 30000 : 12000))
                        await new Promise(resolve => setTimeout(resolve, 100));
                }
                if (this.executing) {
                    console.log(`action "${actionLabel}" trying to interrupt current action "${this.currentActionLabel}"`);
                }
                if (called_off === this.called_off) await this.stop(actionLabel);
            } finally {
                this.waiting--;
                started();
            }
            if (called_off !== this.called_off) {
                // the bot died, or a player said stop, while this waited: it was meant for the body and the plan before that
                if (!actionLabel.startsWith('mode:')) this.outcome = { ok: false, interrupted: true };
                return { success: false, message: '', interrupted: true, timedout: false };
            }

            // clear bot logs and reset interrupt code
            this.agent.clearBotLogs();

            run = { label: actionLabel, began: Date.now(), given_up: null, left_behind: null };
            const left = new Promise(resolve => { run.leave = (why) => { run.left_behind = why; keepStopped(this.agent.bot); resolve(LEFT_BEHIND); }; });
            this.run = run;
            this.executing = true;
            this.timedout = false; // one that ran out of time made every later interruption look like it
            this.finished = new Promise(resolve => { finish = resolve; });
            this.currentActionLabel = actionLabel;
            this.currentActionFn = actionFn;
            this.stopped_by = '';
            this.began = { at: Date.now(), inventory: inventoryNow(this.agent.bot) };

            // timeout in minutes. (r4) An action that names none has the ceiling of them all
            TIMEOUT = this._startTimeout(timeout > 0 ? timeout : this.net.ceiling);
            unwatch = this._watch(run);

            // start the action
            const work = running.run(run, actionFn);
            let result = await Promise.race([work, left]);
            if (result === LEFT_BEHIND) {
                // it still hangs there. If it ever comes back it finds itself stopped (keepStopped), and that is said
                const behind = { label: actionLabel, at: Date.now() };
                this.left.push(behind);
                const back = (how) => { this.left = this.left.filter(one => one !== behind); console.warn(`${actionLabel}, left behind ${Math.round((Date.now() - behind.at) / 1000)} s ago, ${how}.`); };
                Promise.resolve(work).then(() => back('has ended'), (err) => back(`has ended with an error: ${err?.message ?? err}`));
                result = false;
            }
            unwatch();
            if (this.run === run) this.run = null;

            // mark action as finished + cleanup
            this.executing = false;
            this._noteCut(actionLabel);
            this.agent.bot.modes?.unPauseAll(); // what the action paused was paused for the action
            this.currentActionLabel = '';
            this.currentActionFn = null;
            clearTimeout(TIMEOUT);

            // get bot activity summary
            let output = this.getBotOutputSummary();
            if (run.given_up) {
                const name = actionLabel.replace(/^(action|mode):/, '');
                output += `${output && !output.endsWith('\n') ? '\n' : ''}${name} was GIVEN UP: ${run.given_up}.${run.left_behind ? ` And ${run.left_behind}.` : ''} Look at where you are and what you carry before you go on, and do it another way.\n`;
            }
            let interrupted = this.agent.bot.interrupt_code;
            // (cut_net) what a cut action left running finds itself stopped, and has no hand on the body
            if (run && interrupted && cutNetOn()) { run.over = 'cut'; keepStopped(this.agent.bot); keepHandsOff(this.agent.bot); }
            let timedout = this.timedout;
            // a skill that did not do what it was asked returns false
            if (!actionLabel.startsWith('mode:')) this.outcome = { ok: result !== false && !timedout, interrupted: !!interrupted };
            this.agent.clearBotLogs();

            // if not interrupted and not generating, emit idle event
            if (!interrupted) {
                this.agent.bot.emit('idle');
            }

            // return action status report
            return { success: true, message: output, interrupted, timedout };
        } catch (err) {
            unwatch();
            if (run && this.run === run) this.run = null;
            this.executing = false;
            this._noteCut(actionLabel);
            this.agent.bot.modes?.unPauseAll();
            this.currentActionLabel = '';
            this.currentActionFn = null;
            clearTimeout(TIMEOUT);
            this.cancelResume();
            console.error("Code execution triggered catch:", err);
            // Log the full stack trace
            console.error(err.stack);
            await this.stop('error');
            const stack = err.stack;
            err = err.toString();

            let message = this.getBotOutputSummary() +
                '!!Code threw exception!!\n' +
                'Error: ' + err + '\n' +
                'Stack trace:\n' + stack+'\n';

            let interrupted = this.agent.bot.interrupt_code;
            // (cut_net) what a cut action left running finds itself stopped, and has no hand on the body
            if (run && interrupted && cutNetOn()) { run.over = 'cut'; keepStopped(this.agent.bot); keepHandsOff(this.agent.bot); }
            if (!actionLabel.startsWith('mode:')) this.outcome = { ok: false, interrupted: !!interrupted };
            this.agent.clearBotLogs();
            if (!interrupted) {
                this.agent.bot.emit('idle');
            }
            return { success: false, message, interrupted, timedout: false };
        } finally {
            finish();
        }
    }

    /**
     * Lets a fight or a retreat of the modes go on before a command takes over, for eight seconds at most: it does not
     * drop the shield in front of a creeper. The command has not taken its place in line meanwhile, because while an
     * action waits in it no mode is looked at (modes.js), and the bot has to flee or eat when the fight goes badly.
     */
    async _letFightEnd(label) {
        const { bot } = this.agent;
        // (z1) a fight is a fight whichever of the three modes it runs as (combat.js)
        const fighting = () => this.executing && !!bot?.in_combat && ['mode:aggression', 'mode:self_defense', 'mode:self_preservation'].includes(this.currentActionLabel);
        if (label.startsWith('mode:')) return;
        const attacks = label === 'action:attack';
        const until = Date.now() + (attacks ? 2500 : 8000);
        while (fighting() && !bot.interrupt_code && Date.now() < until) {
            if (attacks && !bot.shielding_creeper) break;
            await Promise.race([this.finished, new Promise(resolve => setTimeout(resolve, 100))]);
        }
    }

    /** Keeps how far a command got when it was cut short, since its output is cleared for the next action. */
    _noteCut(label) {
        const { bot } = this.agent;
        if (!bot.interrupt_code || this.timedout || !this.began || !label.startsWith('action:')) return;
        const output = String(bot.output).trim();
        this.cut = {
            label, by: this.stopped_by, began: this.began.at,
            // a program is counted from its own start: the writing of it is no time the body worked
            seconds: Math.round((Date.now() - (this.began.ran_from ?? this.began.at)) / 1000),
            output: shortened(output),
            gained: inventoryChange(this.began.inventory, inventoryNow(bot)),
        };
    }

    getBotOutputSummary() {
        const { bot } = this.agent;
        if (bot.interrupt_code && !this.timedout) return '';
        let output = summarizeOutput(bot.output);
        bot.output = '';
        return output;
    }

    _startTimeout(TIMEOUT_MINS = 10) {
        const timer = setTimeout(async () => {
            console.warn(`Code execution timed out after ${TIMEOUT_MINS} minutes. Attempting force stop.`);
            this.timedout = true;
            this.agent.history.add('system', `Code execution timed out after ${TIMEOUT_MINS} minutes. Attempting force stop.`);
            await this.stop('timeout'); // last attempt to stop
        }, TIMEOUT_MINS * 60 * 1000);
        timer.unref?.(); // every action has one now: it does not keep a process that is over from ending
        return timer;
    }

}