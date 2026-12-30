// The way to the stronghold through the Nether: what follows from the ring rule, the frame that is mined, and what the job does where.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { frameLater, frameFirst, wayOut, ringSpot, underSpot, framePieces, takeFrame, lackingForWay, blocksShort, strongholdThroughNether, strongholdOutside, buildsHere, mostlyClosed, underRock, dryAbove, seaFloorAbove, shortBy, blocksForWay, picksForWay, BUILD_HERE, OVER_LAND } from '../../src/agent/library/stronghold_way.js';
import settings from '../../src/agent/settings.js';
import { watchPortals, noteWay } from '../../src/agent/portals.js';

const block = (name, p) => ({ name, position: p, boundingBox: /air|portal|lava|water|fire/.test(name) ? 'empty' : 'block' });
// a portal as the game makes one: 4 by 5 with its corners, its lowest row in the ground
const world = (more = {}, ground = 'netherrack') => (p) => {
    const { x, y, z } = p, key = `${x},${y},${z}`;
    if (more[key]) return block(more[key], p);
    if (z === 0 && x >= 0 && x <= 3 && y >= 0 && y <= 4) return block(x > 0 && x < 3 && y > 0 && y < 4 ? 'nether_portal' : 'obsidian', p);
    return block(y <= 0 ? ground : 'air', p);
};
const gate = new Vec3(1, 1, 0);

test('the blind spot is a band about 0, 0: outward from inside it, inward from beyond, and where one stands in it', () => {
    const r = (p) => Math.hypot(p.x, p.z);
    assert.equal(Math.round(r(ringSpot({ x: 30, z: -40 }))), 165);
    assert.deepEqual(ringSpot({ x: 120, z: 160 }), { x: 120, z: 160 });
    assert.equal(Math.round(r(ringSpot({ x: -300, z: 400 }))), 255);
    assert.equal(r(ringSpot({ x: 0, z: 0 })), 165);
    assert.deepEqual(underSpot({ x: -1604, z: 804 }), { x: -201, z: 100 });
});

test('ten and more blocks of the frame can be mined from inside it, corners only after the one under them', () => {
    const frame = framePieces(world(), gate);
    assert.equal(frame.inside.length, 6);
    assert.equal(frame.faces.length, 12);
    assert.equal(frame.pieces.length, 14);
    assert.equal(new Set(frame.pieces.map(o => String(o.p))).size, 14);
    frame.pieces.forEach((o, i) => {
        assert.ok(frame.inside.some(c => c.equals(o.from)), `stood at ${o.from}`);
        assert.ok(!o.from.offset(0, -1, 0).equals(o.p), 'the floor under the feet');
        if (o.shut) assert.ok(frame.pieces[i - 1].open && frame.pieces[i - 1].p.equals(o.shut), 'the gap under a corner is open when it is its turn');
        // in a hand's reach of the eyes
        assert.ok(o.from.offset(0.5, 1.62, 0.5).distanceTo(o.p.offset(0.5, 0.5, 0.5)) < 4.5);
    });
    // found from any of its blocks, and along z too
    assert.equal(framePieces(world(), new Vec3(2, 3, 0)).pieces.length, 14);
    const turned = world();
    assert.equal(framePieces((p) => turned(new Vec3(p.z, p.y, p.x)), new Vec3(0, 1, 1)).pieces.length, 14);
});

test('what has lava or gravel by it stays in the frame, and a floor over nothing', () => {
    const beside = framePieces(world({ '-1,2,0': 'lava' }), gate);
    assert.ok(!beside.pieces.some(o => o.p.equals(new Vec3(0, 2, 0))));
    assert.ok(!framePieces(world({ '1,5,0': 'gravel' }), gate).pieces.some(o => o.p.equals(new Vec3(1, 4, 0))));
    const floating = framePieces(world({ '1,-1,0': 'air', '2,-1,0': 'air' }), gate);
    assert.equal(floating.pieces.length, 12, 'still enough without the floor');
    assert.equal(framePieces(world(), new Vec3(5, 1, 0)), null);
});

