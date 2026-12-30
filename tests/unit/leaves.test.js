import { test } from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { leafJudge, leavesFor, leavesForWays, leavesToUse, wrapWays } from '../../src/agent/library/leaf_rule.js';
import { lessThan } from '../../src/agent/library/recover.js';
import { bestSpot } from '../../src/agent/library/leaves.js';

const botIn = (dimension, special = () => null, entities = {}) => ({ game: { dimension }, entity: { position: new Vec3(0, 0, 0) }, entities,
    inventory: { items: () => [{ name: 'oak_leaves', count: 3 }, { name: 'birch_leaves', count: 40 }] },
    blockAt: ({ x, y, z }) => { const name = special(x, y, z); return name === undefined ? null : { name: name ?? 'air' }; } });
const cell = new Vec3(0, 0, 0);
const only = (at, name) => (x, y, z) => (x === at[0] && y === at[1] && z === at[2] ? name : null);

test('leaves go where nothing can light them', () => {
    assert.equal(leavesFor(botIn('the_nether'), cell).name, 'birch_leaves', 'the biggest stack first');
    for (const at of [[5, 0, 0], [0, -5, 0], [3, -4, 5], [0, 5, 0]]) assert.equal(leavesFor(botIn('the_nether', only(at, 'lava')), cell), null, `lava at ${at}`);
    assert.ok(leavesFor(botIn('the_nether', only([6, 0, 0], 'lava')), cell));
    for (const name of ['fire', 'soul_fire', 'nether_bricks']) assert.equal(leavesFor(botIn('the_nether', only([2, 1, 0], name)), cell), null, name);
});

test('no leaves in the End, against water, at the edge of the world that is loaded, or with a blaze or ghast about', () => {
    assert.equal(leavesFor(botIn('the_end'), cell), null);
    assert.equal(leavesFor(botIn('overworld', only([0, -1, 0], 'water')), cell), null);
    assert.ok(leavesFor(botIn('overworld', only([0, -3, 0], 'water')), cell));
    assert.equal(leavesFor(botIn('the_nether', only([4, 0, 0], undefined)), cell), null);
    for (const [name, far, fits] of [['blaze', 40, false], ['ghast', 60, false], ['ghast', 80, true], ['pig', 3, true]])
        assert.equal(!!leavesFor(botIn('the_nether', () => null, { 1: { name, position: new Vec3(far, 0, 0) } }), cell), fits, `${name} at ${far}`);
});

test('a judge asked for many cells reads each block once', () => {
    let reads = 0;
    const bot = botIn('the_nether'), judge = leafJudge(bot, (pos) => { reads++; return bot.blockAt(pos); });
    for (let x = 0; x < 100; x++) assert.ok(judge(new Vec3(x, 0, 0)));
    assert.equal(reads, 110 * 11 * 11);
});

test('the place to cut from is on the ground, not in the tree or in the water', () => {
    const leaf = (x, y, z) => y >= 4 && y <= 6 && Math.abs(x - 10) <= 2 && Math.abs(z) <= 2;
    const ground = (wet) => ({ x, y, z }) => {
        const name = leaf(x, y, z) ? 'oak_leaves' : x === 10 && z === 0 && y >= 0 && y < 4 ? 'oak_log' : y < 0 ? (wet && x > 8 ? 'water' : 'grass_block') : 'air';
        return { name, boundingBox: name === 'air' || name === 'water' ? 'empty' : 'block' };
    };
    const leaves = []; for (let x = 8; x <= 12; x++) for (let y = 4; y <= 6; y++) for (let z = -2; z <= 2; z++) leaves.push(new Vec3(x, y, z));
    const spot = bestSpot(leaves, new Vec3(0, 0, 0), ground(false));
    assert.equal(spot.feet.y, 0);
    assert.ok(spot.count > 15);
    assert.ok(bestSpot(leaves, new Vec3(0, 0, 0), ground(true))?.feet.x < 9);
    assert.equal(bestSpot(leaves, new Vec3(0, 0, 0), ground(false), 2)?.count, 2, 'the last two are gone for as well');
    assert.equal(bestSpot([], new Vec3(0, 0, 0), ground(false)), null);
});

test('"leaves_first": false in the profile: no leaves for any cell, and none counted', () => {
    const bot = botIn('overworld');
    assert.ok(leavesFor(bot, cell));
    assert.equal(leavesToUse(bot), 43);
    bot.leaves_first = false;
    assert.equal(leavesFor(bot, cell), null);
    assert.equal(leavesToUse(bot), 0);
    assert.equal(leavesToUse(botIn('overworld', only([2, 0, 0], 'lava'))), 0, 'beside lava they are no blocks to build with');
});

test('bridges and pillars of the pathfinder take leaves first where they may go, and count them over land only', () => {
    const stone = { name: 'cobblestone', count: 9 };
    class Moves {
        constructor(bot, blocks) { this.bot = bot; this.scafoldingBlocks = blocks; }
        getScaffoldingItem() { return this.scafoldingBlocks.length ? stone : null; }
        countScaffoldingItems() { return this.scafoldingBlocks.length ? 9 : 0; }
    }
    wrapWays(Moves.prototype);
    const before = Moves.prototype.getScaffoldingItem;
    wrapWays(Moves.prototype);
    assert.equal(Moves.prototype.getScaffoldingItem, before, 'wrapped once');
    const bot = botIn('overworld');
    leavesForWays(bot);
    assert.equal(new Moves(bot, [1]).getScaffoldingItem(cell).name, 'birch_leaves');
    assert.equal(new Moves(bot, [1]).countScaffoldingItems(), 52);
    assert.equal(new Moves(bot, [1]).getScaffoldingItem(), stone, 'no cell given: as before');
    // a way that is to build nothing builds nothing
    assert.equal(new Moves(bot, []).getScaffoldingItem(cell), null);
    assert.equal(new Moves(bot, []).countScaffoldingItems(), 0);
    const hot = botIn('overworld', only([0, -3, 1], 'lava'));
    leavesForWays(hot);
    assert.equal(new Moves(hot, [1]).getScaffoldingItem(cell), stone);
    assert.equal(new Moves(hot, [1]).countScaffoldingItems(), 9);
    const below = botIn('the_nether');
    leavesForWays(below);
    assert.equal(new Moves(below, [1]).getScaffoldingItem(cell).name, 'birch_leaves', 'placed there too');
    assert.equal(new Moves(below, [1]).countScaffoldingItems(), 9, 'but a way in the Nether is planned with the stone alone');
    const off = botIn('overworld');
    leavesForWays(off);
    off.leaves_first = false;
    assert.equal(new Moves(off, [1]).getScaffoldingItem(cell), stone);
    assert.equal(new Moves(off, [1]).countScaffoldingItems(), 9);
});

test('with the bag full, two stacks of leaves are kept as the last stone is, and a third goes first', () => {
    const bag = (stacks) => ({ inventory: { items: () => [...Array.from({ length: stacks }, () => ({ name: 'oak_leaves', count: 64 })), { name: 'diamond', count: 3 }, { name: 'cobblestone', count: 64 }] } });
    const rod = { name: 'blaze_rod', count: 1 };
    assert.notEqual(lessThan(bag(2), rod)?.name, 'oak_leaves');
    assert.equal(lessThan(bag(3), rod)?.name, 'oak_leaves');
});
