import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Vec3 from 'vec3';
import minecraftData from 'minecraft-data';
import { getCommand } from '../../src/agent/commands/index.js';
import { useVersion } from '../../src/utils/mcdata.js';
import {
    installSenses, compassName, sideName, facing, direction, breath, recentHits, lastDeath, isDead, untilAlive,
} from '../../src/agent/library/senses.js';

useVersion('1.21.6');
const mcData = minecraftData('1.21.6');
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// a body in a small world of its own: blocks by "x,y,z", and air everywhere else
function fakeBot({ position = [0.5, 64, 0.5], yaw = 0, pitch = 0, blocks = {}, entities = [], slots = {}, ...rest } = {}) {
    const bot = new EventEmitter();
    const blockAt = (pos) => {
        const name = blocks[`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`] ?? 'air';
        return { name, metadata: 0, type: mcData.blocksByName[name].id, boundingBox: mcData.blocksByName[name].boundingBox, position: new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)), getProperties: () => ({}) };
    };
    const me = { id: 1, type: 'player', name: 'player', username: 'bot', position: new Vec3(...position), yaw, pitch, metadata: [0, 300], effects: {} };
    const items = Array(46).fill(null);
    for (const [slot, item] of Object.entries(slots)) items[slot] = { count: 1, ...item };
    return Object.assign(bot, {
        username: 'bot', registry: mcData, entity: me, _client: new EventEmitter(),
        entities: Object.fromEntries([me, ...entities.map(e => ({ type: 'hostile', metadata: [], ...e, position: new Vec3(...e.position) }))].map(e => [e.id, e])),
        health: 20, food: 20, rainState: 0, thunderState: 0, time: { timeOfDay: 1000 }, game: { gameMode: 'survival', dimension: 'overworld' },
        blockAt, world: { getBiome: () => 0 },
        findBlocks: ({ maxDistance }) => Object.keys(blocks).map(key => new Vec3(...key.split(',').map(Number)))
            .filter(pos => pos.distanceTo(me.position) <= maxDistance).sort((a, b) => a.distanceTo(me.position) - b.distanceTo(me.position)),
        inventory: { slots: items, items: () => items.filter(Boolean), emptySlotCount: () => 30 },
        heldItem: null, getEquipmentDestSlot: () => 45,
        modes: { getJson: () => ({ self_preservation: true, cowardice: false }), getMiniDocs: () => 'Agent Modes:' },
        ...rest,
    });
}
const query = (name, bot, ...args) => getCommand(name).perform({ name: 'bot', bot, isIdle: () => true, actions: {} }, ...args);

test('headings and sides agree with what was measured on a server', () => {
    // research/lab: yaw as mineflayer had it, and the compass direction checked in the world
    assert.equal(facing(fakeBot({ yaw: 0 })), 'north');
    assert.equal(facing(fakeBot({ yaw: -0.9477137838326666, pitch: 0.5654866776461276 })), 'north-east, looking 32 degrees up');
    assert.equal(facing(fakeBot({ yaw: 4.71238898038469 })), 'east');
    assert.equal(facing(fakeBot({ yaw: 0.6283185307179586 })), 'north-west');
    assert.deepEqual([0, 90, 180, 270, 359, -45].map(compassName), ['north', 'east', 'south', 'west', 'north', 'north-west']);
    assert.deepEqual([0, 45, 90, 135, 180, -45, -90, -135, 270].map(sideName),
        ['ahead', 'ahead-right', 'right', 'behind-right', 'behind', 'ahead-left', 'left', 'behind-left', 'left']);
});

test('says where a thing is from the body', () => {
    // the creeper of moment-03 and the dragon of moment-09
    assert.equal(direction(fakeBot({ position: [175.5, 77, -141.5], yaw: 4.71238898038469 }), new Vec3(171.5, 77, -142)), 'behind (west)');
    assert.equal(direction(fakeBot({ position: [25.42, 57, 29.98], yaw: 0.6283185307179586 }), new Vec3(8.04, 82.31, 21.69)), 'ahead-left (north-west), 25 up');
    assert.equal(direction(fakeBot(), new Vec3(0.5, 60, 0.5)), 'straight below, 4 down');
    assert.equal(direction(fakeBot(), new Vec3(0.6, 64, 0.5)), 'here');
});

