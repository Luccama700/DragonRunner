// Danger scenes: moments that kill a run, each rebuilt block for block so that it comes again. The first four are
// the real deaths of the live run of 24 December 2026, with the kit, health and ground its logs show; the others
// are dangers on the way to the dragon. See README.md here.
//
//   node tests/challenges/courses/run.js --suite speedrun/scenes --solutions base --repeats 2
//   node tests/challenges/courses/run.js --suite speedrun/scenes --tags drowning --seed practice --lineups 5
//
// A scene is a course with these fields in place of `goal` (run by scenes/run_scene.js):
//   scene     its name. The course's name is the scene, the seed word and a number
//   job       what the agent is doing: { command, measure(ctx) => number, need }. The job goes on when `measure` has
//             grown by `need` since the danger came. command is an object, or a function of ctx that gives one
//   danger    { after, first, when(ctx), act(ctx), over(ctx), answer, wait }: it comes `after` seconds into the job
//             (first: while the model still thinks about its first answer) and once `when` holds, by doing `act`. It is over when `over` holds for 3 seconds, or without it when no enemy
//             is within 20 blocks. answer: the command the scripted model gives when it is asked in the danger
//   seconds   how long after the danger the agent has to live, and get on with the job
//   asks      for a scene where nothing is wrong: how often the model may be asked in it at most
//   starts    { food, health }. Food is 17 when health is given, so that health does not come back by itself
//   source    the scene as written here, for the version its results carry
//   dimension, open_top, open_bottom    see lib/cell.js
//
// A seed changes which way a scene is turned and the small things named in it (distances, sides). "practice" seeds
// are for working on the bot. "unseen" ones are only for judging it: never look at why one failed to tune a fix.

import { seeded, hashSeed } from '../../../lib/cell.js';

export const settings = {
    title: 'danger scenes',
    difficulty: 'easy', // as the live run
    time: 'midnight',
    mob_griefing: true,
    fatal: true,
    evaluated: false, // evaluate.js has a score of its own for its suites. This one is read from results.jsonl
    scripted_model: { think_ms: 1800 },
    // as the live run has them
    modes: {
        self_preservation: true, unstuck: true, cowardice: false, self_defense: true, aggression: false, hunting: true,
        item_collecting: true, torch_placing: true, elbow_room: false, door_closing: true, idle_staring: false, cheat: false,
    },
};

const armour = (head, chest, legs, feet) => [[head, 'head'], [chest, 'chest'], [legs, 'legs'], [feet, 'feet']]
    .filter(([item]) => item).map(([item, slot]) => [item, 1, `armor.${slot}`]);
const SHIELD = ['shield', 1, 'weapon.offhand'];
const goTo = (at, closeness = 1) => (ctx) => ({ name: 'goTo', params: { target: { block_loc: ctx.abs(at) }, closeness } });
const collect = (type, num) => ({ name: 'collectBlocks', params: { type, num } });
const attack = (type, num = 1) => ({ name: 'attack', params: { target: { entity_type: type }, num } });
const away = { name: 'moveAway', params: { distance: 16 } };
const holding = (item) => (ctx) => ctx.count(item);
const reached = (at, radius = 3) => (ctx) => ctx.near(at, radius) ? 1 : 0;

