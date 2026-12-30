// Pace: small jobs that cost a run minutes without anybody noticing, each as a list of commands in one answer, to
// measure how long the body takes for it. A scene of scenes/run_scene.js whose "danger" is only the start of the clock.
//
//   node tests/challenges/courses/run.js --suite speedrun/pace --server {server} --mind {mind} --bots 6 --solutions run3,mine --tags crafts_open,crafts_tunnel --lineups 4 --repeats 1 --difficulty normal --name pc1
//   node tests/challenges/courses/speedrun/pace/_report.js pc1
//
// The time is until the job is done and the crafting table is back in the bag. Places are drawn from the seed.

import { seeded, hashSeed } from '../../../lib/cell.js';

export const settings = {
    title: 'pace', difficulty: 'normal', time: 'noon', mob_griefing: true, fatal: true, evaluated: false,
    scripted_model: { think_ms: 1800 },
    modes: {
        self_preservation: true, unstuck: true, cowardice: false, self_defense: true, aggression: false, hunting: true,
        item_collecting: true, torch_placing: true, elbow_room: false, door_closing: true, idle_staring: false, cheat: false,
    },
};

const craft = (recipe_name, num = 1) => ({ name: 'craftRecipe', params: { recipe_name, num } });
const sum = async (ctx, items) => (await Promise.all(items.map(item => ctx.count(item)))).filter(n => n > 0).length;
const clock = { first: true, over: () => true, act: () => {} };

const MADE = ['iron_pickaxe', 'bucket', 'shield', 'stone_axe'];
const CRAFTS = {
    kit: [['crafting_table', 1], ['iron_ingot', 20], ['stick', 16], ['oak_planks', 24], ['cobblestone', 32], ['stone_pickaxe', 1]],
    job: { command: MADE.map(item => craft(item)), measure: async (ctx) => await sum(ctx, MADE) + (await ctx.count('crafting_table') > 0 ? 1 : 0), need: 4 }, // 1 of 5 is there at the start
    danger: clock,
};
/** A tunnel one wide and two high in solid rock, with a bend. */
const tunnel = (b, rock) => { b.fill(0, 0, 0, 14, 8, 14, rock); b.carve(3, 3, 7, 9, 4, 7); b.carve(9, 3, 7, 9, 4, 11); };

const SCENES = {
    crafts_open: (rng) => ({
        size: [21, 10, 21], seconds: 90, about: 'Four crafts at a table that is carried, on open uneven ground', start: [10, 5, 10], ...CRAFTS,
        build(b) {
            b.fill(0, 0, 0, 20, 3, 20, 'stone'); b.fill(0, 4, 0, 20, 4, 20, 'grass_block');
            for (let i = 0; i < 26; i++) { const x = rng.int(1, 19), z = rng.int(1, 19); if (Math.hypot(x - 10, z - 10) > 1.5) b.set(x, 5, z, rng.pick(['short_grass', 'stone', 'dirt', 'oak_leaves[persistent=true]'])); }
        },
    }),
    crafts_tunnel: (rng) => ({
        size: [15, 9, 15], seconds: 90, about: 'Four crafts at a table that is carried, in a tunnel one wide and two high', start: [rng.int(5, 8), 3, 7], ...CRAFTS,
        build(b) { tunnel(b, rng.pick(['stone', 'andesite'])); },
    }),
    discard_tunnel: (rng) => ({
        dimension: 'the_nether', size: [15, 9, 15], seconds: 60, about: 'Three stacks of junk thrown away in a closed cell of the Nether, and gone for good eight seconds later', start: [8, 3, 7],
        kit: [['basalt', 64], ['basalt', 64], ['rotten_flesh', 40], ['cobblestone', 32], ['iron_pickaxe', 1]],
        job: {
            command: [{ name: 'discard', params: { items: { basalt: 128, rotten_flesh: 40 } } }, { name: 'stay', params: { seconds: 20 } }], need: 1,
            measure: async (ctx) => {
                const gone = await ctx.count('basalt') + await ctx.count('rotten_flesh') === 0;
                ctx.state.gone_at = gone ? ctx.state.gone_at ?? Date.now() : null;
                return gone && Date.now() - ctx.state.gone_at > 8000 ? 1 : 0;
            },
        },
        danger: clock,
        build(b) { b.fill(0, 0, 0, 14, 8, 14, 'netherrack'); b.carve(7, 3, 7, 8, 4, 7); if (rng() < 0.5) b.set(4, 3, 7, 'lava'); },
    }),
    discard_open: () => ({
        size: [21, 9, 21], seconds: 60, about: 'Three stacks of junk thrown away in the open, and gone for good eight seconds later', start: [10, 5, 10],
        kit: [['basalt', 64], ['basalt', 64], ['rotten_flesh', 40], ['cobblestone', 32]],
        job: {
            command: [{ name: 'discard', params: { items: { basalt: 128, rotten_flesh: 40 } } }, { name: 'stay', params: { seconds: 20 } }], need: 1,
            measure: async (ctx) => {
                const gone = await ctx.count('basalt') + await ctx.count('rotten_flesh') === 0;
                ctx.state.gone_at = gone ? ctx.state.gone_at ?? Date.now() : null;
                return gone && Date.now() - ctx.state.gone_at > 8000 ? 1 : 0;
            },
        },
        danger: clock,
        build(b) { b.fill(0, 0, 0, 20, 4, 20, 'grass_block'); },
    }),
    flint: (rng) => ({
        size: [21, 10, 21], seconds: 150, about: 'Four flint out of 16 gravel that is carried, so its drops have to be taken up again', start: [10, 5, 10],
        kit: [['gravel', 16], [rng() < 0.5 ? 'iron_shovel' : 'stone_shovel', 1]],
        job: { command: { name: 'getFlint', params: { num: 4, max_seconds: 140 } }, measure: (ctx) => ctx.count('flint'), need: 4 },
        danger: clock,
        build(b) { b.fill(0, 0, 0, 20, 4, 20, 'grass_block'); for (let i = 0; i < 14; i++) b.set(rng.int(1, 19), 5, rng.int(1, 8), 'stone'); },
    }),
};
export const scene_names = Object.keys(SCENES);

/** The scenes of a seed word. lineups: how many of each, numbered from 1. */
export function generate({ seed = 'practice', lineups = 4 } = {}) {
    const made = [];
    for (let n = 1; n <= lineups; n++) for (const [name, make] of Object.entries(SCENES)) {
        const rng = seeded(hashSeed(`${seed}|${n}|${name}`)), course = make(rng);
        made.push({
            ...course, place: (p) => p, yaw: [-90, 0, 90, 180][rng.int(0, 3)], source: make.toString() + JSON.stringify(settings), name: `${name}-${seed}${n}`, scene: name, seed: `${seed}${n}`,
            tags: [name], timeout: course.seconds, goal: { survive: course.seconds },
        });
    }
    return made;
}
export const courses = generate();
