// Behind the shield (src/agent/library/escape.js: holdOff, burrow, lastResort): with somebody there who strikes, no block is dug
// while his blow is due and the shield is down. On a made-up world with mobs that strike once a second, for 6.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import Vec3 from 'vec3';
import { burrow, canBurrow, holdOff, lastResort, lastResortReason, watchLosses } from '../../src/agent/library/escape.js';

const registry = createRequire(import.meta.url)('minecraft-data')('1.21.6');
const key = (p) => [p.x, p.y, p.z].map(Math.floor).join();
const item = (name, count = 1) => ({ name, count, type: registry.itemsByName[name].id });
const enderman = (id, x, z, angry = true) => ({ id, name: 'enderman', type: 'hostile', position: new Vec3(x, 0, z), height: 2.9, width: 0.6, isValid: true, metadata: { 17: angry }, left: 7 });

/** On open netherrack with a sword, a shield on the arm and stone. Whoever is within 2 blocks strikes once a second. */
function makeBot({ dimension = 'the_nether', mobs = [], shield = true, spare = 0, health = 20, solid = [] } = {}) {
    const bot = new EventEmitter(), dug = new Set(), put = new Set(solid.map(p => p.join()));
    const items = [item('iron_sword'), item('cobblestone', 24), ...Array.from({ length: spare }, () => item('shield'))];
    const strikes = [];
    Object.assign(bot, {
        health, food: 17, registry, game: { gameMode: 'survival', dimension }, interrupt_code: false, output: '', heldItem: null, dug, put, through: 0, blocked: 0, order: [], open_digs: 0, hits: 0,
        entity: { id: 0, position: new Vec3(0.5, 0, 0.5), height: 1.8, yaw: 0, pitch: 0, onGround: true, effects: {}, metadata: [0] }, entities: Object.fromEntries(mobs.map(m => [m.id, m])),
        blockAt: (p) => {
            const at = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), on = put.has(key(at)) || (at.y < 0 && !dug.has(key(at)));
            return { name: on ? 'netherrack' : 'air', position: at, boundingBox: on ? 'block' : 'empty', diggable: true };
        },
        inventory: { items: () => items.filter(i => i.count > 0), slots: shield ? { 45: item('shield') } : {} }, pathfinder: { setGoal() {} }, clearControlStates() {}, setControlState() {},
        equip: async (stack, where) => { if (where === 'off-hand') { bot.inventory.slots[45] = stack; items.splice(items.indexOf(stack), 1); } else bot.heldItem = stack; },
        look: async (yaw, pitch) => { Object.assign(bot.entity, { yaw, pitch }); },
        lookAt: async (at) => { const d = at.minus(bot.entity.position.offset(0, 1.62, 0)); Object.assign(bot.entity, { yaw: Math.atan2(-d.x, -d.z), pitch: Math.atan2(d.y, Math.hypot(d.x, d.z)) }); },
        activateItem: (off) => { if (off && bot.inventory.slots[45]) { bot.up_since ??= Date.now(); bot.usingHeldItem = true; bot.entity.metadata[8] = 3; } }, deactivateItem: () => { bot.up_since = null; bot.usingHeldItem = false; bot.entity.metadata[8] = 0; },
        up_since: null,
        dig: async (block) => { if (Object.values(bot.entities).some(e => e.metadata[17])) bot.open_digs++; await new Promise(resolve => setTimeout(resolve, 300)); dug.add(key(block.position)); bot.entity.position.y = Math.min(bot.entity.position.y, block.position.y); },
        placeBlock: async (block, face) => { put.add(key(block.position.plus(face))); bot.heldItem.count--; },
        attack: (mob) => { bot.hits++; bot.order.push(mob.id); if (--mob.left <= 0) { mob.isValid = false; delete bot.entities[mob.id]; } },
    });
    watchLosses(bot);
    for (const mob of mobs) strikes.push(setTimeout(() => strikes.push(setInterval(() => {
        const e = bot.entities[mob.id], d = mob.position.minus(bot.entity.position);
        if (!e || !mob.metadata[17] || Math.hypot(d.x, d.z) > 2 || !(bot.health > 0)) return;
        bot.emit('entitySwingArm', mob);
        const off = Math.cos(bot.entity.yaw - Math.atan2(-d.x, -d.z));
        if (bot.up_since && Date.now() - bot.up_since >= 250 && off > 0) { bot.blocked++; return; }
        bot.through++; bot.health -= 6; bot.emit('health');
    }, 1000)), mob.id * 250));
    bot.over = () => strikes.forEach(t => { clearTimeout(t); clearInterval(t); });
    return bot;
}
const play = async (bot, run) => { try { return await run(); } finally { bot.over(); } };

