import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { canSeal, caveWay, fillersOf, closeIn, crowdNear, digsClosed, gaps, goClosed, goesOpen, walksTooWeak, isBad, noteBad, offMagma, inWater, isDeep, isFatigued, isRoomy, letGo, lidOn, outOfWater, peekOut, shakeFatigue, caveBeside, stepIn } from '../../src/agent/library/closed.js';
import { lavaPools } from '../../src/agent/library/obsidian.js';
import minecraftData from 'minecraft-data';
import { watchFurnaces } from '../../src/agent/library/smelting.js';
import { asideFrom, awayFromBad, heardLava, legHalt, nextLook, searchBelow, sealsLeg, wayOut, LAVA_PULL, LAVA_DOWN } from '../../src/agent/library/search.js';
import { fillerOf } from '../../src/agent/library/digging.js';
import { ballsToClay, cutHere, firstStones, nearCave, nextStep, noteCaves, stoneRound, takeUpOvens, walledByOvens, wayOn, swordFrom, underWay } from '../../src/agent/library/start.js';

// rock up to y 63 with holes in it, the bot at the foot of a shaft
function deepBot({ feet = new Vec3(0, 20, 0), hole = ({ x, y, z }) => x === 0 && z === 0 && y >= 20, blocks = 64, answers = true } = {}) {
    const put = new Map();
    const bot = {
        output: '', interrupt_code: false, blocks_sent: [], entity: { position: feet.offset(0.5, 0, 0.5), onGround: true }, entities: {}, game: { dimension: 'overworld' }, put, heldItem: null,
        inventory: { items: () => blocks ? [{ name: 'cobblestone', count: blocks }] : [] },
        blockAt: (at) => {
            const cell = at.floored(), name = put.get(cell.toString()) ?? (cell.y >= 64 || hole(cell) ? 'air' : 'stone');
            return { name, boundingBox: name === 'air' ? 'empty' : 'block', position: cell };
        },
        equip: (item) => { bot.heldItem = item; return Promise.resolve(); },
        placeBlock: (against, face) => answers ? Promise.resolve(put.set(against.position.plus(face).toString(), 'cobblestone')) : new Promise(() => {}),
    };
    return bot;
}

test('closed tries that got nowhere lead well away in a walled tunnel, and never into caves on foot', () => {
    const ways = (open) => Array.from({ length: 12 }, (_, stuck) => wayOut(stuck, open));
    assert.deepEqual(ways(false).slice(0, 9), ['closed', 'closed', 'closed', 'away', 'away', 'away', 'away', 'closed', 'closed']);
    assert.ok(!ways(false).includes('walk'), 'however often it got nowhere');
    assert.ok(ways(true).every(way => way === 'walk'));
});

test('where nothing is left to do a bot without shield and chestplate goes on closed, over every path', async () => {
    for (const deep of [true, false]) for (const sealable of [true, false]) for (const day of [true, false]) {
        const way = wayOn({ deep, sealable, day, armed: false });
        assert.ok(deep ? ['tunnel', 'blocks'].includes(way) : way === (day ? 'land' : 'down'), `deep ${deep}, blocks ${sealable}, day ${day}: ${way}`);
        if (way === 'tunnel') assert.ok(sealable, 'and a tunnel only when it can be walled');
    }
    // nor does the search dig an open one when the blocks are gone
    const bot = deepBot({ blocks: 5 });
    Object.assign(bot, { username: 'no_blocks', inventory: { items: () => [{ name: 'cobblestone', count: 5 }, { name: 'stone_pickaxe', count: 1, maxDurability: 131, durabilityUsed: 0 }], slots: [] }, dig: () => assert.fail('it dug') });
    bot.start_search = { looked: [], shut: [], heading: 0, dug: 0 };
    assert.equal(await searchBelow(bot, () => false, 20, 5), false);
    assert.match(bot.output, /without blocks/);
});

test('the foot of an open shaft is deep, the open land and a small hollow are not', () => {
    assert.equal(isDeep(deepBot()), true);
    assert.equal(isDeep(deepBot({ feet: new Vec3(0, 64, 0) })), false);
    assert.equal(isDeep(deepBot({ feet: new Vec3(0, 60, 0), hole: ({ x, y, z }) => x === 0 && z === 0 && y >= 60 })), false);
});

test('a lid over the head from three blocks down, and a new one when a side has opened', async () => {
    const bot = deepBot(), shaft = { top: 64, lid: false };
    await lidOn(bot, 23, shaft);
    assert.deepEqual([...bot.put.keys()], ['(0, 22, 0)']);
    assert.equal(shaft.lid, true);
    await lidOn(bot, 23, shaft);
    assert.equal(bot.put.size, 1, 'no second one while the walls are whole');
    const side = deepBot({ hole: ({ x, y, z }) => (x === 0 && z === 0 && y >= 20) || (x === 1 && y === 23 && z === 0) }), old = { top: 64, lid: true };
    await lidOn(side, 23, old);
    assert.equal(side.put.get('(0, 22, 0)'), 'cobblestone');
    const high = deepBot({ feet: new Vec3(0, 62, 0), hole: ({ x, y, z }) => x === 0 && z === 0 && y >= 62 });
    await lidOn(high, 63, { top: 64, lid: false });
    assert.equal(high.put.size, 0, 'not yet at two blocks');
});

