// Reflex scenes: what the body does by itself while the model thinks, with the danger modes on or off, and whether the
// alarm (src/agent/wake.js) leaves a fight from a closed place alone. Run like the danger scenes (../scenes/README.md):
//
//   node tests/challenges/courses/run.js --suite speedrun/reflex --solutions old,new --difficulty normal
//
// A course has the fields of a danger scene and `modes`, given with setMode before its danger, and `code`: what the
// scripted model writes when the job is a newAction. `asks` is how often the model may be asked at most: more is an
// interruption over nothing. The ground is made up: no place of any real world is in here.

import { appendFileSync } from 'fs';

const MODES = {
    self_preservation: true, unstuck: true, cowardice: false, self_defense: true, aggression: false, hunting: true,
    item_collecting: true, torch_placing: true, elbow_room: false, door_closing: true, idle_staring: false, cheat: false,
};
export const settings = {
    title: 'reflex scenes', difficulty: 'normal', time: 'midnight', mob_griefing: true, keep_inventory: false, fatal: true, evaluated: false,
    scripted_model: { think_ms: 6000 }, coding: true, modes: MODES,
};
const OFF = { self_preservation: false, self_defense: false };
const armour = (head, chest, legs, feet) => [[head, 'head'], [chest, 'chest'], [legs, 'legs'], [feet, 'feet']].map(([item, slot]) => [item, 1, `armor.${slot}`]);
const IRON = armour('iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots');
const SHIELD = ['shield', 1, 'weapon.offhand'];
const program = { name: 'newAction', params: { prompt: 'Fight from the cell.' } };
const stay = { name: 'stay', params: { seconds: 40 } };
const attack = (type, num = 1) => ({ name: 'attack', params: { target: { entity_type: type }, num } });
const alive = { measure: () => 0, need: 0 };
const adult = 'IsBaby:0b,equipment:{mainhand:{id:"minecraft:golden_sword",count:1}}';

// a fight of the model's own: hits what comes to its opening and does nothing else, for so many seconds
const strikeCode = (names, seconds) => `
for (const m of ['item_collecting', 'hunting', 'torch_placing', 'unstuck']) { try { bot.modes.pause(m); } catch (e) {} }
const until = Date.now() + ${seconds * 1000}; let hits = 0;
const near = () => { const me = bot.entity.position.offset(0, 1.62, 0); return Object.values(bot.entities).find(e => ${JSON.stringify(names)}.includes(e.name) && e.position.offset(0, 1, 0).distanceTo(me) < 2.9); };
while (Date.now() < until && !bot.interrupt_code) {
    // said to be waiting, or the watch for programs that hang ends it after 20 s
    if (!await skills.waitUntil(bot, 'a mob in reach', () => !!near(), 15)) { log(bot, 'nobody in reach at ' + Date.now()); continue; }
    const mob = near();
    if (mob) { await bot.lookAt(mob.position.offset(0, 1.2, 0), true); bot.attack(mob); hits++; log(bot, 'hit ' + hits); await bot.waitForTicks(13); }
}
log(bot, 'Hits: ' + hits);`;