/** A bot that only carries things and stands somewhere: what the job says before it does anything. */
function carrier({ dimension = 'the_nether', at = new Vec3(0.5, 1, 5.5), items = {}, health = 20, portals = {}, blocks = world() }) {
    const bot = new EventEmitter();
    const bag = Object.entries(items).map(([name, count]) => ({ name, count, type: 1, maxDurability: /pickaxe/.test(name) ? 1561 : undefined, durabilityUsed: 0 }));
    Object.assign(bot, { output: '', health, food: 20, interrupt_code: false, entities: {}, game: { dimension }, known_portals: portals, way_on: {},
        entity: { position: at, onGround: true }, registry: { foodsByName: { cooked_beef: { foodPoints: 8 } }, blocksByName: { nether_portal: { id: 9 } }, blocksArray: [] },
        inventory: { items: () => bag, slots: [] }, blockAt: (p) => blocks(p.floored()), findBlocks: () => [], modes: { pause() {}, unpause() {}, isOn: () => false },
        nearestEntity: () => null, pathfinder: { setGoal() {} }, clearControlStates() {} });
    return bot;
}
const FULL = { flint_and_steel: 1, diamond_pickaxe: 1, netherrack: 128, cooked_beef: 8 };

test('what is missing for the way is named, and nothing is when all is there', () => {
    assert.equal(lackingForWay(carrier({ items: FULL })), null);
    const { flint_and_steel, ...no_light } = FULL;
    assert.equal(flint_and_steel, 1);
    assert.match(lackingForWay(carrier({ items: no_light })), /nothing to light/);
    assert.equal(lackingForWay(carrier({ items: { ...no_light, flint: 1, iron_ingot: 1 } })), null);
    assert.match(lackingForWay(carrier({ items: { ...FULL, netherrack: 60 } })), /only 60 blocks of 128/);
    const worn = carrier({ items: FULL });
    worn.inventory.items().find(i => i.name === 'diamond_pickaxe').durabilityUsed = 1550;
    assert.match(lackingForWay(worn), /no diamond pickaxe with 15 uses/);
    assert.doesNotMatch(lackingForWay(worn, false) ?? '', /diamond/);
});

test('the frame is not touched while something is missing or an enemy is near', async () => {
    const dug = [];
    const bot = carrier({ items: { ...FULL, cooked_beef: 1 } });
    bot.stronghold = { x: 1604, z: 804 };
    bot.dig = (b) => { dug.push(b.name); return Promise.resolve(); };
    assert.equal(await strongholdThroughNether(bot, 20), false);
    assert.match(bot.output, /The portal is left as it is: only 1 meals of 2/);
    const met = carrier({ items: FULL });
    met.stronghold = bot.stronghold;
    met.nearestEntity = (fits) => [{ name: 'skeleton', type: 'hostile', position: new Vec3(3, 1, 5), metadata: [] }].find(fits) ?? null;
    met.dig = bot.dig;
    assert.equal(await strongholdThroughNether(met, 20), false);
    assert.match(met.output, /left as it is/);
    assert.deepEqual(dug, []);
});

test('too few pearls are said before the way home, and a near stronghold is walked to', async () => {
    const poor = carrier({ items: { ...FULL, ender_pearl: 9, blaze_rod: 7 }, portals: { the_nether: gate } });
    assert.equal(await strongholdThroughNether(poor, 20), false);
    assert.match(poor.output, /makes 9 eyes of ender/);
    const near = carrier({ dimension: 'overworld', items: FULL, portals: { overworld: gate }, blocks: (p) => block(p.y <= 0 ? 'stone' : 'air', p) });
    near.stronghold = { x: OVER_LAND - 50, z: 0 };
    assert.equal(await strongholdThroughNether(near, 20), false);
    assert.match(near.output, /quicker than the Nether/);
    const lost = carrier({ dimension: 'overworld', items: FULL, blocks: (p) => block(p.y <= 0 ? 'stone' : 'air', p) });
    lost.stronghold = { x: OVER_LAND + 100, z: 4 };
    assert.equal(await strongholdThroughNether(lost, 20), false);
    assert.match(lost.output, /No portal known here.*Over land it is/);
    // out by its own portal there is no stop: it goes there itself
    const out = carrier({ dimension: 'overworld', items: FULL, portals: { overworld: gate }, blocks: (p) => block(p.y <= 0 ? 'stone' : 'air', p) });
    out.way_on = { here: true };
    out.stronghold = { x: 12, z: 0 };
    assert.equal(await strongholdThroughNether(out, 20), true);
    assert.match(out.output, /On foot from here.*At the stronghold after 0 s on foot\..*Still missing for the End: a bow.*openEndPortal: it asks for no bow/s);
});