test('shut in: the lid first, then the sides, and nothing without blocks', async () => {
    const bot = deepBot({ hole: ({ y, z }) => z === 0 && (y === 20 || y === 21) || (y === 22 && z === 0) });
    assert.equal(await closeIn(bot), true);
    assert.equal([...bot.put.keys()][0], '(0, 22, 0)');
    assert.deepEqual(gaps(bot), []);
    const poor = deepBot({ blocks: 0 });
    assert.equal(await closeIn(poor), false);
});

test('a block the server does not answer for holds nobody up when the bot is cut', async () => {
    const bot = deepBot({ answers: false });
    setTimeout(() => { bot.interrupt_code = true; }, 100);
    const began = Date.now();
    await closeIn(bot);
    assert.ok(Date.now() - began < 220, `${Date.now() - began} ms`);
    const free = { interrupt_code: false };
    assert.equal(await letGo(free, Promise.resolve(7)), 7);
    assert.equal(await letGo(free, Promise.reject(new Error('refused'))), null);
});

test('no walk through a cave when it keeps to the rock, however good the cave looks', () => {
    // a cave below on the way to the level: with a small worth alone it was still gone for
    const bot = deepBot({ hole: ({ x, y, z }) => (x === 0 && z === 0 && y >= 20) || (y >= 12 && y <= 19 && Math.abs(x) < 12 && Math.abs(z) < 12) });
    const next = nextLook(bot, { looked: [], level: 12, heading: 0, worth: -Infinity });
    assert.equal(next.walk, undefined);
});

test('aside from a cave under the shaft: on as before, by another side when one is shut, and at the same height', () => {
    const bot = deepBot();
    assert.deepEqual(asideFrom(bot, 0), { dig: new Vec3(6, 20, 0), turn: 0 });
    assert.deepEqual(asideFrom(bot, 0, [new Vec3(6, 20, 0)]), { dig: new Vec3(0, 20, 6), turn: 1 });
    assert.equal(asideFrom(bot, 0, [], () => true), null);
});

test('no animals and no looking about from the deep', () => {
    const base = { have: { stone_pickaxe: 2, stone_sword: 1, oak_planks: 60, crafting_table: 1, cobblestone: 90, coal: 12 }, uses: 200, smelting: { iron: 0, food: 0, gold: 0, ready: false }, worn: [], given_up: new Set(), health: 20, day: true };
    for (const animals of [null, 10]) {
        assert.ok(['animals', 'look'].includes(nextStep({ ...base, animals, deep: false }).step));
        assert.ok(!['animals', 'look'].includes(nextStep({ ...base, animals, deep: true }).step));
    }
    const melting = { ...base, animals: null, deep: true, smelting: { iron: 4, food: 0, gold: 0, ready: false } };
    assert.equal(nextStep(melting).step, 'spare', 'the first iron is waited for, and stone pickaxes made beside it');
    assert.equal(nextStep({ ...melting, have: { ...base.have, stone_pickaxe: 6 } }).step, 'wait');
    assert.notEqual(nextStep({ ...melting, have: { ...base.have, iron_pickaxe: 1 } }).step, 'wait');
});

test('under Mining Fatigue it says so, shuts itself in and waits until it can dig again', async () => {
    const bot = deepBot({ hole: ({ x, y, z }) => z === 0 && x >= 0 && x <= 3 && (y === 20 || y === 21) });
    Object.assign(bot, { entity: { ...bot.entity, effects: { 3: { id: 3, amplifier: 2 } } }, clearControlStates: () => {}, setControlState: () => {}, lookAt: () => Promise.resolve(), modes: { isOn: () => false, pause: () => {} } });
    assert.equal(isFatigued(bot), true);
    setTimeout(() => { bot.entity.effects = {}; }, 1500);
    assert.equal(await shakeFatigue(bot, []), true);
    assert.match(bot.output, /MINING FATIGUE at \(0, 20, 0\).*sea monument/);
    assert.deepEqual(gaps(bot), []);
    assert.equal(isFatigued({ entity: {} }), false);
});

// a hole of five blocks, earth on top and stone from y 60 down, as a bot with a wooden pickaxe digs it for its first stone
function holeBot({ water = null } = {}) {
    const dug = new Set(), bot = deepBot({ feet: new Vec3(0, 59, 0), hole: ({ x, y, z }) => x === 0 && z === 0 && y >= 59 });
    let cobble = 0;
    const name = (cell) => cell.y >= 64 || (cell.x === 0 && cell.z === 0 && cell.y >= 59) || dug.has(cell.toString()) ? 'air' : water?.(cell) ? 'water' : cell.y > 60 ? 'dirt' : 'stone';
    bot.blockAt = (at) => { const cell = at.floored(), is = name(cell); return { name: is, boundingBox: /air|water/.test(is) ? 'empty' : 'block', position: cell }; };
    bot.inventory.items = () => [{ name: 'wooden_pickaxe', count: 1 }, ...(cobble ? [{ name: 'cobblestone', count: cobble }] : [])];
    Object.defineProperty(bot.inventory, 'slots', { get: () => bot.inventory.items() });
    const take = (cell) => { if (name(cell) === 'stone') cobble++; dug.add(cell.toString()); return true; };
    const moves = { dig: cell => Promise.resolve(take(cell)), gather: () => Promise.resolve(), down: () => { take(bot.entity.position.floored().offset(0, -1, 0)); bot.entity.position = bot.entity.position.offset(0, -1, 0); return Promise.resolve(true); } };
    return { bot, dug, moves, cobble: () => cobble };
}

