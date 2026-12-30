import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { runModes } from '../challenges/lib/run_modes.js';

test('tests of a run get the modes of the run, every mode named, and aggression is off', () => {
    const modes = runModes(), names = Object.keys(JSON.parse(readFileSync(new URL('../../profiles/defaults/_default.json', import.meta.url), 'utf8')).modes);
    assert.deepEqual(names.filter(name => typeof modes[name] !== 'boolean'), []);
    assert.equal(modes.aggression, false);
    assert.equal(modes.self_defense, true);
    assert.deepEqual(runModes('no/such/folder'), modes);
});
