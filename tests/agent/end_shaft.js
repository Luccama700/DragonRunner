// Measures on a server, away from the island and without a dragon: how many arrows shot nearly straight up out of a shaft
// one block wide and three deep come down through the roof of a cage on to its crystal, against the same from the open
// ground; what an angry enderman at the rim does to the bot down there; and whether snowballs and eggs break a crystal.
//   node tests/agent/end_shaft.js --server slot1 --port 55931 --arrows 24

import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { appendFileSync, mkdirSync } from 'fs';
import { Vec3 } from 'vec3';
import { serverNamed } from '../challenges/lib/servers.js';
import { rconOf } from './end_world.js';
import { connect, sleep, waitFor } from './site.js';
import { lobAt } from '../../src/agent/library/end.js';

const argv = yargs(hideBin(process.argv)).option('server', { type: 'string' }).option('port', { type: 'number' }).option('arrows', { type: 'number', default: 24 }).parse();
const rcon = await rconOf(serverNamed(argv.server));
const bot = await connect({ port: argv.port, name: 'skill_tester' });
const me = bot.username, run = (command) => rcon.run(command), inEnd = (command) => run(`execute in minecraft:the_end run ${command}`);
const X = 3000, Y = 60, Z = 3000, TOP = Y + 20; // the ground's top block is at Y - 1, a cage stands some 20 over it
const note = (row) => { console.log(JSON.stringify(row)); mkdirSync('tmp/end', { recursive: true }); appendFileSync('tmp/end/shaft.jsonl', JSON.stringify(row) + '\n'); };

async function cage() {
    await inEnd(`fill ${X - 2} ${TOP} ${Z - 2} ${X + 2} ${TOP + 3} ${Z + 2} iron_bars hollow`);
    await inEnd(`fill ${X - 1} ${TOP} ${Z - 1} ${X + 1} ${TOP + 2} ${Z + 1} air`);
    await inEnd(`fill ${X - 2} ${Y} ${Z - 2} ${X + 2} ${TOP - 1} ${Z + 2} obsidian`);
    await inEnd(`setblock ${X} ${TOP} ${Z} bedrock`);
    await inEnd(`summon end_crystal ${X}.5 ${TOP + 1} ${Z}.5`);
}
const crystal = () => Object.values(bot.entities).find(e => e.name === 'end_crystal' && Math.abs(e.position.x - X) < 3);
const give = async (...items) => { await run(`clear ${me}`); for (const item of items) await run(`give ${me} ${item}`); await sleep(400); };

