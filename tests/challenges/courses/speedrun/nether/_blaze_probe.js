// Where and how often a blaze spawner spawns when the space round it is filled, measured on the server alone: no
// fighting, no agent. A bot in creative stands 10 blocks off (a spawner needs a player within 16) and notes every
// blaze from its spawn packet; RCON builds each variant and kills what came, so a cell is free again at once.
//
//   node tests/challenges/courses/speedrun/nether/_blaze_probe.js {server} {port} {rcon} fast
//   (phases: fast = spawners with a delay of one tick, to measure how soon a free cell is filled;
//            real = the spawner as fortresses have it, 200 to 800 ticks; hit = can a bot hit a blaze through a block)
//
// Places are in the Nether at 3000 3000, far from where any suite builds. Not a coordinate of a real world.

import mineflayer from 'mineflayer';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import path from 'path';
import { Rcon } from '../../../lib/rcon.js';
import { challenge_root } from '../../../lib/solution.js';
import { Vec3 } from 'vec3';
import { planChamber } from '../../../../../src/agent/library/nether_plan.js';

const [server, port, rcon_port, which = 'fast', only] = process.argv.slice(2);
const props = (() => {
    const servers = JSON.parse(readFileSync(path.join(challenge_root, 'config.local.json'), 'utf8')).servers;
    const text = readFileSync(path.join(servers[server], 'server.properties'), 'utf8');
    return Object.fromEntries(text.split('\n').filter(l => l.includes('=')).map(l => l.trim().split('=')));
})();
const S = [3000, 90, 3000]; // the spawner
const [X, Y, Z] = S;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rcon = await new Rcon('127.0.0.1', Number(rcon_port), props['rcon.password']).connect();
const cmd = (c) => rcon.run ? rcon.run(c) : rcon.command(c);
const nether = (c) => cmd(`execute in minecraft:the_nether run ${c}`);
const at = (dx, dy, dz) => `${X + dx} ${Y + dy} ${Z + dz}`;
const fill = (a, b, block) => nether(`fill ${at(...a)} ${at(...b)} ${block}`);
const box = `x=${X - 4},y=${Y - 4},z=${Z - 4},dx=8,dy=8,dz=8`; // the spawner's 9x9x9 count box
const killAll = async () => {
    await nether(`kill @e[type=blaze,x=${X},y=${Y},z=${Z},distance=..40]`);
    await nether(`kill @e[type=item,x=${X},y=${Y},z=${Z},distance=..40]`);
    await nether(`kill @e[type=experience_orb,x=${X},y=${Y},z=${Z},distance=..40]`);
};

for (const c of ['difficulty easy', 'gamerule doMobSpawning false', 'gamerule doDaylightCycle false', 'gamerule mobGriefing false'])
    await cmd(c);
await nether(`forceload add ${X - 32} ${Z - 32} ${X + 32} ${Z + 32}`);
// a stand for the bot, 10 blocks off on z, out of the spawner's reach
await fill([-12, -8, -12], [12, 8, 22], 'air');
await fill([-1, -1, 9], [1, -1, 11], 'nether_bricks');

const bot = mineflayer.createBot({ host: '127.0.0.1', port: Number(port), username: 'probe', auth: 'offline' });
await new Promise((res, rej) => { bot.once('spawn', res); bot.once('error', rej); bot.once('kicked', rej); });
await cmd('gamemode creative probe');
await nether(`tp probe ${X + 0.5} ${Y} ${Z + 10.5}`);
await sleep(4000);
console.log('bot in', bot.game.dimension, bot.entity.position);

let seen = [], kill_mode = true;
bot.on('entitySpawn', (e) => {
    if (e.name !== 'blaze') return;
    const p = e.position;
    seen.push({ t: Date.now(), dx: +(p.x - X - 0.5).toFixed(2), dy: +(p.y - Y).toFixed(2), dz: +(p.z - Z - 0.5).toFixed(2) });
    if (kill_mode) killAll();
});

const spawnerNbt = (fast) => fast
    ? 'Delay:1s,MinSpawnDelay:1s,MaxSpawnDelay:1s,SpawnCount:4s,MaxNearbyEntities:6s,RequiredPlayerRange:16s,SpawnRange:4s'
    : 'Delay:200s,MinSpawnDelay:200s,MaxSpawnDelay:800s,SpawnCount:4s,MaxNearbyEntities:6s,RequiredPlayerRange:16s,SpawnRange:4s';

