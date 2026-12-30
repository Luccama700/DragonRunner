// Who stands at arm's length is fought before the work goes on (src/agent/combat.js), on made-up worlds. The numbers are the tests' own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import Vec3 from 'vec3';
import '../../src/agent/commands/index.js';
import { useVersion } from '../../src/utils/mcdata.js';
import { avoidEnemies } from '../../src/agent/library/skills.js';
import { combat, atHand, fightsAtLast, guardDigs, standOff } from '../../src/agent/combat.js';

useVersion('1.21.6');
const registry = createRequire(import.meta.url)('minecraft-data')('1.21.6');
const item = (name, count = 1) => ({ name, count, type: registry.itemsByName[name].id });
const mob = (id, name, x, z = 0.5, fuse = -1) => ({ id, name, type: 'hostile', position: new Vec3(x, 0, z), height: registry.entitiesByName[name].height, width: registry.entitiesByName[name].width, isValid: true, metadata: name === 'creeper' ? { 16: fuse } : {} });

/** A bot at one end of a tunnel two high and five long, everything else rock. A mob dies at the fourth blow. */
function makeBot(mobs, { dimension = 'overworld', sword = true, health = 14, paused = [], shield = true, aggression = false, sees = true } = {}) {
    const bot = new EventEmitter(), items = [...(sword ? [item('iron_sword')] : []), item('iron_pickaxe'), item('cobblestone', 64)];
    const blockAt = (p) => {
        const [x, y, z] = [p.x, p.y, p.z].map(Math.floor), air = z === 0 && x >= 0 && x <= 4 && (y === 0 || y === 1);
        return { name: air ? 'air' : 'stone', type: air ? 0 : 1, boundingBox: air ? 'empty' : 'block', position: new Vec3(x, y, z), shapes: air ? [] : [[0, 0, 0, 1, 1, 1]], getProperties: () => ({}) };
    };
    Object.assign(bot, {
        health, food: 20, registry, output: '', game: { gameMode: 'survival', dimension }, lastDamageTime: Date.now(), interrupt_code: false, blockAt, log: [],
        entity: { id: 0, position: new Vec3(0.5, 0, 0.5), height: 1.8, onGround: true, effects: {} }, entities: Object.fromEntries(mobs.map(m => [m.id, m])),
        inventory: { items: () => items, slots: shield ? Object.assign([], { 45: item('shield') }) : [] }, heldItem: items.find(i => i.name === 'iron_pickaxe'), targetDigBlock: null,
        equip: async (i) => { bot.heldItem = i; }, lookAt: async () => {}, activateItem: () => bot.log.push('shield up'), deactivateItem: () => bot.log.push('shield down'),
        pathfinder: { isBuilding: () => false, getPathTo: async () => ({ status: 'noPath', path: [] }) }, world: { raycast: () => sees ? null : {} },
        nearestEntity: (fits = () => true) => Object.values(bot.entities).filter(fits).sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0] ?? null,
        attack: (target) => { bot.log.push(`${target.name}: ${bot.heldItem.name}`); target.left = (target.left ?? 4) - 1; if (target.left <= 0) delete bot.entities[target.id]; },
        dig: async (block) => { bot.log.push(`dig with ${bot.heldItem.name}`); return block; }, stopDigging: () => {},
        modes: { round: 0, isPaused: (m) => paused.includes(m), isOn: (m) => m === 'aggression' ? aggression : m !== 'cowardice' },
    });
    combat.strike_at = 0;
    return bot;
}
const blows = (bot) => bot.log.filter(line => /: /.test(line));
/** One round of the modes for a bot that is digging. */
async function round(bot) {
    const agent = { bot, isIdle: () => false, actions: { currentActionLabel: 'action:getReadyForNether' } };
    Object.assign(combat, { action: 'action:getReadyForNether', action_since: Date.now() - 9000, strike_at: 0, seen_at: [] });
    bot.targetDigBlock = {};
    return await combat.work(agent);
}

test('a zombie at arm\'s length is hit in passing, with a creeper within six blocks as well as without one', async () => {
    for (const others of [[], [mob(2, 'creeper', 4.5)], [mob(2, 'creeper', 0.5, 4.5)]]) {
        const bot = makeBot([mob(1, 'zombie', 1.6), ...others]);
        assert.equal(await round(bot), null);
        assert.deepEqual(blows(bot), ['zombie: iron_pickaxe'], `${others.length} creeper`);
    }
    const lit = makeBot([mob(1, 'zombie', 1.6), mob(2, 'creeper', 4.5, 0.5, 1)]);
    await round(lit);
    assert.deepEqual(blows(lit), [], 'a fuse that burns has the shield and the eyes');
});

