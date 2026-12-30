// DragonRunner: starts one speedrun try with a ready profile and its settings:
//   node run.js            (4.8.1, the setup of the record run)
//   node run.js --print    shows what it would start, and starts nothing
// It does what this does by hand: SETTINGS_JSON=<runs/run-4.8.1.settings.json> node main.js --profiles ./runs/run-4.8.1.json
// Settings of your own (another port, say) go in the settings file. The memory of a try is in bots/<name>: delete it before the next one.
import { spawn } from 'child_process';
import { existsSync, readFileSync } from 'fs';

const version = process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? '4.8.1';
const profile = `./runs/run-${version}.json`, settings_file = `./runs/run-${version}.settings.json`;
if (!existsSync(profile) || !existsSync(settings_file)) { console.error(`No run files for "${version}". There is: 4.8.1 (4.9 is on the branch "4.9")`); process.exit(1); }
if (!existsSync('./keys.json') && !process.env.ANTHROPIC_API_KEY) { console.error('No keys.json: copy keys.example.json to keys.json and put your ANTHROPIC_API_KEY in it.'); process.exit(1); }
const settings = JSON.stringify(JSON.parse(readFileSync(settings_file, 'utf8')));
const name = JSON.parse(readFileSync(profile, 'utf8')).name;
if (existsSync(`./bots/${name}/memory.json`)) console.warn(`bots/${name} holds the memory of an earlier try. For a try that counts, stop this and delete that folder first.`);
if (process.argv.includes('--print')) { console.log(`SETTINGS_JSON=${settings}\nnode main.js --profiles ${profile}`); process.exit(0); }
spawn(process.execPath, ['main.js', '--profiles', profile], { stdio: 'inherit', env: { ...process.env, SETTINGS_JSON: settings } })
    .on('exit', code => process.exit(code ?? 0));