test('stats tell which way the bot faces, and never 0 health for a bot that is alive', () => {
    const stats = query('!stats', fakeBot({ yaw: Math.PI / 2, health: 0.4, food: 5 }));
    assert.match(stats, /z: 0\.50, facing west\n/);
    assert.match(stats, /Health: 0\.4 \/ 20/);
    assert.match(stats, /Hunger: 5 \/ 20 \(too low to heal or sprint\)/);
    assert.match(stats, /Dimension: overworld/);
    assert.match(stats, /monsters come out in 10 min/);
    assert.match(stats, /Agent Modes ON: self_preservation\. OFF: cowardice\./);
    assert.doesNotMatch(stats, /- (Air|Hurt|Effects|Died):/); // nothing to say costs nothing
});

test('stats end with the run clock, and say nothing of it when there is none', () => {
    const stats = (bank) => getCommand('!stats').perform({ name: 'bot', bot: fakeBot(), bank, isIdle: () => true, actions: {} });
    assert.match(stats({ clockLine: () => 'Run clock 34:10. More.' }), /Agent Modes ON: .*\n- Run clock 34:10\. More\.\n\n$/);
    assert.match(stats({ clockLine: () => '' }), /Agent Modes ON: .*\n\n$/);
});

test('stats tell how long the air lasts and where there is more', () => {
    const blocks = {};
    for (let y = 60; y < 70; y++) blocks[`0,${y},0`] = 'water';
    const bot = fakeBot({ blocks });
    bot.entity.metadata[1] = 60;
    assert.match(query('!stats', bot), /Air: 4 \/ 20, HEAD UNDER WATER, you drown in about 4 s, air 5 above your head/);
    blocks['0,68,0'] = 'stone';
    assert.match(breath(bot), /no air straight up, stone 3 above your head/);
    bot.entity.metadata[1] = -5;
    assert.match(breath(bot), /^0 \/ 20, HEAD UNDER WATER, DROWNING/);
    assert.equal(breath(fakeBot()), '');
    blocks['0,68,0'] = 'lava';
    assert.match(breath(bot), /no air straight up, lava 3 above your head/);
    bot.entity.effects = { 12: { id: 12, amplifier: 0 } }; // water breathing
    assert.equal(breath(bot), '0 / 20, head under water, but an effect lets you breathe there');
    bot.entity.effects = {};
    blocks['0,65,0'] = 'bubble_column'; // the head is in it, and breathes
    assert.equal(breath(bot), '0 / 20, coming back');
});

test('a hit is told with what did it, how much it took and where that is now', () => {
    const bot = fakeBot({ entities: [{ id: 7, name: 'zombie', position: [0.5, 64, 2.5] }] });
    installSenses(bot);
    bot._client.emit('registry_data', { id: 'minecraft:damage_type', entries: [{ key: 'minecraft:drown' }, { key: 'minecraft:mob_attack' }] });
    const hurt = (health, packet) => {
        if (packet) bot._client.emit('damage_event', { entityId: 1, sourceCauseId: 0, ...packet });
        bot.health = health;
        bot.emit('health');
    };
    hurt(20);
    assert.equal(recentHits(bot), '');
    hurt(17, { sourceTypeId: 1, sourceCauseId: 8 });
    hurt(14.5, { sourceTypeId: 1, sourceCauseId: 8 });
    assert.equal(recentHits(bot), 'lost 5.5 health to zombie (id 7) in 2 hits, the last 0 s ago, now 2 away behind (south)');
    hurt(15); // healing is no hit
    hurt(13, { sourceTypeId: 0 });
    assert.match(query('!stats', bot), /- Hurt: lost 2 health to drowning 0 s ago; lost 5\.5 health to zombie/);
    delete bot.entities[7];
    assert.match(recentHits(bot), /zombie \(id 7\).*now gone$/);
    bot._client.emit('damage_event', { entityId: 99, sourceTypeId: 1, sourceCauseId: 0 }); // somebody else's
    assert.match(recentHits(bot), /^lost 2 health to drowning/);
});

