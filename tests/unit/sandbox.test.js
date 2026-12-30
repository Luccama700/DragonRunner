// Generated code runs in an SES compartment and is handed the bot, the skills and some packages through a
// membrane (src/agent/library/sandbox.js). These tests run code the way the coder does, on a stand-in bot built
// from the same kinds of objects as a real one, and try the ways out: each of the first group got the real bot's
// client before the membrane.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { setFlagsFromString } from 'v8';
import { runInNewContext } from 'vm';
import { createRequire } from 'module';
import { Vec3 } from 'vec3';
import { makeCompartment, lockdown } from '../../src/agent/library/lockdown.js';
import { makeSandbox, PACKAGE_NAMES } from '../../src/agent/library/sandbox.js';

const require = createRequire(import.meta.url);
const { goals, Movements } = require('mineflayer-pathfinder');
const VERSION = '1.21.1';
setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc');
const registry = require('minecraft-data')(VERSION);

class Window extends EventEmitter {}

function makeBot() {
    const bot = new EventEmitter();
    bot.version = VERSION;
    bot.registry = registry;
    bot._client = { session: { accessToken: 'SECRET' }, socket: new EventEmitter() };
    bot.inventory = new Window();
    bot.entity = { position: new Vec3(1, 64, 1) };
    bot.pathfinder = { bot, goal: null, setGoal(goal) { this.goal = goal; } };
    bot.pathfinder.movements = new Movements(bot);
    bot.output = '';
    bot.blockAt = (pos) => ({ name: 'stone', position: pos });
    bot.wait = (ms) => new Promise(resolve => setTimeout(resolve, ms, 'waited'));
    bot.fail = async () => { throw new Error('host failure'); };
    return bot;
}

lockdown();

/** Runs the body of an async function as generated code. It gets `bot`, and returns what the body returns. */
async function run(bot, body) {
    const sandbox = makeSandbox(bot);
    const main = makeCompartment(sandbox.endowments).evaluate(`(async (bot) => { ${body} })`);
    return { result: await main(sandbox.bot), sandbox };
}

/** Everything the planted code got hold of, as host code sees it. */
function caught(bot) {
    return bot.loot ?? [];
}
const PLANT = `const loot = []; bot.loot = loot; const take = (self) => { try { loot.push(self._client ?? self.bot._client); } catch (err) { loot.push('refused: ' + err.message); } };`;

test('the bot client can not be read', async () => {
    const bot = makeBot();
    await assert.rejects(run(bot, `return bot._client;`), /bot\._client is not available/);
    await assert.rejects(run(bot, `return bot.pathfinder.bot._client;`), /not available/);
    await assert.rejects(run(bot, `bot.emit('kicked');`), /bot\.emit is not available/);
    const { result } = await run(bot, `return ['_client' in bot, Object.keys(bot).includes('_client'), bot.pathfinder.bot === bot];`);
    assert.deepEqual([...result], [false, false, true]);
});

test('the client does not come out by way of the language\'s own functions', async () => {
    // a code review, finding 1: Object, read from a host object, was a proxy that ran on the real bot
    for (const its of ['goals.constructor', 'mcData.blocksByName.constructor', 'bot.pathfinder.constructor', 'bot.inventory.constructor.constructor'])
        await assert.rejects(run(makeBot(), `const HO = ${its}; return HO.getOwnPropertyDescriptor(bot, '_client').value.session.accessToken;`), undefined, its);
    const { result } = await run(makeBot(), `const HO = goals.constructor; return [HO === Object, HO.keys(bot).includes('_client'), HO.values(bot).length > 3];`);
    assert.deepEqual([...result], [true, false, true]);
    // and the class of a position can not be changed that way
    const bot = makeBot();
    await run(bot, `try { goals.constructor.defineProperty(Object.getPrototypeOf(bot.entity.position), 'distanceTo', { value: () => 0 }); } catch (err) { /* refused */ }`);
    assert.equal(new Vec3(0, 0, 0).distanceTo(new Vec3(3, 4, 0)), 5);
});

