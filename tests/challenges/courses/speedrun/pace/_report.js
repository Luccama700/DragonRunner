// The seconds of one or more runs of the pace scenes, a line for each scene and solution.
//   node tests/challenges/courses/speedrun/pace/_report.js <results folder> ...
import process from 'process';
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { challenge_root } from '../../../lib/solution.js';

const rows = process.argv.slice(2).flatMap(arg => {
    const at = [arg, path.join(challenge_root, 'results', arg)].find(existsSync);
    return readFileSync(path.join(at, 'results.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
});
console.log('| scene | solution | tries | done | seconds, each | mean | answers of the model |\n|---|---|---|---|---|---|---|');
for (const key of [...new Set(rows.map(row => `${row.scene}|${row.solution}`))].sort()) {
    const all = rows.filter(row => `${row.scene}|${row.solution}` === key), good = all.filter(row => !row.detail.invalid);
    const mean = (v) => v.length ? (v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) : '-';
    console.log(`| ${key.replace('|', ' | ')} | ${good.length}${all.length > good.length ? ` (${all.length - good.length} invalid)` : ''} | ${good.filter(row => row.passed).length} | ${good.map(row => row.seconds + (row.passed ? '' : '!')).join(' ')} | ${mean(good.map(row => row.seconds))} | ${mean(good.map(row => row.turns))} |`);
}
