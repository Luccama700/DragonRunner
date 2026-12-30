// (v5, key cut_net) The net under a reflex that waits on the action it cut (src/agent/action_manager.js, stop()): after 500 ms the walk,
// the dig and the keys are let go, the action is left behind, and the reflex goes ahead. What was left behind can not steer the body
// afterwards. The real ActionManager on a stand-in bot. No server and no model.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { Vec3 } from 'vec3';
import '../../src/agent/commands/index.js'; // before the library: the two import each other
import { ActionManager, CUT_NET_MS, cutNetOn } from '../../src/agent/action_manager.js';
import { setSwitches } from '../../src/agent/library/v5_switch.js';

const DEFAULT_ON = cutNetOn(); // "on" in v5, "off" in v481plus: the tests set it themselves
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const said = [];
for (const method of ['log', 'error']) console[method] = () => {};
console.warn = (...words) => { said.push(words.join(' ')); };
after(() => { setTimeout(() => process.exit(process.exitCode ?? 0), 50); });
const unheard = [];
process.on('unhandledRejection', (err) => { unheard.push(String(err?.message ?? err)); });

function makeAgent() {
    const bot = new EventEmitter(), calls = [];
    Object.assign(bot, {
        entity: { position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), onGround: true }, entities: {}, health: 20, food: 20,
        game: { dimension: 'overworld', gameMode: 'survival' }, output: '', interrupt_code: false, targetDigBlock: null, keys: {},
        inventory: { items: () => [], slots: [], emptySlotCount: () => 36 }, time: { timeOfDay: 1 },
        blockAt: (p) => ({ name: p.y < 64 ? 'stone' : 'air', boundingBox: p.y < 64 ? 'block' : 'empty', position: p }),
        stopDigging() { calls.push('stopDigging'); }, collectBlock: { cancelTask() {} }, pvp: { stop() {} },
        pathfinder: { goal: null, isBuilding: () => false, stop() { calls.push('stop'); }, setGoal(goal) { calls.push(`setGoal ${goal}`); this.goal = goal; }, setMovements(mv) { this.movements = mv; }, goto: async (goal) => { calls.push(`goto ${goal}`); } },
        setControlState(key, value) { bot.keys[key] = value; }, clearControlStates() { calls.push('clearControlStates'); bot.keys = {}; },
        dig: async (block) => { calls.push(`dig ${block}`); }, placeBlock: async () => { calls.push('placeBlock'); }, lookAt: async () => { calls.push('lookAt'); }, attack() { calls.push('attack'); },
        chat() {}, nearestEntity: () => null,
    });
    const agent = {
        name: 'unit_test_cut_net', bot, calls, kills: [], prompting: 0, prompts_started: 0, shut_up: true,
        requestInterrupt() { bot.interrupt_code = true; },
        clearBotLogs() { bot.output = ''; bot.interrupt_code = false; },
        cleanKill(message) { agent.kills.push(message); },
        history: { add() {}, save() {} }, openChat() {}, isIdle: () => !agent.actions.executing,
        self_prompter: { isActive: () => false, stopLoop() {} }, prompter: { getInitModes: () => null, last_prompt_time: 0, awaiting_coding: false },
    };
    agent.actions = new ActionManager(agent);
    return agent;
}
/** An action that does not look at the cut for `ms`, and then steers as if nothing had happened. `seen` is filled when it wakes. */
const deaf = (bot, ms, seen) => async () => {
    bot.setControlState('forward', true);
    bot.pathfinder.setGoal('far away');
    await sleep(ms);
    seen.interrupted = bot.interrupt_code;
    bot.pathfinder.setGoal(null); // the tail of a walk of ours: it takes the goal away, and lets the keys go
    bot.clearControlStates();
    bot.setControlState('forward', true);
    bot.pathfinder.setGoal('on with the old walk');
    bot.pathfinder.setMovements('old');
    bot.attack({});
    bot.lookAt('in passing'); // not waited for: refused, and nobody hears of it
    for (const act of ['dig', 'placeBlock', 'lookAt']) seen[act] = await bot[act]('x').then(() => 'done', (err) => err.message);
    seen.goto = await bot.pathfinder.goto('old goal').then(() => 'done', (err) => err.message);
    seen.woke = Date.now();
};

