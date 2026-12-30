// Several commands in one answer, and the next answer asked for while a command runs (src/agent/tempo.js), with the
// real turn loop of the Agent, ActionManager, SelfPrompter and Prompter on a stand-in bot. No server and no model.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { mkdtempSync } from 'fs';
import os from 'os';
import path from 'path';
import { Vec3 } from 'vec3';

process.chdir(mkdtempSync(path.join(os.tmpdir(), 'mindcraft-tempo-')));

const { setSettings } = await import('../../src/agent/settings.js');
const { parseCommandBlock, getCommand, getCommandDocs } = await import('../../src/agent/commands/index.js');
const { Agent } = await import('../../src/agent/agent.js');
const { ActionManager } = await import('../../src/agent/action_manager.js');
const { SelfPrompter } = await import('../../src/agent/self_prompter.js');
const { Prompter } = await import('../../src/models/prompter.js');
const { serverProxy } = await import('../../src/agent/mindserver_proxy.js');
const { useVersion } = await import('../../src/utils/mcdata.js');
const { default: defaults } = await import('../../settings.js');

useVersion('1.21.6');
const goTo = getCommand('goTo').perform; // the real one, before a stand-in takes its place
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
for (const method of ['log', 'warn', 'error']) console[method] = () => {};
after(() => setTimeout(() => process.exit(process.exitCode ?? 0), 50));

const block = (json) => 'ok\n```command\n' + JSON.stringify(json) + '\n```';
const craft = (recipe_name) => ({ name: 'craftRecipe', params: { recipe_name } });
const go = (x) => ({ name: 'goTo', params: { target: { block_loc: [x, 64, 0] } } });

/**
 * An agent whose commands are stood in for by `acts`, by name: each gets the bot, takes the time it takes, and
 * returns false when it did not work. `answer` is the model: it gets the messages and how often it was asked.
 */
