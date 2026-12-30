// The hang of the 29th of December: !collectSmelted in the Nether, beside the portal, and the agent stood for five
// minutes with nothing in the log. The bot stood in the portal's cell, the portal took it to the overworld while it
// dug up the furnace it had put down, and mineflayer's dig never ended. A stand-in bot with mineflayer's own digging
// plugin on it, no server and no model.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { EventEmitter } from 'events';
import { Vec3 } from 'vec3';
import '../../src/agent/commands/index.js'; // before the library: the two import each other
import * as skills from '../../src/agent/library/skills.js';
import { guardDigs } from '../../src/agent/combat.js';
import { rememberFurnace, furnacesAtWork } from '../../src/agent/library/smelting.js';
import { useVersion } from '../../src/utils/mcdata.js';

const require = createRequire(import.meta.url);
const digging = require('mineflayer/lib/plugins/digging.js');
const mcData = require('minecraft-data')('1.21.6');
useVersion('1.21.6');
for (const method of ['log', 'error', 'warn']) console[method] = () => {};

const FURNACE = new Vec3(2, 64, 0);

/**
 * A bot in the Nether beside a furnace of its own that is done, with a pickaxe. It digs as mineflayer does, and
 * portal(dimension) is what mineflayer does when the server sends it to another world.
 */
function makeBot() {
    const bot = new EventEmitter();
    const carried = { iron_pickaxe: 1 };
    const stacks = () => Object.entries(carried).filter(([, count]) => count > 0).map(([name, count]) => ({ name, count, type: mcData.itemsByName[name].id }));
    let loaded = true;
    const set = { [FURNACE]: 'furnace' };
    const furnace = { output: { name: 'iron_ingot', count: 2 } };
    bot._client = Object.assign(new EventEmitter(), {
        written: [],
        write(name, data) { this.written.push([name, data]); if (name === 'block_dig' && data.status === 0) bot.onDigStart?.(); },
    });
    Object.assign(bot, {
        entity: { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62, onGround: true, effects: {}, velocity: new Vec3(0, 0, 0) },
        entities: {}, game: { dimension: 'the_nether', gameMode: 'survival' }, time: { age: 1000 }, health: 20, food: 20,
        output: '', interrupt_code: false, registry: mcData, carried, currentWindow: null, quickBarSlot: 0,
        modes: { isOn: () => false, isPaused: () => false, pause() {} },
        tool: { equipForBlock: async () => {} }, collectBlock: { landFirst: async () => {} },
        inventory: { items: stacks, get slots() { return stacks(); } },
        get heldItem() { return stacks().find(item => item.name === 'iron_pickaxe') ?? null; },
        getEquipmentDestSlot: () => 5, lookAt: async () => {}, swingArm() {}, setControlState() {},
        findBlocks: () => [],
    });
    bot.blockAt = (p) => {
        if (!loaded) return null;
        const name = set[p.floored()] ?? (p.y < 64 ? 'netherrack' : 'air'), air = name === 'air';
        return {
            name, position: p.floored(), type: air ? 0 : 1, stateId: air ? 0 : 1, boundingBox: air ? 'empty' : 'block', shapes: air ? [] : [[0, 0, 0, 1, 1, 1]],
            diggable: !air, digTime: () => 300, canHarvest: () => true, getProperties: () => ({ lit: false }),
        };
    };
    // blocks.js updateBlockState: nothing is told of a block whose column is not loaded
    bot._updateBlockState = (point, stateId) => {
        const before = bot.blockAt(point);
        if (!before) return;
        set[point.floored()] = stateId === 0 ? 'air' : before.name;
        bot.emit(`blockUpdate:${point.floored()}`, before, bot.blockAt(point));
    };
    // node_modules/mineflayer/lib/plugins/blocks.js, switchWorld (lines 528 to 537), as it is there: every listener
    // for one block is told (null, null) and taken off, and the columns are unloaded
    bot.portal = (dimension) => {
        for (const [name, listener] of Object.entries(bot._events)) {
            if (name.startsWith('blockUpdate:') && typeof listener === 'function') {
                bot.emit(name, null, null);
                bot.off(name, listener);
            }
        }
        loaded = false;
        bot.game.dimension = dimension;
        bot.emit('respawn');
        setTimeout(() => {
            for (const key of Object.keys(set)) delete set[key];
            bot.entity.position = new Vec3(300.5, 64, 400.5);
            loaded = true;
            bot.emit('spawn');
        }, 100);
    };
    bot.openFurnace = async () => {
        const take = async () => {
            const item = furnace.output;
            furnace.output = null;
            carried[item.name] = (carried[item.name] ?? 0) + item.count;
        };
        const window = {
            emptySlotCount: () => 30, emit() {}, items: stacks,
            inputItem: () => null, fuelItem: () => null, outputItem: () => furnace.output && { ...furnace.output },
            takeOutput: take, takeInput: take, takeFuel: take,
        };
        return bot.currentWindow = window;
    };
    bot.closeWindow = async () => { bot.currentWindow = null; };
    digging(bot);
    guardDigs(bot); // as initModes does
    rememberFurnace(bot, FURNACE, { item: 'raw_iron', output: 'iron_ingot', count: 2, per: 200, ticks: 0, placed: true });
    return bot;
}

test('collectSmelted takes its furnace along when nothing comes between', { timeout: 10000 }, async () => {
    const bot = makeBot();
    assert.equal(await skills.collectSmelted(bot), true, bot.output);
    assert.equal(bot.carried.iron_ingot, 2);
    assert.equal(bot.blockAt(FURNACE).name, 'air', 'it was dug up');
    assert.equal(furnacesAtWork(bot).length, 0);
});

test('collectSmelted ends when the portal takes the bot while it digs up its furnace', { timeout: 10000 }, async () => {
    const bot = makeBot();
    // the bot stood in the portal's cell: 60 ms into a dig of 300 ms it is in the overworld
    bot.onDigStart = () => setTimeout(() => bot.portal('overworld'), 60);
    const start = Date.now();
    assert.equal(await skills.collectSmelted(bot), true, bot.output);
    assert.ok(Date.now() - start < 5000, `it took ${Date.now() - start} ms`);
    assert.equal(bot.game.dimension, 'overworld');
    assert.equal(bot.carried.iron_ingot, 2);
    assert.match(bot.output, /Collected 2 iron_ingot/);
    assert.match(bot.output, /overworld/, 'it says where it is now');
    assert.equal(bot.targetDigBlock, null);
});

test('a dig ends as an aborted one when the bot is taken to another world in the middle of it', { timeout: 10000 }, async () => {
    const bot = makeBot();
    bot.onDigStart = () => setTimeout(() => bot.portal('overworld'), 60);
    await assert.rejects(bot.dig(bot.blockAt(FURNACE), true), /Digging aborted/);
});

test('collectSmelted in another world than its furnace ends at once, and says where the furnace is', { timeout: 10000 }, async () => {
    const bot = makeBot();
    bot.portal('overworld'); // in the step before, as the bot slipped through while it mined
    await new Promise(resolve => setTimeout(resolve, 150));
    const start = Date.now();
    assert.equal(await skills.collectSmelted(bot), false);
    assert.ok(Date.now() - start < 500, `it took ${Date.now() - start} ms`);
    assert.match(bot.output, /you are in overworld, and your furnace at work is in the_nether/);
    assert.match(bot.output, /enterNetherPortal/);
    assert.equal(furnacesAtWork(bot).length, 1, 'it is still to be fetched');
});
