import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import prismarine_registry from 'prismarine-registry';
import prismarine_items from 'prismarine-item';
import prismarine_blocks from 'prismarine-block';
import { fixEnchants } from '../../src/utils/enchants.js';

const registry = prismarine_registry('1.21.6');
const Item = prismarine_items(registry);
const Block = prismarine_blocks(registry);

test('the time a dig takes can be told for an enchanted pickaxe', () => {
    const pick = new Item(registry.itemsByName.diamond_pickaxe.id, 1);
    pick.componentMap = new Map([['enchantments', { type: 'enchantments', data: { enchantments: [{ id: registry.enchantmentsByName.efficiency.id, level: 5 }] } }]]);
    const obsidian = Block.fromStateId(registry.blocksByName.obsidian.defaultState, 0);
    obsidian.material = 'mineable/pickaxe'; // as bot.digTime sets it
    const time = () => obsidian.digTime(pick.type, false, false, false, pick.enchants, {});
    assert.throws(time, /not iterable/); // what every dig did
    const inventory = new EventEmitter();
    fixEnchants({ inventory, registry });
    inventory.emit('updateSlot', 36, null, pick);
    assert.deepEqual(pick.enchants, [{ name: 'efficiency', lvl: 5 }]);
    assert.ok(time() < 3000, `${time()} ms`);
    assert.deepEqual(new Item(registry.itemsByName.diamond_pickaxe.id, 1).enchants, []);
});
