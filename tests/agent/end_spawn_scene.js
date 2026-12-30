// setSpawnNearPortal in the portal rooms of generated strongholds, from where openEndPortal leaves a bot: beside the
// frames of the open portal. Every try is another stronghold of the server's own seed.
//   node tests/agent/end_spawn_scene.js --server slot1 --port 55931 --code DIR --tries 8

import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { appendFileSync, mkdirSync } from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { Vec3 } from 'vec3';
import { serverNamed } from '../challenges/lib/servers.js';
import { rconOf } from './end_world.js';

const argv = yargs(hideBin(process.argv)).option('server', { type: 'string' }).option('port', { type: 'number' }).option('code', { type: 'string', default: '.' })
    .option('tries', { type: 'number', default: 8 }).option('from', { type: 'number', default: 0 }).option('die', { type: 'boolean', default: false, describe: 'then it dies in the End, and where it wakes is looked at' })
    .option('leave', { type: 'boolean', default: false, describe: 'with --die: out of the cell and through the portal by its own skill first, as in a run' })
    .option('fill', { type: 'boolean', default: false, describe: 'with --leave: it stands outside, and dirt fills every place by the bed' })
    .option('hollow', { type: 'boolean', default: false, describe: 'a closed cave slot in the rock by the room, that no way leads to' })
    .option('mobs', { type: 'string', default: '', describe: 'summoned beside it before it begins, like silverfish,silverfish,skeleton' })
    .option('label', { type: 'string', default: 'new' }).parse();
const code = (file) => import(pathToFileURL(path.resolve(argv.code, file)).href);
const { connect, sleep } = await code('tests/agent/site.js');
const skills = await code('src/agent/library/skills.js');
const spawn = await code('src/agent/library/end_spawn.js');