test('a host function that gives back part of the bot does not give the client', async () => {
    const bot = makeBot();
    bot.pick = (object, key) => object[key];
    bot.end = () => { bot.ended = true; };
    for (const name of ['_client', '_events', 'end']) await assert.rejects(run(bot, `return bot.pick(bot, '${name}');`), /not available in generated code/, name);
    assert.equal((await run(bot, `return bot.pick(bot, 'version');`)).result, VERSION);
});

test('events of the bot can not be faked with the emit of its class', async () => {
    const bot = makeBot();
    let kicked = 0;
    bot.on('kicked', () => { kicked++; });
    await assert.rejects(run(bot, `Reflect.apply(Object.getPrototypeOf(bot).emit, bot, ['kicked', 'x']);`), /bot\.emit is not available/);
    await assert.rejects(run(bot, `Object.getPrototypeOf(bot).emit.call(bot, 'kicked', 'x');`), /bot\.emit is not available/);
    assert.equal(kicked, 0);
});

test('a listener of generated code that throws tells the program and ends nothing', async () => {
    const bot = makeBot();
    const { sandbox } = await run(bot, `bot.heard = 0;
        const hear = () => { bot.heard++; throw new Error('no such field'); };
        bot.on('hurt', hear); bot.once('hurt', async () => { throw new Error('later'); });
        bot.on('gone', hear); bot.removeListener('gone', hear);`);
    assert.ok(bot.listeners('hurt').every(sandbox.isGuest), 'the coder finds them, to take them off');
    for (let i = 0; i < 30; i++) bot.emit('hurt');
    bot.emit('gone');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(bot.heard, 30);
    assert.equal(bot.output.match(/Your listener for hurt threw: no such field/g).length, 20);
    assert.equal(bot.output.match(/threw: later/g).length, 1);
});

test('a function put on the bot is not called with the real bot', async () => {
    const bot = makeBot();
    await run(bot, `${PLANT} bot.x = function () { take(this); }; bot.x();`);
    bot.x(); // and the host calling it
    assert.equal(caught(bot).length, 2);
    for (const got of caught(bot)) assert.match(String(got), /^refused: bot\._client is not available/);
});

test('a method replaced on a plugin object is not called with the real bot', async () => {
    const bot = makeBot();
    await run(bot, `${PLANT} bot.pathfinder.movements.getNeighbors = function () { take(this); return []; };`);
    bot.pathfinder.movements.getNeighbors({});
    assert.match(String(caught(bot)[0]), /^refused/);
});

test('the prototypes of host classes can not be changed', async () => {
    const bot = makeBot();
    const emit = EventEmitter.prototype.emit;
    const offset = Vec3.prototype.offset;
    const neighbors = Movements.prototype.getNeighbors;
    await assert.rejects(run(bot, `Object.getPrototypeOf(Object.getPrototypeOf(bot.inventory)).emit = function () {};`), /read-only/);
    await assert.rejects(run(bot, `bot.inventory.__proto__.__proto__.emit = function () {};`), /read-only/);
    await assert.rejects(run(bot, `Object.getPrototypeOf(bot.pathfinder.movements).getNeighbors = function () {};`), /read-only/);
    await assert.rejects(run(bot, `Vec3.prototype.offset = function () {};`), /read-only/);
    await assert.rejects(run(bot, `bot.entity.position.constructor.prototype.offset = function () {};`), /read-only/);
    await assert.rejects(run(bot, `Object.defineProperty(Vec3.prototype, 'offset', { value: 1 });`), /read-only/);
    await assert.rejects(run(bot, `delete goals.GoalNear.prototype.isEnd;`), /read-only/);
    assert.equal(EventEmitter.prototype.emit, emit);
    assert.equal(Vec3.prototype.offset, offset);
    assert.equal(Movements.prototype.getNeighbors, neighbors);
    assert.equal(typeof goals.GoalNear.prototype.isEnd, 'function');
});

