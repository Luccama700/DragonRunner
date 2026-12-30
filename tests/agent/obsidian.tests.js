// In-world tests of the obsidian and portal skills, on the same platform as skills.tests.js.

import assert from 'node:assert/strict';
import * as skills from '../../src/agent/library/skills.js';
import { SITE_SIZE, sleep, waitFor } from './site.js';

const LAST = SITE_SIZE - 1;

/** Survival, with the kit. The pickaxe digs obsidian in 2.7 s instead of 9.4, to keep the tests short. */
async function kit(world, items, efficiency = 5) {
    await world.gamemode('survival');
    if (efficiency) {
        await world.command(`/give @s diamond_pickaxe[enchantments={"minecraft:efficiency":${efficiency}}]`);
        await waitFor(() => world.count('diamond_pickaxe') === 1, 3000, 'the pickaxe to arrive');
    }
    for (const [item, count] of Object.entries(items)) await world.give(item, count);
}

/** Rock with a pool of lava in it, `deep` blocks deep. Its surface is at y=1, the shore is walked on at y=2. */
async function pool({ fill }, deep, x1 = 4, z1 = 4, x2 = 10, z2 = 10) {
    await fill(0, 0, 0, LAST, 1, LAST, 'stone');
    await fill(x1, 2 - deep, z1, x2, 1, z2, 'lava');
}

/** Keeps the lowest health from here on: what a full stomach heals by the end does not hide that the bot was hurt. */
function watchHealth(bot) {
    const seen = { lowest: bot.health };
    const look = () => { seen.lowest = Math.min(seen.lowest, bot.health); };
    bot.on('health', look);
    seen.check = () => { bot.off('health', look); assert.equal(seen.lowest, 20, `the bot was hurt, down to ${seen.lowest} health`); };
    return seen;
}

