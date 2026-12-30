// The End with whole agents, two versions side by side, each on an End of its own but of the same seed: through an end
// portal, from the platform over to the island, to the dead dragon. The model is played by a few plain rules, the same for every version: destroyCrystals
// until its text says that nothing is left (or it can do no more), then fightDragon, and back when the text names a
// crystal. It takes its time to answer, as a model does. What counts is read from the server.
//   node tests/agent/end_fight.js --server {server} --port {port} --mind {mind} --versions old=tmp/old,new=. --seeds 11,12
// --split: the seeds are dealt out among the versions instead of given to each, for many tries of one version.
// --what crystals: ends when the version says it is done with them. A death ends a try: keepInventory is off.
// One line of JSON a try goes to tmp/end/results.jsonl, and the agent's log beside it.

import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { appendFileSync, copyFileSync, mkdirSync } from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { startAgent } from './harness.js';
import { sleep } from './site.js';
import { serverWithEnds, makeEnd, dropEnd } from './end_world.js';
import { codeState } from './end_state.js';

const argv = yargs(hideBin(process.argv)).option('server', { type: 'string' }).option('port', { type: 'number' }).option('mind', { type: 'number' })
    .option('versions', { type: 'string', default: 'old=tmp/old,new=.' }).option('seeds', { type: 'string' }).option('what', { type: 'string', default: 'end' })
    .option('difficulty', { type: 'string', default: 'normal' }).option('minutes', { type: 'number', default: 9.3, describe: 'for all of it, from the start of this program' })
    .option('blind', { type: 'boolean', default: false, describe: 'without crystals; the bot is walled in at the first landing, so that the dragon never sees it' })
    .option('fireballs', { type: 'boolean', default: false, describe: 'without crystals; one more fireball, into its pit, after each time the dragon has taken off' })
    .option('split', { type: 'boolean', default: false })
    .option('arrows', { type: 'number', default: 28 }).option('limit', { type: 'number', default: 0, describe: 'minutes for one try, from the arrival; 0: until the program is over' }).option('think', { type: 'number', default: 6 }).option('least', { type: 'number', default: 150, describe: 'no new try with fewer seconds left' }).parse();
process.env.NODE_OPTIONS = `--import=${pathToFileURL(path.resolve('tests/agent/end_trace.mjs')).href}`; // what hurt it, in its log
const BEGAN = Date.now(), left = () => argv.minutes * 60 - (Date.now() - BEGAN) / 1000;
const { rcon } = await serverWithEnds(argv.server);
const run = (command) => rcon.run(command);
mkdirSync('tmp/end', { recursive: true });
await run(`difficulty ${argv.difficulty}`);
await run('gamerule keepInventory false');
await run('gamerule sendCommandFeedback true');
await run('scoreboard objectives add end_deaths deathCount');
await run('scoreboard objectives add end_shots minecraft.used:minecraft.bow');

