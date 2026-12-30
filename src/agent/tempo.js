// The tempo of a turn: several commands from one answer, run one after another, and the next answer asked for while
// the body is still busy with the last of them. Both save the seconds in which the body stood still for the model.
//
// Both act on an answer that was written before its commands were due, so both look again just before each one:
// a step that failed or was cut, a loss of health, short air or an enemy that has turned up ends it there, and the
// model is asked with what is true now.

import { executeCommand, parseCommandBlock, firstOfList, formatCommand, isAction } from './commands/index.js';
import { watchJob } from './checks.js'; // checks.js imports this file: only read inside functions
import { isHostile } from './library/mobs.js';
import settings from './settings.js';

const DANGER_RANGE = 8; // blocks an enemy that was not there before stops the rest at
const HURT = 4; // health lost since the answer was asked for that does
const LOW_HEALTH = 6; // at or under this, any loss does
const LOW_AIR = 8; // of 20
const PAUSE = 50; // ms between two commands: a tick, for the server's answer to the last one to arrive
const REFLEX = /^mode:(self_preservation|self_defense|cowardice|aggression)$/;
const ANSWERS_DANGER = ['!attack', '!equip', '!moveAway', '!consume']; // an enemy near is no reason to drop these

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const shortName = (step) => step.commandName.substring(1);

// What every prompt shows anyway (Prompter: $STATS and $INVENTORY). At the end of a list they are no question whose
// answer the next decision hangs on, and one that failed before them is no reason to leave them out.
const SHOWN_RANGE = 32; // blocks: the entities a prompt lists
const isShown = (step) => ['!stats', '!inventory', '!nearbyBlocks', '!modes'].includes(step.commandName)
    || (step.commandName === '!entities' && (step.params?.range ?? SHOWN_RANGE) <= SHOWN_RANGE);
// Looks of any kind do no harm after a step that failed: their answers are what the next decision is made with
const isLook = (step) => isShown(step) || ['!entities', '!locate', '!describeBlocks', '!scanBlocks', '!blockAt', '!belongings'].includes(step.commandName);
// Over in a moment, and it is known beforehand how they end
const isSure = (step) => isShown(step) || ['!equip', '!writeNote', '!rememberPlace', '!setMode'].includes(step.commandName);

function enemiesNear(bot) {
    const at = bot.entity?.position;
    if (!at) return [];
    const eye = at.offset(0, 1.62, 0);
    return Object.values(bot.entities ?? {}).filter(entity => {
        if (entity === bot.entity || entity.isValid === false || !isHostile(entity)) return false;
        if (entity.position.distanceTo(at) > DANGER_RANGE) return false;
        // one behind a wall, as caves are full of, is not here yet
        const way = entity.position.offset(0, (entity.height ?? 1.8) * 0.85, 0).minus(eye);
        const length = way.norm();
        return length < 0.5 || !bot.world?.raycast?.(eye, way.scaled(1 / length), length);
    });
}

// How often a bot has died. One that respawned is at full health, so its health does not say so.
const deaths = new WeakMap();
function deathsOf(bot) {
    if (!deaths.has(bot)) {
        deaths.set(bot, 0);
        bot.on('death', () => deaths.set(bot, deaths.get(bot) + 1));
    }
    return deaths.get(bot);
}

/** What there was to fear when an answer was asked for, to compare with later. */
export function lookAround(bot) {
    return { health: bot.health, deaths: deathsOf(bot), enemies: new Set(enemiesNear(bot).map(entity => entity.id)) };
}

/**
 * Whether something has turned up since `before` that the model should see before anything else is done.
 * @param {Agent} agent
 * @param {{health: number, deaths: number, enemies: Set<number>}} before - from lookAround, when the answer was asked
 *     for. Health won back since is added to it, so that losing it again counts.
 * @param {Object} step - the command that is next.
 * @returns {string | null} the danger in words, or null.
 */
export function newDanger(agent, before, step) {
    const { bot, actions } = agent;
    if (deathsOf(bot) !== before.deaths)
        return 'you died and are back at your spawn point';
    if (bot.health <= before.health - HURT || (bot.health <= LOW_HEALTH && bot.health < before.health))
        return `your health fell from ${Math.round(before.health)} to ${Math.round(bot.health)}`;
    before.health = Math.max(before.health, bot.health);
    if (bot.oxygenLevel < LOW_AIR)
        return `you are short of air (${bot.oxygenLevel} of 20)`;
    if (ANSWERS_DANGER.includes(step.commandName)) return null;
    if (actions.executing && REFLEX.test(actions.currentActionLabel))
        return `your ${actions.currentActionLabel.substring(5)} reflex is acting`;
    const enemy = enemiesNear(bot).find(entity => !before.enemies.has(entity.id));
    return enemy ? `a ${enemy.name} is ${Math.round(enemy.position.distanceTo(bot.entity.position))} blocks away` : null;
}

/**
 * Starts the first command of a list while the model is still writing the rest of it: that command is decided by then,
 * and the body stood still for the seconds the others take to write. The result is held back until the answer is whole.
 */
