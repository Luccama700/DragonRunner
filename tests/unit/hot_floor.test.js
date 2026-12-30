// (r4) A hot floor: magma or a campfire under the feet. One walked a sealed tunnel over magma, was cut by its reflex, dug three down through magma,
// "closed in, health now 7 of 20" still standing on it, and was dead six seconds later. The rules alone, in a world of cells.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { hotFloor, offHotFloor, canBurrow } from '../../src/agent/library/escape.js';
import { onMagma } from '../../src/agent/library/closed.js';

/** A bot on a floor at y 63: `floor(x, z)` names its blocks, rock under them. The keys move it to where it looks. */
function on(floor, { dimension = 'the_nether', at = new Vec3(0.5, 64, 0.5), deep = () => 'netherrack' } = {}) {
    let aim = null;
    const keys = {};
    const bot = {
        game: { dimension }, health: 20, entities: {},
        entity: { position: at, onGround: true },
        blockAt: (p) => { const c = p.floored(), name = c.y >= 64 ? 'air' : c.y === 63 ? floor(c.x, c.z) : deep(c.x, c.y, c.z); return { name, position: c, boundingBox: name === 'air' ? 'empty' : 'block' }; },
        inventory: { items: () => [{ name: 'netherrack', count: 20 }] },
        registry: { blocksByName: new Proxy({}, { get: (_, name) => ({ name, resistance: 6, boundingBox: 'block' }) }) },
        lookAt: async (to) => { aim = to; },
        setControlState: (key, down) => { keys[key] = down; if (key === 'forward' && down && aim) bot.entity.position = new Vec3(aim.x, 64, aim.z); },
        keys,
    };
    return bot;
}

test('the hot block under the feet is known in the overworld and the Nether, and not asked in the End', () => {
    const magma = () => 'magma_block';
    assert.equal(hotFloor(on(magma)).name, 'magma_block');
    assert.equal(hotFloor(on(() => 'soul_campfire', { dimension: 'overworld' })).name, 'soul_campfire');
    assert.equal(hotFloor(on(() => 'netherrack')), null);
    assert.equal(hotFloor(on(magma, { dimension: 'the_end' })), null);
    assert.equal(onMagma(on(magma)), true, 'the watch that crouches on magma holds in the Nether too');
    assert.equal(onMagma(on(magma, { dimension: 'overworld' })), true);
    assert.equal(onMagma(on(magma, { dimension: 'the_end' })), false);
});

test('off a hot floor first: it crouches at once and steps onto the nearest floor beside it that is not hot', async () => {
    const strip = on((x) => (x <= 0 ? 'magma_block' : 'netherrack')); // magma under it and to the west, rock to the east
    assert.equal(await offHotFloor(strip), true);
    assert.equal(Math.floor(strip.entity.position.x), 1, 'east, onto the rock');
    assert.equal(strip.keys.sneak, false, 'up again once it is off');
    const sheet = on(() => 'magma_block');
    assert.equal(await offHotFloor(sheet), false, 'magma all round: nowhere to step');
    assert.equal(sheet.keys.sneak, true, 'it stays crouched there, which stops the burning');
    assert.equal(await offHotFloor(on(() => 'netherrack')), true, 'no hot floor: nothing to do');
});

test('no hole is dug down through a hot floor, nor onto one that was seen under it', () => {
    assert.equal(canBurrow(on(() => 'netherrack'), () => true), true);
    assert.equal(canBurrow(on(() => 'magma_block'), () => true), false, 'it stands on magma');
    const under = (x, y, z) => (y === 61 && x === 0 && z === 0 ? 'magma_block' : 'netherrack');
    assert.equal(canBurrow(on(() => 'netherrack', { deep: under }), () => true), false, 'magma two under the floor, and seen');
    assert.equal(canBurrow(on(() => 'netherrack', { deep: under }), (p) => p.y >= 63), true, 'never seen: it finds out as it digs');
});