test('the log says once what hurts the bot and where, and again when it is something else', (t) => {
    const told = [];
    t.mock.method(console, 'log', (text) => { if (/^hurt /.test(text)) told.push(text); });
    const bot = fakeBot({ blocks: { '0,63,0': 'netherrack' } });
    installSenses(bot);
    bot._client.emit('registry_data', { id: 'minecraft:damage_type', entries: [{ key: 'minecraft:on_fire' }, { key: 'minecraft:lava' }] });
    const hurt = (health, sourceTypeId) => { bot._client.emit('damage_event', { entityId: 1, sourceCauseId: 0, sourceTypeId }); bot.health = health; bot.emit('health'); };
    bot.emit('health');
    hurt(16, 1);
    hurt(15, 0);
    hurt(14, 0);
    assert.deepEqual(told, ['hurt bot: by lava, 16 health, at (0, 64, 0) in overworld, on netherrack', 'hurt bot: by burning, 15 health, at (0, 64, 0) in overworld, on netherrack']);
});

test('after a death a prompt waits for the new body', async () => {
    const bot = fakeBot({ position: [38.5, 62, -53.5] });
    installSenses(bot);
    await untilAlive(bot); // alive: no wait
    bot.health = 2;
    bot.emit('health');
    bot._client.emit('death_combat_event', {}); // comes before the health of 0
    assert.equal(isDead(bot), true);
    let done = false;
    const waiting = untilAlive(bot).then(() => { done = true; });
    bot.health = 0;
    bot.emit('health');
    bot.emit('death');
    bot.emit('forcedMove'); // a last push of the old body
    bot.emit('respawn');
    bot.health = 20;
    bot.emit('health');
    await sleep(300);
    assert.equal(done, false, 'it did not wait for the new place');
    bot.entity.position = new Vec3(0.5, 70, 0.5);
    bot.emit('forcedMove');
    await waiting;
    assert.equal(isDead(bot), false);
    assert.equal(recentHits(bot), '', 'the new body is told of the blow that killed the old one');
    assert.match(lastDeath(bot), /^\d s ago at \(38, 62, -54\) in the overworld$/);
    bot.game.dimension = 'the_end';
    bot.emit('death');
    assert.match(lastDeath(bot), /in the end$/);
});

test('stats name the effects on the bot, with their level', () => {
    const bot = fakeBot();
    bot.entity.effects = { 18: { id: 18, amplifier: 1 }, 1: { id: 1, amplifier: 0 } };
    assert.match(query('!stats', bot), /- Effects: Slowness, Poison 2\n/);
});

test('a bot that is kept dead does not hold the prompt for ever', async () => {
    const bot = fakeBot();
    installSenses(bot);
    bot.emit('death');
    const start = Date.now();
    await untilAlive(bot, 200);
    assert.ok(Date.now() - start < 1000);
});

test('entities come with their side and what they mean, the enemies first', async () => {
    const swelling = [];
    swelling[16] = 1;
    const entities = await query('!entities', fakeBot({ entities: [
        { id: 2, name: 'cow', type: 'animal', position: [1.5, 64, 0.5] },
        { id: 3, name: 'creeper', position: [0.5, 64, 4.5], metadata: swelling },
        { id: 4, name: 'zombified_piglin', position: [0.5, 64, -5.5] },
    ] }));
    assert.match(entities, /1 creeper\(s\), HOSTILE, ABOUT TO EXPLODE: id 3 at \(0, 64, 4\), 4 away, behind \(south\)/);
    assert.match(entities, /1 zombified_piglin\(s\), neutral until provoked: id 4 .*ahead \(north\)/);
    assert.match(entities, /1 cow\(s\): id 2/);
    assert.ok(entities.indexOf('creeper') < entities.indexOf('cow'));
});

test('of a herd, the ones that are after the bot are listed, and the calm ones left out are not called further away', async () => {
    const angry = [];
    angry[15] = 4;
    const entities = await query('!entities', fakeBot({ entities: [
        { id: 2, name: 'zombified_piglin', position: [2.5, 64, 0.5] },
        ...[3, 4, 5, 6, 7, 8].map(id => ({ id, name: 'zombified_piglin', position: [id + 10.5, 64, 0.5], metadata: angry })),
    ] }));
    assert.match(entities, /7 zombified_piglin\(s\): id 3, HOSTILE at /);
    assert.doesNotMatch(entities, /id 2,/);
    assert.match(entities, /, and 1 more, the nearest 2 away\n/);
});