test('the first stone comes out of the walls of its hole, without a way and hardly deeper', async () => {
    const { bot, moves, cobble } = holeBot();
    assert.equal(await stoneRound(bot, 8, Date.now() + 5000, moves), true);
    assert.equal(cobble(), 8);
    assert.ok(bot.entity.position.y >= 58, `at ${bot.entity.position.y}`);
});

test('without armour and without blocks nobody walks through a cave, on no way there is', async () => {
    for (const blocks of [0, 5, 19]) {
        const bot = deepBot({ blocks }), at = bot.entity.position.clone();
        bot.pathfinder = new Proxy({}, { get: () => assert.fail('it walked') });
        bot.open_when_armed = true; // no shield, no chestplate: that alone opens nothing
        bot.inventory.slots = [];
        assert.equal(await goClosed(bot, new Vec3(30, 20, 0)), false);
        assert.ok(bot.entity.position.equals(at));
        assert.match(bot.output, /too few blocks to close the way/);
    }
});

test('lava a few blocks off is heard through the rock, further off not', () => {
    const bot = { registry: { blocksByName: { lava: { id: 9 } } }, entity: { position: new Vec3(0.5, 20, 0.5) }, blockAt: (at) => ({ type: at.x === lava_x && at.y === 22 && at.z === 0 ? 9 : 1 }) };
    let lava_x = 2;
    assert.deepEqual(heardLava(bot, () => true), [new Vec3(2, 22, 0)]);
    assert.deepEqual(heardLava(bot, () => false), [], 'what sight.js does not count as known');
    lava_x = 5;
    assert.deepEqual(heardLava(bot, () => true), []);
});

test('over a floor of sculk no way is open whatever is worn, and lava behind it is no pool', () => {
    const registry = minecraftData('1.21.6'), id = (name) => registry.blocksByName[name].id;
    const name = ({ x, y, z }) => y === 19 && x >= 6 && Math.abs(z) < 9 ? 'sculk' : y === 20 && x === 12 && z === 0 ? 'sculk_shrieker' : y === 19 && x >= 3 && x <= 5 && Math.abs(z) < 4 ? 'lava' : y >= 20 && y < 24 ? 'air' : 'stone';
    const bot = { registry, output: '', game: { dimension: 'overworld' }, entities: {}, time: { timeOfDay: 1000 }, open_when_armed: true, inventory: { items: () => [], slots: { 45: { name: 'shield' }, 6: { name: 'iron_chestplate' } } }, entity: { position: new Vec3(-10.5, 20, 0.5) },
        blockAt: (at) => { const cell = at.floored(), is = name(cell); return { name: is, type: id(is), metadata: 0, position: cell, boundingBox: /air|lava/.test(is) ? 'empty' : 'block', biome: { name: 'plains' }, getProperties: () => ({ level: 0 }) }; },
        findBlocks: ({ matching }) => { const out = []; for (let x = -12; x <= 14; x++) for (let z = -9; z <= 9; z++) for (let y = 19; y <= 20; y++) if ([matching].flat().includes(id(name({ x, y, z })))) out.push(new Vec3(x, y, z)); return out; } };
    assert.equal(goesOpen(bot), true);
    assert.equal(lavaPools(bot, 10).length, 1, 'before it knows');
    assert.equal(noteBad(bot), true);
    assert.equal(noteBad(bot), false, 'known now, and kept');
    assert.equal(goesOpen(bot), false);
    assert.equal(lavaPools(bot, 10).length, 0);
    assert.ok(isBad(bot, new Vec3(0, 20, 0)) && !isBad(bot, new Vec3(-12, 20, 0)));
    bot.entity.position = new Vec3(-4.5, 20, 0.5);
    assert.equal(awayFromBad(bot), 2, 'back to the west');
    // where it stands in the deep dark there may be none in view
    const dark = { entity: { position: new Vec3(0.5, 20, 0.5) }, blockAt: () => ({ biome: { name: 'deep_dark' } }) };
    noteBad(dark);
    assert.equal(isBad(dark, new Vec3(5, 20, 0)), true);
});

test('on magma it sneaks at once and digs it away, also with another dig going on, and stands up when it is off', async () => {
    let floor = 'magma_block', under = 'stone';
    const did = [], bot = { entity: { position: new Vec3(0.5, 36, 0.5) }, heldItem: { name: 'cobblestone' }, targetDigBlock: { name: 'stone' }, inventory: { items: () => [{ name: 'stone_pickaxe' }] }, game: { dimension: 'overworld' }, blockAt: ({ x, y, z }) => ({ name: y < 35 ? under : y < 36 ? floor : 'bubble_column', position: new Vec3(x, y, z).floored() }),
        setControlState: (name, on) => did.push(`${name} ${on}`), stopDigging: () => { did.push('stop'); bot.targetDigBlock = null; }, equip: (item) => { did.push(item.name); bot.heldItem = item; return Promise.resolve(); }, dig: (block) => { did.push(`dig ${block.name}`); floor = 'water'; return Promise.resolve(); } };
    const state = {};
    await offMagma(bot, state);
    assert.deepEqual(did.splice(0), ['sneak true', 'stop', 'stone_pickaxe', 'dig magma_block']);
    await offMagma(bot, state);
    await offMagma(bot, state);
    assert.deepEqual(did.splice(0), ['sneak false'], 'once, and nothing after that');
    [floor, under] = ['magma_block', 'lava'];
    await offMagma(bot, state);
    assert.deepEqual(did, ['sneak true'], 'and not into lava');
});