test('no eyes are thrown from under rock, also when the sea is over it, and a tree or a hut is no rock', async () => {
    const under = (name, thick) => (p) => block(p.y <= 0 ? 'stone' : p.y > 6 && p.y <= 6 + thick ? name : 'air', p);
    const at = (blocks) => carrier({ dimension: 'overworld', items: { ...FULL, ender_eye: 14 }, blocks });
    assert.equal(underRock(at(under('stone', 40))), true);
    assert.equal(underRock(at(under('stone', 3))), false, 'an overhang');
    assert.equal(underRock(at(under('oak_leaves', 12))), false);
    assert.equal(underRock(at(under('oak_log', 12))), false);
    const sea = at((p) => block(p.y <= 0 || (p.y > 6 && p.y <= 30) ? 'stone' : p.y > 30 && p.y <= 70 ? 'water' : 'air', p));
    sea.activateItem = () => assert.fail('an eye was thrown');
    assert.equal(await strongholdThroughNether(sea, 20), false);
    assert.match(sea.output, /a cave with water over it: no place within 24 blocks where it is 30 deep or less with no magma under it, and no dry land within 60 blocks/);
    assert.equal(dryAbove(sea), null);
    assert.equal(dryAbove(at(under('stone', 40))).y, 47);
    const shore = dryAbove(at((p) => block(p.y <= 0 || (p.y > 6 && p.y <= (p.x > 12 ? 42 : 30)) ? 'stone' : p.y > 30 && p.y <= 40 ? 'water' : 'air', p)));
    assert.ok(shore.x > 12 && shore.y === 43, `${shore}`);
    settings.sight = 'honest'; // what the light tells, as nobody sees how thick a roof is
    try {
        const lit = (light) => { const bot = at(under('stone', 3)); const { blockAt } = bot; bot.blockAt = (p) => ({ ...blockAt(p), skyLight: light }); return bot; };
        assert.equal(underRock(lit(0)), true);
        assert.equal(underRock(lit(9)), false);
        assert.equal(underRock(at(under('oak_leaves', 12))), false);
    } finally { settings.sight = 'xray'; }
});

test('from a cave under the sea it comes up where the floor is level and the water not deep', () => {
    // the floor of the sea at y 30, and from x 10 on at y 38; the top of the water at y 62 or as told
    const sea = (top, more = () => null) => carrier({ dimension: 'overworld', items: FULL, blocks: (p) => {
        const floor = p.x >= 10 ? 38 : 30;
        return block(more(p, floor) ?? (p.y <= 0 || p.y > 6 && p.y <= floor ? 'stone' : p.y > floor && p.y <= top ? 'water' : 'air'), p);
    } });
    const shelf = seaFloorAbove(sea(62));
    assert.deepEqual([shelf.floor, shelf.water], [38, 24], 'not through 32 blocks of water');
    assert.ok(shelf.x > 10, 'and not at the edge, where the shaft would be open to the side');
    assert.deepEqual(seaFloorAbove(sea(36)).floor, 30, 'beside the land');
    assert.equal(seaFloorAbove(sea(90)), null, 'too deep everywhere');
    assert.equal(seaFloorAbove(sea(62, (p) => p.y === 62 ? 'ice' : null)), null, 'ice over it');
    assert.equal(seaFloorAbove(sea(20)), null, 'that is land');
    const weeds = seaFloorAbove(sea(62, (p, floor) => p.y === floor + 1 ? 'seagrass' : null));
    assert.deepEqual([weeds.floor, weeds.water], [38, 24], 'weeds are water');
});