test('an entity that blocks hide is told apart from one in the open', async () => {
    const wall = (from, way, length) => way.x > 0.5 ? { name: 'stone' } : null; // to the east of the bot
    const entities = await query('!entities', fakeBot({ world: { getBiome: () => 0, raycast: wall }, entities: [
        { id: 2, name: 'skeleton', position: [8.5, 64, 0.5] }, { id: 3, name: 'zombie', position: [-7.5, 64, 0.5] },
    ] }));
    assert.match(entities, /skeleton\(s\), HOSTILE: id 2 .*right \(east\), behind blocks/);
    assert.match(entities, /zombie\(s\), HOSTILE: id 3 .*left \(west\)\n/);
});

test('the dragon and its crystals are told at any distance, with its health and what it is doing', async () => {
    const dragon = [];
    dragon[9] = 142;
    dragon[16] = 5;
    const entities = await query('!entities', fakeBot({ entities: [
        { id: 5, name: 'ender_dragon', type: 'mob', position: [82.5, 70, 0.5], metadata: dragon },
        { id: 6, name: 'end_crystal', type: 'other', position: [0.5, 100, -47.5] },
        { id: 7, name: 'enderman', position: [60.5, 64, 0.5] },
    ] }));
    assert.match(entities, /ender_dragon\(s\), HOSTILE: id 5, 142 \/ 200 health, PERCHED at \(82, 70, 0\), 82 away, right \(east\), 6 up/);
    assert.match(entities, /end_crystal\(s\): id 6 at \(0, 100, -48\), 60 away, ahead \(north\), 36 up/);
    assert.doesNotMatch(entities, /enderman/);
});

test('the dragon\'s breath on the ground is told as a danger, in the End', async () => {
    const cloud = { id: 5, name: 'area_effect_cloud', type: 'other', position: [0.5, 64, 3.5] };
    assert.match(await query('!entities', fakeBot({ entities: [cloud], game: { gameMode: 'survival', dimension: 'the_end' } })), /area_effect_cloud\(s\), DANGER, the dragon's breath: id 5/);
    assert.doesNotMatch(await query('!entities', fakeBot({ entities: [cloud] })), /DANGER/);
});

test('lava and ores are told with their place, plain blocks by name', () => {
    const blocks = query('!nearbyBlocks', fakeBot({ yaw: Math.PI, blocks: { '0,63,0': 'stone', '1,63,0': 'dirt', '-3,63,0': 'lava', '-4,63,0': 'lava', '0,62,4': 'diamond_ore' } }));
    assert.match(blocks, /- DANGER lava \(source\): 2, nearest at \(-3, 63, 0\), 3 away, right \(west\), 1 down/);
    assert.match(blocks, /- diamond_ore: 1, nearest at \(0, 62, 4\), 4 away, ahead \(south\), 2 down/);
    assert.match(blocks, /- also within 8 blocks: stone, dirt/);
    assert.match(blocks, /- Block Below: stone/);
});

test('the inventory tells what is worn out', () => {
    const inventory = query('!inventory', fakeBot({ slots: {
        36: { name: 'iron_pickaxe', maxDurability: 250, durabilityUsed: 240 }, 37: { name: 'iron_pickaxe', maxDurability: 250, durabilityUsed: 0 },
        6: { name: 'diamond_chestplate', maxDurability: 528, durabilityUsed: 500 }, 39: { name: 'bow', maxDurability: 384, durabilityUsed: 0 }, 38: { name: 'dirt', count: 9, durabilityUsed: null },
    } }));
    assert.match(inventory, /- iron_pickaxe: 2 \(uses left: 10, 250\)/);
    assert.match(inventory, /- bow: 1\n/); // unworn
    assert.match(inventory, /- diamond_chestplate: 1 \(uses left: 28\)/);
    assert.match(inventory, /- dirt: 9\n/);
});

test('a hoglin is an enemy, an allay is not, and the dragon is one for the model but not for the reflexes', async () => {
    const { isHostile } = await import('../../src/agent/library/mobs.js');
    assert.equal(isHostile({ id: 901, name: 'hoglin', type: 'animal' }), true);
    assert.equal(isHostile({ id: 902, name: 'allay', type: 'mob' }), false);
    assert.equal(isHostile({ id: 903, name: 'ender_dragon', type: 'mob' }), false);
});
