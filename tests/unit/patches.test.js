// The packages a tree runs with are those of its patches: with the real packages, and with copies that are spoiled on purpose.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { changesOf, stands, patchesMissing, demandPatches } from '../../src/utils/patches.js';

const PATCH = `diff --git a/node_modules/thing/index.js b/node_modules/thing/index.js
index 1..2 100644
--- a/node_modules/thing/index.js
+++ b/node_modules/thing/index.js
@@ -1,4 +1,5 @@
 one
-two
+TWO
+two and a half
 three
 four
@@ -20,3 +21,2 @@ function late
 twenty
--- a line that begins like a file name
 twentytwo
`;
const GOOD = ['one', 'TWO', 'two and a half', 'three', 'four', 'five', 'twenty', 'twentytwo'];

/** A tree of its own with this patch and a package with these lines. */
function tree(lines, end = '\n') {
    const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-patches-'));
    mkdirSync(path.join(root, 'patches'));
    mkdirSync(path.join(root, 'node_modules', 'thing'), { recursive: true });
    writeFileSync(path.join(root, 'patches', 'thing+1.0.0.patch'), PATCH);
    if (lines) writeFileSync(path.join(root, 'node_modules', 'thing', 'index.js'), lines.join(end));
    return root;
}

test('the packages here have every change of the patches of this tree', () => {
    assert.deepEqual(patchesMissing(), []);
});

test('a patch is read as it leaves the file', () => {
    const changes = changesOf(PATCH);
    assert.deepEqual(changes.map(change => [change.lines, change.gone]), [
        [['one', 'TWO', 'two and a half', 'three', 'four'], ['two']],
        [['twenty', 'twentytwo'], ['-- a line that begins like a file name']],
    ]);
    assert.equal(changes[0].file, 'node_modules/thing/index.js');
});

test('a package without a change is found, whether a line is missing or an old one still there', () => {
    assert.deepEqual(patchesMissing(tree(GOOD)), []);
    assert.deepEqual(patchesMissing(tree(GOOD, '\r\n')), [], 'the ends of the lines do not matter');
    assert.match(patchesMissing(tree(['one', 'two', 'three', 'four', 'twenty', 'twentytwo']))[0], /^thing\+1\.0\.0\.patch: 1 of 2 changes are not in the installed package, the first at node_modules\/thing\/index\.js -1,4 \+1,5/);
    assert.match(patchesMissing(tree([...GOOD.slice(0, 7), '-- a line that begins like a file name', 'twentytwo']))[0], /1 of 2 changes/);
    assert.match(patchesMissing(tree(null))[0], /2 of 2 changes/, 'no such package');
});

test('lines that the box of a run puts in between do no harm, a whole other text does', () => {
    const [change] = changesOf(PATCH);
    const more = (n) => ['one', 'TWO', ...Array(n).fill('counted++'), 'two and a half', 'three', 'four'];
    assert.equal(stands(change, more(8)), true);
    assert.equal(stands(change, more(40)), false);
});

test('one line taken out of the real pathfinder is noticed', () => {
    const patch = readFileSync(new URL('../../patches/mineflayer-pathfinder+2.4.5.patch', import.meta.url), 'utf8');
    const change = changesOf(patch).find(({ file, lines }) => file.endsWith('mineflayer-pathfinder/index.js') && lines.length > 20);
    assert.equal(stands(change, change.lines), true);
    assert.equal(stands(change, change.lines.filter((line, i) => i !== 10)), false);
});

test('a bot does not start with packages that do not fit, unless it is told to', () => {
    const root = tree(['one', 'two', 'three', 'four']);
    assert.throws(() => demandPatches(root), /^Error: PACKAGES DO NOT FIT: thing\+1\.0\.0\.patch.*Put them on with/);
    process.env.MIND_PATCHES = 'warn';
    const { warn } = console, said = [];
    console.warn = (text) => said.push(text);
    try { demandPatches(root); } finally { console.warn = warn; delete process.env.MIND_PATCHES; }
    assert.match(said[0], /PACKAGES DO NOT FIT/);
});