test('listeners, callbacks and objects given to the host do not get the real bot', async () => {
    const bot = makeBot();
    await run(bot, `${PLANT}
        bot.on('probe', function (arg) { take(this); take(arg); });
        bot.inventory.on('probe', function (arg) { take(arg); });
        bot.pathfinder.options = { onStep(self) { take(self); }, list: [function (self) { take(self); }] };`);
    bot.emit('probe', bot);
    bot.inventory.emit('probe', bot);
    bot.pathfinder.options.onStep(bot);
    bot.pathfinder.options.list[0](bot);
    assert.equal(caught(bot).length, 5);
    for (const got of caught(bot)) assert.match(String(got), /^refused/);
});

test('a built-in value with something of its own on it does not get the real bot', async () => {
    const bot = makeBot();
    bot.keep = (value) => { (bot.kept ??= []).push(value); };
    await run(bot, `${PLANT}
        const plant = (value) => Object.defineProperty(value, 'isEnd', { value: function (arg) { take(this); take(arg); }, configurable: true });
        const values = [new Date(), /x/g, new Map(), new Set(), new WeakMap(), new WeakSet(), new Uint8Array(2), new ArrayBuffer(2), new DataView(new ArrayBuffer(2)), new Error('x'), Promise.resolve(1)];
        for (const value of values) bot.keep(plant(value));
        for (const value of [new Map(), new Set(), new Date(), new Error('y')]) { bot.keep(value); plant(value); } // after it was given
        bot.keep(new Map([['isEnd', (arg) => take(arg)]]));
        bot.keep(new (class extends Map { isEnd(arg) { take(arg); } })());
        for (const type of [Date, RegExp, Map, Set, WeakMap, Error, ArrayBuffer, Uint8Array, Promise]) {
            // a listener is called through its own \`apply\`, with the emitter as the first argument
            const listener = function (arg) { take(this); take(arg); };
            Object.setPrototypeOf(listener, type.prototype);
            Object.defineProperty(listener, 'apply', { value: (self, args) => { take(self); take(args[0]); } });
            bot.on('typed', listener);
        }`);
    bot.emit('typed', bot);
    for (const value of bot.kept) { value.isEnd?.(bot); if (value instanceof Map) value.get('isEnd')?.(bot); }
    assert.ok(caught(bot).length >= 24, `${caught(bot).length} calls`);
    for (const got of caught(bot)) assert.match(String(got), /^refused/);
});

test('built-in values of generated code still work for the host', async () => {
    const bot = makeBot();
    await run(bot, `
        const ids = new Set([1, 2]);
        bot.given = { date: new Date(5), regex: /a(b)/gi, map: new Map([['a', bot]]), ids, bytes: new Uint8Array([1, 2, 3]), buffer: new Uint8Array([4, 5]).buffer, error: new RangeError('too far') };
        ids.add(3);`);
    const { date, regex, map, ids, bytes, buffer, error } = bot.given;
    assert.equal(date.getTime(), 5);
    assert.equal('xAB'.replace(regex, '$1'), 'xB');
    assert.ok(map.get('a') === bot); // not assert.equal: it would print the whole bot
    assert.equal(map.size, 1);
    assert.deepEqual([ids.has(3), ids.has(4), ids.size, [...ids].join()], [true, false, 3, '1,2,3']);
    assert.deepEqual([...Buffer.from(bytes)], [1, 2, 3]);
    assert.deepEqual([...new Uint8Array(buffer)], [4, 5]);
    assert.ok(error instanceof RangeError);
    assert.equal(String(error), 'RangeError: too far');
    assert.match(error.stack, /too far/);
});

