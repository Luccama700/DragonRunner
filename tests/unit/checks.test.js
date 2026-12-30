// Looks at a long command while it runs (src/agent/checks.js), with the real turn loop of the Agent, ActionManager,
// SelfPrompter and Prompter on a stand-in bot. A check comes every 0.6 s here. No server and no model.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { mkdtempSync } from 'fs';
import os from 'os';
import path from 'path';
import { Vec3 } from 'vec3';

process.chdir(mkdtempSync(path.join(os.tmpdir(), 'mindcraft-checks-')));

const { setSettings } = await import('../../src/agent/settings.js');
const { getCommand } = await import('../../src/agent/commands/index.js');
const { Agent } = await import('../../src/agent/agent.js');
const { ActionManager } = await import('../../src/agent/action_manager.js');
const { SelfPrompter } = await import('../../src/agent/self_prompter.js');
const { Prompter } = await import('../../src/models/prompter.js');
const { serverProxy } = await import('../../src/agent/mindserver_proxy.js');
const { useVersion } = await import('../../src/utils/mcdata.js');
const { default: defaults } = await import('../../settings.js');

useVersion('1.21.6');
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const logged = [];
for (const method of ['log', 'warn', 'error']) console[method] = (...said) => { logged.push(said.join(' ')); };
after(() => setTimeout(() => process.exit(process.exitCode ?? 0), 50));

const block = (json) => 'ok\n```command\n' + JSON.stringify(json) + '\n```';
const go = (x) => ({ name: 'goTo', params: { target: { block_loc: [x, 64, 0] } } });

const { readCheck, watchJob } = await import('../../src/agent/checks.js');
const { WakeUp } = await import('../../src/agent/wake.js');

/**
 * An agent whose commands are stood in for by `acts`, by name: each gets the bot, takes the time it takes, and
 * returns false when it did not work. `answer` is the model: it gets the messages and how often it was asked.
 */
function makeAgent(acts, answer) {
    logged.length = 0;
    setSettings({ ...defaults, chat_ingame: false, max_messages: 100 });
    const agent = Object.create(Agent.prototype);
    Object.assign(agent, { name: 'unit_test_checks', bot_messages: [], bot_interrupts: [], prompting: 0, prompts_started: 0, prompts_finished: 0,
        timers: [], blocked_actions: [], turns: [], ran: [], shown: [], asked: 0 });
    agent.bot = Object.assign(new EventEmitter(), { output: '', interrupt_code: false, health: 20, oxygenLevel: 20,
        entity: { position: new Vec3(0, 64, 0) }, entities: {}, world: { raycast: () => null }, stopDigging() {}, collectBlock: { cancelTask() {} },
        pathfinder: { stop() {} }, pvp: { stop() {} }, modes: { flushBehaviorLog: () => '', unPauseAll() {}, isOn: () => true, isPaused: () => false } });
    agent.cleanKill = (why) => { throw new Error('killed: ' + why); };
    agent.actions = new ActionManager(agent);
    agent.self_prompter = new SelfPrompter(agent);
    agent.history = {
        add: async (name, content) => { agent.turns.push({ role: name === 'system' ? 'system' : 'assistant', content }); },
        save() {}, getHistory: () => agent.turns.map(turn => ({ ...turn })),
    };
    agent.openChat = async (message, command) => { agent.shown.push(command); };
    agent.prompter = Object.assign(Object.create(Prompter.prototype), { agent, cooldown: 0, last_prompt_time: 0, profile: { conversing: 'x', check_every: 0.6 },
        chat_model: { sendRequest: async (messages) => await answer(messages, ++agent.asked) ?? '' } });
    for (const [name, act] of Object.entries(acts)) {
        getCommand(name).perform = async (_, ...args) => {
            const res = await agent.actions.runAction('action:' + name, async () => {
                agent.ran.push(name);
                const result = await act(agent.bot, ...args);
                agent.bot.output += `${name} said this.\n`;
                return result;
            });
            if (!res.interrupted || res.timedout) return res.message; // and nothing when it was cut, like the real ones
        };
    }
    agent.last = () => agent.turns.filter(turn => turn.role === 'system').at(-1).content;
    return agent;
}

// a command that every version has and that is not planned past: the test stands in for what it does
const JOB = { name: 'locateStronghold', params: {} };
const isCheck = (messages) => /^\(CHECK\)/.test(messages.at(-1).content);
const checks = () => logged.filter(line => line.startsWith('CHECK {')).map(line => JSON.parse(line.substring(6)));