await run('difficulty normal');
await run(`gamemode creative ${me}`);
await inEnd(`tp ${me} ${X} ${Y + 4} ${Z + 12}`);
await sleep(4000);
await inEnd(`fill ${X - 24} ${Y - 6} ${Z - 24} ${X + 24} ${Y - 1} ${Z + 24} end_stone`);
await inEnd(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..120]`);
await cage();
await waitFor(crystal, 8000, 'the crystal');
await give('bow', 'arrow 64');

let shots = { shaft: 0, open: 0 }, hits = { shaft: 0, open: 0 };
const spots = [8, 11, 14, 18].flatMap(out => [[out, 0], [0, out], [-out, 0]]);
for (let i = 0; i < argv.arrows; i++) {
    const way = i % 2 ? 'open' : 'shaft', [a, b] = spots[Math.floor(i / 2) % spots.length], feet = new Vec3(X + a + 0.5, way === 'shaft' ? Y - 3 : Y, Z + b + 0.5);
    if (!crystal()) { await cage(); await sleep(400); }
    await inEnd(`fill ${X + a} ${Y - 3} ${Z + b} ${X + a} ${Y - 1} ${Z + b} ${way === 'shaft' ? 'air' : 'end_stone'}`);
    await inEnd(`tp ${me} ${feet.x} ${feet.y} ${feet.z}`);
    await run(`gamemode survival ${me}`);
    await sleep(900);
    const target = crystal(), aim = target && lobAt(bot, target, bot.entity.position);
    if (!aim) { note({ way, off: Math.hypot(a, b), aim: null, at: String(bot.entity.position) }); continue; }
    await bot.equip(bot.registry.itemsByName.bow.id, 'hand');
    await bot.look(aim.yaw, aim.pitch, true);
    bot.activateItem();
    await sleep(1150);
    bot.deactivateItem();
    shots[way]++;
    let hit = false;
    for (let t = 0; t < aim.ticks + 20 && !hit; t++) { await sleep(50); hit = !bot.entities[target.id]; }
    if (hit) hits[way]++;
    note({ way, off: Math.hypot(a, b), hit, health: Math.round(bot.health) });
}
console.log(`arrows through the roof: from the shaft ${hits.shaft} of ${shots.shaft}, from open ground ${hits.open} of ${shots.open}`);

// an angry enderman at the rim, 20 s each depth
for (const deep of [2, 3]) {
    const x = X + 16, z = Z + 16;
    await inEnd(`fill ${x} ${Y - 3} ${z} ${x} ${Y - 1} ${z} end_stone`);
    await inEnd(`fill ${x} ${Y - deep} ${z} ${x} ${Y - 1} ${z} air`);
    await inEnd(`tp ${me} ${x}.5 ${Y - deep} ${z}.5`);
    await give('diamond_sword');
    await run(`gamemode survival ${me}`);
    await run(`effect give ${me} instant_health 1 10 true`);
    await inEnd(`summon enderman ${x + 2}.5 ${Y} ${z}.5 {Tags:["rim"]}`);
    await sleep(600);
    await inEnd(`damage @e[tag=rim,limit=1] 1 minecraft:player_attack by ${me}`);
    let low = 20, near = 99;
    for (let t = 0; t < 200; t++) { await sleep(100); low = Math.min(low, bot.health); const e = Object.values(bot.entities).find(q => q.name === 'enderman' && q.position.distanceTo(bot.entity.position) < 30); if (e) near = Math.min(near, e.position.distanceTo(bot.entity.position)); }
    note({ enderman_at_rim: deep, lowest_health: low, nearest: Math.round(near * 10) / 10 });
    await inEnd('kill @e[tag=rim]');
}

// what else breaks a crystal: thrown at one in the open, 4 blocks off
for (const item of ['snowball', 'egg', 'arrow']) {
    const x = X - 16, z = Z - 16;
    await inEnd(`kill @e[type=end_crystal,x=${x},y=${Y},z=${z},distance=..6]`);
    await inEnd(`summon end_crystal ${x}.5 ${Y} ${z}.5`);
    await run(`gamemode creative ${me}`);
    await inEnd(`tp ${me} ${x}.5 ${Y} ${z + 7}.5`);
    await give(item === 'arrow' ? 'bow' : `${item} 16`, 'arrow 8');
    await sleep(700);
    const there = () => Object.values(bot.entities).find(e => e.name === 'end_crystal' && Math.abs(e.position.x - x) < 2 && Math.abs(e.position.z - z) < 2);
    let throws = 0;
    for (; throws < 5 && there(); throws++) {
        await bot.equip(bot.registry.itemsByName[item === 'arrow' ? 'bow' : item].id, 'hand');
        await bot.lookAt(new Vec3(x + 0.5, Y + 1.3, z + 0.5), true);
        await sleep(100);
        bot.activateItem();
        if (item === 'arrow') { await sleep(1150); bot.deactivateItem(); }
        await sleep(900);
    }
    note({ thrown: item, throws, broke: !there() });
}
await run(`gamemode creative ${me}`);
await run(`clear ${me}`);
await inEnd(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..60]`);
await inEnd(`fill ${X - 24} ${Y - 6} ${Z - 24} ${X + 24} ${Y - 1} ${Z + 24} air`);
await inEnd(`fill ${X - 2} ${Y} ${Z - 2} ${X + 2} ${TOP + 3} ${Z + 2} air`);
await run(`execute in minecraft:overworld run tp ${me} 0 200 0`);
await sleep(800);
bot.quit(); rcon.close();
process.exit(0);