test('the switch: cut_net, and half a second', () => {
    assert.equal(CUT_NET_MS, 500);
    const back = setSwitches({ cut_net: 'off' });
    assert.equal(cutNetOn(), false);
    back();
    assert.equal(cutNetOn(), DEFAULT_ON);
});

test('a reflex goes ahead 500 ms after it cut an action that does not let go: goal, dig and keys are let go, and the action is left behind', { timeout: 20000 }, async () => {
    const back = setSwitches({ cut_net: 'on' });
    try {
        const agent = makeAgent(), { bot, calls } = agent, seen = {};
        said.length = 0;
        const old = agent.actions.runAction('action:tour', deaf(bot, 1500, seen));
        await sleep(50);
        const cut_at = Date.now();
        let began = 0, flag_in_reflex = null;
        const reflex = agent.actions.runAction('mode:self_defense', async () => {
            began = Date.now(); flag_in_reflex = bot.interrupt_code;
            bot.pathfinder.setGoal('away from the skeleton'); bot.setControlState('sprint', true);
            await sleep(1800); // it still runs when the old one wakes
            return true;
        });
        await old; // the manager's part of it ends when it is left behind
        const let_go = Date.now() - cut_at;
        assert.ok(let_go >= CUT_NET_MS - 20 && let_go < CUT_NET_MS + 250, `left behind after ${let_go} ms`);
        await sleep(20);
        assert.ok(began && began - cut_at < CUT_NET_MS + 300, `the reflex began ${began - cut_at} ms after it cut`);
        assert.equal(flag_in_reflex, false, 'the reflex itself is not interrupted');
        assert.deepEqual(calls.slice(1, 4), ['setGoal null', 'stopDigging', 'clearControlStates'], 'the body was let go of before the reflex took it');
        assert.ok(said.some(line => /^CUT NET: action:tour did not let go/.test(line)), said.join('\n'));
        assert.deepEqual(agent.actions.left.map(one => one.label), ['action:tour']);
        // the old action wakes inside the reflex: it reads itself as stopped, and none of its calls reaches the body
        const mark = calls.length;
        await reflex;
        assert.ok(seen.woke, 'it woke and ran to its end');
        assert.equal(seen.interrupted, true);
        assert.deepEqual(calls.slice(mark), [], `the left one steered: ${calls.slice(mark)}`);
        assert.equal(bot.pathfinder.goal, 'away from the skeleton');
        assert.deepEqual(bot.keys, { sprint: true });
        assert.equal(bot.pathfinder.movements, undefined);
        for (const act of ['dig', 'placeBlock', 'lookAt', 'goto']) assert.match(seen[act], /left behind/, act);
        assert.deepEqual(agent.actions.left, [], 'and it is struck off once it has ended');
        assert.deepEqual(agent.kills, []);
        await sleep(20);
        assert.deepEqual(unheard, [], 'a refused call that nobody waited for ends the process');
        // the next action has the body as ever
        await agent.actions.runAction('action:next', async () => { await bot.dig('stone'); bot.pathfinder.setGoal('next'); });
        assert.deepEqual([calls.at(-2), calls.at(-1)], ['dig stone', 'setGoal next']);
    } finally { back(); }
});

