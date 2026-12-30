// Skills that said something that was not so, or dug where they should not have: a code review, 25 December.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Vec3 from 'vec3';
import minecraftData from 'minecraft-data';
import { useVersion } from '../../src/utils/mcdata.js';
import * as skills from '../../src/agent/library/skills.js';

useVersion('1.21.6');
const mcData = minecraftData('1.21.6');
for (const method of ['log', 'warn', 'error']) console[method] = () => {};

const OPEN = ['air', 'cave_air', 'water', 'lava', 'fire'];
/** A bot at (0, 10, 0). `world` gives the name of the block at x, y, z. What is dug is air from then on, and the bot falls. */
function makeBot(world, items = []) {
    const changed = new Map(), dug = [];
    const name = (x, y, z) => changed.get(`${x},${y},${z}`) ?? world(x, y, z);
    const bot = Object.assign(new EventEmitter(), {
        output: '', interrupt_code: false, health: 20, food: 20, registry: mcData, entities: {}, players: {}, version: '1.21.6',
        entity: { id: 1, position: new Vec3(0.5, 10, 0.5), yaw: 0, pitch: 0, eyeHeight: 1.62, height: 1.8, onGround: true, velocity: new Vec3(0, 0, 0), metadata: [] },
        game: { gameMode: 'survival', dimension: 'overworld' }, heldItem: null, dug, set: (x, y, z, to) => changed.set(`${x},${y},${z}`, to),
        blockAt: (p) => { const f = p.floored(), n = name(f.x, f.y, f.z); return { name: n, position: f, type: mcData.blocksByName[n]?.id ?? 0, boundingBox: OPEN.includes(n) ? 'empty' : 'block', canHarvest: () => true, shapes: [] }; },
        inventory: { slots: [], items: () => items, findInventoryItem: (wanted) => items.find(item => item.name === wanted) ?? null, emptySlotCount: () => 30 },
        modes: { isOn: () => false, isPaused: () => false, pause() {}, unpause() {} },
        tool: { equipForBlock: async () => {} }, collectBlock: { landFirst: async () => {} },
        equip: async () => {}, lookAt: async () => {}, look: async () => {}, setControlState() {}, clearControlStates() {}, deactivateItem() {},
        pathfinder: { setGoal() {}, setMovements() {}, goal: null }, nearestEntity: () => null, supportFeature: () => true, world: { raycast: () => null },
        dig: async (block) => {
            const { x, y, z } = block.position;
            changed.set(`${x},${y},${z}`, 'air'); dug.push(y);
            while (OPEN.slice(0, 2).includes(name(0, Math.floor(bot.entity.position.y) - 1, 0))) bot.entity.position.y--;
        },
    });
    return bot;
}
const inLava = (bot) => bot.blockAt(bot.entity.position).name === 'lava';

test('digDown does not open a hole over lava that lies one or two blocks of air further down', async () => {
    for (const gap of [0, 1, 2]) {
        // stone at 9 and 8, then `gap` blocks of air, then lava
        const bot = makeBot((x, y) => y >= 10 ? 'air' : y >= 8 ? 'stone' : y >= 8 - gap ? 'cave_air' : 'lava');
        assert.equal(await skills.digDown(bot, 6), false);
        assert.deepEqual(bot.dug, [9], `with ${gap} blocks of air`);
        assert.ok(!inLava(bot));
        assert.match(bot.output, /lava/);
    }
});

test('digDown falls through three blocks of air only when asked to, and onto nothing that hurts', async () => {
    const over = (ground, air = 3) => makeBot((x, y) => y >= 10 ? 'air' : y === 9 ? 'stone' : y >= 9 - air ? 'cave_air' : ground);
    const plain = over('stone');
    assert.equal(await skills.digDown(plain, 3), false);
    assert.deepEqual(plain.dug, []);
    assert.match(plain.output, /reached a drop/);
    const asked = over('grass_block');
    assert.equal(await skills.digDown(asked, 3, { fall: 3 }), true);
    assert.equal(asked.entity.position.y, 6);
    for (const bot of [over('stone', 4), over('magma_block'), over('lava'), over('water')]) {
        assert.equal(await skills.digDown(bot, 3, { fall: 3 }), false);
        assert.deepEqual(bot.dug, []);
    }
});

test('digDown stops before a block that has lava beside it, and goes on through a small cave', async () => {
    const bot = makeBot((x, y) => y >= 10 ? 'air' : y === 7 && x === 1 ? 'lava' : 'stone');
    assert.equal(await skills.digDown(bot, 6), false);
    assert.deepEqual(bot.dug, [9, 8]);
    assert.match(bot.output, /lava at \(1, 7, 0\), beside/);
    const cave = makeBot((x, y) => y >= 10 || y === 7 || y === 6 ? 'cave_air' : 'stone');
    assert.equal(await skills.digDown(cave, 6), true);
    assert.deepEqual(cave.dug, [9, 8, 5, 4]);
});

