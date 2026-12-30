// The bot falls into the end portal while its walk there is still under way: does the walk end with the old world?
//   node tests/agent/end_through.js --server slot1 --port 55931 --seeds 701,502 --tries 3
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { serverWithEnds, makeEnd, dropEnd } from './end_world.js';
import { connect, sleep } from './site.js';
import { appendFileSync } from 'fs';
import { enterEndPortal } from '../../src/agent/library/end.js';

const argv = yargs(hideBin(process.argv)).option('server', { type: 'string' }).option('port', { type: 'number' })
    .option('seeds', { type: 'string' }).option('tries', { type: 'number', default: 3 }).option('name', { type: 'string', default: 'new' }).argv;
const { rcon } = await serverWithEnds(argv.server);
const bot = await connect({ port: argv.port, name: 'skill_tester' }), me = bot.username;
bot.modes.isPaused ??= () => false;
await rcon.run('difficulty normal');
const over_world = (command) => rcon.run(`execute in minecraft:overworld run ${command}`);
let nr = 0;
for (const seed of argv.seeds.split(',').map(Number)) {
    const world = `the_end_a${nr++}`;
    await makeEnd(rcon, world, seed);
    for (let i = 0; i < argv.tries; i++) {
        await rcon.run(`gamemode creative ${me}`);
        await over_world(`tp ${me} 3000.5 201 3040.5`);
        await sleep(1500);
        await over_world('fill 2997 199 2993 3003 200 3045 stone');
        await over_world('fill 2999 200 2999 3001 200 3001 end_portal');
        await over_world(`tp ${me} 3000.5 201 3040.5`);
        await rcon.run(`manyends gate ${me} ${world}`);
        await rcon.run(`clear ${me}`);
        for (const item of ['diamond_sword', 'iron_pickaxe', 'cobblestone 128']) await rcon.run(`give ${me} ${item}`);
        await sleep(2500);
        await rcon.run(`gamemode survival ${me}`);
        await rcon.run(`effect give ${me} resistance 600 4 true`);
        bot.interrupt_code = false; bot.output = '';
        const begun = Date.now(), blocks = () => bot.inventory.items().filter(item => item.name === 'cobblestone').reduce((n, item) => n + item.count, 0), had = blocks();
        let off = 0, over = false;
        const look = (async () => { while (!over) { const p = bot.entity.position; if (String(bot.game.dimension).includes('end') && Math.abs(p.x) < 200) off = Math.max(off, Math.abs(p.z), p.x - 100); await sleep(100); } })();
        const work = enterEndPortal(bot, true, true).catch(err => `THREW ${err.message}`);
        await sleep(2000); // on its way: now it falls in
        await over_world(`tp ${me} 3000.5 200.5 3000.5`);
        const done = await Promise.race([work, sleep(90000).then(() => 'TIME OVER')]);
        bot.interrupt_code = true; over = true; await look;
        const p = bot.entity.position.floored();
        const on_island = /Crossed to/.test(bot.output);
        appendFileSync('tmp/end/through.jsonl', JSON.stringify({ turn: process.env.END_TURN ?? null, name: argv.name, seed, on_island, off: Math.round(off), blocks: had - blocks() }) + '\n');
        console.log(`THROUGH ${argv.name} ${seed} | ${done} in ${((Date.now() - begun) / 1000).toFixed(1)} s, at ${p.x} ${p.y} ${p.z}, on the island ${on_island}, ${off.toFixed(0)} off the way, ${had - blocks()} blocks laid | ${bot.output.replace(/\s+/g, ' ').slice(-260)}`);
        await sleep(1500);
    }
    await rcon.run(`gamemode creative ${me}`);
    await over_world(`tp ${me} 0 200 0`);
    await sleep(1500);
    await dropEnd(rcon, world);
}
bot.quit(); rcon.close(); process.exit(0);
