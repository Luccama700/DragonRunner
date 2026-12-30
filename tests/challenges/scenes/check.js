// Checks the scenes and the scripted model without a server: node tests/challenges/scenes/check.js
// Every scene of the first seeds has to fit its box, with a floor under the start and room to stand on it, and the
// same seed has to build the same scene. Then the scripted model is asked over HTTP as an agent asks it.

import assert from 'assert';
import { voxelize } from '../lib/cell.js';
import { generate, scene_names } from '../courses/speedrun/scenes/index.js';
import { ScriptedModel } from './scripted_model.js';

let checked = 0;
for (const seed of ['practice', 'unseen']) {
    const again = generate({ seed, lineups: 8 });
    for (const [i, course] of generate({ seed, lineups: 8 }).entries()) {
        const { grid, problems } = voxelize(course);
        const [x, y, z] = course.start;
        const at = (dy) => grid.get(`${x},${y + dy},${z}`) ?? 'air';
        assert.deepEqual(problems, [], course.name);
        assert(at(0) === 'air' && at(1) === 'air' && at(-1) !== 'air', `${course.name}: no place to stand at the start`);
        assert(course.size[0] <= 56 && course.size[1] <= 60 && course.size[2] <= 56, `${course.name}: too big for a cell`);
        // a bot that starts at 12 or less with room in its stomach eats before the danger is there
        const { health = 20, food = 17 } = course.starts ?? {};
        assert(health > 12 || food >= 18 || !course.kit.some(([item]) => /beef|porkchop|bread/.test(item)), `${course.name}: it would eat before the danger comes`);
        assert.deepEqual([...voxelize(again[i]).grid], [...grid], `${course.name} is not the same twice`);
        checked++;
    }
}
const model = await new ScriptedModel(50).listen();
const ask = async (messages) => (await (await fetch(`${model.url}/api/chat`, { method: 'POST', body: JSON.stringify({ model: 'Ada', messages }) })).json()).message.content;
const script = model.script('Ada', () => ({ command: { name: 'stay', params: { seconds: 1 } } }));
assert.match(await ask([{ role: 'system', content: 's' }, { role: 'user', content: 'Go on.' }]), /```command\n\{"name":"stay"/);
assert.equal(script.asked.length, 1);
assert.equal(script.asked[0].ahead, false);
const late = ask([{ role: 'user', content: 'Go on.' }]);
await new Promise(resolve => setTimeout(resolve, 20));
model.script('Ada', () => ({ command: { name: 'stop' } }));
assert.equal(await late, '', 'an answer to the scene before reaches the next one');
model.close();
console.log(`${checked} scenes of ${scene_names.length} kinds and the scripted model are in order.`);