test('an action that lets go in time is not left behind, and its own last calls go through', { timeout: 20000 }, async () => {
    const back = setSwitches({ cut_net: 'on' });
    try {
        const agent = makeAgent(), { bot, calls } = agent;
        said.length = 0;
        const old = agent.actions.runAction('action:walk', async () => { while (!bot.interrupt_code) await sleep(20); await sleep(200); bot.pathfinder.setGoal(null); bot.clearControlStates(); });
        await sleep(50);
        const cut_at = Date.now();
        let began = 0;
        await agent.actions.runAction('mode:self_preservation', async () => { began = Date.now(); });
        await old;
        assert.ok(began - cut_at >= 180 && began - cut_at < CUT_NET_MS, `the reflex began ${began - cut_at} ms after the cut`);
        assert.deepEqual(calls, ['setGoal null', 'clearControlStates']);
        assert.equal(said.filter(line => /CUT NET/.test(line)).length, 0);
        assert.deepEqual(agent.actions.left, []);
    } finally { back(); }
});

test('only a reflex has the net: a command that takes over waits for the action as it did', { timeout: 20000 }, async () => {
    const back = setSwitches({ cut_net: 'on' });
    try {
        const agent = makeAgent(), { bot } = agent, seen = {};
        said.length = 0;
        const old = agent.actions.runAction('action:tour', deaf(bot, 1100, seen));
        await sleep(50);
        const cut_at = Date.now();
        let began = 0;
        await agent.actions.runAction('action:goToPosition', async () => { began = Date.now(); });
        await old;
        assert.ok(began - cut_at >= 1000, `the command began ${began - cut_at} ms after it asked`);
        assert.equal(seen.dig, 'done', 'and the old one was not left behind: its calls went through');
        assert.equal(said.filter(line => /CUT NET/.test(line)).length, 0);
    } finally { back(); }
});

test('cut_net "off": a reflex waits for the action as it did', { timeout: 20000 }, async () => {
    const back = setSwitches({ cut_net: 'off' });
    try {
        const agent = makeAgent(), { bot } = agent, seen = {};
        said.length = 0;
        const old = agent.actions.runAction('action:tour', deaf(bot, 1100, seen));
        await sleep(50);
        const cut_at = Date.now();
        let began = 0;
        await agent.actions.runAction('mode:self_defense', async () => { began = Date.now(); });
        await old;
        assert.ok(began - cut_at >= 1000, `the reflex began ${began - cut_at} ms after the cut`);
        assert.equal(seen.dig, 'done');
        assert.equal(said.filter(line => /CUT NET/.test(line)).length, 0);
        assert.deepEqual(agent.actions.left, []);
    } finally { back(); }
});

test('what an action that let go in time left running (a walk not waited for) wakes stopped, with no hand on the body', { timeout: 20000 }, async () => {
    for (const net of ['on', 'off']) {
        const back = setSwitches({ cut_net: net });
        try {
            const agent = makeAgent(), { bot, calls } = agent, seen = {};
            // as untilCut does: it returns at the cut, and what it ran is not waited for
            const old = agent.actions.runAction('action:tour', async () => { deaf(bot, 400, seen)(); while (!bot.interrupt_code) await sleep(20); });
            await sleep(50);
            const reflex = agent.actions.runAction('mode:self_defense', async () => { bot.pathfinder.setGoal('away'); await sleep(600); return bot.interrupt_code; });
            await old;
            const mark = calls.length;
            await reflex;
            assert.deepEqual(agent.actions.left, []);
            if (net === 'on') {
                assert.equal(seen.interrupted, true);
                assert.deepEqual(calls.slice(mark), ['setGoal away']);
                assert.equal(bot.pathfinder.goal, 'away');
                assert.match(seen.dig, /left behind/);
            } else {
                assert.equal(seen.dig, 'done', 'as it was: it has the body again');
                assert.equal(bot.pathfinder.goal, 'on with the old walk');
            }
            // an action that ended uncut keeps what it started
            const kept = {};
            await agent.actions.runAction('action:whole', async () => { deaf(bot, 100, kept)(); });
            await sleep(250);
            assert.equal(kept.dig, 'done');
        } finally { back(); }
    }
});
