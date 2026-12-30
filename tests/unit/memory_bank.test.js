// The facts the program keeps by itself: they come from what happens to the bot, outlive a restart, and are in
// every prompt. The bot here is an event emitter with a body that the tests move.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { rmSync, readFileSync, writeFileSync } from 'fs';
import { Vec3 } from 'vec3';
import { setSettings } from '../../src/agent/settings.js';
import { History } from '../../src/agent/history.js';
import { MemoryBank, duration } from '../../src/agent/memory_bank.js';
import { Prompter } from '../../src/models/prompter.js';
import { SelfPrompter } from '../../src/agent/self_prompter.js';
import { Agent } from '../../src/agent/agent.js';
import { executeCommand } from '../../src/agent/commands/index.js';

const names = [], bots = [];
after(() => {
    for (const bot of bots) bot.emit('end');
    for (const name of names) rmSync(`./bots/${name}`, { recursive: true, force: true });
});
for (const kind of ['log', 'warn', 'error']) {
    const real = console[kind];
    console[kind] = () => {};
    after(() => { console[kind] = real; });
}

function makeBot() {
    const bot = new EventEmitter();
    bots.push(bot);
    const blocks = new Map(); // "x,y,z" -> name
    Object.assign(bot, {
        isAlive: true, health: 20, game: { dimension: 'overworld' }, entity: { position: new Vec3(0.5, 64, 0.5) },
        inventory: { slots: [] }, registry: { blocksByName: { nether_portal: { id: 1 } } }, blocks,
        blockAt: position => ({ name: blocks.get(`${position.x},${position.y},${position.z}`) ?? 'air', position }),
        findBlock: ({ point, maxDistance }) => {
            for (const [key, name] of blocks) {
                const position = new Vec3(...key.split(',').map(Number));
                if (name === 'nether_portal' && position.distanceTo(point) <= maxDistance) return { name, position };
            }
            return null;
        },
        openContainer: () => Promise.resolve({ containerItems: () => bot.in_chest }),
    });
    return bot;
}
function makeAgent(name = `unit_test_bank_${names.length}`) {
    if (!names.includes(name)) {
        names.push(name);
        rmSync(`./bots/${name}`, { recursive: true, force: true });
    }
    setSettings({ max_messages: 30 });
    const agent = { name, self_prompter: { state: 1, prompt: 'Kill the dragon', isStopped: () => false } };
    agent.history = new History(agent);
    agent.bank = new MemoryBank(agent);
    agent.bot = makeBot();
    return agent;
}
const move = (bot, dimension, x, y, z) => { bot.game.dimension = dimension; bot.entity.position = new Vec3(x + 0.5, y, z + 0.5); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('a place is remembered by name, over a restart, with its distance and direction', () => {
    const agent = makeAgent();
    agent.bank.watch(agent.bot);
    assert.match(agent.bank.remember('Home', { x: 30.7, y: 70, z: -40.2 }, 'overworld', 'chests and furnaces'), /Remembered Home at \(30, 70, -41\)/);
    const again = makeAgent(agent.name);
    again.bank.load();
    again.bank.watch(again.bot);
    assert.match(again.bank.facts(), /- Home: \(30, 70, -41\) overworld, 51 blocks north-east\. chests and furnaces/);
    assert.match(again.bank.facts(), /restarted once, last \d+ s ago\. That is not a death/);
    assert.equal(again.bank.find('home').x, 30);
    move(again.bot, 'the_nether', 0, 64, 0);
    assert.match(again.bank.facts(), /- Home: \(30, 70, -41\) overworld\. chests/, 'no distance to another dimension');
    assert.match(again.bank.forget('home'), /Forgot Home/);
    assert.equal(again.bank.find('home'), null);
});

test('directions follow the game: north is -z and east is +x', () => {
    const { bank, bot } = makeAgent();
    bank.watch(bot);
    for (const [x, z, way] of [[0, -50, 'north'], [50, 0, 'east'], [0, 50, 'south'], [-50, 0, 'west'], [-50, -50, 'north-west'], [50, 50, 'south-east']])
        assert.match(bank.where({ x, y: 64, z, dimension: 'overworld' }), new RegExp(`blocks ${way}$`));
});

test('both ends of a portal are written down, and a move without a portal is not', () => {
    const { bank, bot } = makeAgent();
    bank.watch(bot);
    move(bot, 'overworld', 60, -54, -7);
    bank.look();
    move(bot, 'the_nether', 18, 74, -14);
    bank.look(); // the portal is not loaded yet
    assert.equal(bank.ofKind('portal').length, 0);
    bot.blocks.set('18,74,-14', 'nether_portal');
    bank.look();
    const facts = bank.facts();
    assert.match(facts, /portal_\d: \(18, 74, -14\) the_nether, here, leads to \(60, -54, -7\) overworld/);
    assert.match(facts, /portal_\d: \(60, -54, -7\) overworld, leads to \(18, 74, -14\) the_nether/);
    bot.blocks.clear();
    bank.check();
    assert.match(bank.facts(), /\(18, 74, -14\) the_nether.*NOT LIT/);
    move(bot, 'overworld', 500, 64, 500);
    for (let i = 0; i < 25; i++) bank.look();
    assert.equal(bank.ofKind('portal').length, 2);
});

test('the near end of a portal is where the bot left, not where it was last looked at', () => {
    const { bank, bot } = makeAgent();
    bank.watch(bot);
    move(bot, 'overworld', 0, 64, 0);
    bank.look();
    move(bot, 'overworld', 8, 65, 8); // into the gate, and through it before the next look
    bot.game.dimension = 'the_nether';
    bot.emit('game');
    move(bot, 'the_nether', 1, 99, 1);
    bot.emit('game'); // the game mode, sent again on arrival
    bot.blocks.set('1,99,1', 'nether_portal');
    bank.look();
    assert.match(bank.facts(), /\(8, 65, 8\) overworld, leads to \(1, 99, 1\) the_nether/);
});

test('the way into the End is written down as the stronghold', () => {
    const { bank, bot } = makeAgent();
    bank.watch(bot);
    move(bot, 'overworld', 900, 30, -1200);
    bank.look();
    move(bot, 'the_end', 100, 49, 0);
    bank.look();
    assert.match(bank.facts(), /\(900, 30, -1200\) overworld\. the END portal, in the stronghold/);
});

test('a chest is remembered with what was in it when it was closed, until it is gone', async () => {
    const { bank, bot } = makeAgent();
    bank.watch(bot);
    bot.blocks.set('3,64,0', 'chest');
    const open = async (items) => {
        bot.in_chest = items;
        bot.emit('windowClose', await bot.openContainer({ name: 'chest', position: new Vec3(3, 64, 0) }));
    };
    await open([{ name: 'blaze_rod', count: 4 }]);
    await open([{ name: 'blaze_rod', count: 4 }, { name: 'blaze_rod', count: 3 }, { name: 'coal', count: 1 }]);
    bank.check();
    assert.match(bank.facts(), /chest_1 \(chest\): \(3, 64, 0\) overworld, 3 blocks east\. Had 7 blaze_rod, 1 coal when closed/);
    assert.equal(bank.ofKind('chest').length, 1);
    bot.blocks.set('3,64,0', 'air');
    bank.check();
    assert.equal(bank.ofKind('chest').length, 0);
});

test('chests side by side stay apart, and both halves of a double chest are one', async () => {
    const { bank, bot } = makeAgent();
    bank.watch(bot);
    // seen from the front of a chest that faces north, its left half is the one with the smaller x
    const open = async (x, type, item) => {
        bot.in_chest = [{ name: item, count: 1 }];
        const block = { name: 'chest', position: new Vec3(x, 64, 0), getProperties: () => ({ type, facing: 'north' }) };
        bot.emit('windowClose', await bot.openContainer(block));
    };
    await open(0, 'left', 'coal');
    await open(1, 'right', 'iron_ingot');
    assert.equal(bank.ofKind('chest').length, 1, 'the same chest by its other half');
    await open(2, 'left', 'diamond');
    await open(4, 'single', 'bread');
    await open(3, 'right', 'emerald');
    assert.deepEqual(bank.ofKind('chest').map(chest => Object.keys(chest.items)[0]), ['iron_ingot', 'emerald', 'bread']);
});

test('a place the model named is not written over by one the program keeps', () => {
    const { bank, bot } = makeAgent();
    bank.watch(bot);
    bank.remember('portal_1', { x: 1, y: 2, z: 3 }, 'overworld', 'mine');
    bank.remember('Home', { x: 1, y: 2, z: 3 }, 'overworld');
    bank.remember('home', { x: 9, y: 9, z: 9 }, 'overworld');
    assert.notEqual(bank.keep('portal', new Vec3(50, 64, 50), 'overworld'), 'portal_1');
    assert.equal(bank.find('portal_1').note, 'mine');
    assert.deepEqual([bank.ofKind('named').length, bank.find('HOME').x], [2, 9], 'one home, whatever its case');
    assert.match(bank.remember('constructor', { x: 1, y: 2, z: 3 }, 'overworld'), /Remembered constructor/);
});

test('a bed that is gone is not said to be where it respawns', () => {
    const { bank, bot } = makeAgent();
    bank.watch(bot);
    bot.blocks.set('1,64,0', 'red_bed');
    bot.emit('sleep');
    bank.check();
    assert.match(bank.facts(), /- bed: .*so you respawn there/);
    bot.blocks.clear();
    bank.check();
    assert.doesNotMatch(bank.facts(), /- bed:/);
});

test('a restart right after a death is not told as if nothing was lost', () => {
    const agent = makeAgent();
    agent.bank.data.deaths.push({ at: Date.now() - 5000, x: 1, y: 2, z: 3, dimension: 'overworld', items: { coal: 1 } });
    agent.bank.save();
    const again = makeAgent(agent.name);
    again.bank.load();
    assert.doesNotMatch(again.bank.facts(), /you kept your place and your items/);
    assert.match(again.bank.facts(), /You died \d+ s before that/);
});

test('the commands for places and old messages answer as they say', async () => {
    const agent = makeAgent();
    agent.bank.watch(agent.bot);
    agent.actions = { runAction: async (label, action) => { agent.bot.output = ''; await action(); return { message: agent.bot.output, interrupted: false }; } };
    const run = (name, params) => executeCommand(agent, { name, params });
    move(agent.bot, 'overworld', 7, 64, -3);
    assert.match(await run('rememberPlace', { name: 'camp' }), /Remembered camp at \(7, 64, -3\) in overworld/, 'where it stands');
    assert.match(await run('rememberPlace', { name: 'mine', note: 'iron', position: '10, 12, -30' }), /Remembered mine at \(10, 12, -30\)/);
    assert.match(await run('goToPlace', { name: 'nowhere' }), /no place called nowhere\. The places you know: camp, mine/);
    agent.bank.keep('portal', new Vec3(1, 80, 1), 'the_nether', { leads: { x: 5, y: 64, z: 5, dimension: 'overworld' } });
    move(agent.bot, 'the_nether', 0, 80, 0);
    assert.match(await run('goToPlace', { name: 'camp' }), /camp is in overworld and you are in the_nether\. portal_\d at \(1, 80, 1\) leads there/);
    assert.match(await run('forgetPlace', { name: 'Camp' }), /Forgot camp/);
    assert.match(await run('recall', { words: 'iron' }), /RECALLED nothing/);
});

/** An agent with only what handleMessage needs, whose model gives an order and then has nothing to say. */
function makeTalker(promptConvo) {
    const agent = makeAgent();
    agent.bank.watch(agent.bot);
    agent.bot.modes = { flushBehaviorLog: () => '' };
    Object.assign(agent.self_prompter, { isActive: () => true, shouldInterrupt: () => false, handleUserPromptedCmd: () => {} });
    Object.assign(agent, { actions: {}, prompting: 0, prompts_started: 0, prompts_finished: 0, flushBotMessages: () => {}, routeResponse: () => {}, prompter: { promptConvo } });
    agent.bank.onDeath = report => agent.history.add('system', report);
    agent.handle = () => Agent.prototype.handleMessage.call(agent, 'system', 'Go on.', 2);
    return agent;
}
const ORDER = '```command\n{"name": "writeNote", "params": {"key": "ran", "text": "yes"}}\n```';

test('an order from before a death is not carried out, and the next prompt has the report', { timeout: 15000 }, async () => {
    const prompts = [];
    const agent = makeTalker((history) => {
        prompts.push(history.map(turn => turn.content).join('\n'));
        if (prompts.length > 1) return Promise.resolve('');
        Object.assign(agent.bot, { health: 0, isAlive: false });
        agent.bot.emit('death');
        setTimeout(() => { move(agent.bot, 'overworld', 40, 70, 40); Object.assign(agent.bot, { health: 20, isAlive: true }); }, 300);
        return Promise.resolve(ORDER);
    });
    await agent.handle();
    assert.deepEqual(agent.history.notes(), {}, 'the order did not run');
    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /writeNote did NOT run: you died while you were thinking/);
    assert.match(prompts[1], /You have respawned at \(40, 70, 40\)/, 'the model is asked only once the body stands again');
});

