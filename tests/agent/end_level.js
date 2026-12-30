// The ground before each of the four pits made level, where the breath of the sitting dragon falls, on Ends of given seeds:
// how many blocks were too low before and after, and how long it took. The dragon is taken away.
//   node tests/agent/end_level.js --server slot1 --port 55931 --seeds 501,502,604
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { serverWithEnds, makeEnd, dropEnd } from './end_world.js';
import { connect, sleep } from './site.js';
import { levelGround, lowBefore, perchOf, pitAt } from '../../src/agent/library/end.js';

const argv = yargs(hideBin(process.argv)).option('server', { type: 'string' }).option('port', { type: 'number' }).option('seeds', { type: 'string' }).argv;
const { rcon } = await serverWithEnds(argv.server);
const bot = await connect({ port: argv.port, name: 'skill_tester' }), me = bot.username;
bot.modes.isPaused ??= () => false;
await rcon.run('difficulty normal');
let nr = 0;
for (const seed of argv.seeds.split(',').map(Number)) {
    const world = `the_end_a${nr++}`, here = (command) => rcon.run(`execute in minecraft:${world} run ${command}`);
    await makeEnd(rcon, world, seed);
    await rcon.run(`gamemode creative ${me}`);
    await here(`tp ${me} 12.5 90 0.5`);
    for (let i = 0; i < 40 && !perchOf(bot); i++) await sleep(250);
    await sleep(1000);
    await here('data merge entity @e[type=ender_dragon,limit=1] {NoAI:1b}'); await here('kill @e[type=enderman]'); await here('kill @e[type=end_crystal]');
    await rcon.run(`clear ${me}`);
    for (const item of ['diamond_sword', 'iron_pickaxe', 'cobblestone 128']) await rcon.run(`give ${me} ${item}`);
    await rcon.run(`execute in minecraft:${world} positioned 12 90 0 positioned over motion_blocking run tp ${me} 12.5 ~ 0.5`);
    await sleep(1000);
    await rcon.run(`gamemode survival ${me}`);
    await rcon.run(`effect give ${me} resistance 600 4 true`);
    bot.interrupt_code = false;
    const pillar = perchOf(bot), said = [];
    for (const side of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const pit = pitAt(bot, pillar, side), before = lowBefore(bot, pit).length, t = Date.now();
        if (before > 36) { said.push(`${side}: ${before} low, left out`); continue; }
        await levelGround(bot, pit);
        said.push(`${side}: ${before} -> ${lowBefore(bot, pit).length} in ${((Date.now() - t) / 1000).toFixed(1)} s`);
    }
    console.log(`LEVEL ${seed} | ${said.join(' | ')}`);
    await rcon.run(`execute in minecraft:overworld run tp ${me} 0 200 0`);
    await sleep(1500);
    await dropEnd(rcon, world);
}
await rcon.run(`gamemode creative ${me}`);
bot.quit(); rcon.close(); process.exit(0);