test('open ways only armed, above y 0, and never for lava', async () => {
    const at = (y, worn = true) => ({ open_when_armed: true, inventory: { slots: worn ? { 45: { name: 'shield' }, 6: { name: 'iron_chestplate' } } : {} }, entity: { position: new Vec3(0.5, y, 0.5) } });
    assert.deepEqual([goesOpen(at(20)), goesOpen(at(-1)), goesOpen(at(-54)), goesOpen(at(20, false))], [true, false, false, false]);
});

test('what is done with a cave, by its height, what is worn, health and the profile', () => {
    const at = (caves, y, { shield = true, chest = true, health = 20, bad = null, biome = 'plains' } = {}) => ({ open_when_armed: true, caves, health, bad_places: bad ? [bad] : [],
        inventory: { slots: { ...(shield ? { 45: { name: 'shield' } } : {}), ...(chest ? { 6: { name: 'iron_chestplate' } } : {}) } }, entity: { position: new Vec3(0.5, y, 0.5) }, blockAt: () => ({ name: 'air', biome: { name: biome } }) });
    const ways = (y, more) => ['closed', 'look', 'walk', 'old', undefined].map(caves => caveWay(at(caves, y, more)));
    assert.deepEqual(ways(20), ['walk', 'walk', 'walk', 'walk', 'walk']);
    assert.deepEqual(ways(20, { chest: false }), ['walk', 'walk', 'walk', 'closed', 'closed'], 'above y 0 the shield does');
    assert.deepEqual(ways(20, { shield: false }), ['look', 'look', 'look', 'closed', 'closed'], 'without it nobody walks in a cave');
    assert.deepEqual(ways(20, { health: 15 }), ['closed', 'closed', 'closed', 'closed', 'closed'], '(r4) under 16 health no open way, with "old" too');
    assert.deepEqual(ways(20, { health: 16 }), ['walk', 'walk', 'walk', 'walk', 'walk']);
    assert.deepEqual(ways(-40), ['closed', 'look', 'walk', 'closed', 'closed']);
    assert.deepEqual(ways(-40, { chest: false }), ['closed', 'look', 'look', 'closed', 'closed'], 'below it takes the chestplate too');
    assert.deepEqual(ways(-40, { health: 15 }), ['closed', 'closed', 'closed', 'closed', 'closed']);
    assert.deepEqual(ways(-40, { bad: new Vec3(20, -40, 0) }), ['closed', 'closed', 'closed', 'closed', 'closed'], 'sculk or a spawner is by');
    assert.deepEqual(ways(-40, { biome: 'deep_dark' }), ['closed', 'closed', 'closed', 'closed', 'closed']);
});

test('out of a tunnel it looks into a cave from its opening, goes back and shuts it', async () => {
    // a room east of where the bot stands shut in, behind two plugs
    const room = ({ x, y, z }) => (x === 0 && z === 0 && (y === 20 || y === 21)) || (x >= 1 && x <= 6 && Math.abs(z) <= 3 && y >= 20 && y <= 23);
    const make = () => {
        const bot = deepBot({ hole: room });
        for (const y of [20, 21]) bot.put.set(new Vec3(1, y, 0).toString(), 'cobblestone');
        bot.cave_plugs = new Set(['1,20,0', '1,21,0']);
        return bot;
    };
    const bot = make(), from = [];
    const does = (b) => ({ dig: async cell => { b.put.set(cell.toString(), 'air'); }, look: () => from.push(b.entity.position.floored().x), walk: async cell => { b.entity.position = cell.offset(0.5, 0, 0.5); } });
    assert.equal(isRoomy(bot, new Vec3(1, 20, 0)), true);
    assert.equal(isRoomy(deepBot(), new Vec3(5, 20, 0)), false);
    assert.equal(await peekOut(bot, does(bot)), true);
    assert.deepEqual(from, [0, 1, 1, 1], 'from the opening itself');
    assert.ok(bot.entity.position.floored().equals(new Vec3(0, 20, 0)));
    assert.deepEqual(gaps(bot), [], 'and it is shut again');
    const watched = make();
    watched.entities = { 5: { id: 5, name: 'zombie', type: 'hostile', position: new Vec3(5, 20, 0) } };
    assert.equal(await peekOut(watched, { ...does(watched), dig: () => assert.fail('it opened the wall to a zombie') }), false);
});

test('a leg of the search ends at a new cave, but a detour made meanwhile is not stopped by that', () => {
    const bot = deepBot({ hole: ({ x, y, z }) => (x === 0 && z === 0 && (y === 20 || y === 21)) || (x >= 1 && x <= 6 && Math.abs(z) <= 3 && y >= 20 && y <= 23) }), peeks = [];
    Object.assign(bot, { caves: 'look', health: 20 });
    const leg = legHalt(bot, () => false, peeks);
    assert.equal(leg.halt(), null);
    bot.cave_at = new Vec3(1, 20, 0);
    assert.match(leg.halt(), /a cave opens/, 'in the same step');
    bot.aside = { busy: true };
    assert.equal(leg.halt(), null, 'on the way to diamonds');
    bot.aside.busy = false;
    assert.match(leg.halt(), /a cave opens/, 'and the leg is still over after it');
    // once for each cave
    peeks.push(leg.at);
    const next = legHalt(bot, () => false, peeks);
    assert.equal(next.halt(), null);
    assert.match(legHalt(bot, () => true, peeks).halt(), /come into view/);
});

