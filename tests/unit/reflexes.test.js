import { test } from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { installReflexes, roundClouds } from '../../src/agent/reflexes.js';

const OPEN = new Set(['air', 'water', 'lava']);
const world = (nameAt) => (pos) => {
    const name = nameAt(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
    return { name, position: pos, boundingBox: OPEN.has(name) ? 'empty' : 'block' };
};
const plain = world((x, y) => y < 0 ? 'stone' : 'air');

// as much of a bot as the reflexes look at, and what they do to it
function fakeBot({ late = false, blockAt = plain, shield = false, items = [], digging = false, modes = {} } = {}) {
    const did = { keys: {}, raised: false, yaw: null, placed: [], stopped: 0, raises: 0 };
    const slots = [];
    if (shield) slots[45] = { name: 'shield' };
    const bot = {
        did, slots, health: 20, entities: {}, tick_handlers: { early: [], late: [] },
        entity: { position: new Vec3(0.5, 0, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, pitch: 0, yaw: 0 },
        game: { gameMode: 'survival' }, registry: { blocksByName: { lava: { id: 99 } } },
        modes: { isOn: (name) => modes[name] !== false },
        inventory: { slots, items: () => items },
        pathfinder: {}, targetDigBlock: digging ? {} : null, heldItem: null,
        world: { getBlockType: () => 0, raycast: () => null },
        blockAt, on: () => {},
        activateItem: () => { did.raised = true; did.raises++; bot.usingHeldItem = true; }, deactivateItem: () => { did.raised = false; bot.usingHeldItem = false; },
        consume: async () => {}, equip: async (item) => { bot.heldItem = item; },
        placeBlock: async (block, face) => { did.placed.push(block.position.plus(face)); },
        attack: (entity) => { did.hit = entity; },
        stopDigging: () => { did.stopped++; bot.targetDigBlock = null; },
        look: async (yaw) => { did.yaw = yaw; }, lookAt: async () => {},
        setControlState: (key, on) => { did.keys[key] = on; }, getControlState: (key) => !!did.keys[key],
    };
    // as with a real bot: mineflayer's plugins bring these in after the reflexes are installed
    const { activateItem, deactivateItem, consume } = bot;
    const waiting = [];
    bot.once = (event, fn) => waiting.push(fn);
    if (late) { delete bot.activateItem; delete bot.deactivateItem; delete bot.consume; }
    installReflexes(bot);
    if (late) { Object.assign(bot, { activateItem, deactivateItem, consume }); waiting.forEach(fn => fn()); }
    return bot;
}
const creeper = (x, y, z, fuse = 1) => ({ id: 7, name: 'creeper', height: 1.7, position: new Vec3(x, y, z), metadata: { 16: fuse } });
const tick = (bot, times = 1) => { for (let i = 0; i < times; i++) for (const handler of bot.tick_handlers.late) handler.fn(); };

test('a shield goes up to a creeper with its fuse lit, and the dig goes on', () => {
    const bot = fakeBot({ shield: true, digging: true });
    bot.entities[7] = creeper(3.5, 0, 0.5);
    tick(bot, 3);
    assert.ok(bot.did.raised);
    assert.ok(Math.abs(bot.did.yaw - -Math.PI / 2) < 0.01, `turned to ${bot.did.yaw}`); // toward +x
    assert.equal(bot.did.stopped, 0);
    delete bot.entities[7];
    tick(bot, 12);
    assert.ok(!bot.did.raised, 'the shield stayed up');
});

test('from a creeper right on top of it the bot steps back behind its shield, and then turns to it', () => {
    const bot = fakeBot({ shield: true });
    bot.entities[7] = creeper(0.503, 0, 0.5);
    tick(bot, 1);
    assert.ok(bot.did.raised && bot.did.keys.back);
    bot.entity.position = new Vec3(0.4, 0, 0.5);
    tick(bot, 1);
    assert.ok(!bot.did.keys.back, 'it walks on');
    assert.ok(Math.abs(bot.did.yaw - -Math.PI / 2) < 0.01, `turned to ${bot.did.yaw}`);
});

test('the shield is raised once and stays up, with the plugins coming in after the reflexes', () => {
    const bot = fakeBot({ late: true, shield: true, digging: true });
    bot.entities[7] = creeper(3.5, 0, 0.5);
    tick(bot, 30);
    assert.ok(bot.did.raised);
    assert.equal(bot.did.raises, 1); // it blocks nothing for its first five ticks
});

test('a shield that the server let down, as it does with every placed block, is raised again, whoever had raised it', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1e6 });
    const bot = fakeBot({ shield: true }), pass = (ms) => { for (let i = 0; i < ms; i += 50) { t.mock.timers.tick(50); tick(bot); } };
    bot.entity.metadata = [];
    const server = (up) => { bot.entity.metadata[8] = up ? 3 : 0; };
    bot.entities[5] = { id: 5, name: 'skeleton', kind: 'Hostile mobs', position: new Vec3(10, 0, 0), metadata: [] };
    bot.activateItem(true); // a fight has raised it: this reflex knows of no danger here
    server(true);
    pass(1000);
    assert.equal(bot.did.raises, 1, 'up on the server: nothing is sent');
    server(false); // a block was placed. Nobody told the bot's own flag
    assert.equal(bot.usingHeldItem, true);
    pass(50);
    assert.equal(bot.did.raises, 2, 'at once');
    pass(200);
    assert.equal(bot.did.raises, 2, 'the answer takes a moment');
    pass(100);
    assert.equal(bot.did.raises, 3, 'no answer: again');
    server(true);
    pass(500);
    bot.deactivateItem();
    server(false);
    pass(1000);
    assert.equal(bot.did.raises, 3, 'who lets it down has it down');
    // not for the main hand, not without a shield, and not for one who has died meanwhile
    bot.activateItem(false);
    pass(1000);
    assert.equal(bot.did.raises, 4);
    bot.activateItem(true);
    bot.slots[45] = null;
    pass(1000);
    assert.equal(bot.did.raises, 5);
    bot.slots[45] = { name: 'shield' };
    bot.health = 0;
    pass(50);
    bot.health = 20;
    pass(1000);
    assert.equal(bot.did.raises, 5);
});

