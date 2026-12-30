// The clock of the run and the times to beat: what counts, what is due next, and that both outlive a stop of the
// program and a death. The bot is an event emitter with a body that the tests move, and the time is the tests' own.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { Vec3 } from 'vec3';
import { GOALS, RECORD_MS, clockLine, clockText, heard, newClock, seen } from '../../src/agent/run_clock.js';
import { MemoryBank } from '../../src/agent/memory_bank.js';

const NAME = 'unit_test_run_clock', MIN = 60000;
const clear = () => rmSync(`./bots/${NAME}`, { recursive: true, force: true });
after(clear);

function makeAgent() {
    const bot = Object.assign(new EventEmitter(), {
        isAlive: true, health: 20, game: { dimension: 'overworld' }, entity: { position: new Vec3(0.5, 64, 0.5) },
        inventory: { slots: [] }, registry: { blocksByName: {} }, findBlock: () => null, blockAt: () => null, openContainer: async () => null,
    });
    mkdirSync(`./bots/${NAME}`, { recursive: true }); // as History does it
    const agent = { name: NAME, bot, history: { notes: () => ({}) } };
    agent.bank = new MemoryBank(agent);
    agent.bank.load();
    return agent;
}
const has = (agent, items) => { agent.bot.inventory.slots = Object.entries(items).map(([name, count]) => ({ name, count })); };
const at = (minutes, ...keys) => ({ ms: minutes * MIN, had: {}, reached: Object.fromEntries(keys.map(key => [key, 1])) });

test('the times are in the order of the game, and each is due before the record run had it', () => {
    for (let i = 1; i < GOALS.length; i++) assert.ok(GOALS[i].by > GOALS[i - 1].by);
    for (const goal of GOALS) assert.ok(goal.by * 60 < goal.record, goal.key);
    for (let i = 1; i < GOALS.length; i++) assert.ok(GOALS[i].record > GOALS[i - 1].record);
    assert.equal(GOALS.at(-1).record * 1000, RECORD_MS);
    assert.equal(clockText(RECORD_MS), '1:55:28');
    assert.equal(clockText(34 * MIN + 10999), '34:10');
    assert.equal(clockText(78 * MIN), '1:18:00');
});

test('the line says how late it is, what is to beat and what is due next', () => {
    assert.equal(clockLine(at(34.5, 'iron', 'kit', 'nether')),
        'Run clock 34:30. Our own record, to beat: 1:55:28 (dragon dead). Next goal: 7 blaze rods by 47:00, 12:30 left. The record run had that at 49:10.');
    assert.match(clockLine(at(0)), /Next goal: an iron pickaxe by 7:00, 7:00 left\. The record run had that at 27:50\.$/);
    assert.match(clockLine(at(20, 'iron', 'kit')), /into the Nether by 25:00 \(40:00 at the very latest\), 5:00 left\. The record run had that at 34:45\.$/);
});

test('late: it says by how much, and what is never left out', () => {
    const line = clockLine(at(58.5, 'iron', 'kit', 'nether'));
    assert.match(line, /Next goal: 7 blaze rods, due at 47:00\. You are 11:30 late\. The record run had that at 49:10\. Leave out what the next step does not need/);
    assert.match(line, /never health, shield, food or blocks/);
    assert.match(clockLine(at(28, 'iron', 'kit')), /due at 25:00 \(40:00 at the very latest\)\. You are 3:00 late/);
    assert.deepEqual(GOALS.slice(0, 3).map(goal => [goal.by, goal.latest]), [[7, undefined], [15, undefined], [25, 40]]);
    assert.doesNotMatch(clockLine(at(45, 'iron', 'kit')), /very latest/, 'that has passed too');
    assert.match(clockLine(at(170, 'iron', 'kit', 'nether')), /1:55:28 \(dragon dead\), which has passed/);
});

test('each step is known by what it has or had', () => {
    const clock = newClock(), next = () => GOALS.find(goal => clock.reached[goal.key] === undefined).key;
    const see = (items, dimension = 'overworld', more = {}) => { seen(clock, { items, dimension, ...more }); return next(); };
    assert.equal(see({ stone_pickaxe: 1 }), 'iron');
    assert.equal(see({ iron_pickaxe: 1 }), 'kit');
    assert.equal(see({ bucket: 1, water_bucket: 1 }), 'kit', 'no flint and steel yet');
    assert.equal(see({ bucket: 1, flint_and_steel: 1 }), 'nether', 'the water was poured out, and it was had');
    assert.equal(see({}, 'the_nether'), 'rods');
    assert.equal(see({ blaze_rod: 6, blaze_powder: 1 }, 'the_nether'), 'rods');
    assert.equal(see({ blaze_rod: 6, blaze_powder: 2 }, 'the_nether'), 'pearls');
    assert.equal(see({ ender_pearl: 9, ender_eye: 4 }, 'the_nether'), 'pearls');
    assert.equal(see({ ender_pearl: 9, ender_eye: 5 }, 'the_nether'), 'stronghold');
    assert.equal(see({}, 'overworld', { frames: true }), 'end');
    assert.equal(see({}, 'the_end'), 'dragon');
    assert.equal(heard(clock, 'Bot', 'Bot has made the advancement [Free the End]'), true);
    assert.match(clockLine(clock), /The dragon was dead at 0:00/);
});