export const tests = [
    {
        name: 'an enchanted pickaxe digs, and as fast as its enchantment makes it (obsidian)',
        run: async (world) => {
            const { bot, at, fill, teleport } = world;
            await fill(4, 0, 2, 4, 0, 2, 'obsidian');
            await teleport(2, 0, 2);
            await kit(world, {});
            await bot.equip(bot.inventory.items()[0], 'hand');
            assert.deepEqual(bot.heldItem.enchants, [{ name: 'efficiency', lvl: 5 }]);
            const start = Date.now();
            await bot.dig(bot.blockAt(at(4, 0, 2)), true);
            await world.expectBlock(4, 0, 2, 'air');
            await sleep(1000); // a dig sent too soon is refused, and the block comes back
            assert.equal(world.block(4, 0, 2).name, 'air');
            assert.ok(Date.now() - start < 5000, `took ${Date.now() - start} ms`);
        }
    },
    {
        name: 'collectObsidian makes obsidian from a deep lava pool and keeps every drop',
        run: async (world) => {
            const { bot, count, teleport } = world;
            await pool(world, 2);
            await teleport(1, 2, 1);
            await kit(world, { water_bucket: 1, cobblestone: 8 });
            const health = watchHealth(bot);
            assert.equal(await skills.collectObsidian(bot, 10), true, bot.output);
            assert.ok(count('obsidian') >= 10, `${count('obsidian')} obsidian`);
            assert.equal(count('water_bucket'), 1, 'the water is back in the bucket');
            health.check();
        }
    },
    {
        name: 'collectObsidian with a plain diamond pickaxe digs three blocks in 45 seconds, the walk and the water included',
        run: async (world) => {
            const { bot, count, teleport } = world;
            await pool(world, 1);
            await teleport(3, 2, 7);
            await kit(world, { water_bucket: 1, cobblestone: 8, diamond_pickaxe: 1 }, 0);
            const start = Date.now();
            assert.equal(await skills.collectObsidian(bot, 3), true, bot.output);
            const seconds = (Date.now() - start) / 1000;
            assert.equal(count('obsidian'), 3);
            assert.ok(seconds < 45, `took ${seconds} s`);
        }
    },
    {
        name: 'collectObsidian takes ready-made obsidian that lies dry, and pours no water for it',
        run: async (world) => {
            const { bot, at, block, count, fill, teleport } = world;
            await pool(world, 1);
            await fill(4, 1, 4, 10, 1, 5, 'obsidian'); // over rock below, with lava beside the second row
            await teleport(1, 2, 1);
            await kit(world, { water_bucket: 1, cobblestone: 8 });
            assert.equal(await skills.collectObsidian(bot, 4), true, bot.output);
            assert.equal(count('obsidian'), 4);
            assert.equal(count('water_bucket'), 1);
            assert.equal(bot.poured_water ?? null, null, 'no water was poured');
            assert.equal(block(7, 1, 5).name, 'obsidian', 'what holds the lava back was left');
            assert.ok(bot.entity.position.distanceTo(at(7, 2, 4)) < 8);
        }
    },
    {
        name: 'collectObsidian takes the pillars of a ruined portal, and collectBlock hands obsidian on to it',
        run: async (world) => {
            const { bot, count, fill, teleport } = world;
            await fill(5, 1, 7, 5, 3, 7, 'obsidian'); // hangs a block over the floor
            await fill(8, 0, 7, 8, 2, 7, 'obsidian');
            await teleport(2, 0, 2);
            await kit(world, {});
            const health = watchHealth(bot);
            assert.equal(await skills.collectObsidian(bot, 4), true, bot.output);
            assert.equal(count('obsidian'), 4);
            bot.output = '';
            assert.equal(await skills.collectBlock(bot, 'obsidian', 2), true, bot.output);
            assert.match(bot.output, /Collected 2 obsidian, you have 6\./); // what collectObsidian says
            assert.equal(count('obsidian'), 6);
            health.check();
        }
    },
    {
        name: 'collectObsidian says what is missing',
        run: async (world) => {
            const { bot, teleport } = world;
            await pool(world, 1);
            await teleport(1, 2, 1);
            await world.gamemode('survival');
            assert.equal(await skills.collectObsidian(bot, 4), false);
            assert.match(bot.output, /need a diamond pickaxe/);
            await world.give('diamond_pickaxe', 1);
            assert.equal(await skills.collectObsidian(bot, 4), false);
            assert.match(bot.output, /water bucket/);
        }
    },
    {
        name: 'buildNetherPortal builds and lights a frame, and enterNetherPortal goes through it and back',
        run: async (world) => {
            const { bot, site, count, teleport } = world;
            await teleport(7, 0, 7);
            await kit(world, { obsidian: 10, flint_and_steel: 1, cobblestone: 8, iron_pickaxe: 1 }, 0);
            try {
                assert.equal(await skills.buildNetherPortal(bot), true, bot.output);
                assert.equal(count('obsidian'), 0);
                assert.equal(await skills.enterNetherPortal(bot), true, bot.output);
                assert.match(bot.game.dimension, /nether/);
                assert.match(bot.output, /overworld \(.*<-> the_nether \(/);
                assert.equal(bot.portals.at(-1).overworld.y, site.y + 1);
                assert.equal(await skills.enterNetherPortal(bot), true, bot.output);
                assert.match(bot.game.dimension, /overworld/);
            } finally {
                await world.command('/gamemode creative');
                await world.command(`/execute in minecraft:overworld run tp @s ${site.x + 7} ${site.y} ${site.z + 7}`);
                await sleep(3000);
            }
        }
    },
    {
        name: 'buildNetherPortal clears a place for the frame in a tunnel, away from lava',
        run: async (world) => {
            const { bot, at, fill, teleport } = world;
            await fill(0, 0, 0, SITE_SIZE - 1, 6, SITE_SIZE - 1, 'stone');
            await fill(2, 0, 7, 12, 1, 7, 'air');
            await fill(2, 0, 9, 7, 3, 10, 'lava');
            await teleport(5, 0, 7);
            await kit(world, { obsidian: 10, flint_and_steel: 1, cobblestone: 8 });
            const health = watchHealth(bot);
            assert.equal(await skills.buildNetherPortal(bot), true, bot.output);
            const gate = bot.findBlock({ matching: bot.registry.blocksByName.nether_portal.id, maxDistance: 16 });
            assert.ok(gate, 'a lit portal');
            assert.equal(bot.blockAt(at(5, 0, 9)).name, 'lava', 'the lava was let alone');
            health.check();
        }
    },
    {
        name: 'buildNetherPortal finishes a frame that is partly there',
        run: async (world) => {
            const { bot, fill, count, teleport } = world;
            await fill(5, 0, 5, 6, 0, 5, 'obsidian');
            await fill(4, 0, 5, 4, 0, 5, 'dirt');
            await fill(4, 1, 5, 4, 3, 5, 'obsidian');
            await teleport(6, 0, 8);
            await kit(world, { obsidian: 5, flint_and_steel: 1, cobblestone: 8 }, 0);
            assert.equal(await skills.buildNetherPortal(bot), true, bot.output);
            assert.equal(count('obsidian'), 0);
        }
    },
    {
        name: 'castNetherPortal makes a lit portal from a lava pool with buckets and no diamond pickaxe',
        run: async (world) => {
            const { bot, fill, count, teleport } = world;
            await fill(0, 0, 0, SITE_SIZE - 1, 0, SITE_SIZE - 1, 'stone');
            await fill(1, 0, 1, 4, 0, 4, 'lava');
            await teleport(7, 1, 4);
            await kit(world, { water_bucket: 1, bucket: 3, flint_and_steel: 1, cobblestone: 24 }, 0);
            const health = watchHealth(bot);
            assert.equal(await skills.castNetherPortal(bot), true, bot.output);
            assert.ok(bot.findBlock({ matching: bot.registry.blocksByName.nether_portal.id, maxDistance: 16 }), 'a lit portal');
            assert.equal(count('water_bucket'), 1);
            health.check();
            assert.equal(bot.poured_water, null);
        }
    },
    {
        name: 'castNetherPortal stops when interrupted, and called again finishes the frame it began',
        run: async (world) => {
            const { bot, fill, count, teleport } = world;
            await fill(0, 0, 0, SITE_SIZE - 1, 0, SITE_SIZE - 1, 'stone');
            await fill(1, 0, 1, 4, 0, 4, 'lava');
            await teleport(7, 1, 4);
            await kit(world, { water_bucket: 1, bucket: 3, flint_and_steel: 1, cobblestone: 24 }, 0);
            const health = watchHealth(bot);
            const obsidian = () => bot.findBlocks({ matching: bot.registry.blocksByName.obsidian.id, maxDistance: 16, count: 40 }).length;
            const running = skills.castNetherPortal(bot);
            await waitFor(() => bot.poured_water && obsidian() >= 2, 40000, 'the third block to be begun');
            bot.interrupt_code = true;
            await Promise.race([running, sleep(3000).then(() => { throw new Error('still running 3 s after the interrupt'); })]);
            bot.interrupt_code = false;
            assert.equal(await skills.castNetherPortal(bot), true, bot.output);
            assert.equal(obsidian(), 10, 'one frame and no second');
            assert.equal(count('water_bucket'), 1);
            health.check();
            // asked again beside it, it does not cast another
            assert.equal(await skills.buildNetherPortal(bot), true);
            assert.match(bot.output, /already stands/);
        }
    },
    {
        name: 'buildNetherPortal goes back to the frame it began when it was led away from it',
        run: async (world) => {
            const { bot, count, teleport } = world;
            await teleport(2, 0, 2);
            await kit(world, { obsidian: 10, flint_and_steel: 1, cobblestone: 8 }, 0);
            const running = skills.buildNetherPortal(bot);
            await waitFor(() => count('obsidian') <= 6, 20000, 'four blocks to stand');
            bot.interrupt_code = true;
            await running;
            await teleport(13, 0, 13);
            bot.interrupt_code = false;
            try {
                assert.equal(await skills.buildNetherPortal(bot), true, bot.output);
                assert.equal(count('obsidian'), 0);
            } finally {
                // it may stand over the edge of the platform, where the site is not cleared, and obsidian left there
                // would be taken for a frame begun by the next test
                await world.fill(-6, 0, -6, -2, 6, LAST, 'air');
                await world.fill(-6, 0, -6, LAST, 6, -2, 'air');
            }
        }
    },
    {
        name: 'collectObsidian stops when interrupted, and called again takes its water back and goes on',
        run: async (world) => {
            const { bot, count, teleport } = world;
            await pool(world, 2);
            await teleport(3, 2, 7);
            await kit(world, { water_bucket: 1, cobblestone: 8 });
            const health = watchHealth(bot);
            const running = skills.collectObsidian(bot, 4);
            await waitFor(() => bot.poured_water, 20000, 'the water to be poured');
            bot.interrupt_code = true;
            await Promise.race([running, sleep(3000).then(() => { throw new Error('still running 3 s after the interrupt'); })]);
            assert.equal(count('water_bucket'), 0, 'the water was left where it was');
            assert.match(bot.output, /water is still poured out at/);
            bot.interrupt_code = false;
            assert.equal(await skills.collectObsidian(bot, 4), true, bot.output);
            assert.equal(count('water_bucket'), 1);
            health.check();
        }
    },
];

export const agent_tests = [
    {
        name: 'the portal command casts one from a lava pool with the modes on',
        gamemode: 'survival',
        modes: ['self_preservation', 'unstuck', 'item_collecting', 'torch_placing', 'self_defense'],
        run: async (world) => {
            const { agent, command, fill } = world;
            await fill(0, 0, 0, LAST, 0, LAST, 'stone');
            await fill(1, 0, 1, 4, 0, 4, 'lava');
            await world.teleport(7, 1, 4, agent.name);
            for (const item of ['water_bucket', 'bucket 3', 'flint_and_steel', 'cobblestone 24']) await command(`/give ${agent.name} ${item}`);
            await waitFor(() => agent.inventory.cobblestone === 24, 5000, 'the kit to arrive');
            agent.command('!buildNetherPortal');
            await agent.expectOutput(/Cast and lit a Nether portal/, 80000);
        }
    },
    {
        name: 'the obsidian and portal commands work with the modes on, and both ends are noted',
        gamemode: 'survival',
        modes: ['self_preservation', 'unstuck', 'item_collecting', 'torch_placing'],
        run: async (world) => {
            const { agent, command, site } = world;
            await pool(world, 1, 6, 6, 12, 12);
            await world.teleport(3, 2, 3, agent.name);
            await command(`/give ${agent.name} diamond_pickaxe[enchantments={"minecraft:efficiency":5}]`);
            for (const item of ['water_bucket', 'cobblestone 16', 'flint_and_steel', 'obsidian 8']) await command(`/give ${agent.name} ${item}`);
            await waitFor(() => agent.inventory.obsidian === 8, 5000, 'the kit to arrive');
            try {
                agent.command('!collectObsidian(2)');
                await agent.expectOutput(/Collected 2 obsidian, you have 10/, 40000);
                agent.command('!buildNetherPortal');
                await agent.expectOutput(/Built and lit a Nether portal/, 40000);
                agent.command('!enterNetherPortal');
                await agent.expectOutput(/Went through the portal: overworld .* <-> the_nether/, 30000);
            } finally {
                await command(`/gamemode creative ${agent.name}`);
                await command(`/execute in minecraft:overworld run tp ${agent.name} ${site.x + 2} ${site.y + 2} ${site.z + 2}`);
                await sleep(2000);
            }
        }
    },
];
