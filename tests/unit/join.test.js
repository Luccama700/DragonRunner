// What came up where the branches of 25 December met, and what the review of them found and no branch had closed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ActionManager } from '../../src/agent/action_manager.js';
import { Agent } from '../../src/agent/agent.js';

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
for (const method of ['log', 'warn', 'error']) console[method] = () => {};

function makeActions() {
    const bot = Object.assign(new EventEmitter(), { output: '', interrupt_code: false, in_combat: false, inventory: { slots: [], items: () => [] }, modes: { unPauseAll() {} } });
    const agent = { bot, history: { add() {} }, clearBotLogs() { bot.output = ''; bot.interrupt_code = false; }, requestInterrupt() { bot.interrupt_code = true; }, cleanKill(m) { throw new Error(m); } };
    return { bot, actions: new ActionManager(agent) };
}
const lasts = (bot, ms) => async () => { for (const end = Date.now() + ms; Date.now() < end && !bot.interrupt_code;) await sleep(10); };

test('what waits behind a reflex when the bot dies, or a player says stop, does not start on the new body', async () => {
    for (const by of ['death', '']) {
        const { bot, actions } = makeActions();
        const reflex = actions.runAction('mode:self_preservation', lasts(bot, 3000));
        await sleep(30);
        let ran = false;
        const command = actions.runAction('action:digDown', async () => { ran = true; });
        await sleep(150);
        await actions.stop(by);
        const [, result] = await Promise.all([reflex, command]);
        assert.equal(ran, false, `it ran after stop('${by}')`);
        assert.equal(result.interrupted, true);
        assert.equal(actions.waiting, 0);
        // and the next one runs as ever
        await actions.runAction('action:goTo', async () => { ran = true; });
        assert.equal(ran, true);
    }
});

test('a command that waits for a fight to end does not keep the modes from looking, and starts when it is over', async () => {
    const { bot, actions } = makeActions();
    bot.in_combat = true;
    const fight = actions.runAction('mode:self_defense', async () => { await lasts(bot, 600)(); bot.in_combat = false; });
    await sleep(30);
    let ran_at = 0;
    const command = actions.runAction('action:goTo', async () => { ran_at = Date.now(); });
    await sleep(200);
    assert.equal(actions.waiting, 0, 'modes.update returns at once while this is not 0');
    // a flight that the fight made necessary goes first
    let fled = false;
    const flight = actions.runAction('mode:self_preservation', async () => { bot.in_combat = false; await lasts(bot, 200)(); fled = !bot.interrupt_code; });
    await Promise.all([fight, flight, command]);
    assert.ok(fled, 'the command cut the flight off');
    assert.ok(ran_at > 0);
});

test('a timer that runs out with a goal on leaves the turn to the goal loop', async () => {
    const told = [], stopped = [];
    let handled = 0;
    const agent = Object.assign(Object.create(Agent.prototype), {
        timers: [], shut_up: false, history: { add: (who, text) => { told.push(text); }, save() {} }, handleMessage: () => { handled++; },
        self_prompter: { isActive: () => true }, actions: { currentActionLabel: 'action:goTo', stop: (by) => { stopped.push(by); } },
    });
    agent.startTimer({ seconds: 0.05, message: 'look at the furnace', at: Date.now() });
    await sleep(120);
    assert.equal(handled, 0);
    assert.match(told[0], /look at the furnace/);
    assert.deepEqual(stopped, ['timer']);
    agent.self_prompter.isActive = () => false;
    agent.startTimer({ seconds: 0.05, message: 'again', at: Date.now() });
    await sleep(120);
    assert.equal(handled, 1);
});
