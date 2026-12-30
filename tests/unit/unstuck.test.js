// The mode "unstuck" (src/agent/modes.js) and waits that a command has announced (declareWait in library/progress.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import Vec3 from 'vec3';
import { initModes } from '../../src/agent/modes.js';
import { declareWait } from '../../src/agent/library/progress.js';

const real = Date.now;
/** Runs the modes over a command that stands in one place. each(bot, second) is called before every look. Gives the second it was freed at, or null. */
async function standing(seconds, each) {
    let now = 1e12 - 1000, ran = null, idle = true;
    Date.now = () => now;
    const bot = new EventEmitter();
    Object.assign(bot, {
        health: 20, food: 20, entities: {}, output: '', targetDigBlock: null, game: { dimension: 'overworld', gameMode: 'survival' }, registry: {},
        entity: { position: new Vec3(0.5, 64, 0.5), effects: {}, metadata: {} }, blockAt: (p) => ({ name: 'air', boundingBox: 'empty', position: p }), chat() {},
    });
    const agent = {
        bot, shut_up: true, isIdle: () => idle, prompter: { getInitModes: () => null }, openChat() {}, cleanKill() {}, self_prompter: { isActive: () => true, stopLoop() {} },
        actions: { currentActionLabel: 'action:goToBed', waiting: 0, stop: async () => {}, runAction: async (label) => { ran ??= label; return {}; } },
    };
    try {
        initModes(agent);
        for (const name of Object.keys(bot.modes.getJson())) bot.modes.setOn(name, name === 'unstuck');
        await bot.modes.update(); // idle for a moment: the modes are the same ones for every test
        idle = false;
        for (let t = 0; t <= seconds; t += 0.3) {
            now = 1e12 + t * 1000;
            each(bot, t);
            await bot.modes.update();
            if (ran) return Math.round(t);
        }
        return null;
    } finally { Date.now = real; }
}

test('a command that stands still and says nothing of it is taken for stuck after 20 s', async () => {
    const at = await standing(60, () => {});
    assert.ok(at >= 20 && at <= 22, `${at}`);
});

test('a wait that was announced is left alone, and what comes after it has its own 20 s', async () => {
    let done = null;
    const wait = (from, to) => (bot, t) => { if (t >= from && !done) done = declareWait(bot, 'the time to sleep', (to - from) * 1000); if (t >= to) done(); };
    assert.equal(await standing(28, wait(2, 27)), null);
    done = null;
    const at = await standing(80, wait(0, 40)); // it goes on standing there with the wait over
    assert.ok(at >= 60 && at <= 63, `${at}`);
});

test('a wait without an end does not keep it there for good', async () => {
    let said = false;
    const at = await standing(200, (bot) => { if (!said) { said = true; declareWait(bot, 'something that does not come', Infinity); } });
    assert.ok(at >= 90 && at <= 93, `${at}`);
});
