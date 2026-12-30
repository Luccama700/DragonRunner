import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, readFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { History } from '../../src/agent/history.js';
import { ActionManager } from '../../src/agent/action_manager.js';

test('a note is kept whole up to 1500 characters, and a cut is said', () => {
    const cwd = process.cwd(), dir = mkdtempSync(path.join(os.tmpdir(), 'notes-'));
    process.chdir(dir);
    try {
        mkdirSync('./bots/T', { recursive: true });
        const history = new History({ name: 'T' });
        assert.strictEqual(history.note('a', 'x'.repeat(1500)), 'Noted (1 notes).');
        assert.strictEqual(history.notes().a.length, 1500);
        const said = history.note('b', 'y'.repeat(1700));
        assert.match(said, /too long: only the first 1500 of 1700/);
        assert.strictEqual(history.notes().b.length, 1500);
        assert.strictEqual(history.note('b', ''), 'Noted (1 notes).');
        for (let i = 0; i < 12; i++) history.note('n' + i, 'z'.repeat(1500));
        const before = readFileSync('./bots/T/notes.json', 'utf8');
        assert.match(history.note('more', 'z'.repeat(1500)), /Not saved: all notes together/);
        assert.strictEqual(readFileSync('./bots/T/notes.json', 'utf8'), before);
        assert.match(history.note('n3', ''), /^Noted/);
    } finally { process.chdir(cwd); }
});

test('an interruption after a timeout is reported as an interruption', async () => {
    const bot = { output: '', interrupt_code: false, emit() {}, modes: { unPauseAll() {} } };
    const agent = { bot, history: { add() {} }, clearBotLogs() { bot.output = ''; bot.interrupt_code = false; }, requestInterrupt() { bot.interrupt_code = true; }, cleanKill(m) { throw new Error(m); } };
    const actions = new ActionManager(agent);
    const untilStopped = async () => { while (!bot.interrupt_code) await new Promise(r => setTimeout(r, 5)); };
    const first = await actions.runAction('action:a', untilStopped, { timeout: 0.0005 });
    assert.ok(first.interrupted && first.timedout);
    const second = actions.runAction('action:b', untilStopped, { timeout: -1 });
    await new Promise(r => setTimeout(r, 30));
    await actions.stop();
    const r = await second;
    assert.ok(r.interrupted && !r.timedout);
});

test('no text tells the model that dropped items are gone after five minutes on the clock', () => {
    for (const file of ['agent.js', 'memory_bank.js']) {
        const text = readFileSync(new URL('../../src/agent/' + file, import.meta.url), 'utf8');
        assert.ok(!/lie there for (5|five) minutes|about five minutes/.test(text), file);
    }
});
