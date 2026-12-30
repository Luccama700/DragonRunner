// Leaves as building blocks: how long 192 take to get beside cobblestone, and whether a closed tunnel with leaves in its
// walls stays whole in the open Nether with lava about. Both on Normal, in survival.
//   node tests/challenges/leaves.js {server} [all|get|nether]
import Vec3 from 'vec3';
import { appendFileSync, mkdirSync } from 'fs';
import { connect, sleep, waitFor } from '../agent/site.js';
import { Rcon } from './lib/rcon.js';
import { serverNamed } from './lib/servers.js';
import * as skills from '../../src/agent/library/skills.js';
import { isLeaves, leavesCount } from '../../src/agent/library/leaf_rule.js';
import settings from '../../settings.js';

settings.sight = 'honest'; // as the run plays
const [name, what = 'all'] = process.argv.slice(2), NAME = 'leaf_tester', began = Date.now();
const server = serverNamed(name), rcon = await new Rcon(server.host, server.rcon_port, server.rcon_password).connect();
const run = (command) => rcon.run(command), nether = (command) => run(`execute in minecraft:the_nether run ${command}`);
await run(`op ${NAME}`);
const bot = await connect({ host: server.host, port: server.port, name: NAME });
mkdirSync('tests/challenges/results', { recursive: true });
const say = (row) => { console.log(`${Math.round((Date.now() - began) / 1000)} s ${JSON.stringify(row)}`); appendFileSync(`tests/challenges/results/leaves-${began}.jsonl`, JSON.stringify(row) + '\n'); };
const count = (item) => bot.inventory.items().filter(i => i.name === item).reduce((sum, i) => sum + i.count, 0);

async function kit(items) {
    await run(`clear ${NAME}`);
    for (const [item, n] of Object.entries(items)) await run(`give ${NAME} ${item} ${n}`);
    await run(`effect give ${NAME} saturation 2 10 true`); await run(`effect give ${NAME} instant_health 1 10 true`);
    await run(`gamemode survival ${NAME}`);
    await sleep(600);
    bot.interrupt_code = false; bot.output = '';
}
const timed = async (f) => { const at = Date.now(), ok = await Promise.resolve().then(f).catch(err => { console.log(err.stack); return false; }); return [ok, Math.round((Date.now() - at) / 100) / 10]; };

async function getting() {
    for (const biome of ['forest', 'birch_forest', 'taiga']) {
        const x = Math.round((Math.random() - 0.5) * 8000), z = Math.round((Math.random() - 0.5) * 8000);
        const found = (await run(`execute in minecraft:overworld positioned ${x} 64 ${z} run locate biome minecraft:${biome}`)).match(/\[(-?\d+), (-?\d+|~), (-?\d+)\]/);
        if (!found) { say({ biome, found: false }); continue; }
        await run(`gamemode creative ${NAME}`);
        await run(`execute in minecraft:overworld run tp ${NAME} ${found[1]} 220 ${found[3]}`);
        await sleep(2500);
        await run(`execute in minecraft:overworld run spreadplayers ${found[1]} ${found[3]} 0 16 false ${NAME}`);
        await bot.waitForChunksToLoad().catch(err => console.log(err.message)); await sleep(1500);
        await kit({ iron_ingot: 2 });
        let low = 20; const on = () => { low = Math.min(low, bot.health); }; bot.on('health', on);
        const from = bot.entity.position.clone(), [ok, s] = await timed(() => skills.gatherLeaves(bot, 192, 1.4));
        bot.removeListener('health', on);
        say({ job: 'leaves', biome, ok, s, got: leavesCount(bot), low, off: Math.round(bot.entity.position.distanceTo(from)), kinds: bot.inventory.items().filter(i => isLeaves(i.name)).length, text: bot.output.trim().split('\n').at(-1).slice(0, 200) });
    }
    for (const [pickaxe, num] of [['stone_pickaxe', 48], ['diamond_pickaxe', 64]]) {
        await run(`gamemode creative ${NAME}`);
        const { x, z } = bot.entity.position.floored();
        await run(`execute in minecraft:overworld run fill ${x - 8} 90 ${z - 8} ${x + 8} 110 ${z + 8} stone`);
        await run(`execute in minecraft:overworld run fill ${x - 1} 100 ${z - 1} ${x + 1} 102 ${z + 1} air`);
        await run(`execute in minecraft:overworld run tp ${NAME} ${x + 0.5} 100 ${z + 0.5}`);
        await kit({ [pickaxe]: 1 });
        const [ok, s] = await timed(() => skills.collectBlock(bot, 'cobblestone', num, null, 100));
        say({ job: 'cobblestone', pickaxe, ok, s, got: count('cobblestone'), for_192: Math.round(s / Math.max(1, count('cobblestone')) * 192) });
        await run(`gamemode creative ${NAME}`);
        await run(`execute in minecraft:overworld run fill ${x - 8} 90 ${z - 8} ${x + 8} 110 ${z + 8} air`);
    }
}

