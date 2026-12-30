// The dragon has just died, its last breath lies between the bot and an item on the ground: does the picking up of items
// lead the bot through it? With whole agents, each version in an End of its own. And with the dragon alive: as before.
//   node tests/agent/last_breath.js --server {server} --port {port} --mind {mind} --versions old=../old,new=. --tries 3
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import path from 'path';
import { startAgent } from './harness.js';
import { sleep } from './site.js';
import { serverWithEnds, makeEnd, dropEnd } from './end_world.js';

const argv = yargs(hideBin(process.argv)).option('server', { type: 'string' }).option('port', { type: 'number' }).option('mind', { type: 'number' })
    .option('versions', { type: 'string', default: 'new=.' }).option('tries', { type: 'number', default: 3 }).option('seed', { type: 'number', default: 501 }).parse();
const { rcon } = await serverWithEnds(argv.server), run = (command) => rcon.run(command);
await run('difficulty normal');
await run('gamerule keepInventory false');
const X = 60, Y = 111, Z = 60; // a floor of obsidian high over the island, which the dragon does not break
await Promise.all(argv.versions.split(',').map(async (version, nr) => {
    const [label, dir] = version.split('='), letter = 'ab'[nr];
    await sleep(nr * 1500);
    const session = await startAgent({ name: `last_${letter}`, port: argv.mind + nr, host: '127.0.0.1', mc_port: argv.port, root: path.resolve(dir), view: 8,
        modes: { self_preservation: true, unstuck: true, self_defense: true, item_collecting: true, elbow_room: true, door_closing: true } });
    const NAME = session.agent.name, number = async (what) => Number((await run(what)).match(/(-?[\d.]+)[a-z]?\s*$/i)?.[1] ?? NaN);
    const cases = [...Array(argv.tries).fill('dead'), 'alive'];
    for (const [i, how] of cases.entries()) {
        const world = `the_end_${letter}${i}`, here = (command) => run(`execute in minecraft:${world} run ${command}`);
        const DRAGON = '@e[type=ender_dragon,x=0,y=80,z=0,distance=..400,limit=1]';
        await makeEnd(rcon, world, argv.seed);
        await run(`gamemode creative ${NAME}`);
        await here(`tp ${NAME} ${X}.5 ${Y + 3} ${Z}.5`);
        await sleep(3000);
        await here(`fill ${X - 4} ${Y - 1} ${Z - 6} ${X + 14} ${Y - 1} ${Z + 6} obsidian`);
        await here('kill @e[type=enderman]');
        await run(`clear ${NAME}`);
        await here(`tp ${NAME} ${X}.5 ${Y} ${Z}.5`);
        for (let t = 0; t < 40 && !(await number(`execute in minecraft:${world} run data get entity ${DRAGON} Health`) > 0); t++) await sleep(500);
        await here(`data merge entity ${DRAGON} {DragonPhase:6}`); // it sits, where it is
        await run(`effect give ${NAME} instant_health 1 10 true`);
        await run(`effect give ${NAME} saturation 1 10 true`);
        await sleep(1500);
        await run(`gamemode survival ${NAME}`);
        await here(`summon area_effect_cloud ${X + 6}.5 ${Y} ${Z}.5 {Radius:5f,Duration:200,WaitTime:0,potion_contents:{custom_effects:[{id:"minecraft:instant_damage",amplifier:0b,duration:1}]}}`);
        if (how === 'dead') await here(`damage ${DRAGON} 2000 minecraft:player_attack by ${NAME}`);
        await here(`summon item ${X + 7}.5 ${Y} ${Z}.5 {Item:{id:"minecraft:ender_pearl",count:1},PickupDelay:0}`);
        const begun = Date.now(), dragon = await number(`execute in minecraft:${world} run data get entity ${DRAGON} Health`);
        let low = 20, got = null;
        while (Date.now() - begun < 24000 && (got === null || Date.now() - begun < 13000)) {
            const hp = await number(`data get entity ${NAME} Health`);
            if (hp >= 0) low = Math.min(low, hp);
            if (got === null && /ender_pearl/.test(await run(`data get entity ${NAME} Inventory`))) got = (Date.now() - begun) / 1000;
            await sleep(150);
        }
        console.log(`BREATH ${label} | dragon ${how} (health ${Number.isNaN(dragon) ? 'gone' : dragon}) | lowest health ${low.toFixed(1)} | the item ${got === null ? 'NOT picked up' : `picked up after ${got.toFixed(1)} s`}`);
        await run(`gamemode creative ${NAME}`);
        await run(`execute in minecraft:overworld run tp ${NAME} 3000 200 3000`);
        await sleep(2000);
        await dropEnd(rcon, world);
    }
    await session.stop().catch(() => {});
}));
rcon.close();
process.exit(0);