test('how many blocks are short: what is missing on the way seen, or a share of what is out of sight', () => {
    assert.equal(shortBy({ missing: 0, placed: 40, back: 100, whole: true, unseen: 0 }, 128), 0);
    assert.equal(shortBy({ missing: 30, placed: 400, back: 100, whole: true, unseen: 0 }, 128), 30);
    assert.ok(shortBy({ missing: 0, placed: 100, back: 0, whole: false, unseen: 200 }, 128) > 100);
});

test('the last stop at home says what the tunnel takes of blocks and pickaxes, and what lets it make its own', () => {
    assert.match(blocksForWay(carrier({ items: FULL })), /you have 128\. 192 are enough for about 3 in 4 such tunnels.*: take 64 more if they are at hand\./);
    assert.match(blocksForWay(carrier({ items: { ...FULL, cobblestone: 64 } })), /you have 192\..*more hardly helps/);
    const spot = { x: 201, z: 0 }, portals = { the_nether: new Vec3(1, 70, 0) };
    assert.match(picksForWay(carrier({ items: FULL, portals }), spot, 1600), /about 200 steps and takes about 400 uses of pickaxes, and the stronghold about 300 more; yours have 1561\. With a crafting table/);
    const worn = carrier({ items: FULL, portals });
    worn.inventory.items().find(i => i.name === 'diamond_pickaxe').durabilityUsed = 1461;
    assert.match(picksForWay(worn, spot, 1600), /yours have 100\. Too few: with a crafting table, 10 sticks and 15 cobblestone in the bag it makes 5 stone ones on the way/);
});

test('a frame that was begun and the stronghold are known again after a restart, and the portal is forgotten once it is gone', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'way-')), file = path.join(dir, 'portals.json');
    try {
        const bot = Object.assign(new EventEmitter(), { game: { dimension: 'the_nether' } });
        watchPortals(bot, file);
        bot.known_portals = { the_nether: gate, overworld: new Vec3(8, 70, 0) };
        noteWay(bot, { stronghold: { x: 1604, z: 804 }, frame: framePieces(world(), gate) });
        const again = Object.assign(new EventEmitter(), { game: { dimension: 'the_nether' } });
        watchPortals(again, file, true);
        assert.deepEqual(again.way_on.stronghold, { x: 1604, z: 804 });
        assert.ok(again.way_on.frame.pieces[0].p.equals(framePieces(world(), gate).pieces[0].p));
        assert.ok(again.way_on.frame.pieces.some(o => o.via) && again.way_on.frame.pieces.every(o => (o.via ?? []).every(q => q instanceof Vec3)), 'the way down to a corner');
        assert.ok(again.known_portals.the_nether.equals(gate) && !again.known_portals.way);
        noteWay(again, { frame: null, gone: true });
        const last = Object.assign(new EventEmitter(), { game: { dimension: 'the_nether' } });
        watchPortals(last, file, true);
        assert.equal(last.known_portals.the_nether, undefined);
        assert.ok(last.known_portals.overworld && last.way_on.frame === null && last.way_on.stronghold.x === 1604);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the frame waits for blocks: what is missing, a guess for what is out of sight, and no way at all', () => {
    const seen = { missing: 0, placed: 100, back: 80, steps: 60, whole: true, unseen: 0 };
    assert.equal(blocksShort(seen, 170), null);
    assert.match(blocksShort({ ...seen, missing: 40 }, 30), /about 40 blocks more than you have\. Dig/);
    // 200 steps out of sight are reckoned at 152: 170 + 80 - 100 - 12 = 138 are left over for them
    assert.match(blocksShort({ ...seen, whole: false, unseen: 200 }, 170), /about 14 blocks more.*200 steps of it out of sight and guessed/);
    assert.equal(blocksShort({ ...seen, whole: false, unseen: 200 }, 190), null);
    assert.match(blocksShort({ missing: 0, placed: 0, back: 0, steps: 0, whole: false, unseen: 270 }, 500), /no way for a tunnel was found/);
});

