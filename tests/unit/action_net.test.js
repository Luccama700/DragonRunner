// The net under every action (src/agent/action_manager.js) and under the round of the modes (src/agent/modes.js):
// a command that waits on something that never comes is given up and left behind, and one mode's look that does not
// come back does not hold up the others. The real ActionManager and ModeController on a stand-in bot, with the
// times of the net made short. No server and no model.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { EventEmitter } from 'events';
import { Vec3 } from 'vec3';
import '../../src/agent/commands/index.js'; // before the library: the two import each other
import { ActionManager, NET } from '../../src/agent/action_manager.js';
import { initModes } from '../../src/agent/modes.js';
import { declareWait } from '../../src/agent/library/progress.js';

const mcData = createRequire(import.meta.url)('minecraft-data')('1.21.6');
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const never = () => new Promise(() => {});
const said = [];
for (const method of ['log', 'error']) console[method] = () => {};
console.warn = (...words) => { said.push(words.join(' ')); };
after(() => { setTimeout(() => process.exit(process.exitCode ?? 0), 50); }); // the watches of the modes never end

function makeAgent() {
    const bot = new EventEmitter();
    Object.assign(bot, {
        entity: { position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), onGround: true }, entities: {}, health: 20, food: 20,
        game: { dimension: 'overworld', gameMode: 'survival' }, output: '', interrupt_code: false, targetDigBlock: null,
        inventory: { items: () => [], slots: [], emptySlotCount: () => 36 }, time: { timeOfDay: 1 },
        blockAt: (p) => ({ name: p.y < 64 ? 'stone' : 'air', boundingBox: p.y < 64 ? 'block' : 'empty', position: p }),
        stopDigging() {}, collectBlock: { cancelTask() {} }, pathfinder: { stop() {}, goal: null, isBuilding: () => false }, pvp: { stop() {} },
        setControlState() {}, clearControlStates() {}, chat() {}, nearestEntity: () => null,
    });
    const agent = {
        name: 'unit_test_net', bot, kills: [], prompting: 0, prompts_started: 0, shut_up: true,
        requestInterrupt() { bot.interrupt_code = true; },
        clearBotLogs() { bot.output = ''; bot.interrupt_code = false; },
        cleanKill(message) { agent.kills.push(message); },
        history: { add() {}, save() {} }, openChat() {},
        isIdle: () => !agent.actions.executing,
        self_prompter: { isActive: () => false, stopLoop() {} },
        prompter: { getInitModes: () => null, last_prompt_time: 0, awaiting_coding: false },
    };
    agent.actions = new ActionManager(agent);
    Object.assign(agent.actions.net, { still: 400, still_by_mobs: 1600, let_go: 150, look: 20 });
    return agent;
}

test('the times of the net', () => {
    assert.equal(NET.still, 60000);
    assert.ok(NET.ceiling > 30, 'longer than the longest a command may ask for');
});

test('a command that waits on what never comes is given up, left behind, and the next one runs', { timeout: 20000 }, async () => {
    const agent = makeAgent(), { bot } = agent;
    said.length = 0;
    const start = Date.now();
    const result = await agent.actions.runAction('action:collectSmelted', async () => { bot.output += 'Opened the furnace.\n'; await never(); });
    const took = Date.now() - start;
    assert.ok(took >= 400 && took < 3000, `it took ${took} ms`);
    assert.equal(agent.actions.executing, false);
    assert.equal(agent.actions.currentActionLabel, '');
    assert.deepEqual(agent.kills, [], 'the process is not ended for it');
    assert.match(result.message, /Opened the furnace\./, 'what it said so far is kept');
    assert.match(result.message, /collectSmelted was GIVEN UP: nothing came of it/);
    assert.match(result.message, /left where it hung/);
    assert.equal(result.timedout, true, 'so that the model reads the output and is asked anew');
    assert.deepEqual(agent.actions.outcome, { ok: false, interrupted: true });
    assert.ok(said.some(line => /^GIVEN UP: action:collectSmelted/.test(line)), said.join('\n'));
    assert.ok(said.some(line => /^LEFT BEHIND: action:collectSmelted/.test(line)), said.join('\n'));
    assert.equal(agent.actions.left.length, 1);
    // and the body is free
    const next = await agent.actions.runAction('action:goTo', async () => { bot.output += 'There.\n'; });
    assert.match(next.message, /There\./);
    assert.equal(next.interrupted, false);
});

test('one that answers the stop is given up without being left behind', { timeout: 20000 }, async () => {
    const agent = makeAgent(), { bot } = agent;
    const result = await agent.actions.runAction('action:stand', async () => { while (!bot.interrupt_code) await sleep(20); });
    assert.match(result.message, /stand was GIVEN UP/);
    assert.doesNotMatch(result.message, /left where it hung/);
    assert.equal(agent.actions.left.length, 0);
});

test('a mode that hangs is given up too', { timeout: 20000 }, async () => {
    const agent = makeAgent();
    const result = await agent.actions.runAction('mode:item_collecting', never);
    assert.match(result.message, /item_collecting was GIVEN UP/);
    assert.equal(agent.actions.executing, false);
});