test('the mouth of a cave that was seen is gone to once, before the first way down, by day', async () => {
    const land = (more = {}) => ({ ...deepBot(), start_run: {}, caves: 'look', time: { timeOfDay: 3000 }, username: 'a', registry: minecraftData('1.21.6'), findBlocks: () => [], entity: { position: new Vec3(0.5, 64, 0.5), onGround: true }, ...more });
    const seen = [new Vec3(30, 62, 0), new Vec3(34, 60, 0), new Vec3(-20, 63, 5)], to = [];
    const bot = land();
    noteCaves(bot, () => seen);
    assert.equal(bot.start_caves.length, 2, 'one place for each');
    assert.equal(await nearCave(bot, async at => { to.push(at); }), true);
    assert.ok(to[0].equals(seen[2]), 'the nearest');
    assert.equal(await nearCave(bot, () => assert.fail('a second time')), false);
    for (const more of [{ caves: 'old' }, { time: { timeOfDay: 15000 } }, { start_caves: [new Vec3(90, 60, 0)] }]) assert.equal(await nearCave(land({ start_caves: seen, ...more }), () => assert.fail(JSON.stringify(more))), false);
});

test('a step that is cut four times at one place is given up there', () => {
    const bot = deepBot(), run = { failed: new Map() };
    for (let i = 0; i < 3; i++) cutHere(bot, run, 'collect');
    assert.equal(run.failed.size, 0);
    cutHere(bot, run, 'iron');
    for (let i = 0; i < 4; i++) cutHere(bot, run, 'collect');
    assert.deepEqual([...run.failed].map(([step, { times }]) => [step, times]), [['collect', 2]]);
});

test('blocks for more walls do not come out of the walls that stand', async () => {
    const { bot, dug, moves } = holeBot(), { blockAt } = bot;
    const wall = (at) => at.floored().toString() === '(1, 59, 0)' && !dug.has('(1, 59, 0)');
    bot.blockAt = (at) => wall(at) ? { ...blockAt(at), name: 'cobblestone' } : blockAt(at);
    await stoneRound(bot, 4, Date.now() + 5000, { ...moves, walls: true });
    assert.ok(dug.size > 0 && !dug.has('(1, 59, 0)'), [...dug].join(' '));
});

test('a wall with water behind it is left, and it ends when there is no more', async () => {
    const { bot, dug, moves } = holeBot({ water: ({ x, y }) => x === 2 && y >= 55 || y === 57 });
    assert.equal(await stoneRound(bot, 30, Date.now() + 5000, moves), false);
    assert.equal(dug.has('(1, 59, 0)') || dug.has('(1, 60, 0)'), false);
    assert.equal(dug.has('(0, 58, 0)'), false, 'nor the floor over water');
});

test('the pickaxe comes before the sword', () => {
    assert.equal(swordFrom(2, 0), false);
    assert.equal(swordFrom(9, 0), false);
    assert.equal(swordFrom(2, 1), false);
    assert.equal(swordFrom(5, 1), true);
    assert.equal(swordFrom(2, 2), true);
});

test('the hole for the first stone is not the deep: food and wood come before the way down', () => {
    const bot = deepBot(), shallow = deepBot({ feet: new Vec3(0, 56, 0), hole: ({ x, y, z }) => x === 0 && z === 0 && y >= 56 });
    assert.equal(isDeep(shallow), true, 'by its depth alone it is');
    assert.equal(underWay(shallow, { stone_pickaxe: 2, cobblestone: 8 }), false);
    assert.equal(underWay(shallow, { stone_pickaxe: 2, raw_iron: 1 }), true);
    assert.equal(underWay(shallow, {}, [{ output: 'iron_ingot' }]), true);
    assert.equal(underWay(deepBot({ hole: ({ x, y, z }) => x === 0 && z === 0 && (y === 20 || y === 21) }), {}), true, 'with rock over it it is under the ground');
    assert.equal(underWay(bot, { iron_pickaxe: 1 }), true);
    // the hole for the first stone with a lid on it, twelve blocks under the land
    const lidded = deepBot({ feet: new Vec3(0, 52, 0), hole: ({ x, y, z }) => x === 0 && z === 0 && (y === 52 || y === 53) });
    lidded.start_land = 64;
    assert.equal(underWay(lidded, { stone_pickaxe: 2, cobblestone: 8 }), false);
    assert.equal(underWay(lidded, { stone_pickaxe: 2, raw_iron: 1 }), true);
    lidded.start_land = 90;
    assert.equal(underWay(lidded, { stone_pickaxe: 2 }), true, 'far down it is');
    const have = { stone_pickaxe: 2, stone_sword: 1, cobblestone: 8, crafting_table: 1, oak_log: 17 };
    const state = { have, worn: [], given_up: new Set(), day: true, health: 20, uses: 262, smelting: { iron: 0, food: 0, gold: 0, ready: false }, coal: null, animals: 20, keep: 3 };
    assert.equal(nextStep({ ...state, deep: underWay(shallow, have) }).step, 'animals');
});

test('out of a flooded cave: into the rock beside it, and the water shut out', async () => {
    // a pool two wide and four high, rock all round
    const bot = deepBot(), base = bot.blockAt, dug = new Set();
    const pool = ({ x, y, z }) => z === 0 && (x === 0 || x === -1) && y >= 20 && y <= 23;
    bot.blockAt = (at) => {
        const cell = at.floored(), key = cell.toString();
        if (bot.put.has(key)) return base(at);
        const name = pool(cell) ? 'water' : dug.has(key) ? 'air' : 'stone';
        return { name, boundingBox: name === 'stone' ? 'block' : 'empty', position: cell };
    };
    assert.equal(inWater(bot), true);
    const moves = { dig: cell => Promise.resolve(dug.add(cell.toString())), walk: cell => { bot.entity.position = cell.offset(0.5, 0, 0.5); return Promise.resolve(); } };
    const none = deepBot({ blocks: 0 });
    none.blockAt = bot.blockAt;
    assert.equal(await outOfWater(none, moves), false, 'not without blocks to shut it out with');
    assert.equal(await outOfWater(bot, moves), true, bot.output);
    assert.equal(dug.size, 2);
    assert.deepEqual(gaps(bot), []);
});