export class HeadStart {
    /** Runs one command of the model. `before_end` is called as soon as it is over, before anything else is waited for. */
    static async runStep(agent, source, said, step, before_end = () => {}) {
        agent.routeResponse(source, said, step);
        agent.actions.outcome = null; // set by the command, if it is an action
        const run = async () => {
            try {
                return await executeCommand(agent, step);
            } finally {
                before_end();
            }
        };
        // what wakes the model for a danger (wake.js, when there is one) runs its commands, to say how a cut one went
        const watch = watchJob(agent, source, step);
        let result, checks;
        try {
            result = await (agent.wake?.run ? agent.wake.run(step.commandName, run) : run());
        } finally {
            checks = watch?.over();
        }
        console.log('Agent executed:', step.commandName, 'and got:', result);
        return { result, outcome: agent.actions.outcome, checks };
    }

    /** may_start: () => boolean, asked at the moment the command could start: what would keep a whole answer from running. */
    constructor(agent, source, may_start) {
        Object.assign(this, { agent, source, may_start, step: null, run: null, done: false, ended: () => {} });
    }

    /** Takes the answer as far as it is written. */
    hear(text) {
        if (this.done) return;
        const step = firstOfList(text);
        if (!step) return;
        this.done = true;
        // a program is written from the whole answer. What is over in a moment gains nothing
        if (step.error || !isAction(step.commandName) || step.commandName === '!newAction' || isSure(step) || !this.may_start()) return;
        this.step = step;
        this.agent.bot.coming_steps = null; // not known yet: runSteps says it when the answer is whole
        if (this.agent.wake) this.agent.wake.answering = false; // the answer to a danger has come
        this.run = HeadStart.runStep(this.agent, this.source, text.substring(0, step.start).trim(), step, () => this.ended());
        this.run.catch(() => {}); // whoever waits for it hears of it
    }

    get started() { return !!this.run; }

    /** Whether the whole answer begins with the command that was started. */
    fits(command) {
        return !!command && !command.error && command.commandName === this.step.commandName && JSON.stringify(command.params) === JSON.stringify(this.step.params);
    }
}

/**
 * Runs the commands of one answer in order and puts what each reports into the history. The rest is dropped when one
 * fails or is cut, or danger comes, and the model is told which were not run. A step marked optional may fail, and when
 * only looks are left they are still run.
 * @param {Agent} agent
 * @param {string} source - who the answer is for.
 * @param {string} said - what the model said before its command block.
 * @param {Object} command - from parseCommandBlock, with the commands after the first in `next`.
 * @param {function(): boolean} stopped - true once the turn has been taken from the model.
 * @param {boolean} go_on - whether the model gets another answer in this turn, so that one can be planned ahead.
 * @param {HeadStart | null} head - the first command, when it was started already.
 * @returns {Promise<{result: string | undefined, planned: string}>} what the last command that ran reported, and the
 *     answer to go on with when one was planned while it ran, or ''.
 */
export async function runSteps(agent, source, said, command, stopped, go_on = true, head = null) {
    const steps = [command, ...(command.next ?? [])];
    const before = agent.looked ?? lookAround(agent.bot);
    const prompt_number = agent.prompts_started;
    let plan = null, all_well = true;
    for (let i = 0; ; i++) {
        const step = steps[i];
        const left = steps.slice(i + 1);
        agent.bot.coming_steps = left; // a craft leaves its table standing for the next one
        // while the last command that takes its time runs, whatever quick and sure ones come after it
        const planning = !plan && go_on && left.every(isSure) ? planAhead(agent, step, left) : null;
        if (planning) { plan = planning; all_well = true; } // what failed before it was asked for is known to it
        let planned = '';
        // a plan that has not been asked for by the time the command is over is not wanted
        const ended = () => planning?.end();
        if (i === 0 && head) head.ended = ended;
        const { result, outcome, checks } = await (i === 0 && head ? head.run.finally(ended) : HeadStart.runStep(agent, source, i === 0 ? said : '', step, ended));
        const failed = outcome?.interrupted ? 'it was interrupted' : outcome?.ok === false ? 'it did not work' : null;
        if (failed) all_well = false; // an answer planned ahead counted on every step
        const goes_on = failed && !outcome.interrupted && (step.optional || left.every(isLook));

        let why = null;
        if (left.length > 0) {
            await sleep(PAUSE);
            why = (goes_on ? null : failed) ?? newDanger(agent, before, left[0]);
            if (!why && (stopped() || agent.prompts_started !== prompt_number)) why = 'something else came up';
        }
        const text = [
            steps.length > 1 ? `(${i + 1} of ${steps.length}, ${shortName(step)}) ${result || (failed ? 'Cut short.' : 'Done.')}${goes_on && left.length ? ' (It did not work. Going on with the list.)' : ''}` : result,
            step.note ? `(${step.note}.)` : '',
            checks?.line,
            why ? `Stopped here: ${why}. Not run: ${left.map(formatCommand).join('; ')}.` : '',
            step.dropped ? `Not run, since a list ends with its newAction: ${step.dropped.map(formatCommand).join('; ')}.` : '',
        ].filter(line => line).join('\n');
        if (text)
            await agent.history.add('system', text);
        // one that was cut without a word ends the turn, as it does alone: a player who says stop is not to see it go on
        if (why) agent.bot.coming_steps = [];
        // the model has given another command while this one ran, and that is what it does next
        if (checks?.instead) return { result: result || text, planned: checks.instead };
        if (why) return { result: outcome?.interrupted ? result : text, planned: '' };
        if (left.length === 0) {
            if (plan && all_well && result && !stopped()) planned = await plan.take();
            return { result, planned };
        }
    }
}

