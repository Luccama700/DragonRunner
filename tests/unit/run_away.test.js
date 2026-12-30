import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { runWay, runReason, runFoes } from '../../src/agent/combat.js';

const solid = (name = 'netherrack') => ({ name, boundingBox: 'block' });
const air = { name: 'air', boundingBox: 'empty' };
const lava = { name: 'lava', boundingBox: 'empty' };
/** A floor at y 63 where floor(x, z) says so (a name, true, or false for nothing down to the lava at 55), air above. */
const world = (floor, seen = () => true) => (p) => {
    if (!seen(p.x, p.z)) return null;
    const f = floor(p.x, p.z);
    if (p.y <= 55) return lava;
    if (p.y === 63 && f) return solid(f === true ? undefined : f);
    if (p.y < 63 && f) return solid();
    return air;
};
const pos = new Vec3(0.5, 64, 0.5);
const heading = (way) => new Vec3(-Math.sin(way.yaw), 0, -Math.cos(way.yaw));

test('on open ground it runs straight away from the mob', () => {
    const way = runWay(world(() => true), pos, [new Vec3(4.5, 64, 0.5)]);
    assert.ok(way && way.gained >= 6);
    assert.ok(heading(way).x < -0.9);
});

test('on a one block bridge over lava there is no way to run', () => {
    assert.equal(runWay(world((x, z) => z === 0), pos, [new Vec3(4.5, 64, 0.5)]), null);
});

test('it does not run to an edge: with the drop behind it, it goes off to the side', () => {
    // ground only for x >= -1: away from the mob is the drop
    const way = runWay(world((x) => x >= -1), pos, [new Vec3(4.5, 64, 0.5)]);
    assert.ok(way);
    assert.ok(Math.abs(heading(way).z) > 0.7);
});

test('it does not run over ground it has not seen', () => {
    assert.equal(runWay(world(() => true, (x, z) => Math.abs(x) <= 1 && Math.abs(z) <= 1), pos, [new Vec3(4.5, 64, 0.5)]), null);
});

test('nor beside lava or over magma', () => {
    const way = runWay(world((x, z) => x < -1 ? 'magma_block' : true), pos, [new Vec3(4.5, 64, 0.5)]);
    assert.ok(!way || heading(way).x > -0.8);
});

test('between two mobs it runs sideways, away from both', () => {
    const way = runWay(world(() => true), pos, [new Vec3(4.5, 64, 0.5), new Vec3(-3.5, 64, 0.5)]);
    assert.ok(way && Math.abs(heading(way).z) > 0.9);
});

const mob = (name, x, id) => ({ id, name, type: 'hostile', isValid: true, position: new Vec3(x, 64, 0.5), metadata: [] });
const botWith = (health, mobs, { dimension = 'the_nether', gold = false } = {}) => {
    const me = { position: pos };
    return { health, entity: me, game: { dimension, gameMode: 'survival' }, entities: { 0: me, ...Object.fromEntries(mobs.map(m => [m.id, m])) },
        inventory: { slots: gold ? { 5: { name: 'golden_helmet' } } : {} } };
};
const sees = () => true;

test('the trigger: under 12 health with one near, two near, a brute; not one mob at good health, not what flies, not in the End', () => {
    assert.match(runReason(botWith(11, [mob('wither_skeleton', 4, 1)]), { sees }), /health 11/);
    assert.equal(runReason(botWith(20, [mob('wither_skeleton', 4, 1)]), { sees }), null);
    assert.match(runReason(botWith(20, [mob('wither_skeleton', 4, 1), mob('zombie', 6, 2)]), { sees }), /2 mobs/);
    assert.equal(runReason(botWith(20, [mob('wither_skeleton', 4, 1), mob('zombie', 6, 2)]), { sees, fight_asked: true }), null);
    assert.equal(runReason(botWith(20, [mob('wither_skeleton', 4, 1), mob('zombie', 12, 2)]), { sees }), null);
    assert.equal(runReason(botWith(20, [mob('wither_skeleton', 4, 1), mob('zombie', 6, 2)]), { sees: () => false }), null);
    assert.match(runReason(botWith(20, [mob('piglin_brute', 4, 1)], { gold: true }), { sees }), /brute/);
    assert.equal(runReason(botWith(5, [mob('ghast', 4, 1), mob('blaze', 5, 2)]), { sees }), null);
    assert.equal(runReason(botWith(5, [mob('zombie', 4, 1), mob('zombie', 5, 2)], { dimension: 'the_end' }), { sees }), null);
    assert.equal(runFoes(botWith(20, [mob('zombie', 15, 1), mob('zombie', 5, 2), mob('zombie', 30, 3)])).map(e => e.id).join(), '2,1');
});

test('archers, a witch, a creeper and silverfish are not run from: two silverfish, or a skeleton and a zombie, are no pack', () => {
    assert.equal(runReason(botWith(20, [mob('silverfish', 3, 1), mob('silverfish', 4, 2)]), { sees }), null);
    assert.equal(runReason(botWith(20, [mob('skeleton', 3, 1), mob('zombie', 4, 2)]), { sees }), null);
    assert.equal(runReason(botWith(8, [mob('skeleton', 3, 1)]), { sees }), null);
});

test('from the rim it runs back onto firm ground, and not along the rim', () => {
    // the drop is at x < 0: the bot stands in the cell at its edge, the mob to the side along the rim
    const way = runWay(world((x) => x >= 0), pos, [new Vec3(0.5, 64, 4.5)]);
    assert.ok(way);
    assert.ok(heading(way).x > 0.3 && heading(way).z < 0);
});

test('arrows near are skeletons and their like that see the bot, not a blaze', async () => {
    const { arrowsNear } = await import('../../src/agent/combat.js');
    assert.equal(arrowsNear(botWith(20, [mob('blaze', 6, 1), mob('wither_skeleton', 4, 2)]), 24, sees), false);
    assert.equal(arrowsNear(botWith(20, [mob('skeleton', 10, 1)]), 24, sees), true);
    assert.equal(arrowsNear(botWith(20, [mob('skeleton', 10, 1)]), 24, () => false), false);
});

test('runOff with no way on while in the air: the speed goes at once, and "no way" is said once it is down', async () => {
    const { runOff } = await import('../../src/agent/combat.js');
    const blockAt = world((x, z) => z === 0), keys = {};
    const entity = { position: pos.clone(), velocity: new Vec3(0.2, 0, 0.1), onGround: false };
    const foe = { name: 'wither_skeleton', type: 'hostile', position: new Vec3(4.5, 64, 0.5), isValid: true, height: 2.4, width: 0.7 };
    const bot = { entity, entities: { 0: entity, 1: foe }, health: 20, game: { dimension: 'the_nether' }, blockAt, world: { raycast: () => null }, setControlState: (key, on) => { keys[key] = on; }, look: async () => {} };
    let said = null;
    const run = runOff(bot).then(how => { said = how; });
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.deepEqual([entity.velocity.x, entity.velocity.z, said, !!keys.forward], [0, 0, null, false]);
    entity.onGround = true;
    await run;
    assert.equal(said, 'no way');
    assert.equal(bot._fleeing, false);
});
