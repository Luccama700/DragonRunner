// How high the ground lies round the fountain in Ends of given seeds, where the breath of the sitting dragon falls: it is
// put down 2.5 blocks before its head, so 9 from the middle, on the first block under that. Digits: blocks under the rim.
//   node tests/agent/end_heights.js --server slot1 --port 55931 --seeds 401,402
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import Vec3 from 'vec3';
import { serverWithEnds, makeEnd, dropEnd } from './end_world.js';
import { connect, sleep } from './site.js';

const argv = yargs(hideBin(process.argv)).option('server', { type: 'string' }).option('port', { type: 'number' }).option('seeds', { type: 'string' }).argv;
const { rcon } = await serverWithEnds(argv.server);
const bot = await connect({ port: argv.port, name: 'skill_tester' }), me = bot.username;
let nr = 0;
for (const seed of argv.seeds.split(',').map(Number)) {
    const world = `the_end_a${nr++}`;
    await makeEnd(rcon, world, seed);
    await rcon.run(`gamemode creative ${me}`);
    await rcon.run(`execute in minecraft:${world} run tp ${me} 0.5 90 0.5`);
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    let top = null;
    for (let i = 0; i < 40 && top === null; i++) { await sleep(250); for (let y = 85; y > 45 && top === null; y--) if (at(0, y, 0)?.name === 'bedrock') top = y; }
    await sleep(1000);
    const ground = top - 3, out = [];
    for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const row = (d) => [-2, -1, 0, 1, 2].map(w => { const x = a * d + b * w, z = b * d + a * w; let low = 0; while (low < 9 && at(x, ground - low, z)?.boundingBox !== 'block') low++; if (low === 0) while (low > -9 && at(x, ground + 1 - low, z)?.boundingBox === 'block') low--; return low; }).join(' ');
        out.push(`${a ? (a > 0 ? '+x' : '-x') : b > 0 ? '+z' : '-z'}: at 8 (${row(8)}) 9 (${row(9)}) 10 (${row(10)})`);
    }
    console.log(`HEIGHTS ${seed} rim ${ground + 1} | ${out.join(' | ')}`);
    await rcon.run(`execute in minecraft:overworld run tp ${me} 0 200 0`);
    await sleep(1500);
    await dropEnd(rcon, world);
}
bot.quit(); rcon.close(); process.exit(0);
