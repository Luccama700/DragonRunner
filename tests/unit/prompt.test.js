import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import Vec3 from 'vec3';
import minecraftData from 'minecraft-data';
import { Prompter } from '../../src/models/prompter.js';
import { installSenses } from '../../src/agent/library/senses.js';
import { useVersion } from '../../src/utils/mcdata.js';

useVersion('1.21.6');
const profile = JSON.parse(readFileSync(new URL('../../profiles/speedrunner.json', import.meta.url), 'utf8'));

// a prompter without its models, on an agent that stands on nothing in an empty world
function fakePrompter(sendRequest) {
    const bot = Object.assign(new EventEmitter(), {
        registry: minecraftData('1.21.6'), _client: new EventEmitter(), entity: { id: 1, position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0, metadata: [0, 300], effects: {} }, entities: {},
        health: 20, food: 20, rainState: 0, thunderState: 0, time: { timeOfDay: 1000 }, game: { gameMode: 'survival', dimension: 'overworld' },
        blockAt: (position) => ({ name: 'air', boundingBox: 'empty', position }), findBlocks: () => [], world: { getBiome: () => 0 },
        inventory: { slots: Array(46).fill(null), items: () => [], emptySlotCount: () => 36 }, heldItem: null, getEquipmentDestSlot: () => 45,
        modes: { getJson: () => ({ self_preservation: true }) },
    });
    installSenses(bot);
    const agent = { name: 'tester', bot, isIdle: () => true, actions: {}, self_prompter: { isStopped: () => false, prompt: 'Kill the dragon.' },
        history: { memory: 'I slept well.', max_memory_chars: 4000, notes: () => ({ home: '1 64 1' }) },
        bank: { promptBlock: () => '- home: 1 64 1' } };
    return Object.assign(Object.create(Prompter.prototype), { agent, profile, cooldown: 0, last_prompt_time: 0, chat_model: { sendRequest } });
}

test('the speedrunner prompt has what stays the same first and the body last, with nothing left unfilled', async () => {
    let sent = null;
    const prompter = fakePrompter(async (messages, prompt) => { sent = prompt; return 'ok'; });
    assert.equal(await prompter.promptConvo([]), 'ok');
    assert.doesNotMatch(sent, /\$[A-Z_]+/);
    const order = ['You are tester', 'Kill the dragon.', '*COMMAND DOCS', '- home: 1 64 1', 'I slept well.', 'STATS\n- Position', 'NEARBY_ENTITIES:', 'NEARBY_BLOCKS:', 'INVENTORY: Nothing'].map(text => sent.indexOf(text));
    assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), `out of order: ${order}`);
    assert.match(sent, /facing north/);
});

test('a prompt asked for at the moment of death describes the new body', async () => {
    let sent = null;
    const prompter = fakePrompter(async (messages, prompt) => { sent = prompt; return 'ok'; });
    const bot = prompter.agent.bot;
    bot.health = 2;
    bot._client.emit('death_combat_event', {});
    const answer = prompter.promptConvo([]);
    setTimeout(() => {
        bot.health = 0;
        bot.emit('health');
        bot.emit('respawn');
        bot.entity.position = new Vec3(100.5, 70, 100.5);
        bot.emit('forcedMove');
        bot.health = 20;
        bot.emit('health');
    }, 100);
    await answer;
    assert.match(sent, /Position: x: 100\.50/);
    assert.match(sent, /Health: 20 \/ 20/);
});

test('a model that can not be reached is asked again, and its failure is no answer', async () => {
    const answers = ['My brain disconnected, try again.', 'My brain disconnected, try again.', 'My brain disconnected, try again.', 'My brain disconnected, try again.', 'On it.'];
    const make = (active) => {
        let asked = 0;
        const prompter = fakePrompter(async () => answers[asked++]);
        Object.assign(prompter, { outage_ms: 1, asked: () => asked });
        prompter.agent.self_prompter.isActive = () => active;
        return prompter;
    };
    const working = make(true);
    assert.equal(await working.promptConvo([]), 'On it.');
    assert.equal(working.asked(), 5);
    // a player who asks something is told after three
    const talking = make(false);
    assert.match(await talking.promptConvo([]), /disconnected/);
    assert.equal(talking.asked(), 3);
});