// open cells, as [from, to] boxes relative to the spawner, inside a solid fill of 11x6x11 (dy -2..3)
const V = {
    open: { solid: false },
    c112_side: { open: [[[1, 0, 0], [1, 1, 0]]] },
    c112_side_low: { open: [[[1, -1, 0], [1, 0, 0]]] },
    c112_top: { open: [[[0, 1, 0], [0, 2, 0]]] },
    c113_side: { open: [[[1, -1, 0], [1, 1, 0]]] },
    c111_side: { open: [[[1, 0, 0], [1, 0, 0]]] },
    c122_side: { open: [[[1, 0, 0], [2, 1, 0]]] },
    c222_side: { open: [[[1, 0, 0], [2, 1, 1]]] },
    c332_side: { open: [[[1, 0, -1], [3, 1, 1]]] },
    c112_x4: { open: [[[1, 0, 0], [1, 1, 0]], [[-1, 0, 0], [-1, 1, 0]], [[0, 0, 1], [0, 1, 1]], [[0, 0, -1], [0, 1, -1]]] },
    c112_side_torch: { open: [[[1, 0, 0], [1, 1, 0]]], extra: [[[1, 0, 0], 'torch']] },
    c222_glow: { open: [[[1, 0, 0], [2, 1, 1]]], extra: [[[3, 0, 0], 'glowstone'], [[1, 2, 0], 'glowstone']] },
    c222_dark: { open: [[[1, 0, 0], [2, 1, 1]]], dark: true },
    c112_slabfloor: { open: [[[1, 0, 0], [1, 1, 0]]], extra: [[[1, 0, 0], 'nether_brick_slab[type=bottom]']] },
};

async function build(name, fast) {
    const v = V[name];
    await killAll();
    await fill([-6, -3, -6], [6, 4, 6], 'air');
    if (v.solid === false) await fill([-4, -2, -4], [4, -2, 4], 'nether_bricks'); // a dais under it, as found
    else {
        await fill([-5, -2, -5], [5, 3, 5], 'nether_bricks');
        for (const [a, b] of v.open) await fill(a, b, 'air');
        for (const [p, block] of v.extra ?? []) await nether(`setblock ${at(...p)} ${block}`);
    }
    await nether(`setblock ${at(0, 0, 0)} spawner{SpawnData:{entity:{id:"minecraft:blaze"}},${spawnerNbt(fast)}}`);
}

const results = [];
async function phase(name, seconds, { fast = true, kill = true } = {}) {
    kill_mode = kill;
    await build(name, fast);
    seen = [];
    const t0 = Date.now(); let most = 0;
    while (Date.now() - t0 < seconds * 1000) {
        await sleep(1000);
        if (!kill) {
            const r = await nether(`execute if entity @e[type=blaze,${box}]`);
            most = Math.max(most, Number(r?.match(/count: (\d+)/)?.[1] ?? 0));
        }
    }
    const got = seen.filter(s => s.t >= t0);
    const cells = {};
    for (const s of got) { const k = `${Math.floor(s.dx + 0.5)},${Math.floor(s.dy)},${Math.floor(s.dz + 0.5)}`; cells[k] = (cells[k] ?? 0) + 1; }
    const row = { name, fast, kill, seconds, spawned: got.length, per_min: +(got.length * 60 / seconds).toFixed(2), most_at_once: kill ? null : most, cells, positions: got.slice(0, 40).map(s => [s.dx, s.dy, s.dz]) };
    results.push(row);
    console.log(JSON.stringify(row));
    await killAll();
}

