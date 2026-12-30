// A program of the model can not fill the PC's memory with buffers, which the V8 heap limit does not count. Once it took
// 12 GB. Every program here runs in a process of its own that is ended at 700 MB whatever happens, so that a guard that
// does not work fails a test and nothing else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const fixture = fileURLToPath(new URL('./fixtures/memory_program.js', import.meta.url));

/** Runs a program the way the coder does. Gives its answer, how the process ended, and the most memory it had. */
function run(kind) {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, ['--max-old-space-size=256', fixture, kind], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        child.stdout.on('data', data => { out += data; });
        child.stderr.on('data', data => { err += data; });
        const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
        child.on('exit', (code, signal) => {
            clearTimeout(timer);
            const peaks = [...(out + err).matchAll(/(?:PEAK|holds) (\d+)/g)].map(match => Number(match[1]));
            resolve({ out, err, code, signal, peak: Math.max(0, ...peaks) });
        });
    });
}

test('buffers over the limit are refused before they are made, and the program is told', async () => {
    for (const kind of ['one at once', 'as a word', 'many small', 'from', 'resizable']) {
        const { out, err, peak } = await run(kind);
        assert.match(out, /ENDED .*more than 100 MB in buffers/, `${kind}: ${out}${err}`);
        assert.ok(peak < 400, `${kind}: ${peak} MB`);
    }
});

test('a loop that makes them some other way is stopped as well', async () => {
    const { out, err, peak } = await run('slices');
    assert.match(out, /ENDED .*more than 100 MB in buffers/, out + err);
    assert.ok(peak < 500, `${peak} MB`);
});

test('a program that lets nothing else run and has no loop to look from is ended with its process', async () => {
    const { out, err, peak } = await run('no loop');
    assert.doesNotMatch(out, /ENDED|SELF-STOP/, out);
    assert.match(err, /MEMORY: the process holds \d+ MB while a program of the model runs, and 350 is the most/, out + err);
    assert.ok(peak >= 350 && peak < 700, `${peak} MB`);
});

test('ordinary buffers still work', async () => {
    const { out, err } = await run('ordinary');
    assert.match(out, /ENDED fine 6 4 true true/, out + err);
});

test('a program that never comes back from one long call is ended with its process', async () => {
    const { out, err } = await run('frozen');
    assert.doesNotMatch(out, /ENDED/, out);
    assert.match(err, /FROZEN: a program of the model let nothing else run for \d+ s/, out + err);
});
