// Ways with no water over the head (skills.byDryWays, and dryWays in the pathfinder's patch), on the pathfinder's own search.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import { Vec3 } from 'vec3';
import * as skills from '../../src/agent/library/skills.js';
import { useVersion } from '../../src/utils/mcdata.js';

const require = createRequire(import.meta.url);
const VERSION = '1.21.6';
useVersion(VERSION);
const registry = require('prismarine-registry')(VERSION);
const Chunk = require('prismarine-chunk')(registry), World = require('prismarine-world')(registry);
const { Movements, goals } = require('mineflayer-pathfinder');
const AStar = require('mineflayer-pathfinder/lib/astar'), Move = require('mineflayer-pathfinder/lib/move');

/** Rock everywhere, and as much of a bot as the movements ask about. */
function rock({ tool = false } = {}) {
    const w = new World(null).sync;
    for (let cx = -3; cx < 4; cx++) for (let cz = -3; cz < 3; cz++) w.setColumn(cx, cz, new Chunk({ minY: 0, worldHeight: 256 }), false);
    const fill = (x1, y1, z1, x2, y2, z2, name) => {
        const id = registry.blocksByName[name].defaultState;
        for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) w.setBlockStateId(new Vec3(x, y, z), id);
    };
    fill(-20, 30, -20, 40, 50, 20, 'stone');
    const bot = Object.assign(new EventEmitter(), {
        registry, version: VERSION, world: w, entities: {}, output: '', interrupt_code: false, health: 20, food: 20, oxygenLevel: 20,
        game: { minY: 0, height: 256, dimension: 'overworld', gameMode: 'survival' }, modes: { isOn: () => false },
        entity: { position: new Vec3(0.5, 40, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, effects: {} },
        inventory: { items: () => tool ? [{ name: 'iron_pickaxe', type: registry.itemsByName.iron_pickaxe.id, count: 1, maxDurability: 250, durabilityUsed: 0 }] : [] },
        blockAt: (pos) => w.getBlock(pos.floored()),
        pathfinder: { costOfFailures: () => 0, bestHarvestTool: () => null },
    });
    return { bot, fill };
}

function search(bot, goal, { dig = false, from = [0, 40, 0], change = {}, movements = Object.assign(new Movements(bot), { canDig: dig }, change) } = {}) {
    const astar = new AStar(new Move(...from, 0, 0), movements, goal, 5000, 5000);
    let result = astar.compute();
    while (result.status === 'partial') result = astar.compute();
    return result;
}
const under = (bot, path) => path.filter(p => bot.blockAt(new Vec3(p.x, p.y + 1, p.z)).name === 'water');

/** A straight cave of 20 full of water, and with `round` a dry one three times as long. */
function flooded(round) {
    const r = rock();
    r.fill(0, 40, 0, 20, 41, 0, 'air');
    r.fill(3, 40, 0, 17, 41, 0, 'water');
    if (round) { for (const x of [1, 19]) r.fill(x, 40, -19, x, 41, 0, 'air'); r.fill(1, 40, -19, 19, 41, -19, 'air'); }
    return r;
}

test('the way goes round a flooded cave, and without the flag through it as before', () => {
    const { bot } = flooded(true), goal = new goals.GoalBlock(20, 40, 0);
    const before = search(bot, goal);
    assert.equal(before.status, 'success');
    assert.ok(under(bot, before.path).length > 5, 'this cave does not show the fault');
    bot.pathfinder.dryWays = 1;
    const now = search(bot, goal);
    assert.equal(now.status, 'success');
    assert.equal(under(bot, now.path).length, 0);
});

test('with no other way there is none, and it can be asked whether there is one under water', () => {
    const { bot } = flooded(false), goal = new goals.GoalBlock(20, 40, 0);
    bot.pathfinder.dryWays = 1;
    assert.equal(search(bot, goal).status, 'noPath');
    assert.equal(search(bot, goal, { change: { evenUnderWater: true } }).status, 'success');
});

test('a bot that is under water gets out of it, and swims with its head out over a lake', () => {
    const { bot } = flooded(false);
    bot.pathfinder.dryWays = 1;
    const out = search(bot, new goals.GoalBlock(0, 40, 0), { from: [5, 40, 0] });
    assert.equal(out.status, 'success');
    assert.ok(under(bot, out.path).length <= 2, 'it stayed under longer than it had to');
    const lake = rock();
    lake.fill(0, 40, -3, 20, 45, 3, 'air');
    lake.fill(3, 35, -3, 17, 39, 3, 'water');
    lake.bot.pathfinder.dryWays = 1;
    const over = search(lake.bot, new goals.GoalBlock(20, 40, 0));
    assert.equal(over.status, 'success');
    assert.equal(under(lake.bot, over.path).length, 0);
});

test('nothing is dug that touches water', () => {
    const { bot, fill } = rock({ tool: true });
    fill(0, 40, 0, 0, 41, 0, 'air');
    fill(4, 42, -1, 6, 42, 1, 'water'); // a pocket right over the straight way
    bot.pathfinder.bestHarvestTool = () => bot.inventory.items()[0];
    const goal = new goals.GoalBlock(10, 40, 0), wet = (path) => path.flatMap(p => p.toBreak).filter(b =>
        [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([dx, dy, dz]) => bot.blockAt(new Vec3(b.x + dx, b.y + dy, b.z + dz)).name === 'water'));
    bot.pathfinder.dryWays = 1;
    const now = search(bot, goal, { dig: true });
    assert.equal(now.status, 'success');
    assert.equal(wet(now.path).length, 0);
});

test('goToPosition says that there is no dry way, does not go, and names the place; the flag is off again after it', async () => {
    const { bot } = flooded(false);
    let walked = 0;
    Object.assign(bot.pathfinder, {
        thinkTimeout: 5000, movements: null, isMining: () => false, stop() {}, setGoal() {}, setMovements() {},
        goto: async () => { walked++; },
        getPathTo: (movements, goal) => search(bot, goal, { movements }),
        * getPathFromTo(movements, from, goal) { yield { result: search(bot, goal, { movements }) }; },
    });
    const there = await skills.byDryWays(bot, async () => {
        assert.equal(bot.pathfinder.dryWays, 1);
        return await skills.goToPosition(bot, 20, 40, 0, 0);
    });
    assert.equal(there, false, bot.output);
    assert.match(bot.output, /No dry way/);
    assert.deepEqual(bot.no_dry_way, { x: 20, y: 40, z: 0 });
    assert.equal(walked, 0);
    assert.equal(bot.pathfinder.dryWays, 0);
    await assert.rejects(skills.byDryWays(bot, async () => { throw new Error('cut'); }), /cut/);
    assert.equal(bot.pathfinder.dryWays, 0);
});
