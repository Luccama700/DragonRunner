import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { Vec3 } from 'vec3';
import { guardLine } from '../../src/agent/death_box.js';

const bot = (more = {}) => ({ entity: { position: new Vec3(0, 0, 0), metadata: [] }, entities: {}, inventory: { slots: { 45: { name: 'shield' } } }, usingHeldItem: false, ...more });
const creeper = (x, fuse) => ({ name: 'creeper', position: new Vec3(x, 0, 0), metadata: Object.assign([], { 16: fuse }) });

test('the death box names the off hand, the shield and the nearest creeper with its fuse', () => {
    assert.equal(guardLine(bot()), ' off:shield:down');
    const e = { position: new Vec3(0, 0, 0), metadata: Object.assign([], { 8: 3 }) };
    assert.equal(guardLine(bot({ usingHeldItem: true, entity: e, entities: { 1: creeper(9, -1), 2: creeper(2.5, 1) } })), ' off:shield:up+server creeper:2.5:LIT');
    assert.equal(guardLine(bot({ entities: { 1: creeper(9, -1), 2: creeper(60, 1), 3: { name: 'zombie', position: new Vec3(1, 0, 0) } }, inventory: { slots: {} } })), ' off:- creeper:9.0');
});

test('the death box never throws, and is for the log alone', () => {
    const angry = new Proxy({}, { get() { throw new Error('no'); } });
    for (const broken of [null, undefined, {}, angry, bot({ entities: { 1: null, 2: { name: 'creeper' } }, inventory: null }), bot({ entities: angry }), bot({ entity: null })]) assert.match(guardLine(broken), /^ off:/);
    const agent = readFileSync(new URL('../../src/agent/agent.js', import.meta.url), 'utf8');
    assert.equal(agent.split('guardLine(').length, 2, 'used once, in the line of the box');
});
