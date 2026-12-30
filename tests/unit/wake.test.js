// When the model gets a turn because its body is in danger (src/agent/wake.js). First the rules alone, then the real
// Agent, ActionManager, ModeController, SelfPrompter and Coder on a stand-in bot, with a scripted model. No server.
// The agent tests share one agent and run one after another, since the modes are one set per process.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { mkdtempSync } from 'fs';
import os from 'os';
import path from 'path';
import { Vec3 } from 'vec3';

// the coder writes the code it runs under ./bots
process.chdir(mkdtempSync(path.join(os.tmpdir(), 'mindcraft-wake-')));
if (!globalThis.assert) globalThis.assert = (ok, message) => { if (!ok) throw new Error(message); };

const { Agent } = await import('../../src/agent/agent.js');
const { ActionManager } = await import('../../src/agent/action_manager.js');
const { initModes } = await import('../../src/agent/modes.js');
const { SelfPrompter } = await import('../../src/agent/self_prompter.js');
const { Coder } = await import('../../src/agent/coder.js');
const { commandBlock } = await import('../../src/agent/commands/index.js');
const { default: settings } = await import('../../src/agent/settings.js');
const { DangerSense, inventoryChange, endWaitsWhenInterrupted, shelterBroken } = await import('../../src/agent/wake.js').catch(() => ({}));

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const print = console.log;
for (const method of ['log', 'warn', 'error']) console[method] = () => {};

// ---- the rules ----

const body = (changes = {}) => ({ health: 20, air: 20, head_wet: false, label: 'action:smeltItem', fighting: false, creepers: [], group: [], ...changes });
/** Looks once and tells the model of everything found, like a wake does. Returns the kinds. */
const wake = (sense, now, changes) => {
    const news = sense.look(now, body(changes));
    sense.told(now, news);
    return news.map(danger => danger.kind);
};

test('a scratch wakes nobody, and the second hit of a zombie does', () => {
    const sense = new DangerSense();
    sense.hit(1000, 3, 'zombie');
    assert.deepEqual(wake(sense, 1100, { health: 17 }), []);
    sense.hit(2000, 3, 'zombie');
    const news = sense.look(2100, body({ health: 14 }));
    assert.equal(news.length, 1);
    assert.match(news[0].text, /hit for 6 health in the last 10 s by zombie/);
});

test('low health does not stop the fight with the dragon or the crystals, which see to it themselves, and is told right after', async () => {
    const { getCommand } = await import('../../src/agent/commands/index.js');
    for (const name of ['fightDragon', 'destroyCrystals']) {
        assert.ok(getCommand('!' + name), `!${name} is a command`); // its label is made of that name
        const sense = new DangerSense(), label = 'action:' + name;
        for (const health of [10, 6, 4, 1]) assert.deepEqual(wake(sense, 1000, { label, health }), [], `${name} at ${health}`);
        assert.deepEqual(wake(sense, 1100, { label, health: 5, head_wet: true, air: 2 }), ['air'], 'the air is news all the same');
        assert.deepEqual(wake(sense, 1200, { label: '', health: 5 }), ['low'], 'the command is over');
    }
    for (const label of ['action:attack', 'action:bombDragon', 'action:nether', 'action:newAction'])
        assert.deepEqual(wake(new DangerSense(), 1000, { label, health: 6 }), ['low'], `${label} as before`);
});

test('small hits far apart are scratches however many there are', () => {
    const sense = new DangerSense();
    for (let now = 0; now < 120000; now += 6000) {
        sense.hit(now, 1, 'zombie');
        assert.deepEqual(wake(sense, now + 100, { health: 18 }), []);
    }
});

test('a beating that goes on is told once in twenty seconds, not at each hit', () => {
    const sense = new DangerSense();
    let wakes = 0;
    for (let now = 0; now < 60000; now += 500) {
        sense.hit(now, 1, 'zombified_piglin');
        wakes += wake(sense, now, { health: 19 }).length;
    }
    assert.ok(wakes >= 2 && wakes <= 3, `${wakes} wakes in a minute`);
});

test('health falling under a level counts once, until it has come back', () => {
    const sense = new DangerSense();
    assert.deepEqual(wake(sense, 0, { health: 11 }), []);
    assert.deepEqual(wake(sense, 1000, { health: 10 }), ['low']);
    for (const health of [9, 10, 11, 10, 7]) assert.deepEqual(wake(sense, 2000, { health }), [], `at ${health}`);
    assert.equal(sense.look(3000, body({ health: 5 }))[0].critical, true);
    assert.deepEqual(wake(sense, 3000, { health: 5 }), ['low']);
    assert.deepEqual(wake(sense, 4000, { health: 3 }), []);
    assert.deepEqual(wake(sense, 5000, { health: 15 }), []);
    assert.deepEqual(wake(sense, 6000, { health: 9 }), ['low']);
    // from full to nearly dead at once is one danger, not two
    const other = new DangerSense();
    assert.deepEqual(wake(other, 0, { health: 4 }), ['low']);
    assert.deepEqual(wake(other, 1000, { health: 8 }), []);
});

test('an attack is broken off only when it is being lost', () => {
    const sense = new DangerSense();
    for (let i = 0; i < 5; i++) sense.hit(i * 100, 2, 'zombie');
    const mobs = [1, 2, 3].map(distance => ({ name: 'zombie', distance }));
    assert.deepEqual(wake(sense, 600, { label: 'action:attack', health: 10, group: mobs }), []);
    assert.deepEqual(wake(sense, 700, { label: 'action:attack', health: 6, group: mobs }), ['low']);
});