test('with an angry enderman at it the burrow is not begun: it stands behind the shield, hits back, and digs when he is dead', async () => {
    const bot = makeBot({ mobs: [enderman(1, 1.6, 0.5)] });
    assert.equal(await play(bot, () => burrow(bot)), true);
    assert.deepEqual([bot.open_digs, bot.hits, Object.keys(bot.entities).length], [0, 7, 0]);
    assert.ok(bot.through <= 1 && bot.blocked >= 4, `${bot.through} through, ${bot.blocked} blocked`);
});

test('two at once: the shield covers both, and neither gets through more than at the start', async () => {
    const bot = makeBot({ mobs: [enderman(1, 1.6, 0.5), enderman(2, 1.2, 1.4)] });
    assert.equal(await play(bot, () => holdOff(bot, { max_ms: 30000 })), 'clear');
    assert.ok(bot.through <= 2 && bot.health > 0, `${bot.through} through, ${bot.blocked} blocked`);
    assert.equal(new Set(bot.order.slice(0, 7)).size, 1, `one after the other: ${bot.order.join('')}`);
});

test('an angry one that stands further off does not keep it from hitting back', async () => {
    const bot = makeBot({ mobs: [enderman(1, 1.6, 0.5), enderman(2, 9.5, 0.5)] });
    setTimeout(() => { bot.interrupt_code = true; }, 5000);
    await play(bot, () => holdOff(bot));
    assert.ok(bot.hits >= 4, `${bot.hits} hits in 5 s`);
});

test('taking over from one that ends and lets the shield down, it has it up again at once', async () => {
    const bot = makeBot({ mobs: [enderman(1, 1.6, 0.5)] });
    let first = false;
    const one = holdOff(bot, { stopped: () => first });
    await new Promise(resolve => setTimeout(resolve, 1500));
    let over = false;
    const two = holdOff(bot, { stopped: () => over });
    first = true;
    await one;
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.ok(bot.up_since, 'the shield is up');
    over = true;
    await play(bot, () => two);
});

test('at three health the last resort takes no blow while it builds or digs', async () => {
    const bot = makeBot({ health: 9, mobs: [enderman(1, 1.6, 0.5)] });
    bot.activateItem(true); bot.up_since -= 300; // it was up already
    bot.look(-Math.PI / 2, 0);
    const { closed } = await play(bot, () => lastResort(bot, { why: 'test', heal_to: 5 }));
    assert.ok(closed && bot.health > 0);
    assert.equal(bot.open_digs, 0);
});

test('a hunt that digs down does not wait again for angry ones eight blocks off, the last resort does', async () => {
    const far = () => [enderman(1, 8.5, 0.5), enderman(2, 0.5, 8.5)];
    const hunt = makeBot({ mobs: far() }), from = Date.now();
    assert.equal(await play(hunt, () => burrow(hunt)), true);
    assert.ok(Date.now() - from < 3000, `${Date.now() - from} ms`);
    assert.ok(hunt.entity.position.y <= -2.9, 'three deep');
    const last = makeBot({ mobs: far() }), then = Date.now();
    await play(last, () => burrow(last, { within: 12 }));
    assert.ok(Date.now() - then > 4500);
});

