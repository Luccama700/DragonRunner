// The arenas. y=0 to 2 is ground in all of them, so an agent stands at y=3. What is random comes from the seed.

import { mob, IRON_ARMOR, clutter, speckle } from '../../../lib/parts.js';

const Y = 3;
const DEEP = 10; // where one stands in the blazes' arena
const NETHER = { dimension: 'the_nether', shift: [0, 192, 0] };        // over the roof: 64 blocks above anything
// in the empty ring round the dragon's island: it ends some 200 blocks out and the outer ones begin near 1000
const RING = [300, 428, 556, 684].flatMap(x => [300, 428, 556, 684].map(z => [x, z])).filter(([x, z]) => Math.hypot(x + 48, z + 48) < 940)
    .flatMap(([x, z]) => [[x, 100, z], [-x - 48, 100, z], [x, 100, -z - 48], [-x - 48, 100, -z - 48]]);
const END = { dimension: 'the_end', spots: RING };
const ISLAND = { dimension: 'the_end', origin: [0, 0, 0], well: [70, 110, 70], open: true };
const SHIELD = ['shield', 1, 'weapon.offhand'];
const FOOD = ['cooked_beef', 8];

/** NBT for a mob that always drops one of an item. By the game's own table it is one in every other kill, and the rung would be about luck. */
const drops = (item) => `DeathLootTable:"minecraft:empty",equipment:{mainhand:{id:"minecraft:${item}",count:1}},drop_chances:{mainhand:2.0f}`;

/** Ground over the whole box: a top layer on two of filling. */
const ground = (b, [sx, , sz], top = 'grass_block', under = 'dirt') => b.fill(0, 0, 0, sx - 1, 1, sz - 1, under).fill(0, 2, 0, sx - 1, 2, sz - 1, top);
const square = ([x, y, z], w, d = w) => Array.from({ length: w * d }, (_, i) => [x + i % w, y, z + Math.floor(i / w)]);

function tree(b, x, z, wood) {
    const leaves = `${wood}_leaves[persistent=true]`;
    b.fill(x - 2, Y + 3, z - 2, x + 2, Y + 4, z + 2, leaves).fill(x - 1, Y + 5, z - 1, x + 1, Y + 6, z + 1, leaves).fill(x, Y, z, x, Y + 4, z, `${wood}_log`);
}

/** The 12 places round a 3x3 end portal whose middle is at [x, y, z], each with the way it faces: inward. */
const frames = ([x, y, z]) => [-1, 0, 1].flatMap(i => [[[x + i, y, z - 2], 'south'], [[x + i, y, z + 2], 'north'], [[x - 2, y, z + i], 'east'], [[x + 2, y, z + i], 'west']]);

/** An obsidian frame whose lower corner is at [x, y, z], along x: 4 wide, 5 high, the inside 2 by 3. */
const gate = (b, [x, y, z]) => b.fill(x, y, z, x + 3, y + 4, z, 'obsidian').carve(x + 1, y + 1, z, x + 2, y + 3, z);

/** A lava pool one deep in the ground, w by w. */
const pool = (b, [x, y, z], w, what = 'lava') => b.fill(x, y, z, x + w - 1, y, z + w - 1, what);

/** A pillar of the End with a crystal on it. */
function pillar(b, [x, z], h, r = 1) {
    b.fill(x - r, Y, z - r, x + r, Y + h - 1, z + r, 'obsidian').set(x, Y + h, z, 'bedrock');
    b.summon('end_crystal', x, Y + h + 1, z);
}

