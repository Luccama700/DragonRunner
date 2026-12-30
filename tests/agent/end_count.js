// One turn of the count of whole Ends: first the parts that were faulty, then, only when these are good, new worlds.
//   node tests/agent/end_count.js --server {server} --port {port} --mind {mind} --parts 604,606 --worlds 703,704
//
// THE PARTS ARE GOOD when all of this holds, and nothing else is asked:
//   - the fall into the portal: every try gets onto the island, and none strays more than 10 blocks off the way there
//   - the fights with extra fireballs: in each the dragon is dead within 8 minutes, no death, health never under 4
// The program decides that itself, before the new worlds begin. If they begin they count, both, however they end.
//
// A WHOLE END IS WON when the dragon is dead within 12 minutes from the arrival and the bot has not died: normal, 20 health,
// items dropping, 28 arrows. Dead, or the dragon alive after that: lost. A pair begins only with time for 12 minutes.
// Cut off by something outside (server or test ended from elsewhere): no result; that world may be played again.
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { spawnSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { codeState } from './end_state.js';

const argv = yargs(hideBin(process.argv)).option('server', { type: 'string' }).option('port', { type: 'number' }).option('mind', { type: 'number' })
    .option('parts', { type: 'string', default: '' }).option('worlds', { type: 'string', default: '' }).option('total', { type: 'number', default: 24.3 }).parse();
const began = Date.now(), left = () => argv.total - (Date.now() - began) / 60000;
const code = codeState(), name = code.head.slice(0, 7), turn = `${name}-${new Date().toISOString()}`;
console.log(`TURN ${turn} | folder ${code.folder} | changed: ${code.status || 'nothing'}`);
if (code.status) { console.log('The folder differs from its commit: nothing is played.'); process.exit(1); }
const on = ['--server', argv.server, '--port', String(argv.port)], env = { ...process.env, END_TURN: turn };
const run = (file, ...more) => spawnSync('node', [`tests/agent/${file}`, ...on, ...more], { stdio: 'inherit', env });
const rows = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []).filter(row => row.turn === turn);
const fight = (seeds, minutes, ...more) => run('end_fight.js', '--mind', String(argv.mind), '--versions', `${name}=.,${name}=.`, '--split', '--seeds', seeds, '--minutes', minutes.toFixed(1), ...more);

if (argv.parts) {
    const seeds = argv.parts.split(',');
    run('end_through.js', '--seeds', `${seeds[0]},701`, '--tries', '2', '--name', name);
    fight(argv.parts, 9, '--fireballs', '--limit', '8');
    const through = rows('tmp/end/through.jsonl'), fights = rows('tmp/end/results.jsonl').filter(row => row.kind === 'fireballs');
    const good = [through.length === 4 && through.every(t => t.on_island && t.off <= 10),
        fights.length === seeds.length && fights.every(f => f.result === 'won' && f.low >= 4)];
    console.log(`PARTS portal ${good[0] ? 'good' : 'NOT GOOD'} (${through.filter(t => t.on_island && t.off <= 10).length} of ${through.length}) | fireballs ${good[1] ? 'good' : 'NOT GOOD'} (${fights.map(f => `${f.seed} ${f.result} low ${f.low}`).join(', ')})`);
    if (!good.every(Boolean)) { console.log('The new worlds are not played.'); process.exit(0); }
}
const worlds = argv.worlds.split(',').filter(Boolean); // none: only the parts
while (worlds.length) {
    if (left() < 13.5) { console.log(`Not begun, too little time: ${worlds.join(', ')}`); break; }
    const pair = worlds.splice(0, 2);
    fight(pair.join(','), Math.min(left(), 14), '--what', 'end', '--limit', '12');
    for (const row of rows('tmp/end/results.jsonl').filter(r => r.kind === 'whole' && pair.includes(String(r.seed))))
        console.log(`WHOLE ${row.seed} | ${row.result} | dragon ${row.dragon_dead ?? `alive at ${row.dragon}`} | low ${row.low} | arrows ${row.shots} | crystals left ${row.crystals_left} | restarts ${row.restarts ?? 0} | ${row.code.head.slice(0, 7)}, changed at the end: ${row.code_at_end.status || 'nothing'}`);
}
const whole = rows('tmp/end/results.jsonl').filter(row => row.kind === 'whole'), won = whole.filter(row => row.result === 'won').map(row => row.dragon_dead).sort((a, b) => a - b);
if (whole.length) console.log(`THIS TURN won ${won.length} of ${whole.length}, seconds from the arrival to the dead dragon: ${won.join(', ') || 'none'}`);
process.exit(0);