// Can a bot kill a blaze it can not see, through a block, and from how far? Does the blaze hurt it meanwhile?
// The blaze is summoned (no spawner) in a closed 1x1x2 cell; the bot stands under it or beside it.
const blazeHealth = async () => Number((await nether(`data get entity @e[type=blaze,${box},limit=1] Health`))?.match(/([\d.]+)f/)?.[1] ?? -1);
async function hitOne(label, bot_at, walls = [], seconds = 25) {
    await killAll();
    await fill([-5, -5, -5], [5, 3, 5], 'nether_bricks');
    await fill([1, 0, 0], [1, 1, 0], 'air'); // the blaze's cell
    const [bx, by, bz] = bot_at;
    await fill([bx, by, bz], [bx, by + 1, bz], 'air');
    // the way between, of `wall`: everything from the bot's column to the cell that is not the cell
    for (const [p, block] of walls) await nether(`setblock ${at(...p)} ${block}`);
    await cmd('gamemode survival probe'); await cmd('effect clear probe'); await cmd('effect give probe instant_health 1 5');
    await cmd('clear probe'); await cmd('item replace entity probe weapon.mainhand with diamond_sword');
    await cmd('item replace entity probe armor.chest with iron_chestplate');
    await nether(`tp probe ${X + bx + 0.5} ${Y + by} ${Z + bz + 0.5}`);
    await sleep(1500);
    await nether(`summon blaze ${X + 1.5} ${Y} ${Z + 0.5}`);
    await sleep(1500);
    const hp0 = bot.health; let hits = 0, killed_at = null;
    const t0 = Date.now(); const trace = [];
    while (Date.now() - t0 < seconds * 1000) {
        const e = bot.nearestEntity(x => x.name === 'blaze');
        if (e) { await bot.lookAt(e.position.offset(0, 0.9, 0), true); bot.attack(e); hits++; }
        await sleep(650);
        const h = await blazeHealth();
        trace.push(h);
        if (h < 0 && killed_at === null) { killed_at = (Date.now() - t0) / 1000; break; }
    }
    const rod_items = await nether(`execute if entity @e[type=item,${box}]`);
    const row = { name: `hit_${label}`, bot_at, walls, swings: hits, blaze_health: trace, killed_after_s: killed_at, bot_health_lost: +(hp0 - bot.health).toFixed(1), items_left: rod_items };
    results.push(row); console.log(JSON.stringify(row));
}
async function hitTests() {
    await cmd('gamemode creative probe');
    await hitOne('below_1', [1, -3, 0]);                 // under the floor: eye 1.4 from the blaze's feet
    await hitOne('side_wall1', [3, 0, 0]);               // beside, one block of wall between, 1.4 from its side
    await hitOne('side_wall2', [4, 0, 0]);               // two blocks between
    await hitOne('side_gap', [3, 0, 0], [[[2, 0, 0], 'nether_brick_slab[type=top]']], 20); // half a block open at its feet, wall above
    await hitOne('side_open', [3, 0, 0], [[[2, 0, 0], 'air'], [[2, 1, 0], 'air']], 20);    // nothing between: does it shoot?
    // the rod: kill one from below, then mine the floor and see whether the rod falls to the bot
    await hitOne('below_rod', [1, -3, 0], [], 25);
    await cmd('give probe stone_pickaxe');
    await sleep(500);
    const tool = bot.inventory.items().find(i => i.name === 'stone_pickaxe');
    if (tool) await bot.equip(tool, 'hand');
    const floor = bot.blockAt(bot.entity.position.offset(0, 2, 0).floored());
    console.log('floor above is', floor?.name);
    const before = bot.inventory.count(bot.registry.itemsByName.blaze_rod.id);
    try { await bot.dig(floor, true); } catch (err) { console.log('dig failed', err.message); }
    await sleep(2500);
    const after = bot.inventory.count(bot.registry.itemsByName.blaze_rod.id);
    const row = { name: 'rod_falls', rods_before: before, rods_after: after, items_left: await nether(`execute if entity @e[type=item,${box}]`) };
    results.push(row); console.log(JSON.stringify(row));
}

