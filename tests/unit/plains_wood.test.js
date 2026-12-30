// (r4) Wood on a start with no tree in sight. It walked 60 blocks on east each time, whatever lay elsewhere, and the walking was counted as time
// without trees: after a minute it went on with seven planks. Now it walks to a tree it has seen, else on a widening square spiral.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { spiralHeading, spiralOn, treeSeen, woodWalk, logsSeen, bareAfter, planksIn, LOOK_FAR, TREE_SEEN } from '../../src/agent/library/start.js';

const SIDES = [0, 2, 4, 6];
const NAMES = ['grass_block', 'oak_log', 'oak_leaves', 'acacia_log', 'acacia_leaves', 'stripped_birch_log', 'birch_planks'];
const registry = { blocksArray: NAMES.map((name, id) => ({ name, id })), blocksByName: Object.fromEntries(NAMES.map((name, id) => [name, { name, id }])) };
const stubBot = (at = new Vec3(0, 64, 0)) => {
    const bot = { username: 'test', registry, entity: { position: at.clone() }, halts: 0 };
    bot.pathfinder = { setGoal: (goal) => { if (goal === null) bot.halts++; } };
    return bot;
};
// eighths of a turn from one point to another, as the walker aims
const eighth = (from, x, z) => (((Math.round(Math.atan2(z - from.z, x - from.x) / (Math.PI / 4))) % 8) + 8) % 8;

test('the spiral turns a quarter each leg, the legs 1, 1, 2, 2, 3, 3 walks: five walks see all four sides, from any first heading', () => {
    for (const first of SIDES) {
        const headings = Array.from({ length: 9 }, (_, n) => spiralHeading(first, n));
        assert.deepEqual(headings, [0, 2, 4, 4, 6, 6, 0, 0, 0].map(turn => (first + turn) % 8));
        assert.deepEqual([...new Set(headings.slice(0, 5))].sort(), SIDES, `from ${first * 45} degrees`);
    }
});

test('with no tree seen the walks go round the spiral, from where the last ended, not east each time', async () => {
    const bot = stubBot(), went = [];
    const go = async (x, z) => { went.push(eighth(bot.entity.position, x, z)); bot.entity.position = new Vec3(x, 64, z); };
    for (let i = 0; i < 5; i++) assert.equal(await woodWalk(bot, () => Infinity, () => false, { seen: () => null, go, first: () => 6 }), true);
    assert.deepEqual(went, [6, 0, 2, 2, 4]);
    assert.deepEqual([...new Set(went)].sort(), SIDES);
    assert.ok(bot.entity.position.distanceTo(new Vec3(0, 64, LOOK_FAR)) < 4, `round the start, at ${bot.entity.position}`);
    // the first heading is any of the four
    const firsts = new Set(Array.from({ length: 64 }, () => { const b = stubBot(); woodWalk(b, () => 10000, () => false, { seen: () => null }); return b.start_wood_spiral.first; }));
    assert.deepEqual([...firsts].sort(), SIDES);
});

test('the first heading goes for a tree it has seen: leaves too, and further off than 128', async () => {
    const bot = stubBot(), asked = [];
    const leaf = new Vec3(-140, 70, -150), near_leaf = new Vec3(3, 65, 2); // near ones are of trees that brought no log already
    const find = (_bot, options) => { asked.push(options); return [near_leaf, leaf]; };
    const tree = treeSeen(bot, [], find);
    assert.deepEqual(tree, leaf);
    assert.ok(asked[0].maxDistance > 128 && asked[0].maxDistance === TREE_SEEN);
    const ids = asked[0].matching.map(id => NAMES[id]).sort();
    assert.deepEqual(ids, ['acacia_leaves', 'acacia_log', 'oak_leaves', 'oak_log', 'stripped_birch_log']);
    let to = null;
    await woodWalk(bot, () => Infinity, () => false, { seen: (shun) => treeSeen(bot, shun, find), go: async (x, z) => { to = { x, z }; bot.entity.position = new Vec3(x, 64, z); } });
    assert.equal(eighth(new Vec3(0, 64, 0), to.x, to.z), eighth(new Vec3(0, 64, 0), leaf.x, leaf.z), 'toward the leaf');
    assert.ok(Math.hypot(to.x - leaf.x, to.z - leaf.z) < 3, 'and up to it');
    assert.equal(bot.start_wood_spiral.n, 0, 'no walk of the spiral used');
    assert.deepEqual(treeSeen(bot, bot.start_wood_spiral.shun, find), near_leaf, 'a tree that was reached is not walked to again: the other one now');
});

test('walking is no time without trees: only what was stood with none in reach adds up', async () => {
    const bot = stubBot();
    await woodWalk(bot, () => Infinity, () => false, { seen: () => null, go: async (x, z) => { await new Promise(resolve => setTimeout(resolve, 120)); bot.entity.position = new Vec3(x, 64, z); } });
    assert.ok(bot.start_wood_walk_ms >= 100, `${bot.start_wood_walk_ms} ms walked`);
    assert.ok(bareAfter(0, bot.start_wood_walk_ms + 5, 0, bot.start_wood_walk_ms) <= 5, 'the walk itself adds nothing');
    assert.equal(bareAfter(0, 70000, 0, 70000), 0, 'a step that only walked');
    assert.equal(bareAfter(0, 70000, 0, 10000), 60000, 'the standing still does');
    assert.equal(bareAfter(1000, 60000, 10), 1000, 'among trees, as before');
});

test('a walk stops as soon as logs are in reach', async () => {
    const bot = stubBot();
    let logs = false;
    const go = (x, z) => new Promise(resolve => { const wait = setInterval(() => { if (bot.halts) { clearInterval(wait); bot.entity.position = new Vec3(x / 3, 64, z / 3); resolve(); } }, 20); setTimeout(() => { logs = true; }, 50); });
    const began = Date.now();
    assert.equal(await woodWalk(bot, () => Infinity, () => logs, { seen: () => null, go, first: () => 0 }), true);
    assert.ok(bot.halts >= 1 && Date.now() - began < 5000);
    assert.equal(bot.start_wood_spiral.n, 1, 'one walk, not three');
});

test('too little time left says so, and logs in sight are of every kind', async () => {
    assert.equal(await woodWalk(stubBot(), () => 20000, () => false, { seen: () => null, go: async () => assert.fail('no walk') }), null);
    let asked = null;
    logsSeen({ registry }, 128, 1, (_bot, options) => { asked = options; return []; });
    assert.deepEqual(asked.matching.map(id => NAMES[id]).sort(), ['acacia_log', 'oak_log']);
    // thin savanna trees and all the others are wood alike
    for (const wood of ['oak', 'acacia', 'birch', 'spruce', 'jungle', 'dark_oak', 'mangrove', 'cherry', 'pale_oak']) assert.equal(planksIn({ [`${wood}_log`]: 2 }), 8, wood);
});

test('the food look keeps on along the spiral from where its last walk ended', () => {
    const bot = {};
    assert.deepEqual([2, 4, 6, 6, 0].map(heading => spiralOn(bot, heading)), [4, 6, 6, 0, 0]);
    // a heading turned where a walk failed is taken as that walk: on from there
    const other = {};
    spiralOn(other, 0);
    assert.equal(spiralOn(other, 3), 5);
});