test('open ways only with the switch on, the shield on the arm and a chestplate on, and never toward two enemies', () => {
    const bot = deepBot(), slots = [];
    bot.inventory.slots = slots;
    slots[45] = { name: 'shield' };
    slots[6] = { name: 'iron_chestplate' };
    assert.equal(goesOpen(bot), false, 'the command switches it on');
    assert.equal(digsClosed(bot), true);
    bot.open_when_armed = true;
    assert.equal(goesOpen(bot), true);
    assert.equal(digsClosed(bot), false);
    slots[6] = null;
    assert.equal(goesOpen(bot), false, 'the shield alone does not do');
    slots[6] = { name: 'iron_chestplate' };
    slots[45] = null;
    assert.equal(goesOpen(bot), false, 'nor the chestplate alone');
    const zombie = (id, x) => ({ id, name: 'zombie', type: 'hostile', position: new Vec3(x, 20, 0) });
    bot.entities = { 1: zombie(1, 5), 2: zombie(2, 30) };
    assert.equal(crowdNear(bot), false);
    bot.entities[3] = zombie(3, 8);
    assert.equal(crowdNear(bot), true);
    bot.entities = { 4: { ...zombie(4, 9), name: 'creeper' } };
    assert.equal(crowdNear(bot), true, 'a creeper is enough');
    bot.entities = { 4: { ...zombie(4, 30), name: 'creeper' } };
    assert.equal(crowdNear(bot), false);
});

// a cell of stones it placed itself, a floor of one block and three of air under it, nothing in the pack
function shutBot({ rock = () => false, floor = true } = {}) {
    const put = new Map(), air = (cell) => cell.x === 0 && cell.z === 0 && (cell.y === 20 || cell.y === 21), own = (cell) => Math.abs(cell.x) + Math.abs(cell.z) === 1 && (cell.y === 20 || cell.y === 21) || cell.x === 0 && cell.z === 0 && cell.y === 22;
    let stones = 0;
    const name = (cell) => put.get(cell.toString()) ?? (air(cell) ? 'air' : own(cell) ? 'cobblestone' : cell.y === 19 && (floor || !cell.x && !cell.z) ? 'andesite' : cell.y <= 15 || rock(cell) ? 'stone' : 'air');
    const bot = { output: '', interrupt_code: false, health: 20, entity: { position: new Vec3(0.5, 20, 0.5), onGround: true }, entities: {}, game: { dimension: 'overworld' }, heldItem: null,
        inventory: { items: () => [{ name: 'stone_pickaxe', count: 1 }, ...(stones ? [{ name: 'cobblestone', count: stones }] : [])], slots: [] },
        blockAt: (at) => { const cell = at.floored(), is = name(cell); return { name: is, boundingBox: is === 'air' ? 'empty' : 'block', position: cell }; },
        equip: (item) => { bot.heldItem = item; return Promise.resolve(); }, placeBlock: (against, face) => { put.set(against.position.plus(face).toString(), 'cobblestone'); stones--; return Promise.resolve(); } };
    const moves = { dig: cell => { put.set(cell.toString(), 'air'); stones++; return Promise.resolve(true); }, gather: () => Promise.resolve(), step: cell => { bot.entity.position = cell.offset(0.5, 0, 0.5); return Promise.resolve(true); } };
    moves.round = () => stoneRound(bot, 48, Date.now() + 5000, { ...moves, walls: true, down: () => Promise.resolve(false) });
    return { bot, put, moves, stones: () => stones, give: (count) => { stones += count; } };
}

test('shut in over a hollow without a block it goes sideways through the rock beside it until it has enough', async () => {
    const { bot, put, moves, stones } = shutBot({ rock: ({ x, y }) => x >= 1 && y >= 16 });
    assert.equal(await stoneRound(bot, 48, Date.now() + 5000, { ...moves, walls: true, down: () => Promise.resolve(false) }), false, 'this alone did not help');
    assert.equal(stones(), 0);
    assert.equal(await firstStones(bot, Date.now() + 20000, moves), true);
    assert.ok(stones() >= 20 && bot.entity.position.x > 1, `${stones()} stones, at ${bot.entity.position}`);
    assert.ok(!put.has('(-1, 20, 0)') && !put.has('(0, 21, 1)'), 'the walls to the open side stand');
    assert.deepEqual(gaps(bot), []);
});

test('with every side open it takes its walls along and is shut in again a block further', async () => {
    const { bot, moves, stones } = shutBot();
    await firstStones(bot, Date.now() + 1500, moves);
    assert.ok(bot.entity.position.distanceTo(new Vec3(0.5, 20, 0.5)) >= 1, 'it is off that place');
    // in the open its nine stones do for the sides, not for a lid with nothing to hold it
    assert.deepEqual(gaps(bot).filter(cell => cell.y < 22), [], `${stones()} left`);
});