/** A job of so many ticks of 20 ms, one step of its work each, as start.js does it. */
const job = (ticks, seen = {}) => async (bot) => {
    seen.worked = 0; seen.changes = [];
    const own = bot.long_job = { name: 'locateStronghold', steps: ['wood', 'iron', 'flint'], status: () => seen.status?.() ?? `Now: iron, tick ${seen.worked}`,
        change: (change) => { seen.changes.push(change); return 'taken'; } };
    try {
        for (; seen.worked < ticks && !bot.interrupt_code; seen.worked++) await sleep(20);
    } finally { if (bot.long_job === own) bot.long_job = null; }
    return !bot.interrupt_code;
};

/** Lets an agent with a goal do the job. `on_check` answers a check: it gets the messages and which one it is. */
async function play(ticks, on_check, { acts = {}, set = () => {}, seen = {} } = {}) {
    let turn = 0, n = 0;
    const agent = makeAgent({ locateStronghold: job(ticks, seen), goTo: () => true, ...acts }, (messages) =>
        isCheck(messages) ? on_check(messages, ++n, agent) : ++turn === 1 ? block(JOB) : 'done');
    Object.assign(agent, { seen });
    agent.self_prompter.state = 1; // a goal is on
    set(agent);
    await agent.handleMessage('system', 'go on', -1);
    await sleep(50);
    return Object.assign(agent, { asked_checks: n });
}

test('a check tells the run clock too', async () => {
    let asked = '';
    await play(60, (messages) => { asked = messages.at(-1).content; return 'carry on'; }, { set: (agent) => { agent.bank = { data: { deaths: [] }, settled: async () => {}, clockLine: () => 'Run clock 34:10. More.' }; } });
    assert.match(asked, /^\(CHECK\)[^]*Now: iron, tick \d+\nRun clock 34:10\. More\.\n/);
});

test('what an answer to a check means', () => {
    const read = (text) => readCheck(text, '!locateStronghold');
    assert.equal(read('carry on').kind, 'on');
    assert.equal(read('Carry on.').kind, 'on');
    assert.deepEqual(read('first: iron'), { kind: 'change', change: { first: 'iron' } });
    assert.deepEqual(read('No flint here.\nfirst: iron\nskip: flint, wool').change, { first: 'iron', skip: 'flint, wool' });
    assert.deepEqual(read('stop').change, { stop: true });
    assert.equal(read('I would not stop it now').kind, 'unclear');
    assert.equal(read('').kind, 'unclear');
    const other = read('A creeper pit is ahead.\n' + block(go(5)).replace('ok\n', ''));
    assert.deepEqual([other.kind, other.command.commandName, other.reason], ['command', '!goTo', 'A creeper pit is ahead.']);
    assert.equal(read(block(JOB)).kind, 'on', 'the same command once more does not begin it anew');
    assert.equal(read('x\n```command\n{"name": "nonsense"}\n```').kind, 'unclear');
});

test('the body works on while it is asked, and "carry on" changes nothing', async () => {
    let during = 0;
    const agent = await play(110, async (messages, n, a) => { const at = a.seen.worked; await sleep(300); if (n === 1) during = a.seen.worked - at; return 'carry on'; });
    assert.equal(agent.seen.worked, 110);
    assert.ok(during >= 5, `it did ${during} pieces of work during a check`);
    assert.ok(agent.asked_checks >= 2 && agent.asked_checks <= 6, `${agent.asked_checks} checks`);
    assert.deepEqual(agent.seen.changes, []);
    const lines = agent.turns.filter(turn => /Checks while it ran/.test(turn.content));
    assert.equal(lines.length, 1);
    assert.match(lines[0].content, /locateStronghold said this[^]*Checks while it ran: 0:00 to 0:0\d carry on\.$/);
    assert.ok(!agent.turns.some(turn => /\(CHECK\)/.test(turn.content)), 'the question is not kept');
    assert.deepEqual([...new Set(checks().map(check => check.kind))], ['carry on']);
    assert.match(checks()[0].status, /Now: iron/);
});

test('a change is handed to the running command once, and the model reads of it in the next check', async () => {
    const heard = [];
    const agent = await play(110, (messages, n) => { heard.push(messages.at(-1).content); return n === 1 ? 'first: iron\nskip: flint' : 'carry on'; });
    assert.equal(agent.seen.worked, 110, 'it was not cut');
    assert.deepEqual(agent.seen.changes, [{ first: 'iron', skip: 'flint' }]);
    assert.match(heard[1], /Your checks so far: 0:00 first: iron, skip: flint \(taken\)/);
    assert.match(heard[0], /Steps: wood, iron, flint\./);
    assert.match(heard[0], /nothing is lost:\nfirst: [^]*cuts it in the middle of its step[^]*Only for danger/);
});

