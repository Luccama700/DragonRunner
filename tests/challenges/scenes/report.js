// The danger scenes of one or more runs, as a table: how often each solution lived and went on, out of how many
// tries, and how soon it reacted.
//
//   node tests/challenges/scenes/report.js <results folder or .jsonl> ... [--seed practice|unseen]
//
// Practice and unseen seeds are never added up together. A pass rate has its 95% range behind it (Wilson): with ten
// tries it is wide, and two solutions whose ranges overlap much have not been told apart.

import process from 'process';
import { existsSync, readFileSync, statSync } from 'fs';
import path from 'path';
import { challenge_root } from '../lib/solution.js';

const args = process.argv.slice(2);
const seed_at = args.indexOf('--seed');
const only = seed_at >= 0 ? args.splice(seed_at, 2)[1] : null;
const rows = args.flatMap(arg => {
    const at = [arg, path.join(challenge_root, 'results', arg)].find(existsSync);
    if (!at) throw new Error(`No results at ${arg}`);
    const file = statSync(at).isDirectory() ? path.join(at, 'results.jsonl') : at;
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.suite === 'scenes');
});
// a death itself has the model asked, a moment before the server's count of deaths is read: that is no asking in time
for (const { died, seconds, detail } of rows) if (died && detail.model_turn !== null && detail.model_turn > seconds - 0.5) Object.assign(detail, { model_turn: null, in_danger: false });
const median = (values) => { const v = values.filter(x => x !== null && x !== undefined).sort((a, b) => a - b); return v.length ? (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2 : null; };
const spread = (values, of) => {
    const v = values.filter(x => x !== null && x !== undefined);
    return v.length ? `${median(v).toFixed(1)} (${Math.min(...v)}-${Math.max(...v)})${v.length < of ? ` ${v.length}/${of}` : ''}` : 'never';
};
const wilson = (k, n) => {
    const z = 1.96, p = k / n, d = 1 + z * z / n, m = p + z * z / (2 * n), r = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
    return `${Math.round(100 * Math.max(0, (m - r) / d))}-${Math.round(100 * Math.min(1, (m + r) / d))}%`;
};
for (const word of [...new Set(rows.map(row => row.seed.replace(/\d+$/, '')))].filter(word => !only || word === only)) {
    const mine = rows.filter(row => row.seed.replace(/\d+$/, '') === word);
    console.log(`\n## Seeds "${word}"\n\n| scene | solution | passed | range | died | s to death | hp left | reaction s | model asked s | asked in the danger | not counted |\n|---|---|---|---|---|---|---|---|---|---|---|`);
    const notes = [];
    for (const scene of [...new Set(mine.map(row => row.scene))]) {
        const solutions = [...new Set(mine.filter(row => row.scene === scene).map(row => row.solution))];
        const rates = [];
        for (const solution of solutions) {
            const all = mine.filter(row => row.scene === scene && row.solution === solution);
            const good = all.filter(row => !row.detail.invalid), n = good.length;
            if (!n) { console.log(`| ${scene} | ${solution} | 0/0 | | | | | | | | ${all.length} |`); continue; }
            const passed = good.filter(row => row.passed).length, dead = good.filter(row => row.died), hit = good.filter(row => row.detail.danger);
            rates.push(passed / n);
            console.log(`| ${scene} | ${solution} | ${passed}/${n} | ${wilson(passed, n)} | ${dead.length} | ${dead.length ? spread(dead.map(row => row.seconds)) : '-'} | ${median(good.filter(row => !row.died).map(row => row.hp_left))?.toFixed(1) ?? '-'} | ${spread(hit.map(row => row.detail.reaction), hit.length)} | ${spread(hit.map(row => row.detail.model_turn), hit.length)} | ${hit.filter(row => row.detail.in_danger).length}/${hit.length} | ${all.length - n || ''} |`);
            if (hit.length < n) notes.push(`${scene}, ${solution}: the danger did not come in ${n - hit.length} of ${n} tries.`);
        }
        if (new Set(mine.filter(row => row.scene === scene).map(row => row.detail.version)).size > 1) notes.push(`${scene}: these tries were made with different versions of the scene or its rules. DO NOT compare them.`);
        if (rates.length && rates.every(rate => rate === 1)) notes.push(`${scene}: everybody passes every time. It tells nothing apart; it only guards against getting worse.`);
        if (rates.length && rates.every(rate => rate === 0)) notes.push(`${scene}: nobody has passed it. Until somebody does it tells nothing apart.`);
    }
    if (notes.length) console.log('\n' + notes.map(note => `- ${note}`).join('\n'));
}