test('moss and clay do for walls, and with no floor beside its cell it puts one there first', async () => {
    const pack = (items) => ({ inventory: { items: () => Object.entries(items).map(([name, count]) => ({ name, count })) } });
    assert.equal(canSeal(pack({ cobblestone: 1, moss_block: 39, clay_ball: 232 })), true);
    assert.equal(fillersOf(pack({ clay: 58, clay_ball: 3 })), 58);
    assert.equal(fillerOf(pack({ moss_block: 39 })).name, 'moss_block');
    assert.equal(fillerOf(pack({ moss_block: 39, cobblestone: 20 })).name, 'cobblestone');
    const made = [], bot = { inventory: { slots: [{ name: 'clay_ball', count: 64 }, { name: 'clay_ball', count: 39 }], items: () => [] } };
    await ballsToClay(bot, num => made.push(num));
    assert.deepEqual(made, [25]);
    const hung = shutBot({ floor: false, rock: ({ x, y }) => x >= 1 && y >= 20 });
    hung.give(1);
    await firstStones(hung.bot, Date.now() + 1500, hung.moves);
    assert.ok(hung.bot.entity.position.x > 1, 'into the rock');
    assert.deepEqual(gaps(hung.bot), []);
    const free = shutBot({ floor: false });
    await firstStones(free.bot, Date.now() + 1500, free.moves);
    assert.deepEqual([free.bot.entity.position.x, gaps(free.bot).length], [0.5, 0], 'hanging free it does not open its cell');
});

test('beside a cave it goes sideways only until there is rock under it, and sandstone will do', async () => {
    // rock from y 14 up, a cave under the cell and two more blocks to that side
    const { bot, moves } = shutBot({ rock: ({ x, y }) => x >= 1 && y >= 19 || x >= 3 }), { blockAt } = bot;
    bot.blockAt = (at) => { const block = blockAt(at); return block.name === 'stone' ? { ...block, name: 'sandstone' } : block; };
    const deep_rock = () => [-1, -2, -3, -4, -5].every(y => bot.blockAt(bot.entity.position.offset(0, y, 0)).boundingBox === 'block');
    await firstStones(bot, Date.now() + 15000, { ...moves, round: () => Promise.resolve(), enough: deep_rock });
    assert.equal(bot.entity.position.x, 3.5);
    assert.deepEqual(gaps(bot), []);
});

test('its own empty furnaces come out of the walls of its cell, one at work only when it is walled in by them', async () => {
    const cells = ['(1, 21, 0)', '(-1, 21, 0)', '(0, 20, 1)', '(0, 21, 1)', '(0, 20, -1)', '(0, 21, -1)'], bot = deepBot({ hole: ({ x, y, z }) => x === 0 && z === 0 && (y === 20 || y === 21) || x === -2 && y === 21 && z === 0 });
    for (const cell of cells) bot.put.set(cell, 'furnace');
    bot.own_furnaces = new Map(cells.map(cell => [cell, new Vec3(...cell.match(/-?\d+/g).map(Number))]));
    Object.assign(bot, { on: () => {}, once: () => {}, modes: { isOn: () => false, pause: () => {}, unpause: () => {} } });
    assert.equal(walledByOvens(bot), true);
    watchFurnaces(bot).jobs.push({ x: 1, y: 21, z: 0, dimension: 'overworld', item: 'beef', output: 'cooked_beef', count: 3, per: 200, ticks: 600, age: 0, away: 0, unlit: 0, gone: false });
    const shut = [], moves = { take: at => { bot.put.set(at.toString(), 'air'); return Promise.resolve(true); }, shut: cell => { shut.push(cell.toString()); return Promise.resolve(true); } };
    assert.equal(await takeUpOvens(bot, moves), 5);
    assert.deepEqual([...bot.own_furnaces.keys()], ['(1, 21, 0)'], 'that one is at work');
    assert.deepEqual(shut, ['(-1, 21, 0)'], 'behind that one it was open');
    assert.equal(walledByOvens(bot), false);
    Object.assign(bot, { nearestEntity: () => null, inventory: { items: () => [], slots: [] } });
    assert.equal(await takeUpOvens(bot, { ...moves, full: true }), 1);
    assert.equal(watchFurnaces(bot).jobs.length, 0);
});

test('(r4) a walk under the ground ends when health is under 16, but for the few steps to a furnace', () => {
    const walker = ({ health = 9, y = 30, goal = { x: 20, y: 30, z: 0 }, moving = true, dimension = 'overworld' } = {}) => ({ health, game: { dimension }, entity: { position: new Vec3(0.5, y, 0.5) },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }), pathfinder: { goal, isMoving: () => moving } });
    assert.equal(walksTooWeak(walker()), true);
    assert.equal(walksTooWeak(walker({ health: 16 })), false);
    assert.equal(walksTooWeak(walker({ health: 15.5 })), true);
    assert.equal(walksTooWeak(walker({ moving: false })), false);
    assert.equal(walksTooWeak(walker({ goal: { x: 3, y: 30, z: 1 } })), false, 'to the furnace beside it');
    assert.equal(walksTooWeak(walker({ goal: { x: 3, y: 36, z: 1 } })), true, 'but not six up');
    assert.equal(walksTooWeak(walker({ goal: {} })), true, 'a goal without a place is taken for a far one');
    assert.equal(walksTooWeak(walker({ goal: { x: 20, z: 0 } })), true);
    assert.equal(walksTooWeak(walker({ y: 70 })), false, 'on the land it walks: that is where the food is');
    assert.equal(walksTooWeak(walker({ dimension: 'the_nether' })), false, 'the Nether has its own rules');
    // and no open way is begun, whatever is worn and whatever "caves" says
    const armed = (caves, health) => ({ open_when_armed: true, caves, health, bad_places: [], inventory: { slots: { 45: { name: 'shield' }, 6: { name: 'iron_chestplate' } } }, entity: { position: new Vec3(0.5, 20, 0.5) }, blockAt: () => ({ name: 'air', biome: { name: 'plains' } }) });
    for (const caves of ['closed', 'look', 'walk', 'old', undefined]) {
        assert.equal(goesOpen(armed(caves, 15)), false, String(caves));
        assert.equal(goesOpen(armed(caves, 16)), true, String(caves));
    }
});

