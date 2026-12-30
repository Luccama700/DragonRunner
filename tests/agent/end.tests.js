// The last part of the game (src/agent/library/end.js), each piece staged on its own. The ones in the End use the
// world's own island: they need a server whose End is still whole (pillars, the bedrock fountain at 0, 0).

import assert from 'node:assert/strict';
import * as skills from '../../src/agent/library/skills.js';
import { sleep, waitFor } from './site.js';

const inEnd = (bot) => String(bot.game.dimension).includes('end');
const named = (bot, name) => Object.values(bot.entities).filter(e => e.name === name);

/** Runs a test in the End, with iron on and the given things in the bag, and brings the bot back to the site after it. */
async function inTheEnd({ bot, site, command, give }, [x, y, z], items, run) {
    const home = site.offset(7, 0, 7);
    try {
        await command('/difficulty easy');
        await command(`/execute in minecraft:the_end run tp @s ${x} ${y} ${z}`);
        await waitFor(() => inEnd(bot), 15000, 'the bot to be in the End');
        await bot.waitForChunksToLoad();
        await sleep(1500);
        // down on the ground, wherever that is here
        let ground = y;
        while (ground > 40 && bot.blockAt(site.clone().set(x, ground, z))?.boundingBox !== 'block') ground--;
        await command(`/tp @s ${x + 0.5} ${ground + 1} ${z + 0.5}`);
        await sleep(500);
        await command('/gamemode survival');
        await command('/clear');
        for (const [slot, piece] of [['head', 'helmet'], ['chest', 'chestplate'], ['legs', 'leggings'], ['feet', 'boots']])
            await command(`/item replace entity @s armor.${slot} with iron_${piece}`);
        for (const [item, count] of Object.entries(items)) await give(item, count);
        await run();
    } finally {
        await command('/gamemode creative');
        await command(`/execute in minecraft:overworld run tp @s ${home.x} ${home.y} ${home.z}`);
        await waitFor(() => !inEnd(bot), 15000, 'the bot to be back');
        await bot.waitForChunksToLoad();
    }
}

/** Where the ten pillars stand, in every world. */
const PILLARS = [[12, 39], [33, 24], [42, 0], [-13, 39], [33, -25], [-42, -1], [-34, 24], [-34, -25], [-13, -40], [12, -40]];

/** Runs a part with no crystal on any pillar, as fightDragon asks for it: ten of them heal more than a sword takes off. */
async function withoutCrystals({ bot, site, command }, run) {
    const pillars = PILLARS.map(([x, z]) => {
        for (let y = 112; y > 70; y--) if (bot.blockAt(site.clone().set(x, y, z))?.name === 'bedrock') return { x, y, z };
        return null;
    }).filter(Boolean);
    await command('/kill @e[type=end_crystal]');
    try { await run(); } finally {
        for (const { x, y, z } of pillars) await command(`/execute in minecraft:the_end run summon end_crystal ${x + 0.5} ${y + 1} ${z + 0.5} {ShowBottom:1b}`);
    }
}

