// The watch on programs that get nowhere (src/agent/library/progress.js), and what the coder does with one.
// The programs run in the real compartment, behind the real membrane, on a stand-in bot.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Vec3 } from 'vec3';

// the coder writes under ./bots, and the linter looks for its rules from here upwards. tmp/ is not in git
const root = fileURLToPath(new URL('../../', import.meta.url));
mkdirSync(path.join(root, 'tmp'), { recursive: true });
const dir = mkdtempSync(path.join(root, 'tmp', 'progress-'));
process.chdir(dir);
const { Coder, applyEdits } = await import('../../src/agent/coder.js');
const { ProgressWatch, declareWait, limitAwaits, traceAwaits } = await import('../../src/agent/library/progress.js');
const { ActionManager } = await import('../../src/agent/action_manager.js');
const skills = await import('../../src/agent/library/skills.js');

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
for (const method of ['log', 'warn', 'error']) console[method] = () => {};
after(() => { process.chdir(root); rmSync(dir, { recursive: true, force: true }); });

function makeBot() {
    const bot = new EventEmitter();
    bot.entity = { position: new Vec3(0, 64, 0) };
    bot.inventory = { slots: [], items() { return this.slots.filter(Boolean); } };
    bot.health = bot.food = 20;
    bot.output = '';
    bot.interrupt_code = false;
    bot.modes = { pause() {}, unPauseAll() {}, isOn: () => false };
    bot.digTime = () => 100;
    bot.never = () => new Promise(() => {});
    bot.stopDigging = () => {};
    return bot;
}

/** Lets the watch look at the bot for `ms`, doing `step` before each look. Returns the first verdict. */
async function watch(bot, ms, step = () => {}, limits = { still: 200, repeating: 600, settle: 30 }) {
    const watching = new ProgressWatch(bot, limits);
    try {
        for (const end = Date.now() + ms; Date.now() < end;) {
            step();
            const verdict = watching.check();
            if (verdict) return verdict.kind;
            await sleep(10);
        }
        return null;
    } finally { watching.close(); }
}

test('nothing at all is a stall', async () => {
    assert.equal(await watch(makeBot(), 500), 'still');
});

test('the same line again and again is a stall, only later (195 s of "No full path" in the live run)', async () => {
    const bot = makeBot();
    let n = 0;
    const began = Date.now();
    assert.equal(await watch(bot, 2000, () => { bot.output += `No full path from (90,-33,${n++}): timeout.\n`; }), 'repeating');
    assert.ok(Date.now() - began >= 600);
});

test('going back and forth is a stall, getting somewhere is not', async () => {
    const bot = makeBot();
    let n = 0;
    assert.equal(await watch(bot, 2000, () => { bot.entity.position.x = (n++ >> 2) % 2 * 5; }), 'repeating');
    assert.equal(await watch(bot, 900, () => { bot.entity.position.z += 0.5; }), null);
});

test('items, blocks, health and new lines are progress', async () => {
    const bot = makeBot();
    bot.inventory.slots[9] = { name: 'cobblestone', count: 1 };
    let n = 0;
    const every = (fn) => () => { if (n++ % 4 === 0) fn(); };
    assert.equal(await watch(bot, 900, every(() => bot.inventory.slots[9].count++)), null);
    bot.health = 1;
    assert.equal(await watch(bot, 900, every(() => bot.health += 0.5)), null);
    const at = new Vec3(1, 64, 0);
    assert.equal(await watch(bot, 900, every(() => bot.emit('blockUpdate', { name: 'stone', position: at }, { name: 'air', position: at }))), null);
    assert.equal(await watch(bot, 900, every(() => bot.output += 'step ' + 'x'.repeat(n) + '\n')), null);
});

