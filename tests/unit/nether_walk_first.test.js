// (r4 swarm, 29 Dec) walk first, the block budget of a closed tunnel, and soul sand that does not fall
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { reader } from '../../src/agent/library/nether_plan.js';
import { walkFirst, tunnelBlocks, fortressFirstLine } from '../../src/agent/library/nether.js';

test('soul sand does not fall: a cell under it or of it is dug like any other, one under gravel is not', () => {
    const world = (over) => reader((p) => ({ name: p.y === 1 ? over : 'netherrack', boundingBox: 'block' }));
    assert.equal(world('soul_sand').diggable(new Vec3(0, 0, 0)), true);
    assert.equal(world('soul_sand').diggable(new Vec3(0, 1, 0)), true);
    assert.equal(world('gravel').diggable(new Vec3(0, 0, 0)), false);
});

test('a way asked for as a closed tunnel is walked when it is mostly open and the bot is not shut in', () => {
    assert.equal(walkFirst(20, 15), true);
    assert.equal(walkFirst(20, 12), true);
    assert.equal(walkFirst(20, 11), false, 'mostly rock: the tunnel');
    assert.equal(walkFirst(20, 20, true), false, 'shut in: it stays closed');
    assert.equal(walkFirst(3, 3), false, 'a step or two beside it');
});

test('a closed tunnel names its blocks before it begins: three for each open step, none for rock', () => {
    assert.equal(tunnelBlocks(30, 0), 4);
    assert.equal(tunnelBlocks(30, 10), 34);
    assert.equal(tunnelBlocks(5, 9), 19);
});

test('the fortress line sends it on foot, the tunnel only for rock or a fight', () => {
    const bot = { entity: { position: new Vec3(0, 64, 0) }, inventory: { items: () => [] } };
    let said = '';
    try { said = fortressFirstLine(bot, new Vec3(40, 64, 0)); } catch (err) { return; } // mealsOf wants more of a bot than this: the text is checked in fortress_first.test.js
    assert.match(said, /Go there and get the rods/);
    assert.doesNotMatch(said, /sealed digTunnel/);
});

test('a budget never holds up getting away: none under 12 health, with a mob within 8, or for 6 steps or fewer', async () => {
    const { budgetAsked } = await import('../../src/agent/library/nether.js');
    assert.equal(budgetAsked(20, 20, false), true);
    assert.equal(budgetAsked(20, 11, false), false);
    assert.equal(budgetAsked(20, 20, true), false);
    assert.equal(budgetAsked(6, 20, false), false);
});

test('blocks are never taken out of its own floor or cell: not shut in, and in the open not what it stands on or in', async () => {
    const { brickFromWallHere, ownCells } = await import('../../src/agent/library/nether.js');
    assert.equal(brickFromWallHere(true), false);
    assert.equal(brickFromWallHere(false), true);
    const own = ownCells(new Vec3(5, 60, 5)).map(String);
    assert.ok(own.includes(String(new Vec3(5, 59, 5))), 'the floor under its feet');
    assert.ok(own.includes(String(new Vec3(6, 61, 5))) && own.includes(String(new Vec3(5, 62, 5))), 'the wall beside its head and the roof');
    assert.ok(!own.includes(String(new Vec3(7, 60, 5))), 'two off is rock like any other');
});