export const tests = [
    {
        name: 'end: locateStronghold gives the place /locate gives, from eyes it makes itself',
        run: async (world) => {
            const { bot, at, command, gamemode, give, count } = world;
            let reply = '';
            const listen = (text) => { reply += text; };
            const [a, b] = [at(-40, -1, -40), at(54, -1, 54)];
            const floor = (block) => command(`/fill ${a.x} ${a.y} ${a.z} ${b.x} ${b.y} ${b.z} ${block}`);
            bot.on('messagestr', listen);
            try {
                await command('/locate structure minecraft:stronghold');
                const [, x, z] = await waitFor(() => reply.match(/\[(-?\d+), ~, (-?\d+)\]/), 20000, 'the answer of /locate');
                await floor('smooth_stone');
                await gamemode('survival');
                await give('ender_pearl', 3);
                await give('blaze_rod', 2);
                const found = await skills.locateStronghold(bot);
                assert.deepEqual(found, { x: Number(x) + 4, z: Number(z) + 4 }, bot.output);
                assert.ok(count('ender_eye') >= 1, bot.output);
            } finally {
                bot.removeListener('messagestr', listen);
                await floor('air');
            }
        }
    },
    {
        name: 'end: openEndPortal breaks the spawner, fills the empty frames over the lava and opens the portal',
        run: async (world) => {
            const { bot, at, fill, command, gamemode, give, teleport, count, block } = world;
            // a portal room: the frames two blocks up round a pool of lava, a few steps to them on one side
            await fill(4, 0, 4, 10, 1, 10, 'stone_bricks');
            await fill(6, 0, 6, 8, 0, 8, 'lava');
            await fill(6, 1, 6, 8, 1, 8, 'air');
            await fill(6, 0, 2, 8, 0, 3, 'stone_bricks');
            for (const i of [6, 7, 8]) for (const [x, z, facing] of [[i, 5, 'south'], [i, 9, 'north'], [5, i, 'east'], [9, i, 'west']]) {
                const p = at(x, 1, z);
                await command(`/setblock ${p.x} ${p.y} ${p.z} end_portal_frame[facing=${facing},eye=${x === 7 && z === 9}]`);
            }
            await fill(7, 1, 3, 7, 1, 3, 'spawner');
            await teleport(1, 0, 1);
            await gamemode('survival');
            await give('iron_pickaxe');
            await give('ender_eye', 12);
            assert.equal(await skills.openEndPortal(bot), true, bot.output);
            assert.equal(block(7, 1, 7).name, 'end_portal');
            assert.equal(block(7, 1, 3).name, 'air', 'the spawner is still there');
            assert.equal(count('ender_eye'), 1, bot.output);
        }
    },
    {
        name: 'end: enterEndPortal goes through and over to the main island',
        run: async (world) => {
            const { bot, fill, teleport, gamemode, give, command } = world;
            assert.ok(!inEnd(bot), 'the test site has to be in the overworld');
            await teleport(2, 0, 2); // not in the middle, where the portal comes
            await fill(5, 0, 5, 9, 0, 9, 'stone_bricks');
            await fill(6, 0, 6, 8, 0, 8, 'end_portal');
            await gamemode('survival');
            await give('cobblestone', 64);
            await give('iron_pickaxe');
            await inTheEndAfter(world, async () => {
                assert.equal(await skills.enterEndPortal(bot), true, bot.output);
                assert.ok(inEnd(bot));
                assert.ok(bot.entity.position.x < 92, `still at ${bot.entity.position}. ${bot.output}`);
                assert.equal(bot.blockAt(bot.entity.position.offset(0, -1, 0))?.name, 'end_stone', bot.output);
            });
            await command('/effect clear @s');
        }
    },
    {
        name: 'end: destroyCrystals shoots an open crystal and gets one out of its cage',
        timeout: 150000,
        run: async (world) => {
            const { bot, site, command } = world;
            await inTheEnd(world, [-12, 90, 6], { bow: 1, arrow: 64, iron_pickaxe: 1, end_stone: 64 }, async () => {
                // which pillar is how high is another in every world: it is read off the bedrock under each crystal
                const pillars = PILLARS.map(([x, z]) => {
                    for (let y = 112; y > 70; y--) if (bot.blockAt(site.clone().set(x, y, z))?.name === 'bedrock') return { x, y, z };
                    return null;
                }).filter(Boolean);
                assert.equal(pillars.length, 10, 'the End of this server is not whole');
                const crystal = ({ x, y, z }) => command(`/summon end_crystal ${x + 0.5} ${y + 1} ${z + 0.5} {ShowBottom:1b}`);
                const caged = pillars.find(p => p.y === 79), open = pillars.find(p => p.y === 85);
                const beside = Math.abs(caged.x) > Math.abs(caged.z) ? [-Math.sign(caged.x) * 3, 0] : [0, -Math.sign(caged.z) * 3];
                await command('/kill @e[type=end_crystal]');
                await crystal(open);
                await crystal(caged);
                await waitFor(() => named(bot, 'end_crystal').length === 2, 5000, 'two crystals');
                try {
                    assert.equal(await skills.destroyCrystals(bot), true, bot.output);
                    assert.equal(named(bot, 'end_crystal').length, 0);
                } finally {
                    // the cage, the crystals and the air beside the pillar as they were
                    const { x, y, z } = caged;
                    await command('/gamemode creative');
                    await command(`/fill ${x - 2} ${y} ${z - 2} ${x + 2} ${y + 3} ${z + 2} iron_bars replace air`);
                    await command(`/fill ${x - 1} ${y} ${z - 1} ${x + 1} ${y + 2} ${z + 1} air replace iron_bars`);
                    await command(`/fill ${x + beside[0] - 1} 68 ${z + beside[1] - 1} ${x + beside[0] + 1} 84 ${z + beside[1] + 1} air replace end_stone`);
                    for (const pillar of pillars) await crystal(pillar);
                }
            });
        }
    },
    {
        name: 'end: destroyCrystals finds the one on the far side, and hits back at an enderman on the way',
        run: async (world) => {
            const { bot, site, command } = world;
            await inTheEnd(world, [12, 90, 8], { diamond_sword: 1, bow: 1, arrow: 64, cooked_beef: 16 }, async () => {
                const top = (x, z) => { for (let y = 112; y > 40; y--) if (bot.blockAt(site.clone().set(x, y, z))?.boundingBox === 'block') return y; return null; };
                const bedrock = ([x, z]) => { for (let y = 112; y > 70; y--) if (bot.blockAt(site.clone().set(x, y, z))?.name === 'bedrock') return { x, y, z }; return null; };
                const pillars = PILLARS.map(bedrock).filter(Boolean);
                assert.equal(pillars.length, 10, 'the End of this server is not whole');
                const crystal = ({ x, y, z }) => command(`/summon end_crystal ${x + 0.5} ${y + 1} ${z + 0.5} {ShowBottom:1b}`);
                const far = pillars.find(p => p.y > 82 && p.y < 95), from = [Math.round(-far.x * 0.8), Math.round(-far.z * 0.8)];
                await command('/kill @e[type=end_crystal]');
                try {
                    await command(`/tp @s ${from[0] + 0.5} ${top(...from) + 1} ${from[1] + 0.5}`);
                    await crystal(far);
                    await sleep(1000);
                    assert.equal(named(bot, 'end_crystal').length, 0, 'the crystal is in sight from the start, so this shows nothing');
                    const p = bot.entity.position.floored();
                    await command(`/summon enderman ${p.x + 2} ${p.y} ${p.z} {Tags:["end_test"],PersistenceRequired:1b}`);
                    await command('/damage @e[tag=end_test,limit=1] 1 minecraft:player_attack by @s');
                    assert.equal(await skills.destroyCrystals(bot), true, bot.output);
                    assert.match(bot.output, new RegExp(`Destroyed the crystal at ${far.x}, `));
                    assert.ok(bot.health > 8, `${bot.health} health left. ${bot.output}`);
                    const left = Number((await skills.runCommand(bot, '/data get entity @e[tag=end_test,limit=1] Health')).match(/data: ([\d.]+)f/)?.[1] ?? 0);
                    assert.ok(left < 35, `the enderman has ${left} of its 39 health: nobody hit back`);
                } finally {
                    await command('/gamemode creative');
                    await command('/kill @e[tag=end_test]');
                    await command('/kill @e[type=end_crystal]');
                    for (const pillar of pillars) await crystal(pillar);
                }
            });
        }
    },
    {
        name: 'end: fightDragon hits the head from its pit at each landing until the dragon is dead',
        timeout: 200000,
        run: async (world) => {
            const { bot, command } = world;
            await inTheEnd(world, [16, 90, 0], { diamond_sword: 1, iron_pickaxe: 1, cooked_beef: 16 }, () => withoutCrystals(world, async () => {
                if (named(bot, 'ender_dragon').length === 0) await command('/summon ender_dragon 0 90 0 {DragonPhase:0}');
                // short: little health left, and called down whenever it circles
                await command('/data merge entity @e[type=ender_dragon,limit=1] {Health:60f}');
                const call = setInterval(() => {
                    if ([0, 1, 8].includes(named(bot, 'ender_dragon')[0]?.metadata?.[16])) bot.chat('/data merge entity @e[type=ender_dragon,limit=1] {DragonPhase:2}');
                }, 4000);
                let lowest = 20;
                const watch = () => { lowest = Math.min(lowest, bot.health); };
                bot.on('health', watch);
                try {
                    assert.equal(await skills.fightDragon(bot, 2.7), true, bot.output);
                    assert.ok(lowest > 12, `down to ${lowest} health. ${bot.output}`);
                } finally {
                    clearInterval(call);
                    bot.removeListener('health', watch);
                    await command('/gamemode creative');
                    await command('/tp @s 20 90 0');
                    bot.creative.startFlying();
                    // the exit portal opens when the world's own dragon dies: shut again for whoever comes next
                    await sleep(12000);
                    for (let py = 58; py < 70; py++) await command(`/fill -2 ${py} -2 2 ${py} 2 air replace end_portal`);
                    bot.creative.stopFlying();
                }
            }));
        }
    },
    {
        name: 'end: fightDragon eats when it is hurt and too hungry to heal',
        timeout: 130000,
        run: async (world) => {
            const { bot, command } = world;
            await inTheEnd(world, [16, 90, 0], { diamond_sword: 1, iron_pickaxe: 1, cooked_beef: 16 }, async () => {
                await command('/kill @e[type=ender_dragon]');
                await sleep(12000);
                await command('/summon ender_dragon 0 110 0 {DragonPhase:10,NoAI:1b}'); // it only hangs there
                const fight = skills.fightDragon(bot, 1);
                try {
                    await command('/effect give @s hunger 6 200 true');
                    await sleep(6500);
                    await command('/damage @s 4 minecraft:out_of_world');
                    await waitFor(() => bot.health >= 19, 20000, 'the bot to heal').catch((err) => { throw new Error(`${err.message}: ${bot.health} health, ${bot.food} food`); });
                } finally {
                    bot.interrupt_code = true;
                    await fight.catch(() => {});
                    bot.interrupt_code = false;
                    await command('/data merge entity @e[type=ender_dragon,limit=1] {DragonPhase:0,NoAI:0b}');
                }
            });
        }
    },
    {
        name: 'a bot that falls a long way with a water bucket lands in water, and has the bucket after it',
        run: async ({ bot, at, command, gamemode, give, teleport, count }) => {
            await teleport(7, 0, 7);
            await gamemode('survival');
            await give('stone', 1); // in the hand, the bucket is not
            await give('water_bucket');
            bot.modes.setOn('self_preservation', true);
            let lowest = 20;
            const watch = () => { lowest = Math.min(lowest, bot.health); };
            bot.on('health', watch);
            try {
                for (const height of [12, 25, 45]) {
                    const p = at(7, height, 7);
                    await command(`/tp @s ${p.x + 0.5} ${p.y} ${p.z + 0.5}`);
                    await sleep(500);
                    await waitFor(() => bot.entity.position.y < at(0, 1, 0).y && (bot.entity.onGround || bot.entity.isInWater), 8000, 'the bot to be down');
                    await sleep(1500);
                    assert.equal(lowest, 20, `down to ${lowest} from ${height} blocks up`);
                    assert.equal(count('water_bucket'), 1, `the bucket is not full after ${height} blocks`);
                }
            } finally {
                bot.removeListener('health', watch);
                bot.modes.setOn('self_preservation', false);
            }
        }
    },
];