test('losing health, flowing water and far away blocks are not progress', async () => {
    const bot = makeBot();
    const near = new Vec3(1, 64, 0), far = new Vec3(40, 64, 0);
    assert.equal(await watch(bot, 900, () => {
        bot.health -= 0.1;
        bot.emit('blockUpdate', { name: 'air', position: near }, { name: 'water', position: near });
        bot.emit('blockUpdate', { name: 'stone', position: far }, { name: 'air', position: far });
    }), 'still');
});

test('smelting is progress: the count in the open furnace changes, and opening it again and again is not', async () => {
    const bot = makeBot();
    const furnace = { id: 3, slots: [{ name: 'raw_iron', count: 9 }, null, { name: 'iron_ingot', count: 1 }] };
    bot.currentWindow = furnace;
    let n = 0;
    assert.equal(await watch(bot, 900, () => { if (n++ % 4 === 0) { furnace.slots[0].count--; furnace.slots[2].count++; } }), null);
    assert.equal(await watch(bot, 900, () => { bot.currentWindow = bot.currentWindow ? null : furnace; }), 'still');
});

test('a dig may take the time the block takes, and no more by being begun again', async () => {
    const bot = makeBot();
    bot.digTime = () => -3000; // times 1.5 plus 5 s: half a second
    const block = { name: 'obsidian', position: new Vec3(1, 63, 0) };
    bot.targetDigBlock = block;
    const began = Date.now();
    let n = 0;
    assert.equal(await watch(bot, 3000, () => { bot.targetDigBlock = n++ % 5 === 4 ? null : block; }), 'still');
    const took = Date.now() - began;
    assert.ok(took > 600 && took < 1500, `took ${took} ms`);
});

test('a declared wait stops the clock until it is over', async () => {
    const bot = makeBot();
    declareWait(bot, 'a blaze overhead', 500);
    const began = Date.now();
    assert.equal(await watch(bot, 2000), 'still');
    assert.ok(Date.now() - began >= 650);
});

test('the marks move no line and leave the value of an await alone', async () => {
    const src = `(async (bot) => {\nconst a = await (1, 2);\nfor (const x of [1]) await x; // done\nreturn a + (await Promise.resolve(3));\n})`;
    const traced = traceAwaits(src);
    assert.equal(traced.split('\n').length, src.split('\n').length);
    const main = new Function('__at', '__on', '__turn', `return ${traced}`)(() => 1, (_id, v) => v, () => {});
    assert.equal(await main({}), 5);
});

test('a look with no physics tick after it, and a fish that never bites, end by themselves', { timeout: 5000 }, async () => {
    const bot = { look: async (yaw, _pitch, force) => { bot.yaw = yaw; if (!force) await new Promise(() => {}); }, fish: () => new Promise(() => {}) };
    limitAwaits(bot, { look: 50, fish: 50 });
    await bot.look(1, 0, true);
    await bot.look(2, 0);
    assert.equal(bot.yaw, 2);
    await assert.rejects(bot.fish(), /Nothing bit/);
});

/** An agent whose model gives these answers, one after another. */
function makeAgent(answers) {
    const bot = makeBot();
    const agent = {
        name: 'unit_test_progress', bot, asked: [],
        history: { add() {}, getHistory: () => [] },
        requestInterrupt() { bot.interrupt_code = true; },
        clearBotLogs() { bot.output = ''; bot.interrupt_code = false; },
        isIdle: () => true,
        cleanKill(message) { throw new Error('killed: ' + message); },
        prompter: {
            skill_libary: { getAllSkillDocs: async () => ['skills.wait\n', 'skills.waitUntil\n', 'skills.checkedStep\n', 'skills.within\n'] },
            promptCoding: async (messages) => { agent.asked.push(messages); return answers[agent.asked.length - 1] ?? 'no more answers'; },
        },
    };
    agent.actions = new ActionManager(agent);
    agent.coder = new Coder(agent);
    agent.coder.stall_limits = Object.assign(agent.coder.stall_limits ?? {}, { still: 400, repeating: 1200, grace: 300, max_frozen: 500 });
    return agent;
}
const program = (code) => '```js\n' + code + '\n```';
async function runProgram(agent) {
    while (!agent.coder.code_template || !agent.coder.code_lint_template) await sleep(20); // read when the coder is made
    let result;
    await agent.actions.runAction('action:newAction', async () => { result = await agent.coder.generateCode(agent.history); });
    return result;
}

