import { test } from 'node:test';
import assert from 'node:assert';
import { Vec3 } from 'vec3';
import * as skills from '../../src/agent/library/skills.js';
import { execute } from '../../src/agent/modes.js';
import { combat } from '../../src/agent/combat.js';

// a body in a cell one wide and two high with one layer of rock round it, and blazes all about it
const shell = new Set(['0,-1,0', '0,2,0', ...[[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([x, z]) => [`${x},0,${z}`, `${x},1,${z}`])]);
function world(open = []) {
    const entities = {};
    let id = 1;
    for (let a = 0; a < 360; a += 3) for (const y of [-1, 1, 3])
        entities[id] = { id: id++, name: 'blaze', type: 'hostile', height: 1.8, isValid: true, position: new Vec3(0.33 + 6 * Math.cos(a * Math.PI / 180), y, 0.5 + 6 * Math.sin(a * Math.PI / 180)) };
    const at = (p) => { const f = p.floored(), key = `${f.x},${f.y},${f.z}`; return { name: 'x', position: f, boundingBox: shell.has(key) && !open.includes(key) ? 'block' : 'empty' }; };
    return { entities, entity: { position: new Vec3(0.33, 0, 0.5), height: 1.8 }, blockAt: at, lastDamageTime: 0, modes: { round: 0 } };
}

test('no blaze sees a body in a closed cell', () => {
    const bot = world();
    assert.ok(skills.isSheltered(bot));
    assert.strictEqual(skills.archerInSight(bot, 16), null);
});
test('a blaze with a clear shot still counts, and so does one when a body that seemed closed in was hurt', () => {
    assert.ok(skills.archerInSight(world(['1,1,0']), 16));
    const bot = world(); bot.lastDamageTime = Date.now();
    assert.ok(skills.archerInSight(bot, 16));
});
test('getting away from the same mob rests longer each time, and not at all once the bot is hurt', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1e9 });
    const bot = world(), work = combat.work, mode = { name: 'self_preservation', active: false };
    let runs = 0, id = 7;
    combat.work = async () => ({ owner: 'self_preservation', key: `away from ${id}`, run: async () => { runs++; t.mock.timers.tick(15000); } });
    const go = async () => { bot.modes.round++; const plan = await combat.claim(mode, { bot }); if (plan) await plan.run(); return !!plan; };
    try {
        assert.ok(await go());
        assert.ok(!await go(), 'not again at once');
        t.mock.timers.tick(5000); assert.ok(await go());
        t.mock.timers.tick(5000); assert.ok(!await go(), 'the second rest is longer');
        t.mock.timers.tick(5000); assert.ok(await go());
        assert.ok(!await go());
        t.mock.timers.tick(100); bot.lastDamageTime = Date.now(); assert.ok(await go(), 'hurt: at once');
        id = 8; assert.ok(await go(), 'another mob: at once');
        assert.strictEqual(runs, 5);
    } finally { combat.work = work; }
});
test('a reflex stops the goal loop only when it takes an action away', async () => {
    for (const executing of [false, true]) {
        let stopped = 0;
        const agent = { self_prompter: { isActive: () => true, stopLoop: () => { stopped++; } }, bot: {},
            actions: { executing, currentActionLabel: executing ? 'action:goTo' : '', runAction: async (label, fn) => { await fn(); return { message: '', interrupted: false }; } } };
        await execute({ name: 'self_preservation', interrupts: ['all'] }, agent, async () => {});
        assert.strictEqual(stopped, executing ? 1 : 0);
    }
});
