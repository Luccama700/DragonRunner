// A goTo is under way when the bot comes into another world, or dies: does the walk end there? With whole agents.
// The same strip of stone lies in both worlds, so a walk that goes on is seen going on.
//   node tests/agent/world_change.js --server {server} --port {port} --mind {mind} --versions old=../old,new=.
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import path from 'path';
import { startAgent } from './harness.js';
import { sleep } from './site.js';
import { serverNamed } from '../challenges/lib/servers.js';
import { rconOf } from './end_world.js';

const argv = yargs(hideBin(process.argv)).option('server', { type: 'string' }).option('port', { type: 'number' }).option('mind', { type: 'number' })
    .option('versions', { type: 'string', default: 'new=.' }).option('tries', { type: 'number', default: 2 }).parse();
const rcon = await rconOf(serverNamed(argv.server)), run = (command) => rcon.run(command);
const X = 3000, Y = 201, Z = 3000, LONG = 70;
await run('difficulty peaceful');
await run('gamerule keepInventory false');
await run('gamerule doImmediateRespawn true');
const CASES = [['overworld', 'the_nether'], ['the_nether', 'overworld'], ['overworld', 'the_end'], ['overworld', 'death'], ['the_nether', 'death']];
let bad = 0;
await Promise.all(argv.versions.split(',').map(async (version, nr) => {
    const [label, dir] = version.split('='), x = X + 100 * nr;
    const session = await startAgent({ name: `walk_${'ab'[nr]}`, port: argv.mind + nr, host: '127.0.0.1', mc_port: argv.port, root: path.resolve(dir), view: 6, modes: {} });
    const { agent } = session, NAME = agent.name;
    const at = async () => { const p = (await run(`data get entity ${NAME} Pos`)).match(/\[(.*)\]/)?.[1].split(',').map(parseFloat); return p ? { x: p[0], y: p[1], z: p[2] } : null; };
    const world = async () => (await run(`data get entity ${NAME} Dimension`)).match(/minecraft:(\w+)/)?.[1];
    for (const w of ['overworld', 'the_nether', 'the_end']) {
        await run(`gamemode creative ${NAME}`);
        await run(`execute in minecraft:${w} run tp ${NAME} ${x}.5 ${Y + 1} ${Z}.5`);
        await sleep(2500);
        await run(`execute in minecraft:${w} run fill ${x - 3} ${Y - 1} ${Z - 5} ${x + 3} ${Y - 1} ${Z + LONG} stone`);
    }
    await run(`execute in minecraft:overworld run spawnpoint ${NAME} ${x} ${Y} ${Z}`);
    for (const [from, to] of CASES) for (let i = 0; i < argv.tries; i++) {
        await run(`gamemode creative ${NAME}`);
        await run(`execute in minecraft:${from} run tp ${NAME} ${x}.5 ${Y} ${Z}.5`);
        await sleep(3000);
        await run(`gamemode survival ${NAME}`);
        const said = agent.outputs.length;
        agent.command(`!goTo("${x},${Y},${Z + LONG - 5}", 1)`);
        let p = null;
        for (let t = 0; t < 40; t++) { await sleep(200); p = await at(); if (p && p.z > Z + 6) break; }
        if (!(p?.z > Z + 6)) { console.log(`WORLD ${label} | ${from} -> ${to} | the walk never began`); bad++; continue; }
        if (to === 'death') await run(`kill ${NAME}`);
        else await run(`execute in minecraft:${to} run tp ${NAME} ${x}.5 ${Y} ${p.z.toFixed(1)}`);
        await sleep(1500);
        const begun = await at(), there = await world();
        await sleep(7000);
        const end = await at(), moved = begun && end ? Math.hypot(end.x - begun.x, end.z - begun.z) : NaN;
        const ended = moved < 3;
        if (!ended) bad++;
        console.log(`WORLD ${label} | ${from} -> ${to} | ${ended ? 'the walk ended' : 'THE WALK WENT ON'}: ${moved.toFixed(1)} blocks in the 7 s after, in ${there} | ${agent.outputs.slice(said).join(' ').replace(/\s+/g, ' ').slice(-220)}`);
        agent.command('!stop');
        await sleep(1000);
    }
    // and the commands whose work it is to change the world: they must still arrive and say so
    const wait_for = async (is, secs) => { for (let t = 0; t < secs * 2; t++) { if (await is()) return true; await sleep(500); } return false; };
    const say = (name, good, said) => { if (!good) bad++; console.log(`PORTAL ${label} | ${name} | ${good ? 'arrived and said so' : 'NOT GOOD'} | ${agent.outputs.slice(said).join(' ').replace(/\s+/g, ' ').slice(-300)}`); };
    const go = async () => { await run(`gamemode creative ${NAME}`); await run(`execute in minecraft:overworld run tp ${NAME} ${x}.5 ${Y} ${Z}.5`); await sleep(3000); };
    await go();
    await run(`execute in minecraft:overworld run fill ${x - 1} ${Y} ${Z + 12} ${x + 2} ${Y + 4} ${Z + 12} obsidian`);
    await run(`execute in minecraft:overworld run fill ${x} ${Y + 1} ${Z + 12} ${x + 1} ${Y + 3} ${Z + 12} nether_portal[axis=x]`);
    await run(`gamemode survival ${NAME}`);
    for (const to of ['the_nether', 'overworld']) {
        const said = agent.outputs.length;
        agent.command('!enterNetherPortal');
        const there = await wait_for(async () => await world() === to, 60);
        const told = await wait_for(() => /Action output/.test(agent.outputs.slice(said).join(' ')), 30);
        say(`enterNetherPortal to ${to}`, there && told && !/Did not|could not|another world/i.test(agent.outputs.slice(said).join(' ')), said);
        await sleep(6000);
    }
    await go(); // the bot falls into the end portal while its walk there is under way
    await run(`execute in minecraft:overworld run fill ${x - 1} ${Y} ${Z + 12} ${x + 2} ${Y + 4} ${Z + 12} air`);
    await run(`execute in minecraft:overworld run fill ${x - 1} ${Y - 1} ${Z + 50} ${x + 1} ${Y - 1} ${Z + 52} end_portal`);
    await run(`give ${NAME} cobblestone 128`);
    await run(`gamemode survival ${NAME}`);
    const said = agent.outputs.length;
    agent.command('!enterEndPortal(true, true)');
    await wait_for(async () => (await at())?.z > Z + 6, 15);
    await run(`execute in minecraft:overworld run tp ${NAME} ${x}.5 ${Y - 0.5} ${Z + 51}.5`);
    const there = await wait_for(async () => await world() === 'the_end', 15);
    const told = await wait_for(() => /Action output/.test(agent.outputs.slice(said).join(' ')), 60);
    const p = await at(), text = agent.outputs.slice(said).join(' ');
    say(`enterEndPortal, fell in on the way, now at ${p ? [p.x, p.y, p.z].map(Math.round).join(' ') : '?'}`, there && told && /You are in the End/.test(text) && /Crossed to the main island/.test(text) && Math.abs(p?.z ?? 99) < 12, said);
    await session.stop().catch(() => {});
}));
await run('gamerule doImmediateRespawn false');
rcon.close();
process.exit(0);
