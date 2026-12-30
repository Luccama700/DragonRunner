import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepSnowballs, SNOWBALLS_KEPT, CRYSTAL_SNOWBALLS } from '../../src/agent/library/snowballs.js';
import { setSwitches } from '../../src/agent/library/v5_switch.js';

const bot = items => ({ inventory: { items: () => Object.entries(items).map(([name, count]) => ({ name, count })) } });

test('try 4: 16 snowballs asked away with other things: the snowballs stay, the rest goes', () => {
    const r = keepSnowballs(bot({ snowball: 16, sugar_cane: 7 }), { snowball: 16, sugar_cane: 7, redstone: 5 });
    assert.deepEqual(r.items, { sugar_cane: 7, redstone: 5 });
    assert.match(r.said, /Kept 16 snowball/);
});
test('more than 16: only those above the kept ones go', () => {
    const r = keepSnowballs(bot({ snowball: 30 }), { snowball: 30 });
    assert.deepEqual(r.items, { snowball: 30 - SNOWBALLS_KEPT });
});
test('nothing about snowballs: untouched', () => {
    const items = { dirt: 8 };
    assert.deepEqual(keepSnowballs(bot({ dirt: 8 }), items), { items, said: '' });
});
test('key off: thrown as asked (4.9 without it)', () => {
    const back = setSwitches({ snowballs: 'off' });
    try { assert.deepEqual(keepSnowballs(bot({ snowball: 16 }), { snowball: 16 }).items, { snowball: 16 }); } finally { back(); }
});
test('the sentence for the crystals names the cages', () => {
    assert.match(CRYSTAL_SNOWBALLS, /snowballs break open crystals/);
    assert.match(CRYSTAL_SNOWBALLS, /iron bars/);
});