/** One try of one version on one End. */
async function tryEnd(session, label, seed, world) {
    const { agent } = session, NAME = agent.name;
    const inWorld = (command) => run(`execute in minecraft:${world} ${command}`);
    const number = async (field) => Number((await run(`data get entity ${NAME} ${field}`)).match(/(-?[\d.]+)[a-z]?\s*$/i)?.[1] ?? NaN);
    const score = async (name) => Number((await run(`scoreboard players get ${NAME} ${name}`)).match(/has (\d+)/)?.[1] ?? 0);
    const row = { label, what: argv.what, difficulty: argv.difficulty, seed, at: new Date().toISOString(), crystals_gone: null, crystals_said: null, dragon_dead: null,
        turn: process.env.END_TURN ?? null, kind: argv.fireballs ? 'fireballs' : argv.blind ? 'blind' : argv.what === 'end' ? 'whole' : argv.what, code: codeState(), deaths: 0, low: 20, crystals_left: 10, dragon: 200, commands: [], trace: [] };
    // written down when it begins: a try that is cut off is in the list too
    appendFileSync('tmp/end/begun.jsonl', JSON.stringify({ turn: row.turn, kind: row.kind, label, seed, at: row.at, code: row.code }) + '\n');
    await makeEnd(rcon, world, seed);
    await inWorld('run forceload add -48 -48 47 47');
    await run(`gamemode creative ${NAME}`);
    await sleep(3000);
    // before an open portal high up in the overworld, that leads to this End
    const gx = 3000 + 40 * 'abcd'.indexOf(world.at(-2)), over_world = (command) => run(`execute in minecraft:overworld run ${command}`);
    await over_world(`tp ${NAME} ${gx}.5 201 3005.5`);
    await sleep(1500);
    await over_world(`fill ${gx - 7} 199 2993 ${gx + 7} 200 3007 stone`);
    await over_world(`fill ${gx - 1} 200 2999 ${gx + 1} 200 3001 end_portal`);
    await over_world(`tp ${NAME} ${gx}.5 201 3005.5`);
    await run(`manyends gate ${NAME} ${world}`);
    await run(`clear ${NAME}`);
    // what a run carries by then: iron armour, a bow, a sword of diamond, two pickaxes, blocks, food and a bucket
    for (const [slot, piece] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) await run(`item replace entity ${NAME} armor.${slot} with ${piece}`);
    await run(`item replace entity ${NAME} weapon.offhand with shield`);
    for (const item of ['diamond_sword', 'bow', `arrow ${argv.arrows}`, 'iron_pickaxe', 'iron_pickaxe', 'water_bucket', 'cooked_beef 24', 'cobblestone 64', 'cobblestone 64', 'cobblestone 40', 'dirt 8']) await run(`give ${NAME} ${item}`);
    await run(`effect give ${NAME} instant_health 1 10 true`);
    await run(`effect give ${NAME} saturation 1 10 true`);
    await sleep(3500);
    await run(`scoreboard players set ${NAME} end_deaths 0`);
    await run(`scoreboard players set ${NAME} end_shots 0`);
    await run(`gamemode survival ${NAME}`);

    let start = Date.now(), arrived = false; // the time counts from the arrival
    const secs = () => Math.round((Date.now() - start) / 1000), over_time = () => left() < 12 || argv.limit > 0 && arrived && secs() > argv.limit * 60;
    let over = false;
    const watching = (async () => {
        while (!over) {
            try {
                if (!arrived) {
                    if (!(await run(`data get entity ${NAME} Dimension`)).includes(world)) { row.deaths = await score('end_deaths'); await sleep(150); continue; }
                    arrived = true; start = Date.now();
                }
                const health = await number('Health');
                if (health > 0) row.low = Math.min(row.low, Math.round(health * 10) / 10);
                const pos = (await run(`data get entity ${NAME} Pos`)).match(/\[(.*)\]/)?.[1].split(',').map(v => Math.round(parseFloat(v))) ?? [];
                row.deaths = await score('end_deaths');
                const reply = await inWorld('if entity @e[type=end_crystal,x=0,y=80,z=0,distance=..90]');
                row.crystals_left = /passed/i.test(reply) ? Number(reply.match(/count: (\d+)/i)?.[1] ?? 1) : 0;
                if (row.crystals_left === 0) row.crystals_gone ??= secs();
                const health_of = (await inWorld('run data get entity @e[type=ender_dragon,x=0,y=80,z=0,distance=..400,limit=1] Health')).match(/([\d.]+)f/)?.[1];
                const phase = (await inWorld('run data get entity @e[type=ender_dragon,x=0,y=80,z=0,distance=..400,limit=1] DragonPhase')).match(/(\d+)\s*$/)?.[1];
                if (health_of) row.dragon = Math.round(Number(health_of));
                if (phase === '9') { row.dragon = 0; row.dragon_dead ??= secs(); }
                // killed while it sits it dies on the spot and no selector finds it any more: ten seconds later the exit portal opens
                if (!health_of && row.crystals_gone != null) for (let y = 58; y <= 68 && row.dragon_dead === null; y++) if (/passed/i.test(await inWorld(`if block 1 ${y} 0 end_portal`))) { row.dragon = 0; row.dragon_dead = secs() - 10; }
                row.trace.push([secs(), ...pos, Math.round(health), row.crystals_left, row.dragon, Number(phase)]);
            } catch (err) { /* the next time */ }
            await sleep(900);
        }
    })();
    const ended = () => over_time() || row.deaths > 0 || row.dragon_dead !== null;

    /** Gives a command and waits for its output. Null when the try is over. */
    const give = async (command) => {
        const from = agent.outputs.length, begun = secs(), name = command.match(/!(\w+)/)[1];
        const restarts = () => (session.readLog().match(/exited with code/g) ?? []).length, before = restarts();
        agent.command(command);
        while (!ended()) {
            await sleep(300);
            // the real player is told of it and gives its command again
            if (restarts() > before) { row.restarts = (row.restarts ?? 0) + 1; row.commands.push(`${begun}-${secs()} ${command}: THE PROCESS OF THE BOT BEGAN ANEW`); await sleep(8000); return ''; }
            const out = agent.outputs.slice(from).find(o => /Action output|INTERRUPTED|was stopped|ended by/i.test(o) || o.length > 60 && !o.startsWith('*used') && o.includes(name));
            if (out) { row.commands.push(`${begun}-${secs()} ${command}: ${out.replace(/Found (a path that breaks no blocks|non-destructive path|destructive path)\.\s*/g, '').replace(/\s+/g, ' ').slice(-450)}`); return out; }
        }
        row.commands.push(`${begun}-${secs()} ${command}: ${row.deaths ? 'DIED' : row.dragon_dead !== null ? 'dragon dead' : 'time over'}`);
        return null;
    };
    await give('!enterEndPortal(true, true)');
    row.crossed = arrived && !row.deaths ? secs() : null;
    let over_now = false;
    if (argv.fireballs && !ended()) {
        await inWorld('run kill @e[type=end_crystal]');
        await inWorld(`positioned 12 90 0 positioned over motion_blocking run tp ${NAME} 12.5 ~ 0.5`);
        await sleep(1500);
        row.fireballs = 0; row.drops = [];
        const throwing = (async () => {
            for (let due = true, still = 0, before = null; !ended() && !over_now; await sleep(500)) {
                const [t, x, y, z, , , , phase] = row.trace.at(-1) ?? [];
                if (phase >= 3 && phase <= 7) { due = true; still = 0; continue; }
                still = before === `${x},${y},${z}` ? still + 1 : 0; before = `${x},${y},${z}`;
                const at = Math.max(Math.abs(x), Math.abs(z));
                if (!due || still < 6 || at < 4 || at > 8) continue; // three seconds in one place, in a pit
                due = false; row.fireballs++; row.drops.push(t);
                await run(`execute as ${NAME} at @s run summon dragon_fireball ~ ~12 ~ {Motion:[0.0,-0.8,0.0],acceleration_power:0.1}`);
            }
        })();
        while (!ended()) { if (/dragon is dead/.test(await give('!fightDragon(8, true)') ?? '')) { over_now = true; await sleep(12000); } await sleep(2000); } // (without a pause the server throws it out for spam)
        await throwing;
    }
    if (argv.blind && !ended()) {
        await inWorld('run kill @e[type=end_crystal]');
        // in the open until the dragon comes down: one that wants to shoot at a player it can not see follows it for ever
        const phase = async () => Number((await inWorld('run data get entity @e[type=ender_dragon,x=0,y=80,z=0,distance=..400,limit=1] DragonPhase')).match(/(\d+)\s*$/)?.[1]);
        const until = async (is) => { while (!ended() && !is(await phase())) { await run(`effect give ${NAME} instant_health 1 10 true`); await sleep(150); } };
        await inWorld(`positioned 12 90 0 positioned over motion_blocking run tp ${NAME} 12.5 ~ 0.5`);
        await sleep(1500);
        const [bx, by, bz] = (await run(`data get entity ${NAME} Pos`)).match(/\[(.*)\]/)[1].split(',').map(v => Math.floor(parseFloat(v)));
        await until(p => p === 3);
        await inWorld(`run fill ${bx - 1} ${by - 1} ${bz - 1} ${bx + 1} ${by + 2} ${bz + 1} bedrock`);
        await inWorld(`run fill ${bx} ${by} ${bz} ${bx} ${by + 1} ${bz} air`);
        await inWorld(`run tp ${NAME} ${bx}.5 ${by} ${bz}.5`);
        await until(p => p === 6);
        const looks = Date.now();
        await until(p => p !== 6);
        row.blind_look = Math.round((Date.now() - looks) / 100) / 10; // five seconds: it saw nobody
        await inWorld(`run fill ${bx - 1} ${by} ${bz - 1} ${bx + 1} ${by + 2} ${bz + 1} air`);
        row.blind_from = secs();
        while (!ended()) { if (/dragon is dead/.test(await give('!fightDragon(8, true)') ?? '')) { over_now = true; await sleep(12000); } await sleep(2000); } // (without a pause the server throws it out for spam)
    }
    for (let tries = 0; !ended() && arrived;) {
        const out = await give('!destroyCrystals');
        if (out === null) break;
        const done = /None is left|All 10/.test(out);
        if (done) row.crystals_said ??= secs();
        await sleep(argv.think * 1000);
        if (argv.what === 'crystals') { if (done || ++tries >= 4) break; continue; }
        if (!done && ++tries % 4) continue;
        if (await give(`!fightDragon(8${done || label.startsWith('old') ? '' : ', true'})`) === null) break;
        await sleep(argv.think * 1000);
    }
    await sleep(1200);
    over = true;
    await watching;
    row.seconds = secs();
    row.result = row.dragon_dead !== null && !row.deaths ? 'won' : row.deaths ? 'died' : 'dragon alive when the time was over';
    row.code_at_end = codeState();
    row.shots = await score('end_shots');
    copyFileSync(session.log_path, `tmp/end/${label}-${seed}-${Date.now()}.log`);
    if (row.deaths) row.death = (session.readLog().match(/You died: [^\n]{0,160}/g) ?? []).pop() ?? null;
    agent.command('!stop');
    appendFileSync('tmp/end/results.jsonl', JSON.stringify(row) + '\n');
    const { trace, ...shown } = row;
    console.log(JSON.stringify(shown, null, 1));
    console.log(trace.filter((_, i) => i % 5 === 0).map(t => t.join(',')).join(' | '));
    await run(`gamemode creative ${NAME}`);
    await run(`execute in minecraft:overworld run tp ${NAME} 3000 200 3000`);
    await sleep(2500);
    await dropEnd(rcon, world);
}

const seeds = argv.seeds.split(',').map(Number);
await Promise.all(argv.versions.split(',').map(async (version, nr, { length: count }) => {
    const [label, dir] = version.split('='), letter = 'abcd'[nr];
    await sleep(nr * 1500);
    const session = await startAgent({ name: `end_${letter}`, port: argv.mind + nr, host: '127.0.0.1', mc_port: argv.port, root: path.resolve(dir), view: 8,
        modes: { self_preservation: true, unstuck: true, self_defense: true, item_collecting: true, elbow_room: true, door_closing: true } });
    const mine = argv.split ? seeds.filter((_, i) => i % count === nr) : seeds;
    for (let i = 0; i < mine.length && left() > argv.least; i++)
        await tryEnd(session, label, mine[i], `the_end_${letter}${i}`).catch(err => console.log(`${label} ${mine[i]}: the test itself failed: ${err.stack}`));
    await session.stop().catch(() => {});
}));
rcon.close();
process.exit(0);