/** A bot that walks, digs and places in a world of its own, and picks up what lies where a player's body reaches: 1 to the sides, half a block up and down. */
function mason(lost, first = world(), carried = 0) {
    const changed = new Map(), key = (p) => `${p.x},${p.y},${p.z}`, keys = {}, told = { mined: [], lowest: 99 };
    const bot = carrier({ at: new Vec3(1.5, 1, 1.5), items: { ...FULL, netherrack: 128, ...(carried ? { obsidian: carried } : {}) } }), bag = bot.inventory.items();
    const blockAt = (p) => { const q = p.floored(), name = changed.get(key(q)); return name ? block(name, q) : first(q); };
    const solid = (p) => blockAt(p).boundingBox === 'block', drops = [];
    let look = new Vec3(0, 0, 0);
    Object.assign(bot, {
        blockAt, findBlocks: () => [gate, new Vec3(2, 1, 0)].filter(p => blockAt(p).name === 'nether_portal'), heldItem: null, quickBarSlot: 0,
        equip: async (item) => { bot.heldItem = item; }, tool: { equipForBlock: async () => { bot.heldItem = bag.find(i => /pickaxe/.test(i.name)); } },
        digTime: () => 10, stopDigging() {}, lookAt: async (p) => { look = p; }, look: async () => {},
        setControlState: (name, on) => { keys[name] = on; }, clearControlStates: () => { for (const k in keys) keys[k] = false; },
        dig: async ({ name, position: p }) => {
            assert.ok(p.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position.offset(0, 1.62, 0)) < 5, `dug out of reach: ${p}`);
            changed.set(key(p), 'air');
            if (name !== 'obsidian') return;
            told.mined.push(key(p));
            for (let x = 1; x <= 2; x++) for (let y = 1; y <= 3; y++) if (first(new Vec3(x, y, 0)).name === 'nether_portal' && !changed.has(`${x},${y},0`)) changed.set(`${x},${y},0`, 'air');
            if (told.mined.length > 1 && lost-- > 0) return; // fallen where nobody gets at it
            drops.push(p.offset(0.5, 0, 0.5));
        },
        _placeBlockWithOptions: async (against, face) => {
            const p = against.position.plus(face), me = bot.entity.position;
            assert.ok(!solid(p));
            if (Math.abs(p.x + 0.5 - me.x) < 0.8 && Math.abs(p.z + 0.5 - me.z) < 0.8 && p.y + 1 > me.y && p.y < me.y + 1.8) throw new Error('the body is in the way');
            changed.set(key(p), bot.heldItem.name);
            bot.heldItem.count--;
        },
    });
    const ticks = setInterval(() => {
        const me = bot.entity.position, flat = new Vec3(look.x - me.x, 0, look.z - me.z), far = flat.norm();
        if (keys.forward && far > 0.01) {
            const to = me.plus(flat.scaled(Math.min(0.15, far) / far)), rise = solid(to) && keys.jump ? 1 : 0;
            if (!solid(to.offset(0, rise + 0.1, 0)) && !solid(to.offset(0, rise + 1.1, 0))) bot.entity.position = to.offset(0, rise, 0);
        }
        while (!solid(bot.entity.position.offset(0, -0.5, 0)) && bot.entity.position.y > -9) bot.entity.position.y -= 1;
        told.lowest = Math.min(told.lowest, bot.entity.position.y);
        for (const d of drops) {
            while (!solid(d.offset(0, -0.5, 0)) && d.y > -9) d.y -= 1;
            const by = d.minus(bot.entity.position);
            if (Math.abs(by.x) > 1.4 || Math.abs(by.z) > 1.4 || by.y > 2.3 || by.y < -0.75) continue;
            drops.splice(drops.indexOf(d), 1);
            const stack = bag.find(i => i.name === 'obsidian');
            if (stack) stack.count++; else bag.push({ name: 'obsidian', count: 1, type: 2 });
            break;
        }
    }, 25);
    return { bot, told, have: () => bag.find(i => i.name === 'obsidian')?.count ?? 0, stop: () => clearInterval(ticks) };
}

test('ten obsidian are in the bag before the room is left, with three of the frame lost too', { timeout: 60000 }, async () => {
    const none = mason(0);
    try {
        assert.equal(await takeFrame(none.bot), true, none.bot.output);
        assert.equal(none.told.mined.length, 10, 'no more is mined than needed');
    } finally { none.stop(); }
    const { bot, told, have, stop } = mason(3);
    try {
        assert.equal(await takeFrame(bot), true, bot.output);
        assert.equal(have(), 10);
        assert.equal(told.mined.length, 13);
        assert.ok(told.mined.includes('0,0,0') && !told.mined.includes('3,0,0'), 'a corner at the floor made up for the last one, and the other was left');
        assert.equal(told.lowest, 0, 'it went down for what the corner dropped');
        assert.ok(bot.entity.position.y >= 1);
    } finally { stop(); }
});