test('what was left behind and wakes up later finds itself stopped, whatever runs by then', { timeout: 20000 }, async () => {
    const agent = makeAgent(), { bot } = agent;
    let woke = null, wake;
    const hung = new Promise(resolve => { wake = resolve; });
    await agent.actions.runAction('action:old', async () => { await hung; woke = bot.interrupt_code; });
    let inside = null;
    const next = agent.actions.runAction('action:new', async () => { await sleep(100); inside = bot.interrupt_code; });
    await sleep(30);
    wake();
    await next;
    assert.equal(woke, true, 'the old one reads the interrupt as set');
    assert.equal(inside, false, 'the new one does not');
    assert.equal(agent.actions.left.length, 0, 'it has ended, and is no longer counted');
});

test('work is no stall: moving, new lines, things gained, the model at work', { timeout: 20000 }, async () => {
    const ways = {
        moving: (bot, i) => { bot.entity.position = new Vec3(0.5 + i, 64, 0.5); },
        speaking: (bot, i) => { bot.output += `Dug block ${'x'.repeat(i)}.\n`; },
        gaining: (bot, i) => { bot.inventory.slots = [{ name: 'cobblestone', count: i }]; },
    };
    for (const [name, work] of Object.entries(ways)) {
        const agent = makeAgent(), { bot } = agent;
        const result = await agent.actions.runAction('action:work', async () => { for (let i = 1; i <= 12; i++) { work(bot, i * 3); await sleep(100); } });
        assert.doesNotMatch(result.message, /GIVEN UP/, name);
        assert.equal(result.interrupted, false, name);
    }
    const agent = makeAgent();
    agent.prompting = 1; // a program is being written, or the next turn planned
    const result = await agent.actions.runAction('action:newAction', async () => { await sleep(1200); });
    assert.doesNotMatch(result.message, /GIVEN UP/);
});

test('waits that are meant are left alone: one that was declared, a sleep, a fight, mobs about', { timeout: 30000 }, async () => {
    const waits = {
        declared: (bot) => declareWait(bot, 'the stay to be over', 60000),
        asleep: (bot) => { bot.isSleeping = true; },
        fighting: (bot) => { bot.in_duel = true; },
        mobs: (bot) => { bot.entities[7] = { name: 'zombie', type: 'hostile', position: new Vec3(4, 64, 0), metadata: [] }; },
    };
    for (const [name, begin] of Object.entries(waits)) {
        const agent = makeAgent(), { bot } = agent;
        const result = await agent.actions.runAction('action:wait', async () => { begin(bot); await sleep(1200); });
        assert.doesNotMatch(result.message, /GIVEN UP/, name);
        assert.equal(result.interrupted, false, name);
    }
    // with mobs about it is given longer, and not for ever
    const agent = makeAgent(), { bot } = agent;
    const start = Date.now();
    const result = await agent.actions.runAction('action:wait', async () => { waits.mobs(bot); await never(); });
    assert.match(result.message, /GIVEN UP/);
    assert.ok(Date.now() - start >= 1600, `after ${Date.now() - start} ms`);
});

test('a command that names no time has the ceiling of them all', { timeout: 20000 }, async () => {
    const agent = makeAgent(), { bot } = agent;
    agent.actions.net.ceiling = 0.5 / 60; // minutes
    const start = Date.now();
    // busy all the time, so it is no stall, and it ends when it is told to
    const result = await agent.actions.runAction('action:busy', async () => { for (let i = 0; !bot.interrupt_code; i++) { bot.output += `Step ${'x'.repeat(i)}.\n`; await sleep(50); } }, { timeout: -1 });
    assert.ok(Date.now() - start >= 500 && Date.now() - start < 5000, `after ${Date.now() - start} ms`);
    assert.equal(result.timedout, true);
    assert.deepEqual(agent.kills, []);
});

test('a mode whose look does not come back is let go, and the others go on', { timeout: 30000 }, async () => {
    const agent = makeAgent(), { bot } = agent;
    let paths = 0, looks = 0;
    Object.assign(bot, {
        registry: mcData, version: '1.21.6',
        // an animal in sight, and a pathfinder that never answers whether there is a way to it: the look of "hunting" waits on that
        nearestEntity: (match = () => true) => { looks++; const pig = { name: 'pig', type: 'animal', position: new Vec3(3, 64, 0), metadata: [], height: 0.9 }; return match(pig) ? pig : null; },
        look: async () => {}, lookAt: async () => {},
    });
    bot.pathfinder.getPathTo = () => { paths++; return never(); };
    initModes(agent);
    for (const name of Object.keys(bot.modes.getJson())) bot.modes.setOn(name, ['hunting', 'idle_staring'].includes(name));
    bot.modes.look_ms = 300;
    said.length = 0;
    const start = Date.now();
    await bot.modes.update();
    assert.ok(Date.now() - start >= 300 && Date.now() - start < 3000, `the round took ${Date.now() - start} ms`);
    assert.ok(said.some(line => /^LET GO: the mode hunting/.test(line)), said.join('\n'));
    assert.equal(paths, 1);
    // the rounds after it are not held up, the modes after it are looked at, and it is not begun a second time
    const before = looks;
    for (let i = 0; i < 3; i++) {
        const round = Date.now();
        await bot.modes.update();
        assert.ok(Date.now() - round < 200, `a round took ${Date.now() - round} ms`);
    }
    assert.equal(paths, 1, 'the look that hangs is not begun again on top of itself');
    assert.ok(looks > before, 'idle_staring, which comes after it, looked');
});