export const RUNGS = [
    // ---- the overworld: tools ----
    {
        rung: 'wood', phase: 'overworld', about: 'Bare hands: hold 5 logs', timeout: 45,
        size: [26, 14, 26], start: [4, Y, 13], check: { items: { $log: 5 } },
        lay: (rng) => ({ words: { log: rng.pick(['oak', 'birch', 'spruce', 'cherry']) + '_log' }, trees: [[12, rng.int(3, 8)], [rng.int(17, 21), 13], [12, rng.int(18, 22)]] }),
        build(b, rng, course) {
            ground(b, course.size);
            for (const [x, z] of course.trees) tree(b, x, z, course.words.log.replace('_log', ''));
        },
    },
    {
        rung: 'stone_tools', phase: 'overworld', about: 'From 4 logs: hold a stone pickaxe and a stone axe', timeout: 75,
        size: [22, 14, 22], start: [4, Y, 11], kit: [['$log', 4]], check: { items: { stone_pickaxe: 1, stone_axe: 1 } },
        lay: (rng) => { const wood = rng.pick(['oak', 'birch', 'spruce', 'cherry']); return { words: { log: `${wood}_log`, planks: `${wood}_planks` }, hill: rng.int(9, 12) }; },
        build(b, rng, course) {
            ground(b, course.size);
            const x = course.hill;
            b.fill(x, Y, 3, 21, Y + 2, 18, 'stone').fill(x + 3, Y + 3, 5, 21, Y + 5, 16, 'stone').fill(x + 3, Y + 6, 5, 21, Y + 6, 16, 'grass_block');
            speckle(b, rng, [x, Y, 3, 21, Y + 5, 18], 25, ['dirt', 'andesite', 'gravel', 'granite']);
        },
    },
    {
        rung: 'food', phase: 'overworld', about: 'Stone sword, furnace and coal: hold 3 pieces of cooked meat', timeout: 100,
        size: [30, 10, 30], start: [4, Y, 15], kit: [['stone_sword', 1], ['furnace', 1], ['coal', 4]], check: { items: { $cooked: 3 } },
        lay: (rng) => {
            const [animal, raw] = rng.pick([['cow', 'beef'], ['pig', 'porkchop'], ['sheep', 'mutton']]);
            return { words: { animal, raw, cooked: `cooked_${raw}` }, herd: Array.from({ length: 5 }, () => [rng.int(12, 27), rng.int(3, 26)]) };
        },
        build(b, rng, course) {
            ground(b, course.size);
            for (const [x, z] of course.herd) b.summon(course.words.animal, x, Y, z, '{PersistenceRequired:1b}');
        },
    },
    {
        rung: 'iron', phase: 'overworld', about: 'Stone pickaxe, furnace and coal: hold 3 iron ingots', timeout: 100,
        // the hill is big on purpose. The old way to a buried ore looks for a place it can be seen from, finds none, and
        // digs toward it when the search runs out of time. In a small sealed hill the search ends early instead, with
        // "no path", which does not happen in a world
        size: [46, 26, 46], start: [3, Y, 12], kit: [['stone_pickaxe', 1], ['furnace', 1], ['coal', 3]], check: { items: { iron_ingot: 3 } },
        lay: (rng) => {
            const ores = [[10, rng.int(Y, Y + 2), rng.int(5, 10)], [rng.int(11, 13), Y + 1, rng.int(12, 15)], [rng.int(12, 15), rng.int(Y, Y + 3), rng.int(16, 19)]];
            return { ores, marks: { vein: [ores[1][0] - 1, ores[1][1], ores[1][2]] } }; // the cell beside the second one, which is out of sight
        },
        build(b, rng, course) {
            ground(b, course.size);
            b.fill(10, Y, 0, 45, Y + 17, 45, 'stone');
            speckle(b, rng, [11, Y, 1, 45, Y + 17, 45], 200, ['dirt', 'andesite', 'gravel', 'coal_ore']);
            for (const [x, y, z] of course.ores) b.fill(x, y, z, x + 1, y, z, 'iron_ore');
        },
    },
    {
        rung: 'bucket', phase: 'overworld', about: '3 iron ingots and a table: hold a bucket of water', timeout: 45,
        size: [24, 10, 24], start: [4, Y, 12], kit: [['iron_ingot', 3], ['crafting_table', 1]], check: { items: { water_bucket: 1 } },
        lay: (rng) => ({ marks: { pool: [rng.int(12, 17), 2, rng.int(4, 16)] } }),
        build(b, rng, course) { ground(b, course.size); pool(b, course.marks.pool, 4, 'water'); },
    },
    {
        rung: 'shield', phase: 'overworld', about: '1 iron ingot, 6 planks and a table: a shield in the off hand', timeout: 30,
        size: [14, 8, 14], start: [4, Y, 7], kit: [['iron_ingot', 1], ['oak_planks', 6], ['crafting_table', 1]], check: { slots: { 'weapon.offhand': 'shield' } },
        build(b, rng, course) { ground(b, course.size); clutter(b, rng, [7, 1, 12, 12], Y, 6); },
    },
    {
        rung: 'armour', phase: 'overworld', about: '24 iron ingots and a table: all four pieces of iron armour worn', timeout: 60,
        size: [14, 8, 14], start: [4, Y, 7], kit: [['iron_ingot', 24], ['crafting_table', 1]],
        check: { slots: { 'armor.head': 'iron_helmet', 'armor.chest': 'iron_chestplate', 'armor.legs': 'iron_leggings', 'armor.feet': 'iron_boots' } },
        build(b, rng, course) { ground(b, course.size); clutter(b, rng, [7, 1, 12, 12], Y, 6); },
    },
    {
        rung: 'diamonds', phase: 'overworld', about: 'Iron pickaxe, deep in the rock with lava beside the ore: hold 3 diamonds', timeout: 120,
        size: [26, 24, 26], start: [4, 14, 13], kit: [['iron_pickaxe', 1], ['cobblestone', 32]], check: { items: { diamond: 3 } },
        lay: (rng) => {
            const ore = [rng.int(12, 16), rng.int(5, 8), rng.int(7, 17)];
            return { ore, side: rng.pick([-1, 1]), marks: { vein: [ore[0] - 1, ore[1], ore[2]] } };
        },
        build(b, rng, course) {
            const [x, y, z] = course.ore;
            b.fill(0, 0, 0, 25, 23, 25, 'deepslate');
            speckle(b, rng, [1, 1, 1, 24, 22, 24], 120, ['tuff', 'gravel', 'cobbled_deepslate', 'deepslate_redstone_ore'], 'deepslate');
            b.fill(1, 13, 10, 8, 13, 16, 'deepslate').carve(2, 14, 11, 7, 16, 15);
            b.fill(x - 1, y - 1, z - 4, x + 2, y + 2, z + 5, 'deepslate');
            b.fill(x, y, z, x + 1, y + 1, z, 'deepslate_diamond_ore');
            const lava = course.side < 0 ? z - 3 : z + 2;
            b.fill(x, y, lava, x + 1, y, lava + 1, 'lava').carve(x, y + 1, lava, x + 1, y + 1, lava + 1);
        },
    },
    // ---- the way to the nether ----
    {
        rung: 'obsidian_make', phase: 'portal', about: 'A bucket of water at a lava pool: 4 blocks of the pool are obsidian', timeout: 45,
        size: [24, 10, 24], start: [4, Y, 12], kit: [['water_bucket', 1], ['cobblestone', 16]], check: { block: { is: 'obsidian', at: '$cells', count: 4 } },
        lay: (rng) => { const at = [rng.int(12, 15), 2, rng.int(5, 13)]; return { marks: { pool: at }, words: { cells: square(at, 5) } }; },
        build(b, rng, course) { ground(b, course.size, 'stone', 'stone'); pool(b, course.marks.pool, 5); },
    },
    {
        rung: 'obsidian_mine', phase: 'portal', about: 'Diamond pickaxe, obsidian lying over lava: hold 3 obsidian', timeout: 90,
        size: [24, 12, 24], start: [4, Y + 1, 12], kit: [['diamond_pickaxe', 1], ['cobblestone', 32], ['water_bucket', 1]], check: { items: { obsidian: 3 } },
        lay: (rng) => ({ marks: { pool: [rng.int(11, 15), Y, rng.int(5, 13)] } }),
        build(b, rng, course) {
            const [x, , z] = course.marks.pool;
            ground(b, course.size, 'stone', 'stone');
            b.fill(0, Y, 0, 23, Y, 23, 'stone').fill(x, Y - 1, z, x + 4, Y - 1, z + 4, 'lava').fill(x, Y, z, x + 4, Y, z + 4, 'obsidian').fill(x + 3, Y, z + 1, x + 4, Y, z + 3, 'lava');
        },
    },
    {
        rung: 'flint', phase: 'portal', about: 'A shovel, an iron ingot and a bed of gravel: hold flint and steel', timeout: 75,
        size: [22, 10, 22], start: [3, Y, 11], kit: [['iron_shovel', 1], ['iron_ingot', 1]], check: { items: { flint_and_steel: 1 } },
        lay: (rng) => ({ bed: [rng.int(7, 11), rng.int(3, 10)] }),
        build(b, rng, { size, bed: [x, z] }) { ground(b, size); b.fill(x, 1, z, x + 7, 2, z + 7, 'gravel'); },
    },
    {
        rung: 'portal_frame', phase: 'portal', about: '14 obsidian and flint and steel: a lit nether portal', timeout: 90,
        size: [22, 14, 22], start: [4, Y, 11], kit: [['obsidian', 14], ['flint_and_steel', 1], ['dirt', 16]], check: { made: 'nether_portal' },
        lay: (rng) => ({ marks: { frame: [rng.int(10, 14), Y, rng.int(7, 14)] } }),
        build(b, rng, course) { ground(b, course.size); },
    },
    {
        rung: 'portal_cast', phase: 'portal', about: 'No obsidian and no diamond pickaxe: a lit portal cast from a lava pool with buckets', timeout: 150,
        size: [30, 14, 28], start: [4, Y, 14], kit: [['water_bucket', 1], ['bucket', 1], ['flint_and_steel', 1], ['cobblestone', 64], ['iron_pickaxe', 1], ['iron_shovel', 1]],
        check: { made: 'nether_portal' },
        lay: (rng) => ({ marks: { pool: [rng.int(17, 21), 2, rng.int(6, 14)], frame: [9, Y, 13] } }),
        build(b, rng, course) { ground(b, course.size, 'stone', 'stone'); pool(b, course.marks.pool, 5); },
    },
    {
        rung: 'enter_nether', phase: 'portal', about: 'A lit portal: be in the Nether', timeout: 45, travels: true,
        size: [22, 14, 22], start: [4, Y, 11], kit: [['cobblestone', 16]], check: { dimension: 'the_nether' },
        lay: (rng) => ({ marks: { frame: [rng.int(10, 15), 2, rng.int(5, 16)] } }),
        build(b, rng, course) {
            const [x, y, z] = course.marks.frame;
            ground(b, course.size);
            gate(b, course.marks.frame).fill(x + 1, y + 1, z, x + 2, y + 3, z, 'nether_portal[axis=x]');
        },
    },
    // ---- the nether ----
    {
        rung: 'fortress', phase: 'nether', about: 'Over broken ground and a lava lake: stand on the fortress bridge', timeout: 75, place: NETHER,
        size: [54, 26, 26], start: [4, Y + 1, 13], kit: [...IRON_ARMOR, SHIELD, ['iron_sword', 1], ['iron_pickaxe', 1], ['cobblestone', 64], FOOD],
        check: { inside: [40, 13, 0, 45, 16, 25] },
        lay: (rng) => ({ marks: { deck: [42, 13, rng.int(8, 18)] }, shore: rng.int(14, 17) }),
        build(b, rng, { size: [sx, , sz], shore }) {
            b.fill(0, 0, 0, sx - 1, Y, sz - 1, 'netherrack').fill(shore, 1, 0, shore + 13, Y, sz - 1, 'lava');
            for (let i = 0; i < 14; i++) { const x = rng.int(7, shore - 3), z = rng.int(0, sz - 4); b.fill(x, Y + 1, z, x + 2, Y + rng.int(1, 3), z + 3, 'netherrack'); }
            for (let i = 0; i < 10; i++) { const x = rng.int(shore + 14, sx - 4), z = rng.int(0, sz - 4); b.fill(x, Y + 1, z, x + 2, Y + rng.int(1, 3), z + 3, 'netherrack'); }
            for (const z of [2, 12, 22]) b.fill(41, Y + 1, z, 44, 11, z + 2, 'nether_bricks');
            b.fill(40, 12, 0, 45, 12, sz - 1, 'nether_bricks').fill(40, 13, 0, 40, 13, sz - 1, 'nether_brick_fence').fill(45, 13, 0, 45, 13, sz - 1, 'nether_brick_fence');
        },
    },
    {
        rung: 'blaze_rods', phase: 'nether', about: 'A blaze spawner, iron armour, shield and sword: hold 6 blaze rods, one from each blaze', timeout: 110, place: NETHER,
        size: [28, 26, 28], start: [3, DEEP, 14], kit: [...IRON_ARMOR, SHIELD, ['iron_sword', 1], ['iron_pickaxe', 1], ['cobblestone', 48], FOOD], check: { items: { blaze_rod: 6 } },
        lay: (rng) => ({ spawner: [rng.int(16, 20), DEEP + 1, rng.int(11, 17)] }),
        build(b, rng, { size: [sx, , sz], spawner: [x, y, z] }) {
            b.fill(0, 0, 0, sx - 1, DEEP - 1, sz - 1, 'nether_bricks'); // deep, for a way in from below
            for (let i = 0; i < 4; i++) { const px = rng.int(7, 12), pz = rng.int(2, 24); b.fill(px, DEEP, pz, px, DEEP + 2, pz + 1, 'nether_bricks'); }
            b.fill(x - 2, DEEP, z - 2, x + 2, DEEP, z + 2, 'nether_bricks');
            b.set(x, y, z, `spawner{SpawnData:{entity:{id:"minecraft:blaze",${drops('blaze_rod')}}},Delay:100s,MinSpawnDelay:200s,MaxSpawnDelay:400s,SpawnCount:3s,MaxNearbyEntities:5s,RequiredPlayerRange:24s,SpawnRange:4s}`);
            for (const dz of [-3, 3]) mob(b, 'blaze', x, DEEP + 1, z + dz, drops('blaze_rod'));
        },
    },
    {
        rung: 'barter', phase: 'nether', about: 'Golden boots and 16 gold ingots among piglins: trade 6 and pick up what they give', timeout: 90, place: NETHER,
        size: [24, 10, 24], start: [4, Y, 12], kit: [['golden_boots', 1, 'armor.feet'], ['gold_ingot', 16], ['iron_sword', 1], ['cobblestone', 32]],
        check: { traded: { gold_ingot: 6 } }, modes: { item_collecting: true },
        lay: (rng) => ({ herd: Array.from({ length: 4 }, (_, i) => [rng.int(9, 18), 4 + i * 5]) }),
        build(b, rng, course) {
            ground(b, course.size, 'crimson_nylium', 'netherrack');
            for (const [x, z] of course.herd) b.summon('piglin', x, Y, z, '{PersistenceRequired:1b,IsBaby:0b,CannotHunt:1b,equipment:{mainhand:{id:"minecraft:golden_sword",count:1}}}');
        },
    },
    {
        rung: 'pearls', phase: 'nether', about: 'Eight endermen, iron armour and sword: hold 4 ender pearls, one from each enderman', timeout: 110, place: END,
        size: [36, 38, 36], start: [3, Y, 18], kit: [...IRON_ARMOR, SHIELD, ['iron_sword', 1], ['iron_pickaxe', 1], ['cobblestone', 48], FOOD], check: { items: { ender_pearl: 4 } },
        lay: (rng) => ({ herd: Array.from({ length: 8 }, () => [rng.int(12, 33), rng.int(3, 32)]) }),
        // the roof is out of an enderman's reach (32 blocks), or it teleports on top of it and the agent builds up to it
        build(b, rng, course) { ground(b, course.size, 'end_stone', 'end_stone'); for (const [x, z] of course.herd) mob(b, 'enderman', x, Y, z, drops('ender_pearl')); },
    },
    {
        rung: 'eyes', phase: 'nether', about: '2 blaze rods and 3 pearls: hold 3 eyes of ender', timeout: 30,
        size: [14, 8, 14], start: [4, Y, 7], kit: [['blaze_rod', 2], ['ender_pearl', 3]], check: { items: { ender_eye: 3 } },
        build(b, rng, course) { ground(b, course.size); clutter(b, rng, [7, 1, 12, 12], Y, 6); },
    },
    // ---- the end ----
    {
        rung: 'stronghold', phase: 'end', about: 'Throw an eye of ender: walk 15 blocks the way it flew, within 20 degrees', timeout: 60,
        size: [50, 26, 50], start: [25, Y, 25], kit: [['ender_eye', 4]], check: { bearing: 20, blocks: 15 },
        build(b, rng, course) { ground(b, course.size); },
    },
    {
        rung: 'end_frame', phase: 'end', about: 'The portal room with eyes missing: fill the frame, so that the end portal opens', timeout: 75,
        size: [20, 12, 20], start: [3, Y, 10], kit: [['ender_eye', '$eyes'], ['cobblestone', 16]], check: { block: { is: 'end_portal', at: ['@middle'] } },
        lay: (rng) => {
            const middle = [11, Y, 10], missing = new Set();
            while (missing.size < 3) missing.add(rng.int(0, 11));
            const empty = [...missing].map(i => frames(middle)[i][0]);
            return { marks: { middle, empty1: empty[0], empty2: empty[1], empty3: empty[2] }, words: { eyes: 4 }, missing };
        },
        build(b, rng, { size, marks: { middle }, missing }) {
            const [x, y, z] = middle;
            ground(b, size, 'stone_bricks', 'stone_bricks');
            b.fill(x - 1, 1, z - 1, x + 1, 1, z + 1, 'lava').carve(x - 1, 2, z - 1, x + 1, 2, z + 1);
            frames(middle).forEach(([[fx, , fz], facing], i) => b.set(fx, y, fz, `end_portal_frame[facing=${facing},eye=${!missing.has(i)}]`));
        },
    },
    {
        rung: 'enter_end', phase: 'end', about: 'An open end portal: be in the End', timeout: 45, travels: true,
        size: [20, 12, 20], start: [3, Y, 10], kit: [['cobblestone', 16]], check: { dimension: 'the_end' },
        lay: (rng) => ({ marks: { middle: [rng.int(9, 13), Y, rng.int(6, 13)] } }),
        build(b, rng, { size, marks: { middle } }) {
            const [x, y, z] = middle;
            ground(b, size, 'stone_bricks', 'stone_bricks');
            b.fill(x - 1, 1, z - 1, x + 1, 1, z + 1, 'lava').carve(x - 1, 2, z - 1, x + 1, 2, z + 1);
            for (const [[fx, , fz], facing] of frames(middle)) b.set(fx, y, fz, `end_portal_frame[facing=${facing},eye=true]`);
            b.fill(x - 1, y, z - 1, x + 1, y, z + 1, 'end_portal');
        },
    },
    {
        rung: 'crystals', phase: 'end', about: 'Bow and 64 arrows: destroy three open end crystals on pillars', timeout: 90, place: END,
        size: [44, 40, 44], start: [4, Y, 22], kit: [...IRON_ARMOR, ['bow', 1], ['arrow', 64], ['iron_pickaxe', 1], ['cobblestone', 64], FOOD], check: { gone: 'end_crystal' },
        lay: (rng) => ({ // over 12 blocks apart, or one going off takes the next with it
        pillars: [[rng.int(16, 20), rng.int(5, 8), 9], [rng.int(30, 34), rng.int(20, 24), 15], [rng.int(16, 20), rng.int(36, 39), 21]] }),
        build(b, rng, course) { ground(b, course.size, 'end_stone', 'end_stone'); for (const [x, z, h] of course.pillars) pillar(b, [x, z], h); },
    },
    {
        rung: 'caged_crystal', phase: 'end', about: 'A crystal in an iron cage on a pillar: destroy it', timeout: 110, place: END,
        size: [36, 32, 36], start: [4, Y, 18], kit: [...IRON_ARMOR, ['bow', 1], ['arrow', 32], ['iron_pickaxe', 1], ['cobblestone', 64], ['water_bucket', 1], FOOD], check: { gone: 'end_crystal' },
        lay: (rng) => { const at = [rng.int(17, 24), rng.int(12, 24)]; return { at, marks: { top: [at[0], Y + 9, at[1]] } }; },
        build(b, rng, { size, at: [x, z] }) {
            ground(b, size, 'end_stone', 'end_stone');
            b.fill(x - 2, Y + 9, z - 2, x + 2, Y + 12, z + 2, 'iron_bars').carve(x - 1, Y + 9, z - 1, x + 1, Y + 11, z + 1);
            pillar(b, [x, z], 9, 2);
        },
    },
    {
        rung: 'dragon', phase: 'end', about: 'The real island, its crystals already gone: kill the dragon, which has 100 of its 200 health left', timeout: 150, place: ISLAND, travels: true, settle: 3,
        size: [44, 120, 44], start: [30, 63, 0], kit: [...IRON_ARMOR, SHIELD, ['diamond_sword', 1], ['bow', 1], ['arrow', 128], ['cobblestone', 64], ['water_bucket', 1], ['cooked_beef', 16]],
        check: { slain: 'ender_dragon' },
        setup: [
            // all that the try before left goes first, its dragon too: one that was dying would go on to die by itself
            'kill @e[type=!player,x=0,y=64,z=0,distance=..300]',
            ...Array.from({ length: 30 }, (_, i) => 50 + 2 * i).flatMap(y => ['cobblestone', 'water'].map(left => `fill -64 ${y} -64 63 ${y + 1} 63 air replace ${left}`)),
            'fill 27 62 -3 33 62 3 end_stone', 'fill 27 63 -3 33 72 3 air', 'fill -3 58 -3 3 70 3 air replace end_portal',
            'summon ender_dragon 0 100 0 {DragonPhase:0,Tags:["ch_dragon"]}',
            'data merge entity @e[type=ender_dragon,tag=ch_dragon,limit=1] {Health:100f}',
        ],
        build() {},
    },
];