test('one place open and time for it before the next blow: closed at once, without a fight to the end', async () => {
    const walls = [[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([x, z]) => [[x, 0, z], [x, 1, z]]).filter(p => p.join() !== '1,1,0').concat([[0, 2, 0]]);
    const bot = makeBot({ solid: walls, mobs: [enderman(1, 2.33, 0.5)] });
    bot.entity.position.x = 0.79; // by the gap, within his arm
    assert.ok(['closed', 'clear'].includes(await play(bot, () => holdOff(bot))));
    assert.ok(bot.put.has('1,1,0') && bot.hits < 7, `${bot.hits} hits`);
});

test('the spare shield goes on when the first is gone, and with none it says so at once', async () => {
    const bot = makeBot({ shield: false, spare: 1, mobs: [enderman(1, 1.6, 0.5)] });
    assert.equal(await play(bot, () => holdOff(bot)), 'clear');
    const bare = makeBot({ shield: false, mobs: [enderman(1, 1.6, 0.5)] });
    assert.equal(await play(bare, () => holdOff(bare)), 'bare');
});

test('a command that sees to its own health is let go on to 4, but not with an angry enderman at it: then to 8', () => {
    const why = (options, health) => { const bot = makeBot(options); bot.over(); bot.health = health + 1; bot.emit('health'); bot.health = health; bot.emit('health'); return lastResortReason(bot, { cared: true }); };
    const at_it = { mobs: [enderman(1, 1.6, 0.5)] };
    assert.match(why(at_it, 8), /health 8/);
    assert.equal(why(at_it, 9), null);
    assert.equal(why({ mobs: [enderman(1, 1.6, 0.5, false)] }, 8), null);
    assert.equal(why({ dimension: 'the_end', ...at_it }, 8), null);
});

test('a calm enderman is nobody, and it ends when it is called off with the shield let down', async () => {
    const calm = makeBot({ mobs: [enderman(1, 1.6, 0.5, false)] });
    assert.equal(await play(calm, () => holdOff(calm)), 'clear');
    const bot = makeBot({ mobs: [enderman(1, 1.6, 0.5)] });
    setTimeout(() => { bot.interrupt_code = true; }, 400);
    assert.equal(await play(bot, () => holdOff(bot)), 'time');
    assert.equal(bot.up_since, null);
    assert.equal(bot.listenerCount('entitySwingArm'), 0);
});

test('in the End nothing of this happens', async () => {
    const bot = makeBot({ dimension: 'the_end', mobs: [enderman(1, 1.6, 0.5)] });
    assert.equal(await play(bot, () => holdOff(bot)), 'clear');
    const down = makeBot({ dimension: 'the_end', mobs: [enderman(1, 1.6, 0.5)] });
    await play(down, () => burrow(down));
    assert.ok(down.open_digs > 0 && down.hits === 0, 'it digs as before');
});

/** The same with water: `at` says where, by a block's place. */
function wetBot(at, options = {}) {
    const bot = makeBot({ dimension: 'overworld', ...options }), dry = bot.blockAt;
    bot.blockAt = (p) => { const block = dry(p); return block.name === 'air' && at(block.position) ? { ...block, name: 'water', getProperties: () => ({ level: at(block.position) === 'source' ? 0 : 1 }) } : block; };
    return bot;
}

test('no hole is dug beside water that would run into it', async () => {
    const pool = (x) => (p) => p.x === x && p.z === 0 && p.y === 0 && 'source';
    assert.equal(canBurrow(wetBot(() => false)), true);
    assert.equal(canBurrow(wetBot(pool(3))), false);
    assert.equal(canBurrow(wetBot(pool(0))), false, 'its own, at its feet');
    assert.equal(canBurrow(wetBot(pool(4))), true);
    assert.equal(canBurrow(wetBot(pool(0), { dimension: 'the_end' })), true, 'the End stays as it was played');
    assert.equal(canBurrow(wetBot((p) => p.y === -3 && p.x === 0 && p.z === 0)), true, 'what is no open place is no water');
});

test('water that runs into the hole while it digs: it lets go of the block and takes its water back', async () => {
    let poured = false, stopped = 0;
    const bot = wetBot((p) => poured && p.x === 0 && p.z === 0 && (p.y === 0 ? 'source' : p.y < 0 && 'flow')), dig = bot.dig;
    const bucket = { name: 'bucket', count: 1, type: registry.itemsByName.bucket.id }, items = bot.inventory.items;
    bot.inventory.items = () => [...items(), bucket];
    bot.dig = async (block) => {
        if (bot.dug.size < 1) return await dig(block);
        setTimeout(() => { poured = true; }, 100); // from here on it would dig until it has drowned
        await new Promise((resolve, reject) => { bot.stopDigging = () => { stopped++; reject(new Error('Digging aborted')); }; });
    };
    bot.activateItem = () => { if (bot.heldItem === bucket) poured = false; };
    const from = Date.now();
    assert.equal(await play(bot, () => burrow(bot)), false);
    assert.deepEqual([poured, stopped, bot.dug.size], [false, 1, 1]);
    assert.ok(Date.now() - from < 3000, `${Date.now() - from} ms`);
});

// ---- (r4, 29 Dec) from the readers of the standing still ----

test('(r4) in the Nether no hole is dug down beside lava or over a drop; and nobody stands behind the shield while a flight runs', async () => {
    const lava = (bot, where) => { const dry = bot.blockAt; bot.blockAt = (p) => { const block = dry(p); return where(block.position) ? { ...block, name: 'lava', boundingBox: 'empty' } : block; }; return bot; };
    assert.equal(canBurrow(makeBot()), true);
    assert.equal(canBurrow(lava(makeBot(), (p) => p.x === 1 && p.y === -2 && p.z === 0)), false, 'lava against the second block down');
    assert.equal(canBurrow(lava(makeBot(), (p) => p.y <= -5)), false, 'a lake under the hole');
    const bot = makeBot({ mobs: [enderman(1, 1.5, 0.5)] });
    bot._fleeing = true;
    assert.equal(await play(bot, () => holdOff(bot, { max_ms: 2000 })), 'time');
    assert.equal(bot.up_since, null, 'the shield was not raised');
});