test('a program takes more hits than a command before it is stopped', () => {
    const sense = new DangerSense();
    sense.hit(0, 5, 'blaze');
    assert.deepEqual(sense.look(100, body({ label: 'action:newAction', health: 15 })), []);
    assert.equal(sense.look(100, body({ label: 'action:collectBlocks', health: 15 })).length, 1);
    sense.hit(200, 2, 'blaze');
    assert.equal(sense.look(300, body({ label: 'action:newAction', health: 13 })).length, 0, 'it has a limit of its own');
    assert.equal(sense.look(300, body({ label: 'action:newAction', health: 12 })).length, 1);
    sense.hit(400, 3, 'blaze');
    assert.equal(sense.look(500, body({ label: 'action:newAction', health: 14 })).length, 1, 'half its health in ten seconds');
});

test('a creeper is news once, when it is near', () => {
    const sense = new DangerSense();
    assert.deepEqual(wake(sense, 0, { creepers: [{ id: 7, distance: 6.5, lit: false }] }), []);
    assert.deepEqual(wake(sense, 500, { creepers: [{ id: 7, distance: 4.8, lit: false }] }), ['creeper']);
    assert.deepEqual(wake(sense, 9000, { creepers: [{ id: 7, distance: 3, lit: false }] }), []);
    assert.deepEqual(wake(sense, 9500, { creepers: [{ id: 8, distance: 4, lit: false }] }), ['creeper']);
    assert.deepEqual(wake(sense, 9900, { creepers: [{ id: 9, distance: 6.5, lit: true }] }), ['creeper']);
});

test('a group is news when it comes, and again when it is gone and comes back', () => {
    const sense = new DangerSense();
    const mobs = (count) => Array.from({ length: count }, (_, i) => ({ name: 'zombified_piglin', distance: 3 + i / 2 }));
    assert.deepEqual(wake(sense, 0, { group: mobs(2) }), []);
    assert.match(sense.look(500, body({ group: mobs(4) }))[0].text, /4 zombified_piglin, the nearest 3 blocks/);
    assert.deepEqual(wake(sense, 500, { group: mobs(4) }), ['group']);
    assert.deepEqual(wake(sense, 9000, { group: mobs(5) }), []);
    for (let now = 9500; now < 30000; now += 300) assert.deepEqual(wake(sense, now, { group: mobs(1) }), []);
    assert.deepEqual(wake(sense, 30000, { group: mobs(3) }), ['group']);
});

test('a group that moves in and out of sight is one group, and so is one that stays', () => {
    const blazes = (count) => Array.from({ length: count }, () => ({ name: 'blaze', distance: 5 }));
    for (const counts of [[3, 1], [3, 0, 0, 0], [4]]) {
        const sense = new DangerSense();
        let wakes = 0;
        for (let i = 0; i < 600; i++) wakes += wake(sense, i * 300, { label: 'action:newAction', group: blazes(counts[i % counts.length]) }).length;
        assert.equal(wakes, 1, `${wakes} wakes in three minutes of ${counts} blazes`);
    }
});

test('a crowd that can not get at the bot is no news, until its shots cost health or it is let in', () => {
    const crowd = (reach, shoots) => Array.from({ length: 5 }, () => ({ name: 'blaze', distance: 4, reach, shoots }));
    const sense = new DangerSense();
    const shut = { label: 'action:newAction', group: crowd(false, true), shut: true };
    for (let now = 0; now < 60000; now += 300) assert.deepEqual(wake(sense, now, shut), [], `at ${now}`);
    sense.hit(60000, 2, 'blaze');
    // the cell is shut, and a slit is news only when it stays open and is paid for
    assert.deepEqual(wake(sense, 60100, shut), []);
    // opened: not at once, since a slit or the next step of a sealed tunnel is shut again by then
    const other = new DangerSense();
    assert.deepEqual(wake(other, 0, shut), []);
    const open = { ...shut, shut: false, group: crowd(true, true) };
    assert.deepEqual(wake(other, 600, open), []);
    assert.deepEqual(wake(other, 1700, open), ['group']);
});

test('one mob shut in with the bot is news at any health, once in a while', () => {
    const sense = new DangerSense();
    const inside = [{ name: 'blaze', distance: 1.2, reach: true, shoots: false }];
    const news = sense.look(0, body({ inside, group: inside }));
    assert.match(news[0].text, /a blaze is shut in with you, 1 blocks away/);
    assert.equal(news[0].critical, true);
    assert.deepEqual(wake(sense, 0, { inside, group: inside }), ['inside']);
    assert.deepEqual(wake(sense, 5000, { inside, group: inside }), []);
    assert.deepEqual(wake(sense, 21000, { inside, group: inside }), ['inside']);
});

test('health that falls wakes the model behind walls too, and a creeper there only from very near or lit', () => {
    const sense = new DangerSense();
    assert.deepEqual(wake(sense, 0, { shut: true, health: 9 }), ['low']);
    const creeper = (distance, lit = false) => ({ shut: true, creepers: [{ id: 1, distance, lit, reach: false }] });
    assert.deepEqual(wake(sense, 9000, creeper(4)), []);
    assert.deepEqual(wake(sense, 9300, creeper(4, true)), ['creeper']);
});

