// Two angry endermen at a bot in iron on normal, on end stone away from the island, without a dragon: what each answer
// costs it. water: it pours its bucket at its feet and stands in it. sword: it hits back. both: it hits back from the water.
// (Three blocks up on blocks of its own, and down at them with the sword: dead in four tries of four, on the way up.)
//   node tests/agent/end_endermen.js --server slot1 --port 55931 --tries 5

import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { appendFileSync, mkdirSync } from 'fs';
import { serverNamed } from '../challenges/lib/servers.js';
import { rconOf } from './end_world.js';
import { connect, sleep } from './site.js';
import { fendOff } from '../../src/agent/library/end.js';

const argv = yargs(hideBin(process.argv)).option('server', { type: 'string' }).option('port', { type: 'number' }).option('tries', { type: 'number', default: 5 }).option('secs', { type: 'number', default: 25 }).parse();
const rcon = await rconOf(serverNamed(argv.server));
const bot = await connect({ port: argv.port, name: 'skill_tester' });
bot.modes.isPaused ??= () => false;
const me = bot.username, run = (command) => rcon.run(command), inEnd = (command) => run(`execute in minecraft:the_end run ${command}`);
const X = 3000, Y = 60, Z = 3000, WAYS = { water: { water: true, strike: false }, sword: { water: false, strike: true }, both: { water: true, strike: true } };
await run('difficulty normal');
await run('gamerule doMobSpawning false');
await run(`gamemode creative ${me}`);
await inEnd(`tp ${me} ${X} ${Y + 4} ${Z}`);
await sleep(4000);
await inEnd(`forceload add ${X - 80} ${Z - 80} ${X + 80} ${Z + 80}`); // they teleport out of sight and come back in the next try
await run('kill @e[type=enderman]');
await inEnd(`fill ${X - 24} ${Y - 5} ${Z - 24} ${X + 24} ${Y - 1} ${Z + 24} end_stone`);
const sums = {};
let odd = 0;
for (let i = 0; i < argv.tries * 3; i++) {
    const way = Object.keys(WAYS)[i % 3];
    await run(`gamemode creative ${me}`);
    for (let k = 0; k < 5; k++) { await run('kill @e[type=enderman]'); await sleep(300); }
    await inEnd(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..120]`);
    await inEnd(`fill ${X - 24} ${Y} ${Z - 24} ${X + 24} ${Y + 6} ${Z + 24} air`);
    await run(`clear ${me}`);
    for (const [slot, piece] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) await run(`item replace entity ${me} armor.${slot} with ${piece}`);
    for (const item of ['diamond_sword', 'water_bucket', 'bow', 'cobblestone 64']) await run(`give ${me} ${item}`);
    await run(`effect give ${me} saturation 1 10 true`);
    await inEnd(`tp ${me} ${X}.5 ${Y} ${Z}.5`);
    await run(`gamemode survival ${me}`);
    await run(`effect give ${me} instant_health 1 10 true`);
    await sleep(1200);
    bot.end_water = null; bot.output = ''; bot.interrupt_code = false;
    let deaths = 0, hits = 0, low = 20, last = bot.health, lost = 0;
    const died = () => { deaths++; }, health = () => { if (bot.health < last) { hits++; lost += last - bot.health; } last = bot.health; low = Math.min(low, bot.health); };
    bot.on('death', died); bot.on('health', health);
    for (const [a, b] of [[4, 0], [-3, 3]]) await inEnd(`summon enderman ${X + a}.5 ${Y} ${Z + b}.5 {Tags:["foe"]}`);
    await sleep(300);
    await inEnd(`execute as @e[tag=foe] run damage @s 1 minecraft:player_attack by ${me}`);
    const start = Date.now(), alive = async () => Number((await inEnd('execute if entity @e[tag=foe]')).match(/count: (\d+)/i)?.[1] ?? (/passed/i.test(await inEnd('execute if entity @e[tag=foe]')) ? 1 : 0));
    let foes = await alive(), checked = 0;
    const begun = foes;
    if (begun !== 2) { console.log(`not counted: ${begun} foes at the start`); bot.removeListener('death', died); bot.removeListener('health', health); i--; if (++odd > 6) break; continue; }
    while (Date.now() - start < argv.secs * 1000 && !deaths && foes) {
        await fendOff(bot, 3000, null, WAYS[way]);
        await sleep(50);
        if (Date.now() - checked > 1000) { foes = await alive(); checked = Date.now(); }
    }
    bot.removeListener('death', died); bot.removeListener('health', health);
    const row = { way, secs: Math.round((Date.now() - start) / 1000), hits, lost: Math.round(lost), low: Math.round(low * 10) / 10, deaths, foes_left: foes };
    console.log(JSON.stringify(row));
    mkdirSync('tmp/end', { recursive: true }); appendFileSync('tmp/end/endermen.jsonl', JSON.stringify(row) + '\n');
    const s = sums[way] ??= { tries: 0, hits: 0, lost: 0, deaths: 0, killed: 0 }; s.tries++; s.hits += hits; s.lost += row.lost; s.deaths += deaths; s.killed += 2 - foes;
    if (deaths) { await sleep(2500); await run(`gamemode creative ${me}`); await inEnd(`tp ${me} ${X} ${Y + 4} ${Z}`); await sleep(2500); }
}
console.log('sums', JSON.stringify(sums));
await run(`gamemode creative ${me}`); await run(`clear ${me}`); await run('gamerule doMobSpawning true'); await inEnd(`forceload remove ${X - 80} ${Z - 80} ${X + 80} ${Z + 80}`);
await inEnd(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..60]`);
await inEnd(`fill ${X - 24} ${Y - 5} ${Z - 24} ${X + 24} ${Y + 2} ${Z + 24} air`);
await run(`execute in minecraft:overworld run tp ${me} 0 200 0`);
await sleep(800); bot.quit(); rcon.close(); process.exit(0);