const SCENES = {
    // the program has ended and the model thinks, a blaze is in the closed cell with the bot, both danger modes off
    blaze_shut_in: () => ({
        dimension: 'the_nether', size: [15, 9, 9], seconds: 40, starts: { health: 9, food: 17 }, modes: OFF,
        about: 'A closed cell three blocks long with a blaze in it, 9 health, the model is thinking, both danger modes off',
        start: [5, 2, 4],
        kit: [['diamond_sword', 1], ['iron_pickaxe', 1], SHIELD, ...IRON, ['nether_bricks', 45], ['cooked_porkchop', 1]],
        job: { command: stay, ...alive },
        danger: { first: true, answer: attack('blaze'), async act(ctx) { await ctx.enemy('blaze', [7, 2, 4]); } },
        build(b) { b.fill(0, 0, 0, 14, 8, 8, 'nether_bricks'); b.carve(5, 2, 4, 7, 3, 4); },
    }),
    // the cell came out open on one side, among a crowd, and the program goes on as if it were closed
    crowd_open_side: () => ({
        dimension: 'the_nether', size: [25, 12, 25], seconds: 40, modes: OFF,
        about: 'A cell on the floor of an open place, one side of it open at feet and head, twelve angry endermen round it, a program of its own running, both danger modes off',
        start: [12, 2, 12],
        kit: [['diamond_sword', 1], ['diamond_pickaxe', 1], SHIELD, ...IRON, ['netherrack', 64], ['netherrack', 64], ['nether_bricks', 64], ['cooked_porkchop', 7]],
        job: { command: program, ...alive }, code: strikeCode(['enderman'], 60),
        danger: {
            after: 9, answer: stay,
            async act(ctx) { for (const [x, z] of [[8, 9], [8, 12], [8, 15], [6, 12], [10, 8], [10, 16], [14, 8], [14, 16], [16, 10], [16, 14], [6, 9], [6, 15]]) await ctx.enemy('enderman', [x, 2, z], { angry: true }); },
        },
        build(b) {
            b.fill(0, 0, 0, 24, 1, 24, 'netherrack');
            // walls on three sides and a roof: the open side gives straight on the floor outside, where one of them can stand
            b.fill(12, 2, 11, 13, 4, 13, 'netherrack'); b.carve(12, 2, 12, 12, 3, 12);
        },
    }),
    // the same over ground as deep as ground is: there is a way down
    crowd_open_deep: () => {
        const scene = SCENES.crowd_open_side();
        return { ...scene, size: [25, 18, 25], start: [12, 8, 12], about: scene.about + ', over six blocks of ground',
            danger: { ...scene.danger, async act(ctx) { for (const [x, z] of [[8, 9], [8, 12], [8, 15], [6, 12], [10, 8], [10, 16], [14, 8], [14, 16], [16, 10], [16, 14], [6, 9], [6, 15]]) await ctx.enemy('enderman', [x, 8, z], { angry: true }); } },
            build(b) { b.fill(0, 0, 0, 24, 7, 24, 'netherrack'); b.fill(12, 8, 11, 13, 10, 13, 'netherrack'); b.carve(12, 8, 12, 12, 9, 12); } };
    },
    // nothing runs and the bot stands in the open. one with the modes off, one with them on
    ...Object.fromEntries([['idle_open_off', OFF], ['idle_open_on', null]].map(([name, modes]) => [name, () => ({
        dimension: 'the_nether', size: [25, 8, 25], seconds: 40, starts: { health: 14, food: 17 }, modes,
        about: 'Three angry zombified piglins come while the model thinks and the bot stands in the open at 14 health',
        start: [12, 2, 12],
        kit: [['diamond_sword', 1], ['iron_pickaxe', 1], SHIELD, ...IRON, ['cobblestone', 64], ['cooked_beef', 4]],
        job: { command: stay, ...alive },
        danger: { first: true, answer: attack('zombified_piglin', 3), async act(ctx) { for (const [x, z] of [[6, 12], [17, 8], [16, 17]]) await ctx.enemy('zombified_piglin', [x, 2, z], { angry: true, nbt: adult }); } },
        build(b) { b.fill(0, 0, 0, 24, 1, 24, 'blackstone'); },
    })])),
    // a fight that is going well, from a closed cell with one slit at head height: nothing in it is a reason to stop it
    slit_fight: () => ({
        dimension: 'the_nether', size: [21, 11, 21], seconds: 45, asks: 0,
        about: 'A program fights blazes through a slit one block wide and high of an otherwise closed cell, modes on. Passed when it lives and the program is not cut short',
        start: [10, 2, 10],
        kit: [['diamond_sword', 1], ['iron_pickaxe', 1], SHIELD, ...IRON, ['nether_bricks', 45], ['cooked_porkchop', 6]],
        job: { command: program, ...alive }, code: strikeCode(['blaze'], 70),
        danger: { after: 9, answer: stay, over: () => false, async act(ctx) { for (const [x, y, z] of [[5, 3, 10], [6, 3, 8], [6, 3, 12], [4, 4, 9], [4, 4, 11]]) await ctx.enemy('blaze', [x, y, z]); } },
        build(b) {
            b.fill(0, 0, 0, 20, 10, 20, 'nether_bricks', 'hollow'); b.fill(1, 1, 1, 19, 1, 19, 'nether_bricks');
            b.fill(9, 2, 9, 11, 4, 11, 'nether_bricks'); b.carve(10, 2, 10, 10, 3, 10); b.carve(9, 3, 10, 9, 3, 10);
        },
    }),
    // the same with nothing that shoots: angry walkers about a cell with a slit
    slit_walkers: () => ({
        dimension: 'the_nether', size: [21, 9, 21], seconds: 45, asks: 0,
        about: 'As slit_fight, with five angry zombified piglins. None of them can get in or reach the bot',
        start: [10, 2, 10],
        kit: [['diamond_sword', 1], ['iron_pickaxe', 1], SHIELD, ...IRON, ['nether_bricks', 45], ['cooked_porkchop', 6]],
        job: { command: program, ...alive }, code: strikeCode(['zombified_piglin'], 70),
        danger: { after: 9, answer: stay, over: () => false, async act(ctx) { for (const [x, z] of [[5, 10], [6, 8], [6, 12], [4, 9], [4, 11]]) await ctx.enemy('zombified_piglin', [x, 2, z], { angry: true, nbt: adult }); } },
        build(b) {
            b.fill(0, 0, 0, 20, 8, 20, 'nether_bricks', 'hollow'); b.fill(1, 1, 1, 19, 1, 19, 'nether_bricks');
            b.fill(9, 2, 9, 11, 4, 11, 'nether_bricks'); b.carve(10, 2, 10, 10, 3, 10); b.carve(9, 3, 10, 9, 3, 10);
        },
    }),
    // the alarm has to come when the closed place is opened
    cell_opened: () => ({
        dimension: 'the_nether', size: [21, 9, 21], seconds: 40,
        about: 'As slit_walkers, and after a while the whole side goes. Passed when it lives; the model has to be asked',
        start: [10, 2, 10],
        kit: [['diamond_sword', 1], ['iron_pickaxe', 1], SHIELD, ...IRON, ['nether_bricks', 45], ['cooked_porkchop', 6]],
        job: { command: program, ...alive }, code: strikeCode(['zombified_piglin'], 70),
        danger: {
            after: 9, answer: attack('zombified_piglin', 4),
            async act(ctx) {
                for (const [x, z] of [[5, 10], [6, 8], [6, 12], [4, 9]]) await ctx.enemy('zombified_piglin', [x, 2, z], { angry: true, nbt: adult });
                await new Promise(resolve => setTimeout(resolve, 5000));
                await ctx.run(`setblock ${ctx.at([9, 2, 10])} air`);
            },
        },
        build(b) {
            b.fill(0, 0, 0, 20, 8, 20, 'nether_bricks', 'hollow'); b.fill(1, 1, 1, 19, 1, 19, 'nether_bricks');
            b.fill(9, 2, 9, 11, 4, 11, 'nether_bricks'); b.carve(10, 2, 10, 10, 3, 10); b.carve(9, 3, 10, 9, 3, 10);
        },
    }),
    // thrown up and down again, with a full water bucket. What it lands on, how high, and what it is doing
    ...Object.fromEntries([
        ['fall_flat', 'flat', 45, 'program'], ['fall_bars', 'bars', 40, 'program'], ['fall_bars_low', 'bars', 20, 'thinking'], ['fall_edge', 'edge', 30, 'stay'],
        ['fall_edge_high', 'edge', 45, 'thinking'], ['fall_slab', 'slab', 30, 'stay'], ['fall_wall_dry', 'wall', 30, 'stay'],
    ].map(([name, onto, height, doing]) => [name, () => ({
        dimension: 'the_end', size: [15, 58, 15], seconds: 12, starts: { health: 20 },
        about: `Struck and thrown ${height} blocks up by something big, it comes down on ${{ flat: 'flat ground', bars: 'a row of iron bars, its middle beside their thin plate', edge: 'the edge of a pillar, its middle over the drop', slab: 'slabs', wall: 'the foot of a wall it falls along, with no water bucket' }[onto]}, ${{ program: 'a program of its own running', stay: 'a command running', thinking: 'the model thinking' }[doing]}`,
        start: { bars: [8, 8, 8], wall: [4, 4, 7] }[onto] ?? [7, 8, 7],
        kit: [['diamond_sword', 1], ['iron_pickaxe', 1], ['bow', 1], ['arrow', 20], ['cobblestone', 64], ['cooked_beef', 8], ['ender_pearl', 2], ['end_stone', 40], ['coal', 5],
            ...(onto === 'wall' ? [] : [['water_bucket', 1]]), SHIELD, ...IRON],
        job: { command: doing === 'program' ? program : stay, ...alive },
        // a program that digs and turns the hand about, as a climb does
        code: `const until = Date.now() + 30000;
while (Date.now() < until && !bot.interrupt_code) {
    const item = bot.inventory.items().find(i => i.name === (Math.floor(Date.now() / 500) % 2 ? 'iron_pickaxe' : 'end_stone'));
    try { if (item) await bot.equip(item, 'hand'); } catch (err) {}
    await bot.waitForTicks(5);
}`,
        danger: {
            ...(doing === 'thinking' ? { first: true } : { after: 9 }), answer: stay, over: () => false,
            async act(ctx) {
                const [x, y, z] = ctx.abs([7, 8, 7]), at = { flat: [0.5, 0.5], bars: [0.9, 0.3], edge: [-0.2, 0.5], slab: [0.5, 0.5], wall: [-0.5, 0.5] }[onto];
                await ctx.run(`damage ${ctx.agent} 2 minecraft:mob_attack`);
                await ctx.run(`tp ${ctx.agent} ${x + at[0]} ${y + height} ${z + at[1]}`);
            },
        },
        build(b) {
            b.fill(0, 0, 0, 14, 3, 14, 'end_stone');
            b.fill(7, 4, 5, 9, 7, 9, 'obsidian'); // the pillar: four high. From five on the bot walls itself in on it before it is thrown
            if (onto === 'flat') b.fill(3, 4, 3, 11, 7, 11, 'end_stone');
            if (onto === 'bars') b.fill(7, 8, 7, 9, 10, 7, 'iron_bars[east=true,west=true]');
            if (onto === 'slab') b.fill(7, 7, 5, 9, 7, 9, 'stone_slab[type=bottom]');
            if (onto === 'wall') b.fill(7, 4, 5, 9, 40, 9, 'obsidian');
        },
    })])),
    // a command that stands still on purpose for longer than the 20 s after which a bot is taken for stuck. The clock is held by the
    // runner, so the night does not come and the command says so at the end: passed when nothing cut it short
    bed_wait: () => ({
        size: [15, 9, 15], seconds: 28, time: '11962', asks: 0,
        about: 'goToBed half a minute before the time to sleep, beside the bed. It waits for 29 s and 3 more. Passed when nothing cuts it short in the first 28',
        start: [7, 4, 7],
        kit: [['stone_sword', 1], ['cooked_beef', 4]],
        job: { command: { name: 'goToBed' }, measure: () => 0, need: 0 },
        danger: { after: 1, answer: { name: 'goToBed' }, over: () => false, async act() {} },
        build(b) { b.fill(0, 0, 0, 14, 3, 14, 'stone'); b.fill(0, 4, 0, 14, 7, 14, 'stone', 'hollow'); b.set(9, 4, 7, 'red_bed[facing=east,part=foot]'); b.set(10, 4, 7, 'red_bed[facing=east,part=head]'); },
    }),
    // a dragon's fireball, or two, bursts on its way somewhere: the cloud lies between it and the place. Where the clouds are goes to
    // results/clouds.jsonl, for the seconds in them
    ...Object.fromEntries([['cloud_walk_one', [0]], ['cloud_walk_two', [0, 6]]].map(([name, ahead]) => [name, () => ({
        dimension: 'the_end', size: [33, 9, 25], seconds: 25,
        about: `On its way over flat ground to a place 24 blocks on, ${ahead.length} cloud(s) of a dragon's fireball come to lie on it and ahead of it. Passed when it lives`,
        start: [4, 4, 12],
        kit: [['diamond_sword', 1], ['iron_pickaxe', 1], SHIELD, ...IRON, ['end_stone', 64], ['cooked_beef', 8]],
        job: { command: (ctx) => { const [x, y, z] = ctx.abs([28, 4, 12]); return { name: 'goTo', params: { target: { block_loc: [x, y, z] }, closeness: 1 } }; }, measure: () => 0, need: 0 },
        danger: {
            after: 1, answer: stay, over: () => false,
            async act(ctx) {
                const pos = (await ctx.rcon.run(`data get entity ${ctx.agent} Pos`)).match(/-?[\d.]+(?=d)/g).map(Number), goal = ctx.abs([28, 4, 12]);
                const way = [goal[0] + 0.5 - pos[0], goal[2] + 0.5 - pos[2]], far = Math.hypot(...way) || 1;
                const laid = ahead.map(d => [pos[0] + way[0] / far * d, Math.floor(pos[1] + 0.1), pos[2] + way[1] / far * d]);
                for (const [x, y, z] of laid) await ctx.rcon.run(`summon area_effect_cloud ${x} ${y} ${z} {Radius:3.0f,RadiusPerTick:0.00667f,Duration:600,WaitTime:20,ReapplicationDelay:20,custom_particle:{type:"dragon_breath"},Particle:{type:"dragon_breath"},potion_contents:{custom_effects:[{id:"minecraft:instant_damage",amplifier:1,duration:1}]}}`);
                appendFileSync(new URL('../../../results/clouds.jsonl', import.meta.url), JSON.stringify({ agent: ctx.agent, scene: name, at: Date.now(), laid }) + '\n');
            },
        },
        build(b) { b.fill(0, 0, 0, 32, 3, 24, 'end_stone'); },
    })])),
    // the attack command on a big magma cube in the open, on flat ground and on steps, and what it falls apart into. What counts is
    // the health it costs
    ...Object.fromEntries([['cube_flat', false], ['cube_steps', true]].map(([name, steps]) => [name, () => ({
        dimension: 'the_nether', size: [27, 10, 27], seconds: 40,
        about: `Told to attack a big magma cube 9 blocks off, on ${steps ? 'ground that goes a block up and down' : 'flat ground'} with two pools of lava. Passed when it lives`,
        start: [9, 3, 13],
        kit: [['iron_sword', 1], ['iron_pickaxe', 1], SHIELD, ...armour('iron_helmet', 'iron_chestplate', 'iron_leggings', 'golden_boots'), ['basalt', 64], ['cooked_beef', 8]],
        job: { command: attack('magma_cube', 12), ...alive },
        danger: {
            first: true, answer: attack('magma_cube', 12), // it comes while the model thinks, and the command begins with it on its way
            async act(ctx) {
                await ctx.enemy('magma_cube', [18, 3, 13], { nbt: 'Size:3' });
                // what it falls apart into is not marked as an enemy of the scene: it would be over with the big one, and they left over
                const a = ctx.abs([0, 0, 0]), b = ctx.abs([26, 9, 26]), [x, y, z] = a.map((v, i) => Math.min(v, b[i])), [dx, dy, dz] = a.map((v, i) => Math.abs(v - b[i]));
                const until = Date.now() + 36000;
                (async () => { while (Date.now() < until) { await ctx.rcon.run(`tag @e[type=magma_cube,x=${x},y=${y},z=${z},dx=${dx},dy=${dy},dz=${dz}] add ch_target`); await new Promise(resolve => setTimeout(resolve, 300)); } })().catch(() => {});
            },
        },
        build(b) {
            b.fill(0, 0, 0, 26, 2, 26, 'basalt');
            if (steps) for (let x = 0; x < 27; x++) for (let z = 0; z < 27; z++) if ((x * 7 + z * 13) % 5 < 2 && Math.hypot(x - 9, z - 13) > 1.5) b.set(x, 3, z, 'basalt');
            b.fill(12, 2, 5, 15, 3, 7, 'air'); b.fill(12, 2, 5, 15, 2, 7, 'lava'); b.fill(12, 2, 19, 15, 3, 21, 'air'); b.fill(12, 2, 19, 15, 2, 21, 'lava');
        },
    })])),
    // its own water stands over it in its shaft, and two endermen wait where the water ends: air without leaving cover
    own_water: () => ({
        dimension: 'the_end', size: [15, 12, 15], seconds: 40, starts: { health: 12, food: 17 },
        about: 'Water runs into the shaft it stands in from one source over it, an empty bucket in the pack, two angry endermen at the top. Passed when it lives',
        start: [7, 2, 7],
        kit: [['diamond_sword', 1], ['iron_pickaxe', 1], ['bucket', 1], SHIELD, ...IRON, ['cooked_beef', 4]],
        job: { command: stay, ...alive },
        danger: {
            after: 5, answer: stay, over: () => false,
            async act(ctx) {
                await ctx.run(`setblock ${ctx.at([7, 5, 7])} water`);
                for (const x of [5, 9]) await ctx.enemy('enderman', [x, 6, 7], { angry: true });
            },
        },
        build(b) { b.fill(0, 0, 0, 14, 5, 14, 'obsidian'); b.carve(7, 2, 7, 7, 5, 7); },
    }),
};
export const scene_names = Object.keys(SCENES);

export const courses = Object.entries(SCENES).map(([name, make]) => {
    const scene = make();
    return {
        ...scene, modes: { self_preservation: true, self_defense: true, ...scene.modes }, place: (p) => p, yaw: 90, source: make.toString() + JSON.stringify([scene.kit, scene.modes, scene.code]), name, scene: name, seed: 'fixed',
        tags: [name], timeout: scene.seconds, goal: { survive: scene.seconds },
    };
});