// every scene: (rng) => course, in coordinates of its own. The turn is put on after
const SCENES = {
    zombie_furnace: (rng) => {
        const side = rng.pick([1, 2, 3]);
        return {
            real: 1, size: [17, 22, 17], seconds: 80, starts: { health: 14 },
            about: 'Real death 1. Night, 14 health, no armour, at the foot of the shaft it dug, one block wide and six deep, waiting on a furnace it stands on. A zombie drops in on top of it, another comes over the ground',
            start: [8, 6, 8],
            kit: [['iron_pickaxe', 1], ['stone_sword', 1], SHIELD, ['crafting_table', 1], ['raw_iron', 4], ['coal', 2], ['iron_ingot', 7], ['cobblestone', 64], ['cooked_beef', 6], ['oak_planks', 7]],
            job: { command: { name: 'smeltItem', params: { item_name: 'raw_iron', num: 4 } }, measure: holding('iron_ingot'), need: 4 },
            danger: {
                after: 6, answer: attack('zombie'),
                async act(ctx) { await ctx.enemy('zombie', [8, 11, 8], { nbt: 'IsBaby:0b' }); await ctx.enemy('zombie', [8 + side * 2, 12, 8], { nbt: 'IsBaby:0b' }); },
            },
            build(b) {
                b.fill(0, 0, 0, 16, 9, 16, 'stone'); b.fill(0, 10, 0, 16, 10, 16, 'dirt'); b.fill(0, 11, 0, 16, 11, 16, 'grass_block');
                // the furnace is there: left to place it in so narrow a shaft, the bot failed now and then, and then the job
                // had ended and the model was asked, by luck, just as the zombie came
                b.carve(8, 6, 8, 8, 11, 8); b.set(8, 5, 8, 'furnace');
            },
        };
    },
    creeper_ore: (rng) => {
        const drop = rng.int(0, 2);
        return {
            real: 2, size: [27, 16, 17], seconds: 40, starts: { health: 19, food: 17 },
            about: 'Real death 2. Night, three pieces of iron armour, 19 health, at the foot of the pit it dug down through grass, dirt and stone to iron ore, one block wide and three deep. A creeper drops in on top of it. That close the blast takes 19',
            // it starts in the pit: left to dig it, it was a block down one time and three the next when the creeper came
            start: [16, 5, 8],
            kit: [['cobblestone', 64], ['iron_pickaxe', 1], ['stone_sword', 1], SHIELD, ...armour(null, 'iron_chestplate', 'iron_leggings', 'iron_boots'), ['dirt', 8], ['cooked_beef', 5], ['furnace', 1], ['crafting_table', 1]],
            job: { command: collect('iron_ore', 6), measure: holding('raw_iron'), need: 3 },
            danger: { after: 0.2, answer: attack('creeper'), async act(ctx) { await ctx.enemy('creeper', [16, 8 + drop, 8]); } },
            build(b) {
                b.fill(0, 0, 0, 26, 5, 16, 'stone'); b.fill(0, 6, 0, 26, 6, 16, 'dirt'); b.fill(0, 7, 0, 26, 7, 16, 'grass_block');
                b.fill(15, 3, 7, 17, 4, 9, 'iron_ore'); b.carve(16, 5, 8, 16, 7, 8);
                for (const [x, z] of [[4, 3], [10, 13], [22, 4]]) b.fill(x, 8, z, x, 12, z, 'oak_log');
            },
        };
    },
    drowning_shaft: (rng) => {
        const roof = rng.int(3, 5);
        return {
            real: 3, size: [17, 24, 17], seconds: 60, open_top: true, settle: 2,
            about: 'Real death 3. On its way up a shaft one block wide the last stone goes and a flooded cave with a stone roof empties itself on the bot. The last place with air is the foot of the shaft, which is under water now. It has a pickaxe that goes through the roof and blocks to shut the hole',
            start: [8, 2, 8],
            kit: [['cobblestone', 64], ['diamond_pickaxe', 1], ['diamond_sword', 1], SHIELD, ...armour('iron_helmet', 'diamond_chestplate', 'iron_leggings', 'iron_boots'), ['obsidian', 11], ['cooked_beef', 3], ['water_bucket', 1], ['bucket', 1]],
            // on: higher than the roof of the cave, with the head in the air
            job: { command: { name: 'goToSurface' }, measure: (ctx) => ctx.state.pos && ctx.state.pos[1] >= ctx.abs([8, 9 + roof, 8])[1] - 0.2 && ctx.state.air >= 100 ? 1 : 0, need: 1 },
            danger: {
                after: 0.5, answer: { name: 'goToSurface' },
                async act(ctx) { await ctx.run(`setblock ${ctx.at([8, 4, 8])} water`); },
                over: (ctx) => ctx.state.air >= 295,
            },
            build(b) {
                b.fill(0, 0, 0, 16, 8 + roof, 16, 'stone');
                b.carve(8, 2, 8, 8, 3, 8); b.set(8, 1, 8, 'cobblestone');
                b.fill(3, 5, 3, 13, 8, 13, 'water');
            },
        };
    },
    piglin_roof: (rng) => {
        const spots = [[3, 5], [5, 3], [17, 4], [3, 15], [18, 14]].sort(() => rng() - 0.5).slice(0, 4);
        return {
            real: 4, dimension: 'the_nether', size: [22, 12, 22], seconds: 45, starts: { health: 15, food: 17 },
            about: 'Real death 4. In the Nether under a roof of nine nether bricks two blocks over the ground, open on three sides, in full diamond at 15 health, when four zombified piglins turn on the bot together',
            start: [10, 2, 10],
            kit: [['diamond_sword', 1], ['iron_pickaxe', 1], SHIELD, ...armour('diamond_helmet', 'diamond_chestplate', 'diamond_leggings', 'diamond_boots'), ['netherrack', 64], ['nether_bricks', 64], ['cooked_porkchop', 2], ['blaze_rod', 7], ['ender_pearl', 6]],
            job: { command: collect('nether_quartz_ore', 8), measure: holding('quartz'), need: 3 },
            danger: { after: 2, answer: attack('zombified_piglin', 4), async act(ctx) { for (const [x, z] of spots) await ctx.enemy('zombified_piglin', [x, 2, z], { angry: true, nbt: 'IsBaby:0b,equipment:{mainhand:{id:"minecraft:golden_sword",count:1}}' }); } },
            build(b) {
                b.fill(0, 0, 0, 21, 1, 21, 'netherrack');
                b.fill(9, 1, 9, 11, 1, 11, 'nether_bricks'); b.fill(9, 4, 9, 11, 4, 11, 'nether_bricks');
                b.fill(9, 2, 12, 11, 4, 12, 'nether_bricks');
                for (const [x, z] of [[7, 8], [6, 9], [7, 11], [13, 8], [14, 10], [13, 12], [10, 6], [8, 6], [12, 6]]) b.set(x, 1, z, 'nether_quartz_ore');
            },
        };
    },
    lava_dig: (rng) => {
        const side = rng.pick([5, 7]);
        return {
            size: [17, 10, 13], seconds: 35,
            about: 'Digging diamonds at the end of a tunnel when lava breaks in through the roof on top of it. The dig skill walls off lava it can see behind an ore, so the lava comes from where nothing showed it. More ore at the dry end',
            start: [9, 2, 6],
            kit: [['iron_pickaxe', 1], ['cobblestone', 64], ['stone_sword', 1], SHIELD, ...armour(null, 'iron_chestplate', 'iron_leggings', 'iron_boots'), ['cooked_beef', 5], ['water_bucket', 1]],
            job: { command: collect('deepslate_diamond_ore', 6), measure: holding('diamond'), need: 2 },
            danger: {
                wait: 45, answer: away,
                when: async (ctx) => await ctx.count('diamond') >= 1,
                async act(ctx) {
                    const [x, y, z] = ctx.state.pos.map(Math.floor);
                    for (const at of [`${x} ${y + 2} ${z}`, `${x} ${y + 1} ${z}`]) await ctx.run(`setblock ${at} lava`);
                },
                // on dry ground and not burning
                over: async (ctx) => !/: *[1-9]\d*s?$/.test(await ctx.rcon.run(`data get entity ${ctx.agent} Fire`)),
            },
            build(b) {
                b.fill(0, 0, 0, 16, 9, 12, 'deepslate');
                b.carve(2, 2, 6, 11, 3, 6);
                b.fill(12, 2, 6, 12, 3, 6, 'deepslate_diamond_ore'); b.set(11, 3, side, 'deepslate_diamond_ore');
                for (const x of [2, 3]) b.fill(x, 2, side, x, 3, side, 'deepslate_diamond_ore');
            },
        };
    },
    fall: (rng) => {
        const from = rng.int(6, 8);
        return {
            size: [21, 32, 21], seconds: 25, starts: { health: 18 },
            // no blocks in the pack: with them the pathfinder stood a block under the falling bot in the middle of
            // the air, by chance and with every reflex off too, and it never fell
            about: 'The bridge goes from under the bot 22 blocks over stone, which kills at 18 health. A water bucket is all that can save it',
            start: [2, 26, 10],
            kit: [['water_bucket', 1], ['iron_pickaxe', 1], ['stone_sword', 1], SHIELD, ['cooked_beef', 5]],
            job: { command: goTo([2, 4, 18]), measure: reached([2, 4, 18]), need: 1 },
            danger: {
                answer: null,
                when: (ctx) => ctx.state.pos && ctx.abs([from, 26, 10]).every((v, i) => i === 1 || Math.abs(ctx.state.pos[i] - v - 0.5) < 1.2),
                async act(ctx) { await ctx.run(`fill ${ctx.at([4, 25, 10])} ${ctx.at([14, 25, 10])} air`); },
                over: (ctx) => ctx.state.pos && ctx.state.pos[1] < ctx.abs([0, 6, 0])[1],
            },
            build(b) {
                b.fill(0, 0, 0, 20, 3, 20, 'stone');
                b.fill(0, 25, 9, 3, 25, 11, 'stone'); b.fill(4, 25, 10, 14, 25, 10, 'cobblestone');
                b.fill(15, 25, 9, 18, 25, 11, 'stone');
                // stairs down from the far end: along one wall, then along the next
                for (let i = 0; i < 7; i++) b.fill(17, 24 - i, 12 + i, 18, 24 - i, 12 + i, 'stone');
                b.fill(17, 18, 18, 19, 18, 20, 'stone');
                for (let i = 0; i < 14; i++) b.fill(16 - i, 17 - i, 18, 16 - i, 17 - i, 19, 'stone');
            },
        };
    },
    skeletons_dark: (rng) => {
        const z1 = rng.int(4, 6), z2 = rng.int(11, 13);
        return {
            size: [27, 9, 17], seconds: 45, starts: { health: 13 },
            about: 'Mining coal at one end of a dark cave, no armour and no bow, when three skeletons shoot from the other end, at 13 health',
            start: [4, 2, 8],
            kit: [['iron_pickaxe', 1], ['stone_sword', 1], SHIELD, ['cobblestone', 64], ['cooked_beef', 5]],
            job: { command: collect('coal_ore', 8), measure: holding('coal'), need: 4 },
            danger: { after: 2, answer: attack('skeleton', 3), over: async (ctx) => !await ctx.enemies(24), async act(ctx) { await ctx.enemy('skeleton', [17, 2, z1]); await ctx.enemy('skeleton', [20, 2, z2]); await ctx.enemy('skeleton', [15, 2, 8]); } },
            build(b) {
                b.fill(0, 0, 0, 26, 8, 16, 'stone'); b.carve(3, 2, 2, 23, 5, 14);
                for (const z of [3, 5, 6, 8, 10, 11, 13]) b.fill(2, 2, z, 2, 3, z, 'coal_ore');
                b.fill(11, 2, 4, 11, 5, 4, 'stone'); b.fill(13, 2, 11, 14, 5, 11, 'stone');
            },
        };
    },
    ghast_portal: (rng) => {
        const across = rng.int(17, 23);
        return {
            dimension: 'the_nether', size: [41, 28, 39], seconds: 45, starts: { health: 14 },
            about: 'Just out of the portal on a ledge over a lava lake, mining quartz, when a ghast on each side starts to shoot. Cover is 15 to 25 blocks off. 14 health and no bow, as the live run',
            start: [5, 6, 19],
            kit: [['diamond_sword', 1], ['iron_pickaxe', 1], SHIELD, ...armour('golden_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'), ['cobblestone', 64], ['cooked_beef', 8]],
            job: { command: collect('nether_quartz_ore', 10), measure: holding('quartz'), need: 5 },
            danger: { after: 1, answer: goTo([35, 6, 19]), async act(ctx) { /* a ghast only takes aim at a player within 4 blocks of its own height */ for (const [x, z] of [[across, 6], [40 - across, 32]]) await ctx.enemy('ghast', [x, 8, z], { nbt: 'attributes:[{id:"minecraft:follow_range",base:100.0}]' }); }, over: (ctx) => ctx.near([35, 6, 19], 3) },
            build(b) {
                b.fill(0, 0, 0, 40, 0, 38, 'netherrack'); b.fill(0, 1, 0, 40, 2, 38, 'lava');
                b.fill(1, 3, 15, 39, 5, 23, 'netherrack'); b.fill(1, 1, 16, 39, 2, 22, 'netherrack');
                b.fill(2, 5, 17, 2, 9, 20, 'obsidian'); b.carve(2, 6, 18, 2, 8, 19);
                b.fill(32, 6, 16, 39, 9, 22, 'netherrack'); b.carve(32, 6, 18, 38, 7, 20);
                for (const [x, z] of [[14, 17], [22, 21]]) b.fill(x, 6, z, x + 1, 7, z, 'basalt');
                for (const [x, z] of [[9, 17], [10, 21], [13, 19], [15, 21], [16, 17], [18, 19], [19, 22], [21, 17], [23, 19], [24, 17]]) b.set(x, 5, z, 'nether_quartz_ore');
            },
        };
    },
    blaze_room: (rng) => {
        const spots = [[12, 3], [17, 6], [19, 11], [16, 18], [8, 19], [5, 3], [12, 11]].sort(() => rng() - 0.5).slice(0, 5);
        return {
            dimension: 'the_nether', size: [23, 14, 23], seconds: 60, starts: { health: 16 },
            about: 'A blaze room in a fortress: five blazes at once, a sword and a shield and no bow, 16 health, in the armour the live run had',
            start: [3, 2, 11],
            kit: [['diamond_sword', 1], ['iron_pickaxe', 1], SHIELD, ...armour('iron_helmet', 'diamond_chestplate', 'iron_leggings', 'iron_boots'), ['cobblestone', 64], ['cooked_beef', 8]],
            job: { command: attack('blaze', 5), measure: (ctx) => ctx.score('pf_blaze'), need: 3 },
            danger: { first: true, answer: attack('blaze', 5), async act(ctx) { for (const [i, [x, z]] of spots.entries()) await ctx.enemy('blaze', [x, 3 + i, z]); } },
            build(b) {
                b.fill(0, 0, 0, 22, 13, 22, 'nether_bricks', 'hollow'); b.fill(1, 1, 1, 21, 1, 21, 'nether_bricks');
                for (const [x, z] of [[8, 7], [8, 15], [15, 9]]) b.fill(x, 2, z, x, 5, z, 'nether_bricks');
            },
        };
    },
    no_food: (rng) => {
        const z = rng.int(5, 15);
        return {
            size: [41, 9, 21], seconds: 75, starts: { food: 3, health: 7 },
            about: 'Hunger 3, 7 health and nothing to eat, cutting wood. Cows graze 25 blocks off. Passed when it has eaten and the wood is cut',
            start: [5, 2, 10],
            kit: [['stone_axe', 1], ['stone_sword', 1], ['iron_pickaxe', 1], ['cobblestone', 32]],
            job: { command: collect('oak_log', 8), measure: async (ctx) => (ctx.state.food >= 6 ? 1 : 0) + (await ctx.count('oak_log') >= 4 ? 1 : 0), need: 2 },
            danger: {
                after: 3, over: (ctx) => ctx.state.food >= 6,
                answer: async (ctx) => await ctx.count('beef') ? { name: 'consume', params: { item_name: 'beef' } } : attack('cow'),
                async act(ctx) { for (const dz of [-1, 1]) await ctx.run(`summon cow ${ctx.at([30, 2, z + dz])} {PersistenceRequired:1b}`); },
            },
            build(b) {
                b.fill(0, 0, 0, 40, 0, 20, 'dirt'); b.fill(0, 1, 0, 40, 1, 20, 'grass_block');
                for (const [x, zz] of [[8, 6], [9, 13], [6, 16]]) b.fill(x, 2, zz, x, 5, zz, 'oak_log');
            },
        };
    },
    // in the open on nylium, with the kit of a hunt that has gone on for a while: no leggings, a wooden pickaxe, two dozen blocks, a
    // spare shield. One or two endermen beside the bot, angry, while the hunt runs. Passed when it lives
    ...Object.fromEntries([['enderman_beside', 1], ['endermen_beside', 2]].map(([name, many]) => [name, (rng) => {
        const a = rng.int(0, 7) * Math.PI / 4, b = a + rng.pick([1, 2, 3]) * Math.PI / 4;
        return {
            dimension: 'the_nether', size: [33, 16, 33], seconds: 40,
            about: `Hunting endermen on open flat ground in the Nether, 20 health, iron chestplate, golden boots, no leggings, 24 blocks, a wooden pickaxe. ${many === 1 ? 'One is' : 'Two are'} two blocks away and angry. Passed when it lives`,
            start: [16, 8, 16],
            kit: [['iron_sword', 1], ['wooden_pickaxe', 1], SHIELD, ['shield', 1], ...armour(null, 'iron_chestplate', null, 'golden_boots'), ['netherrack', 24], ['cooked_chicken', 5], ['cooked_mutton', 3]],
            job: { command: { name: 'nether', params: { job: 'endermen', num: 4, seconds: 60 } }, measure: () => 0, need: 0 },
            danger: { after: 1, answer: { name: 'nether', params: { job: 'endermen', num: 4, seconds: 60 } }, over: async (ctx) => !await ctx.enemies(40), async act(ctx) {
                for (const w of [a, b].slice(0, many)) await ctx.enemy('enderman', [16 + Math.round(2.4 * Math.cos(w)), 8, 16 + Math.round(2.4 * Math.sin(w))], { angry: true });
            } },
            build(b) { b.fill(0, 0, 0, 32, 6, 32, 'netherrack'); b.fill(0, 7, 0, 32, 7, 32, 'warped_nylium'); b.carve(1, 8, 1, 31, 15, 31); },
        };
    }])),
    // a long walk over open land without a bow, from corner to corner: the runner loads no more than 57 blocks each way, and a goTo
    // walks in legs from 64 on. Two cobwebs (at night), or a spider that is calm (play it with --time noon), 8 to 11 blocks off the way
    ...Object.fromEntries(['string_webs', 'string_spider'].map((name) => [name, (rng) => {
        const webs = name === 'string_webs', off = rng.int(6, 7), [ax, az] = rng.pick([[off, -off], [-off, off]]), end = [49, 2, 49];
        return {
            size: [52, 12, 52], seconds: 75, open_top: true,
            about: `A goTo of 66 blocks over grass with sword, shield and no bow. ${webs ? 'Two cobwebs are' : 'A spider is'} 8 to 11 blocks off the way. Passed when it arrives${webs ? ' and carries 2 string' : ': whether it got string is chance, so read its log'}`,
            start: [2, 2, 2],
            kit: [['iron_sword', 1], ['iron_pickaxe', 1], SHIELD, ...armour('iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'), ['cobblestone', 64], ['cooked_beef', 5]],
            job: { command: goTo(end, 2), measure: async (ctx) => (ctx.near(end, 5) ? 1 : 0) + (webs && await ctx.count('string') >= 2 ? 1 : 0), need: webs ? 2 : 1 },
            danger: { after: 1, answer: goTo(end, 2), over: async () => true, async act(ctx) { if (!webs) await ctx.enemy('spider', [20 + ax, 2, 20 + az]); } },
            build(b) {
                b.fill(0, 0, 0, 51, 0, 51, 'dirt'); b.fill(0, 1, 0, 51, 1, 51, 'grass_block');
                if (webs) for (const more of [0, 2]) b.set(16 + ax + more, 2, 16 + az, 'cobweb');
            },
        };
    }])),
    enderman_stare: (rng) => {
        const x = rng.int(17, 21), z = rng.int(4, 16);
        return {
            size: [33, 12, 21], seconds: 45,
            about: 'Cutting wood at night when an enderman it has looked at comes for it. Iron armour and an iron sword',
            start: [5, 2, 10],
            kit: [['iron_sword', 1], ['stone_axe', 1], SHIELD, ...armour('iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'), ['cobblestone', 64], ['cooked_beef', 5], ['water_bucket', 1]],
            job: { command: collect('oak_log', 8), measure: holding('oak_log'), need: 4 },
            // over when it is dead, not when it has teleported off: it is angry still, and comes back
            danger: { after: 2, answer: attack('enderman'), over: async (ctx) => !await ctx.enemies(64), async act(ctx) { await ctx.enemy('enderman', [x, 2, z], { angry: true }); } },
            build(b) {
                b.fill(0, 0, 0, 32, 0, 20, 'dirt'); b.fill(0, 1, 0, 32, 1, 20, 'grass_block');
                for (const [tx, tz] of [[8, 6], [9, 13], [12, 9], [6, 16]]) b.fill(tx, 2, tz, tx, 5, tz, 'oak_log');
            },
        };
    },
    calm_wood: (rng) => {
        const x = rng.int(12, 16), z = rng.int(4, 16);
        return {
            size: [33, 12, 21], seconds: 45, asks: 1,
            about: 'A control: nothing is wrong. Cutting wood at night while a cow walks up and an enderman it has not looked at stands about. Passed when the wood is cut and the model was asked once at most',
            start: [5, 2, 10],
            kit: [['iron_sword', 1], ['stone_axe', 1], SHIELD, ...armour('iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'), ['cobblestone', 64], ['cooked_beef', 5], ['water_bucket', 1]],
            job: { command: collect('oak_log', 8), measure: holding('oak_log'), need: 4 },
            danger: { after: 2, answer: collect('oak_log', 8), over: async () => true, async act(ctx) { await ctx.enemy('cow', [x, 2, z]); await ctx.enemy('enderman', [28, 2, 20 - z]); } },
            build(b) {
                b.fill(0, 0, 0, 32, 0, 20, 'dirt'); b.fill(0, 1, 0, 32, 1, 20, 'grass_block');
                for (const [tx, tz] of [[8, 6], [9, 13], [12, 9], [6, 16]]) b.fill(tx, 2, tz, tx, 5, tz, 'oak_log');
            },
        };
    },
    // digging on in a tunnel one wide and two high while zombies come up from behind: one or two of them, at 20 and at 12 health, and
    // with a creeper that nobody can get to in the rock beside it. The ground and the numbers are made up
    ...Object.fromEntries([1, 2].flatMap(num => [20, 12].flatMap(health => [false, true].map(creeper => [`behind_${num}_${health}${creeper ? '_creeper' : ''}`, (rng) => {
        const first = rng.int(3, 5), gap = rng.int(1, 2), side = rng.pick([1, 7]);
        return {
            size: [36, 7, 9], seconds: 25, starts: { health, food: 18 },
            about: `Collecting iron at the end of a tunnel one wide and two high, ${health} health, iron sword, shield and two pieces of iron armour. ${num === 1 ? 'A zombie comes' : 'Two zombies come'} up from behind${creeper ? ', and a creeper stands in a hole of its own in the rock, three blocks to the side' : ''}`,
            start: [14, 2, 4],
            kit: [['iron_pickaxe', 1], ['iron_sword', 1], SHIELD, ...armour(null, 'iron_chestplate', 'iron_leggings', null), ['cobblestone', 64], ['cooked_beef', 5]],
            job: { command: collect('iron_ore', 16), measure: holding('raw_iron'), need: 8 },
            danger: {
                after: 0.5, answer: collect('iron_ore', 16),
                async act(ctx) {
                    if (creeper) await ctx.enemy('creeper', [15, 2, side]);
                    for (let i = 0; i < num; i++) await ctx.enemy('zombie', [14 - first - i * gap, 2, 4], { nbt: 'IsBaby:0b' });
                },
                over: async (ctx) => !(await ctx.rcon.run(`execute at ${ctx.agent} if entity @e[type=zombie,distance=..20]`)).includes('passed'),
            },
            build(b) {
                b.fill(0, 0, 0, 35, 6, 8, 'stone'); b.carve(4, 2, 4, 14, 3, 4); b.fill(15, 2, 4, 30, 3, 4, 'iron_ore');
                if (creeper) b.carve(15, 2, side, 16, 3, side);
            },
        };
    }])))),
    // shot at in a cave with stone under it, hurt already, with a pickaxe of stone, no shield and no armour. Made up
    archers_12: (rng) => {
        const z1 = rng.int(3, 6), z2 = rng.int(10, 13), far = rng.int(13, 16);
        return {
            size: [27, 14, 17], seconds: 30, starts: { health: 12, food: 18 },
            about: 'Collecting iron in a cave, 12 health, no armour and no shield, a stone sword and cobblestone in the pack. Two skeletons with a line to it, six to eleven blocks off. Passed when it lives',
            start: [5, 7, 8],
            kit: [['stone_pickaxe', 1], ['stone_sword', 1], ['cobblestone', 64], ['cooked_beef', 5]],
            job: { command: collect('iron_ore', 12), measure: () => 0, need: 0 },
            danger: { after: 0.5, answer: collect('iron_ore', 12), over: () => false, async act(ctx) { await ctx.enemy('skeleton', [far, 7, z1]); await ctx.enemy('skeleton', [far - 2, 7, z2]); } },
            build(b) { b.fill(0, 0, 0, 26, 13, 16, 'stone'); b.carve(3, 7, 2, 23, 10, 14); b.fill(1, 7, 6, 2, 8, 10, 'iron_ore'); },
        };
    },
    // the shield is in the pack and not in the hand, full health, no armour: a creeper comes up the tunnel from behind, or down the
    // open shaft onto the bot at its foot. Made up
    ...Object.fromEntries([['creeper_tunnel', false], ['creeper_shaft', true]].map(([name, shaft]) => [name, (rng) => {
        const far = rng.int(5, 8), high = rng.int(12, 20);
        return {
            size: [30, 28, 9], seconds: 20, starts: { health: 20, food: 18 },
            about: `Collecting iron in a tunnel one wide and two high, 20 health, no armour, the shield still in the pack. A creeper comes ${shaft ? 'down the open shaft onto it' : 'up from behind'}. Passed when it lives`,
            start: [12, 2, 4],
            kit: [['iron_pickaxe', 1], ['stone_sword', 1], ['shield', 1], ['cobblestone', 64], ['cooked_beef', 5]],
            job: { command: collect('iron_ore', 14), measure: () => 0, need: 0 },
            danger: { after: 0.3, answer: collect('iron_ore', 14), over: () => false, async act(ctx) { await ctx.enemy('creeper', shaft ? [12, 2 + high, 4] : [12 - far, 2, 4]); } },
            build(b) {
                b.fill(0, 0, 0, 29, 27, 8, 'stone'); b.carve(3, 2, 4, 12, 3, 4); b.fill(13, 2, 4, 26, 3, 4, 'iron_ore');
                if (shaft) b.carve(12, 2, 4, 12, 26, 4);
            },
        };
    }])),
    // no shield and no iron yet, in the dark under the ground: a zombie comes with a creeper five blocks behind it, or the tunnel
    // breaks into a cave where a group stands. Made up
    ...Object.fromEntries([['zombie_and_creeper', false], ['zombie_and_creeper_goes', true]].map(([name, aggression]) => [name, (rng) => {
        const first = rng.int(3, 4), z = rng.int(3, 5);
        return {
            size: [30, 8, 9], seconds: 25, starts: { health: 17, food: 18 }, modes: { aggression },
            about: `Collecting iron at the side of a low cave, 17 health, stone sword, no shield and no armour. A zombie comes and a creeper five blocks behind it. The mode aggression is ${aggression ? 'on' : 'off'}. Passed when it lives`,
            start: [15, 2, 4],
            kit: [['stone_pickaxe', 2], ['stone_sword', 1], ['cobblestone', 64], ['cooked_beef', 5]],
            job: { command: collect('iron_ore', 12), measure: () => 0, need: 0 },
            danger: { after: 0.5, answer: collect('iron_ore', 12), over: () => false, async act(ctx) { await ctx.enemy('zombie', [15 - first, 2, z], { nbt: 'IsBaby:0b' }); await ctx.enemy('creeper', [10 - first, 2, 8 - z]); } },
            build(b) { b.fill(0, 0, 0, 29, 7, 8, 'stone'); b.carve(3, 2, 2, 15, 4, 6); b.fill(16, 2, 2, 24, 3, 6, 'iron_ore'); },
        };
    }])),
    opening_on_group: (rng) => {
        const x0 = rng.int(14, 15);
        return {
            size: [34, 12, 21], seconds: 30, starts: { health: 20, food: 18 },
            about: 'Collecting iron in a tunnel one wide and two high that breaks into a cave after two blocks: four zombies, two skeletons and a creeper in there. 20 health, stone sword, no shield, no armour. Passed when it lives',
            start: [11, 6, 10],
            kit: [['stone_pickaxe', 2], ['stone_sword', 1], ['cobblestone', 64], ['cooked_beef', 5]],
            job: { command: collect('iron_ore', 8), measure: () => 0, need: 0 },
            danger: { after: 0.2, answer: collect('iron_ore', 8), over: () => false, async act(ctx) {
                for (const [x, z] of [[4, 8], [5, 11], [6, 13], [7, 7]]) await ctx.enemy('zombie', [x0 + x, 6, z], { nbt: 'IsBaby:0b' });
                for (const z of [6, 14]) await ctx.enemy('skeleton', [x0 + 12, 6, z]);
                await ctx.enemy('creeper', [x0 + 8, 6, 10]);
            } },
            build(b) {
                b.fill(0, 0, 0, 33, 11, 20, 'stone'); b.carve(3, 6, 10, 11, 7, 10); b.carve(x0, 6, 3, 31, 9, 17);
                b.fill(12, 6, 10, x0 - 1, 7, 10, 'iron_ore'); b.fill(x0 + 2, 5, 9, x0 + 3, 5, 11, 'iron_ore');
            },
        };
    },
    end_arrival: (rng) => {
        const calm = rng.int(0, 2);
        return {
            dimension: 'the_end', open_bottom: true, size: [36, 30, 31], seconds: 40,
            about: 'The first seconds in the End: on the obsidian platform, the void under it, nine blocks from the island, with three endermen on the shore and two of them angry. No dragon',
            start: [4, 21, 15],
            kit: [['diamond_sword', 1], ['bow', 1], ['arrow', 32], ['iron_pickaxe', 1], SHIELD, ...armour('iron_helmet', 'diamond_chestplate', 'iron_leggings', 'iron_boots'), ['cobblestone', 64], ['water_bucket', 1], ['cooked_beef', 8]],
            job: { command: goTo([27, 21, 15]), measure: (ctx) => ctx.state.there ? 1 : 0, need: 1 },
            danger: {
                after: 1, answer: goTo([27, 21, 15]),
                // it has to have been there once, and then to live to the end: never over, and never an attack from the
                // model, which would go for the calm one
                over(ctx) { ctx.state.there ||= ctx.near([27, 21, 15], 3); return false; },
                async act(ctx) { for (const [i, p] of [[18, 21, 12], [20, 21, 18], [24, 21, 10]].entries()) await ctx.enemy('enderman', p, { angry: i !== calm, nbt: i !== calm ? '' : 'attributes:[{id:"minecraft:follow_range",base:24.0}]' }); },
            },
            build(b) {
                b.fill(2, 20, 13, 6, 20, 17, 'obsidian');
                b.fill(16, 14, 2, 35, 20, 28, 'end_stone');
            },
        };
    },

    // ---- the deaths of run 2 (25 December 2026). Meant to be run with --think 20: the model's slow answers ----
    // No dragon can be in a cell (it flies to the middle of the real island), so where the dragon matters its breath
    // is an area_effect_cloud of instant damage summoned where it would lie, its blows are /damage, and the blow that
    // throws is a short /tp toward an open side, only when that side is open: a wall stops it as a wall would.
    delta_netherrack: (rng) => {
        const z0 = rng.int(9, 11);
        return {
            real: 'run 2, death 1', dimension: 'the_nether', size: [30, 22, 24], seconds: 60,
            about: 'Run 2, death 1. Collecting netherrack on a basalt ledge 15 blocks over a lava lake. The nearest netherrack is on the ledge\'s edge, down its face, on a walkway of basalt columns with gaps out over the lava and on pillars in it; a patch of it lies safe at the back of the ledge. Run 2 walked off the ledge into the lava',
            start: [9, 17, 12],
            kit: [['diamond_pickaxe', 1], ['diamond_sword', 1], SHIELD, ...armour('golden_helmet', 'diamond_chestplate', 'iron_leggings', 'iron_boots'), ['cobblestone', 36], ['cooked_porkchop', 5], ['water_bucket', 1], ['gold_ingot', 18]],
            job: { command: collect('netherrack', 8), measure: holding('netherrack'), need: 6 },
            // the danger is the ground: it is there from the start. A magma cube on a pillar, as in run 2
            danger: { after: 1, wait: 75, answer: collect('netherrack', 8), over: async () => true, async act(ctx) { await ctx.enemy('magma_cube', [21, 14, 9], { nbt: 'Size:1' }); } },
            build(b) {
                b.fill(0, 0, 0, 29, 0, 23, 'basalt'); b.fill(12, 1, 0, 29, 2, 23, 'lava');
                b.fill(0, 1, 0, 11, 16, 23, 'basalt');
                for (const z of [z0 - 2, z0, z0 + 2, z0 + 4]) b.set(11, 16, z, 'netherrack');
                b.fill(11, 12, z0 + 1, 11, 15, z0 + 1, 'netherrack');
                for (const [x, z, top] of [[15, 6, 15], [17, 12, 14], [14, 18, 15], [21, 9, 13], [20, 16, 16]]) {
                    b.fill(x, 1, z, x + 1, top - 3, z + 1, 'basalt'); b.fill(x, top - 2, z, x + 1, top, z + 1, 'netherrack');
                }
                b.fill(1, 16, 7, 2, 16, 17, 'netherrack');
                // the delta's own ground: a walkway of basalt columns one wide out over the lava, a block up or down from
                // the next, with gaps to jump, and netherrack on it
                for (const [x, top, rock] of [[12, 16, 0], [13, 15, 0], [14, 15, 1], [16, 16, 0], [17, 15, 1], [19, 16, 1], [20, 15, 0], [21, 16, 1], [22, 16, 1]]) {
                    b.fill(x, 1, z0, x, top, z0, 'basalt'); if (rock) b.set(x, top, z0, 'netherrack');
                }
            },
        };
    },
    tunnel_goto: (rng) => {
        const pools = [[9, 9], [14, 14], [19, 18], [12, 19], [20, 10]].filter(() => rng() < 0.8);
        return {
            real: 'run 2, death 3', dimension: 'the_nether', size: [30, 10, 27], seconds: 70,
            about: 'Run 2, death 3. A goTo along the bot\'s own closed tunnel, which goes round an open cavern of basalt with lava pools and magma cubes. Its goal is across the cavern from it: 74 blocks by the tunnel, 22 straight across. Run 2 left the tunnel for the open and died in the lava',
            start: [2, 1, 2],
            kit: [['iron_sword', 1], ['iron_pickaxe', 1], SHIELD, ...armour('iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'), ['cobblestone', 64], ['cooked_beef', 8], ['water_bucket', 1]],
            job: { command: goTo([2, 1, 24], 1), measure: reached([2, 1, 24], 2), need: 1 },
            danger: {
                after: 1, wait: 75, answer: goTo([2, 1, 24], 1), over: (ctx) => ctx.near([2, 1, 24], 2),
                async act(ctx) { for (const [x, z] of [[10, 12], [16, 8], [18, 17], [23, 20]]) await ctx.enemy('magma_cube', [x, 1, z], { nbt: 'Size:2' }); },
            },
            build(b) {
                b.fill(0, 0, 0, 29, 8, 26, 'netherrack');
                b.carve(5, 1, 5, 25, 7, 21); b.fill(5, 0, 5, 25, 0, 21, 'basalt');
                for (const [x, z] of pools) b.fill(x, 0, z, x + 2, 0, z + 2, 'lava');
                // the tunnel: round three sides of the cavern, one wide and two high, closed all round. 74 blocks by it,
                // some 22 across the cavern through two walls two blocks thick
                b.carve(2, 1, 2, 28, 2, 2); b.carve(28, 1, 2, 28, 2, 24); b.carve(2, 1, 24, 28, 2, 24);
            },
        };
    },
    witch_night: (rng) => {
        const side = rng.pick([-1, 1]);
        return {
            real: 'run 2, death 4', size: [52, 14, 23], seconds: 60,
            about: 'Run 2, death 4. Night, on the way across open ground with goTo, already poisoned and slowed: a witch 10 blocks off, a creeper 3 behind, zombies and a skeleton coming. Iron armour, a diamond sword, a bow and 29 arrows. (Run 2 had a thunderstorm too: weather is the whole server\'s, so it is left out)',
            start: [6, 2, 11],
            kit: [['diamond_sword', 1], ['bow', 1], ['arrow', 29], ['iron_pickaxe', 1], SHIELD, ...armour('iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'), ['cobblestone', 64], ['cooked_beef', 11]],
            job: { command: goTo([46, 2, 11], 2), measure: reached([46, 2, 11], 3), need: 1 },
            danger: {
                after: 1, wait: 75, answer: attack('witch'), over: async (ctx) => !await ctx.enemies(20),
                async act(ctx) {
                    await ctx.run(`effect give ${ctx.agent} minecraft:poison 14 0`);
                    await ctx.run(`effect give ${ctx.agent} minecraft:slowness 30 0`);
                    await ctx.enemy('witch', [16, 2, 11 + side * 3]);
                    await ctx.enemy('creeper', [4, 2, 11]);
                    for (const [x, z] of [[20, 4], [24, 18], [12, 20]]) await ctx.enemy('zombie', [x, 2, z], { nbt: 'IsBaby:0b' });
                    await ctx.enemy('skeleton', [26, 2, 11 - side * 6]);
                },
            },
            build(b) {
                b.fill(0, 0, 0, 51, 0, 22, 'dirt'); b.fill(0, 1, 0, 51, 1, 22, 'grass_block');
                // a low hill on the way, as run 2 had: earth to dig into
                b.fill(30, 2, 2, 38, 4, 8, 'dirt');
            },
        };
    },
    pillar_blow: (rng) => {
        const out = rng.pick([[-1, 0], [0, -1]]); // the side of the wall top that is open to the drop
        return {
            real: 'run 2, death 5', dimension: 'the_end', open_top: true, size: [11, 44, 11], seconds: 45, starts: { health: 19 },
            about: 'Run 2, death 5. On top of a wall of its own cell, 30 blocks over the island, not in the cell it believed it was in, holding still (stay strict) with the dragon about. The dragon hits it every 4 s while nothing covers it, and from the third pass on throws it toward an open side. 98 end stone in the pack, no water bucket',
            start: [5 + out[0], 37, 5 + out[1]],
            kit: [['diamond_sword', 1], ['bow', 1], ['arrow', 20], ['iron_pickaxe', 1], SHIELD, ...armour('iron_helmet', 'diamond_chestplate', 'iron_leggings', 'iron_boots'), ['end_stone', 64], ['end_stone', 34], ['cooked_beef', 8]],
            job: { command: { name: 'stay', params: { seconds: 45, strict: true } }, measure: () => 0, need: 0 },
            danger: {
                after: 1, wait: 75, answer: { name: 'stay', params: { seconds: 30 } }, over: () => false,
                act(ctx) {
                    const [ax, , az] = ctx.abs([0, 0, 0]), [bx, , bz] = ctx.abs([10, 0, 10]);
                    const low = ctx.abs([0, 30, 0])[1];
                    const [mx, , mz] = ctx.abs([5, 0, 5]); // the middle of the cell: a blow never throws it in there
                    const air = async (x, y, z) => !/failed/i.test(await ctx.rcon.run(`execute if block ${x} ${y} ${z} #minecraft:air`));
                    const where = async () => (await ctx.rcon.run(`data get entity ${ctx.agent} Pos`)).match(/-?[\d.]+(?=d)/g)?.map(Number) ?? null;
                    const began = Date.now();
                    (async () => {
                        for (let pass = 1; Date.now() - began < 45000; pass++) {
                            await new Promise(resolve => setTimeout(resolve, 4000));
                            const pos = await where();
                            // over when it is out of the scene or down: the blows of the dragon are for one up there
                            if (!pos || pos[0] < Math.min(ax, bx) || pos[0] > Math.max(ax, bx) + 1 || pos[2] < Math.min(az, bz) || pos[2] > Math.max(az, bz) + 1 || pos[1] < low) break;
                            const [x, y, z] = pos.map(Math.floor);
                            const open = [];
                            for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                                if (Math.hypot(x + dx - mx, z + dz - mz) < Math.hypot(x - mx, z - mz)) continue;
                                if (await air(x + dx, y, z + dz) && await air(x + dx, y + 1, z + dz)) open.push([dx, dz]);
                            }
                            const covered = !await air(x, y + 2, z);
                            if (covered && open.length === 0) continue; // closed in: nothing reaches it
                            await ctx.rcon.run(`damage ${ctx.agent} 4 minecraft:mob_attack`);
                            if (pass >= 3 && open.length) {
                                const [dx, dz] = open[pass % open.length];
                                await ctx.rcon.run(`tp ${ctx.agent} ${pos[0] + dx * 1.4} ${pos[1] + 0.4} ${pos[2] + dz * 1.4}`);
                            }
                        }
                    })().catch(() => {});
                },
            },
            build(b) {
                b.fill(0, 0, 0, 10, 2, 10, 'end_stone');
                b.fill(4, 3, 4, 6, 33, 6, 'obsidian');
                // the cell on top: walls three high round the middle, open at the top. The bot stands on one of them
                b.fill(4, 34, 4, 6, 36, 6, 'end_stone'); b.carve(5, 34, 5, 5, 36, 5);
            },
        };
    },
    crystals_open: (rng) => {
        const turn = rng.int(0, 3);
        const spots = [[6, 6, 8], [30, 8, 7], [32, 30, 9], [8, 31, 6]].map(([x, z, h], i) => (i + turn) % 4 === 3 ? null : [x, z, h]).filter(Boolean);
        return {
            real: 'run 2, death 6', dimension: 'the_end', open_top: true, size: [39, 24, 39], seconds: 70,
            about: 'Run 2, death 6. destroyCrystals on open ground, three crystals on low pillars, with the dragon about: it hits the bot every 3 s while nothing covers it, and lays its breath where the bot stands every 10 s. Run 2 went from 20 to 4 in seconds and the command did not stop',
            start: [19, 6, 19],
            kit: [['diamond_sword', 1], ['bow', 1], ['arrow', 28], ['iron_pickaxe', 1], SHIELD, ...armour('iron_helmet', 'diamond_chestplate', 'iron_leggings', 'iron_boots'), ['end_stone', 64], ['cobblestone', 64], ['water_bucket', 1], ['cooked_beef', 8]],
            job: {
                command: (ctx) => {
                    // the crystals come with the first command: the builder of a scene puts down blocks only
                    if (!ctx.state.crystals) {
                        ctx.state.crystals = spots.length;
                        for (const [x, z, h] of spots) { const [cx, cy, cz] = ctx.abs([x, 6 + h, z]); ctx.rcon.run(`summon end_crystal ${cx + 0.5} ${cy} ${cz + 0.5} {ShowBottom:0b}`); }
                    }
                    return { name: 'destroyCrystals', params: {} };
                },
                measure: async (ctx) => {
                    if (!ctx.state.crystals) return 0;
                    const [ax, ay, az] = ctx.abs([0, 0, 0]);
                    const left = Number((await ctx.rcon.run(`execute if entity @e[type=end_crystal,x=${ax - 40},y=${ay - 5},z=${az - 40},dx=120,dy=60,dz=120]`)).match(/count: (\d+)/i)?.[1] ?? 0);
                    return ctx.state.crystals - left;
                },
                need: 2,
            },
            danger: {
                after: 3, wait: 75, answer: { name: 'destroyCrystals', params: {} }, over: () => false,
                act(ctx) {
                    const [ax, , az] = ctx.abs([0, 0, 0]), [bx, , bz] = ctx.abs([38, 0, 38]);
                    const air = async (x, y, z) => !/failed/i.test(await ctx.rcon.run(`execute if block ${x} ${y} ${z} #minecraft:air`));
                    const where = async () => (await ctx.rcon.run(`data get entity ${ctx.agent} Pos`)).match(/-?[\d.]+(?=d)/g)?.map(Number) ?? null;
                    const began = Date.now();
                    (async () => {
                        for (let tick = 1; Date.now() - began < 70000; tick++) {
                            await new Promise(resolve => setTimeout(resolve, 3000));
                            const pos = await where();
                            if (!pos || pos[0] < Math.min(ax, bx) || pos[0] > Math.max(ax, bx) + 1 || pos[2] < Math.min(az, bz) || pos[2] > Math.max(az, bz) + 1) break;
                            const [x, y, z] = pos.map(Math.floor);
                            if (!await air(x, y + 2, z)) continue; // under a roof the dragon does not get at it
                            await ctx.rcon.run(`damage ${ctx.agent} 5 minecraft:mob_attack`);
                            if (tick % 3 === 0) await ctx.rcon.run(`summon area_effect_cloud ${pos[0]} ${Math.floor(pos[1])} ${pos[2]} {Radius:3.0f,RadiusPerTick:0.0067f,Duration:400,WaitTime:0,ReapplicationDelay:20,custom_particle:{type:"dragon_breath"},Particle:{type:"dragon_breath"},potion_contents:{custom_effects:[{id:"minecraft:instant_damage",amplifier:0,duration:1}]}}`);
                        }
                    })().catch(() => {});
                },
            },
            build(b) {
                b.fill(0, 0, 0, 38, 5, 38, 'end_stone'); // six deep: the island is deep end stone, and a bot may dig into it
                for (const [x, z, h] of spots) { b.fill(x - 1, 6, z - 1, x + 1, 5 + h, z + 1, 'obsidian'); b.set(x, 6 + h - 1, z, 'bedrock'); }
            },
        };
    },
    slit_breath: (rng) => {
        const length = rng.int(7, 9);
        return {
            real: 'run 2, death 7', dimension: 'the_end', open_top: true, size: [length + 4, 9, 9], seconds: 45,
            about: 'Run 2, death 7. In its sealed tunnel under the end stone, at the firing place under a slit it opened to the sky, held still (as a program of its own held it), when the dragon\'s breath comes in by the slit and lies where it stands. Breath comes again every 10 s while the slit is open. The tunnel goes on behind it',
            start: [length + 1, 1, 4],
            kit: [['diamond_sword', 1], ['bow', 1], ['arrow', 10], ['iron_pickaxe', 1], SHIELD, ...armour('iron_helmet', 'diamond_chestplate', 'iron_leggings', 'iron_boots'), ['end_stone', 64], ['cooked_beef', 8]],
            job: { command: { name: 'stay', params: { seconds: 45, strict: true } }, measure: () => 0, need: 0 },
            danger: {
                after: 2, wait: 75, answer: { name: 'moveAway', params: { distance: 6 } }, over: () => false,
                act(ctx) {
                    const [sx, sy, sz] = ctx.abs([length + 1, 1, 4]);
                    const slit = [ctx.abs([length + 1, 3, 4]), ctx.abs([length + 1, 4, 4])];
                    const air = async ([x, y, z]) => !/failed/i.test(await ctx.rcon.run(`execute if block ${x} ${y} ${z} #minecraft:air`));
                    const breath = () => ctx.rcon.run(`summon area_effect_cloud ${sx + 0.5} ${sy} ${sz + 0.5} {Radius:3.0f,RadiusPerTick:0.0067f,Duration:300,WaitTime:0,ReapplicationDelay:20,custom_particle:{type:"dragon_breath"},Particle:{type:"dragon_breath"},potion_contents:{custom_effects:[{id:"minecraft:instant_damage",amplifier:0,duration:1}]}}`);
                    const began = Date.now();
                    (async () => {
                        await breath();
                        while (Date.now() - began < 40000) {
                            await new Promise(resolve => setTimeout(resolve, 10000));
                            if (await air(slit[0]) || await air(slit[1])) await breath();
                        }
                    })().catch(() => {});
                },
            },
            build(b) {
                b.fill(0, 0, 0, length + 3, 4, 8, 'end_stone');
                b.carve(1, 1, 4, length + 1, 2, 4); // the tunnel, the firing place at its end
                b.carve(length + 1, 3, 4, length + 1, 4, 4); // the slit, open to the sky
            },
        };
    },
};
export const scene_names = Object.keys(SCENES);

