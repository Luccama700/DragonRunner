import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickFirst } from '../../src/agent/library/pick_first.js';
import { setSwitches } from '../../src/agent/library/v5_switch.js';

const bot = items => ({ inventory: { items: () => Object.entries(items).map(([name, count]) => ({ name, count })) } });

test('three diamonds and no pickaxe: the sword becomes the diamond pickaxe', () => {
    const r = pickFirst(bot({ diamond: 3, stick: 4 }), 'diamond_sword');
    assert.equal(r.recipe, 'diamond_pickaxe');
    assert.match(r.why, /instead of the diamond_sword/);
});
test('with a diamond pickaxe already, the sword stands', () => {
    assert.equal(pickFirst(bot({ diamond: 2, diamond_pickaxe: 1 }), 'diamond_sword'), null);
});
test('with five diamonds both can be had: the sword stands', () => {
    assert.equal(pickFirst(bot({ diamond: 5 }), 'diamond_sword'), null);
});
test('other recipes are never touched', () => {
    assert.equal(pickFirst(bot({ diamond: 3 }), 'diamond_pickaxe'), null);
    assert.equal(pickFirst(bot({ diamond: 3 }), 'iron_sword'), null);
});
test('key off: the sword stands (4.9 behaviour)', () => {
    const back = setSwitches({ diamond_pick_first: 'off' });
    try { assert.equal(pickFirst(bot({ diamond: 3 }), 'diamond_sword'), null); } finally { back(); }
});