const table = [{ name: 'crafting_table', count: 1, type: mcData.itemsByName.crafting_table.id }];
test('a block that is there a moment after the server seemed to refuse it was placed', async () => {
    const world = (x, y) => y >= 10 ? 'air' : 'stone';
    const late = makeBot(world, table);
    late.placeBlock = async () => { setTimeout(() => late.set(2, 10, 0, 'crafting_table'), 150); throw new Error('the block is still air'); };
    assert.equal(await skills.placeBlock(late, 'crafting_table', 2, 10, 0), true);
    assert.doesNotMatch(late.output, /Failed/);
    const never = makeBot(world, table);
    never.placeBlock = async () => { throw new Error('the block is still air'); };
    assert.equal(await skills.placeBlock(never, 'crafting_table', 2, 10, 0), false);
    assert.match(never.output, /Failed to place crafting_table/);
});

test('cave air is not built on and is not dug out of the way', async () => {
    const bot = makeBot((x, y) => y >= 9 ? 'cave_air' : 'stone', table);
    bot.set(3, 10, 0, 'stone'); // the only thing beside the place that holds a block
    let on = null;
    bot.placeBlock = async (block) => { on = block; bot.set(2, 10, 0, 'crafting_table'); };
    assert.equal(await skills.placeBlock(bot, 'crafting_table', 2, 10, 0), true);
    assert.equal(on.name, 'stone');
    assert.equal(bot.dug.length, 0);
});

test('a mob that is gone was killed only when it is known to have died', async () => {
    const mob = () => ({ id: 7, name: 'enderman', type: 'hostile', position: new Vec3(3, 10, 0), height: 2.9, metadata: [], isValid: false });
    const bot = makeBot((x, y) => y >= 10 ? 'air' : 'stone');
    assert.equal(await skills.attackEntity(bot, mob()), false);
    assert.match(bot.output, /got away/);
    assert.doesNotMatch(bot.output, /killed/);
    bot.output = '';
    assert.equal(await skills.attackEntity(bot, { ...mob(), died_at: Date.now() }), true);
    assert.match(bot.output, /Successfully killed enderman/);
});

test('getting away from enemies gives self_preservation back, unless it was paused before', async () => {
    for (const was of [false, true]) {
        const bot = makeBot((x, y) => y >= 10 ? 'air' : 'stone');
        let paused = was;
        bot.modes = { ...bot.modes, isPaused: () => paused, pause: () => { paused = true; }, unpause: () => { paused = false; } };
        await skills.avoidEnemies(bot, 16, 1);
        assert.equal(paused, was);
    }
});

test('getting away leaves the part of self_preservation on that saves from drowning, lava and fire', async () => {
    const bot = makeBot((x, y) => y >= 10 ? 'air' : 'stone');
    const said = [];
    bot.modes = { ...bot.modes, pause: (mode) => said.push(`pause ${mode}`), keepVital: () => { said.push('vital'); return () => said.push('whole'); } };
    await skills.avoidEnemies(bot, 16, 1);
    assert.deepEqual(said, ['vital', 'whole']);
});

/** A bot in lava in a tunnel one block wide and two high along x, that walks where it looks while forward is held. */
async function wadeOut(hole) {
    const bot = makeBot((x, y, z) => z === 0 && x >= -1 && x <= 12 && (y === 10 || y === 11) ? (x <= 1 ? 'lava' : 'air') : hole && x === 1 && y === 12 && z === 0 ? 'lava' : 'stone');
    bot.entity.position = new Vec3(1.5, 10, 0.5);
    const keys = {};
    let heading = null, highest = 10;
    bot.setControlState = (key, on) => { keys[key] = on; };
    bot.lookAt = async (at) => { heading = at; };
    const walk = setInterval(() => {
        const at = bot.entity.position, in_lava = bot.blockAt(at).name === 'lava';
        if (keys.jump && in_lava) at.y = Math.min(hole ? 11.2 : 10.2, at.y + 0.2); else at.y = Math.max(10, at.y - 0.2);
        highest = Math.max(highest, at.y);
        if (keys.forward && heading && !(hole && at.y > 10.5)) { // up in the hole there is rock on every side
            const x = at.x + Math.sign(heading.x - at.x) * 0.2;
            if (bot.blockAt(new Vec3(x, at.y, 0.5)).boundingBox !== 'block') at.x = x;
        }
    }, 25);
    try { return { out: await skills.escapeLava(bot), x: bot.entity.position.x, highest }; } finally { clearInterval(walk); }
}

test('out of lava means clear of it: lava runs on for three blocks', async () => {
    const { out, x } = await wadeOut(false);
    assert.equal(out, true);
    assert.ok(x >= 5, `stopped at ${x.toFixed(1)}, with the lava at 1`);
});

