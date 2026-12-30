// What the prompts, docs and test plans name has to be there: commands and skills came from eighteen branches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { commandExists, getCommandDocs, getCommandSpec } from '../../src/agent/commands/index.js';
import { getSkillDocs } from '../../src/agent/library/index.js';
import * as skills from '../../src/agent/library/skills.js';
import * as world from '../../src/agent/library/world.js';

const agent = { bot: { modes: { getDocs: () => '' } }, blocked_actions: [] };
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const profiles = ['profiles/speedrunner.json', 'profiles/dragon.json', ...readdirSync(new URL('../../profiles/defaults', import.meta.url)).map(name => `profiles/defaults/${name}`)];

/** Commands a text names, as a command block or as !name. */
function commandsIn(text) {
    const blocks = [...text.matchAll(/"name": ?"(\w+)", ?"params"/g)].map(match => match[1]);
    return [...new Set([...blocks, ...[...text.matchAll(/(?<![\w!=])!([a-z]\w+)/g)].map(match => match[1])])];
}
const gone = (text) => commandsIn(text).filter(name => !commandExists(`!${name}`));

test('every command is in the prompt', () => {
    const for_players = ['stfu', 'restart', 'clearChat']; // left out of the prompt on purpose
    const docs = getCommandDocs(agent), names = getCommandSpec().map(command => command.name.replace(/^!/, ''));
    assert.ok(names.length > 60, `${names.length} commands`);
    assert.deepEqual(names.filter(name => !for_players.includes(name) && !new RegExp(`\\b${name}\\b`).test(docs)), []);
});

test('no prompt, doc or plan names a command that is gone', () => {
    for (const file of profiles) for (const [key, value] of Object.entries(JSON.parse(read(file)))) {
        const text = typeof value === 'string' ? value : JSON.stringify(value).replace(/\\+"/g, '"').replace(/\\+n/g, '\n');
        assert.deepEqual(gone(text), [], `${file}: ${key}`);
    }
    assert.deepEqual(gone(getCommandDocs(agent)), []);
    const plans = JSON.parse(read('tests/challenges/courses/speedrun/ladder/plans.json'));
    const planned = new Set(Object.values(plans).flat().flatMap(plan => plan.steps.map(step => step.name)));
    assert.deepEqual([...planned].filter(name => !commandExists(`!${name}`)), []);
});

test('no prompt, doc or message names a skill that is gone', () => {
    const texts = [...profiles.map(read), getSkillDocs().join('\n'), getCommandDocs(agent), ...readdirSync(new URL('../../src/agent/library', import.meta.url)).map(name => read(`src/agent/library/${name}`))];
    const named = new Set(texts.flatMap(text => [...text.matchAll(/(?<![\w.])(skills|world)\.([a-zA-Z]\w+)\(/g)].map(match => `${match[1]}.${match[2]}`)));
    const there = { skills, world };
    assert.ok(named.size > 60);
    assert.deepEqual([...named].filter(name => { const [where, what] = name.split('.'); return typeof there[where][what] !== 'function'; }), []);
});