test('a shield is not raised again in the End, nor when nobody has been near for three seconds', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1e6 });
    const raised = (dimension, mob) => {
        const bot = fakeBot({ shield: true });
        bot.game.dimension = dimension;
        bot.entity.metadata = [];
        if (mob) bot.entities[5] = { id: 5, metadata: [], ...mob };
        bot.activateItem(true);
        const pass = (ms) => { for (let i = 0; i < ms; i += 50) { t.mock.timers.tick(50); tick(bot); } };
        bot.entity.metadata[8] = 3;
        pass(4000);
        const before = bot.did.raises;
        bot.entity.metadata[8] = 0;
        pass(1000);
        return bot.did.raises - before;
    };
    const skeleton = { name: 'skeleton', kind: 'Hostile mobs', position: new Vec3(10, 0, 0) }, blaze = { name: 'blaze', kind: 'Hostile mobs', position: new Vec3(40, 0, 0) };
    assert.ok(raised('the_nether', skeleton) > 0);
    assert.ok(raised('overworld', skeleton) > 0);
    assert.ok(raised('the_nether', blaze) > 0, 'a blaze shoots from far');
    assert.equal(raised('the_end', skeleton), 0, 'the End');
    assert.equal(raised('the_nether', null), 0, 'nobody near');
    assert.equal(raised('the_nether', { name: 'cow', kind: 'Passive mobs', position: new Vec3(3, 0, 0) }), 0, 'a cow is no danger');
    assert.equal(raised('the_nether', { ...skeleton, position: new Vec3(40, 0, 0) }), 0, 'too far');
});

test('a creeper with no fuse lit, or far off, changes nothing', () => {
    for (const mob of [creeper(3.5, 0, 0.5, -1), creeper(12.5, 0, 0.5)]) {
        const bot = fakeBot({ shield: true });
        bot.entities[7] = mob;
        tick(bot, 3);
        assert.ok(!bot.did.raised);
        const bare = fakeBot({ digging: true });
        bare.entities[7] = mob;
        tick(bare, 3);
        assert.ok(!bare.did.keys.forward && bare.did.stopped === 0);
    }
});

