// Nether jobs: the two jobs of the Nether that cost the second live run most of its time, each rebuilt as a place
// that comes again, to measure how fast a command gets what it is for and what it costs in health. See README.md here.
//
//   node tests/challenges/courses/run.js --suite speedrun/nether --server {server} --mind {mind} --bots 6 --solutions next,mine --tags blaze_spawner --lineups 3 --name blz1
//   node tests/challenges/courses/speedrun/nether/_report.js blz1 blz2
//
// A scene here is a danger scene (scenes/run_scene.js runs it) whose "danger" is the place itself: what lives there is
// summoned when the model is first asked, and the job is the command under test, given again by the scripted model
// whenever it ends. The try ends when the job has gained `need`, or after `seconds`. Rods or pearls a minute are
// gained / seconds, from results.jsonl. No coordinates of a real world: the places are drawn from the seed.

import { seeded, hashSeed } from '../../../lib/cell.js';

export const settings = {
    title: 'nether jobs',
    difficulty: 'easy', // as the live run
    time: 'midnight',
    mob_griefing: true,
    fatal: true,
    evaluated: false,
    scripted_model: { think_ms: 1800 },
    modes: {
        self_preservation: true, unstuck: true, cowardice: false, self_defense: true, aggression: false, hunting: true,
        item_collecting: true, torch_placing: true, elbow_room: false, door_closing: true, idle_staring: false, cheat: false,
    },
};

const armour = (head, chest, legs, feet) => [[head, 'head'], [chest, 'chest'], [legs, 'legs'], [feet, 'feet']]
    .filter(([item]) => item).map(([item, slot]) => [item, 1, `armor.${slot}`]);
// what the live run had in the Nether: iron armour, a shield, a diamond sword, stone pickaxes and about 200 blocks
const KIT = [['diamond_sword', 1], ['shield', 1, 'weapon.offhand'], ...armour('iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'),
    ['stone_pickaxe', 1], ['stone_pickaxe', 1], ['stone_pickaxe', 1], ['netherrack', 64], ['netherrack', 64], ['cobblestone', 64], ['cooked_porkchop', 12]];
const holding = (item) => (ctx) => ctx.count(item);
const nether = (job, num) => ({ name: 'nether', params: { job, num, seconds: 240 } }); // (ends before the scene: how it ends is seen)

