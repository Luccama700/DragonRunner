// What the memory must not lose: turns when a summary fails or the process stops in the middle of one, the
// memory itself when the model is out of reach, and the end of a note.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, readFileSync, writeFileSync, readdirSync, existsSync } from 'fs';
import { setSettings } from '../../src/agent/settings.js';
import { History } from '../../src/agent/history.js';
import { Prompter } from '../../src/models/prompter.js';

const names = [];
after(() => { for (const name of names) rmSync(`./bots/${name}`, { recursive: true, force: true }); });
for (const kind of ['log', 'warn', 'error']) {
    const real = console[kind];
    console[kind] = () => {};
    after(() => { console[kind] = real; });
}

/** A history of its own folder, whose model answers a request for a summary with what summarize returns. */
function makeHistory(summarize, settings = {}) {
    setSettings({ max_messages: 8, ...settings });
    const name = `unit_test_keeping_${names.length}`;
    names.push(name);
    rmSync(`./bots/${name}`, { recursive: true, force: true });
    const self_prompter = { state: 0, prompt: '', isStopped: () => true };
    return new History({ name, self_prompter, prompter: { promptMemSaving: turns => Promise.resolve().then(() => summarize(turns)) } });
}
const fill = async (history, count, text = i => `turn ${i}`) => {
    for (let i = 0; i < count; i++) await history.add('someone', text(i));
};
const saved = (history) => JSON.parse(readFileSync(history.memory_fp, 'utf8'));
const archived = (history) => history.full_history_fp ? JSON.parse(readFileSync(history.full_history_fp, 'utf8')) : [];

test('a provider error is not taken for a memory, and the turns stay', { timeout: 10000 }, async () => {
    const history = makeHistory(() => 'My brain disconnected, try again.');
    history.memory = 'Portal at 100 64 -200';
    await fill(history, 10);
    assert.equal(history.memory, 'Portal at 100 64 -200');
    assert.equal(history.turns.length, 10);
});

test('a summary that throws loses no turns, and is asked for again later', { timeout: 10000 }, async () => {
    let calls = 0;
    const history = makeHistory(() => { if (++calls === 1) throw new Error('offline'); return 'all of it'; });
    await fill(history, 9);
    assert.equal(history.turns.length, 9, 'nothing was dropped');
    assert.equal(calls, 1, 'and the model is not asked at every turn');
    history.retry_at = 0;
    await history.add('someone', 'later');
    await history.compacting;
    assert.equal(history.memory, 'all of it');
    assert.equal(archived(history).length + history.turns.length, 10);
});

test('with no summary for a long time the oldest turns go to the file, counted as not summarized', { timeout: 10000 }, async () => {
    const history = makeHistory(() => '');
    history.memory = 'old';
    for (let i = 0; i < 24; i++) { history.retry_at = 0; await history.add('someone', `turn ${i}`); }
    assert.ok(history.turns.length < 24);
    assert.equal(history.memory, 'old');
    assert.equal(history.unsummarized, archived(history).length);
    assert.equal(archived(history).length + history.turns.length, 24);
});

test('a stop in the middle of a summary finds every turn on disk', { timeout: 10000 }, async () => {
    let finish;
    const history = makeHistory(() => new Promise(resolve => { finish = resolve; }));
    await fill(history, 8);
    history.save(); // as before every command, and then the process ends
    assert.equal(saved(history).turns.length, 8);
    finish('summary');
    await history.compacting;
    assert.equal(saved(history).memory, 'summary', 'the new memory is on disk as soon as it is there');
    assert.equal(saved(history).turns.length + archived(history).length, 8);
});

test('the body does not wait for a summary, and turns added meanwhile are kept', { timeout: 10000 }, async () => {
    let finish;
    const history = makeHistory(() => new Promise(resolve => { finish = resolve; }));
    const start = Date.now();
    await fill(history, 10);
    assert.ok(Date.now() - start < 2000, 'add came back while the summary was still being written');
    assert.equal(history.getHistory().length, 10, 'and the model still sees everything');
    finish('summary');
    await history.compacting;
    assert.equal(history.memory, 'summary');
    assert.deepEqual(history.turns.map(turn => turn.content), [6, 7, 8, 9].map(i => `someone: turn ${i}`));
});

test('clearing the chat during a summary does not bring the old chat back as memory', { timeout: 10000 }, async () => {
    let finish;
    const history = makeHistory(() => new Promise(resolve => { finish = resolve; }));
    await fill(history, 8);
    history.clear();
    await history.add('someone', 'a new start');
    finish('about the old chat');
    await history.compacting;
    assert.equal(history.memory, '');
    assert.deepEqual(history.turns.map(turn => turn.content), ['someone: a new start']);
});