test('without a shield the bot drops its dig and runs from a lit creeper, over ground it can run on', () => {
    // lava along the straight way off
    const bot = fakeBot({ digging: true, blockAt: world((x, y, z) => y < 0 ? 'stone' : (x < -1 && Math.abs(z) < 2 && y === 0 ? 'lava' : 'air')) });
    bot.entities[7] = creeper(3.5, 0, 0.5);
    tick(bot);
    assert.equal(bot.did.stopped, 1);
    assert.ok(bot.did.keys.forward && bot.did.keys.sprint);
    const ahead = { x: -Math.sin(bot.did.yaw), z: -Math.cos(bot.did.yaw) };
    assert.ok(ahead.x < 0.1, 'it ran at the creeper');
    assert.ok(Math.abs(ahead.z) > 0.5, 'it ran at the lava');
    delete bot.entities[7];
    tick(bot);
    assert.ok(!bot.did.keys.forward, 'it runs on after the creeper is gone');
});

test('in a hole it puts a block between itself and the creeper', async () => {
    const hole = world((x, y, z) => (y < 3 && !(x === 0 && z === 0 && y >= 0)) ? 'stone' : 'air');
    const bot = fakeBot({ blockAt: hole, items: [{ name: 'cobblestone', type: 1 }] });
    bot.entities[7] = creeper(1.6, 3, 0.5);
    tick(bot);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(bot.did.placed.length, 1);
    assert.deepEqual({ ...bot.did.placed[0] }, { x: 0, y: 2, z: 0 });
    assert.ok(!bot.did.keys.forward);
});

test('a creeper that stands where the block has to go is hit back first', async () => {
    const hole = world((x, y, z) => (y < 2 && !(x === 0 && z === 0 && y >= 0)) ? 'stone' : 'air');
    const bot = fakeBot({ blockAt: hole, items: [{ name: 'cobblestone', type: 1 }] });
    bot.entities[7] = creeper(1.5, 2, 0.5);
    tick(bot);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(bot.did.hit, bot.entities[7]);
    assert.equal(bot.did.placed.length, 0);
    bot.entities[7].position = new Vec3(2.7, 2, 0.5);
    tick(bot);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual({ ...bot.did.placed[0] }, { x: 1, y: 2, z: 0 });
});

test('it is off with the mode it belongs to', () => {
    const bot = fakeBot({ digging: true, modes: { self_preservation: false } });
    bot.entities[7] = creeper(3.5, 0, 0.5);
    tick(bot, 3);
    assert.ok(!bot.did.keys.forward && bot.did.stopped === 0);
});

test('in lava, or swimming to air, the creeper is left alone: the keys are for getting out', () => {
    for (const shield of [true, false]) for (const where of ['lava', 'water']) {
        const bot = fakeBot({ shield });
        bot.entities[7] = creeper(3.5, 0, 0.5);
        bot.did.keys = { forward: true, jump: true };
        if (where === 'lava') bot.entity.isInLava = true;
        else bot.surfacing = Date.now();
        tick(bot, 3);
        assert.deepEqual(bot.did.keys, { forward: true, jump: true }, `${where}, ${shield ? 'shield' : 'no shield'}`);
        assert.equal(bot.did.yaw, null);
    }
});

test('it does not run on when the mode is switched off in the middle of it', () => {
    const modes = {};
    const bot = fakeBot({ modes });
    bot.entities[7] = creeper(3.5, 0, 0.5);
    tick(bot);
    assert.ok(bot.did.keys.forward);
    modes.self_preservation = false;
    tick(bot);
    assert.ok(!bot.did.keys.forward && !bot.did.keys.sprint);
});

test('the shield is turned to a creeper that is nearly overhead as well', () => {
    // the server goes by the level direction only, however short it is
    const bot = fakeBot({ shield: true });
    bot.entities[7] = creeper(0.6, 3, 0.5);
    tick(bot, 3);
    assert.ok(Math.abs(bot.did.yaw - -Math.PI / 2) < 0.01, `turned to ${bot.did.yaw}`);
});