function makeAgent(acts, answer) {
    setSettings({ ...defaults, chat_ingame: false, max_messages: 100 });
    const agent = Object.create(Agent.prototype);
    Object.assign(agent, { name: 'unit_test_tempo', bot_messages: [], bot_interrupts: [], prompting: 0, prompts_started: 0, prompts_finished: 0,
        timers: [], blocked_actions: [], turns: [], ran: [], shown: [], asked: 0 });
    agent.bot = Object.assign(new EventEmitter(), { output: '', interrupt_code: false, health: 20, oxygenLevel: 20,
        entity: { position: new Vec3(0, 64, 0) }, entities: {}, world: { raycast: () => null }, stopDigging() {}, collectBlock: { cancelTask() {} },
        pathfinder: { stop() {} }, pvp: { stop() {} }, modes: { flushBehaviorLog: () => '', unPauseAll() {} } });
    agent.cleanKill = (why) => { throw new Error('killed: ' + why); };
    agent.actions = new ActionManager(agent);
    agent.self_prompter = new SelfPrompter(agent);
    agent.history = {
        add: async (name, content) => { agent.turns.push({ role: name === 'system' ? 'system' : 'assistant', content }); },
        save() {}, getHistory: () => agent.turns.map(turn => ({ ...turn })),
    };
    agent.openChat = async (message, command) => { agent.shown.push(command); };
    agent.prompter = Object.assign(Object.create(Prompter.prototype), { agent, cooldown: 0, last_prompt_time: 0, profile: { conversing: 'x' },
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
/** Waits like a skill does: until the time is over, or the action is interrupted. */
const busy = async (bot, ms) => { const began = Date.now(); while (Date.now() - began < ms && !bot.interrupt_code) await sleep(10); };
const zombie = (x) => ({ id: 7, name: 'zombie', type: 'hostile', height: 1.95, position: new Vec3(x, 64, 0), metadata: [] });

test('a block with a list holds its commands in order, checked before any runs', () => {
    const command = parseCommandBlock(block([craft('stick'), { name: 'stats' }, go(5)]));
    assert.equal(command.commandName, '!craftRecipe');
    assert.deepEqual(command.next.map(step => step.commandName), ['!stats', '!goTo']);
    assert.equal(parseCommandBlock(block([craft('stick')])).next, undefined);
    assert.equal(parseCommandBlock(block(craft('stick'))).next, undefined);

    assert.match(parseCommandBlock(block([craft('stick'), craft('nonsense')])).error, /Command 2 of 2: Invalid item type: nonsense\. None was run/);
    assert.match(parseCommandBlock(block([{ name: 'stats' }, { name: 'restart' }])).error, /only be used by a player/);
    assert.match(parseCommandBlock(block([])).error, /or a list/);
    assert.match(parseCommandBlock(block(Array(9).fill({ name: 'stats' }))).error, /9 commands, and 8 is the most/);
    const code = { name: 'newAction', params: { prompt: 'dig' } };
    const early = parseCommandBlock(block([craft('stick'), code, { name: 'stats' }]));
    assert.deepEqual([early.commandName, ...early.next.map(step => step.commandName)], ['!craftRecipe', '!newAction'], 'a list ends with its program');
    assert.equal(early.next[0].dropped[0].commandName, '!stats');
    assert.equal(parseCommandBlock(block([{ name: 'stats' }, code])).next[0].commandName, '!newAction');
    assert.match(getCommandDocs({ blocked_actions: [] }), /up to 8 commands in that block as a list/);
});

test('the commands of a list run in order from one answer, and each reports', async () => {
    const agent = makeAgent({ craftRecipe: () => true, equip: () => true },
        (messages, n) => n === 1 ? block([craft('oak_planks'), craft('stick'), { name: 'equip', params: { item_name: 'stick' } }]) : 'done');
    await agent.handleMessage('system', 'go on');
    assert.deepEqual(agent.ran, ['craftRecipe', 'craftRecipe', 'equip']);
    assert.equal(agent.asked, 2);
    assert.equal(agent.shown.filter(text => text).length, 3, 'each is shown in chat as it starts');
    const reports = agent.turns.filter(turn => /^\(\d of 3/.test(turn.content)).map(turn => turn.content.split(')')[0]);
    assert.deepEqual(reports, ['(1 of 3, craftRecipe', '(2 of 3, craftRecipe', '(3 of 3, equip']);
});

test('one command alone reports as it always has', async () => {
    const agent = makeAgent({ equip: () => true }, (messages, n) => n === 1 ? block({ name: 'equip', params: { item_name: 'stick' } }) : 'done');
    await agent.handleMessage('system', 'go on');
    assert.equal(agent.last(), 'Action output:\nequip said this.\n');
});

// what ends a list: the first command does this, and the second must not run
const ENDS = {
    'it fails': [() => false, /it did not work/],
    'it throws': [() => { throw new Error('no table'); }, /it did not work/],
    'it is interrupted': [async (bot) => { setTimeout(() => { bot.interrupt_code = true; }, 20); await busy(bot, 2000); }, /it was interrupted/],
    'the bot is hurt': [(bot) => { bot.health = 14; }, /your health fell from 20 to 14/],
    'air is short': [(bot) => { bot.oxygenLevel = 5; }, /short of air \(5 of 20\)/],
    'an enemy turns up': [(bot) => { bot.entities[7] = zombie(6); }, /a zombie is 6 blocks away/],
    'the bot died and is back at full health': [(bot) => { bot.emit('death'); }, /you died/],
};
for (const [when, [act, reason]] of Object.entries(ENDS)) {
    test(`a list ends there when ${when}, and the model is told what was not run`, async () => {
        const agent = makeAgent({ craftRecipe: act, collectBlocks: () => true },
            (messages, n) => n === 1 ? block([craft('stick'), { name: 'collectBlocks', params: { type: 'oak_log', num: 3 } }]) : 'done');
        await agent.handleMessage('system', 'go on');
        assert.deepEqual(agent.ran, ['craftRecipe']);
        assert.match(agent.last(), reason);
        assert.match(agent.last(), /Not run: collectBlocks type="oak_log" num=3\./);
        assert.doesNotMatch(agent.last(), /Done\./);
        // one that was interrupted ends the turn, as it does alone: whoever said stop is not to see it go on
        assert.equal(agent.asked, when === 'it is interrupted' ? 1 : 2);
    });
}

// (r4) the net of action_manager.js, through the whole turn: collectSmelted hung so for five minutes, and nobody was asked
test('a command that waits on what never comes is given up, the rest of its list is not run, and the model is asked anew', { timeout: 20000 }, async () => {
    const agent = makeAgent({ craftRecipe: () => new Promise(() => {}), equip: () => true },
        (messages, n) => n === 1 ? block([craft('stick'), { name: 'equip', params: { item_name: 'stick' } }]) : 'done');
    Object.assign(agent.actions.net, { still: 300, let_go: 100, look: 20 });
    await agent.handleMessage('system', 'go on');
    assert.deepEqual(agent.ran, ['craftRecipe']);
    assert.equal(agent.asked, 2, 'the model has the word again');
    const told = agent.turns.filter(turn => turn.role === 'system').map(turn => turn.content).join('\n');
    assert.match(told, /craftRecipe was GIVEN UP: nothing came of it/);
    assert.match(told, /Not run: equip/);
    assert.equal(agent.actions.executing, false);
});

test('the last command of a list is not said to be done when it was interrupted', async () => {
    const agent = makeAgent({ craftRecipe: () => true, collectBlocks: ENDS['it is interrupted'][0] }, () => block([craft('stick'), { name: 'collectBlocks', params: { type: 'oak_log' } }]));
    await agent.handleMessage('system', 'go on');
    assert.equal(agent.last(), '(2 of 2, collectBlocks) Cut short.');
});

test('an enemy that came while the model was thinking ends a list after its first command', async () => {
    const agent = makeAgent({ craftRecipe: () => true }, (messages, n) => {
        if (n > 1) return 'done';
        agent.bot.entities[7] = zombie(6);
        return block([craft('stick'), craft('stick')]);
    });
    await agent.handleMessage('system', 'go on');
    assert.equal(agent.ran.length, 1);
    assert.match(agent.last(), /a zombie is 6 blocks away/);
});

for (const [what, healths, ran] of [
    ['health won back counts when it is lost again', [10, 18, 13, 13], 3],
    ['at low health any loss counts', [6, 5, 5, 5], 2],
    ['a scratch does not count', [20, 18, 18, 18], 4],
]) {
    test(`a list and the health: ${what}`, async () => {
        let at = 0;
        const agent = makeAgent({ craftRecipe: (bot) => { bot.health = healths[at++]; } }, (messages, n) => n === 1 ? block(Array(4).fill(craft('stick'))) : 'done');
        agent.bot.health = healths[0];
        await agent.handleMessage('system', 'go on');
        assert.equal(agent.ran.length, ran);
    });
}

test('a list does not cut in on a reflex that has begun between two commands', async () => {
    let reflex;
    const agent = makeAgent({ craftRecipe: () => { setTimeout(() => { reflex = agent.actions.runAction('mode:self_preservation', () => busy(agent.bot, 300)); }, 20); return true; } },
        (messages, n) => n === 1 ? block([craft('stick'), craft('stick')]) : 'done');
    await agent.handleMessage('system', 'go on');
    await reflex;
    assert.equal(agent.ran.length, 1);
    assert.match(agent.last(), /your self_preservation reflex is acting/);
});

test('goTo says that it did not work when what it was sent to is not there', async () => {
    const agent = makeAgent({}, () => '');
    await goTo(agent, { entity_id: 4312 }, 3, 64);
    assert.deepEqual(agent.actions.outcome, { ok: false, interrupted: false });
});

test('a list of quick commands is not enough chat for the server to kick the bot', async () => {
    const agent = makeAgent({ equip: () => true }, (messages, n) => n <= 3 ? block(Array(8).fill({ name: 'equip', params: { item_name: 'stick' } })) : 'done');
    delete agent.openChat; // the real one
    serverProxy.socket = { emit() {} };
    setSettings({ ...defaults, max_messages: 100 });
    // as the server counts: 20 a line, one off each tick, and out at 200
    let load = 0, at = Date.now(), worst = 0, lines = 0;
    agent.bot.chat = () => { load = Math.max(0, load - (Date.now() - at) / 50) + 20; at = Date.now(); worst = Math.max(worst, load); lines++; };
    await agent.handleMessage('system', 'go on');
    assert.equal(agent.ran.length, 24);
    assert.ok(lines >= 5 && worst < 200, `${lines} lines, ${worst} of 200`);
});

const wood = { name: 'collectBlocks', params: { type: 'oak_log' } };
const appears = (bot) => { bot.entities[7] = zombie(6); };
for (const [which, setUp, act, second] of [
    ['was there already', (bot) => appears(bot), () => true, wood],
    ['is behind a wall', (bot) => { bot.world.raycast = () => ({ name: 'stone' }); }, appears, wood],
    ['is far off', () => {}, (bot) => { bot.entities[7] = zombie(12); }, wood],
    ['is what the next command is for', () => {}, appears, { name: 'attack', params: { target: { entity_type: 'zombie' } } }],
]) {
    test(`an enemy that ${which} does not end a list`, async () => {
        const agent = makeAgent({ craftRecipe: act, collectBlocks: () => true, attack: () => true }, (messages, n) => n === 1 ? block([craft('stick'), second]) : 'done');
        setUp(agent.bot);
        await agent.handleMessage('system', 'go on');
        assert.deepEqual(agent.ran, ['craftRecipe', second.name]);
    });
}

test('each command of a list goes through the agent\'s wake-up, when it has one', async () => {
    const agent = makeAgent({ craftRecipe: () => true, equip: () => true }, (messages, n) => n === 1 ? block([craft('stick'), { name: 'equip', params: { item_name: 'stick' } }]) : 'done');
    const through = [];
    agent.wake = { tell: () => '', run: async (name, run) => { through.push(name); return 'woken: ' + await run(); } };
    await agent.handleMessage('system', 'go on');
    assert.deepEqual(through, ['!craftRecipe', '!equip']);
    assert.match(agent.last(), /woken: Action output:\nequip said this/);
});

test('eight commands that take no time are not taken for a loop gone wild', async () => {
    const agent = makeAgent({ equip: () => true }, (messages, n) => n === 1 ? block(Array(8).fill({ name: 'equip', params: { item_name: 'stick' } })) : 'done');
    await agent.handleMessage('system', 'go on');
    assert.equal(agent.ran.length, 8);
});

const planning = (messages) => /PLANNING AHEAD/.test(messages.at(-1).content);

test('with a goal on, the next answer is asked for while a walk still runs, and used at once', async () => {
    let asked_during = null, ended = 0, next_at = 0;
    const agent = makeAgent({
        goTo: async (bot) => { await busy(bot, 2500); ended = Date.now(); return true; },
        craftRecipe: () => { next_at = Date.now(); return true; },
    }, async (messages, n) => {
        if (n === 1) return block(go(5));
        if (n === 2) { asked_during = !agent.isIdle() && planning(messages); await sleep(800); return block(craft('stick')); }
        return 'done';
    });
    agent.self_prompter.state = 1;
    await agent.handleMessage('system', 'go on', -1);
    assert.deepEqual(agent.ran, ['goTo', 'craftRecipe']);
    assert.equal(asked_during, true);
    assert.ok(next_at - ended < 200, `the body stood still for ${next_at - ended} ms`);
    assert.ok(!agent.turns.some(turn => /PLANNING AHEAD/.test(turn.content)), 'the question is not kept in the history');
});

const stick = { name: 'equip', params: { item_name: 'stick' } };
for (const [what, tail, plans] of [
    ['looks that every prompt shows', [{ name: 'stats' }, { name: 'inventory' }], true],
    ['quick steps that are sure to work', [stick, { name: 'inventory' }], true],
    ['a look further than the prompt shows', [{ name: 'entities', params: { range: 64 } }], false],
    ['a search', [{ name: 'locate', params: { target: { block_type: 'stone' } } }], false],
    ['work that can go wrong', [craft('stick')], false],
]) {
    test(`with ${what} left after a walk the next answer is ${plans ? '' : 'not '}asked for ahead`, async () => {
        const agent = makeAgent({ goTo: async (bot) => { await busy(bot, 1800); return true; }, equip: () => true, craftRecipe: () => true },
            (messages, n) => n === 1 ? block([go(5), ...tail]) : planning(messages) ? block(craft('oak_planks')) : 'done');
        for (const name of ['stats', 'inventory', 'entities', 'locate']) getCommand(name).perform = () => 'seen'; // these need a world
        agent.self_prompter.state = 1;
        let asked = false;
        const send = agent.prompter.chat_model.sendRequest;
        agent.prompter.chat_model.sendRequest = async (messages) => { asked ||= planning(messages); return await send(messages); };
        await agent.handleMessage('system', 'go on', -1);
        assert.equal(asked, plans);
        if (plans) assert.equal(agent.ran.at(-1), 'craftRecipe', 'and the answer is used');
        const reports = agent.turns.filter(turn => /^\(\d of \d/.test(turn.content));
        assert.equal(reports.length, 1 + tail.length, 'the rest of the list still runs');
    });
}

test('an answer planned ahead is dropped when a quick step after the walk fails', async () => {
    const agent = makeAgent({ goTo: async (bot) => { await busy(bot, 1800); return true; }, equip: () => false, craftRecipe: () => true },
        (messages, n) => n === 1 ? block([go(5), stick]) : planning(messages) ? block(craft('stick')) : 'done');
    agent.self_prompter.state = 1;
    await agent.handleMessage('system', 'go on', -1);
    assert.deepEqual(agent.ran, ['goTo', 'equip']);
});

test('a step marked optional may fail, but not be interrupted, and the model hears of it', async () => {
    const first = { ...craft('stick'), optional: true };
    const agent = makeAgent({ craftRecipe: () => false, equip: () => true }, (messages, n) => n === 1 ? block([first, stick]) : 'done');
    await agent.handleMessage('system', 'go on');
    assert.deepEqual(agent.ran, ['craftRecipe', 'equip']);
    assert.ok(agent.turns.some(turn => /^\(1 of 2, craftRecipe\)[^]*It did not work\. Going on/.test(turn.content)));
    const cut = makeAgent({ craftRecipe: ENDS['it is interrupted'][0], equip: () => true }, (messages, n) => n === 1 ? block([first, stick]) : 'done');
    await cut.handleMessage('system', 'go on');
    assert.deepEqual(cut.ran, ['craftRecipe']);
    assert.match(getCommandDocs({ blocked_actions: [] }), /"optional": true/);
});

test('looks left at the end of a list are taken when a step fails, and nothing else is', async () => {
    getCommand('locate').perform = getCommand('entities').perform = () => 'seen';
    const looks = [{ name: 'locate', params: { target: { block_type: 'stone' } } }, { name: 'entities', params: { range: 64 } }];
    const agent = makeAgent({ craftRecipe: () => false, equip: () => true }, (messages, n) => n === 1 ? block([craft('stick'), ...looks]) : 'done');
    await agent.handleMessage('system', 'go on');
    assert.match(agent.last(), /^\(3 of 3, entities\) seen/);
    const work = makeAgent({ craftRecipe: () => false, equip: () => true }, (messages, n) => n === 1 ? block([craft('stick'), looks[0], stick]) : 'done');
    await work.handleMessage('system', 'go on');
    assert.deepEqual(work.ran, ['craftRecipe']);
});

// The first command of a list started while the rest is still being written. slow(): a model that streams its answer
// in pieces, 20 ms a piece
const slowly = (agent) => {
    const send = agent.prompter.chat_model.sendRequest;
    agent.prompter.chat_model = { streams: true, sendRequest: async (messages, prompt, on_text) => {
        const text = await send(messages);
        for (let at = 0; on_text && at < text.length; at += 10) { await sleep(20); on_text(text.substring(0, at + 10)); }
        return text;
    } };
    agent.self_prompter.state = 1;
    return agent;
};

test('the first command of a list starts while the rest is still being written, and is run once', async () => {
    const at = {};
    const agent = slowly(makeAgent({ goTo: async (bot) => { at.start = Date.now(); await busy(bot, 100); at.end = Date.now(); return true; }, craftRecipe: () => { at.next = Date.now(); return true; } },
        (messages, n) => n === 1 ? block([go(5), craft('stick'), craft('stick'), craft('stick'), craft('stick')]) : 'done'));
    await agent.handleMessage('system', 'go on', -1);
    assert.deepEqual(agent.ran, ['goTo', ...Array(4).fill('craftRecipe')]);
    assert.ok(at.next - at.start > 400, `it began only ${at.next - at.start} ms before the next`);
    const said = agent.turns.findIndex(turn => turn.role === 'assistant'), first = agent.turns.findIndex(turn => /^\(1 of 5, goTo\) Action output/.test(turn.content));
    assert.ok(said >= 0 && first === said + 1, 'its result comes after the answer it is of');
    assert.equal(agent.shown.filter(text => /goTo/.test(text)).length, 1);
});

test('a command that starts early is told what comes after it as soon as that is known', async () => {
    let early, late;
    const agent = slowly(makeAgent({ goTo: async (bot) => { early = bot.coming_steps; await busy(bot, 900); late = bot.coming_steps; return true; }, craftRecipe: () => true },
        (messages, n) => n === 1 ? block([go(5), craft('stick'), craft('stick')]) : 'done'));
    await agent.handleMessage('system', 'go on', -1);
    assert.equal(early, null, 'not known while the rest is being written');
    assert.deepEqual(late.map(step => step.commandName), ['!craftRecipe', '!craftRecipe']);
});

for (const [what, list, starts] of [
    ['a program', [{ name: 'newAction', params: { prompt: 'dig' } }], 0],
    ['a command alone', [go(5)], 1],
    ['a quick one', [stick, go(5)], 2],
]) {
    test(`no head start for ${what}`, async () => {
        let early = false, whole = false;
        const act = () => { early ||= !whole; return true; };
        const agent = slowly(makeAgent({ goTo: act, equip: act, newAction: act }, (messages, n) => n === 1 ? block(list) : 'done'));
        const send = agent.prompter.chat_model.sendRequest;
        agent.prompter.chat_model.sendRequest = async (...args) => { const text = await send(...args); whole = true; return text; };
        await agent.handleMessage('system', 'go on', -1);
        assert.equal(early, false);
        assert.equal(agent.ran.length, Math.max(1, starts));
    });
}

test('an answer that goes wrong after its first command was started: the model hears that this one was run', async () => {
    const agent = slowly(makeAgent({ goTo: () => true, craftRecipe: () => true }, (messages, n) => n === 1 ? block([go(5), craft('nonsense')]) : 'done'));
    await agent.handleMessage('system', 'go on', -1);
    assert.deepEqual(agent.ran, ['goTo']);
    assert.match(agent.last(), /Invalid item type: nonsense\. Only its first command was run.*goTo.*goTo said this/s);
    assert.equal(agent.asked, 2);
});

test('no head start for a body that died while the answer was written, or with the setting off', async () => {
    const list = block([go(5), craft('stick')]);
    const died = slowly(makeAgent({ goTo: () => true, craftRecipe: () => true }, (messages, n) => { if (n > 1) return 'done'; died.bank.data.deaths.push({}); return list; }));
    died.bank = { data: { deaths: [] }, settled: async () => {} };
    await died.handleMessage('system', 'go on', -1);
    assert.deepEqual(died.ran, []);
    assert.match(died.turns.filter(turn => turn.role === 'system').at(-1).content, /did NOT run: you died/);
    let heard = false;
    const off = slowly(makeAgent({ goTo: () => true, craftRecipe: () => true }, (messages, n) => n === 1 ? list : 'done'));
    setSettings({ ...defaults, chat_ingame: false, start_early: false });
    const send = off.prompter.chat_model.sendRequest;
    off.prompter.chat_model.sendRequest = async (messages, prompt, on_text) => { heard ||= !!on_text; return await send(messages, prompt, on_text); };
    await off.handleMessage('system', 'go on', -1);
    assert.equal(heard, false);
    assert.deepEqual(off.ran, ['goTo', 'craftRecipe']);
});

test('a command that was cut while the rest was still being written ends the list', async () => {
    const agent = slowly(makeAgent({ goTo: async (bot) => { setTimeout(() => { bot.interrupt_code = true; }, 20); await busy(bot, 2000); }, craftRecipe: () => true },
        (messages, n) => n === 1 ? block([go(5), craft('stick')]) : 'done'));
    await agent.handleMessage('system', 'go on', -1);
    assert.deepEqual(agent.ran, ['goTo']);
    assert.match(agent.last(), /Not run: craftRecipe/);
});

for (const [when, act] of Object.entries({
    'the walk fails': async (bot) => { await busy(bot, 2000); return false; },
    'the bot is hurt on the way': async (bot) => { await busy(bot, 2000); bot.health = 10; return true; },
    'the bot dies while the answer is still being written': async (bot) => { await busy(bot, 2000); bot.emit('death'); return true; },
})) {
    test(`an answer planned ahead is dropped when ${when}, and the model is asked with the result`, async () => {
        const agent = makeAgent({ goTo: act, craftRecipe: () => true, equip: () => true }, async (messages, n) => {
            if (n === 1) return block(go(5));
            if (planning(messages)) return block(craft('stick'));
            return messages.at(-1).content.includes('goTo said this') && !agent.ran.includes('equip') ? block({ name: 'equip', params: { item_name: 'stick' } }) : 'done';
        });
        agent.self_prompter.state = 1;
        await agent.handleMessage('system', 'go on', -1);
        assert.deepEqual(agent.ran, ['goTo', 'equip']);
    });
}

test('nothing is planned ahead without a goal, with a cooldown, or when it is turned off', async () => {
    for (const change of [() => {}, (agent) => { agent.self_prompter.state = 1; agent.prompter.cooldown = 1; },
        (agent) => { agent.self_prompter.state = 1; setSettings({ ...defaults, chat_ingame: false, plan_ahead: false }); }]) {
        let planned = false;
        const agent = makeAgent({ goTo: async (bot) => { await busy(bot, 1500); return true; } }, (messages, n) => { planned ||= planning(messages); return n === 1 ? block(go(5)) : 'done'; });
        change(agent);
        await agent.handleMessage('system', 'go on', -1);
        assert.equal(planned, false);
    }
});

test('nothing is planned ahead for a player who gets one answer', async () => {
    const agent = makeAgent({ goTo: async (bot) => { await busy(bot, 1500); return true; } }, () => block(go(5)));
    agent.self_prompter.state = 1;
    await agent.handleMessage('a_player', 'come here');
    assert.equal(agent.asked, 1);
});

test('an answer planned ahead is dropped when the goal has been ended', async () => {
    const agent = makeAgent({ goTo: async (bot) => { await busy(bot, 1500); return true; }, craftRecipe: () => true }, (messages, n) => {
        if (n === 1) return block(go(5));
        if (!planning(messages)) return 'done';
        agent.self_prompter.state = 0;
        return block(craft('stick'));
    });
    agent.self_prompter.state = 1;
    await agent.handleMessage('system', 'go on', -1);
    assert.deepEqual(agent.ran, ['goTo']);
});

test('an interruption after an action ran out of time is an interruption again', async () => {
    const agent = makeAgent({}, () => '');
    const run = (timeout) => agent.actions.runAction('action:x', () => busy(agent.bot, 1500), { timeout });
    assert.equal((await run(0.002)).timedout, true);
    const second = run(-1);
    await sleep(50);
    const began = Date.now();
    await agent.actions.stop();
    assert.ok(Date.now() - began < 60, 'stop() returns as soon as the action has ended');
    const res = await second;
    assert.deepEqual([res.interrupted, res.timedout], [true, false]);
});