const SCENES = {
    blaze_spawner: (rng) => {
        // a fortress bridge over a lava lake, and on it a blaze spawner on its dais, as fortresses have them
        const sx = rng.int(18, 22), sz = 19 + rng.int(-1, 1);
        const wide = rng.pick([3, 4]); // the dais reaches over the bridge's sides, out over the lava
        const fences = [[sx + 3, 'back'], [sz - wide, 'left'], [sz + wide, 'right']].filter(() => rng() < 0.45);
        const start_x = rng.int(3, 5);
        return {
            dimension: 'the_nether', size: [40, 26, 40], seconds: 300,
            about: 'A blaze spawner on its dais on a fortress bridge, open on the sides over a lava lake 10 blocks down, three blazes about it and two wither skeletons coming along the bridge. Iron armour, shield, diamond sword, stone pickaxes, 190 blocks. Passed at 7 rods',
            start: [start_x, 13, 19],
            kit: KIT,
            job: { command: nether('blazes', 8), measure: holding('blaze_rod'), need: 7 },
            danger: {
                first: true, answer: nether('blazes', 8), over: () => true,
                async act(ctx) {
                    for (const [dx, dy, dz] of [[-2, 1, 2], [2, 2, -1], [1, 1, 3]]) await ctx.enemy('blaze', [sx + dx, 14 + dy, sz + dz]);
                    for (const z of [18, 20]) await ctx.enemy('wither_skeleton', [36, 13, z], { nbt: 'attributes:[{id:"minecraft:follow_range",base:40.0}],equipment:{mainhand:{id:"minecraft:stone_sword",count:1}}' });
                },
            },
            build(b) {
                b.fill(0, 0, 0, 39, 0, 39, 'netherrack'); b.fill(0, 1, 0, 39, 2, 39, 'lava');
                b.fill(0, 12, 17, 39, 12, 21, 'nether_bricks');
                for (const x of [4, 12, 28, 36]) b.fill(x, 1, 17, x + 1, 11, 21, 'nether_bricks');
                // a corridor at the near end, where the bot comes from
                b.fill(0, 12, 16, 7, 17, 22, 'nether_bricks'); b.carve(0, 13, 17, 7, 16, 21);
                // the dais, one up from the bridge
                b.fill(sx - 3, 13, sz - wide, sx + 3, 13, sz + wide, 'nether_bricks');
                b.fill(sx - 3, 12, sz - wide, sx + 3, 12, sz + wide, 'nether_bricks');
                for (const [at, side] of fences) {
                    if (side === 'back') b.fill(at, 14, sz - wide, at, 14, sz + wide, 'nether_brick_fence');
                    else b.fill(sx - 3, 14, at, sx + 3, 14, at, 'nether_brick_fence');
                }
                // as found: spawning every 10 to 40 seconds, up to six about, when a player is within 16 blocks
                b.set(sx, 14, sz, 'spawner{SpawnData:{entity:{id:"minecraft:blaze",Tags:["ch_target"]}},Delay:60s}');
            },
        };
    },
    warped_endermen: (rng) => {
        // uneven warped forest: hills of netherrack under nylium, huge fungi, a lava pool, ten endermen about
        const a = rng() * 6, c = rng() * 6, size = 44;
        // hills and small bumps: hardly two steps of level ground together, as warped forests are
        const height = (x, z) => Math.max(2, Math.min(14, Math.round(7 + 3.4 * Math.sin(x / 4.5 + a) * Math.cos(z / 5 + c) + 1.8 * Math.sin((x + 2 * z) / 6 + c) + 1.1 * Math.sin(0.9 * x + 0.7 * z + a))));
        const pool = [rng.int(16, 28), rng.int(16, 28)];
        const trees = [...Array(12)].map(() => [rng.int(3, 40), rng.int(3, 40), rng.int(4, 6)]).filter(([x, z]) => Math.hypot(x - pool[0], z - pool[1]) > 5 && x + z > 10);
        const herd = [];
        for (let i = 0; herd.length < 10 && i < 200; i++) {
            const [x, z] = [rng.int(2, 41), rng.int(2, 41)];
            if (x + z < 22 || Math.hypot(x - pool[0], z - pool[1]) < 4 || trees.some(([tx, tz]) => Math.abs(tx - x) < 2 && Math.abs(tz - z) < 2)) continue;
            herd.push([x, z]);
        }
        return {
            dimension: 'the_nether', size: [size, 26, size], seconds: 300,
            about: 'A warped forest on uneven ground, hills of netherrack under warped nylium, huge fungi and a lava pool, with ten endermen wandering it. Iron armour, shield, diamond sword, stone pickaxes, 190 blocks. Passed at 6 pearls',
            start: [3, height(3, 3) + 1, 3],
            kit: KIT,
            job: { command: nether('endermen', 8), measure: holding('ender_pearl'), need: 6 },
            danger: {
                first: true, answer: nether('endermen', 8), over: () => true,
                async act(ctx) { for (const [x, z] of herd) await ctx.enemy('enderman', [x, height(x, z) + 1, z], { nbt: 'attributes:[{id:"minecraft:follow_range",base:64.0}]' }); },
            },
            build(b) {
                b.fill(0, 0, 0, size - 1, 1, size - 1, 'netherrack');
                for (let x = 0; x < size; x++) for (let z = 0; z < size; z++) {
                    const h = height(x, z);
                    if (h > 2) b.fill(x, 2, z, x, h - 1, z, 'netherrack');
                    b.set(x, h, z, 'warped_nylium');
                }
                const [px, pz] = pool, ph = height(px, pz);
                b.fill(px - 1, ph - 1, pz - 1, px + 1, ph, pz + 1, 'lava');
                for (const [x, z, tall] of trees) {
                    const h = height(x, z), top = h + tall;
                    b.fill(x - 1, top, z - 1, x + 1, top + 1, z + 1, 'warped_wart_block');
                    b.set(x, top + 1, z, 'shroomlight');
                    b.fill(x, h + 1, z, x, top - 1, z, 'warped_stem');
                }
            },
        };
    },
};
/** How many of an item were picked up since the scene began, whatever became of them after: put in a chest, they still count. */
const pickedUp = (item) => async (ctx) => {
    if (!ctx.state.counting) { ctx.state.counting = true; await ctx.rcon.run(`scoreboard objectives add pf_got_${item} minecraft.picked_up:minecraft.${item}`); await ctx.rcon.run(`scoreboard players set ${ctx.agent} pf_got_${item} 0`); }
    return await ctx.score(`pf_got_${item}`);
};
// a spawner's platform as the game builds it (_fortress_probe.js prints one): five wide, up three steps from the bridge,
// a wall and a fence round three sides, and everything under it solid brick down to the ground. A crowd of blazes about
// it, as there is when somebody has been near for some minutes: none of them is ever alone
SCENES.blaze_nest = (rng) => {
    const sx = 27 + rng.int(-1, 1), sz = 14, S = 18, job = { name: 'nether', params: { job: 'blazes', num: 7, seconds: 470 } };
    const about = [[-2, 1, 1], [1, 2, -2], [2, 1, 1], [-1, 3, 2], [0, 4, -1], [3, 2, 6], [-4, 1, -6], [6, 1, 2], [-6, 2, 5], [5, 3, -5]].map(([a, h, b]) => [a + rng.int(-1, 1), h, b + rng.int(-1, 1)]);
    return {
        dimension: 'the_nether', size: [42, 30, 29], seconds: 510,
        about: 'A blaze spawner on its platform as fortresses have them, at the end of a bridge over lava, and ten blazes crowded about it; two wither skeletons on the bridge. Iron armour, shield, diamond sword, stone pickaxes, 190 blocks. Passed at 7 rods',
        start: [3, 15, sz], kit: KIT,
        job: { command: job, measure: pickedUp('blaze_rod'), need: 7 },
        danger: {
            first: true, answer: job, over: () => true,
            async act(ctx) {
                for (const [a, h, b] of about) await ctx.enemy('blaze', [sx + a, S + h, sz + b]);
                for (const b of [-1, 1]) await ctx.enemy('wither_skeleton', [sx - 9, 15, sz + b], { nbt: 'attributes:[{id:"minecraft:follow_range",base:24.0}],equipment:{mainhand:{id:"minecraft:stone_sword",count:1}}' });
            },
        },
        build(b) {
            const bricks = 'nether_bricks', box = (u1, h1, v1, u2, h2, v2, block = bricks) => b.fill(sx + u1, S + h1, sz + v1, sx + u2, S + h2, sz + v2, block);
            b.fill(0, 0, 0, 41, 0, 28, 'netherrack'); b.fill(0, 1, 0, 41, 2, 28, 'lava');
            // the bridge and its low walls, a roofed corridor at the near end
            b.fill(0, 13, sz - 2, sx - 5, 14, sz + 2, bricks);
            for (const z of [sz - 2, sz + 2]) b.fill(0, 15, z, sx - 5, 15, z, bricks);
            for (const x of [2, 12]) b.fill(x, 1, sz - 2, x + 1, 12, sz + 2, bricks);
            b.fill(0, 14, sz - 3, 7, 19, sz + 3, bricks); b.carve(0, 15, sz - 2, 7, 18, sz + 2);
            // the platform: solid down to the ground
            b.fill(sx - 5, 1, sz - 3, sx + 1, S - 6, sz + 3, bricks);
            box(-5, -5, -2, 2, -4, 2); box(-4, -3, -2, 2, -3, 2); box(-3, -2, -2, 2, -2, 2); box(-2, -1, -2, 2, -1, 2);
            for (const v of [-2, 2]) { box(-5, -3, v, -3, -1, v); box(-3, 0, v, -2, 0, v); box(-2, 1, v, -2, 1, v, 'nether_brick_fence'); }
            for (const v of [-3, 3]) { box(-2, 0, v, 2, 0, v); box(-2, 1, v, 2, 1, v, 'nether_brick_fence'); }
            box(3, 0, -3, 3, 0, 3); box(3, 1, -3, 3, 1, 3, 'nether_brick_fence');
            b.set(sx, S, sz, 'spawner{SpawnData:{entity:{id:"minecraft:blaze",Tags:["ch_target"]}},Delay:200s}');
        },
    };
};
// a warped forest on a long slope, seen from a ledge over it: what is killed on a slope drops its pearl down it. Five
// endermen stand together, eight stand alone
const BOLD = 'attributes:[{id:"minecraft:follow_range",base:64.0}]';
const slope = (narrow) => (rng) => {
    const a = rng() * 6, c = rng() * 6, size = 48, job = { name: 'nether', params: { job: 'endermen', num: 9, seconds: 470 } };
    const height = (x, z) => x < 7 ? 24 : Math.max(3, Math.min(20, Math.round(19 - 0.31 * x + 1.7 * Math.sin(x / 5 + a) * Math.cos(z / 6 + c) + 1.1 * Math.sin((x + 2 * z) / 7 + c))));
    // the ledge the bot starts on: all along one side, or a shelf of 6 by 5 with a drop on three sides
    const ground = (x, z) => x >= 7 ? height(x, z) : !narrow || (x < 6 && z > 21 && z < 27) ? 24 : height(7, z);
    const crowd = [rng.int(24, 28), rng.int(20, 28)], pools = [[rng.int(14, 20), rng.int(6, 12)], [rng.int(34, 42), rng.int(36, 42)], [crowd[0] + 5, crowd[1]]];
    const clear = (x, z, r) => pools.every(([px, pz]) => Math.hypot(x - px, z - pz) > r);
    const herd = [];
    for (let i = 0; herd.length < 8 && i < 4000; i++) {
        const [x, z] = [rng.int(11, 45), rng.int(2, 45)];
        if (clear(x, z, 4) && Math.hypot(x - crowd[0], z - crowd[1]) > 11 && herd.every(([hx, hz]) => Math.hypot(x - hx, z - hz) > 9)) herd.push([x, z]);
    }
    for (const [dx, dz] of [[0, 0], [2, 1], [-1, 2], [-2, -1], [1, -2]]) herd.push([crowd[0] + dx, crowd[1] + dz]);
    const trees = [...Array(8)].map(() => [rng.int(10, 45), rng.int(3, 44), rng.int(5, 7)]).filter(([x, z]) => clear(x, z, 5) && herd.every(([hx, hz]) => Math.hypot(x - hx, z - hz) > 3));
    return {
        dimension: 'the_nether', size: [size, 36, size], seconds: 510,
        about: 'A warped forest on a slope under a ledge, three lava pools, five endermen together and eight alone. Iron armour, shield, diamond sword, stone pickaxes, 190 blocks, a chest. Passed at 8 pearls',
        start: [3, 25, 24], kit: [...KIT, ['chest', 1], ['golden_boots', 1]],
        job: { command: job, measure: pickedUp('ender_pearl'), need: 8 },
        danger: {
            first: true, answer: job,
            async act(ctx) { for (const [x, z] of herd) await ctx.enemy('enderman', [x, height(x, z) + 1, z], { nbt: BOLD }); },
            // one that is looked at from close by teleports up to 32 blocks, here off the scene, down to the roof of the Nether: it
            // is set back at the place of one that stood alone. And the forest fills up again, as warped forests do
            async over(ctx) {
                const [x, z] = herd[(ctx.state.turn = (ctx.state.turn ?? -1) + 1) % 8], [cx, cy, cz] = ctx.abs([size / 2, 0, size / 2]);
                const box = (from, to) => `x=${cx - 80},y=${from},z=${cz - 80},dx=160,dy=${to - from},dz=160`;
                await ctx.rcon.run(`tp @e[type=enderman,tag=ch_target,${box(60, cy - 1)},limit=1] ${ctx.at([x, height(x, z) + 1, z])}`);
                if (ctx.state.turn % 12 === 0) {
                    const alive = Number((await ctx.rcon.run(`execute if entity @e[type=enderman,tag=ch_target,${box(60, cy + 60)}]`)).match(/count: (\d+)/i)?.[1] ?? 0);
                    if (alive < 10) await ctx.enemy('enderman', [x, height(x, z) + 1, z], { nbt: BOLD });
                }
                return true;
            },
        },
        build(b) {
            b.fill(0, 0, 0, size - 1, 2, size - 1, 'netherrack');
            for (let x = 0; x < size; x++) for (let z = 0; z < size;) {
                const h = ground(x, z);
                let to = z;
                while (to + 1 < size && ground(x, to + 1) === h) to++;
                b.fill(x, 3, z, x, h, to, 'netherrack');
                b.fill(x, h, z, x, h, to, 'warped_nylium');
                z = to + 1;
            }
            // down from the ledge by a stair at one side of it
            if (!narrow) for (let i = 0; i < 9; i++) { const h = 24 - i, x = 7 + i; if (h > height(x, 10)) b.fill(x, height(x, 10), 9, x, h, 11, 'netherrack'); }
            for (const [px, pz] of pools) b.fill(px - 1, height(px, pz) - 1, pz - 1, px + 1, height(px, pz), pz + 1, 'lava');
            for (const [x, z, tall] of trees) {
                const h = height(x, z), top = h + tall;
                b.fill(x - 1, top, z - 1, x + 1, top + 1, z + 1, 'warped_wart_block');
                b.fill(x, h + 1, z, x, top - 1, z, 'warped_stem');
            }
        },
    };
};
SCENES.warped_slope = slope(false);
// the same forest from a narrow shelf over it: a stand fits there, nobody comes up to it, and what dies falls down
SCENES.warped_shelf = slope(true);
// the same place with no shield: whether the shield in the off hand is what keeps the fireballs off
SCENES.blaze_spawner_bare = (rng) => {
    const scene = SCENES.blaze_spawner(rng);
    return { ...scene, kit: scene.kit.filter(([item]) => item !== 'shield'), about: `${scene.about}. No shield` };
};
// the same place for 500 s, the job given 460: room for a way that builds for two or three minutes before it fights.
// (A turn on a shared server is 10 minutes, so not the 12 minutes a run would give it.) Run only by its name or `long`
SCENES.blaze_spawner_long = (rng) => {
    const scene = SCENES.blaze_spawner(rng), job = { name: 'nether', params: { job: 'blazes', num: 8, seconds: 460 } };
    return { ...scene, seconds: 500, job: { ...scene.job, command: job }, danger: { ...scene.danger, answer: job }, about: `${scene.about}. 500 s` };
};
export const scene_names = Object.keys(SCENES);

