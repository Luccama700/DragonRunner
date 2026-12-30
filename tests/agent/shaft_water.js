// The way down to a stronghold with water over or beside the staircase: does the bot get into the room of bricks below, and
// how long does it take? Four cases, each in a block of stone of its own in the sky.
//   node tests/agent/shaft_water.js --server slot1 --port 55931 --cases side,thin,deep,lake
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import settings from '../../src/agent/settings.js';
import { serverNamed } from '../challenges/lib/servers.js';
import { rconOf } from './end_world.js';
import { connect, sleep } from './site.js';
import { findPortalRoom } from '../../src/agent/library/portal_room.js';

const argv = yargs(hideBin(process.argv)).option('server', { type: 'string' }).option('port', { type: 'number' })
    .option('cases', { type: 'string', default: 'side,thin,deep,lake' }).option('seconds', { type: 'number', default: 125 }).option('sea_seconds', { type: 'number', default: 330 }).argv;
settings.sight = 'honest';
const rcon = await rconOf(serverNamed(argv.server));
const bot = await connect({ port: argv.port, name: 'skill_tester' }), me = bot.username;
bot.modes.isPaused ??= () => false;
settings.sight = 'honest';
await rcon.run('difficulty normal');
const run = (command) => rcon.run(`execute in minecraft:overworld run ${command}`);
const SKY = { z: 5000, top: 190, floor: 120 }, SEA = { z: 7000, top: 62, floor: 10 };
const { top: TOP } = SKY;
const POOLS = { // boxes from the staircase's middle, and where the bot begins
    side: { water: [[1, 165, -4, 7, 165, 4]], start: [9, TOP + 1, 0] }, // beside the shaft, one deep
    thin: { water: [[-3, 165, -3, 3, 165, 9]], start: [9, TOP + 1, 0] }, // under the shaft, one deep
    deep: { water: [[-5, 160, -5, 5, 165, 5]], air: [[-5, 166, -5, 5, 169, 5]], stone: [[0, 165, 0, 0, 165, 0]], start: [0, 166, 0] }, // in a cave, over a lake six deep
    hunted: { water: [[-3, 180, -3, 3, 180, 9]], start: [5, TOP + 1, 0], hunter: true }, // as side, and a creeper comes after it from above
    sea: { water: [], start: [0, 61, 0], sea: true }, // out at sea, the next land 63 blocks away or more: in the ground of the world
    hole: { water: [[8, 160, -10, 8, 164, -10]], air: [[8, 165, -10, 8, 171, -10]], start: [8, 161, -10] }, // in a hole one block wide, half full of water, rock all round
    // three caves one under the other, with mobs in each: none of them may be walked through
    cave: { water: [], air: [[-6, 176, -6, 6, 181, 6], [-6, 160, -6, 6, 166, 6], [-6, 140, -6, 6, 147, 6]], mobs: [[176, 'skeleton'], [160, 'skeleton'], [140, 'skeleton'], [140, 'creeper']], start: [0, TOP + 1, 0] },
    // the first staircase right under a cave: past it at the side the bot may not come out below it
    tight: { water: [], air: [[-6, 166, -6, 6, 171, 6]], tower: [153, 163], start: [0, TOP + 1, 0] },
    // it saw the staircase's bricks on the way down, went past them, and is 38 blocks under them in its shaft, on the way up: into them, and
    // not on to the sky. One climbed to 150 blocks over the land that way
    passed: { water: [], tower: [165, 175], pillar: true, no_room: true, passed: 128, start: [0, TOP + 1, 0] },
    // the same, and the way down went through the staircase behind walls of its own: a tube of cobblestone, in which nothing of it is to be seen
    tube: { water: [], tower: [165, 175], pillar: true, no_room: true, passed: 128, tube: true, start: [0, TOP + 1, 0] },
    lake: { water: [[-6, TOP - 3, -6, 6, TOP, 6]], start: [12, TOP + 1, 0] }, // open to the sky
};
let nr = 0;
for (const name of argv.cases.split(',')) {
    const pool = POOLS[name], X = pool.sea ? 7000 : 5000 + 64 * nr++, { z: Z, top: TOP_, floor: FLOOR } = pool.sea ? SEA : SKY, fill = ([a, b, c, d, e, f], block) => run(`fill ${X + a} ${b} ${Z + c} ${X + d} ${e} ${Z + f} ${block}`);
    await rcon.run(`gamemode creative ${me}`);
    await run(`tp ${me} ${X} ${TOP_ + 8} ${Z}`);
    await sleep(3500);
    if (pool.sea) {
        await run(`forceload add ${X - 64} ${Z - 64} ${X + 63} ${Z + 63}`);
        await sleep(9000);
        for (let y = 63; y <= 95; y += 2) await fill([-62, y, -62, 62, y + 1, 62], 'air');
        for (const [y, block] of [[54, 'stone'], [56, 'stone'], [58, 'water'], [60, 'water'], [62, 'water']]) await fill([-62, y, -62, 62, Math.min(62, y + 1), 62], block);
        await sleep(3000);
    }
    if (!pool.sea) for (let y = FLOOR - 4; y <= TOP; y += 25) await fill([-16, y, -16, 16, Math.min(TOP, y + 24), 16], 'stone');
    if (!pool.no_room) {
    await fill([-5, FLOOR - 1, -5, 5, FLOOR + 5, 5], 'stone_bricks');
    await fill([5, FLOOR - 1, -2, 15, FLOOR + 4, 2], 'stone_bricks');
    await fill([-4, FLOOR, -4, 4, FLOOR + 4, 4], 'cave_air');
    await fill([5, FLOOR, -1, 14, FLOOR + 3, 1], 'cave_air');
    }
    for (const box of pool.air ?? []) await fill(box, 'cave_air');
    for (const box of pool.water) await fill(box, 'water');
    for (const box of pool.stone ?? []) await fill(box, 'stone');
    for (const [y, mob] of pool.mobs ?? []) for (const [a, b] of [[4, 3], [-4, -3]]) await run(`summon ${mob} ${X + a} ${y} ${Z + b} {PersistenceRequired:1b,Tags:["shaft_test"]}`);
    if (pool.tower) {
        const [low, high] = pool.tower;
        await fill([-2, low, -2, 2, high, 2], 'stone_bricks');
        await fill([2, low, -1, 9, low + 4, 1], 'stone_bricks');
        await fill([-1, low + 1, -1, 1, high - 1, 1], 'cave_air');
        await fill([2, low + 1, 0, 8, low + 3, 0], 'cave_air');
        // as the game builds it: a pillar in the middle, and steps round it
        if (pool.pillar) {
            await fill([0, low + 1, 0, 0, high - 1, 0], 'stone_bricks');
            for (const [i, [a, b]] of [[1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]].entries()) await fill([a, low + 1 + i, b, a, low + 1 + i, b], 'stone_bricks');
        }
    }
    await rcon.run(`clear ${me}`);
    for (const item of ['iron_pickaxe', 'iron_pickaxe', 'iron_sword', 'cobblestone 128', 'cooked_beef 8']) await rcon.run(`give ${me} ${item}`);
    await run(`tp ${me} ${X + pool.start[0]}.5 ${pool.start[1]} ${Z + pool.start[2]}.5`);
    await rcon.run(`effect give ${me} instant_health 1 10 true`);
    await rcon.run(`effect give ${me} saturation 1 10 true`);
    await sleep(2500);
    await rcon.run(`gamemode survival ${me}`);
    await sleep(500);
    bot.stronghold = { x: X, z: Z }; bot.portal_search = undefined; bot.interrupt_code = false; bot.output = '';
    if (pool.hunter) setTimeout(() => run(`summon creeper ${X + pool.start[0] - 6} ${pool.start[1]} ${Z + pool.start[2]} {PersistenceRequired:1b,Tags:["shaft_test"]}`).catch(() => {}), 1000);
    if (pool.passed) {
        const first = findPortalRoom(bot, { minutes: 1.5 }).catch(err => ({ reason: err.message }));
        const bricks = () => [...bot.portal_search?.map.cells.values() ?? []].filter(c => c.brick).length;
        for (let i = 0; i < 400 && bricks() < 8; i++) await sleep(200);
        bot.interrupt_code = true;
        console.log(`${name}: ${bricks()} bricks seen from y ${Math.floor(bot.entity.position.y)}, broken off: ${(await first).reason}. Now under them`);
        await fill([0, pool.passed, 0, 0, pool.passed + 1, 0], 'cave_air');
        if (pool.tube) {
            const [low, high] = pool.tower;
            await fill([-1, pool.passed - 1, 0, 1, high + 3, 0], 'cobblestone');
            await fill([0, pool.passed - 1, -1, 0, high + 3, 1], 'cobblestone');
            await fill([0, pool.passed, 0, 0, high + 2, 0], 'cave_air');
            console.log(`${name}: a shaft from y ${high + 2} to ${pool.passed} through the staircase at y ${low} to ${high}, walled`);
        }
        await run(`tp ${me} ${X}.5 ${pool.passed} ${Z}.5`);
        await sleep(2000);
        bot.portal_search.up = true;
        bot.interrupt_code = false;
    }
    const begun = Date.now(), secs = () => Math.round((Date.now() - begun) / 1000), trace = [];
    const seconds = pool.sea ? argv.sea_seconds : argv.seconds;
    let low = 20, air = 20, inside = null, died = false;
    const onDeath = () => { died = true; };
    bot.once('death', onDeath);
    let was = bot.health;
    const watch = setInterval(() => {
        const p = bot.entity.position;
        if (bot.health < was) {
            const near = Object.values(bot.entities).filter(e => e !== bot.entity && e.position && e.position.distanceTo(p) < 16).map(e => `${e.name} ${['x', 'y', 'z'].map(c => (e.position[c] - p[c]).toFixed(1)).join(' ')}`);
            const open = [-1, 0, 1, 2].flatMap(dy => [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].filter(([a, b]) => bot.blockAt(p.offset(a, dy, b))?.boundingBox !== 'block').map(([a, b]) => `${a},${dy},${b}`));
            console.log(`HURT ${name} ${secs()} s, ${was.toFixed(0)} to ${bot.health.toFixed(0)}, at ${(p.x - X).toFixed(1)} ${p.y.toFixed(1)} ${(p.z - Z).toFixed(1)}, open about it: ${open.join(' ')} | near: ${near.join('; ')}`);
        }
        was = bot.health;
        low = Math.min(low, bot.health); air = Math.min(air, bot.oxygenLevel ?? 20);
        if (secs() % (pool.sea ? 10 : 5) === 0 && trace.at(-1)?.[0] !== secs()) trace.push([secs(), Math.floor(p.x) - X, Math.floor(p.y), Math.floor(p.z) - Z]);
        if (pool.passed) { // out of the staircase into the corridor: it has found its way in
            if (inside === null && p.y > pool.tower[0] && p.y < pool.tower[0] + 5 && p.x - X > 3 && Math.abs(p.z - Z - 0.5) < 1) { inside = secs(); bot.interrupt_code = true; }
        } else if (pool.tower && inside === null && p.y > pool.tower[0] && p.y < pool.tower[1] - 1 && Math.abs(p.x - X - 0.5) < 2 && Math.abs(p.z - Z - 0.5) < 2) { inside = secs(); bot.interrupt_code = true; }
        if (inside === null && p.y < FLOOR + 1.5 && Math.abs(p.x - X) < 16 && Math.abs(p.z - Z) < 6) { inside = secs(); bot.interrupt_code = true; }
    }, 200);
    const done = await Promise.race([findPortalRoom(bot, { minutes: seconds / 60 }).then(r => r.reason, err => `THREW ${err.stack}`), sleep((seconds + 20) * 1000).then(() => 'TIME OVER')]);
    bot.interrupt_code = true;
    clearInterval(watch);
    bot.removeListener('death', onDeath);
    console.log(`WATER ${name} | ${inside !== null ? `in the room after ${inside} s` : `NOT in the room (${done})`} | shafts beside ${bot.portal_search?.sides?.length ?? 0} | highest y ${Math.max(...trace.map(t => t[2]))} | lowest health ${low.toFixed(0)}, air ${air}${died ? ', DIED' : ''} | ${trace.map(t => t.join(',')).join(' ')}`);
    if (pool.mobs) await rcon.run('kill @e[tag=shaft_test]');
    if (pool.sea) await run(`forceload remove ${X - 64} ${Z - 64} ${X + 63} ${Z + 63}`);
    await sleep(2500);
}
bot.quit(); rcon.close(); process.exit(0);
