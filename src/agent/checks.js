// A long command (a job) works for many minutes, and the model hears nothing of it until it ends. So it is asked in
// between, while the body goes on: it gets a short status and answers "carry on", or what the job is to do first or to
// leave out, or a command that takes its place. Only with `check_every` (seconds) in the profile, and only for a
// command that says it is a job, by bot.long_job = { name, steps, status(), change({ first, skip, stop }) } for as long as it runs.
//
// Whatever goes wrong with a check changes nothing: the job does not know of it.

import { parseCommandBlock, formatCommand } from './commands/index.js';
import { lookAround, newDanger } from './tempo.js';

const LOOK_MS = 250;     // how often it is looked whether a check is due
const LATE_MS = 45000;   // an answer that took longer is about a state that is gone
const HURT_MS = 5000;    // so long after a blow the reflexes have the word
const LINE = 240;        // characters of what a change was answered with

const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const short = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().substring(0, LINE);

/**
 * What the model means by its answer to a check.
 * @param {string} answer
 * @param {string} running - the name of the command that runs, with its exclamation mark.
 * @returns {{kind: 'on' | 'change' | 'command' | 'unclear', change?: Object, command?: Object, reason?: string}}
 */
export function readCheck(answer, running) {
    const command = parseCommandBlock(answer);
    if (command?.error) return { kind: 'unclear' };
    if (command && command.commandName !== running) return { kind: 'command', command, reason: short(answer.substring(0, command.start)) };
    // the same command once more is no wish to begin it anew
    const change = {};
    for (const key of ['first', 'skip']) {
        const said = command ? command.params?.[key] : answer.match(new RegExp(`^[\\s*\`-]*${key}\\s*:\\s*([a-z][a-z_, ]*)`, 'im'))?.[1];
        if (typeof said === 'string' && said.trim()) change[key] = said.trim();
    }
    if (!command && /^[\s*`-]*stop[\s*`.]*$/im.test(answer)) change.stop = true;
    if (Object.keys(change).length) return { kind: 'change', change };
    return { kind: command || /\bcarry on\b/i.test(answer) ? 'on' : 'unclear' };
}

/** Whether nothing is going on that has the word before the model: an alarm, a fight, a reflex, another prompt. */
function calm(agent, name) {
    const { bot, actions } = agent;
    return !bot.interrupt_code && !bot.in_combat && bot.health > 0 && Date.now() - (bot.lastDamageTime ?? 0) > HURT_MS
        && actions.executing && !actions.waiting && actions.currentActionLabel === 'action:' + name
        && agent.prompting === 0 && !agent.wake?.answering; // not handling(): that is true for as long as any command of the model runs
}

function question(job, status, ran, earlier, run_clock = '') {
    return `(CHECK) Your command ${job.name} has been running for ${clock(ran)} and goes on while you read this. This is a look at it and no new turn.\n${status}\n` +
        (run_clock ? run_clock + '\n' : '') +
        (earlier ? `Your checks so far: ${earlier}.\n` : '') +
        'If it is getting on, answer with these two words and nothing else: carry on\n' +
        'That is the usual answer. The status says what it does next by itself: do not order that.\n' +
        'If the order should be different, answer with one or more of these lines. It takes them up when its step is done, and nothing is lost:\n' +
        'first: <one step>\nskip: <steps, with commas>\nstop\n' +
        (job.steps?.length ? `Steps: ${[...job.steps].join(', ')}.\n` : '') +
        'A command block cuts it in the middle of its step and leaves things standing: a furnace with ore in it, a table, a half dug way. Only for danger, or when the job has gone wrong: one short line that says why, then the command block. Without the reason it is not run.';
}

/**
 * Watches one command of the model while it runs, and asks the model about it when it turns out to be a job.
 * @param {Agent} agent
 * @param {string} source - who the turn is from: only a goal has a next answer that can take the place of the job.
 * @param {Object} step - the command.
 * @returns {{over: function(): {line: string, instead: string}} | null} null when there are no checks. over() is called
 *     when the command is over. line is what the history is to keep of the checks, and instead the answer with the
 *     command that ended the job, if one did.
 */
export function watchJob(agent, source, step) {
    const every = Number(agent.prompter?.profile?.check_every) * 1000;
    if (!(every > 0) || agent.prompter.cooldown > 0 || source !== 'system' || !agent.self_prompter.isActive()) return null;
    const { bot } = agent, name = step.commandName.substring(1), began = Date.now();
    const said = []; // {at, text}
    let due = began + every, over = false, instead = '';
    const earlier = () => {
        const parts = [];
        for (const { at, text } of said) {
            const last = parts.at(-1);
            if (last?.text === text) last.to = at;
            else parts.push({ at, text });
        }
        return parts.map(({ at, to, text }) => `${at}${to ? ` to ${to}` : ''} ${text}`).join('; ');
    };

    const check = async (job) => {
        const asked = Date.now(), at = clock(asked - began);
        const status = job.status();
        if (!status) return;
        const before = lookAround(bot);
        const answer = await agent.prompter.promptCheck([...agent.history.getHistory(), { role: 'system', content: question(job, status, asked - began, earlier(), agent.bank?.clockLine?.()) }]);
        const took = Date.now() - asked;
        // one line for each check, to be counted: grep '^CHECK '
        const note = (kind, more = {}) => console.log('CHECK ' + JSON.stringify({ job: name, at, took_s: Math.round(took / 100) / 10, kind, ...more, status }));
        if (over || bot.long_job !== job || bot.interrupt_code || took > LATE_MS) { note('too late', { answer: short(answer) }); return; }
        const { kind, change, command, reason } = readCheck(answer, step.commandName);
        if (kind === 'command') {
            const against = !reason ? 'no reason was given' : calm(agent, name) ? newDanger(agent, before, command) : 'something came up';
            const wish = { command: formatCommand(command), reason };
            if (against) {
                note('command not run', { ...wish, against });
                said.push({ at, text: `${command.commandName.substring(1)} not run: ${short(against)}` });
                return;
            }
            note('command', wish);
            said.push({ at, text: `ended for ${command.commandName.substring(1)}` });
            instead = answer;
            agent.actions.stop('check').catch(err => console.warn('A check could not end the command:', err.message));
        } else if (kind === 'change') {
            const wish = Object.entries(change).map(([key, value]) => value === true ? key : `${key}: ${value}`).join(', ');
            const taken = short(job.change(change));
            note('change', { change: wish, taken });
            said.push({ at, text: `${wish} (${taken})` });
        } else {
            note(kind === 'on' ? 'carry on' : 'not understood', { answer: short(answer) });
            said.push({ at, text: kind === 'on' ? 'carry on' : 'not understood' });
        }
    };

    const timer = setInterval(() => {
        const now = Date.now(), job = bot.long_job;
        // one at a time, also when the last one is still on its way from the command before
        if (now < due || !job || agent.checking || instead || !calm(agent, name)) return;
        due = began + every * (Math.floor((now - began) / every) + 1);
        if (due - now < every / 2) due += every;
        agent.checking = true;
        check(job).catch(err => console.warn('CHECK ' + JSON.stringify({ job: name, at: clock(now - began), kind: 'failed', error: err.message }))).finally(() => { agent.checking = false; });
    }, LOOK_MS);

    return {
        over: () => {
            over = true;
            clearInterval(timer);
            // a danger that ended it first has the word
            const by_check = instead && agent.actions.cut?.by === 'check' && agent.actions.cut.began >= began - 1000;
            return { line: said.length ? `Checks while it ran: ${earlier()}.` : '', instead: by_check ? instead : '' };
        },
    };
}
