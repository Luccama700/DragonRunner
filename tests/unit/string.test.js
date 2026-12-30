// String for the bow, taken on the way (src/agent/library/string.js): when a spider or a cobweb is worth a stop, and when not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { Vec3 } from 'vec3';
import { stringErrand, stringNear, takeString, wantsString } from '../../src/agent/library/string.js';

const registry = createRequire(import.meta.url)('minecraft-data')('1.21.6');
const mob = (id, name, x, z = 0.5, y = 64) => ({ id, name, type: 'hostile', position: new Vec3(x, y, z), height: 0.9, width: 1.4, isValid: true, metadata: [] });

function makeBot({ items = { iron_sword: 1 }, shield = true, health = 20, dimension = 'overworld', mobs = [], webs = [] } = {}) {
    const bag = { ...items }, left = new Set(webs.map(String));
    const bot = {
        registry, health, food: 20, output: '', interrupt_code: false, game: { dimension, gameMode: 'survival' }, entity: { id: 0, position: new Vec3(0.5, 64, 0.5), isInWater: false }, entities: Object.fromEntries(mobs.map(m => [m.id, m])),
        inventory: { items: () => Object.entries(bag).filter(([, n]) => n > 0).map(([name, count]) => ({ name, count, type: registry.itemsByName[name].id })), slots: shield ? { 45: { name: 'shield' } } : {}, emptySlotCount: () => 20 },
        findBlocks: ({ maxDistance }) => webs.filter(p => left.has(String(p)) && p.distanceTo(bot.entity.position) <= maxDistance),
        blockAt: (p) => ({ name: left.has(String(p.floored())) ? 'cobweb' : 'air', position: p.floored(), boundingBox: 'empty' }),
        equip: async (item) => { bot.held = item.name; }, dig: async (block) => { left.delete(String(block.position)); bag.string = (bag.string ?? 0) + 1; bot.cut = (bot.cut ?? 0) + 1; assert.equal(bot.held, 'iron_sword'); },
        nearestEntity: () => null, modes: { isPaused: () => false, pause() {}, unpause() {} },
        pathfinder: { getPathTo: () => ({ status: bot.no_way ? 'noPath' : 'success', path: [] }), setMovements() {}, setGoal() {}, goto: async (goal) => { bot.entity.position = new Vec3(goal.x + 0.5, 64, goal.z + 1.5); } },
    };
    return bot;
}

test('string is wanted for a bow: not with one, not with three, not hurt, not without shield or sword, and only in the Overworld', () => {
    assert.equal(wantsString(makeBot()), true);
    assert.equal(wantsString(makeBot({ items: { iron_sword: 1, string: 2 } })), true);
    for (const not of [{ items: { iron_sword: 1, string: 3 } }, { items: { iron_sword: 1, bow: 1 } }, { items: { iron_pickaxe: 1 } }, { shield: false }, { health: 15 }, { dimension: 'the_nether' }, { dimension: 'the_end' }])
        assert.equal(wantsString(makeBot(not)), false, JSON.stringify(not));
});

test('the nearest spider or cobweb within sixteen blocks, and none with another mob about', () => {
    const web = new Vec3(9, 64, 0);
    assert.equal(stringNear(makeBot({ mobs: [mob(1, 'spider', 6)], webs: [web] })).spider.id, 1);
    assert.ok(stringNear(makeBot({ mobs: [mob(1, 'spider', 14)], webs: [web] })).web.equals(web));
    for (const mobs of [[mob(1, 'spider', 18)], [mob(1, 'spider', 6, 0.5, 72)], [mob(1, 'cave_spider', 6)], [mob(1, 'spider', 6), mob(2, 'creeper', 12)], [1, 2, 3].map(id => mob(id, 'spider', 5 + id))])
        assert.equal(stringNear(makeBot({ mobs })), null, mobs.map(m => m.name).join());
});

test('it cuts cobwebs with the sword until there is enough for a bow, and says so', async () => {
    const bot = makeBot({ items: { iron_sword: 1, string: 1 }, webs: [4, 5, 6, 7].map(x => new Vec3(x, 64, 0)) });
    assert.equal(await takeString(bot), 2);
    assert.equal(bot.cut, 2);
    assert.equal(stringNear(bot), null);
});

test('one that there is no way to is tried once, and does not stop the walk again', async () => {
    const bot = makeBot({ webs: [new Vec3(6, 64, 0)] }), errand = stringErrand(bot);
    bot.no_way = true;
    assert.equal(errand.due(), true);
    assert.equal(await errand.run(), 0);
    assert.equal(errand.due(), false);
    assert.equal(stringNear(bot), null);
});
