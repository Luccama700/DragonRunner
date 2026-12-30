// A dragon's fireball into the pit that fightDragon has just dug, four deep and with no way out yet: what it costs the bot
// to get out of the cloud. old: jumping at the wall. new: up on a block of its own. Without a dragon, high in the overworld.
//   node tests/agent/end_pitcloud.js --server slot1 --port 55931 --tries 5

import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import Vec3 from 'vec3';
import { appendFileSync, mkdirSync } from 'fs';
import { serverNamed } from '../challenges/lib/servers.js';
import { rconOf } from './end_world.js';
import { connect, sleep } from './site.js';
import { quitPit } from '../../src/agent/library/end.js';

const argv = yargs(hideBin(process.argv)).option('server', { type: 'string' }).option('port', { type: 'number' }).option('tries', { type: 'number', default: 5 }).option('ways', { type: 'string', default: 'old,new' }).option('roof', { type: 'boolean', default: false, describe: 'the shaft just made wide at the bottom, the bot under the rock beside its middle' }).option('open', { type: 'boolean', default: false, describe: 'the finished pit, two deep and three wide with its step, and a cloud on the ground beside it' }).argv;
const rcon = await rconOf(serverNamed(argv.server));
const bot = await connect({ port: argv.port, name: 'skill_tester' });
bot.modes.isPaused ??= () => false;
bot.modes.setOn('self_preservation', true); // with the reflex for clouds, as in a run
const me = bot.username, run = (command) => rcon.run(command), here = (command) => run(`execute in minecraft:overworld run ${command}`);
const X = 3000, Z = 3000, F = 150; // the bot's feet, at the bottom
const cell = (out, up) => new Vec3(X - 6 + out, F + up, Z);
const pit = { side: [1, 0], floor: F, stand: new Vec3(X + 0.5, F, Z + 0.5), way_out: [cell(5, 1), cell(4, 1)] };
await run('difficulty normal');
await run(`gamemode creative ${me}`);
await here(`tp ${me} ${X} ${F + 20} ${Z}`);
await sleep(4000);
const clouds = () => Object.values(bot.entities).filter(e => e.name === 'area_effect_cloud' && e.position.distanceTo(bot.entity.position) < 12);
const sums = {};
for (let i = 0; i < argv.tries * argv.ways.split(',').length; i++) {
    const ways = argv.ways.split(','), way = ways[i % ways.length], open = argv.open;
    await run(`gamemode creative ${me}`);
    await here('kill @e[type=area_effect_cloud]');
    await here(`fill ${X - 9} ${F - 4} ${Z - 9} ${X + 9} ${F + 3} ${Z + 9} end_stone`);
    await here(`fill ${X - 9} ${F + 4} ${Z - 9} ${X + 9} ${F + 16} ${Z + 9} air`);
    await here(`fill ${X} ${F} ${Z} ${X} ${F + 3} ${Z} air`);
    if (open) {
        await here(`fill ${X - 9} ${F + 2} ${Z - 9} ${X + 9} ${F + 3} ${Z + 9} air`);
        await here(`fill ${X - 1} ${F} ${Z - 1} ${X + 1} ${F + 1} ${Z + 1} air`);
        await here(`fill ${X - 2} ${F + 1} ${Z} ${X - 1} ${F + 1} ${Z} air`);
    }
    if (argv.roof) await here(`fill ${X - 1} ${F} ${Z - 1} ${X + 1} ${F + 1} ${Z + 1} air`);
    await run(`clear ${me}`);
    for (const [slot, piece] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']]) await run(`item replace entity ${me} armor.${slot} with ${piece}`);
    for (const item of ['diamond_sword', 'iron_pickaxe', 'cobblestone 64']) await run(`give ${me} ${item}`);
    await run(`effect give ${me} saturation 1 10 true`);
    await here(`tp ${me} ${argv.roof ? X + 1 : X}.5 ${F} ${Z}.5`);
    await run(`gamemode survival ${me}`);
    await run(`effect give ${me} instant_health 1 10 true`);
    await sleep(1500);
    bot.output = ''; bot.interrupt_code = false;
    let deaths = 0, lost = 0, hits = 0, last = bot.health, from = null, out = null;
    const died = () => { deaths++; }, health = () => { if (bot.health < last) { hits++; lost += last - bot.health; } last = bot.health; };
    bot.on('death', died); bot.on('health', health);
    await here(`summon dragon_fireball ${X}.5 ${F + 14} ${Z}.5 {Motion:[0.0,-0.8,0.0],acceleration_power:0.1}`);
    const start = Date.now();
    while (Date.now() - start < 14000 && !deaths) {
        const on = clouds().some(c => c.position.y + 0.5 > bot.entity.position.y - 0.05 && c.position.y < bot.entity.position.y + 1.8 && Math.hypot(c.position.x - bot.entity.position.x, c.position.z - bot.entity.position.z) < Number(c.metadata?.[8] ?? 3));
        if (clouds().length) from ??= Date.now();
        if (on) { out = null; await quitPit(bot, pit, way === 'new'); } else if (from) out ??= Date.now();
        await sleep(50);
    }
    bot.removeListener('death', died); bot.removeListener('health', health);
    const row = { way, open, cloud: !!from, hits, lost: Math.round(lost), deaths, secs_to_out: from && out ? Math.round((out - from) / 100) / 10 : null, up: Math.round((bot.entity.position.y - F) * 10) / 10, aside: Math.round(Math.hypot(bot.entity.position.x - X - 0.5, bot.entity.position.z - Z - 0.5) * 10) / 10 };
    console.log(JSON.stringify(row));
    mkdirSync('tmp/end', { recursive: true }); appendFileSync('tmp/end/pitcloud.jsonl', JSON.stringify(row) + '\n');
    const s = sums[way] ??= { tries: 0, hits: 0, lost: 0, deaths: 0 }; s.tries++; s.hits += hits; s.lost += row.lost; s.deaths += deaths;
    if (deaths) { await sleep(2500); await run(`gamemode creative ${me}`); await here(`tp ${me} ${X} ${F + 20} ${Z}`); await sleep(2500); }
}
console.log('sums', JSON.stringify(sums));
await run(`gamemode creative ${me}`); await run(`clear ${me}`); await here('kill @e[type=area_effect_cloud]');
await here(`fill ${X - 9} ${F - 4} ${Z - 9} ${X + 9} ${F + 16} ${Z + 9} air`);
await sleep(500); bot.quit(); rcon.close(); process.exit(0);