test('a leg of tunnel is open where the bot may walk the caves, sealed with a crowd by or where it may not, and never without blocks', () => {
    assert.equal(sealsLeg(true, true), false, 'the mouth of a cave is not walled up');
    assert.equal(sealsLeg(false, true), true);
    assert.equal(sealsLeg(false, false), false);
});


test('(r4) at a cave it may walk in, the bot opens the wall of its tunnel, steps into the mouth, looks, and leaves it open', async () => {
    const room = ({ x, y, z }) => (x === 0 && z === 0 && (y === 20 || y === 21)) || (x >= 1 && x <= 6 && Math.abs(z) <= 3 && y >= 20 && y <= 23);
    const make = () => { const bot = deepBot({ hole: room }); bot.put.set(new Vec3(1, 21, 0).toString(), 'cobblestone'); return bot; }; // walled up, and no plug noted
    const bot = make(), from = [];
    const does = (b) => ({ dig: async cell => { b.put.set(cell.toString(), 'air'); }, look: () => from.push(b.entity.position.floored().x), walk: async cell => { b.entity.position = cell.offset(0.5, 0, 0.5); } });
    assert.equal(await peekOut(bot, does(bot)), false, 'no look out without a plug: what the seven caves got');
    assert.equal(await stepIn(bot, new Vec3(1, 21, 0), does(bot)), true);
    assert.ok(bot.entity.position.floored().equals(new Vec3(1, 20, 0)), 'it stands in the mouth');
    assert.deepEqual(from, [0, 1, 1]);
    assert.equal(bot.blockAt(new Vec3(1, 21, 0)).name, 'air', 'and the mouth stays open');
    const watched = make();
    watched.entities = { 5: { id: 5, name: 'zombie', type: 'hostile', position: new Vec3(5, 20, 0) } };
    assert.equal(await stepIn(watched, new Vec3(1, 21, 0), { ...does(watched), dig: () => assert.fail('it opened the wall to a zombie') }), false);
});

test('(r4) an open leg of tunnel sees the cave it breaks into, and its own tunnel is none', () => {
    const tunnel = ({ x, y, z }) => z === 0 && x >= -8 && x <= 0 && (y === 20 || y === 21);
    const plain = deepBot({ hole: tunnel });
    assert.equal(caveBeside(plain, new Vec3(-8, 20, 0)), null, 'its own tunnel');
    const bot = deepBot({ hole: (p) => tunnel(p) || (p.x >= -1 && p.x <= 4 && p.z >= 1 && p.z <= 5 && p.y >= 20 && p.y <= 23) });
    const at = caveBeside(bot, new Vec3(-8, 20, 0));
    assert.ok(at && at.z >= 1, 'the cave beside it');
    assert.equal(caveBeside(bot, new Vec3(-1, 20, 0)), null, 'not in the first steps of a leg');
    Object.assign(bot, { caves: 'walk', health: 20, open_when_armed: true, inventory: { ...bot.inventory, slots: { 45: { name: 'shield' }, 6: { name: 'iron_chestplate' } } } });
    const leg = legHalt(bot, () => false, []);
    assert.equal(leg.halt(), null, 'a sealed leg waits for its wall');
    const open = legHalt(bot, () => false, []);
    Object.assign(open, { open: true, from: new Vec3(-8, 20, 0) });
    assert.match(open.halt(), /a cave opens/);
});


test('(r4) for lava a cave high over the level is walked only where it leads down, else it goes straight down', () => {
    const shaft = ({ x, y, z }) => x === 0 && z === 0 && y >= 20;
    const flat = (p) => shaft(p) || (p.x >= 1 && p.x <= 20 && Math.abs(p.z) <= 2 && p.y >= 20 && p.y <= 22);
    const lava = { looked: [], level: -54, heading: 0, worth: 25, pull: LAVA_PULL, deep: LAVA_DOWN };
    assert.ok(nextLook(deepBot({ hole: flat }), { looked: [], level: -54, heading: 0, worth: 25 }).walk, 'for ore the cave at its own height is walked');
    assert.deepEqual(nextLook(deepBot({ hole: flat }), lava), { shaft: 74 }, 'for lava not: down');
    const down = (p) => flat(p) || (p.x >= 12 && p.x <= 20 && Math.abs(p.z) <= 2 && p.y >= 12 && p.y <= 22);
    const next = nextLook(deepBot({ hole: down }), lava);
    assert.ok(next.walk && next.walk.y <= 16, 'a cave that leads down is taken');
    // at the level every cave is walked, as before
    const low = deepBot({ feet: new Vec3(0, -50, 0), hole: (p) => (p.x === 0 && p.z === 0 && p.y >= -50) || (p.x >= 1 && p.x <= 20 && Math.abs(p.z) <= 2 && p.y >= -50 && p.y <= -48) });
    assert.ok(nextLook(low, lava).walk);
});
