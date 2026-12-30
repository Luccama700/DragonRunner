// No long drops into water in a planned way (src/agent/library/drops.js), on the pathfinder's own search over real chunks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { anyDrop, shortDrop } from '../../src/agent/library/drops.js';
import '../../src/agent/library/skills.js';
import { useVersion } from '../../src/utils/mcdata.js';

const require = createRequire(import.meta.url);
const VERSION = '1.21.6';
useVersion(VERSION);
const registry = require('prismarine-registry')(VERSION);
const Chunk = require('prismarine-chunk')(registry), World = require('prismarine-world')(registry);
const AStar = require('mineflayer-pathfinder/lib/astar'), Move = require('mineflayer-pathfinder/lib/move');
const { Movements, goals } = pf;

function land() {
    const w = new World(null).sync;
    for (let cx = -2; cx < 3; cx++) for (let cz = -2; cz < 2; cz++) w.setColumn(cx, cz, new Chunk({ minY: 0, worldHeight: 128 }), false);
    const fill = (x1, y1, z1, x2, y2, z2, name) => {
        const id = registry.blocksByName[name].defaultState;
        for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) w.setBlockStateId(new Vec3(x, y, z), id);
    };
    const bot = Object.assign(new EventEmitter(), {
        registry, version: VERSION, world: w, entities: {}, health: 20, food: 20, oxygenLevel: 20,
        game: { minY: 0, height: 128, dimension: 'overworld', gameMode: 'survival' }, modes: { isOn: () => false },
        entity: { position: new Vec3(0.5, 58, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, effects: {} },
        inventory: { items: () => [] }, blockAt: (pos) => w.getBlock(pos.floored()), pathfinder: { costOfFailures: () => 0, bestHarvestTool: () => null },
    });
    return { bot, fill };
}

/** A search with the pathfinder's own drops, or as it is for the bot. */
function search(bot, from, goal, own = false) {
    Movements.prototype.getLandingBlock = own ? anyDrop : shortDrop;
    try {
        const astar = new AStar(new Move(...from, 0, 0), Object.assign(new Movements(bot), { canDig: false }), goal, 5000, 5000);
        let result = astar.compute();
        while (result.status === 'partial') result = astar.compute();
        return result;
    } finally { Movements.prototype.getLandingBlock = shortDrop; }
}
const longest = (from, path) => path.reduce(([most, y], n) => [Math.max(most, y - n.y), n.y], [0, from[1]])[0];

/** A ledge at y 57, and `down` blocks under it a floor of clay with one cell of water; `stairs` lead down the far way. */
function cliff(down, stairs) {
    const r = land(), floor = 57 - down;
    r.fill(-20, floor - 3, -20, 20, floor, 20, 'clay');
    r.fill(-3, floor + 1, 0, 0, 57, 0, 'stone');
    r.fill(1, floor, 0, 1, floor, 0, 'water');
    if (stairs) for (let i = 1; i <= down; i++) r.fill(-3, floor + 1, i, -3, 57 - i, i, 'stone');
    return { ...r, floor };
}

test('every Movements has it, also those that skills and plugins make for themselves', () => {
    assert.equal(Movements.prototype.getLandingBlock, shortDrop);
    assert.notEqual(anyDrop, shortDrop);
    assert.equal(require('mineflayer-pathfinder').Movements, Movements);
});

test('no way goes twenty blocks down into a cell of water: by the stairs, or not at all', () => {
    const from = [0, 58, 0];
    const { bot, floor } = cliff(20, true), goal = new goals.GoalNear(6, floor + 1, 0, 1);
    const before = search(bot, from, goal, true), after = search(bot, from, goal);
    assert.equal(before.status, 'success');
    assert.ok(longest(from, before.path) >= 19, 'this cliff does not show the fault');
    assert.equal(after.status, 'success');
    assert.ok(longest(from, after.path) <= 4, `a drop of ${longest(from, after.path)}`);
    const steep = cliff(20, false);
    assert.notEqual(search(steep.bot, from, new goals.GoalNear(6, steep.floor + 1, 0, 1)).status, 'success');
});

test('a short drop into water is still taken', () => {
    const { bot, floor } = cliff(3, false), from = [0, 58, 0];
    const { status, path } = search(bot, from, new goals.GoalNear(6, floor + 1, 0, 1));
    assert.equal(status, 'success');
    assert.ok(longest(from, path) <= 4);
});

test('where there is no water, as in the End, every step there is stays as it was', () => {
    const { bot, fill } = land();
    let seed = 7;
    const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let x = -12; x <= 12; x++) for (let z = -12; z <= 12; z++) { const top = 40 + Math.floor(chance() * 14); if (chance() > 0.12) fill(x, 36, z, x, top, z, 'end_stone'); }
    const moves = new Movements(bot), all = (own) => {
        Movements.prototype.getLandingBlock = own ? anyDrop : shortDrop;
        const steps = [];
        for (let x = -11; x <= 11; x++) for (let z = -11; z <= 11; z++) for (let y = 38; y <= 56; y++)
            for (const n of moves.getNeighbors(new Move(x, y, z, 20, 0))) steps.push([x, y, z, n.x, n.y, n.z, n.cost, n.toBreak.length, n.toPlace.length].join());
        return steps;
    };
    const before = all(true), after = all(false);
    assert.ok(before.length > 5000);
    assert.deepEqual(after, before);
});
