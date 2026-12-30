// How the game builds a blaze spawner's platform: has the test server generate fortresses and prints the blocks round each
// spawner, layer by layer, so that a scene can be built as the game does it (the piece is the same in every world).
//
//   node tests/challenges/courses/speedrun/nether/_fortress_probe.js {server} {port} {rcon}

import mineflayer from 'mineflayer';
import { readFileSync } from 'fs';
import path from 'path';
import { Rcon } from '../../../lib/rcon.js';
import { challenge_root } from '../../../lib/solution.js';
import { Vec3 } from 'vec3';

const [server, port, rcon_port] = process.argv.slice(2);
const servers = JSON.parse(readFileSync(path.join(challenge_root, 'config.local.json'), 'utf8')).servers;
const props = Object.fromEntries(readFileSync(path.join(servers[server], 'server.properties'), 'utf8').split('\n').filter(l => l.includes('=')).map(l => l.trim().split('=')));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rcon = await new Rcon('127.0.0.1', Number(rcon_port), props['rcon.password']).connect();
const cmd = (c) => rcon.run ? rcon.run(c) : rcon.command(c);
const nether = (c) => cmd(`execute in minecraft:the_nether run ${c}`);
const bot = mineflayer.createBot({ host: '127.0.0.1', port: Number(port), username: 'probe', auth: 'offline', viewDistance: 'far' });
await new Promise((res, rej) => { bot.once('spawn', res); bot.once('error', rej); bot.once('kicked', rej); });
await cmd('gamemode spectator probe');
const LETTER = { air: '.', cave_air: '.', nether_bricks: '#', nether_brick_fence: 'f', nether_brick_stairs: 's', spawner: 'S', lava: '~', netherrack: 'n', soul_sand: 'n' };
let shown = 0;
for (let i = 0; i < 6 && shown < 2; i++) {
    const [x, z] = [6000 + 700 * i, 6000];
    await nether(`tp probe ${x} 90 ${z}`);
    await sleep(9000);
    console.log(await nether(`place structure minecraft:fortress ${x} 64 ${z}`));
    await sleep(9000);
    for (const p of bot.findBlocks({ matching: bot.registry.blocksByName.spawner.id, maxDistance: 160, count: 4 })) {
        if (shown >= 2) break;
        shown++;
        console.log(`spawner, layers from 8 under to 4 over it, x and z from -9 to 9`);
        for (let dy = 4; dy >= -8; dy--) {
            console.log(`-- ${dy}`);
            for (let dz = -9; dz <= 9; dz++) {
                let row = '';
                for (let dx = -9; dx <= 9; dx++) { const name = bot.blockAt(new Vec3(p.x + dx, p.y + dy, p.z + dz), false)?.name; row += LETTER[name] ?? (name ? 'o' : '?'); }
                console.log(row);
            }
        }
    }
}
process.exit(0);
