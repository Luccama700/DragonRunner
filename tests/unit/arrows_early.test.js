// (4.9) "arrows_early": flint from gravel that is seen within a short walk, and arrows and the bow of what is there, on the land before the
// first way down. Two minutes in all, by day only. Tries 4 and 5 and the record run came to the End with too few arrows for the crystals.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { arrowsEarlyDue, arrowsEarlyStop, gravelSeen, flintWanted, kitMakeable, surplus, ARROWS_EARLY_MS, GRAVEL_WALK } from '../../src/agent/library/start.js';
import { setSwitches } from '../../src/agent/library/v5_switch.js';

const state = (have = {}, more = {}) => ({ have, worn: [], uses: 0, smelting: { iron: 0, food: 0, gold: 0, ready: false }, day: true, animals: null, given_up: new Set(), ...more });
const makeBot = (items = {}, more = {}) => ({ username: 'b', output: '', interrupt_code: false, entity: { position: new Vec3(0, 64, 0) }, entities: {}, game: { dimension: 'overworld' }, time: { timeOfDay: 1000 },
    bag: { ...items }, inventory: { get slots() { return Object.entries(this.bot.bag).filter(([, count]) => count > 0).map(([name, count]) => ({ name, count })); }, items() { return this.slots; }, emptySlotCount: () => 30 },
    registry: { blocksByName: { gravel: { id: 7 } } }, ...more });
const bot = (items, more) => { const b = makeBot(items, more); b.inventory.bot = b; return b; };
const due = (b, { run = {}, secs = 300, have = b.bag, seen = [new Vec3(5, 64, 0)], deep = false, more = {} } = {}) =>
    arrowsEarlyDue(b, run, () => secs * 1000, { state: state(have, more), seen: () => seen, deep: () => deep });

test('on: flint where gravel is seen near by or carried, a stop at the table when arrows or the bow can be made, else nothing', () => {
    assert.equal(due(bot({})), 'flint');
    assert.equal(due(bot({ gravel: 3 }), { seen: [] }), 'flint', 'what is carried is dug too');
    assert.equal(due(bot({})), 'flint');
    assert.equal(due(bot({}), { seen: [] }), null, 'no gravel in sight: nothing is looked for');
    assert.equal(due(bot({ flint: 7, flint_and_steel: 1 })), null, 'seven for the arrows, and the lighter is made');
    assert.equal(due(bot({ flint: 7 })), 'flint', 'one more for the lighter');
    assert.equal(flintWanted({ arrow: 28 }), 1);
    assert.equal(flintWanted({ arrow: 28, flint_and_steel: 1 }), 0);
    const kit = { flint: 3, feather: 2, stick: 30, crafting_table: 1 };
    assert.equal(due(bot(kit), { seen: [] }), 'craft');
    assert.equal(due(bot({ ...kit, crafting_table: 0 }), { seen: [] }), null, 'no table and no planks for one');
    assert.equal(due(bot({ string: 3, stick: 3, oak_planks: 4 }), { seen: [] }), 'craft', 'the bow of three string');
    assert.equal(due(bot({ string: 3, stick: 3, oak_planks: 4 }), { seen: [], more: { end_kit: false } }), null);
    assert.equal(kitMakeable(state({ string: 3, stick: 3, oak_planks: 4, bow: 1 })), false);
});

test('off: never, as before', () => {
    const back = setSwitches({ arrows_early: 'off' });
    try {
        assert.equal(due(bot({})), null);
        assert.equal(due(bot({ flint: 3, feather: 2, stick: 30, crafting_table: 1 })), null);
    } finally { back(); }
    assert.equal(due(bot({})), 'flint');
});

test('no trip for it by night, under the ground, in the Nether, after the first way down or at the end of a call', () => {
    assert.equal(due(bot({}, { time: { timeOfDay: 14000 } })), null, 'night');
    assert.equal(due(bot({ flint: 3, feather: 2, stick: 30, crafting_table: 1 }, { time: { timeOfDay: 18000 } }), { seen: [] }), null, 'nor a stop at the table');
    assert.equal(due(bot({})), 'flint');
    assert.equal(due(bot({}), { deep: true }), null);
    assert.equal(due(bot({}, { game: { dimension: 'the_nether' } })), null);
    assert.equal(due(bot({}), { run: { went_down: true } }), null);
    assert.equal(due(bot({}), { secs: 50 }), null);
});

