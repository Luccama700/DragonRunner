// (r4) The walk through a fortress to its spawner, and the fight shut in under it: what ends a leg, what the post still asks for, and what the
// pickaxes do for the way off. The rules alone, no world.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { legCut, BLAZE_STOP, lacking, POST_NEEDS, wayOffNote, WAY_OFF_USES, CELL_USES } from '../../src/agent/library/nether.js';

const bag = (items, { dimension = 'the_nether', uses = [] } = {}) => ({
    game: { dimension }, entity: { position: new Vec3(0, 64, 0) }, entities: {},
    registry: { foodsByName: { cooked_beef: {} } },
    inventory: { items: () => [...Object.entries(items).map(([name, count]) => ({ name, count })), ...uses.map(left => ({ name: 'stone_pickaxe', count: 1, maxDurability: 131, durabilityUsed: 131 - left }))] },
});

test('a leg of the walk through the fortress ends when the bot is shot at: hurt by four, alight, or a blaze within 24 blocks', () => {
    assert.equal(BLAZE_STOP, 24);
    assert.equal(legCut({ was: 20, health: 20 }), null);
    assert.equal(legCut({ was: 20, health: 17 }), null, 'a fall of three is no fire');
    assert.match(legCut({ was: 20, health: 15 }), /^hurt, health 20 to 15/);
    assert.equal(legCut({ was: 20, health: 20, burning: true }), 'alight');
    assert.match(legCut({ was: 20, health: 20, blaze_off: 24 }), /^a blaze 24 blocks off/);
    assert.equal(legCut({ was: 20, health: 20, blaze_off: 30 }), null, 'one further off is walked toward');
});

test('shut in at the spawner the job still asks for a weapon, a pickaxe and eight blocks, and for nothing else', () => {
    assert.deepEqual(POST_NEEDS, { blocks: 1, food: 0, pickaxe: true });
    assert.equal(lacking(bag({ iron_sword: 1, netherrack: 8 }, { uses: [40] }), POST_NEEDS), null, 'no meal, 8 blocks, 40 uses: it fights');
    assert.match(lacking(bag({ netherrack: 20 }, { uses: [40] }), POST_NEEDS), /no sword/);
    assert.match(lacking(bag({ iron_sword: 1, netherrack: 20 }), POST_NEEDS), /no pickaxe/);
    assert.equal(lacking(bag({ iron_sword: 1, netherrack: 3 }, { uses: [40] }), POST_NEEDS), null, '3 blocks: the brick comes from beside the cell');
    assert.match(lacking(bag({ iron_sword: 1 }, { uses: [40] }), POST_NEEDS), /only 0 blocks/);
});

test('with fewer pickaxe uses than the way off takes the end of a hunt says so, and what to do', () => {
    assert.ok(CELL_USES < WAY_OFF_USES, 'the cell is fought from with fewer than the tunnel away takes');
    assert.equal(wayOffNote(bag({}, { uses: [131] })), '');
    assert.equal(wayOffNote(bag({}, { uses: [40, 20] })), '', 'sixty in all do for thirty steps');
    assert.match(wayOffNote(bag({}, { uses: [35] })), /YOUR PICKAXES have 35 uses left, and a closed tunnel takes two a step: 17 steps, fewer than the 30 away from the spawner\. Make a stone pickaxe before you leave this cell/);
    assert.equal(wayOffNote(bag({}, { dimension: 'overworld', uses: [10] })), '', 'only in the Nether');
});