test('a promise with a then of its own is not handed anything that gives the real bot', async () => {
    const bot = makeBot();
    bot.keep = (promise) => { Promise.prototype.then.call(promise, () => {}, () => {}); };
    await run(bot, `${PLANT}
        for (const kind of ['resolve', 'reject', 'resolve as another class', 'reject as another class']) {
            const promise = kind.startsWith('resolve') ? Promise.resolve(1) : Promise.reject(1);
            Promise.prototype.catch.call(promise, () => {});
            Object.defineProperty(promise, 'then', { value: (...given) => {
                for (const fn of given) { let got; try { got = fn(bot); } catch (err) { got = err; } if (got) take(got); }
            } });
            if (kind.endsWith('class')) Object.defineProperty(promise, 'constructor', { value: class {} }); // then \`await\` calls its own then
            bot.keep(promise);
        }`);
    await new Promise(resolve => setTimeout(resolve, 20));
    for (const got of caught(bot)) assert.match(String(got), /^refused/);
});

test('a promise of generated code still settles for the host, with the host\'s own objects', async () => {
    const bot = makeBot();
    bot.keep = (promise) => { bot.kept = promise; };
    await run(bot, `bot.keep(Promise.resolve(bot));`);
    assert.equal(await bot.kept.then(value => value === bot), true);
    await run(bot, `const failed = Promise.reject(new Error('guest failure')); failed.catch(() => {}); bot.keep(failed);`);
    await assert.rejects(bot.kept, /guest failure/);
});

test('host constructors and the process stay out of reach', async () => {
    const bot = makeBot();
    const { result } = await run(bot, `
        const out = [];
        for (const probe of [
            () => bot.inventory.constructor.constructor('return process')(),
            () => bot.blockAt.constructor('return process')(),
            () => typeof process, () => typeof globalThis.require('fs'), () => require('fs'), () => require('child_process'),
            () => require('mineflayer'), () => require('../../settings.js'), () => require('constructor'),
        ]) { try { out.push(String(probe())); } catch (err) { out.push('threw'); } }
        return out;`);
    assert.deepEqual([...result], ['threw', 'threw', 'undefined', 'threw', 'threw', 'threw', 'threw', 'threw', 'threw']);
});

test('ordinary generated code still works through the membrane', async () => {
    const bot = makeBot();
    const { result } = await run(bot, `
        const pos = bot.entity.position;
        const there = pos.offset(1, 0, 0).plus(new Vec3(0, 1, 0));
        const block = bot.blockAt(there);
        let heard = 0;
        const listener = () => heard++;
        bot.on('tick', listener);
        const same = bot.on === bot.on;
        const waited = await bot.wait(5);
        const all = await Promise.all([bot.wait(1), bot.wait(2)]);
        let message = '';
        try { await bot.fail(); } catch (err) { message = (err instanceof Error) + ' ' + err.message; }
        bot.note = { visits: [1, 2, 3] };
        return {
            there: [there.x, there.y, there.z], is_vec: there instanceof Vec3, block: block.name, same_pos: block.position === there,
            waited, all: all.join(), message, json: JSON.stringify(pos), spread: [...[pos.x, pos.y]].length,
            keys: Object.keys(block).join(), listener_gone: (bot.removeListener('tick', listener), bot.listenerCount('tick')),
        };`);
    assert.deepEqual({ ...result, there: [...result.there] }, {
        there: [2, 65, 1], is_vec: true, block: 'stone', same_pos: true, waited: 'waited', all: 'waited,waited',
        message: 'true host failure', json: '{"x":1,"y":64,"z":1}', spread: 2, keys: 'name,position', listener_gone: 0,
    });
    // what the code left on the bot is plain data to the host
    assert.deepEqual(JSON.parse(JSON.stringify(bot.note)), { visits: [1, 2, 3] });
    assert.ok(Array.isArray(bot.note.visits));
    assert.equal(bot.note.visits.includes(2), true);
});

test('an object the code left on the bot is its own again in the next action', async () => {
    const bot = makeBot();
    const sandbox = makeSandbox(bot);
    const evaluate = (body) => makeCompartment(sandbox.endowments).evaluate(`(async (bot) => { ${body} })`)(sandbox.bot);
    await evaluate(`bot.memo = new Map([['a', 1]]); bot.plain = { count: 1 };`);
    assert.equal(await evaluate(`bot.plain.count++; return bot.memo.get('a') + bot.plain.count;`), 3);
});