test('low air is news once in a dive, and only with the head under water', () => {
    const sense = new DangerSense();
    assert.deepEqual(wake(sense, 0, { air: 4 }), []);
    assert.deepEqual(wake(sense, 100, { air: 4, head_wet: true }), ['air']);
    assert.deepEqual(wake(sense, 5000, { air: 1, head_wet: true }), []);
    assert.deepEqual(wake(sense, 9000, { air: 20 }), []);
    // at 5 the reflex may still be letting the last seconds of a dig go on
    assert.deepEqual(wake(sense, 30000, { air: 5, head_wet: true }), []);
    assert.deepEqual(wake(sense, 30100, { air: 4, head_wet: true }), ['air']);
    // with the reflex paused nothing else goes at 8
    assert.deepEqual(wake(new DangerSense(), 0, { air: 8, head_wet: true, reflex: false }), ['air']);
});

test('what a command changed in the inventory', () => {
    assert.equal(inventoryChange({ raw_iron: 5, coal: 1, dirt: 2 }, { raw_iron: 2, iron_ingot: 3, dirt: 2 }), '-3 raw_iron, -1 coal, +3 iron_ingot');
    assert.equal(inventoryChange({}, {}), '');
});

test('a long wait for ticks ends soon after an interrupt, and otherwise lasts as long as asked', async () => {
    let waited = 0;
    const bot = { interrupt_code: false, waitForTicks: async (ticks) => { await sleep(1); waited += ticks; } };
    endWaitsWhenInterrupted(bot);
    await bot.waitForTicks(23);
    assert.equal(waited, 23);
    const long = bot.waitForTicks(1e6);
    await sleep(20);
    bot.interrupt_code = true;
    await long;
    assert.ok(waited < 1000, `${waited} ticks`);
    bot.interrupt_code = false;
    waited = 0;
    await bot.waitForTicks(22.5); // mineflayer counts down to exactly 0 and would miss it
    assert.equal(waited, 23);
    bot.interrupt_code = true;
    // asked for again while interrupted it still waits, or a loop around it would never let anything else run
    const before = waited;
    await bot.waitForTicks(1);
    assert.equal(waited, before + 1);
});

test('a long skills.wait sees an interrupt at once', async () => {
    const { wait } = await import('../../src/agent/library/skills.js');
    const bot = { interrupt_code: false };
    const long = wait(bot, 60000);
    await sleep(50);
    bot.interrupt_code = true;
    const began = Date.now();
    assert.equal(await long, false);
    assert.ok(Date.now() - began < 400, `${Date.now() - began} ms`);
});

// ---- the agent ----

/** A bot that stands in the open. hurt() is what the server sends when a mob hits it. */
function makeAgent() {
    const bot = new EventEmitter();
    bot.submerged = false;
    bot.entity = { id: 1, position: new Vec3(0, 64, 0), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false };
    bot.ownAirSet = true;
    bot.oxygenLevel = 20;
    bot.health = 20;
    bot.food = 20;
    bot.blockAt = (pos) => ({ name: bot.submerged && pos.y >= 64 && pos.y < 67 ? 'water' : 'air', boundingBox: 'empty', position: pos });
    bot.setControlState = () => {};
    bot.clearControlStates = () => {};
    bot.stopDigging = () => {};
    bot.chat = () => {};
    bot.targetDigBlock = null;
    bot.look = () => Promise.resolve();
    bot.pathfinder = { goal: null, setGoal() {}, stop() {}, isBuilding: () => false };
    bot.collectBlock = { cancelTask() {} };
    bot.pvp = { stop() {} };
    bot.entities = {};
    bot.nearestEntity = () => null;
    bot.inventory = { slots: [], items: () => [], emptySlotCount: () => 36 };
    bot.time = { timeOfDay: 1 };
    bot.game = { dimension: 'overworld', gameMode: 'survival' };
    bot.output = '';
    bot.interrupt_code = false;
    bot.hurt = (loss, name = 'zombie') => {
        bot.emit('entityHurt', bot.entity, { id: 99, name, type: 'hostile' });
        bot.health -= loss;
        bot.emit('health');
    };

    const agent = new Agent();
    agent.name = 'unit_test_wake';
    agent.bot = bot;
    agent.kills = [];
    agent.cleanKill = (msg) => { agent.kills.push(msg); };
    agent.openChat = () => {};
    agent.turns = [];
    agent.history = {
        add(name, content) { agent.turns.push({ name, content }); return Promise.resolve(); },
        save() {}, getHistory: () => agent.turns.map(({ name, content }) => ({ role: name === 'system' ? 'system' : 'assistant', content })),
    };
    agent.prompts = []; // {at, latest} for each time the model was asked
    agent.script = []; // what it answers, one after another, then nothing
    agent.prompter = {
        getInitModes: () => null, profile: {}, skill_libary: { getAllSkillDocs: () => Promise.resolve(['skills.wait\n', 'skills.stay\n']) },
        async promptConvo(turns) {
            agent.prompts.push({ at: Date.now(), latest: turns.at(-1).content });
            await sleep(agent.think ?? 20);
            return agent.script.shift() ?? '';
        },
    };
    agent.bot_messages = [];
    agent.prompting = agent.prompts_started = agent.prompts_finished = 0;
    agent.shut_up = false;
    agent.actions = new ActionManager(agent);
    agent.self_prompter = new SelfPrompter(agent);
    agent.coder = new Coder(agent);
    initModes(agent);
    for (const name of ['unstuck', 'cowardice', 'self_defense', 'aggression', 'hunting', 'item_collecting', 'torch_placing', 'elbow_room', 'idle_staring', 'door_closing'])
        bot.modes.setOn(name, false);
    agent.startEvents();
    return agent;
}