test('a program that hangs on a promise that never settles is stopped, and the model is told the line', { timeout: 15000 }, async () => {
    const agent = makeAgent([program(`log(bot, 'before');\nconst get = async () => {\n    await bot.never();\n};\ntry {\n    await get();\n} finally {\n    bot.cleaned = true;\n}\nbot.went_on = true;`)]);
    const began = Date.now();
    const result = await runProgram(agent);
    assert.ok(Date.now() - began < 5000);
    assert.match(result, /before/);
    assert.match(result, /STOPPED/);
    assert.match(result, /line 3: await bot\.never\(\);/);
    assert.match(result, /line 6: await get\(\);/);
    assert.match(result, /waitUntil/);
    assert.equal(agent.bot.cleaned, true);
    assert.equal(agent.bot.went_on, undefined);
    assert.equal(agent.bot.interrupt_code, false);
});

test('code_stall_secs sets how long, and 0 lets a program stand', { timeout: 15000 }, async () => {
    const { default: settings } = await import('../../src/agent/settings.js');
    settings.code_stall_secs = 0;
    const agent = makeAgent([program(`await skills.wait(bot, 1500);\nlog(bot, 'stood');`)]);
    agent.coder.stall_limits = new Coder(agent).stall_limits;
    assert.equal(agent.coder.stall_limits.still, Infinity);
    settings.code_stall_secs = 30;
    assert.equal(new Coder(agent).stall_limits.still, 30000);
    delete settings.code_stall_secs;
    assert.equal(new Coder(agent).stall_limits.still, 20000);
    const result = await runProgram(agent);
    assert.match(result, /stood/);
    assert.doesNotMatch(result, /STOPPED/);
});

test('a program that polls for something that never comes is stopped', { timeout: 15000 }, async () => {
    const agent = makeAgent([program(`while (!bot.arrived) {\n    await skills.wait(bot, 50);\n}`)]);
    assert.match(await runProgram(agent), /STOPPED[\s\S]*line 2: await skills\.wait\(bot, 50\);/);
});

test('a stopped program does nothing later, whatever it was waiting for', { timeout: 15000 }, async () => {
    const agent = makeAgent([program(`bot.later = 0;\nconst side = async () => { while (true) { try { await bot.slow(); } catch (e) { bot.caught = true; } bot.later++; } };\nconst job = side();\nawait bot.never();\nawait job;`)]);
    agent.bot.slow = () => sleep(900);
    const result = await runProgram(agent);
    assert.match(result, /STOPPED/, agent.asked[1]?.at(-1).content);
    const { later } = agent.bot;
    await sleep(1200);
    assert.equal(agent.bot.later, later);
});