// Commands worth planning past, and how long before their end the model should be asked. The others are over in a
// moment, or what comes next hangs on what they find.
const PLAN_LEAD = 8000; // ms: a long thought, or two short ones
const EARLIEST = 1000; // ms a command runs before it is planned past: most that fail do so at once
const LEFT = {
    '!goTo': (bot, step) => {
        const loc = step.params?.target?.block_loc;
        return loc ? Math.hypot(loc[0] - bot.entity.position.x, loc[2] - bot.entity.position.z) / 5 * 1000 : 0;
    },
    '!collectBlocks': (bot, step, ran) => (step.params?.num ?? 1) * 2000 - ran,
    '!smeltItem': (bot, step, ran) => (step.params?.num ?? 1) * 10000 - ran,
    '!stay': (bot, step, ran) => (step.params.seconds < 0 ? 600 : Math.min(600, step.params.seconds)) * 1000 - ran,
    '!digDown': () => 0,
    '!goToSurface': () => 0,
    // about how fast the body is: a walk with some detours, a tunnel step, a stair (digging.js says 1 to 2 s for these)
    '!goToPlace': (bot, step, ran, agent) => {
        const place = agent.bank?.find(step.params.name);
        return place && place.dimension === bot.game?.dimension ? Math.hypot(place.x - bot.entity.position.x, place.z - bot.entity.position.z) / 5 * 1000 : 0;
    },
    '!digTunnel': (bot, { params: { x, y, z } }) => {
        const at = bot.entity.position;
        return Math.max(Math.abs(x - at.x) + Math.abs(z - at.z), Math.abs(y - at.y)) * 1000;
    },
    '!digStairs': (bot, step) => Math.abs(step.params.y - bot.entity.position.y) * 1500,
    '!collectSmelted': () => 0,
};

/**
 * Asks the model for its next answer while a long command still runs, so that the body can go straight on. Only with
 * a goal on, and without a cooldown between requests, which would make the model slower to answer a danger.
 * @param {Agent} agent
 * @param {Object} step - the command that is about to run.
 * @param {Object[]} [after] - the quick ones that still come after it.
 * @returns {{end: function(): void, take: function(): Promise<string>} | null} end() is called when the command is
 *     over. take() gives the answer, or '' when there is none or things have changed since it was written.
 */
export function planAhead(agent, step, after = []) {
    const timeLeft = LEFT[step.commandName];
    if (!timeLeft || !(settings.plan_ahead ?? true) || !agent.self_prompter.isActive() || agent.prompter.cooldown > 0) return null;
    const { bot } = agent;
    const prompt_number = agent.prompts_started;
    const began = Date.now();
    let over = false;
    let before = null;
    const ask = async () => {
        while (!over && (Date.now() - began < EARLIEST || timeLeft(bot, step, Date.now() - began, agent) > PLAN_LEAD))
            await sleep(100);
        // another prompt, from a player, a timer or a danger, is not to be thrown away for this one
        if (over || agent.prompting > 0 || agent.prompts_started !== prompt_number || bot.interrupt_code) return '';
        before = lookAround(bot);
        agent.prompting++;
        try {
            return await agent.prompter.promptConvo([...agent.history.getHistory(), { role: 'system', content:
                `(PLANNING AHEAD) Your command ${formatCommand(step)} is still running and going well, and the stats above are from the middle of it. ` +
                (after.length ? `After it comes the rest of your list: ${after.map(formatCommand).join('; ')}. ` : '') +
                'Suppose it ends the way you meant. Answer now with what you do next, ending with a command block: it runs the moment this one is done. ' +
                'If this one fails, is cut, or an enemy turns up, your answer is dropped and you are asked again with the result.' }]);
        } finally {
            agent.prompting--;
        }
    };
    const answer = ask().catch(err => { console.warn('Could not plan ahead:', err.message); return ''; });
    return {
        end: () => { over = true; },
        take: async () => {
            const res = await answer;
            const command = before && res ? parseCommandBlock(res) : null;
            if (!command || command.error || agent.prompts_started !== prompt_number || !agent.self_prompter.isActive()) return '';
            const danger = newDanger(agent, before, command);
            if (danger) console.log('Dropped the answer planned ahead:', danger);
            else agent.looked = before; // the answer is as old as this, and its own list is held against it
            return danger ? '' : res;
        },
    };
}