test('only gravel that is seen within the short walk counts', () => {
    const b = bot({});
    let asked = null;
    const cells = gravelSeen(b, (_bot, options) => { asked = options; return [new Vec3(20, 64, 0), new Vec3(6, 64, 0), new Vec3(0, 64, GRAVEL_WALK + 1)]; });
    assert.deepEqual(cells, [new Vec3(6, 64, 0)]);
    assert.equal(asked.maxDistance, GRAVEL_WALK, 'asked of what was seen (findSeenBlocks), no further');
    assert.deepEqual(asked.matching, [7]);
    assert.ok(GRAVEL_WALK <= 16);
});

test('two minutes in all: the stops add up on the bot, one that brought nothing costs twenty seconds, and then it is over', async () => {
    assert.equal(ARROWS_EARLY_MS, 120000);
    const b = bot({ gravel: 2, feather: 3 }), run = { did: [] }, lines = [];
    const self = (x) => state(x.bag);
    let rest_seen = null;
    const steps = { flint: async (x, step, left) => { assert.equal(step.near, true); rest_seen = left(); x.bag.flint = (x.bag.flint ?? 0) + 2; }, arrows: async () => { throw new Error('nothing to make'); } };
    const line = await arrowsEarlyStop(b, run, 'flint', () => 300000, { steps, self, tell: (text) => lines.push(text) });
    assert.match(line, /^ARROWS EARLY: took 2 flint \(2 carried, 2 gravel\) \/ 3 feathers kept \/ 0 string \/ no bow yet \/ 0 arrows; 0 s of its 120$/);
    assert.deepEqual(lines, [line]);
    assert.deepEqual(run.did, [line]);
    assert.equal(run.step, 'arrows_early');
    assert.ok(rest_seen <= ARROWS_EARLY_MS, 'a step has no more than what is left of the two minutes');
    assert.equal(b.output, '', 'one line of its own');
    // nothing gained: 20 s each, so the same gravel is not tried for ever
    const none = { flint: async () => {}, arrows: async () => {} };
    for (let i = 1; i <= 5; i++) { await arrowsEarlyStop(b, run, 'flint', () => 300000, { steps: none, self, tell: () => {} }); assert.ok(b.arrows_early_ms >= 20000 * i); }
    assert.equal(due(b, { run }), 'flint', '100 s used');
    await arrowsEarlyStop(b, run, 'flint', () => 300000, { steps: none, self, tell: () => {} });
    assert.equal(due(b, { run }), null, 'used up');
    // and a new call does not begin them anew: they are kept on the bot
    assert.equal(due(b, { run: { did: [] } }), null);
    b.arrows_early_ms = ARROWS_EARLY_MS - 16000;
    assert.equal(due(b), 'flint');
    b.arrows_early_ms = ARROWS_EARLY_MS - 14000;
    assert.equal(due(b), null, 'no stop begins in the last quarter of a minute');
});

test('the bow and the arrows are made at once, and said', async () => {
    const b = bot({ flint: 3, feather: 2, stick: 30, crafting_table: 1, string: 3 }), run = { did: [] };
    const steps = { flint: async () => { throw new Error('no flint asked'); }, arrows: async (x) => { x.bag.arrow = 8; x.bag.bow = 1; x.bag.flint = 1; x.bag.feather = 0; x.bag.string = 0; } };
    const line = await arrowsEarlyStop(b, run, 'craft', () => 300000, { steps, self: (x) => state(x.bag), tell: () => {} });
    assert.match(line, /took 0 flint .* \/ 0 feathers kept \/ 0 string \/ bow made \/ 8 arrows made, 8 arrows;/);
    assert.ok(b.arrows_early_ms < 5000, 'what was gained costs only its time');
});

test('feathers, flint, string and arrows are never thrown away for room', () => {
    const out = surplus({ feather: 7, flint: 8, string: 3, arrow: 28, bow: 1, rotten_flesh: 5, dirt: 200, cobblestone: 300, gravel: 40 }, 10);
    for (const name of ['feather', 'flint', 'string', 'arrow', 'bow']) assert.equal(out[name], undefined, name);
    assert.ok(out.rotten_flesh);
});