test('an order that something else came before is told as not run, and one that nothing did runs', { timeout: 15000 }, async () => {
    const agent = makeTalker(() => { agent.shut_up = true; return Promise.resolve(ORDER); });
    await agent.handle();
    assert.deepEqual(agent.history.notes(), {});
    assert.match(agent.history.turns.at(-1).content, /writeNote did NOT run: a reflex or a player came first/);
    let asked = 0;
    const calm = makeTalker(() => Promise.resolve(++asked === 1 ? ORDER : ''));
    await calm.handle();
    assert.deepEqual(calm.history.notes(), { ran: 'yes' });
});

test('a death is told after the respawn, with the true state and what was lost', { timeout: 10000 }, async () => {
    const { bank, bot } = makeAgent();
    bank.watch(bot);
    const reports = [];
    bank.onDeath = report => reports.push(report);
    move(bot, 'overworld', 5, 64, 5);
    bot.emit('sleep');
    move(bot, 'the_nether', -291, 60, -299);
    bot.inventory.slots = [null, { name: 'blaze_rod', count: 7 }, { name: 'diamond_sword', count: 1 }];
    bank.look();
    // as the game does it: the inventory goes first, then the words, then the health
    bot.inventory.slots = [];
    bank.deathMessage('Opus was slain by Zombified Piglin');
    Object.assign(bot, { health: 0, isAlive: false });
    bot.emit('death');
    const saved = JSON.parse(readFileSync(bank.fp, 'utf8')).deaths[0];
    assert.deepEqual([saved.x, saved.y, saved.z, saved.dimension, saved.items.blaze_rod], [-291, 60, -299, 'the_nether', 7], 'on disk at once');
    let settled = false;
    const waiting = bank.settled().then(() => { settled = true; });
    await wait(200);
    assert.equal(settled, false, 'the next prompt waits while the body is dead');
    move(bot, 'overworld', 12, 71, -40);
    Object.assign(bot, { health: 20, isAlive: true });
    await waiting;
    assert.equal(reports.length, 1);
    assert.match(reports[0], /You died: Opus was slain by Zombified Piglin\. It was at \(-291, 60, -299\) in the_nether, and is death 1/);
    assert.match(reports[0], /respawned at \(12, 71, -40\) in overworld with 20 health, carrying nothing/);
    assert.match(reports[0], /not at your bed/);
    assert.match(reports[0], /You had 7 blaze_rod, 1 diamond_sword/);
    bank.look();
    assert.equal(bank.crossing, null, 'coming back in another dimension is no portal');
    assert.match(bank.facts(), /1 death\./);
    assert.match(bank.facts(), /death_1: \(-291, 60, -299\) the_nether, \d+ s ago\. Opus was slain by Zombified Piglin\. You had 7 blaze_rod/);
    assert.equal(bank.find('death_1').z, -299);
});