test('a few very long messages are summarized before there are many, the newest staying whole', { timeout: 10000 }, async () => {
    const requests = [];
    const history = makeHistory((turns) => { requests.push(turns); return 'short'; }, { max_messages: 60, max_history_chars: 100000 });
    await fill(history, 12, i => `${i} start ` + 'x'.repeat(12000) + ` end ${i}`);
    await history.compacting;
    const asked = requests[0];
    assert.ok(asked, 'the size alone asks for a summary');
    assert.ok(asked.every(turn => turn.content.length < 8200), 'made from shortened messages');
    assert.match(asked[0].content, /someone: 0 start[^]*characters left out[^]*end 0$/);
    assert.ok(history.turns.length >= 6);
    assert.match(history.turns.at(-1).content, /^someone: 11 start x{12000} end 11$/);
    assert.ok(archived(history).every(turn => turn.content.length > 12000), 'the file keeps them whole');
});

test('a memory file that was cut off does not end the start, and is kept', () => {
    const history = makeHistory(() => 'x');
    writeFileSync(history.memory_fp, '{"memory": "Portal at');
    assert.deepEqual(history.load(), {}, 'not null, which means a new world');
    assert.ok(readdirSync(`./bots/${history.name}`).some(file => file.startsWith('memory.json.broken-')));
});

test('saving leaves no other files behind, and loading gives the same back', { timeout: 10000 }, async () => {
    const history = makeHistory(() => 'the summary');
    await fill(history, 9);
    await history.compacting;
    history.save();
    assert.deepEqual(readdirSync(`./bots/${history.name}`).filter(file => file.endsWith('.tmp')), []);
    const again = new History(history.agent);
    again.load();
    assert.deepEqual([again.memory, again.turns, again.forgotten], [history.memory, history.turns, history.forgotten]);
});

test('a start without memory puts the notes and memory of the old world aside, whole', () => {
    const history = makeHistory(() => 'x');
    history.memory = 'the old world';
    history.save();
    history.note('home', 'at 1 2 3');
    history.setAside();
    assert.deepEqual(history.notes(), {}, 'the new world starts without the old notes');
    const [when] = readdirSync(`./bots/${history.name}/earlier`);
    assert.deepEqual(readdirSync(`./bots/${history.name}/earlier/${when}`).sort(), ['memory.json', 'notes.json']);
    history.setAside();
    assert.equal(readdirSync(`./bots/${history.name}/earlier`).length, 1, 'with nothing there, nothing is made');
});

test('a start without memory does not recall the old world either', async () => {
    const history = makeHistory(() => 'x');
    await history.appendFullHistory([{ role: 'system', content: 'The stronghold is at 900 30 -1200.', time: Date.now() }]);
    assert.match(history.recall('stronghold'), /900 30 -1200/);
    const again = new History(history.agent);
    again.setAside();
    assert.match(again.recall('stronghold'), /RECALLED nothing/);
    await again.appendFullHistory([{ role: 'system', content: 'A new stronghold at 5 6 7.', time: Date.now() }]);
    assert.match(again.recall('stronghold'), /5 6 7/, 'and the new world has a file of its own');
});

test('a summary is asked for once, so that one that fails comes back as failed', { timeout: 5000 }, async () => {
    // as Claude does it: sendRequest asks again until there is an answer, which for a request it refuses is never
    const chat_model = { sendRequest: () => new Promise(() => {}), sendOnce: () => Promise.resolve('My brain disconnected, try again.') };
    const prompter = { chat_model, profile: { saving_memory: '' }, checkCooldown: () => {}, replaceStrings: () => '', _saveLog: () => {} };
    const history = makeHistory(turns => Prompter.prototype.promptMemSaving.call(prompter, turns));
    history.memory = 'Portal at 100 64 -200';
    await fill(history, 8);
    await history.compacting;
    assert.equal(history.memory, 'Portal at 100 64 -200');
    assert.ok(history.retry_at > Date.now(), 'it is asked for again later');
});

test('a summary that never comes holds up neither the body nor the next one', { timeout: 20000 }, async () => {
    let calls = 0;
    const history = makeHistory(() => ++calls === 1 ? new Promise(() => {}) : 'the second');
    history.summary_limit_ms = 1500;
    history.behind_wait_ms = 100;
    const start = Date.now();
    await fill(history, 18); // more than twice as many as there may be
    assert.ok(Date.now() - start < 6000, 'add came back');
    assert.equal(history.turns.length, 18);
    await history.compacting;
    history.retry_at = 0;
    await history.add('someone', 'later');
    await history.compacting;
    assert.equal(history.memory, 'the second');
});

test('a note that is too long says what was cut', () => {
    const history = makeHistory(() => 'x');
    assert.equal(history.note('home', 'at 1 2 3'), 'Noted (1 notes).');
    const answer = history.note('death_5', 'y'.repeat(1490) + ' stash the rods in a chest');
    assert.match(answer, /only the first 1500 of 1516 characters were kept/);
    assert.equal(history.notes().death_5.length, 1500);
    assert.equal(existsSync(`./bots/${history.name}/notes.json`), true);
});
