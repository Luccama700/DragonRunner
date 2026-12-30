// The nether jobs of one or more runs, as a table: what each solution gained a minute, what it cost in health, and
// how often it died. Invalid tries are left out and counted.
//
//   node tests/challenges/courses/speedrun/nether/_report.js <results folder or .jsonl> ... [--seed practice|unseen]

import process from 'process';
import { existsSync, readFileSync, statSync } from 'fs';
import path from 'path';
import { challenge_root } from '../../../lib/solution.js';

const args = process.argv.slice(2);
const seed_at = args.indexOf('--seed');
const only = seed_at >= 0 ? args.splice(seed_at, 2)[1] : null;
const rows = args.flatMap(arg => {
    const at = [arg, path.join(challenge_root, 'results', arg)].find(existsSync);
    if (!at) throw new Error(`No results at ${arg}`);
    const file = statSync(at).isDirectory() ? path.join(at, 'results.jsonl') : at;
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}).filter(row => row.suite === 'scenes' && (!only || row.seed.replace(/\d+$/, '') === only));

const gainedOf = (row) => Number(row.detail.note.match(/job (-?[\d.]+) of/)?.[1] ?? 0);
const mean = (v) => v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
const sd = (v) => { const m = mean(v); return v.length > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1)) : 0; };
const f = (x, d = 2) => Number.isFinite(x) ? x.toFixed(d) : '-';

console.log('| scene | solution | tries | gained (each) | a minute, mean ± sd | reached the goal | health lost, mean (max) | died | not counted |\n|---|---|---|---|---|---|---|---|---|');
for (const scene of [...new Set(rows.map(row => row.scene))]) {
    for (const solution of [...new Set(rows.filter(row => row.scene === scene).map(row => row.solution))]) {
        const all = rows.filter(row => row.scene === scene && row.solution === solution);
        const good = all.filter(row => !row.detail.invalid);
        const gained = good.map(gainedOf);
        const rates = good.map((row, i) => gained[i] * 60 / Math.max(1, row.seconds));
        const lost = good.map(row => row.detail.damage ?? 0);
        console.log(`| ${scene} | ${solution} | ${good.length} | ${gained.join(' ')} | ${f(mean(rates))} ± ${f(sd(rates))} | ${good.filter(row => row.passed).length}/${good.length} | ${f(mean(lost), 1)} (${f(Math.max(0, ...lost), 1)}) | ${good.filter(row => row.died).length} | ${all.length - good.length || ''} |`);
    }
}