test('with too much of the frame lost it says first how many are missing, and the ways out', { timeout: 60000 }, async () => {
    const { bot, have, stop } = mason(6);
    try {
        assert.equal(await takeFrame(bot), false);
        assert.equal(have(), 8);
        assert.match(bot.output, /2 of 10 obsidian are MISSING, with nothing left of its frame\. Other ways out of the Nether.*another portal.*barter/);
    } finally { stop(); }
});

// a portal as the bot builds it: ten obsidian, three corners of cobblestone, and nothing in the fourth
const OWN = { '0,0,0': 'cobblestone', '3,0,0': 'cobblestone', '0,4,0': 'cobblestone', '3,4,0': 'air' };

test('right after the way in the frame is taken when nothing speaks against it, and the job goes on in any case', async () => {
    const make = ({ lit = true, ...more } = {}) => Object.assign(carrier({ items: FULL, ...more }), { findBlocks: () => lit ? [gate] : [] });
    assert.equal(frameLater(make()), null);
    const { diamond_pickaxe, ...no_pick } = FULL, { flint_and_steel, ...no_light } = FULL;
    assert.ok(diamond_pickaxe && flint_and_steel);
    // not in question: nothing is said of it
    for (const more of [{ dimension: 'overworld' }, { items: no_pick }, { items: { ...FULL, obsidian: 10 } }, { lit: false }]) assert.equal(frameLater(make(more)), '', JSON.stringify(more));
    for (const [more, why] of [[{ items: no_light }, /nothing to light/], [{ items: { ...FULL, netherrack: 40 } }, /only 40 blocks/], [{ health: 11 }, /11 health/],
        [{ blocks: world({ '0,1,0': 'netherrack', '0,2,0': 'netherrack', '3,1,0': 'netherrack', '3,2,0': 'netherrack', '1,5,0': 'lava' }) }, /fewer than ten/]]) assert.match(frameLater(make(more)), why);
    const bot = make();
    let taken = 0;
    const take = (gets) => async (b) => { taken++; if (gets) b.inventory.items().push({ name: 'obsidian', count: 10 }); return gets; };
    assert.equal(await frameFirst(bot, take(false)), false);
    assert.equal(await frameFirst(bot, take(false)), false);
    assert.equal(await frameFirst(bot, take(false)), false);
    assert.equal(taken, 2, 'twice at the most');
    assert.match(bot.output, /left for later: it was tried before/);
    const good = make();
    assert.equal(await frameFirst(good, take(true)), true);
    assert.match(good.output, /your way home from now on/);
    assert.equal(frameLater(good), '');
    // what was left of a frame before a death is forgotten beside the new one
    const back = make();
    back.way_on = { frame: { inside: [new Vec3(200, 40, 0)], pieces: [] } };
    await frameFirst(back, take(true));
    assert.equal(back.way_on.frame, null);
});