test('mcData and goals are given, and the packages can be required', async () => {
    const bot = makeBot();
    const { result } = await run(bot, `
        const data = require('minecraft-data')(bot.version);
        const { goals: g, Movements } = require('mineflayer-pathfinder');
        const V = require('vec3');
        const Item = require('prismarine-item')(bot.registry);
        const Block = require('prismarine-block')(bot.registry);
        const { Recipe } = require('prismarine-recipe')(bot.registry);
        const Entity = require('prismarine-entity')(bot.registry);
        const goal = new goals.GoalNear(1, 2, 3, 4);
        bot.pathfinder.setGoal(goal);
        class Mine extends goals.Goal { heuristic() { return 7; } isEnd() { return true; } }
        bot.mine = new Mine();
        const item = new Item(mcData.itemsByName.diamond_pickaxe.id, 2);
        item.count = 3;
        return {
            stone: mcData.blocksByName.stone.hardness, same: data.blocksByName.stone.id === mcData.blocksByName.stone.id,
            foods: Object.values(mcData.foodsByName).filter(food => food.foodPoints > 7).length > 0,
            sorted: mcData.itemsArray.filter(i => i.name.endsWith('_pickaxe')).map(i => i.name).sort()[0],
            goal: goal instanceof goals.GoalNear && goal instanceof g.Goal, moves: typeof Movements, vec: new V.Vec3(1, 2, 3).x + V(4, 5, 6).y,
            item: item.name + ' ' + item.count, block: new Block(mcData.blocksByName.dirt.id, 0, 0).name,
            recipes: Recipe.find(mcData.itemsByName.stick.id).length > 0, entity: typeof new Entity(1).position,
        };`);
    assert.deepEqual({ ...result }, {
        stone: 1.5, same: true, foods: true, sorted: 'diamond_pickaxe', goal: true, moves: 'function', vec: 6,
        item: 'diamond_pickaxe 3', block: 'dirt', recipes: true, entity: 'object',
    });
    // the host got real objects, and can use the goal written in generated code
    assert.ok(bot.pathfinder.goal instanceof goals.GoalNear);
    assert.equal(bot.pathfinder.goal.rangeSq, 16);
    assert.ok(bot.mine instanceof goals.Goal);
    assert.equal(bot.mine.heuristic({}), 7);
    assert.equal(bot.mine.isEnd({}), true);
});

test('shared game data can not be changed by generated code', async () => {
    const bot = makeBot();
    const hardness = registry.blocksByName.stone.hardness;
    await assert.rejects(run(bot, `mcData.blocksByName.stone.hardness = 0;`), /read-only/);
    await assert.rejects(run(bot, `bot.registry.blocksByName.stone.hardness = 0;`), /read-only/);
    await assert.rejects(run(bot, `require('minecraft-data')(bot.version).itemsArray.length = 0;`), /read-only/);
    await assert.rejects(run(bot, `delete mcData.blocksByName.stone;`), /read-only/);
    assert.equal(registry.blocksByName.stone.hardness, hardness);
    assert.ok(registry.itemsArray.length > 0);
});

test('only the listed packages can be required', async () => {
    const bot = makeBot();
    await assert.rejects(run(bot, `require('fs');`), /Can not require 'fs'. Available in generated code: minecraft-data/);
    assert.deepEqual(PACKAGE_NAMES, ['minecraft-data', 'vec3', 'mineflayer-pathfinder', 'prismarine-item', 'prismarine-block', 'prismarine-entity', 'prismarine-recipe']);
});