test('in a bow duel a lit creeper gets the shield, not the archer', () => {
    const bot = fakeBot({ shield: true });
    bot.in_duel = true;
    bot.entities[7] = creeper(3.5, 0, 0.5);
    tick(bot, 3);
    assert.ok(bot.did.raised);
    assert.ok(Math.abs(bot.did.yaw - -Math.PI / 2) < 0.01);
});

test('with water at its back it swims off from a lit creeper', () => {
    // a ledge in a deep lake: the creeper on it, rock on both sides
    const lake = world((x, y, z) => Math.abs(z) > 0 ? 'stone' : x >= 0 ? (y < 0 ? 'stone' : 'air') : y < 0 ? 'water' : 'air');
    const bot = fakeBot({ blockAt: lake });
    bot.entities[7] = creeper(3.5, 0, 0.5);
    tick(bot);
    assert.ok(bot.did.keys.forward);
    assert.ok(Math.abs(bot.did.yaw - Math.PI / 2) < 0.4, `turned to ${bot.did.yaw}`); // toward -x
    bot.entity.position = new Vec3(-2.5, -0.5, 0.5);
    bot.entity.onGround = false;
    bot.entity.isInWater = true;
    tick(bot, 4);
    assert.ok(bot.did.keys.forward && bot.did.keys.jump, 'it sank');
});

test('a cloud is dear ground for a walk, a new one has it planned again, and a walk with costs of its own is left alone', () => {
    let planned = 0;
    const movements = { exclusionAreasStep: [] };
    const cloud = (id, x) => ({ id, name: 'area_effect_cloud', position: new Vec3(x, 0, 0.5), metadata: { 8: 3 } });
    const bot = { entity: { position: new Vec3(0.5, 0, 0.5) }, entities: {}, pathfinder: { movements, goal: {}, setMovements: () => { planned++; } } };
    const look = roundClouds(bot);
    const cost = (x) => movements.exclusionAreasStep.reduce((sum, area) => sum + area({ position: new Vec3(x, 0, 0) }), 0);
    look();
    assert.equal(planned, 0, 'nothing without a cloud');
    bot.entities[1] = cloud(1, 8.5);
    look(); look();
    assert.equal(planned, 1);
    assert.ok(cost(8) > 1 && cost(8) < 100, 'dear, and not closed');
    assert.equal(cost(20), 0);
    bot.entities[2] = cloud(2, 20.5);
    look();
    assert.equal(planned, 2);
    assert.ok(cost(20) > 1);
    assert.equal(movements.exclusionAreasStep.length, 1);
    const own = { exclusionAreasStep: [() => 0] };
    bot.pathfinder.movements = own;
    bot.entities[3] = cloud(3, 12.5);
    look(true);
    assert.equal(planned, 2);
    assert.equal(own.exclusionAreasStep.length, 1);
});

test('in the overworld a creeper that is near brings the shield out of the pack, and up before the fuse is lit', () => {
    const shield = { name: 'shield' };
    const look = (dimension, mob, held = false) => {
        const bot = fakeBot({ items: [shield], shield: held, digging: true });
        bot.game.dimension = dimension; bot.entities[7] = mob; bot.did.equipped = 0;
        bot.equip = async (item, where) => { if (item === shield && where === 'off-hand') { bot.did.equipped++; bot.slots[45] = shield; } };
        for (let i = 0; i < 12; i++) tick(bot);
        return [bot.did.equipped, bot.did.raised, bot.did.stopped];
    };
    assert.deepEqual(look('overworld', creeper(8.5, 0, 0.5, -1)), [1, false, 0], 'near: in the hand');
    assert.deepEqual(look('overworld', creeper(3.5, 0, 0.5, -1)), [1, true, 0], 'close: up, and the dig goes on');
    assert.deepEqual(look('overworld', creeper(0.5, 15, 0.5, -1)), [1, true, 0], 'on its way down the shaft');
    assert.deepEqual(look('overworld', creeper(3.5, 0, 0.5, -1), true), [0, true, 0], 'in the hand already');
    assert.deepEqual(look('overworld', creeper(14.5, 0, 0.5, -1)), [0, false, 0], 'far off');
    for (const dimension of ['the_end', 'the_nether']) assert.deepEqual(look(dimension, creeper(3.5, 0, 0.5, -1)), [0, false, 0], dimension);
});
