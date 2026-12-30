// After the dragon's death: no item is gone for while its last breath lies about. Before it everything is as it was.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { Vec3 } from 'vec3';
import prismarineRegistry from 'prismarine-registry';
import { initModes, lastBreathLies } from '../../src/agent/modes.js';

const registry = prismarineRegistry('1.21.1');
const cloud = (x, z, radius = 5) => ({ id: 50, name: 'area_effect_cloud', position: new Vec3(x, 60, z), metadata: { 8: radius } });
const dragon = (health, phase) => ({ id: 60, name: 'ender_dragon', position: new Vec3(0, 65, 0), metadata: { 9: health, 16: phase } });
const drop = (x, z) => ({ id: 70, name: 'item', position: new Vec3(x, 60, z), metadata: {} });

function endBot(entities, dimension = 'the_end') {
    const bot = Object.assign(new EventEmitter(), {
        registry, version: registry.version.minecraftVersion, game: { dimension, gameMode: 'survival' }, entity: { id: 1, position: new Vec3(0.5, 60, 7.5), effects: {}, metadata: {} },
        health: 20, food: 20, output: '', interrupt_code: false, blockAt: () => null, look() {}, lookAt() {},
        inventory: { items: () => [], slots: [], emptySlotCount: () => 20 },
        pathfinder: { getPathTo: async () => ({ status: 'success' }), setGoal() {} },
    });
    bot.entities = Object.fromEntries([bot.entity, ...entities].map(e => [e.id, e]));
    bot.nearestEntity = (match = () => true) => Object.values(bot.entities).filter(e => e !== bot.entity && match(e))
        .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0] ?? null;
    return bot;
}

test('the last breath: from the death of the dragon until no cloud lies near, 20 s at most', () => {
    for (const [health, phase, how] of [[0, 5, 'killed as it sat'], [1, 9, 'killed in flight']]) {
        const memory = {}, bot = endBot([dragon(health, phase), cloud(0.5, 4)]);
        assert.equal(lastBreathLies(bot, memory, 1000), true, how);
        delete bot.entities[60]; // it is gone after 10 s, and the rule still knows of it
        assert.equal(lastBreathLies(bot, memory, 12000), true);
        assert.equal(lastBreathLies(bot, memory, 21001), false, 'not for ever');
        assert.equal(lastBreathLies(bot, memory, 15000), true);
        delete bot.entities[50];
        assert.equal(lastBreathLies(bot, memory, 15000), false, 'no cloud, nothing to wait for');
        bot.entities[50] = cloud(0.5, 30);
        assert.equal(lastBreathLies(bot, memory, 15000), false, 'a cloud far off is none');
        bot.entities[60] = dragon(200, 0);
        bot.entities[50] = cloud(0.5, 4);
        assert.equal(lastBreathLies(bot, memory, 15500), false, 'a new dragon that lives');
    }
});

test('nothing of it while the dragon lives, where none was seen to die, and outside the End', () => {
    for (let phase = 0; phase <= 8; phase++) assert.equal(lastBreathLies(endBot([dragon(0.5, phase), cloud(0.5, 4)]), {}), false, `phase ${phase}`);
    assert.equal(lastBreathLies(endBot([{ ...dragon(0, 5), metadata: {} }, cloud(0.5, 4)]), {}), false, 'health not known');
    assert.equal(lastBreathLies(endBot([cloud(0.5, 4)]), {}), false);
    assert.equal(lastBreathLies(endBot([dragon(0, 9), cloud(0.5, 4)], 'overworld'), {}), false);
});

test('the mode itself: with the dragon alive it goes for the item as before, with it just dead not until the breath is gone', async () => {
    const goes = async (entities, after = () => {}) => {
        const started = [], bot = endBot(entities);
        const agent = { bot, shut_up: true, isIdle: () => true, prompter: { getInitModes: () => null }, self_prompter: { isActive: () => false },
            actions: { waiting: false, executing: false, currentActionLabel: '', runAction: async (label) => { started.push(label); return { message: '', interrupted: false }; } } };
        initModes(agent);
        for (const { name } of bot.modes.getList()) { bot.modes.setOn(name, name === 'item_collecting'); }
        const rounds = async (ms) => { for (const end = Date.now() + ms; Date.now() < end;) { await bot.modes.update(); await new Promise(resolve => setTimeout(resolve, 50)); } };
        await rounds(2400); // an item is gone for two seconds after it was noticed
        const first = started.includes('mode:item_collecting');
        after(bot);
        await rounds(2400);
        return [first, started.includes('mode:item_collecting')];
    };
    const { log } = console;
    console.log = () => {};
    try {
        assert.deepEqual(await goes([dragon(100, 5), cloud(0.5, 4), drop(0.5, 1)]), [true, true], 'the dragon alive');
        assert.deepEqual(await goes([dragon(0, 5), cloud(0.5, 4), { ...drop(0.5, 1), id: 71 }], bot => { delete bot.entities[50]; }), [false, true], 'the dragon just dead');
    } finally { console.log = log; }
});