test('with a creeper near it hits the zombie at its side and does not go to the creeper, aggression on or off, shield or none', async () => {
    for (const aggression of [false, true]) for (const shield of [false, true]) {
        const bot = makeBot([mob(1, 'zombie', 1.6), mob(2, 'creeper', 4.4)], { aggression, shield });
        assert.equal(await round(bot), null, `aggression ${aggression}, shield ${shield}`);
        assert.deepEqual(blows(bot), ['zombie: iron_pickaxe']);
        const alone = await round(makeBot([mob(2, 'creeper', 4.4)], { aggression, shield }));
        assert.equal(alone?.message ?? null, shield ? null : 'A creeper! Getting away from it.');
        const behind_rock = await round(makeBot([mob(2, 'creeper', 0.5, 3.5)], { aggression, shield, sees: false }));
        assert.equal(behind_rock, null, 'one that does not see it lights no fuse');
    }
    const nether = await round(makeBot([mob(1, 'zombie', 1.6), mob(2, 'creeper', 4.4)], { aggression: true, dimension: 'the_nether' }));
    assert.equal(nether?.message, 'Fighting creeper!', 'as before');
});

test('before a dig it kills who is hurting it, with the sword and the shield, and then digs with its tool', async () => {
    const bot = makeBot([mob(1, 'zombie', 1.6)]);
    guardDigs(bot);
    assert.equal(await bot.dig('ore'), 'ore');
    assert.deepEqual(blows(bot), Array(4).fill('zombie: iron_sword'));
    assert.equal(bot.log.at(-1), 'dig with iron_pickaxe');
    assert.ok(bot.log.indexOf('shield up') < bot.log.indexOf('dig with iron_pickaxe') && bot.log.lastIndexOf('shield down') > bot.log.lastIndexOf('shield up'));
});

test('a dig goes on at once when nobody hurt it, the modes are paused, no sword is there or a fuse burns', async () => {
    const calm = makeBot([mob(1, 'zombie', 1.6)]); calm.lastDamageTime = Date.now() - 5000;
    for (const bot of [calm, makeBot([mob(1, 'zombie', 1.6)], { paused: ['self_defense'] }), makeBot([mob(1, 'zombie', 1.6)], { sword: false }),
        makeBot([mob(1, 'zombie', 1.6), mob(2, 'creeper', 3.5, 0.5, 1)]), makeBot([mob(1, 'silverfish', 1.4)])]) {
        guardDigs(bot);
        await bot.dig('ore');
        assert.deepEqual(bot.log, ['dig with iron_pickaxe']);
    }
});

test('a dig that is stopped while it stands off a mob does not begin later', async () => {
    const bot = makeBot([mob(1, 'zombie', 1.6)]);
    guardDigs(bot);
    const dig = bot.dig('ore');
    bot.stopDigging();
    await assert.rejects(dig, /Digging aborted/);
    assert.ok(!bot.log.some(line => /^dig/.test(line)));
});

test('in the End and in the Nether nothing of it runs', async () => {
    for (const dimension of ['the_end', 'the_nether']) {
        const make = () => makeBot([mob(1, 'zombie', 1.6), mob(2, 'creeper', 4.5)], { dimension });
        const bot = make();
        assert.deepEqual([atHand(bot), fightsAtLast(bot)], [[], false]);
        guardDigs(bot);
        await bot.standOff();
        await bot.dig('ore');
        assert.deepEqual(bot.log, ['dig with iron_pickaxe']);
        const busy = make();
        await round(busy);
        assert.deepEqual(blows(busy), [], 'as before');
    }
});

test('at the last resort one or two are fought, three are not, nor with a fuse burning or no sword', () => {
    const near = [mob(1, 'zombie', 1.6), mob(2, 'zombie', 1.5), mob(3, 'zombie', 1.4)];
    assert.deepEqual([1, 2, 3].map(n => fightsAtLast(makeBot(near.slice(0, n)))), [true, true, false]);
    assert.equal(fightsAtLast(makeBot([near[0], mob(4, 'creeper', 3.5, 0.5, 1)])), false);
    assert.equal(fightsAtLast(makeBot([near[0], mob(4, 'creeper', 4.5)])), true);
    assert.equal(fightsAtLast(makeBot(near.slice(0, 1), { sword: false })), false);
});

test('a mob that stands near and does not come is not waited for', async () => {
    const bot = makeBot([mob(1, 'zombie', 3.4)]), start = Date.now();
    assert.equal(await standOff(bot), false);
    assert.ok(Date.now() - start < 3500);
});

test('with nowhere to run a flight does at once what it was given for that, and without it stands as before', async () => {
    const flee = async (cornered) => {
        const bot = makeBot([mob(2, 'creeper', 4.4)], { shield: false }), start = Date.now();
        Object.assign(bot.modes, { pause() {}, unpause() {} });
        Object.assign(bot, { setControlState() {}, getControlState: () => false, clearControlStates() {}, supportFeature: () => true, getEquipmentDestSlot: (where) => where === 'off-hand' ? 45 : 36 });
        Object.assign(bot.pathfinder, { setGoal() {}, setMovements() {}, bestHarvestTool: () => null });
        let at = null, times = 0;
        await avoidEnemies(bot, 12, 1.5, cornered ? async () => { at ??= Date.now() - start; times++; } : null);
        return [at, times];
    };
    const [at, times] = await flee(true);
    assert.ok(at !== null && at < 300, `after ${at} ms`);
    assert.equal(times, 1, 'not again and again');
    assert.deepEqual(await flee(false), [null, 0]);
});