test('pearls before rods do not hide the rods, chests count, and twelve of each out of the Nether will do', () => {
    const pearls = newClock();
    seen(pearls, { items: { ender_pearl: 14 }, dimension: 'the_nether' });
    assert.match(clockLine(pearls), /7 blaze rods/);
    seen(pearls, { items: {}, dimension: 'the_nether', enough: { rods: true, pearls: false } });
    assert.match(clockLine(pearls), /stronghold/);
    const twelve = newClock();
    seen(twelve, { items: { blaze_rod: 6, ender_pearl: 12 }, dimension: 'the_nether' });
    assert.match(clockLine(twelve), /7 blaze rods/);
    seen(twelve, { items: { blaze_rod: 6, ender_pearl: 12 }, dimension: 'overworld' });
    assert.match(clockLine(twelve), /stronghold/);
});

test('only the words of the game about this player count', () => {
    const clock = newClock();
    for (const words of ['Other has made the advancement [Free the End]', '<Bot> has made the advancement [Free the End]', 'Bot has made the advancement [Stone Age]', 'Bot was slain by Zombie'])
        assert.equal(heard(clock, 'Bot', words), false, words);
    assert.deepEqual(clock.reached, {});
    assert.equal(heard(clock, 'Bot', 'Bot has made the advancement [Eye Spy]'), true);
    assert.match(clockLine(clock), /into the End/);
    assert.equal(heard(clock, 'Bot', 'Bot has made the advancement [Eye Spy]'), false, 'known already');
});

test('the clock agrees with played_min of the status page, over a stop of the program', (t) => {
    clear();
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1e12 });
    // status.py: the time between "joined the game" and "left the game", added up over all joins
    const joins = [], played_min = () => joins.reduce((sum, [from, to]) => sum + (to ?? Date.now()) - from, 0) / MIN;
    const agrees = (agent) => assert.ok(Math.abs(agent.bank.tick().ms / MIN - played_min()) < 0.1, `${agent.bank.tick().ms / MIN} and ${played_min()}`);
    const first = makeAgent();
    t.mock.timers.tick(4000); // the program is up, and the bot not in the world yet
    joins.push([Date.now()]);
    t.mock.timers.tick(1000);
    first.bank.watch(first.bot);
    has(first, { iron_pickaxe: 1 });
    for (let i = 0; i < 20; i++) { t.mock.timers.tick(30000); agrees(first); }
    // killed: nothing is said, and the clock on disk is a few seconds old
    const on_disk = readFileSync(`./bots/${NAME}/facts.json`, 'utf8');
    first.bot.emit('end');
    writeFileSync(`./bots/${NAME}/facts.json`, on_disk);
    joins[0][1] = Date.now();
    t.mock.timers.tick(5 * MIN); // down
    const again = makeAgent();
    joins.push([Date.now()]);
    again.bank.watch(again.bot);
    agrees(again);
    t.mock.timers.tick(10 * MIN);
    agrees(again);
    assert.match(again.bank.clockLine(), /^Run clock (19:5\d|20:0\d)\..*Next goal: two buckets/, 'and the iron pickaxe is not asked for again');
    assert.match(again.bank.facts(), /- Run: 20 min since the start/, 'the facts tell the same time');
    again.bot.emit('end');
    const stopped = again.bank.tick().ms;
    t.mock.timers.tick(MIN);
    assert.equal(again.bank.tick().ms, stopped, 'out of the world it stands');
});

test('a death takes the things and not the steps', (t) => {
    clear();
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1e12 });
    const agent = makeAgent();
    agent.bank.watch(agent.bot);
    agent.bot.game.dimension = 'the_nether';
    has(agent, { blaze_rod: 7 });
    t.mock.timers.tick(MIN);
    assert.match(agent.bank.clockLine(), /14 ender pearls/);
    agent.bot.game.dimension = 'overworld';
    has(agent, {});
    t.mock.timers.tick(MIN);
    assert.match(agent.bank.clockLine(), /14 ender pearls/);
    agent.bot.emit('messagestr', `${NAME} has made the advancement [The End?]`);
    assert.match(agent.bank.clockLine(), /the dragon dead by 1:50:00/);
    agent.bot.emit('end');
});

test('facts from before there was a clock: as old as they say, or no clock at all', (t) => {
    clear();
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1e12 });
    makeAgent().bank.save();
    const old = JSON.parse(readFileSync(`./bots/${NAME}/facts.json`, 'utf8'));
    delete old.clock;
    old.started -= 60 * MIN;
    old.places.portal_1 = { kind: 'portal', x: 1, y: 2, z: 3, dimension: 'the_nether', at: 1 };
    writeFileSync(`./bots/${NAME}/facts.json`, JSON.stringify(old));
    const agent = makeAgent();
    assert.equal(agent.bank.clockLine(), '', 'not in the world yet');
    agent.bank.watch(agent.bot);
    assert.match(agent.bank.clockLine(), /^Run clock 1:00:00\..*7 blaze rods/);
    agent.bot.emit('end');
    old.started = null;
    writeFileSync(`./bots/${NAME}/facts.json`, JSON.stringify(old));
    const unknown = makeAgent();
    unknown.bank.watch(unknown.bot);
    assert.equal(unknown.bank.clockLine(), '');
    unknown.bot.emit('messagestr', `${NAME} has made the advancement [Eye Spy]`);
    unknown.bot.emit('end');
});