test('with a floor under it the bot wades out and does not rise into the hole the lava came from', async () => {
    const { out, highest } = await wadeOut(true);
    assert.equal(out, true);
    assert.ok(highest < 10.5, `rose to ${highest}`);
});

test('hurt at the foot of its own shaft with a zombie on its head the bot fights on, and in the open it gets away', async () => {
    const { combat } = await import('../../src/agent/combat.js');
    for (const [where, shaft] of [['in the shaft', true], ['in the open', false]]) {
        const bot = makeBot((x, y, z) => y < 10 || (shaft && (x !== 0 || z !== 0)) ? 'stone' : 'air', [{ name: 'stone_sword', type: 1, count: 1, slot: 36 }]);
        let blows = 0;
        Object.assign(bot, { nearestEntity: (match) => Object.values(bot.entities).find(match) ?? null, health: 7, lastDamageTime: Date.now(), attack: () => { blows++; }, entities: { 9: { id: 9, name: 'zombie', type: 'hostile', position: new Vec3(0.5, shaft ? 12 : 10, shaft ? 0.5 : 2), height: 1.95, width: 0.6, metadata: [], isValid: true } } });
        bot.pathfinder = { ...bot.pathfinder, isBuilding: () => false, isMoving: () => false, getPathTo: () => ({ status: 'success', path: [] }) };
        bot.modes = { ...bot.modes, round: 1, isOn: (mode) => mode !== 'aggression' };
        Object.assign(combat, { seen_at: [], cornered_until: 0, strike_at: 0, action: '', by: null });
        const agent = { bot, isIdle: () => true, actions: { currentActionLabel: '' } };
        const plan = await combat.work(agent);
        assert.equal(plan?.owner ?? null, shaft ? null : 'self_preservation', where);
        assert.equal(blows, shaft ? 1 : 0, where);
    }
});

test('a line for the bucket leaves out no cell it goes through, not even at a corner', () => {
    const cells = (from, to) => skills.cellsOnLine(new Vec3(...from), new Vec3(...to)).map(cell => `${cell.x},${cell.y},${cell.z}`);
    assert.deepEqual(cells([0.5, 0.5, 0.5], [2.5, 0.5, 0.5]), ['0,0,0', '1,0,0', '2,0,0']);
    assert.deepEqual(cells([0.5, 0.5, 0.5], [-1.5, 0.5, 0.5]), ['0,0,0', '-1,0,0', '-2,0,0']);
    // just beside the edge where two rocks meet: 0.02 blocks of a cell are a cell
    assert.deepEqual(cells([0.5, 0.5, 0.52], [1.5, 0.5, 1.52]), ['0,0,0', '0,0,1', '1,0,1']);
    for (let i = 0; i < 200; i++) {
        const [from, to] = [0, 1].map(() => [0, 1, 2].map(() => Math.random() * 8 - 4)), all = cells(from, to).map(cell => cell.split(',').map(Number));
        for (let n = 1; n < all.length; n++) assert.equal([0, 1, 2].reduce((sum, k) => sum + Math.abs(all[n][k] - all[n - 1][k]), 0), 1, 'from one cell to one that shares a side with it');
        assert.deepEqual(all.at(-1), to.map(Math.floor));
    }
});

test('lava that the body reaches into with its edge counts as a touch, as the server counts it, and what lies beside does not', async () => {
    const bot = makeBot((x, y, z) => y < 10 ? 'stone' : z === 1 && y === 10 ? 'lava' : 'air');
    bot.entity.isInLava = false;
    for (const [z, touches] of [[0.5, false], [0.69, false], [0.71, true], [0.75, true]]) {
        bot.entity.position = new Vec3(0.5, 10, z);
        assert.equal(skills.touchesLava(bot), touches, `at ${z}`);
    }
    bot.entity.position = new Vec3(0.5, 11, 0.75); // on the block beside it, over the stream
    assert.equal(skills.touchesLava(bot), false);
    // a source behind a block, and sources on all four sides of the cell it stands in the middle of: no touch
    const behind = makeBot((x, y, z) => y < 10 || z === 1 ? 'stone' : z === 2 ? 'lava' : 'air');
    behind.entity.position = new Vec3(0.5, 10, 0.7);
    assert.equal(skills.touchesLava(behind), false);
    const amid = makeBot((x, y, z) => y < 10 ? 'stone' : y === 10 && Math.abs(x) + Math.abs(z) === 1 ? 'lava' : 'air');
    assert.equal(skills.touchesLava(amid), false);
    assert.equal(await skills.escapeLava(amid), true);
    assert.deepEqual([amid.entity.position.x, amid.entity.position.z], [0.5, 0.5]);
});
