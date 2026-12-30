// Waits that only wait: a stop has to end them at once, since a reflex runs only after the action has ended.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import * as skills from '../../src/agent/library/skills.js';

/** Runs a skill, interrupts it after 550 ms, and says how long after that it took to end. */
async function msToStop(bot, run) {
    let told = 0;
    setTimeout(() => { bot.interrupt_code = true; told = Date.now(); }, 550);
    await run(bot);
    return Date.now() - told;
}

const makeBot = () => ({
    interrupt_code: false, output: '', entity: { position: new Vec3(0.5, 64, 0.5) },
    modes: { pause() {}, isOn: () => false }, blockAt: () => ({ name: 'air' }), setControlState() {},
});

test('wait ends within a moment of a stop', async () => {
    const late = await msToStop(makeBot(), bot => skills.wait(bot, 5000));
    assert.ok(late < 300, `it went on for ${late} ms`);
});

test('stay ends within a moment of a stop', async () => {
    // told at 550 ms: with a look every 500 ms it went on for 450 more
    const late = await msToStop(makeBot(), bot => skills.stay(bot, 5));
    assert.ok(late < 300, `it went on for ${late} ms`);
});

test('a sleeper gets up within a moment of a stop', async () => {
    const bed = new Vec3(1, 64, 0);
    const bot = Object.assign(makeBot(), { findBlocks: () => [bed], isSleeping: true, sleep: async () => {}, wake: async () => { bot.isSleeping = false; } });
    bot.modes.isOn = (mode) => mode === 'cheat'; // no walk to the bed
    bot.chat = () => {};
    const late = await msToStop(bot, bot => skills.goToBed(bot));
    assert.equal(bot.isSleeping, false);
    assert.ok(late < 300, `it went on for ${late} ms`);
});

test('useDoor waits for the walk to the door, and not a second on top', async () => {
    const start = Date.now(), door = new Vec3(3, 64, 0);
    const bot = Object.assign(makeBot(), {
        pathfinder: { setGoal() {}, isMoving: () => Date.now() - start > 60 && Date.now() - start < 200 },
        lookAt: async () => {}, activateBlock: async () => {},
        blockAt: () => ({ name: 'oak_door', _properties: { open: false } }),
    });
    assert.equal(await skills.useDoor(bot, door), true);
    const took = Date.now() - start;
    assert.ok(took >= 750 && took < 1300, `it took ${took} ms: 200 to walk and 600 to go through`);
});

test('placeBlock goes on as soon as the block is there', async () => {
    let placed = false;
    const at = new Vec3(3, 64, 0);
    const bot = Object.assign(makeBot(), {
        game: { gameMode: 'survival' }, inventory: { findInventoryItem: () => ({ name: 'stone' }) },
        equip: async () => {}, lookAt: async () => {}, placeBlock: async () => { placed = true; },
        blockAt: (p) => ({ name: p.y < 64 || (placed && p.equals(at)) ? 'stone' : 'air', position: p }),
    });
    const start = Date.now();
    assert.equal(await skills.placeBlock(bot, 'stone', 3, 64, 0), true, bot.output);
    assert.ok(Date.now() - start < 150, `it took ${Date.now() - start} ms`);
});