Object.assign(settings, { allow_insecure_coding: true, code_timeout_mins: -1, max_commands: -1, language: 'en', show_command_syntax: 'none', only_chat_with: [] });
const agent = makeAgent(), { bot } = agent;
let failed = false;
after(() => { setTimeout(() => process.exit(failed ? 1 : 0), 50); });

function agentTest(name, run) {
    test(name, { timeout: 40000 }, async () => {
        agent.kills.length = agent.turns.length = agent.prompts.length = agent.script.length = 0;
        agent.think = 20;
        bot.health = 20;
        bot.emit('health');
        if (agent.wake) { agent.wake.sense.reset(); agent.wake.last_wake = -Infinity; }
        try {
            await run();
            assert.deepEqual(agent.kills, [], 'the agent was killed');
        } catch (err) {
            failed = true;
            print(agent.turns.map(turn => `${turn.name}: ${turn.content}`).join('\n'));
            throw err;
        } finally {
            Object.assign(bot, { submerged: false, oxygenLevel: 20, entities: {}, health: 20 });
            bot.modes.setOn('self_preservation', true);
            if (agent.self_prompter.isActive()) await agent.self_prompter.stop();
            // a command that waited for a reflex starts when that is stopped: it is stopped too
            for (let quiet = 0; quiet < 5; quiet = agent.isIdle() && !agent.self_prompter.loop_active ? quiet + 1 : 0) {
                await agent.actions.stop();
                await sleep(200);
            }
        }
    });
}
const until = async (check, ms, what) => {
    for (const began = Date.now(); !check(); await sleep(20)) if (Date.now() - began > ms) throw new Error(`${what} did not come within ${ms} ms`);
};
const stay = commandBlock('stay', { seconds: 30 });
const running = (label) => until(() => agent.actions.currentActionLabel === label, 3000, label);

// first, since the clock can not be changed any more once a program has run (lockdown.js)
agentTest('a command waits for a swim to air for as long as the air is low, and not for ever', async () => {
    const real = Date.now;
    let ahead = 0;
    Date.now = () => real() + ahead;
    let swims = true, began = false;
    try {
        bot.modes.setOn('self_preservation', false); // the mode itself is not needed here
        bot.oxygenLevel = 3;
        const swim = agent.actions.runAction('mode:self_preservation', async () => { while (swims && !bot.interrupt_code) await sleep(20); });
        await sleep(50);
        const command = agent.actions.runAction('action:goTo', async () => { began = true; });
        await sleep(150);
        ahead = 13000;
        await sleep(400);
        assert.equal(agent.actions.currentActionLabel, 'mode:self_preservation', 'the swim was cut off');
        assert.equal(began, false);
        ahead = 31000;
        await until(() => began, 2000, 'the command');
        await Promise.all([swim, command]);
    } finally { swims = false; Date.now = real; agent.actions.last_action_time = 0; }
});

agentTest('a command is stopped by the second hit, and the model gets a turn at once with what happened', async () => {
    agent.script.push(`Waiting here.\n${stay}`, 'I see.');
    const done = agent.handleMessage('system', 'go');
    await running('action:stay');
    bot.output += 'Smelted 3 of 8 raw_iron.\n';
    bot.inventory.slots = [{ name: 'iron_ingot', count: 3 }];
    bot.hurt(3);
    await sleep(700);
    assert.equal(agent.prompts.length, 1, 'woken by a scratch');
    bot.hurt(3);
    const hit = Date.now();
    await until(() => agent.prompts.length === 2, 2000, 'the turn');
    assert.ok(agent.prompts[1].at - hit < 1500, `the turn came after ${agent.prompts[1].at - hit} ms`);
    const told = agent.prompts[1].latest;
    for (const part of [/command stay was stopped because you are in danger, after \d+ s/, /INTERRUPTED/, /hit for 6 health .* by zombie/, /Smelted 3 of 8 raw_iron/, /\+3 iron_ingot/, /health 14\/20/])
        assert.match(told, part);
    await done;
    assert.equal(agent.prompts.length, 2);
    bot.inventory.slots = [];
});

agentTest('a program that has paused every mode is stopped as well', async () => {
    agent.prompter.promptCoding = () => Promise.resolve('```\nfor (const mode of ["self_preservation", "self_defense", "aggression", "cowardice"]) bot.modes.pause(mode);\nlog(bot, "3 pearls so far");\nwhile (true) {\n    await skills.wait(bot, 200);\n}\n```');
    agent.script.push(commandBlock('newAction', { prompt: 'Fight endermen.' }), 'I see.');
    const done = agent.handleMessage('system', 'go');
    await until(() => bot.output.includes('3 pearls'), 8000, 'the program');
    for (let i = 0; i < 8; i++) { bot.hurt(1, 'zombified_piglin'); await sleep(50); }
    await until(() => agent.prompts.length === 2, 3000, 'the turn');
    assert.match(agent.prompts[1].latest, /command newAction was stopped because you are in danger/);
    assert.match(agent.prompts[1].latest, /by zombified_piglin/);
    assert.match(agent.prompts[1].latest, /3 pearls so far/);
    await done;
});

