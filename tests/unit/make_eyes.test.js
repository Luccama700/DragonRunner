// Eyes of ender are made without losing anything (src/agent/library/make_eyes.js): one rod at a time, counted after each craft, and
// broken off at any click the next call goes on with what is left. The pack here is the client's own, with a server's rules for the grid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import { Vec3 } from 'vec3';
import * as mc from '../../src/utils/mcdata.js';
import { getCommand } from '../../src/agent/commands/index.js';
import { craftEyes, stockOf, roomPlan } from '../../src/agent/library/make_eyes.js';

const require = createRequire(import.meta.url), registry = require('prismarine-registry')('1.21.6'), windows = require('prismarine-windows')(registry), Item = require('prismarine-item')(registry);
mc.useVersion('1.21.6');
const id = (name) => registry.itemsByName[name].id, MAKES = { blaze_rod: ['blaze_powder', 2], 'blaze_powder,ender_pearl': ['ender_eye', 1] };
const KINDS = Object.keys(registry.itemsByName).filter(name => /_(wool|dye|planks|banner)$/.test(name));

/** A bot on dry stone. taken: how many of 36 slots something else is in. onClick(nr, bot, click): called before each click. */
function makeBot({ rods = 7, pearls = 14, taken = 0, rubble = [], onClick = () => {}, wet = false } = {}) {
    const bot = new EventEmitter(), inv = windows.createWindow(0, 'minecraft:inventory', 'Inventory');
    const give = (name, n) => { const at = inv.slots.findIndex((item, i) => i >= 9 && i <= 44 && !item); assert.ok(at > 0, 'the test needs a slot'); inv.updateSlot(at, new Item(id(name), n)); };
    for (const [name, n] of rubble) give(name, n);
    for (let i = rubble.length; i < taken; i++) give(KINDS[i], 1);
    if (rods) give('blaze_rod', rods);
    if (pearls) give('ender_pearl', pearls);
    const makes = () => { const grid = inv.slots.slice(1, 5).filter(item => item).map(item => item.name).sort().join(), [name, n] = MAKES[grid] ?? []; inv.slots[0] = name ? Object.assign(new Item(id(name), n), { slot: 0 }) : null; };
    let nr = 0;
    Object.assign(bot, {
        registry, give, version: '1.21.6', username: 'test', output: '', interrupt_code: false, health: 20, food: 20, paused: new Set(), entities: {}, clicks: 0, thrown: 0, inventory: inv, currentWindow: null,
        game: { dimension: 'overworld', gameMode: 'survival' }, entity: { id: 0, position: new Vec3(0.5, 64, 0.5), onGround: !wet, isInWater: wet, isInLava: false, effects: {}, height: 1.8 },
        blockAt: (p) => ({ name: p.y < 64 ? 'stone' : 'air', boundingBox: p.y < 64 ? 'block' : 'empty', position: p.floored() }),
        modes: { isOn: () => false, isPaused: (mode) => bot.paused.has(mode), pause: (mode) => bot.paused.add(mode), unpause: (mode) => bot.paused.delete(mode) },
        clickWindow: async (slot, mouseButton, mode) => {
            bot.clicks++; onClick(++nr, bot, [slot, mouseButton, mode]);
            if (slot === -999) { bot.thrown++; assert.doesNotMatch(inv.selectedItem?.name ?? '', /blaze|ender/, 'none of that is thrown out'); }
            const made = slot === 0 && !!inv.slots[0];
            inv.acceptClick({ slot, mouseButton, mode, item: slot === -999 ? null : inv.slots[slot] });
            if (made) for (let i = 1; i <= 4; i++) if (inv.slots[i] && --inv.slots[i].count <= 0) inv.slots[i] = null;
            if (slot >= 0 && slot <= 4) makes();
        },
        _syncWindow: async () => {}, closeWindow() {}, tossStack: async (stack) => { inv.updateSlot(stack.slot, null); }, toss: async (type, _, n) => { const item = inv.items().find(i => i.type === type); if ((item.count -= n) <= 0) inv.updateSlot(item.slot, null); }, lookAt: async () => {}, look: async () => {}, equip: async () => {}, setControlState() {}, clearControlStates() {},
        pathfinder: { setMovements() {}, setGoal() {}, goto: async () => {} },
    });
    return bot;
}
const whole = (bot) => { const s = stockOf(bot), hand = bot.inventory.selectedItem; assert.equal(hand, null, 'the hand is empty'); assert.ok(bot.inventory.slots.slice(0, 5).every(item => !item), 'the grid is empty'); return [2 * s.blaze_rod + s.blaze_powder + s.ender_eye, s.ender_pearl + s.ender_eye]; };