let fire_was = null;
const X = 1000, Z = 1000, LEAF = 'oak_leaves[persistent=true]';
const isSolid = (block) => block?.boundingBox === 'block';
/** All that is open and can be reached from the bot's feet, up to 600 cells. */
function openAround() {
    const cells = [bot.entity.position.offset(0, 0.2, 0).floored()], seen = new Set([`${cells[0]}`]);
    for (let i = 0; i < cells.length && cells.length < 600; i++) for (const [a, b, c] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const q = cells[i].offset(a, b, c);
        if (seen.has(`${q}`) || isSolid(bot.blockAt(q))) continue;
        seen.add(`${q}`); cells.push(q);
    }
    return cells;
}
const inTunnel = (p) => Math.abs(p.z - Z) <= 4;
function look(patches) {
    const leaves = bot.findBlocks({ matching: b => isLeaves(b.name), maxDistance: 96, count: 4000 }), fires = bot.findBlocks({ matching: b => /fire$/.test(b.name), maxDistance: 96, count: 2000 });
    return { open: openAround().length, tunnel_leaves: leaves.filter(inTunnel).length, tunnel_fires: fires.filter(inTunnel).length,
        patches: patches.map(p => `${p.what}${p.d}:${leaves.filter(q => q.x >= p.x - 1 && q.x <= p.x + 1 && Math.abs(q.z - p.z) <= 1 && q.y === p.y).length}`).join(' ') };
}