test('a command with a reason takes the place of the job, and is run without asking again', async () => {
    const ran = [];
    const agent = await play(500, () => 'Night falls and I need shelter.' + block(go(5)).replace('ok', ''), { acts: { goTo: () => { ran.push('goTo'); return true; } } });
    assert.ok(agent.seen.worked < 100, `it was ended after ${agent.seen.worked}`);
    assert.deepEqual(agent.ran, ['locateStronghold', 'goTo']);
    assert.equal(agent.asked, 3, 'the job, one check, and what comes after goTo');
    assert.deepEqual([checks()[0].kind, checks()[0].reason], ['command', 'Night falls and I need shelter.']);
    assert.ok(agent.turns.some(turn => /ended for goTo/.test(turn.content)));
});

test('with the real alarm in between, as in a real agent, the checks come and all three answers do their work', async () => {
    const wake = { set: (agent) => { agent.wake = new WakeUp(agent); } };
    let agent = await play(60, () => 'carry on', wake);
    assert.ok(agent.asked_checks >= 1);
    agent = await play(60, () => 'first: iron', wake);
    assert.deepEqual(agent.seen.changes[0], { first: 'iron' });
    agent = await play(500, () => 'Night falls and I need shelter.' + block(go(5)).replace('ok', ''), wake);
    assert.deepEqual(agent.ran, ['locateStronghold', 'goTo']);
    assert.ok(agent.seen.worked < 100);
});

test('a command without a reason is not run', async () => {
    const agent = await play(60, () => block(go(5)).replace('ok\n', ''));
    assert.deepEqual([agent.ran, agent.seen.worked], [['locateStronghold'], 60]);
    assert.equal(checks()[0].against, 'no reason was given');
});

test('an answer that comes after the job is over does no harm, and the normal turn follows', async () => {
    for (const late of ['first: iron', 'Go.' + block(go(5)).replace('ok', '')]) {
        const agent = await play(45, async () => { await sleep(1000); return late; });
        assert.equal(agent.turns.at(-1).content, 'done', 'the next turn came at once');
        assert.equal(checks().length, 0, 'and did not wait for the check');
        await sleep(1000);
        assert.equal(checks()[0].kind, 'too late');
        assert.deepEqual([agent.ran, agent.seen.changes], [['locateStronghold'], []]);
        assert.equal(agent.bot.interrupt_code, false);
        assert.equal(agent.checking, false);
    }
});

test('never two checks at once', async () => {
    let now = 0, most = 0;
    const agent = await play(120, async () => { most = Math.max(most, ++now); await sleep(900); now--; return 'carry on'; });
    assert.equal(most, 1);
    assert.ok(agent.asked_checks >= 1);
});

for (const [what, set] of [
    ['a fight', (agent) => { agent.bot.in_combat = true; }],
    ['an alarm that is being answered', (agent) => { agent.wake = new WakeUp(agent); Object.defineProperty(agent.wake, 'answering', { get: () => true, set() {} }); }],
    ['a blow a moment ago', (agent) => { agent.bot.lastDamageTime = Date.now() + 60000; }],
]) {
    test(`no check during ${what}`, async () => {
        const agent = await play(60, () => 'carry on', { set });
        assert.deepEqual([agent.asked_checks, agent.seen.worked], [0, 60]);
    });
}

test('a check that fails, says nonsense, or a job that fails to say how it stands, changes nothing', async () => {
    for (const [on_check, seen] of [
        [() => { throw new Error('no line'); }, {}],
        [() => 'My brain disconnected, try again.', {}],
        [() => 'carry on', { status: () => { throw new Error('no status'); } }],
    ]) {
        const agent = await play(60, on_check, { seen });
        assert.deepEqual([agent.ran, agent.seen.worked, agent.turns.at(-1).content], [['locateStronghold'], 60, 'done']);
        assert.ok(['failed', 'not understood'].includes(checks()[0].kind), checks()[0].kind);
    }
});

test('with the setting off nothing of it runs', async () => {
    for (const off of [undefined, 0, false, null]) {
        const agent = await play(60, () => 'first: iron', { set: (a) => { a.prompter.profile.check_every = off; a.prompter.promptCheck = () => { throw new Error('asked'); }; } });
        assert.deepEqual([agent.asked_checks, agent.asked, agent.seen.worked, agent.seen.changes], [0, 2, 60, []]);
        assert.equal(logged.filter(line => /CHECK/.test(line)).length, 0);
        assert.equal(agent.checking, undefined);
        assert.equal(watchJob(agent, 'system', { commandName: '!locateStronghold' }), null, 'not even a timer');
        assert.deepEqual(agent.turns.map(turn => turn.content).filter(text => /check/i.test(text)), []);
    }
});

test('no check for a command that is no job, for a player, or without a goal', async () => {
    const agent = await play(1, () => 'carry on', { acts: { locateStronghold: async () => { await sleep(1300); return true; } } });
    assert.equal(agent.asked_checks, 0);
    assert.equal(watchJob(agent, 'bob', { commandName: '!locateStronghold' }), null);
    agent.self_prompter.state = 0;
    assert.equal(watchJob(agent, 'system', { commandName: '!locateStronghold' }), null);
});