test('an endless loop with no await ends in seconds with the line, and does not freeze the process', { timeout: 15000 }, async () => {
    const agent = makeAgent([program(`let i = 0;\nwhile (true) {\n    try { i++; } catch (e) { i = 0; }\n}\nawait skills.wait(bot, 1);`)]);
    await runProgram(agent);
    assert.match(agent.asked[1].at(-1).content, /THREW ERROR: Error: the loop with line 2: while \(true\) \{ ran for/);
});

test('a program that gets on is left alone, and its Map stays a Map across an await', { timeout: 15000 }, async () => {
    const agent = makeAgent([program(`const make = async () => { await skills.wait(bot, 1); return new Map([['a', 1]]); };\nconst map = await make();\nfor (let i = 0; i < 12; i++) {\n    bot.entity.position.x += 3;\n    await skills.wait(bot, 100);\n}\nlog(bot, 'map says ' + map.get('a'));`)]);
    const result = await runProgram(agent);
    assert.match(result, /map says 1/);
    assert.doesNotMatch(result, /STOPPED/);
});

test('a dig the server refuses is not progress: the block is back two seconds later', async () => {
    const bot = makeBot();
    const at = new Vec3(1, 64, 0);
    bot.blockAt = () => ({ name: 'stone', position: at });
    let n = 0;
    assert.equal(await watch(bot, 2000, () => { if (n++ % 8 === 0) bot.emit('blockUpdate', { name: 'stone', position: at }, { name: 'air', position: at }); }), 'still');
});

test('a function a program leaves on the bot works in later ones, unless its program was stopped', { timeout: 15000 }, async () => {
    const saved = `bot.sum = async (n) => {\n    let s = 0;\n    for (let i = 0; i < n; i++) s += i;\n    await skills.wait(bot, 1);\n    return s;\n};`;
    const call = program(`log(bot, 'sum ' + await bot.sum(100));`);
    const agent = makeAgent([program(saved + `\nawait skills.wait(bot, 1);`), call, program(saved + `\nawait bot.never();`), call]);
    await runProgram(agent);
    await sleep(900); // longer than max_frozen
    assert.match(await runProgram(agent), /sum 4950/);
    assert.match(await runProgram(agent), /STOPPED/);
    await runProgram(agent);
    assert.match(agent.asked[4].at(-1).content, /was stopped, and with it what it left on the bot: define it again/);
});

test('an interrupt from outside still ends a program that hangs, before the agent would be killed', { timeout: 15000 }, async () => {
    const agent = makeAgent([program(`await bot.never();`)]);
    agent.coder.stall_limits.still = 60000;
    const running = runProgram(agent);
    await sleep(500);
    await agent.actions.stop();
    assert.equal(await running, null);
});

// ---- answers that need a second try ----

test('style alone does not cost a rewrite: the lines that did in the live run', { timeout: 15000 }, async () => {
    const agent = makeAgent([program([
        `const b = bot.nothing; let wet = false, state = '';`,
        `try { const w = b.getProperties().waterlogged; wet = w === true || w === 'true'; } catch (e) { }`,
        `const fn = async () => { await skills.wait(bot, 1); };`,
        `const job = (async () => fn())().then(() => { state = 'ok'; }, e => { state = e?.message || 'error'; });`,
        `await job;`,
        `for (const m of ['hunting']) try { bot.modes.pause(m); } catch (e) {}`,
        `log(bot, 'state ' + state);`].join('\n'))]);
    assert.match(await runProgram(agent), /state ok/);
    assert.equal(agent.asked.length, 1);
});

for (const [what, code, message] of [
    ['a name that does not exist', 'await skills.wait(bot, 1);\nlog(bot, nowhere);', /'nowhere' is not defined[\s\S]*Line 2/],
    ['a promise nobody waits for', 'async function f() { await skills.wait(bot, 1); }\nf();', /Line 2/],
    ['setTimeout', 'await skills.wait(bot, 1);\nsetTimeout(() => {}, 5);', /setTimeout[\s\S]*skills\.wait\(bot, ms\)[\s\S]*Line 2/],
    ['the raw client (cost two programs in the live run)', `await skills.wait(bot, 1);\nbot._client.on('x', () => {});`, /bot\._client is not available/],
]) {
    test(`${what} is still told before anything runs`, { timeout: 15000 }, async () => {
        const agent = makeAgent([program(code), program(`log(bot, 'second');\nawait skills.wait(bot, 1);`)]);
        assert.match(await runProgram(agent), /second/);
        assert.match(agent.asked[1].at(-1).content, /Code lint error/);
        assert.match(agent.asked[1].at(-1).content, message);
    });
}

test('an error is fixed with only the lines that change', { timeout: 15000 }, async () => {
    const edit = (a, b) => '```\n<<<<<<< SEARCH\n' + a + '\n=======\n' + b + '\n>>>>>>> REPLACE\n```';
    const agent = makeAgent([
        program(`bot.runs = (bot.runs ?? 0) + 1;\nconst cost = '$1';\nawait bot.nope();\nlog(bot, 'done ' + bot.runs + cost);`),
        edit('await bot.nap();', 'await skills.wait(bot, 1);'),
        edit('await bot.nope();', `await skills.wait(bot, 1);\nlog(bot, "$& kept");`),
    ]);
    const result = await runProgram(agent);
    assert.match(agent.asked[1].at(-1).content, /nope is not a function \(at line 3: await bot\.nope\(\);\)[\s\S]*SEARCH/);
    assert.match(agent.asked[2].at(-1).content, /not in your program/);
    assert.match(result, /\$& kept\ndone 2\$1/);
});

test('an error from inside a skill names the line of the program that called it', { timeout: 15000 }, async () => {
    const agent = makeAgent([program(`const go = async () => {\n    await bot.fail();\n};\nawait go();`)]);
    agent.bot.fail = async () => { await sleep(5); throw new Error('host failure'); };
    await runProgram(agent);
    assert.match(agent.asked[1].at(-1).content, /host failure \(at line 2: await bot\.fail\(\);\)/);
});

test('changes that fit twice are refused', () => {
    assert.match(applyEdits('a();\na();', '<<<<<<< SEARCH\na();\n=======\nb();\n>>>>>>> REPLACE').error, /2 times/);
    assert.equal(applyEdits('a();', 'b();'), null);
    assert.equal(applyEdits('a();\r\nb();', '<<<<<<< SEARCH\r\na();\r\n=======\r\n>>>>>>> REPLACE').code, '\nb();');
});

// ---- the helpers a program can call (src/agent/library/checked.js), called from one ----

test('waitUntil may stand still for longer than a stall, and says how it ended', { timeout: 15000 }, async () => {
    const agent = makeAgent([program(`const t = Date.now();\nconst yes = await skills.waitUntil(bot, 'the bell', () => Date.now() - t > 1100, 5);\nconst no = await skills.waitUntil(bot, 'a dragon', () => bot.dragon.near, 0.5);\nlog(bot, yes + ' ' + no);`)]);
    const result = await runProgram(agent);
    assert.match(result, /for the bell: it is so[\s\S]*for a dragon: it did not happen\. The check itself failed: Cannot read[\s\S]*true false/);
    assert.doesNotMatch(result, /STOPPED/);
});

test('within ends an action that hangs, and the program goes on', { timeout: 15000 }, async () => {
    const agent = makeAgent([program([
        `const a = await skills.within(bot, 0.2, 'open the box', () => bot.never());`,
        `const b = await skills.within(bot, 0.2, 'wait long', () => skills.wait(bot, 60000));`,
        `const c = await skills.within(bot, 1, 'break', async () => { await skills.wait(bot, 1); throw new Error('no box'); });`,
        `const d = await skills.within(bot, 1, 'count', () => 7);`,
        `log(bot, [a, b, c, d].join());`].join('\n'))]);
    agent.coder.stall_limits.still = agent.coder.stall_limits.repeating = 5000;
    const result = await runProgram(agent);
    assert.match(result, /open the box took too long[\s\S]*wait long took too long[\s\S]*Failed: break: no box[\s\S]*false,false,false,7/);
    assert.equal(agent.bot.interrupt_code, false);
});

test('checkedStep believes the world and not the call', { timeout: 15000 }, async () => {
    const agent = makeAgent([program([
        `bot.tries = 0;`,
        `const a = await skills.checkedStep(bot, 'lever', () => { bot.tries++; }, () => bot.tries === 2, 1);`,
        `const b = await skills.checkedStep(bot, 'gate', () => true, () => false, 1, 1);`,
        `const c = await skills.checkedStep(bot, 'lever again', () => { bot.tries++; }, () => bot.tries === 2);`,
        `log(bot, [a, b, c, bot.tries].join());`].join('\n'))]);
    agent.coder.stall_limits.still = agent.coder.stall_limits.repeating = 5000;
    assert.match(await runProgram(agent), /Step done: lever\.[\s\S]*STEP FAILED: gate[\s\S]*already done: lever again[\s\S]*true,false,true,2/);
});

// ---- what a second reader broke ----

test('a refused dig is not progress either when the server says that the block is back', async () => {
    const bot = makeBot();
    const at = new Vec3(1, 64, 0);
    let name = 'stone', n = 0;
    const turn = (to) => { const before = { name, position: at }; name = to; bot.emit('blockUpdate', before, { name, position: at }); };
    bot.blockAt = () => ({ name, position: at });
    const cycle = () => { n++; if (n % 12 === 0) turn('air'); if (n % 12 === 2) turn('stone'); };
    assert.equal(await watch(bot, 2000, cycle), 'still');
    // faster than a change can settle: that must not put the verdict off for ever
    assert.equal(await watch(bot, 2000, () => turn(name === 'air' ? 'stone' : 'air')), 'still');
});

test('a block dug under water is progress, though water takes its place', async () => {
    const bot = makeBot();
    let n = 0;
    bot.blockAt = () => ({ name: 'water' });
    assert.equal(await watch(bot, 900, () => {
        if (n++ % 5) return;
        const position = new Vec3(1, 64, n % 4);
        bot.emit('blockUpdate', { name: 'stone', position }, { name: 'air', position });
        bot.emit('blockUpdate', { name: 'air', position }, { name: 'water', position });
    }), null);
});

test('taking another tool in hand is not progress, wearing one off is', async () => {
    const bot = makeBot();
    const tools = [{ name: 'iron_sword', durabilityUsed: 5 }, { name: 'iron_pickaxe', durabilityUsed: 9 }];
    let n = 0;
    assert.equal(await watch(bot, 900, () => { bot.heldItem = tools[(n++ >> 2) % 2]; }), 'still');
    assert.equal(await watch(bot, 900, () => { if (n++ % 5 === 0) bot.heldItem = { name: 'iron_sword', durabilityUsed: n }; }), null);
});

test('a fish that takes its time and a stay are waits on purpose', async () => {
    const bot = makeBot();
    bot.fish = () => sleep(700);
    bot.look = async () => {};
    limitAwaits(bot);
    const fishing = bot.fish();
    assert.equal(await watch(bot, 600), null);
    await fishing;
    assert.equal(bot.declared_wait, null);
    bot.blockAt = () => null;
    const staying = skills.stay(bot, 1);
    assert.equal(await watch(bot, 600), null);
    bot.interrupt_code = true;
    await staying;
    assert.equal(bot.declared_wait, null);
});

test('a wait that was cut short is no longer declared', async () => {
    const bot = makeBot();
    const waiting = skills.wait(bot, 60000);
    await sleep(50);
    assert.ok(bot.declared_wait);
    bot.interrupt_code = true;
    await waiting;
    assert.equal(bot.declared_wait, null);
});

test('an await that threw before it began is not named as the one it hangs on', { timeout: 15000 }, async () => {
    const agent = makeAgent([program(`const go = async () => {\n    try { await skills.wait(bot, bot.nothing.ms); } catch (e) { }\n    while (!bot.there) await skills.wait(bot, 20);\n};\nawait go();`)]);
    const result = await runProgram(agent);
    assert.match(result, /waiting at line (3|5)/);
    assert.doesNotMatch(result, /called from line 2|waiting at line 2/);
});

test('an endless chain of calls with no loop in it does not freeze the process', { timeout: 15000 }, async () => {
    const agent = makeAgent([program(`const again = async () => {\n    await null;\n    if (Date.now() > bot.safety) return;\n    return again();\n};\nawait again();`)]);
    agent.bot.safety = Date.now() + 5000;
    const began = Date.now();
    await runProgram(agent);
    assert.ok(Date.now() - began < 3000, `took ${Date.now() - began} ms`);
    assert.match(agent.asked[1].at(-1).content, /without letting anything else happen/);
});

test('a loop whose every turn is slow is caught in seconds too', { timeout: 20000 }, async () => {
    const agent = makeAgent([program(`while (Date.now() < bot.safety) { bot.slowly(); }\nawait skills.wait(bot, 1);`)]);
    agent.bot.slowly = () => { for (const end = Date.now() + 300; Date.now() < end;); };
    agent.bot.safety = Date.now() + 8000;
    const began = Date.now();
    await runProgram(agent);
    assert.ok(Date.now() - began < 2500, `took ${Date.now() - began} ms`);
});

test('a stopped program lets go of the keys and takes its listeners with it, one that ended keeps them', { timeout: 15000 }, async () => {
    const listen = `bot.on('beat', () => { bot.beats = (bot.beats ?? 0) + 1; });`;
    const agent = makeAgent([program(listen + `\nawait skills.wait(bot, 1);`), program(listen + `\nbot.once('beat', () => { bot.beats += 100; });\nbot.setControlState('forward', true);\nawait bot.never();`)]);
    const { bot } = agent;
    bot.keys = {};
    bot.setControlState = (key, on) => { bot.keys[key] = on; };
    bot.clearControlStates = () => { bot.keys = {}; };
    const host = () => {};
    await runProgram(agent);
    const running = runProgram(agent);
    await sleep(200);
    bot.on('beat', host); // a skill's or a mode's own, begun meanwhile
    assert.match(await running, /STOPPED/);
    assert.deepEqual(bot.keys, {});
    bot.beats = 0;
    bot.emit('beat');
    assert.equal(bot.beats, 1);
    assert.ok(bot.listeners('beat').includes(host));
});

test('a function saved by an earlier program stops with the program that called it', { timeout: 15000 }, async () => {
    const agent = makeAgent([
        program(`bot.count = 0;\nbot.work = async () => { while (true) { try { await bot.slow(); } catch (e) { } bot.count++; } };\nawait skills.wait(bot, 1);`),
        program(`await bot.work();`), program(`await skills.wait(bot, 1);\nlog(bot, typeof bot.work);`)]);
    agent.bot.slow = () => sleep(900);
    await runProgram(agent);
    assert.match(await runProgram(agent), /STOPPED/);
    await sleep(1000);
    const { count } = agent.bot;
    await sleep(1200);
    assert.equal(agent.bot.count, count);
    assert.match(await runProgram(agent), /function/);
});

test('what a program does to clean up is done to the end when it is stopped', { timeout: 15000 }, async () => {
    const agent = makeAgent([program(`bot.done = [];\ntry {\n    await bot.never();\n} finally {\n    bot.done.push('a');\n    if (bot.done) { await skills.wait(bot, 1); bot.done.push('b'); }\n    bot.done.push('c');\n}\nbot.done.push('d');`)]);
    assert.match(await runProgram(agent), /STOPPED/);
    assert.deepEqual([...agent.bot.done], ['a', 'b', 'c']);
});

test('a check that never answers does not hold waitUntil or checkedStep', { timeout: 15000 }, async () => {
    const bot = makeBot();
    const began = Date.now();
    assert.equal(await skills.waitUntil(bot, 'an answer', () => bot.never(), 0.5), false);
    assert.ok(Date.now() - began < 1500);
    assert.match(bot.output, /did not happen/);
});

for (const name of ['console.table(1)', 'status', 'name', 'performance.now()'])
    test(`${name} is in a browser and not in the sandbox: told before anything runs`, { timeout: 15000 }, async () => {
        const agent = makeAgent([program(`await skills.wait(bot, 1);\nlog(bot, 'half done');\nlog(bot, String(${name}));`), program(`await skills.wait(bot, 1);`)]);
        await runProgram(agent);
        assert.match(agent.asked[1].at(-1).content, /Code lint error[\s\S]*is not defined/);
    });