// The chamber, built by commands: everything the spawner can use filled, but one 1x1x2 cell beside it (feet at the
// spawner's height) and the bot's post one further out and one lower, so that the only opening is the face between
// the bot's head and the blaze's feet. A real spawner. The bot only strikes what is within 3 and eats under 13.
// variant 'box': all filled by commands. 'scene' / 'scene_reach': the dais of the nether suite's scene (a bridge 5 wide
// at y-2, the dais 7 by 9 at y-2 and -1), filled as planChamber says, all of it or only what the post reaches.
const sceneDais = (p) => {
    const [x, y, z] = [p.x - X, p.y - Y, p.z - Z];
    const name = x === 0 && y === 0 && z === 0 ? 'spawner'
        : (y === -2 && Math.abs(z) <= 2 && Math.abs(x) <= 12) || ((y === -2 || y === -1) && Math.abs(x) <= 3 && Math.abs(z) <= 4) ? 'nether_bricks' : 'air';
    return { name, position: p, boundingBox: name === 'air' ? 'empty' : 'block' };
};
async function chamber(seconds, variant = 'box') {
    await killAll();
    await fill([-12, -3, -6], [12, 4, 6], 'air');
    if (variant === 'box') {
        await fill([-5, -3, -5], [5, 3, 5], 'nether_bricks');
        await fill([1, 0, 0], [1, 1, 0], 'air');     // the blaze's cell
        await fill([2, -1, 0], [2, 0, 0], 'air');    // the bot's post: its head beside the cell's lower half
    } else {
        await fill([-12, -2, -2], [12, -2, 2], 'nether_bricks'); await fill([-3, -2, -4], [3, -1, 4], 'nether_bricks');
        const plan = planChamber(sceneDais, new Vec3(X, Y, Z), new Vec3(X + 12, Y - 1, Z));
        const cells = variant === 'scene_reach' ? plan.reach(plan.post.offset(0.5, 1.62, 0.5)) : plan.fill;
        for (const p of cells) await nether(`setblock ${p.x} ${p.y} ${p.z} nether_bricks`);
        for (const p of [...plan.dig, ...plan.cell]) await nether(`setblock ${p.x} ${p.y} ${p.z} air`);
        console.log(`chamber ${variant}: ${cells.length} of ${plan.fill.length} placed, post ${plan.post.minus(new Vec3(X, Y, Z))}, cell ${plan.cell[0].minus(new Vec3(X, Y, Z))}`);
        // the bot goes where the plan's post is: here it is always dx 2 (the planner's side toward from)
    }
    await nether(`setblock ${at(0, 0, 0)} spawner{SpawnData:{entity:{id:"minecraft:blaze"}},${spawnerNbt(false)}}`);
    await cmd('gamemode survival probe'); await cmd('clear probe'); await cmd('effect give probe instant_health 1 5');
    await cmd('item replace entity probe weapon.mainhand with diamond_sword');
    for (const [slot, item] of [['head', 'iron_helmet'], ['chest', 'iron_chestplate'], ['legs', 'iron_leggings'], ['feet', 'iron_boots']])
        await cmd(`item replace entity probe armor.${slot} with ${item}`);
    await cmd('give probe cooked_porkchop 10');
    // the spawner needs a player within 16: the bot itself, 2 blocks off
    await nether(`tp probe ${X + 2.5} ${Y - 1} ${Z + 0.5}`);
    await sleep(2000);
    kill_mode = false; seen = [];
    const t0 = Date.now(), hp0 = bot.health; let low = bot.health, swings = 0, hurt = 0, last = bot.health;
    const rods = () => bot.inventory.count(bot.registry.itemsByName.blaze_rod.id);
    const sword = () => bot.inventory.items().find(i => i.name === 'diamond_sword');
    const times = [];
    while (Date.now() - t0 < seconds * 1000) {
        if (bot.health < last) hurt += last - bot.health;
        last = bot.health; low = Math.min(low, bot.health);
        const e = bot.nearestEntity(x => x.name === 'blaze' && x.position.distanceTo(bot.entity.position) < 4);
        if (e) {
            if (bot.heldItem?.name !== 'diamond_sword' && sword()) await bot.equip(sword(), 'hand');
            await bot.lookAt(e.position.offset(0, 0.4, 0), true); bot.attack(e); swings++;
            await sleep(650); continue;
        }
        if (bot.food < 18) { const f = bot.inventory.items().find(i => i.name === 'cooked_porkchop'); if (f) { await bot.equip(f, 'hand'); try { await bot.consume(); } catch {} } }
        if (rods() > times.length) times.push(+((Date.now() - t0) / 1000).toFixed(0));
        await sleep(200);
    }
    const row = { name: `chamber_${variant}`, seconds, blazes: seen.length, blaze_per_min: +(seen.length * 60 / seconds).toFixed(2), rods: rods(), rods_per_min: +(rods() * 60 / seconds).toFixed(2), rod_times: times,
        swings, health_lost: +hurt.toFixed(1), lowest: low, hp0, positions: seen.map(s => [s.dx, s.dy, s.dz]),
        items_left: await nether(`execute if entity @e[type=item,${box}]`), blazes_left: await nether(`execute if entity @e[type=blaze,${box}]`) };
    results.push(row); console.log(JSON.stringify(row));
}

const out = path.join(challenge_root, 'results', `blaze_probe_${which}_${Date.now()}.json`);
mkdirSync(path.dirname(out), { recursive: true });
try {
    if (which === 'fast') {
        const names = only ? only.split(',') : ['open', 'c112_side', 'c112_top', 'c112_side_low', 'c113_side', 'c111_side', 'c122_side', 'c222_side', 'c332_side', 'c112_x4', 'c112_side_torch', 'c222_glow', 'c112_slabfloor'];
        for (const n of names) await phase(n, 30);
    } else if (which === 'hit') {
        await hitTests();
    } else if (which === 'chamber') {
        const [secs, variant] = (only ?? '240').split(',');
        await chamber(Number(secs), variant);
    } else if (which === 'real') {
        const names = only ? only.split(',') : ['c112_side', 'open'];
        for (const n of names) await phase(n, n === 'open' ? 180 : 270, { fast: false, kill: n !== 'open' });
    }
} finally {
    writeFileSync(out, JSON.stringify(results, null, 1));
    console.log('wrote', out);
    await killAll();
    bot.quit();
    process.exit(0);
}