agentTest('a reflex goes first, and the model gets its turn when it is done, in the same goal loop', async () => {
    agent.script.push(stay, stay);
    agent.self_prompter.start('kill the dragon');
    await running('action:stay');
    bot.submerged = true;
    bot.oxygenLevel = 6; // self_preservation swims for air
    await running('mode:self_preservation');
    await sleep(400);
    assert.equal(agent.prompts.length, 1, 'asked while the reflex was acting');
    bot.submerged = false;
    bot.oxygenLevel = 20;
    await until(() => !agent.actions.currentActionLabel.startsWith('mode:'), 8000, 'the end of the reflex');
    const over = Date.now();
    await until(() => agent.prompts.length === 2, 2000, 'the turn');
    assert.ok(agent.prompts[1].at - over < 1000, `the turn came ${agent.prompts[1].at - over} ms after the reflex`);
    assert.match(agent.prompts[1].latest, /was interrupted by self_preservation/);
    assert.match(agent.prompts[1].latest, /running out of air/);
    assert.equal(agent.turns.filter(turn => /AUTO MESSAGE/.test(turn.content)).length, 0, 'told twice');
    await running('action:stay');
});

agentTest('a reflex that gets nowhere does not keep the model waiting for ever, and is not cut off by the answer', async () => {
    agent.script.push(stay, stay);
    agent.self_prompter.start('kill the dragon');
    await running('action:stay');
    bot.submerged = true; // and stays so: the swim finds no air
    bot.oxygenLevel = 6;
    await running('mode:self_preservation');
    const began = Date.now();
    await until(() => agent.prompts.length === 2, 9000, 'the turn');
    assert.ok(Date.now() - began > 4000, 'the reflex had no time');
    assert.match(agent.prompts[1].latest, /self_preservation is still acting.*up to 30 s while your air is low/);
    await sleep(1000);
    assert.equal(agent.actions.currentActionLabel, 'mode:self_preservation');
});

agentTest('many hits give few turns', async () => {
    agent.script.push(...Array(20).fill(stay));
    agent.self_prompter.start('kill the dragon');
    await running('action:stay');
    for (let i = 0; i < 60; i++) { bot.health = 20; bot.emit('health'); bot.hurt(2); await sleep(100); }
    assert.equal(agent.prompts.length, 2, 'turns in six seconds of hits');
});

agentTest('a command a player gave is left to the player, and so is one with self_preservation off', async () => {
    const theirs = agent.runUserCommand('steve', { commandName: '!stay', args: [30], params: { seconds: 30 } });
    await running('action:stay');
    bot.hurt(5); bot.hurt(5);
    await sleep(1000);
    assert.equal(agent.actions.currentActionLabel, 'action:stay');
    await agent.actions.stop();
    await theirs;
    bot.modes.setOn('self_preservation', false);
    agent.script.push(stay);
    const done = agent.handleMessage('system', 'go');
    await running('action:stay');
    bot.hurt(3); bot.hurt(3);
    await sleep(1000);
    assert.equal(agent.prompts.length, 1);
    await agent.actions.stop();
    await done;
});

agentTest('a program that has turned self_preservation off is stopped as well', async () => {
    agent.prompter.promptCoding = () => Promise.resolve('```\nbot.modes.setOn("self_preservation", false);\nlog(bot, "2 rods so far");\nwhile (true) {\n    await skills.wait(bot, 200);\n}\n```');
    agent.script.push(commandBlock('newAction', { prompt: 'Fight blazes.' }), 'I see.');
    const done = agent.handleMessage('system', 'go');
    await until(() => bot.output.includes('2 rods'), 8000, 'the program');
    for (let i = 0; i < 8; i++) { bot.hurt(1, 'blaze'); await sleep(50); }
    await until(() => agent.prompts.length === 2, 3000, 'the turn');
    assert.match(agent.prompts[1].latest, /command newAction was stopped because you are in danger/);
    await done;
});

agentTest('a command that finished is not reported as cut because the same command of a player was', async () => {
    const theirs = agent.runUserCommand('steve', { commandName: '!stay', args: [30], params: { seconds: 30 } });
    await running('action:stay');
    agent.script.push(commandBlock('stay', { seconds: 1 }), 'Done.');
    await agent.handleMessage('system', 'go');
    await theirs;
    assert.equal(agent.prompts.length, 2);
    assert.doesNotMatch(agent.prompts[1].latest, /INTERRUPTED/);
});

agentTest('a command cut after one that ran out of time is still reported', async () => {
    await agent.actions.runAction('action:slow', async () => { while (!bot.interrupt_code) await sleep(20); }, { timeout: 0.002 });
    agent.script.push(stay, 'I see.');
    const done = agent.handleMessage('system', 'go');
    await running('action:stay');
    bot.hurt(3); bot.hurt(3);
    await until(() => agent.prompts.length === 2, 3000, 'the turn');
    assert.match(agent.prompts[1].latest, /stay was stopped because you are in danger/);
    await done;
});

agentTest('on its way under fire with nowhere to hide it is not stopped, and with a creeper there it is', async () => {
    let arrive;
    const archer = { id: 5, name: 'skeleton', type: 'hostile', position: new Vec3(20, 64, 0), height: 2, metadata: [], isValid: true };
    bot.entities = { 5: archer };
    bot.modes.pause('self_preservation');
    bot._no_cover = { at: Date.now() + 60000, value: true };
    const walk = agent.wake.run('!goTo', () => agent.actions.runAction('action:goTo', () => new Promise(resolve => {
        arrive = setInterval(() => { if (bot.interrupt_code) { clearInterval(arrive); resolve(); } }, 20);
    })));
    try {
        await running('action:goTo');
        bot.hurt(3, 'skeleton'); bot.hurt(3, 'skeleton');
        await sleep(1000);
        assert.equal(agent.actions.currentActionLabel, 'action:goTo');
        bot.entities[6] = { id: 6, name: 'creeper', type: 'hostile', position: new Vec3(4, 64, 0), height: 1.7, metadata: [], isValid: true };
        await until(() => agent.actions.currentActionLabel !== 'action:goTo', 2000, 'the stop');
    } finally {
        await agent.actions.stop();
        bot._no_cover = null;
    }
    assert.match(await walk ?? '', /a creeper is 4 blocks away/);
});

