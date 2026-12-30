// The scripted model of the danger scenes: a question that plans ahead is told apart from one that hears of a danger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScriptedModel } from '../challenges/scenes/scripted_model.js';

test('the scripted model knows a question that plans ahead', async () => {
    const model = await new ScriptedModel(5).listen();
    try {
        const ask = (content) => fetch(`${model.url}/api/chat`, { method: 'POST', body: JSON.stringify({ model: 'Ada', messages: [{ role: 'user', content }] }) }).then(res => res.json());
        // as run_scene.js answers: the danger's command only when the framework may know of the danger
        const script = model.script('Ada', async ({ ahead }) => ({ command: { name: ahead ? 'collectBlocks' : 'attack' } }));
        const long = 'Suppose it ends the way you meant. '.repeat(30); // the mark is long gone from what is kept of it
        assert.match((await ask(`(PLANNING AHEAD) Your command is still running. ${long}`)).message.content, /collectBlocks/);
        assert.match((await ask('Danger: a group is close.')).message.content, /attack/);
        assert.deepEqual(script.asked.map(asked => asked.ahead), [true, false]);
    } finally { model.close(); }
});
