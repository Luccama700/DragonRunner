// (B8) A walk of ours that is cut returns at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { untilCut } from '../../src/agent/library/nether.js';

test('what is cut returns within 0.3 s, with the pathfinder and the digging stopped, however long the walk would have gone on', async () => {
    const stopped = [], bot = { interrupt_code: false, pathfinder: { setGoal: (goal) => stopped.push(`goal ${goal}`), stop: () => stopped.push('stop') }, stopDigging: () => stopped.push('dig'), clearControlStates: () => {} };
    const long_walk = new Promise(resolve => { const t = setTimeout(() => resolve('walked'), 5000); t.unref(); });
    setTimeout(() => { bot.interrupt_code = true; }, 100);
    const from = Date.now(), how = await untilCut(bot, long_walk);
    assert.equal(how, 'cut');
    assert.ok(Date.now() - from < 400, `${Date.now() - from} ms`);
    assert.deepEqual(stopped, ['goal null', 'stop', 'dig']);
    assert.equal(await untilCut(bot, long_walk), 'cut');
    bot.interrupt_code = false;
    assert.equal(await untilCut(bot, Promise.resolve(7)), 7);
    assert.equal(await untilCut(bot, Promise.reject(new Error('no path'))), undefined);
});
