// Smelting that goes on without the bot: which fuel is used, how the furnaces at work are counted, what the model is
// told of them, and that they outlive a restart. A stand-in bot, no server and no model.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { EventEmitter } from 'events';
import { existsSync, mkdtempSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { Vec3 } from 'vec3';
import { smeltsInto, burnTicks, burnable, woodKept, planFuel, advance, jobState, ticksFor, watchFurnaces, rememberFurnace, forgetFurnace, furnacesAtWork, furnaceReport, furnaceSpot, setFurnace }
    from '../../src/agent/library/smelting.js';
import * as skills from '../../src/agent/library/skills.js';
import { makeSandbox } from '../../src/agent/library/sandbox.js';
import { useVersion } from '../../src/utils/mcdata.js';
import { Agent } from '../../src/agent/agent.js';

for (const method of ['log', 'error']) console[method] = () => {};
const saved = () => path.join(mkdtempSync(path.join(os.tmpdir(), 'mindcraft-smelt-')), 'furnaces.json');

/** A bot in a world of air on stone, where `blocks` holds what else there is, by position. */
function makeBot(age = 1000) {
    const bot = new EventEmitter();
    bot._client = new EventEmitter();
    bot.entity = { position: new Vec3(0.5, 64, 0.5) };
    bot.entities = {};
    bot.game = { dimension: 'overworld' };
    bot.time = { age };
    bot.blocks = {};
    bot.lit = true;
    bot.blockAt = (p) => {
        const name = bot.blocks[`${p.x},${p.y},${p.z}`] ?? (p.y < 64 ? 'stone' : 'air');
        return { name, boundingBox: name.endsWith('air') || name === 'water' ? 'empty' : 'block', getProperties: () => ({ lit: bot.lit }) };
    };
    /** The server's clock goes on, a second at a time. */
    bot.pass = (seconds) => { for (let i = 0; i < seconds; i++) { bot.time.age += 20; bot.emit('time'); } };
    return bot;
}

function load(bot, x, count = 8, facts = {}) {
    bot.blocks[`${x},64,0`] = 'furnace';
    return rememberFurnace(bot, new Vec3(x, 64, 0), { item: 'raw_iron', output: 'iron_ingot', count, per: 200, ticks: count * 200, ...facts });
}

test('knows what smelts, and in which furnace', () => {
    assert.equal(smeltsInto('raw_iron').output, 'iron_ingot');
    assert.deepEqual(smeltsInto('beef'), { output: 'cooked_beef', furnaces: ['furnace', 'smoker'] });
    assert.equal(smeltsInto('deepslate_iron_ore').output, 'iron_ingot');
    assert.equal(smeltsInto('birch_log').output, 'charcoal');
    for (const name of ['raw_iron_block', 'iron_ingot', 'crimson_stem', 'toString', 'cobbled_deepslate_slab']) assert.equal(smeltsInto(name), null, name);
});

test('never burns blaze rods, lava buckets or the wood of the Nether', () => {
    for (const name of ['blaze_rod', 'lava_bucket', 'warped_planks', 'crimson_planks', 'stick']) assert.equal(burnTicks(name), 0, name);
    assert.deepEqual(planFuel({ blaze_rod: 7, warped_planks: 64, lava_bucket: 1 }, 1600), { fuel: [], ticks: 0 });
    assert.deepEqual(planFuel({ blaze_rod: 7, coal: 20 }, 3200).fuel, [['coal', 2]]);
});

test('plans fuel from all that is carried', () => {
    // 16 iron with 1 coal and planks used to be refused: one kind only was looked at
    assert.deepEqual(planFuel({ coal: 1, oak_planks: 64 }, 3200).fuel, [['oak_planks', 11]]);
    // a piece of coal goes first and is taken out as the furnace lights: the planks follow it into the slot
    assert.deepEqual(planFuel({ coal: 1, oak_planks: 6 }, 3200).fuel, [['coal', 1], ['oak_planks', 6]]);
    assert.deepEqual(planFuel({ oak_log: 20, oak_planks: 20 }, 1600).fuel, [['oak_planks', 6]], 'planks before logs');
    const short = planFuel({ oak_planks: 3 }, 3200);
    assert.deepEqual(short, { fuel: [['oak_planks', 3]], ticks: 900 });
});

test('counts only the time a furnace burned', () => {
    const job = { count: 8, per: 200, ticks: 1600, age: null };
    const lit = { furnace: true, lit: true };
    advance(job, 5000, true, lit);
    assert.equal(job.ticks, 1600, 'what went by before it was first looked at does not count');
    advance(job, 5400, true, lit);
    assert.equal(job.ticks, 1200);
    advance(job, 9000, false, null);
    assert.equal(job.ticks, 1200, 'out of range it stands still');
    assert.equal(jobState(job), 'away');
    advance(job, 10200, true, lit);
    assert.equal(jobState(job), 'ready');
});

test('what is seen in a furnace puts the count right, and the item in the fire is part done', () => {
    assert.equal(ticksFor({ per: 200, ticks: 500 }, 3), 500);
    assert.equal(ticksFor({ per: 200, ticks: 1600 }, 3), 600, 'it went on while the bot was thought too far away');
    assert.equal(ticksFor({ per: 200, ticks: 0 }, 3), 400, 'the server was slow');
});

test('sees that a furnace went out or is gone', () => {
    const job = { count: 8, per: 200, ticks: 1600, age: 0 };
    advance(job, 40, true, { furnace: true, lit: false });
    assert.equal(jobState(job), 'smelting', 'it may not have been lit yet');
    advance(job, 80, true, { furnace: true, lit: false });
    assert.equal(jobState(job), 'out');
    advance(job, 100, true, { furnace: false, lit: false });
    assert.equal(jobState(job), 'gone');
});

test('tells once that furnaces are done, those loaded together in one message', () => {
    const bot = makeBot(), told = [];
    watchFurnaces(bot, { tell: (message) => { told.push(message); return true; } });
    load(bot, 3);
    load(bot, 5, 8, { ticks: 1640 });
    bot.pass(70);
    assert.equal(told.length, 0);
    assert.match(furnaceReport(bot), /8 raw_iron at \(3, 64, 0\), 3 blocks east, done in 10 s/);
    bot.pass(40);
    assert.equal(told.length, 1);
    assert.match(told[0], /8 iron_ingot done in the furnace at \(3, 64, 0\), 3 blocks east.*\n8 iron_ingot done in the furnace at \(5, 64, 0\)/);
    assert.match(furnaceReport(bot), /8 iron_ingot READY at/);
});

test('says so when the bot is too far away, by the distance the server gives, and goes on when it is back', () => {
    const bot = makeBot(), told = [];
    watchFurnaces(bot, { tell: (message) => { told.push(message); return true; } });
    bot._client.emit('login', { simulationDistance: 6 });
    load(bot, 3);
    bot.entity.position = new Vec3(-95.5, 64, 0.5); // six chunks off: still in range
    bot.pass(20);
    assert.equal(furnacesAtWork(bot)[0].ticks, 1200);
    bot.entity.position = new Vec3(-96.5, 64, 0.5); // and seven
    bot.pass(100);
    assert.equal(furnacesAtWork(bot)[0].ticks, 1200);
    assert.equal(told.length, 1);
    assert.match(told[0], /too far from the furnace at \(3, 64, 0\), 100 blocks east: it stands still until you are back within about 96 blocks\. 6 raw_iron left, 60 s/);
    assert.match(furnaceReport(bot), /STANDS STILL/);
    bot.game.dimension = 'the_nether';
    bot.entity.position = new Vec3(3, 64, 0);
    bot.blocks = {};
    bot.pass(10);
    assert.equal(furnacesAtWork(bot)[0].state, 'away', 'another dimension is far, whatever the coordinates');
    bot.game.dimension = 'overworld';
    bot.blocks['3,64,0'] = 'furnace';
    bot.pass(61);
    assert.equal(told.length, 2);
    assert.match(told[1], /8 iron_ingot done/);
});

test('is told again later when the agent is busy, and of a furnace that was blown up', () => {
    const bot = makeBot(), told = [];
    let busy = true;
    watchFurnaces(bot, { tell: (message) => { if (busy) return false; told.push(message); return true; } });
    load(bot, 3);
    bot.pass(20);
    bot.blocks['3,64,0'] = 'air';
    bot.pass(5);
    assert.equal(told.length, 0);
    busy = false;
    bot.pass(5);
    assert.equal(told.length, 1);
    assert.match(told[0], /no longer there/);
    assert.equal(furnaceReport(bot), '');
});

test('the furnaces at work outlive a restart, and the time between does not count', () => {
    const file = saved();
    const before = makeBot(1000);
    watchFurnaces(before, { file });
    load(before, 3, 8, { placed: true });
    before.pass(20);

    const after = makeBot(90000);
    after.blocks['3,64,0'] = 'furnace';
    const told = [];
    watchFurnaces(after, { file, load: true, tell: (message) => { told.push(message); return true; } });
    after.pass(1);
    assert.ok(furnacesAtWork(after)[0].ticks >= 1180, `${furnacesAtWork(after)[0].ticks} ticks left`);
    assert.equal(furnacesAtWork(after)[0].placed, true);
    after.pass(62);
    assert.equal(told.length, 1);

    forgetFurnace(after, new Vec3(3, 64, 0));
    const third = makeBot();
    watchFurnaces(third, { file, load: true });
    assert.equal(furnacesAtWork(third).length, 0);
});

test('a run without the old memory does not take over its furnaces, and a broken file does no harm', () => {
    const file = saved();
    const first = makeBot();
    watchFurnaces(first, { file });
    load(first, 3);
    watchFurnaces(makeBot(), { file });
    assert.ok(!existsSync(file));
    writeFileSync(file, '{"jobs": [{"x": 1');
    const bot = makeBot();
    watchFurnaces(bot, { file, load: true });
    assert.equal(furnacesAtWork(bot).length, 0);
});

test('finds a place for a furnace, and in a sealed cell a block of its wall', () => {
    const bot = makeBot();
    const open = furnaceSpot(bot);
    assert.equal(open.in_wall, false);
    assert.ok(open.cell.distanceTo(new Vec3(0, 64, 0)) >= 1.4, 'not in its own way');
    // a cell of one by two in the netherrack, with lava behind one wall
    bot.blockAt = (p) => {
        const cell = p.x === 0 && p.z === 0 && (p.y === 64 || p.y === 65);
        const name = cell ? 'cave_air' : p.x === 2 ? 'lava' : 'netherrack';
        return { name, boundingBox: name === 'netherrack' ? 'block' : 'empty' };
    };
    const sealed = furnaceSpot(bot);
    assert.equal(sealed.in_wall, true);
    assert.ok(sealed.cell.x < 1, `${sealed.cell} has lava behind it`);
});

test('the agent reads of a furnace with its next turn, and is only prompted when it has nothing on', () => {
    const agent = new Agent();
    const history = [], prompts = [];
    Object.assign(agent, { history: { add: (from, text) => history.push(text) }, handleMessage: (from, text) => prompts.push(text), prompting: 0, actions: {} });
    agent.self_prompter = { isActive: () => true };
    assert.equal(agent.tellOfFurnaces('done'), true);
    assert.deepEqual([history, prompts], [['done'], []]);
    agent.self_prompter = { isActive: () => false };
    agent.prompting = 1;
    assert.equal(agent.tellOfFurnaces('later'), false, 'an answer being written is not thrown away');
    agent.prompting = 0;
    assert.equal(agent.tellOfFurnaces('now'), true);
    assert.deepEqual(prompts, ['now']);
});

// ---- the skills, with furnaces that burn as the game's do -------------------------------------------------------

const mcData = createRequire(import.meta.url)('minecraft-data')('1.21.6');
useVersion('1.21.6');
const BURN = { coal: 1600, oak_planks: 300, blaze_rod: 2400 };

/** A bot standing among furnaces at the given x, all within reach, carrying `items`. */
function makeSmelter(items, at = [2, -2]) {
    const bot = makeBot();
    const carried = { ...items };
    const furnaces = new Map(at.map(x => [`${x},64,0`, { input: null, fuel: null, output: null, burn: 0, cook: 0 }]));
    const stacks = () => Object.entries(carried).filter(([, count]) => count > 0).map(([name, count]) => ({ name, count }));
    const move = (f, slot, name, count) => {
        assert.ok((carried[name] ?? 0) >= count, `it has no ${count} ${name}`);
        assert.ok(!f[slot] || f[slot].name === name, `${slot} is taken by ${f[slot]?.name}`);
        carried[name] -= count;
        f[slot] = { name, count: (f[slot]?.count ?? 0) + count };
    };
    const tick = () => {
        for (const f of furnaces.values()) {
            if (f.burn <= 0 && f.input && f.fuel) {
                f.burn = BURN[f.fuel.name];
                if (--f.fuel.count === 0) f.fuel = null;
            }
            if (f.burn <= 0) { f.cook = 0; continue; }
            f.burn--;
            if (f.input && ++f.cook >= 200) {
                f.cook = 0;
                f.output = { name: 'iron_ingot', count: (f.output?.count ?? 0) + 1 };
                if (--f.input.count === 0) f.input = null;
            }
        }
    };
    Object.assign(bot, {
        output: '', interrupt_code: false, registry: mcData, furnaces, carried,
        modes: { isOn: () => false, pause() {} },
        inventory: { items: stacks, get slots() { return stacks(); } },
        findBlocks: ({ matching } = {}) => { const table = mcData.blocksByName.crafting_table.id; return [matching].flat().includes(table) ? (bot.table_at ? [bot.table_at] : []) : [...furnaces.keys()].map(key => new Vec3(...key.split(',').map(Number))); },
        lookAt: async () => {}, slots: 36, thrown: [], currentWindow: null, listening: 0,
    });
    bot.blockAt = (p) => {
        const f = furnaces.get(`${p.x},${p.y},${p.z}`);
        const name = f ? 'furnace' : bot.table_at?.equals(p) ? 'crafting_table' : p.y < 64 ? 'stone' : 'air';
        return { name, position: p, boundingBox: name === 'air' ? 'empty' : 'block', getProperties: () => ({ lit: !!f && f.burn > 0 }) };
    };
    bot.openFurnace = async (block) => {
        const f = furnaces.get(`${block.position.x},64,0`);
        const put = (slot) => async (id, _meta, count) => { move(f, slot, mcData.items[id].name, count); tick(); };
        const take = (slot) => async () => {
            // as mineflayer does it: on a window that was closed it waits for an answer that never comes, and what
            // there is no room for is thrown on the ground without an error
            if (bot.currentWindow !== window) { await new Promise(resolve => setTimeout(resolve, 20000)); throw new Error('timed out'); }
            const item = f[slot];
            f[slot] = null;
            if (!carried[item.name] && stacks().length >= bot.slots) bot.thrown.push(item);
            else carried[item.name] = (carried[item.name] ?? 0) + item.count;
        };
        const window = {
            emptySlotCount: () => bot.slots - stacks().length, emit: (event) => { if (event === 'close') bot.listening--; },
            fuel: 0, get fuelSeconds() { return f.burn / 20; }, items: stacks,
            inputItem: () => f.input && { ...f.input }, fuelItem: () => f.fuel && { ...f.fuel }, outputItem: () => f.output && { ...f.output },
            putInput: put('input'), putFuel: put('fuel'), takeInput: take('input'), takeFuel: take('fuel'), takeOutput: take('output'),
        };
        bot.listening++;
        return bot.currentWindow = window;
    };
    bot.closeWindow = async () => { bot.currentWindow = null; };
    const pass = bot.pass;
    bot.pass = (seconds) => { for (let i = 0; i < seconds; i++) { for (let t = 0; t < 20; t++) tick(); pass(1); } };
    return bot;
}

test('startSmelting loads several furnaces and returns, collectSmelted brings it all back, blaze rods stay', async () => {
    const bot = makeSmelter({ raw_iron: 16, coal: 1, oak_planks: 9, blaze_rod: 7, crafting_table: 1, stick: 2 });
    const start = Date.now();
    assert.equal(await skills.startSmelting(bot, 'raw_iron', 16, 2), true, bot.output);
    assert.ok(Date.now() - start < 3000);
    assert.equal(furnacesAtWork(bot).length, 2);
    assert.equal(bot.carried.raw_iron, 0);
    bot.output = '';
    assert.equal(await skills.collectSmelted(bot), false);
    assert.match(bot.output, /Nothing to collect yet: 8 raw_iron at .* done in \d+ s; 8 raw_iron at/);
    bot.pass(82);
    bot.output = '';
    assert.equal(await skills.collectSmelted(bot), true, bot.output);
    assert.match(bot.output, /Collected 16 iron_ingot\./);
    assert.equal(bot.carried.iron_ingot, 16);
    assert.equal(bot.carried.blaze_rod, 7);
    assert.equal(furnacesAtWork(bot).length, 0);
});

test('startSmelting leaves alone what is at work: its own furnaces and one that somebody else lit', async () => {
    const bot = makeSmelter({ raw_iron: 4, coal: 4 }, [2, -2, 3]);
    Object.assign(bot.furnaces.get('2,64,0'), { input: { name: 'beef', count: 5 }, burn: 1600 });
    assert.equal(await skills.startSmelting(bot, 'raw_iron', 2), true, bot.output);
    assert.equal(await skills.startSmelting(bot, 'raw_iron', 2), true, bot.output);
    assert.equal(bot.furnaces.get('2,64,0').input.name, 'beef');
    assert.deepEqual(furnacesAtWork(bot).map(job => job.x).sort(), [-2, 3]);
    bot.output = '';
    bot.carried.raw_iron = 1;
    assert.equal(await skills.startSmelting(bot, 'raw_iron', 1), false);
    assert.match(bot.output, /smelting beef/);
});

test('a furnace that does not take the item is not loaded', async () => {
    const bot = makeSmelter({ raw_iron: 2, coal: 1 }, [2]);
    const smoker = { ...bot.blockAt(new Vec3(2, 64, 0)), name: 'smoker' };
    bot.findBlocks = () => [];
    assert.equal(await skills.startSmelting(bot, 'raw_iron', 2, 1, smoker), false);
    assert.match(bot.output, /A smoker does not smelt raw_iron: it needs a furnace or a blast_furnace/);
    assert.equal(bot.carried.raw_iron, 2);
});

test('with too little fuel startSmelting puts in what it does for, and says what is left', async () => {
    const bot = makeSmelter({ raw_iron: 10, oak_planks: 4, crafting_table: 1, stick: 2 }, [2]);
    assert.equal(await skills.startSmelting(bot, 'raw_iron', 10), false);
    assert.match(bot.output, /Smelting 6 raw_iron .* with 4 oak_planks, done in 60 s/);
    assert.match(bot.output, /4 raw_iron not put in/);
    assert.equal(bot.carried.raw_iron, 4);
});

test('smeltItem uses two kinds of fuel, and called away it leaves the furnace at work', async () => {
    const bot = makeSmelter({ raw_iron: 10, coal: 1, oak_planks: 2, crafting_table: 1, stick: 2 }, [2]);
    const running = skills.smeltItem(bot, 'raw_iron', 10);
    const clock = setInterval(() => bot.pass(5), 50);
    setTimeout(() => { bot.interrupt_code = true; }, 700);
    assert.equal(await running, false);
    clearInterval(clock);
    bot.interrupt_code = false;
    assert.doesNotMatch(bot.output, /don't have enough|no fuel/);
    const [job] = furnacesAtWork(bot);
    assert.ok(job && bot.furnaces.get('2,64,0').input, bot.output);
    bot.pass(101);
    await skills.collectSmelted(bot);
    assert.equal(bot.carried.iron_ingot, 10, bot.output);
});

test('what there is no room for stays in the furnace, and is not reported as fetched', async () => {
    const bot = makeSmelter({ raw_iron: 4, coal: 2, dirt: 1 }, [2]);
    assert.equal(await skills.startSmelting(bot, 'raw_iron', 4), true, bot.output);
    bot.pass(42);
    bot.slots = 2; // coal and dirt
    bot.output = '';
    assert.equal(await skills.collectSmelted(bot), false);
    assert.deepEqual(bot.thrown, []);
    assert.doesNotMatch(bot.output, /Collected/);
    assert.match(bot.output, /no room .* 4 iron_ingot/);
    assert.equal(furnacesAtWork(bot).length, 1, 'it is still to be fetched');
    bot.slots = 3;
    assert.equal(await skills.collectSmelted(bot), true, bot.output);
    assert.equal(bot.carried.iron_ingot, 4);
});

test('smeltItem with no room for the ingots leaves them in the furnace, and says so', async () => {
    const bot = makeSmelter({ raw_iron: 3, coal: 1, dirt: 1 }, [2]);
    bot.slots = 3; // dirt, and a coal and an iron that are left over: full
    bot.carried.raw_iron = 4;
    bot.carried.coal = 2;
    const clock = setInterval(() => bot.pass(5), 50);
    await skills.smeltItem(bot, 'raw_iron', 3);
    clearInterval(clock);
    assert.deepEqual(bot.thrown, []);
    assert.match(bot.output, /inventory/);
    assert.equal(furnacesAtWork(bot).length, 1);
});

test('smeltItem ends when the furnace is shut on it, and the furnace is still told of', async () => {
    const bot = makeSmelter({ raw_iron: 8, coal: 1 }, [2]), told = [];
    watchFurnaces(bot, { tell: (message) => { told.push(message); return true; } });
    bot.pass(6);
    const start = Date.now();
    setTimeout(() => { bot.currentWindow = null; }, 500); // pushed out of reach, or dead
    const limit = setTimeout(() => { bot.interrupt_code = true; }, 4000); // it would stand there for as long as the furnace burns
    assert.equal(await skills.smeltItem(bot, 'raw_iron', 8), false);
    clearTimeout(limit);
    assert.ok(Date.now() - start < 3000, `it went on for ${Date.now() - start} ms`);
    assert.match(bot.output, /collectSmelted/);
    bot.pass(90);
    assert.equal(told.length, 1, 'nobody stands there any more, so the watch tells');
});

test('adding to a furnace at work never leaves it without its fuel', async () => {
    const bot = makeSmelter({ raw_iron: 7, oak_planks: 3, crafting_table: 1, stick: 2 }, [2]);
    assert.equal(await skills.startSmelting(bot, 'raw_iron', 4), true, bot.output);
    bot.carried.oak_planks = 0;
    bot.carried.crafting_table = bot.carried.stick = 0; // wood is kept back now, but not what burns already
    const f = bot.furnaces.get('2,64,0');
    assert.deepEqual(f.fuel, { name: 'oak_planks', count: 2 });
    await skills.startSmelting(bot, 'raw_iron', 3, 1, bot.blockAt(new Vec3(2, 64, 0)));
    assert.deepEqual(f.fuel, { name: 'oak_planks', count: 2 }, bot.output);
    bot.pass(45);
    assert.equal(f.output.count, 4);
});

test('a furnace that burns takes one kind of fuel, and no more is put in than that does for', async () => {
    const bot = makeSmelter({ raw_iron: 12, coal: 1, oak_planks: 3 }, [2]);
    bot.furnaces.get('2,64,0').burn = 200;
    assert.equal(await skills.startSmelting(bot, 'raw_iron', 12), false);
    const f = bot.furnaces.get('2,64,0');
    assert.equal(f.input.count, 9, 'one on what burns, eight on the coal');
    assert.equal(bot.carried.raw_iron, 3);
    bot.pass(100);
    assert.equal(f.output.count, 9);
});

test('a furnace it had put down stays one to take along when more is put in', async () => {
    const bot = makeSmelter({ raw_iron: 4, coal: 4 }, [2]);
    rememberFurnace(bot, new Vec3(2, 64, 0), { item: 'raw_iron', output: 'iron_ingot', count: 1, per: 200, ticks: 200, placed: true });
    await skills.startSmelting(bot, 'raw_iron', 2, 1, bot.blockAt(new Vec3(2, 64, 0)));
    assert.equal(furnacesAtWork(bot)[0].placed, true);
});

/** A bot that can put blocks down and dig them, in the world of makeBot. `refuses` is a block the server refuses. */
function makeBuilder(refuses = null) {
    const bot = makeBot();
    const carried = { furnace: 1, cobblestone: 5 };
    const world_at = bot.blockAt;
    const set = {};
    Object.assign(bot, {
        output: '', interrupt_code: false, registry: mcData, carried, clicked: [], held: null,
        modes: { isOn: () => false, pause() {} }, tool: { equipForBlock: async () => {} },
        inventory: { items: () => Object.entries(carried).filter(([, count]) => count > 0).map(([name, count]) => ({ name, count, type: mcData.itemsByName[name].id })) },
        lookAt: async () => {}, equip: async (item) => { bot.held = mcData.items[item.type ?? item].name; },
        dig: async (block) => { set[block.position] = 'air'; },
        blockAt: (p) => {
            const block = set[p] ? { name: set[p], boundingBox: set[p] === 'air' ? 'empty' : 'block', getProperties: () => ({}) } : bot.world_at(p);
            return { ...block, position: p };
        },
        world_at,
        placeBlock: async (against, face) => {
            bot.clicked.push(against.name);
            // a click on one of these opens it, and puts nothing down
            if (['crafting_table', 'chest'].includes(against.name) || bot.held === refuses) throw new Error('the server refused');
            set[against.position.plus(face)] = bot.held;
        },
    });
    return bot;
}

test('a furnace is not put down by a click on a crafting table, which would open it', async () => {
    const bot = makeBuilder();
    // the top of the first table is nearest, with a wall beside it
    bot.blocks = { '2,64,0': 'crafting_table', '3,64,0': 'stone', '3,65,0': 'stone', '-2,64,0': 'chest', '0,64,2': 'crafting_table', '0,64,-2': 'chest', '1,64,1': 'crafting_table', '-1,64,-1': 'chest' };
    const set = await setFurnace(bot);
    assert.ok(set, `clicked on ${bot.clicked}: ${bot.output}`);
    assert.ok(!bot.clicked.some(name => /table|chest/.test(name)), `clicked on ${bot.clicked}`);
});

test('a place for the furnace that can not be walked to is said, and is no error', async () => {
    const bot = makeBuilder();
    // on a pillar, with the only floor far below
    bot.world_at = (p) => ({ name: p.y < 60 || (p.x === 0 && p.z === 0 && p.y < 64) ? 'stone' : 'air', boundingBox: p.y < 60 || (p.x === 0 && p.z === 0 && p.y < 64) ? 'block' : 'empty' });
    bot.findBlocks = () => [new Vec3(0, 64, 0), new Vec3(1, 60, 1)];
    bot.inventory.findInventoryItem = () => ({ name: 'furnace' });
    Object.assign(bot.entity, { eyeHeight: 1.62 });
    bot.pathfinder = { setMovements() {}, goto: async () => { throw new Error('No path to the goal!'); } };
    assert.equal(await setFurnace(bot), null);
    assert.match(bot.output, /Could not place the furnace at \(1, 60, 1\)/);
});

test('a sealed cell is shut again when the furnace can not be put in its wall', async () => {
    const bot = makeBuilder('furnace');
    bot.world_at = (p) => {
        const cell = p.x === 0 && p.z === 0 && (p.y === 64 || p.y === 65);
        return { name: cell ? 'cave_air' : 'netherrack', boundingBox: cell ? 'empty' : 'block' };
    };
    assert.equal(await setFurnace(bot), null);
    for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const y of [64, 65])
        assert.equal(bot.blockAt(new Vec3(x, y, z)).boundingBox, 'block', `open at ${x}, ${y}, ${z}: ${bot.output}`);
});

test('a furnace is not told of as done while it is being fetched', async () => {
    const bot = makeSmelter({ raw_iron: 2, coal: 1 }, [2]), told = [];
    watchFurnaces(bot, { tell: (message) => { told.push(message); return true; } });
    await skills.startSmelting(bot, 'raw_iron', 2);
    bot.pass(12);
    const clock = setInterval(() => bot.pass(2), 50);
    assert.equal(await skills.collectSmelted(bot), true, bot.output);
    clearInterval(clock);
    assert.deepEqual(told, []);
    assert.equal(bot.carried.iron_ingot, 2);
});

test('nothing goes on listening to a furnace that was closed', async () => {
    const bot = makeSmelter({ raw_iron: 3, coal: 3 }, [2]);
    await skills.startSmelting(bot, 'raw_iron', 2);
    bot.pass(21);
    await skills.collectSmelted(bot);
    await skills.clearNearestFurnace(bot, bot.blockAt(new Vec3(2, 64, 0)));
    const clock = setInterval(() => bot.pass(5), 50);
    await skills.smeltItem(bot, 'raw_iron', 1);
    clearInterval(clock);
    assert.equal(bot.carried.iron_ingot, 3, bot.output);
    assert.equal(bot.listening, 0);
});

test('generated code gets to the same list of furnaces as the agent', async () => {
    const bot = makeSmelter({ raw_iron: 2, coal: 1 }, [2]);
    Object.assign(bot, { version: '1.21.6' });
    const { bot: wrapped, endowments } = makeSandbox(bot);
    assert.notEqual(wrapped, bot);
    assert.equal(await endowments.skills.startSmelting(wrapped, 'raw_iron', 2), true, bot.output);
    // watchFurnaces writes and removes the file it is given
    for (const name of ['watchFurnaces', 'rememberFurnace', 'forgetFurnace']) assert.equal(endowments.skills[name], undefined, name);
    assert.equal(furnacesAtWork(bot).length, 1);
});

test('smeltItem with nothing in the pack says so, and with its own furnace at work on it goes there', async () => {
    const bot = makeBot();
    Object.assign(bot, { output: '', interrupt_code: false, inventory: { items: () => [], slots: [] }, modes: { pause() {} } });
    assert.equal(await skills.smeltItem(bot, 'raw_iron', 4), false);
    assert.match(bot.output, /do not have enough raw_iron/);
    bot.output = '';
    load(bot, 2, 4);
    assert.equal(await skills.smeltItem(bot, 'raw_iron', 4), false);
    assert.match(bot.output, /do not have enough/, 'loaded with startSmelting, and left on purpose');
    bot.output = '';
    load(bot, 2, 4, { called_off: true });
    bot.interrupt_code = true; // only that it goes there is looked at here
    assert.equal(await skills.smeltItem(bot, 'raw_iron', 4), false);
    assert.match(bot.output, /your furnace at \(2, 64, 0\) has 4 in it/);
    assert.doesNotMatch(bot.output, /do not have enough/);
    bot.output = '';
    assert.equal(await skills.smeltItem(bot, 'raw_gold', 1), false);
    assert.match(bot.output, /do not have enough raw_gold/);
});

test('wood that is kept for other things is not burned, coal and what is over is', () => {
    assert.deepEqual(burnable({ coal: 1, oak_planks: 10, oak_log: 3 }, 13), { coal: 1, oak_planks: 9, oak_log: 0 }, 'whole logs are kept, their planks burn four times as long');
    assert.deepEqual(burnable({ oak_planks: 10 }, 4), { oak_planks: 6 });
    assert.deepEqual(burnable({ oak_planks: 2, stick: 4 }, 9), { oak_planks: 0 });
    assert.deepEqual(burnable({ oak_planks: 2 }, undefined), { oak_planks: 2 });
    assert.equal(planFuel(burnable({ oak_planks: 5 }, 9), 200).ticks, 0);
    // scraps only where they are asked for, and never the only pickaxe
    const pack = { wooden_pickaxe: 1, stone_pickaxe: 1, wooden_sword: 1, stick: 13, oak_sapling: 2, oak_planks: 5 };
    assert.deepEqual(burnable(pack, 5), { stone_pickaxe: 1, oak_planks: 0 });
    assert.deepEqual(burnable(pack, 0, 2), { wooden_pickaxe: 1, stone_pickaxe: 1, stick: 11, oak_sapling: 2, oak_planks: 5 });
    assert.equal(planFuel(burnable(pack, 0, 2), 1800).ticks, 1700, 'eight iron in one furnace');
});

test('the last wood is for a table and a handle, and what is over burns', () => {
    assert.equal(woodKept({}), 6);
    assert.equal(woodKept({ crafting_table: 1 }), 2);
    assert.equal(woodKept({}, true), 2, 'one that stands near is as good');
    assert.equal(woodKept({ crafting_table: 1, stick: 2 }), 0);
    const burns = (have) => planFuel(burnable(have, woodKept(have)), 20000).ticks;
    assert.equal(burns({ oak_planks: 6 }), 0);
    assert.equal(burns({ oak_planks: 8 }), 600);
    assert.equal(burns({ oak_planks: 6, crafting_table: 1, stick: 4 }), 1800);
    assert.equal(burns({ coal: 2 }), 3200);
});

test('the last wood is not burned, and it says what for', async () => {
    const bot = makeSmelter({ raw_iron: 4, oak_planks: 5 }, [2]);
    assert.equal(await skills.startSmelting(bot, 'raw_iron', 4), false);
    assert.match(bot.output, /kept back for a crafting table/);
    assert.equal(bot.carried.oak_planks, 5);
    bot.carried.crafting_table = 1;
    bot.carried.stick = 4;
    assert.equal(await skills.startSmelting(bot, 'raw_iron', 4), true, bot.output);
});

test('a crafting table that stands near counts as one: no wood is kept back for a second', async () => {
    const bot = makeSmelter({ raw_iron: 4, oak_planks: 5, stick: 2 }, [2]);
    bot.table_at = new Vec3(-3, 64, 0);
    assert.equal(await skills.startSmelting(bot, 'raw_iron', 4), true, bot.output);
    assert.doesNotMatch(bot.output, /kept back/);
});