const rcon = await rconOf(serverNamed(argv.server));
const bot = await connect({ port: argv.port, name: 'skill_tester' });
bot.modes.isPaused ??= () => false;
const me = bot.username, run = (command) => rcon.run(command);
await run('difficulty normal');
await run('time set day');
const seen = new Set();
let good = 0, tries = 0;
const began = Date.now();
for (let i = argv.from; tries < argv.tries && i < argv.from + 40 && Date.now() - began < 500000; i++) {
    const angle = i * 2.4, r = 1500 + (i % 5) * 2600;
    const [x0, z0] = [Math.round(Math.cos(angle) * r), Math.round(Math.sin(angle) * r)];
    const [, x, z] = (await run(`execute positioned ${x0} 64 ${z0} run locate structure minecraft:stronghold`)).match(/\[(-?\d+), ~, (-?\d+)\]/) ?? [];
    if (x === undefined || seen.has(`${x},${z}`)) continue;
    seen.add(`${x},${z}`);
    await run(`gamemode spectator ${me}`);
    await run(`tp ${me} ${x} 20 ${z}`);
    await sleep(3000);
    await Promise.race([bot.waitForChunksToLoad(), sleep(8000)]);
    let frames = [];
    for (let t = 0; t < 12 && frames.length < 12; t++) { frames = bot.findBlocks({ matching: bot.registry.blocksByName.end_portal_frame.id, maxDistance: 160, count: 12 }); await sleep(700); }
    if (frames.length < 12) { console.log(`no portal room in sight at ${x}, ${z}`); continue; }
    const middle = spawn.middleOf(frames);
    await run(`tp ${me} ${middle.x} ${middle.y + 3} ${middle.z}`);
    await sleep(2500);
    for (const f of frames) { const b = bot.blockAt(f); await run(`setblock ${f.x} ${f.y} ${f.z} end_portal_frame[facing=${b.getProperties().facing},eye=true]`); }
    await run(`fill ${middle.x - 1} ${middle.y} ${middle.z - 1} ${middle.x + 1} ${middle.y} ${middle.z + 1} end_portal`);
    await run(`fill ${middle.x - 9} ${middle.y - 4} ${middle.z - 9} ${middle.x + 9} ${middle.y + 4} ${middle.z + 9} air replace spawner`);
    await run('kill @e[type=!player,distance=..200]').catch(() => {});
    // beside the frames, on whichever side there is a floor
    const solid = (p) => bot.blockAt(p)?.boundingBox === 'block';
    const places = [];
    for (let dx = -5; dx <= 5; dx++) for (let dz = -5; dz <= 5; dz++) for (let dy = -3; dy <= 1; dy++) {
        const p = new Vec3(middle.x + dx, middle.y + dy, middle.z + dz), ring = Math.max(Math.abs(dx), Math.abs(dz));
        if (ring >= 3 && ring <= 4 && solid(p.offset(0, -1, 0)) && ['air', 'cave_air'].includes(bot.blockAt(p)?.name) && !solid(p.offset(0, 1, 0))) places.push({ p, cost: ring * 3 + Math.abs(dy) });
    }
    if (!places.length) { console.log('nowhere to stand', x, z); continue; }
    if (argv.hollow) {
        // the cheapest places of all for a cell, and out of reach: what an ordinary cave beside a portal room gives
        const slots = [];
        for (let dx = -12; dx <= 12; dx++) for (let dz = -12; dz <= 12; dz++) for (let dy = 0; dy <= 2; dy++) for (const [a, b] of [[1, 0], [0, 1]]) {
            const from = new Vec3(middle.x + dx, middle.y + dy, middle.z + dz), to = from.offset(a * 8, 1, b * 8);
            if (Math.abs(to.x - middle.x) > 12 || Math.abs(to.z - middle.z) > 12) continue;
            let shut = true;
            for (let x = from.x - 1; x <= to.x + 1 && shut; x++) for (let y = from.y - 1; y <= to.y + 1 && shut; y++) for (let z = from.z - 1; z <= to.z + 1 && shut; z++) shut = solid(new Vec3(x, y, z)) && !/infested|gravel|sand/.test(bot.blockAt(new Vec3(x, y, z)).name);
            if (shut) slots.push({ from, to, off: Math.hypot(dx + a * 4, dz + b * 4) });
        }
        if (!slots.length) { console.log(`no room for a hollow at ${x}, ${z}: not counted`); continue; }
        const { from, to } = slots.sort((a, b) => a.off - b.off)[0];
        await run(`fill ${from.x} ${from.y} ${from.z} ${to.x} ${to.y} ${to.z} cave_air`);
    }
    const at = places.sort((a, b) => a.cost - b.cost)[0].p;
    await run(`tp ${me} ${at.x}.5 ${at.y} ${at.z}.5`);
    await run(`gamemode survival ${me}`);
    await run(`effect give ${me} instant_health 1 10 true`);
    await run(`clear ${me}`);
    for (const item of ['white_bed', 'cobblestone 64', 'cobblestone 64', 'dirt 6', 'iron_pickaxe', 'diamond_sword']) await run(`give ${me} ${item}`);
    await run(`spawnpoint ${me} ${x0} 200 ${z0}`);
    await sleep(1500);
    for (const mob of argv.mobs.split(',').filter(Boolean)) await run(`execute at ${me} run summon ${mob} ~ ~ ~ {PersistenceRequired:1b,Tags:["bed_test"]}`);
    bot.output = ''; bot.interrupt_code = false; bot.end_spawn = null;
    const start = Date.now();
    let limit;
    const ok = await Promise.race([skills.setSpawnNearPortal(bot).catch(err => { bot.output += err.stack; return false; }),
        new Promise(resolve => { limit = setTimeout(() => { bot.interrupt_code = true; resolve('too long'); }, 90000); })]);
    clearTimeout(limit);
    const secs = Math.round((Date.now() - start) / 1000);
    const point = (await run(`data get entity ${me} respawn`)).match(/pos: \[I; (-?\d+), (-?\d+), (-?\d+)\]/)?.slice(1).map(Number) ?? null;
    const off = point ? Math.round(Math.hypot(point[0] - middle.x, point[2] - middle.z)) : null;
    // closed: from where the bot stands air leads to nothing but the place over the bed
    const open = [bot.entity.position.offset(0, 0.6, 0).floored()], been = new Set([open[0].toString()]);
    while (open.length && been.size < 40) {
        const p = open.pop();
        for (const [a, b, c] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
            const q = p.offset(a, b, c), block = bot.blockAt(q);
            if (been.has(q.toString()) || block?.boundingBox === 'block' && !block.name.endsWith('_bed')) continue;
            been.add(q.toString()); open.push(q);
        }
    }
    const closed = been.size <= 8;
    const really = ok === true && off !== null && off <= 48;
    tries++; if (really) good++;
    let woke = null;
    if (argv.die && really) {
        // the way it goes in a run: away through the End, a death there, and back by the respawn button
        let went = null;
        if (argv.leave) {
            if (argv.fill && bot.end_spawn?.stand) {
                const { stand, foot } = bot.end_spawn, bx = stand.x - foot.x, bz = stand.z - foot.z;
                await run(`execute in minecraft:overworld run tp ${me} ${stand.x + 2 * bx + 0.5} ${stand.y} ${stand.z + 2 * bz + 0.5}`);
                await sleep(800);
                for (const side of [-1, 0, 1]) for (const up of [0, 1]) await run(`execute in minecraft:overworld run setblock ${stand.x + side * bz} ${stand.y + up} ${stand.z + side * bx} dirt`);
                await sleep(800);
            }
            bot.interrupt_code = false; bot.output = '';
            const stop = setTimeout(() => { bot.interrupt_code = true; }, 60000);
            went = await skills.enterEndPortal(bot, true).catch(err => err.message);
            clearTimeout(stop); bot.interrupt_code = false;
            went = `${went}, in ${bot.game.dimension}: ${bot.output.trim().split('\n').join(' | ').slice(0, 500)}`;
        } else await run(`execute in minecraft:the_end run tp ${me} 3000 80 3000`);
        await sleep(2500);
        await run('gamerule doImmediateRespawn false');
        bot.output += '';
        await run(`kill ${me}`);
        await sleep(5000);
        const at = (await run(`data get entity ${me} Pos`)).match(/\[(.*)\]/)?.[1].split(',').map(n => parseFloat(n)) ?? null;
        const dim = (await run(`data get entity ${me} Dimension`)).match(/minecraft:(\w+)/)?.[1];
        const bed = bot.end_spawn?.pos;
        woke = { went, at: at?.map(n => Math.round(n)), dim, from_bed: at && point ? Math.round(Math.hypot(at[0] - point[0] - 0.5, at[2] - point[2] - 0.5) * 10) / 10 : null, still_set: /pos: /.test(await run(`data get entity ${me} respawn`)) };
        if (woke.from_bed > 5) {
            // what is round the bed: rows of west to east, from the floor up
            const [bx, by, bz] = point;
            woke.round = [];
            for (let dy = -1; dy <= 2; dy++) for (let dz = -3; dz <= 3; dz++) { let line = ''; for (let dx = -3; dx <= 3; dx++) { const free = /passed/i.test(await run(`execute in minecraft:overworld if block ${bx + dx} ${by + dy} ${bz + dz} #minecraft:air`)); const is_bed = /passed/i.test(await run(`execute in minecraft:overworld if block ${bx + dx} ${by + dy} ${bz + dz} #minecraft:beds`)); line += is_bed ? 'B' : free ? '.' : '#'; } woke.round.push(`y${dy} z${dz} ${line}`); }
        }
    }
    const row = { label: argv.label, woke, hollow: argv.hollow, server: argv.server, i, ok, really, off, secs, closed, health: Math.round(bot.health), text: bot.output.trim().split('\n').slice(-6).join(' | ').slice(0, 700) };
    console.log(JSON.stringify(row));
    mkdirSync('tmp/end', { recursive: true });
    appendFileSync('tmp/end/spawn.jsonl', JSON.stringify(row) + '\n');
    bot.interrupt_code = true; await sleep(300);
}
console.log(`${argv.label}: ${good} of ${tries} strongholds`);
await run(`gamemode creative ${me}`);
await run(`clear ${me}`);
await run(`tp ${me} 0 200 0`);
await sleep(800);
bot.quit(); rcon.close();
process.exit(0);