test('cut off at seven of ten: the rest is taken however often it was tried, and nether job "portal" does it too', async () => {
    const out = (p) => { const b = world()(p); return b.name === 'nether_portal' ? block('air', p) : b; }; // the portal is out, and most of the frame stands
    const make = (more = {}) => {
        const bot = Object.assign(carrier({ items: { ...FULL, obsidian: 7 }, blocks: out, portals: { the_nether: gate }, ...more }), { frame_tries: 3 });
        bot.way_on = { frame: framePieces(world(), gate) };
        return bot;
    };
    assert.equal(frameLater(make()), null, 'three tries are no reason to leave it');
    assert.equal(frameLater(make({ health: 9 })), null);
    const off = make({ at: new Vec3(40.5, 1, 40.5) });
    assert.match(frameLater(off), /only 7 of 10 .*NO WAY HOME yet.* at .*nether job "portal"/);
    const go = async (bot, gets) => {
        const did = [], does = (name, res = true) => async () => { did.push(name); return res; };
        const res = await wayOut(bot, { build: does('build'), enter: does('enter'), back: does('back'), take: async (b) => {
            did.push('take');
            b.inventory.items().find(i => i.name === 'obsidian').count = gets;
            if (gets >= 10) noteWay(b, { frame: null, gone: true });
            return gets >= 10;
        } });
        return [did.join(), res];
    };
    assert.deepEqual(await go(make(), 10), ['take,build,enter', true]);
    assert.deepEqual(await go(off, 10), ['take,build,enter', true], 'from further off as well');
    assert.deepEqual(await go(make(), 8), ['take', false], 'and once more with the next call');
    // back after a death by a new portal, near the old frame or far from it: home is by that one, which stays known, whatever is in the bag
    for (const known of [new Vec3(9, 1, 0), new Vec3(300, 40, 0)]) for (const items of [{ ...FULL, obsidian: 7 }, { ...FULL, obsidian: 10 }, { flint_and_steel: 1 }]) {
        const anew = make({ items, portals: { the_nether: known } });
        assert.equal(frameLater(anew), '');
        assert.deepEqual(await go(anew, 10), ['back', true]);
        assert.equal(anew.known_portals.the_nether, known);
        assert.doesNotMatch(anew.output, /NO WAY HOME/);
    }
    const beside = Object.assign(make({ portals: { the_nether: new Vec3(9, 1, 0) } }), { findBlocks: () => [new Vec3(9, 1, 0)] });
    await frameFirst(beside, async () => false);
    assert.equal(beside.way_on.frame, null, 'the old one is forgotten beside the new one, however near');
    // without the pickaxe nothing is tried, and it is said
    const { diamond_pickaxe, ...no_pick } = FULL, bare = make({ items: { ...no_pick, obsidian: 7 } });
    assert.equal(diamond_pickaxe, 1);
    assert.deepEqual(await go(bare, 10), ['', false]);
    assert.match(bare.output, /NO WAY HOME yet.*7 of 10 obsidian, and no diamond pickaxe/);
    // cut off just after the tenth: it is not gone back to
    const ten = make({ items: { ...FULL, obsidian: 10 } });
    assert.deepEqual(await go(ten, 10), ['build,enter', true]);
    assert.equal(ten.way_on.frame, null);
});

test('home by the portal that stands, or by one built of what is in the bag', async () => {
    const went = async (more, { lit = false } = {}) => {
        const did = [], bot = Object.assign(carrier({ items: FULL, ...more }), { findBlocks: () => lit ? [gate] : [] });
        const does = (name) => async () => { did.push(name); return true; };
        await wayOut(bot, { build: does('build'), enter: does('enter'), back: does('back') });
        return did.join();
    };
    const ten = { ...FULL, obsidian: 10 };
    assert.equal(await went({ items: ten }), 'build,enter');
    assert.equal(await went({}), 'back');
    assert.equal(await went({ items: ten }, { lit: true }), 'back');
    assert.equal(await went({ items: ten, portals: { the_nether: gate } }), 'back');
    assert.equal(await went({ items: ten, dimension: 'overworld' }), 'back');
});

test('the frame of its own portal gives ten with two in the bag, one or two of it lost as well', { timeout: 60000 }, async () => {
    assert.equal(framePieces(world(OWN), gate).pieces.length, 10);
    for (const [lost, mined] of [[0, 8], [2, 10]]) {
        const { bot, told, have, stop } = mason(lost, world(OWN), 2);
        try {
            assert.equal(await takeFrame(bot), true, bot.output);
            assert.equal(have(), 10);
            assert.equal(told.mined.length, mined);
        } finally { stop(); }
    }
    // nine at the most: the only way out is left alone
    const poor = mason(0, world({ ...OWN, '0,2,0': 'cobblestone' }));
    try {
        assert.equal(await takeFrame(poor.bot), false);
        assert.deepEqual(poor.told.mined, []);
        assert.match(poor.bot.output, /The portal is left as it is/);
    } finally { poor.stop(); }
});