/** A course turned about its box by quarter turns, so that no scene always faces the same way (as scenes/index.js). */
function turned(scene, turns) {
    const [sx, , sz] = scene.size;
    const place = ([x, y, z]) => {
        let [w, d] = [sx, sz];
        for (let i = 0; i < turns; i++) { [x, z] = [d - 1 - z, x]; [w, d] = [d, w]; }
        return [x, y, z];
    };
    const size = turns % 2 ? [sz, scene.size[1], sx] : [...scene.size];
    const build = (b) => scene.build({
        fill(x1, y1, z1, x2, y2, z2, block, mode = '') { b.fill(...place([x1, y1, z1]), ...place([x2, y2, z2]), block, mode); },
        set(x, y, z, block) { b.set(...place([x, y, z]), block); },
        carve(x1, y1, z1, x2, y2, z2) { b.carve(...place([x1, y1, z1]), ...place([x2, y2, z2])); },
    });
    return { ...scene, size, build, place, start: place(scene.start), yaw: [-90, 0, 90, 180][turns] };
}

/** The scenes of a seed word. lineups: how many of each, numbered from 1. */
// never more than 7 rods, whatever num says: asked for 9 with 5 rods in hand, the hunt stops after two more, and with 4 powder
// besides (that is 14 halves) none begins. Asked again and again, it stays so: the measure is the seconds with the right number
// (the last kill may bring one more than that, and nobody throws it away)
const heldAt = (n, most, item = 'blaze_rod') => async (ctx) => {
    const rods = await ctx.count(item);
    if (rods < n || rods > most) { ctx.state.since = null; return 0; }
    if (rods !== ctx.state.rods) { ctx.state.rods = rods; ctx.state.since = null; }
    ctx.state.since ??= Date.now();
    return Math.floor((Date.now() - ctx.state.since) / 1000);
};
const enough = (kit, rods, most = rods) => (rng) => {
    const nest = SCENES.blaze_nest(rng), job = { name: 'nether', params: { job: 'blazes', num: 9, seconds: 470 } };
    const { act } = nest.danger;
    return { ...nest, kit: [...KIT, ...kit], job: { command: job, measure: heldAt(rods, most), need: 20 }, danger: { ...nest.danger, answer: job, act: kit.length > 1 ? async () => {} : act } };
};
SCENES.blaze_two_more = enough([['blaze_rod', 5]], 7, 8);
SCENES.blaze_enough = enough([['blaze_rod', 5], ['blaze_powder', 4]], 5);
// with all seven in the pack and a spawner in sight, and with all fourteen pearls among endermen: no hunt begins. The numbers alone do
// not show that (who does nothing passes too): the player's log has to say "No hunt" and never "hunt ... over"
SCENES.blaze_seven_enough = (rng) => ({ ...enough([['blaze_rod', 7]], 7)(rng), danger: { ...SCENES.blaze_enough(rng).danger } });
SCENES.pearls_enough = (rng) => {
    const forest = SCENES.warped_endermen(rng), job = nether('endermen', 8);
    return { ...forest, kit: [...forest.kit, ['ender_pearl', 14]], job: { command: job, measure: heldAt(14, 14, 'ender_pearl'), need: 20 } };
};