test('the facts and notes are in the prompt of a profile that asks for the memory only, exactly as they are', async () => {
    const agent = makeAgent();
    agent.bank.watch(agent.bot);
    agent.bank.remember('home', { x: 1, y: 2, z: 3 }, 'overworld');
    agent.history.memory = "regex /a$'/ and $& and $`";
    const fill = prompt => Prompter.prototype.replaceStrings.call({ agent }, prompt, [], null, [{ role: 'user', content: "code /b$'/" }]);
    const prompt = await fill("You are $NAME.\nSummarized memory:'$MEMORY'\nThe end.");
    assert.match(prompt, /^You are \S+\.\nYOUR NOTES:\nFacts the program keeps[^]*- home: \(1, 2, 3\)[^]*no plan noted[^]*\nSummarized memory:'/);
    assert.ok(prompt.endsWith("Summarized memory:'regex /a$'/ and $& and $`'\nThe end."), 'and the memory is not taken for a pattern');
    assert.ok((await fill('Turns: $TO_SUMMARIZE. The end.')).includes("code /b$'/"));
    agent.history.note('current_plan', 'get 7 rods, then eyes');
    const own = await fill("$NOTES\n'$MEMORY'");
    assert.match(own, /- current_plan \(written \d+ s ago\): get 7 rods, then eyes/);
    assert.equal(own.match(/Facts the program keeps/g).length, 1);
    assert.doesNotMatch(own, /no plan noted/);
});

test('the facts stay whatever happens to the summary, and stay short', async () => {
    const agent = makeAgent();
    agent.history.max_messages = 8;
    agent.history.summary_chunk_size = 6;
    agent.prompter = { promptMemSaving: () => Promise.resolve('I forgot everything.') };
    agent.bank.watch(agent.bot);
    for (let i = 0; i < 100; i++) agent.bank.remember(`place ${i}`, { x: i, y: 64, z: 0 }, 'overworld');
    for (let i = 0; i < 80; i++) agent.bank.keep('chest', new Vec3(i * 3, 10, 0), 'overworld', { block: 'chest', items: { dirt: 64 } });
    for (let i = 0; i < 80; i++) await agent.history.add('someone', `message ${i}`);
    await agent.history.compacting;
    const facts = agent.bank.facts();
    assert.match(facts, /- place 0: /);
    assert.match(facts, /\d+ older messages are no longer in the conversation below\. The recall command/);
    assert.ok(facts.length < 9000, `${facts.length} characters`);
});

test('recall finds what left the conversation, the newest first', async () => {
    const agent = makeAgent();
    assert.match(agent.history.recall('eye'), /RECALLED nothing/);
    await agent.history.appendFullHistory([
        { role: 'system', content: 'The eye flew toward angle 41.', time: Date.now() - 3 * 3600000 },
        { role: 'assistant', content: 'Looking.\n{"name": "recall", "params": {"words": "eye angle"}}', time: Date.now() },
        { role: 'system', content: `${'x '.repeat(900)}Second EYE at angle 47 ${'y '.repeat(900)}`, time: Date.now() - 60000 },
    ]);
    const answer = agent.history.recall('eye angle');
    assert.match(answer, /60 s ago, system: \.\.\.[^\n]*Second EYE at angle 47[^\n]*\.\.\.\n- 3 h 0 min ago, system: The eye flew toward angle 41\.$/);
    assert.equal(answer.match(/\n- /g).length, 2, 'not its own question');
});

test('broken or missing facts do not end the start', () => {
    const agent = makeAgent();
    writeFileSync(agent.bank.fp, '{"places": {"ho');
    agent.bank.load();
    assert.match(agent.bank.facts(), /^- Run: /);
    const older = makeAgent();
    older.history.save();
    older.bank.load();
    assert.match(older.bank.facts(), /start time not known/, 'a run from before there were facts');
});

test('the goal loop goes on after a round that throws', { timeout: 5000 }, async () => {
    let rounds = 0;
    const agent = { handleMessage: () => {
        if (++rounds === 1) return Promise.reject(new Error('disk full'));
        agent.self_prompter.interrupt = true;
        return Promise.resolve(true);
    } };
    agent.self_prompter = new SelfPrompter(agent);
    await agent.self_prompter.startLoop();
    assert.equal(rounds, 2);
    assert.equal(agent.self_prompter.loop_active, false);
});

test('durations read easily', () => {
    assert.deepEqual([4000, 720000, 11100000].map(duration), ['4 s', '12 min', '3 h 5 min']);
});