agentTest('getting away and eating are not ended by hits, and the model hears of them with its next prompt', async () => {
    let arrived = false;
    bot.modes.pause('self_preservation');
    const flight = agent.wake.run('!moveAway', () => agent.actions.runAction('action:moveAway', async () => { while (!arrived && !bot.interrupt_code) await sleep(20); }));
    await running('action:moveAway');
    bot.hurt(7); bot.hurt(7);
    await sleep(1000);
    assert.equal(agent.actions.currentActionLabel, 'action:moveAway');
    arrived = true;
    await flight;
    agent.script.push('I see.');
    await agent.handleMessage('system', 'go');
    assert.match(agent.prompts[0].latest, /^Danger: your health is down to 6 of 20; you were hit for 14/);
});

agentTest('with both danger modes off, and one more paused by a program, the last resort still takes over', async () => {
    await sleep(3100); // the blows of the test before are still counted for three seconds
    bot.modes.setOn('self_preservation', false);
    bot.modes.setOn('self_defense', false);
    bot.entities = { 8: { id: 8, name: 'zombie', type: 'hostile', position: new Vec3(1.2, 64, 0.5), height: 2, width: 0.6, metadata: {}, isValid: true } };
    bot.lookAt = async () => {};
    bot.attack = () => { delete bot.entities[8]; };
    agent.prompter.promptCoding = () => Promise.resolve('```\nbot.modes.pause("self_preservation");\nlog(bot, "going on");\nwhile (true) {\n    await skills.wait(bot, 200);\n}\n```');
    agent.script.push(commandBlock('newAction', { prompt: 'Fight.' }), 'I see.');
    const done = agent.handleMessage('system', 'go');
    await until(() => bot.output.includes('going on'), 8000, 'the program');
    bot.hurt(5);
    await sleep(700);
    assert.equal(agent.actions.currentActionLabel, 'action:newAction', 'cut short by one blow at 15 health');
    bot.hurt(8);
    await until(() => agent.prompts.length === 2, 12000, 'the turn');
    assert.match(agent.prompts[1].latest, /was interrupted by self_preservation/);
    assert.match(agent.prompts[1].latest, /Last resort \(health 7/);
    await done;
});

agentTest('a program that the alarm ends in a cell with a gap has the gap closed before the model is asked', async () => {
    await sleep(3100); // the blows of the test before are still counted for three seconds
    const stone = (p) => p.y < 64 || (Math.abs(p.x) + Math.abs(p.z) === 1 && p.y < 67 && !gap.some(([x, y]) => p.x === x && p.y === y)) || (p.x === 0 && p.z === 0 && p.y === 66);
    const gap = [[1, 64], [1, 65], [1, 66]], { blockAt } = bot, { items } = bot.inventory;
    bot.blockAt = (p) => { const at = p.floored(), on = stone(at); return { name: on ? 'stone' : 'air', boundingBox: on ? 'block' : 'empty', position: at }; };
    bot.entity.position = new Vec3(0.5, 64, 0.5);
    bot.inventory.items = () => [{ name: 'cobblestone', count: 9, type: 1 }];
    bot.equip = async (item) => { bot.heldItem = item; };
    bot.placeBlock = async (block, face) => { const to = block.position.plus(face); gap.splice(gap.findIndex(([x, y]) => to.x === x && to.y === y && to.z === 0), 1); };
    try {
        agent.prompter.promptCoding = () => Promise.resolve('```\nwhile (true) {\n    await skills.wait(bot, 200);\n}\n```');
        agent.script.push(commandBlock('newAction', { prompt: 'Fight.' }), 'I see.');
        const done = agent.handleMessage('system', 'go');
        await running('action:newAction');
        await until(() => agent.actions.began && Date.now() - agent.actions.began.at > 500, 3000, 'the program');
        bot.entities = Object.fromEntries([1, 2, 3].map(i => [i, { id: i, name: 'zombie', type: 'hostile', position: new Vec3(3 + i, 64, 0.5), height: 2, width: 0.6, metadata: {}, isValid: true }]));
        await done;
        assert.match(agent.prompts[1].latest, /a group is close: 3 zombie/);
        assert.match(agent.prompts[1].latest, /Closed the gap in the cell/);
        assert.ok(!gap.some(([, y]) => y < 66), `open at ${JSON.stringify(gap)}`);
    } finally { Object.assign(bot, { blockAt }); bot.inventory.items = items; bot.entity.position = new Vec3(0, 64, 0); delete bot.placeBlock; delete bot.equip; bot.heldItem = null; }
});

agentTest('with self_preservation off it still stays above water and comes up for air', async () => {
    const keys = {}, { setControlState, oxygenLevel } = bot;
    bot.setControlState = (key, on) => { keys[key] = on; };
    bot.modes.setOn('self_preservation', false);
    try {
        await until(() => agent.isIdle(), 3000, 'nothing to run');
        bot.submerged = true;
        await until(() => keys.jump, 2000, 'it to float');
        bot.submerged = false;
        await until(() => !keys.jump, 2000, 'it to let go of the key');
        agent.prompter.promptCoding = () => Promise.resolve('```\nlog(bot, "going on");\nwhile (true) {\n    await skills.wait(bot, 200);\n}\n```');
        agent.script.push(commandBlock('newAction', { prompt: 'Dive.' }), 'I see.');
        const done = agent.handleMessage('system', 'go');
        await until(() => bot.output.includes('going on'), 8000, 'the program');
        bot.submerged = true;
        await sleep(700);
        assert.ok(!keys.jump, 'the keys are left to the program while the air lasts');
        bot.oxygenLevel = 6;
        await until(() => agent.actions.currentActionLabel === 'mode:self_preservation', 4000, 'the swim');
        bot.submerged = false; bot.oxygenLevel = 20;
        await done;
        assert.match(agent.prompts.at(-1).latest, /running out of air/);
    } finally { Object.assign(bot, { setControlState, oxygenLevel, submerged: false }); }
});

agentTest('setMode says what stays on', async () => {
    const { result } = { result: await agent.runUserCommand('steve', { commandName: '!setMode', args: ['self_preservation', false], params: { mode_name: 'self_preservation', on: false } }) };
    assert.match(String(result ?? agent.turns.map(turn => turn.content).join('\n')), /STAYS ON whatever you set/);
});

agentTest('an error while it looks for dangers does not end the goal loop', async () => {
    const blockAt = bot.blockAt;
    bot.entities = { 7: { id: 7, name: 'zombie', type: 'hostile', position: new Vec3(3, 64, 0), height: 2, metadata: [] } };
    bot.blockAt = (pos) => { if (pos.x > 1) throw new Error('chunk is gone'); return blockAt(pos); };
    try {
        agent.script.push('I see.');
        await agent.handleMessage('system', 'go');
        assert.equal(agent.prompts.length, 1);
    } finally { bot.blockAt = blockAt; }
});

agentTest('an answer that came too late is said to have been dropped', async () => {
    agent.think = 300;
    agent.script.push(stay);
    agent.self_prompter.start('kill the dragon');
    await until(() => agent.prompts.length === 1, 2000, 'the prompt');
    agent.self_prompter.stopLoop();
    await until(() => agent.turns.some(turn => /^stay did NOT run/.test(turn.content)), 2000, 'the line');
    assert.equal(agent.actions.currentActionLabel, '');
});

agentTest('a danger that comes while the model thinks is in its next prompt', async () => {
    agent.think = 600;
    agent.script.push('Thinking.', 'I see.');
    const first = agent.handleMessage('system', 'go');
    await sleep(100);
    bot.hurt(3); bot.hurt(3);
    await first;
    await agent.handleMessage('system', 'and now?');
    assert.match(agent.prompts[1].latest, /^Danger: you were hit for 6 health/);
});

agentTest('a fight that has broken off to get safe is not woken for low health, and is for short air', async () => {
    bot.breaking_off = true;
    const whole_again = bot.modes.keepVital(); // as the flight does (avoidEnemies)
    const fight = agent.wake.run('!attack', () => agent.actions.runAction('action:attack', async () => { while (!bot.interrupt_code) await sleep(20); }));
    try {
        await running('action:attack');
        bot.modes.setOn('self_preservation', true);
        bot.hurt(8, 'zombified_piglin'); bot.hurt(7, 'zombified_piglin'); // 5 left
        await sleep(1000);
        assert.equal(agent.actions.currentActionLabel, 'action:attack', 'taken out of its flight');
        whole_again();
        bot.breaking_off = false; // and the same health is news once it stands and fights again
        await until(() => agent.actions.currentActionLabel !== 'action:attack', 2000, 'the stop');
    } finally { whole_again(); bot.breaking_off = false; await agent.actions.stop(); }
    assert.match(await fight ?? '', /health is down to 5/);
});

// a stay of a second may be over before the next answer is planned ahead (tempo.js) or just after: what is waited for in these
// is its result and not the next prompt, which can come while it runs
const thinkingWithReflex = async (first, move = 0) => {
    agent.think = 1500;
    agent.script.push(first, stay, stay);
    agent.self_prompter.start('kill the dragon');
    await until(() => agent.prompts.length === 1, 3000, 'the first prompt');
    bot.submerged = true;
    bot.oxygenLevel = 6;
    await running('mode:self_preservation');
    await sleep(200);
    bot.entity.position = bot.entity.position.offset(move, 0, 0);
    bot.submerged = false;
    bot.oxygenLevel = 20;
};

agentTest('what a reflex did while the model was thinking is told with the result of its answer', async () => {
    await thinkingWithReflex(commandBlock('stay', { seconds: 1 }));
    agent.think = 20;
    await until(() => agent.turns.some(turn => /Stayed for|did NOT run/.test(turn.content)), 15000, 'the result of its answer');
    assert.ok(agent.turns.some(turn => /Recent behaviors log:[^]*running out of air/.test(turn.content)), 'the model was not told');
    assert.ok(agent.turns.some(turn => /Stayed for/.test(turn.content)), 'its answer was thrown away');
});

agentTest('a command about the place where the bot stands does not run where a reflex took it', async () => {
    const at = bot.entity.position;
    try {
        await thinkingWithReflex(commandBlock('digDown', { distance: 5 }), 12);
        await until(() => agent.prompts.length === 2, 15000, 'the second prompt');
        assert.match(agent.prompts[1].latest, /digDown did NOT run: it is about the place/);
        assert.ok(agent.turns.some(turn => /you were moved from \(0, 64, 0\) to \(12, 64, 0\)/.test(turn.content)));
    } finally { bot.entity.position = at; }
});

agentTest('a reflex that cuts an idle mode leaves the answer of the model alone', async () => {
    const { execute } = await import('../../src/agent/modes.js');
    agent.think = 1500;
    agent.script.push(commandBlock('stay', { seconds: 1 }), stay);
    agent.self_prompter.start('kill the dragon');
    await until(() => agent.prompts.length === 1, 3000, 'the first prompt');
    execute({ name: 'item_collecting', active: false }, agent, async () => { while (!bot.interrupt_code) await sleep(50); });
    await running('mode:item_collecting');
    bot.submerged = true;
    bot.oxygenLevel = 6;
    await running('mode:self_preservation');
    bot.submerged = false;
    bot.oxygenLevel = 20;
    await until(() => agent.turns.some(turn => /Stayed for|did NOT run/.test(turn.content)), 15000, 'the result of its answer');
    assert.ok(!agent.turns.some(turn => /did NOT run/.test(turn.content)), 'the answer was thrown away');
    assert.ok(agent.turns.some(turn => /Stayed for/.test(turn.content)));
});

agentTest('a danger that comes while a hanging program is being ended is told', async () => {
    const still = agent.coder.stall_limits.still;
    agent.coder.stall_limits.still = 1500;
    bot.hang = () => new Promise(() => {});
    try {
        agent.prompter.promptCoding = () => Promise.resolve('```\nlog(bot, "begun");\nawait bot.hang();\nlog(bot, "after");\n```');
        agent.script.push(commandBlock('newAction', { prompt: 'Walk somewhere.' }), 'I see.');
        const done = agent.handleMessage('system', 'go');
        await until(() => bot.output.includes('begun'), 15000, 'the program');
        await until(() => bot.interrupt_code, 8000, 'the stall verdict');
        for (let i = 0; i < 8; i++) { bot.hurt(1, 'zombie'); await sleep(40); }
        await until(() => agent.prompts.length === 2, 12000, 'the next turn');
        assert.match(agent.prompts[1].latest, /in danger[^]*by zombie/);
        await done;
    } finally { agent.coder.stall_limits.still = still; delete bot.hang; }
});

agentTest('with a goal on nothing makes the bot stay for ever', async () => {
    const skills = await import('../../src/agent/library/skills.js');
    const { actionsList } = await import('../../src/agent/commands/actions.js');
    assert.ok(skills);
    agent.script.push(stay);
    agent.self_prompter.start('kill the dragon');
    await running('action:stay');
    const { longestStay } = await import('../../src/agent/commands/actions.js');
    assert.ok(actionsList.length);
    assert.equal(longestStay(agent, -1), 600);
    assert.equal(longestStay(agent, 1e9), 600);
    assert.equal(longestStay(agent, 30), 30);
    await agent.self_prompter.stop();
    assert.equal(longestStay(agent, -1), -1);
});

test('what a command does to a reflex that still acts is said as it is', () => {
    for (const [label, in_combat, said] of [['mode:unstuck', false, /ends it/], ['mode:cowardice', false, /ends it/], ['mode:self_defense', true, /that fight, for up to 8 s/], ['mode:self_preservation', false, /up to 12 s/]]) {
        bot.in_combat = in_combat;
        assert.match(agent.wake.waitFor(label), said, label);
    }
    bot.in_combat = false;
});

agentTest('picking up an item a few blocks off does not keep the next command from running', async () => {
    const { execute } = await import('../../src/agent/modes.js');
    const at = bot.entity.position;
    agent.think = 800;
    agent.script.push(commandBlock('digDown', { distance: 1 }), stay);
    agent.self_prompter.start('kill the dragon');
    try {
        await until(() => agent.prompts.length === 1, 3000, 'the first prompt');
        await execute({ name: 'item_collecting', interrupts: [], active: false }, agent, async () => { bot.entity.position = at.offset(6, 0, 0); bot.modes.behavior_log += 'Picking up item!\n'; });
        await until(() => agent.prompts.length === 2, 15000, 'the second prompt');
        assert.ok(!agent.turns.some(turn => /did NOT run/.test(turn.content)));
    } finally { bot.entity.position = at; }
});

// (r4) while the bot closes itself in against an archer the alarm is held off for up to 20 s (bot.sheltering), but not from these two
test('closing in against an archer does not hold off the alarm for a creeper within 5 blocks or for health under 6', () => {
    const bot = (health, mobs = []) => ({ health, entity: { position: new Vec3(0, 64, 0) }, entities: Object.fromEntries(mobs.map(([name, x], id) => [id, { id, name, position: new Vec3(x, 64, 0), isValid: true }])) });
    assert.equal(shelterBroken(bot(14, [['skeleton', 8]])), false, 'the archer it is closing in against');
    assert.equal(shelterBroken(bot(14, [['skeleton', 3], ['zombie', 4]])), false);
    assert.equal(shelterBroken(bot(14, [['creeper', 4.5]])), true);
    assert.equal(shelterBroken(bot(14, [['creeper', 7]])), false, 'a creeper further off is told when the 20 s are over');
    assert.equal(shelterBroken(bot(5.5, [['skeleton', 8]])), true, 'a hit that took it under 6');
    assert.equal(shelterBroken(bot(6, [])), false);
});