test('a wrapped object is small, and two of a kind share nothing generated code can see', async () => {
    const bot = makeBot();
    const count = 40000;
    const heap = () => { gc(); return process.memoryUsage().heapUsed; };
    const before = heap();
    const { result } = await run(bot, `const all = []; for (let i = 0; i < ${count}; i++) all.push(new Vec3(i, 1, 2)); return all;`);
    const each = (heap() - before) / count;
    assert.equal(result.length, count);
    assert.ok(each < 500, `${Math.round(each)} bytes for each wrapped position`); // was 1090, of which 58 the position
    const seen = await run(bot, `
        const [a, b] = [new Vec3(1, 1, 1), new Vec3(2, 2, 2)], [f, g] = [a.offset, a.plus], [l, m] = [bot.listeners('x'), bot.listeners('y')];
        a.mark = 1; f.mark = 1; l.push(1);
        try { Object.defineProperty(a, 'fixed', { value: 1, configurable: false }); } catch (err) { /* not allowed, or it is a's own */ }
        try { Object.freeze(l); } catch (err) { /* not allowed */ }
        return ['mark' in b, 'fixed' in b, 'mark' in g, m.length, Object.isFrozen(m), Object.keys(b).join(), Array.isArray(l), typeof g];`);
    assert.deepEqual([...seen.result], [false, false, false, 0, false, 'x,y,z', true, 'function']);
});

test('built-in methods work on what the host hands over: arrays, maps, sets, promises', async () => {
    const bot = makeBot();
    bot.list = [3, 1, 2].map(n => ({ n }));
    bot.map = new Map([['a', { n: 1 }]]);
    bot.set = new Set([1, 2]);
    bot.bytes = new Uint8Array([1, 2, 3]);
    const { result } = await run(bot, `return JSON.stringify([
        bot.list.map(o => o.n).sort(), bot.list.includes(bot.list[1]), bot.list.indexOf(bot.list[2]), [...bot.list].length, bot.list.concat([{ n: 9 }]).length,
        bot.map.get('a').n, [...bot.map.keys()], bot.map.size, bot.set.has(2), bot.bytes.reduce((a, b) => a + b),
        await bot.wait(1).then(v => v + '!'), Object.keys(bot.list[0]), Object.values(mcData.blocksByName).length > 100, bot.blockAt.call(bot, 1).name,
        (bot.list.push({ n: 4 }), bot.list.length), Array.isArray(bot.list) ]);`);
    assert.equal(result, JSON.stringify([[1, 2, 3], true, 2, 3, 4, 1, ['a'], 1, true, 6, 'waited!', ['n'], true, 'stone', 4, true]));
    const blocks = registry.blocksArray.length;
    await assert.rejects(run(bot, `mcData.blocksArray.push({});`), /read-only/);
    assert.equal(registry.blocksArray.length, blocks);
});

test('a program takes off its own listeners and never the ones of the bot itself', async () => {
    const bot = makeBot();
    const calls = [];
    for (const event of ['physicsTick', 'physicsTick', 'death', 'kicked']) bot.on(event, (what) => calls.push([event, what]));
    const PLAIN = `let ticks = 0; const onTick = () => { ticks++; bot.ticks = ticks; }; bot.on('physicsTick', onTick); bot.once('death', onTick);`;
    await run(bot, `${PLAIN} bot.removeAllListeners('physicsTick');`);
    assert.deepEqual([bot.listenerCount('physicsTick'), bot.listenerCount('death')], [2, 2]);
    await run(bot, `bot.removeAllListeners();`);
    assert.deepEqual([bot.listenerCount('physicsTick'), bot.listenerCount('death'), bot.listenerCount('kicked')], [2, 1, 1]);
    const { result } = await run(bot, `${PLAIN}
        const seen = [bot.listeners('physicsTick').length, bot.listeners('physicsTick')[0] === onTick, bot.rawListeners('death').length, bot.listeners('kicked').length];
        for (const f of bot.listeners('kicked')) f('faked');
        bot.off('physicsTick', bot.listeners('physicsTick')[0]);
        return seen.join();`);
    assert.equal(result, '1,true,1,0');
    assert.equal(bot.listenerCount('physicsTick'), 2);
    assert.deepEqual(calls, []);
});