test('seven rods and fourteen pearls make fourteen eyes, with never more than two powder about and nothing thrown', async () => {
    let most = 0;
    const bot = makeBot({ onClick: (_, b) => { most = Math.max(most, stockOf(b).blaze_powder); } });
    assert.deepEqual(await craftEyes(bot, 14), { eyes: 14, powder: 0, pearls: 0 });
    assert.deepEqual([most, bot.thrown, bot.paused.size], [2, 0, 0]);
    assert.match(bot.output, /Made 14 eyes of ender, you now have 14\.\s*$/);
});

test('with a pack that is full, or all but full, and no rubble in it to throw away, nothing is lost', async () => {
    for (const taken of [31, 32, 33, 34]) {
        const bot = makeBot({ taken });
        const { eyes, powder, pearls } = await craftEyes(bot, 14);
        assert.deepEqual([powder, pearls, bot.thrown], [0, 0, 0], `${taken} and two`);
        assert.deepEqual(whole(bot), [14, 14], `${taken} and two`);
        // with one slot free there is no place for both powder and eyes: then it says so
        if (taken < 33) assert.equal(eyes, 14, `${taken} and two`); else assert.match(bot.output, /pack is full/);
    }
});

test('broken off at any click, all is in the pack, and the next call goes on until there are fourteen', async () => {
    const all = makeBot();
    await craftEyes(all, 14);
    for (let at = 1; at <= all.clicks; at += at < 30 ? 1 : 7) {
        const bot = makeBot({ taken: 30, onClick: (nr, b) => { if (nr === at) b.interrupt_code = true; } });
        await craftEyes(bot, 14);
        assert.deepEqual(whole(bot), [14, 14], `click ${at}`);
        bot.interrupt_code = false;
        assert.equal((await craftEyes(bot, 14)).eyes, 14, `click ${at}`);
        assert.equal(bot.thrown, 0);
    }
});

test('a click that fails, or something picked up in the middle of it, loses nothing', async () => {
    for (let at = 1; at <= 30; at++) {
        const lame = makeBot({ taken: 28, onClick: (nr) => { if (nr === at) throw new Error('no answer'); } });
        assert.equal((await craftEyes(lame, 14)).eyes, 14, `click ${at}`);
        const picker = makeBot({ taken: 28, onClick: (nr, b) => { if (nr === at) b.give('bread', 1); } });
        assert.equal((await craftEyes(picker, 14)).eyes, 14, `click ${at}`);
        assert.equal(lame.thrown + picker.thrown, 0);
    }
});

test('when things picked up in the middle of it fill the pack, one of those goes out and none of the rods and pearls', async () => {
    for (let at = 1; at <= 40; at++) {
        const fill = (nr, b) => { if (nr === at) for (let i = 40; b.inventory.emptySlotCount() > 0; i++) b.give(KINDS[i], 1); };
        const bot = makeBot({ taken: 30, onClick: fill }), { powder, pearls } = await craftEyes(bot, 14);
        assert.deepEqual([powder, pearls], [0, 0], `click ${at}`);
        assert.deepEqual(whole(bot), [14, 14], `click ${at}`);
        for (let i = 0; i < 30; i++) assert.ok(bot.inventory.items().some(item => item.name === KINDS[i]), `click ${at}: ${KINDS[i]} was carried before`);
    }
});

test('the craft command makes powder and eyes the same way, and says it in its own words', async () => {
    const craft = (bot, ...args) => getCommand('!craftRecipe').perform({ bot, actions: { runAction: async (_, fn) => { bot.output = ''; bot.did = await fn(); return { message: bot.output.trim() }; } } }, ...args);
    const bot = makeBot({ taken: 32 });
    assert.equal(await craft(bot, 'blaze_powder', 3), 'Successfully crafted blaze_powder, you now have 6 blaze_powder.');
    assert.deepEqual([stockOf(bot).blaze_rod, bot.did, bot.thrown], [4, true, 0]);
    assert.equal(await craft(bot, 'ender_eye', 12), 'Successfully crafted ender_eye, you now have 12 ender_eye.');
    assert.deepEqual(whole(bot), [14, 14]);
    const rods = makeBot({ rods: 6 }); // no powder yet, and not enough for all of it
    assert.equal(await craft(rods, 'ender_eye', 14), 'Not enough blaze_powder to craft 14, crafted 12. You now have 12 ender_eye.');
    assert.deepEqual([stockOf(rods).ender_pearl, rods.thrown], [2, 0]);
    const cut = makeBot({ onClick: (nr, b) => { if (nr === 40) b.interrupt_code = true; } });
    assert.match(await craft(cut, 'ender_eye', 14), /crafted only \d+\. You now have \d+ ender_eye\. Left: .* It was broken off: give it again/);
    assert.deepEqual(whole(cut), [14, 14]);
    const none = Object.assign(makeBot({ rods: 0 }), { recipesFor: () => [] });
    assert.match(await craft(none, 'ender_eye', 1), /You do not have the resources to craft a ender_eye/);
});

