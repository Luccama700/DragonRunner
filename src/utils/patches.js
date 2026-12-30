// The packages under node_modules carry changes of our own (the folder patches/, put on by patch-package after an install). A tree
// whose packages were installed before a patch was changed still runs, and plays with the old ones: long ways are not walked in legs,
// a dry way is not dry, and nothing says so. So this looks whether every change of every patch stands in the installed files.
// It reads the files and needs no mark from the install, which a copied node_modules folder would carry along wrongly.

import { existsSync, readFileSync, readdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MOST_BETWEEN = 20; // lines that somebody else (the box of a run) has put in between those of one change

const linesOf = (text) => text.split(/\r?\n/).map(line => line.trimEnd());

/** What a patch leaves behind: [{file, at, lines, gone}], lines being those kept and added, gone those taken away. */
export function changesOf(patch) {
    const changes = [];
    let file = null, change = null, left = 0, away = 0;
    for (const line of patch.split(/\r?\n/)) {
        const head = left + away <= 0;
        if (head && line.startsWith('diff --git')) file = change = null;
        else if (head && line.startsWith('+++ ')) file = line.includes('/dev/null') ? null : line.slice(6).trim();
        else if (head && line.startsWith('@@')) {
            const [, , before = '1', , after = '1'] = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/) ?? [];
            [away, left] = [Number(before), Number(after)];
            change = file && { file, at: line.split('@@')[1].trim(), lines: [], gone: [] };
            if (change) changes.push(change);
        } else if (!head && line[0] !== '\\') {
            if (line[0] !== '+') away--;
            if (line[0] !== '-') left--;
            change?.[line[0] === '-' ? 'gone' : 'lines'].push(line.slice(1).trimEnd());
        }
    }
    return changes;
}

/** Whether the lines stand in the file one after the other. A few of somebody else's may stand between, but none that was to go. */
export function stands({ lines, gone }, have) {
    const old = new Set(gone.filter(line => line && !lines.includes(line)));
    for (let start = have.indexOf(lines[0]); start >= 0; start = have.indexOf(lines[0], start + 1)) {
        let i = start, n = 0, between = 0;
        for (; n < lines.length && i < have.length; i++) {
            if (have[i] === lines[n]) n++;
            else if (old.has(have[i]) || ++between > MOST_BETWEEN) break;
        }
        if (n === lines.length) return true;
    }
    return lines.length === 0;
}

/** Where a tree finds a file of a package: in its own node_modules, or in those of a folder above. */
function installed(root, file) {
    for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
        const at = path.join(dir, file);
        if (existsSync(at)) return at;
        if (dir === path.dirname(dir)) return null;
    }
}

/**
 * The changes of the patches of a tree that are not in the packages it runs with.
 * @param {string} [root] - the tree, the one of this file if left out.
 * @returns {string[]} one line for each patch that is not on. Empty when all are.
 */
export function patchesMissing(root = ROOT) {
    const folder = path.join(root, 'patches');
    if (!existsSync(folder)) return [];
    const missing = [];
    for (const name of readdirSync(folder).filter(file => file.endsWith('.patch')).sort()) {
        const changes = changesOf(readFileSync(path.join(folder, name), 'utf8')), files = new Map();
        const off = changes.filter(change => {
            if (!files.has(change.file)) {
                const at = installed(root, change.file);
                files.set(change.file, at ? linesOf(readFileSync(at, 'utf8')) : null);
            }
            const have = files.get(change.file);
            return !have || !stands(change, have);
        });
        if (off.length) missing.push(`${name}: ${off.length} of ${changes.length} changes are not in the installed package, the first at ${off[0].file} ${off[0].at}`);
    }
    return missing;
}

let looked = false;
/** Ends the start of a bot whose packages are not those of its tree. MIND_PATCHES=warn only says it, for a test of an old version. */
export function demandPatches(root = ROOT) {
    if (looked) return;
    const missing = patchesMissing(root);
    if (missing.length) {
        const text = `PACKAGES DO NOT FIT: ${missing.join('; ')}. Tree: ${path.resolve(root)}. Put them on with "npx patch-package" in a fresh copy of these packages.`;
        if (process.env.MIND_PATCHES !== 'warn') throw new Error(text);
        console.warn(text);
    }
    looked = true;
}

// node src/utils/patches.js [TREE ...]: says it for each, and ends with 1 when one does not fit
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    for (const root of process.argv.length > 2 ? process.argv.slice(2) : [ROOT]) {
        const missing = patchesMissing(root);
        console.log(`${missing.length ? 'PACKAGES DO NOT FIT' : 'packages fit'}: ${path.resolve(root)}${missing.map(line => `\n  ${line}`).join('')}`);
        if (missing.length) process.exitCode = 1;
    }
}