async function inTheNether() {
    // the test servers may have fire switched off: then nothing burns, and nothing is shown by that
    say({ fire: await run('gamerule doFireTick'), away: await run('gamerule allowFireTicksAwayFromPlayer') });
    fire_was = /true/.test(await run('gamerule doFireTick'));
    await run('gamerule doFireTick true'); await run('gamerule doMobSpawning false'); await run('difficulty normal');
    await run(`gamemode creative ${NAME}`);
    await nether(`forceload add ${X - 8} ${Z - 46} ${X + 64} ${Z + 20}`);
    await sleep(3000);
    for (let y = 44; y <= 78; y += 8) await nether(`fill ${X - 5} ${y} ${Z - 43} ${X + 61} ${Math.min(78, y + 7)} ${Z + 17} bedrock`); // or it digs round the open through the rock, which is cheaper
    for (let y = 47; y <= 76; y += 8) await nether(`fill ${X - 3} ${y} ${Z - 41} ${X + 59} ${Math.min(76, y + 7)} ${Z + 15} air`);
    // the two banks, and a room in the first
    await nether(`fill ${X - 3} 47 ${Z - 6} ${X + 3} 66 ${Z + 6} netherrack`); await nether(`fill ${X + 50} 47 ${Z - 6} ${X + 59} 66 ${Z + 6} netherrack`);
    await nether(`fill ${X + 1} 56 ${Z} ${X + 1} 57 ${Z} air`);
    // lava under the first half, 7 below the floor, and beside the second, nearer and nearer
    await nether(`fill ${X + 6} 47 ${Z - 4} ${X + 24} 48 ${Z + 4} bedrock`); await nether(`fill ${X + 7} 48 ${Z - 3} ${X + 23} 48 ${Z + 3} lava`);
    await nether(`fill ${X + 25} 47 ${Z + 2} ${X + 49} 54 ${Z + 14} bedrock`);
    for (const [from, to, z] of [[27, 33, 9], [34, 40, 7], [41, 47, 4]]) await nether(`fill ${X + from} 54 ${Z + z} ${X + to} 54 ${Z + 12} lava`);
    // patches of leaves over a pool at every height, and beside one at every distance
    const patches = [];
    await nether(`fill ${X - 1} 47 ${Z - 39} ${X + 57} 48 ${Z - 31} bedrock`); await nether(`fill ${X} 48 ${Z - 38} ${X + 56} 48 ${Z - 32} lava`);
    await nether(`fill ${X - 1} 47 ${Z - 24} ${X + 57} 48 ${Z - 10} bedrock`); await nether(`fill ${X} 48 ${Z - 23} ${X + 56} 48 ${Z - 21} lava`);
    for (let d = 1; d <= 6; d++) patches.push({ what: 'over', d, x: X + 9 * d - 4, y: 48 + d, z: Z - 35 }, { what: 'side', d, x: X + 9 * d - 4, y: 49, z: Z - 21 + d + 1 });
    for (const p of patches) await nether(`fill ${p.x - 1} ${p.y} ${p.z - 1} ${p.x + 1} ${p.y} ${p.z + 1} ${LEAF}`);
    await nether(`tp ${NAME} ${X + 1.5} 56 ${Z + 0.5}`);
    await waitFor(() => String(bot.game.dimension).includes('nether'), 15000, 'the bot in the Nether');
    await bot.waitForChunksToLoad().catch(err => console.log(err.message)); await sleep(1500);
    // first with stone alone, for the comparison, then the open as it was and the same way with leaves
    await kit({ iron_pickaxe: 1, cobblestone: 384 });
    {
        const had = count('cobblestone') + count('netherrack'), [ok, s] = await timed(() => skills.digTunnel(bot, X + 53, 56, Z, true, 150));
        say({ job: 'tunnel without leaves', ok, s, x: Math.round(bot.entity.position.x - X), stone_used: had - count('cobblestone') - count('netherrack'), health: bot.health, open: openAround().length, text: bot.output.trim().slice(-250) });
    }
    await run(`gamemode creative ${NAME}`);
    await nether(`fill ${X + 4} 55 ${Z - 3} ${X + 49} 60 ${Z + 1} air`); await nether(`fill ${X + 4} 55 ${Z + 2} ${X + 49} 60 ${Z + 3} air`);
    bot.own_tunnels = {};
    await nether(`tp ${NAME} ${X + 1.5} 56 ${Z + 0.5}`); await sleep(1500);
    await kit({ iron_pickaxe: 1, cobblestone: 256, oak_leaves: 192 });
    say({ before: look(patches) });
    const stone = count('cobblestone') + count('netherrack'), [ok, s] = await timed(() => skills.digTunnel(bot, X + 53, 56, Z, true, 200));
    say({ job: 'tunnel', ok, s, x: Math.round(bot.entity.position.x - X), leaves_used: 192 - leavesCount(bot), stone_used: stone - count('cobblestone') - count('netherrack'), health: bot.health, text: bot.output.trim().slice(-300) });
    const near = bot.findBlocks({ matching: b => isLeaves(b.name), maxDistance: 96, count: 4000 }).filter(inTunnel).map(p => bot.findBlocks({ point: p.offset(0.5, 0.5, 0.5), matching: bot.registry.blocksByName.lava.id, maxDistance: 9, count: 400 })
        .reduce((least, q) => Math.min(least, Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y), Math.abs(q.z - p.z))), 99));
    say({ after: look(patches), nearest_lava_to_a_leaf: Math.min(...near) });
    await sleep(40000); say({ after_40_s: look(patches) });
    // lava looks for something to burn at random ticks: 30 times as many, and five times as fast, is hours in a minute
    await run('gamerule randomTickSpeed 100'); await run('tick rate 100');
    for (let i = 0; i < 3 && Date.now() - began < 555000; i++) { await sleep(12000); say({ [`sped_up_${(i + 1) * 12}_s`]: look(patches), health: bot.health }); }
    await run('gamerule randomTickSpeed 3'); await run('tick rate 20');
    // and back through it: the walls were judged when they were put there, and nobody looks at them again
    if (Date.now() - began < 545000) {
        const [back, took] = await timed(() => skills.digTunnel(bot, X + 1, 56, Z, true, 35));
        say({ job: 'back', ok: back, s: took, x: Math.round(bot.entity.position.x - X), health: bot.health, ...look(patches), text: bot.output.trim().slice(-200) });
    } else say({ job: 'back', left_out: 'no time' });
}
try {
    if (what !== 'nether') await getting().catch(err => console.error(err));
    if (what !== 'get') await inTheNether();
} catch (err) { console.error(err); process.exitCode = 1; }
await run('tick rate 20'); await run('gamerule randomTickSpeed 3'); await run('gamerule doMobSpawning true');
if (fire_was === false) await run('gamerule doFireTick false');
bot.quit(); await sleep(300); rcon.close();
process.exit();