test('what is gone after a craft is said, with its number, and the rest is made', async () => {
    let gone = false;
    const bot = makeBot({ onClick: (nr, b) => { const item = !gone && nr > 20 && b.inventory.slots.find((i, n) => n > 8 && i?.name === 'blaze_powder' && i.count === 2); if (item) { gone = true; item.count = 1; } } });
    const made = await craftEyes(bot, 14);
    assert.deepEqual([gone, made.powder, made.pearls, made.eyes], [true, 1, 0, 13]);
    assert.match(bot.output, /MISSING since: 1 blaze powder, not in the pack/);
});

test('out at sea a head that bobs under is waited for a moment, not for dry ground', async () => {
    const bot = makeBot({ wet: true });
    bot.blockAt = (p) => ({ name: p.y < 40 ? 'stone' : p.y < 65 ? 'water' : 'air', boundingBox: p.y < 40 ? 'block' : 'empty', position: p.floored() });
    const start = Date.now();
    const sea = setInterval(() => { bot.entity.position.y = (Date.now() - start) % 300 < 150 ? 63.6 : 63.2; }, 10); // the eyes over and under the top of the water
    bot.entity.position.y = 63.6;
    try {
        for (let at = 0; at < 14; at++) { // so many times that some of them begin with the head under
            bot.interrupt_code = false;
            await craftEyes(bot, at + 1);
        }
        assert.deepEqual(whole(bot), [14, 14]);
        assert.equal(stockOf(bot).ender_eye, 14);
        assert.ok(Date.now() - start < 12000, `${Date.now() - start} ms`);
    } finally { clearInterval(sea); }
});

test('somebody who comes in the middle of it can be fought, and then it goes on', async () => {
    let came = 0, fought = 0;
    const zombie = { id: 7, name: 'zombie', type: 'hostile', position: new Vec3(2.5, 64, 0.5), height: 1.95, width: 0.6, metadata: [], isValid: true };
    const bot = makeBot({ onClick: (nr, b) => { if (nr === 40) { came = Date.now(); b.entities[7] = zombie; } } });
    // the self defense: it only gets to it when it is not paused
    const defense = setInterval(() => { if (bot.entities[7] && !bot.paused.has('self_defense')) { fought = Date.now(); delete bot.entities[7]; } }, 20);
    try {
        assert.equal((await craftEyes(bot, 14)).eyes, 14);
        assert.ok(came && fought && fought - came < 2000, `came ${came}, fought ${fought}`);
        assert.equal(bot.paused.size, 0);
        assert.deepEqual(whole(bot), [14, 14]);
    } finally { clearInterval(defense); }
});

test('a full pack is cleared of rubble first, and in the water nothing is begun', async () => {
    const bot = makeBot({ taken: 34, rubble: [['netherrack', 30], ['netherrack', 20], ['dirt', 5], ['cobblestone', 64]] });
    assert.equal(bot.inventory.emptySlotCount(), 0);
    assert.equal((await craftEyes(bot, 14)).eyes, 14);
    assert.ok(bot.inventory.items().some(item => item.name === 'cobblestone'));
    const swimmer = makeBot({ wet: true });
    assert.equal((await craftEyes(swimmer, 14, { patience: 0 })).eyes, 0);
    assert.equal(swimmer.clicks, 0);
});

test('(r4) room is made with junk first, and the last 64 blocks to build with stay', async () => {
    const names = (heaps, need = 3) => roomPlan(heaps.map(([name, count]) => ({ name, count })), need).map(h => `${h.name} ${h.count}`);
    assert.deepEqual(names([['netherrack', 64], ['rotten_flesh', 3], ['quartz', 20], ['gravel', 9], ['soul_sand', 1]]), ['soul_sand 1', 'rotten_flesh 3', 'quartz 20']);
    assert.deepEqual(names([['netherrack', 40], ['nether_bricks', 20], ['cobblestone', 10], ['gravel', 9]]), ['gravel 9'], 'under 64 no block goes, bricks neither');
    assert.deepEqual(names([['netherrack', 64], ['netherrack', 30], ['blackstone', 5], ['dirt', 12]]), ['dirt 12', 'netherrack 30'], 'the one heap of pickaxe stone stays, and 64 blocks');
    const bot = makeBot({ taken: 32, rubble: [['netherrack', 30], ['nether_bricks', 20], ['cobblestone', 10], ['rotten_flesh', 5]] });
    assert.equal((await craftEyes(bot, 14)).eyes, 14);
    const have = (name) => bot.inventory.items().filter(item => item.name === name).reduce((sum, item) => sum + item.count, 0);
    assert.deepEqual([have('netherrack'), have('nether_bricks'), have('cobblestone'), have('rotten_flesh')], [30, 20, 10, 0]);
});