test('a portal is built where it stands when the old one is far, nearer when the way there is through rock, and only with ten obsidian', () => {
    const open = (p) => block(p.y <= 0 ? 'netherrack' : 'air', p), rock = (p) => block('netherrack', p);
    const bot = (items = {}, blocks = open) => carrier({ at: new Vec3(0.5, 1, 0.5), items: { ...FULL, obsidian: 12, ...items }, blocks });
    const at = (x) => new Vec3(x, 1, 0);
    assert.match(buildsHere(bot(), at(BUILD_HERE.open + 5)), /105 blocks away, and you carry 12 obsidian/);
    assert.equal(buildsHere(bot(), at(BUILD_HERE.open - 5)), null);
    assert.match(buildsHere(bot({}, rock), at(BUILD_HERE.closed + 5)), /most of the way through rock/);
    assert.equal(buildsHere(bot({}, rock), at(BUILD_HERE.closed - 5)), null);
    assert.equal(buildsHere(bot({ obsidian: 9 }), at(600)), null, 'today\'s way without the obsidian');
    const { flint_and_steel, ...unlit } = FULL;
    assert.ok(flint_and_steel);
    assert.equal(buildsHere(carrier({ at: new Vec3(0.5, 1, 0.5), items: { ...unlit, obsidian: 12 }, blocks: open }), at(600)), null);
    const worn = bot();
    worn.inventory.items().find(i => i.name === 'diamond_pickaxe').durabilityUsed = 1550;
    assert.equal(buildsHere(worn, at(600)), null, 'its frame could not be taken apart again');
    assert.match(buildsHere(bot(), null), /no portal is known here/);
    assert.equal(buildsHere(bot({ obsidian: 0 }), null), null);
    // one that was begun is finished, whatever is left in the bag
    const begun = bot({ obsidian: 3 });
    begun.portal_build = { dimension: 'the_nether', stand: new Vec3(4, 1, 0) };
    assert.match(buildsHere(begun, at(600)), /begun here/);
    // over a sea of lava there is no ground, and what is not loaded says nothing
    assert.equal(mostlyClosed((p) => block(p.y <= 0 ? 'lava' : 'air', p), at(0), at(300)), true);
    assert.equal(mostlyClosed((p) => p.x > 10 ? null : rock(p), at(0), at(300)), false);
});

test('out by its own portal it goes straight back in: what is missing for the End is said, and only what the way takes keeps it outside', () => {
    const land = (p) => block(p.y <= 0 ? 'stone' : 'air', p);
    const thrown = (items) => {
        const bot = carrier({ dimension: 'overworld', items: { ...FULL, obsidian: 2, ...items }, portals: { overworld: gate }, blocks: land });
        bot.way_on = { here: true };
        return bot;
    };

    const bare = strongholdOutside(thrown({}));
    assert.equal(bare.go, true);
    assert.match(bare.say, /straight back in.*Still missing for the End.*a bow.*28 more arrows.*a bed.*after the portal room is found/s);
    assert.doesNotMatch(bare.say, /pickaxe|blocks to build/, 'the Nether has those too');
    const full = strongholdOutside(thrown({ bow: 1, arrow: 28, white_bed: 1 }));
    assert.equal(full.go, true, full.say);
    assert.match(full.say, /straight back in/);
    const poor = strongholdOutside(thrown({ cobblestone: 3, netherrack: 0 }));
    assert.equal(poor.go, false, poor.say);
    assert.match(poor.say, /Not back in yet\. For the way: only 3 blocks/);
});

test('(r4) the tunnel on the long way is closed only while something that strikes is after the bot', async () => {
    const { afterIt } = await import('../../src/agent/library/stronghold_way.js');
    const seen = (reach, at_arm = []) => afterIt({}, (bot, range) => { assert.equal(range, 12); return { reach, at_arm }; });
    assert.equal(seen([]), false, 'open through rock and over open ground');
    assert.equal(seen([{ name: 'ghast' }]), false, 'a ghast is no reason');
    assert.equal(seen([{ name: 'wither_skeleton' }]), true);
    assert.equal(seen([], [{ name: 'piglin' }]), true);
    assert.equal(afterIt({}, () => { throw new Error('no world'); }), false);
});
