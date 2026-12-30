// The out-of-memory crash of 24 December 2026, 14:47:11: the stone pickaxe broke on the way to an iron ore, and the
// tool plugin then called itself without end (see boundToolSearch in src/utils/mcdata.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { boundToolSearch } from '../../src/utils/mcdata.js';

const { Tool } = createRequire(import.meta.url)('mineflayer-tool');

/** A bot with the real tool plugin and these items. More than 100 looks into the inventory count as endless. */
function makeBot(items) {
    let looks = 0;
    const bot = {
        entity: { effects: {} },
        held: null,
        inventory: {
            slots: [],
            emptySlotCount: () => 10,
            items: () => { if (++looks > 100) throw new Error('endless tool search'); return items; },
        },
        getEquipmentDestSlot: () => 0,
        equip: async (item) => { bot.held = item; },
    };
    bot.tool = new Tool(bot);
    boundToolSearch(bot);
    return bot;
}
const ore = { canHarvest: (type) => type === 2, digTime: (type) => type === 2 ? 1000 : 9000 };
// what the collect plugin asks with before every dig
const COLLECT = { requireHarvest: true, getFromChest: true, maxTools: 2 };

test('looking for a tool the bot does not have ends, and says so', async () => {
    const bot = makeBot([{ type: 1, name: 'wooden_pickaxe' }]);
    await assert.rejects(bot.tool.equipForBlock(ore, COLLECT), { name: 'NoItem' });
});

test('a tool the bot has is still taken in hand', async () => {
    const bot = makeBot([{ type: 1, name: 'wooden_pickaxe' }, { type: 2, name: 'stone_pickaxe' }]);
    await bot.tool.equipForBlock(ore, COLLECT);
    assert.equal(bot.held.name, 'stone_pickaxe');
});

test('the search is bounded once, however often it is asked for', () => {
    const bot = makeBot([]);
    const bounded = bot.tool.equipForBlock;
    boundToolSearch(bot);
    assert.equal(bot.tool.equipForBlock, bounded);
});
