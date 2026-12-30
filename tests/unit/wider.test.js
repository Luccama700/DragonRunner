// How much further off the attack command stays from a mob for its width (widerBy in src/agent/library/skills.js): only from
// slimes and magma cubes, and from nothing else in the game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { widerBy } from '../../src/agent/library/skills.js';

const { entitiesArray } = createRequire(import.meta.url)('minecraft-data')('1.21.6');
const CUBES = ['slime', 'magma_cube'];

test('nothing but a slime or a magma cube is kept further off, whatever stands in its metadata', () => {
    const names = entitiesArray.map(e => e.name);
    for (const name of ['enderman', 'blaze', 'ender_dragon', ...CUBES]) assert.ok(names.includes(name), `${name} is in the registry`);
    for (const { name, width, height } of entitiesArray.filter(e => !CUBES.includes(e.name)))
        for (const value of [undefined, null, 0, 1, 2, 4, 127, true, false, 'x'])
            assert.equal(widerBy({ name, width, height, metadata: { 16: value } }), 0, `${name} with ${value}`);
});

test('a mob that is not known, has no metadata or is not there is kept no further off', () => {
    for (const mob of [{ name: 'some_new_mob', metadata: { 16: 4 } }, { metadata: { 16: 4 } }, { name: 'enderman' }, { name: 'slime' }, { name: 'magma_cube', metadata: {} }, { name: 'magma_cube', metadata: { 16: true } }, {}, null, undefined])
        assert.equal(widerBy(mob), 0, JSON.stringify(mob));
});

test('a cube is kept off by as much as its half width is more than a player\'s 0.3', () => {
    for (const name of CUBES) for (const [size, wider] of [[1, 0], [2, 0.22], [4, 0.74]])
        assert.ok(Math.abs(widerBy({ name, metadata: { 16: size } }) - wider) < 1e-9, `${name} ${size}: ${widerBy({ name, metadata: { 16: size } })}`);
});