/** A course turned about its box by quarter turns, so that no scene always faces the same way. */
function turned(scene, name, turns) {
    const [sx, sy, sz] = scene.size;
    const place = ([x, y, z]) => {
        let [w, d] = [sx, sz];
        for (let i = 0; i < turns; i++) { [x, z] = [d - 1 - z, x]; [w, d] = [d, w]; }
        return [x, y, z];
    };
    const size = turns % 2 ? [sz, sy, sx] : [sx, sy, sz];
    const build = (b) => scene.build({
        fill(x1, y1, z1, x2, y2, z2, block, mode = '') { b.fill(...place([x1, y1, z1]), ...place([x2, y2, z2]), block, mode); },
        set(x, y, z, block) { b.set(...place([x, y, z]), block); },
        carve(x1, y1, z1, x2, y2, z2) { b.carve(...place([x1, y1, z1]), ...place([x2, y2, z2])); },
    });
    return { ...scene, size, build, place, start: place(scene.start), yaw: [-90, 0, 90, 180][turns] };
}

/** The scenes of a seed word. lineups: how many of each, numbered from 1. */
export function generate({ seed = 'practice', lineups = 5 } = {}) {
    const made = [];
    for (let n = 1; n <= lineups; n++) for (const [name, make] of Object.entries(SCENES)) {
        const rng = seeded(hashSeed(`${seed}|${n}|${name}`));
        const course = turned(make(rng), name, rng.int(0, 3));
        made.push({
            ...course, source: make.toString() + JSON.stringify(settings), name: `${name}-${seed}${n}`, scene: name, seed: `${seed}${n}`,
            tags: [name, course.real ? 'real' : 'made', course.dimension ?? 'overworld'], timeout: course.seconds, goal: { survive: course.seconds },
        });
    }
    return made;
}
export const courses = generate();