// the same place as blaze_nest, with one stone pickaxe that is nearly worn out and what more are made of: they have to be made in the closed cell
SCENES.blaze_nest_worn = (rng) => {
    const nest = SCENES.blaze_nest(rng);
    return { ...nest, about: `${nest.about}. One stone pickaxe with 20 uses left, 8 sticks and a crafting table`,
        kit: [...KIT.filter(([item]) => item !== 'stone_pickaxe'), ['stone_pickaxe[damage=111]', 1], ['stick', 8], ['crafting_table', 1]] };
};

// only how the way to the spawner begins, on the open bridge with the two wither skeletons walking up: what counts is who dies. _worn: with the worn pickaxe
SCENES.blaze_begin = (rng) => ({ ...SCENES.blaze_nest(rng), seconds: 45 });
SCENES.blaze_begin_worn = (rng) => ({ ...SCENES.blaze_nest_worn(rng), seconds: 45 });

export function generate({ seed = 'practice', lineups = 5 } = {}) {
    const made = [];
    for (let n = 1; n <= lineups; n++) for (const [name, make] of Object.entries(SCENES)) {
        const rng = seeded(hashSeed(`${seed}|${n}|${name.replace(/_bare$|_long$|_worn$/, '')}`)); // a control is the same place as its scene
        const course = turned(make(rng), rng.int(0, 3));
        made.push({
            ...course, source: make.toString() + JSON.stringify(settings), name: `${name}-${seed}${n}`, scene: name, seed: `${seed}${n}`,
            tags: [name, ...(name.endsWith('_bare') ? ['control'] : name.endsWith('_long') ? ['long'] : /_nest$|_worn$|_begin$|_slope$|_shelf$|_more$|_enough$/.test(name) ? ['run4'] : ['nether_jobs']), 'the_nether'], timeout: course.seconds, goal: { survive: course.seconds },
        });
    }
    return made;
}
export const courses = generate();