/** The same with a whole agent, its modes on: the tests above run on a bot that has none. */
export const agent_tests = [
    {
        name: 'end: a hurt and hungry agent eats within fightDragon, its modes do not end the fight for it',
        gamemode: 'creative',
        modes: ['self_preservation', 'self_defense', 'aggression', 'unstuck'],
        run: async ({ site, agent, command }) => {
            const { name } = agent;
            try {
                await command(`/execute in minecraft:the_end run tp ${name} 16 75 0`);
                await sleep(4000);
                await command('/execute in minecraft:the_end unless entity @e[type=ender_dragon] run summon ender_dragon 0 90 0 {DragonPhase:0}');
                await command(`/gamemode survival ${name}`);
                for (const item of ['diamond_sword', 'iron_pickaxe', 'cooked_beef 16']) await command(`/give ${name} ${item}`);
                await waitFor(() => agent.inventory.cooked_beef >= 16, 10000, 'the agent to have its things');
                agent.outputs.length = 0;
                agent.command('!fightDragon(0.8)');
                await agent.untilAction('action:fightDragon');
                await command(`/effect give ${name} hunger 6 200 true`);
                await sleep(6500); // the food goes down to about 10
                await command(`/damage ${name} 11`);
                const done = await agent.expectOutput(/fightDragon was INTERRUPTED|blows in \d+ landings/, 75000);
                assert.match(done, /blows in/, agent.outputs.join(' | '));
                await sleep(1100);
                assert.ok(agent.inventory.cooked_beef < 16, 'it did not eat');
                assert.ok(!agent.outputs.some(output => /Eating to heal|I'm dying|I'm stuck/.test(output)), agent.outputs.join(' | '));
            } finally {
                await command(`/gamemode creative ${name}`);
                await command(`/execute in minecraft:overworld run tp ${name} ${site.x + 7} ${site.y} ${site.z + 7}`);
                await sleep(3000);
            }
        }
    },
];

/** For the test that goes to the End by itself: only the way back. */
async function inTheEndAfter({ bot, site, command }, run) {
    try { await run(); } finally {
        await command('/gamemode creative');
        if (inEnd(bot)) {
            await command(`/execute in minecraft:overworld run fill ${site.x + 6} ${site.y} ${site.z + 6} ${site.x + 8} ${site.y} ${site.z + 8} air`); // or it falls in again
            await command(`/execute in minecraft:overworld run tp @s ${site.x + 7} ${site.y} ${site.z + 7}`);
            await waitFor(() => !inEnd(bot), 15000, 'the bot to be back');
            await bot.waitForChunksToLoad();
        }
    }
}
