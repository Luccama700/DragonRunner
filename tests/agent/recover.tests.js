// Tests of going back for the drops of a death, and of banking items. The bot really dies: its spawn point is set
// on the test site first, so that it wakes up there.

import assert from 'node:assert/strict';
import * as skills from '../../src/agent/library/skills.js';
import { secondsLeft, timePasses } from '../../src/agent/library/belongings.js';
import { sleep, waitFor } from './site.js';

/** Kills the bot where it stands and waits until it is up again at a site position. Returns the record of the death. */
async function dieAndWakeAt({ bot, at, command }, x, y, z) {
    const bed = at(x, y, z);
    await command('/gamerule keepInventory false');
    await command(`/spawnpoint @s ${bed.x} ${bed.y} ${bed.z}`);
    await sleep(1100); // two looks at the inventory
    bot.belongings.deaths = [];
    const up = new Promise(resolve => bot.once('spawn', resolve));
    await command('/kill @s');
    await up;
    await waitFor(() => bot.entity.position.distanceTo(bed) < 4, 5000, 'the bot to wake up on the site');
    await sleep(1800);
    assert.equal(bot.belongings.deaths.length, 1, 'the death is on record');
    return bot.belongings.deaths[0];
}

export const tests = [
    {
        name: 'belongings: recoverItems fetches everything a death dropped and puts the armour on',
        run: async (site) => {
            const { bot, teleport, gamemode, give, count, fill } = site;
            await gamemode('survival');
            // a wall across the site with one gap at the far side: round it, not through it
            await fill(7, 0, 0, 7, 3, 12, 'obsidian');
            // drops fly up to five blocks: a rim keeps them on the platform
            await fill(8, 0, 0, 15, 2, 0, 'glass');
            await fill(15, 0, 0, 15, 2, 15, 'glass');
            await teleport(11, 0, 4);
            for (const item of ['iron_chestplate', 'iron_helmet', 'iron_boots', 'iron_leggings', 'shield', 'diamond_sword']) await give(item);
            await give('blaze_rod', 7);
            await give('cobblestone', 20);
            const death = await dieAndWakeAt(site, 1, 0, 2);
            assert.equal(death.items.blaze_rod, 7);
            assert.equal(count('blaze_rod'), 0);
            assert.equal(await skills.recoverItems(bot), true, bot.output);
            assert.equal(count('blaze_rod'), 7, bot.output);
            assert.equal(count('cobblestone'), 20, bot.output);
            assert.equal(bot.inventory.slots[6]?.name, 'iron_chestplate', 'wears the chestplate');
            assert.equal(bot.inventory.slots[8]?.name, 'iron_boots', 'wears the boots');
            assert.equal(bot.inventory.slots[45]?.name, 'shield', 'holds the shield');
            assert.equal(bot.belongings.deaths.length, 0, 'the record is closed');
        }
    },
    {
        name: 'belongings: recoverItems dives for drops under a roof of stone and comes up alive',
        run: async (site) => {
            const { bot, teleport, gamemode, give, count, fill } = site;
            await gamemode('survival');
            // a tank four deep: open at one end, roofed over the rest, and the bot dies under the roof
            await fill(4, 0, 4, 12, 4, 10, 'stone');
            await fill(5, 0, 5, 11, 3, 9, 'water');
            await fill(5, 4, 5, 6, 4, 9, 'air');
            await fill(3, 0, 5, 3, 3, 5, 'stone');
            await fill(2, 0, 5, 2, 2, 5, 'stone');
            await fill(1, 0, 5, 1, 1, 5, 'stone');
            await fill(0, 0, 5, 0, 0, 5, 'stone');
            await teleport(10, 2, 7);
            await give('diamond', 5);
            await give('obsidian', 11);
            await dieAndWakeAt(site, 1, 0, 2);
            assert.equal(await skills.recoverItems(bot), true, bot.output);
            assert.equal(count('diamond'), 5, bot.output);
            assert.equal(count('obsidian'), 11, bot.output);
            assert.ok(bot.health > 10, `health ${bot.health}`);
        }
    },
    {
        name: 'belongings: recoverItems walls itself in when it is badly hurt',
        run: async (site) => {
            const { bot, teleport, gamemode, give, count, command } = site;
            await gamemode('survival');
            await teleport(8, 0, 8);
            await give('blaze_rod', 7);
            await give('dirt', 32);
            await give('cooked_beef', 8);
            await dieAndWakeAt(site, 2, 0, 2);
            await command('/damage @s 15');
            await waitFor(() => bot.health < 7, 3000, 'the damage');
            const hurt = bot.health;
            assert.equal(await skills.recoverItems(bot, true), true, bot.output);
            assert.equal(count('blaze_rod'), 7, bot.output);
            assert.match(bot.output, /Walled in/);
            assert.ok(bot.health > hurt, `health ${hurt} before, ${bot.health} after`);
        }
    },
    {
        name: 'belongings: dropped items age on the server as the record says, and not while the bot is far away',
        run: async (site) => {
            const { bot, teleport, gamemode, give, command, at } = site;
            await gamemode('survival');
            await teleport(8, 0, 8);
            await give('diamond', 3);
            const death = await dieAndWakeAt(site, 2, 0, 2);
            await command('/gamemode spectator');
            const home = at(2, 1, 2);
            const start = bot.time.age;
            await command(`/tp @s ${home.x + 600} ${home.y} ${home.z}`);
            await waitFor(() => bot.entity.position.x > home.x + 500, 5000, 'being far away');
            await sleep(25000);
            // above the world's spawn it goes on all the same: run with --at 150,150 too, where it does not
            const ticked = timePasses(bot, death);
            const away = bot.time.age - start;
            await command(`/tp @s ${home.x} ${home.y} ${home.z}`);
            await waitFor(() => bot.entity.position.x < home.x + 5, 5000, 'being back');
            await sleep(3000);
            const reply = await skills.runCommand(bot, `/data get entity @e[type=item,limit=1,sort=nearest] Age`);
            const age = Number(/(-?\d+)s?\s*$/.exec(reply)?.[1]);
            console.log(`        away ${away} ticks, time ${ticked ? 'passing (world spawn)' : 'standing still'} there. The item's age on the server: ${age}, on record: ${death.aged}, left ${Math.round(secondsLeft(death))} s`);
            assert.ok(away > 400, `away for ${away} ticks`);
            if (!ticked) assert.ok(age < away, 'it got no older while the bot was away');
            assert.ok(Math.abs(age - death.aged) < 100, `the server says ${age} (${reply}), the record ${death.aged}`);
            await command('/gamemode survival');
        }
    },
    {
        name: 'belongings: bankItems makes a chest, puts the treasure in and remembers it',
        run: async (site) => {
            const { bot, teleport, gamemode, give, count } = site;
            await gamemode('survival');
            await teleport(5, 0, 5);
            await give('oak_planks', 8);
            await give('crafting_table');
            await give('blaze_rod', 7);
            await give('ender_pearl', 6);
            await give('iron_pickaxe');
            bot.belongings.chests = [];
            assert.equal(await skills.bankItems(bot), true, bot.output);
            assert.equal(count('blaze_rod'), 0);
            assert.equal(count('ender_pearl'), 0);
            assert.equal(count('iron_pickaxe'), 1, 'keeps its tools');
            const [chest] = skills.knownChests(bot);
            assert.deepEqual(chest.items, { blaze_rod: 7, ender_pearl: 6 });
            // the second time it goes to that chest, from the other side of the site
            await give('diamond', 4);
            await teleport(13, 0, 13);
            assert.equal(await skills.bankItems(bot), true, bot.output);
            assert.deepEqual(skills.knownChests(bot).map(known => known.items), [{ blaze_rod: 7, ender_pearl: 6, diamond: 4 }]);
            assert.equal(await skills.takeFromChest(bot, 'blaze_rod', 2), true, bot.output);
            assert.equal(skills.knownChests(bot)[0].items.blaze_rod, 5);
        }
    },
    {
        name: 'belongings: the way back goes down the long stair it had come by, not over the edge',
        run: async (site) => {
            const { bot, teleport, gamemode, give, count, fill, command, at } = site;
            // a stair of 24 steps down to the east, and at its foot a way back west, to a room right under the site
            const build = async (block) => {
                for (let i = 0; i < 24; i++) await fill(16 + i, -2 - i, 6, 16 + i, -2 - i, 8, block);
                await fill(12, -26, 3, 43, -26, 11, block);
                await fill(2, -26, 2, 11, -26, 12, block);
                for (const [x1, z1, x2, z2] of [[2, 2, 11, 2], [2, 12, 11, 12], [2, 2, 2, 12]]) await fill(x1, -25, z1, x2, -24, z2, block);
            };
            await build('smooth_stone');
            try {
                await gamemode('survival');
                await teleport(3, 0, 7);
                bot.belongings.trail = [];
                for (const [x, y, z] of [[14, 0, 7], [41, -25, 7], [36, -25, 4], [7, -25, 7]]) {
                    const p = at(x, y, z);
                    await skills.goToPosition(bot, p.x, p.y, p.z, 1);
                }
                assert.ok(bot.entity.position.distanceTo(at(7, -25, 7)) < 4, `walked down there: ${bot.output}`);
                await give('blaze_rod', 7);
                bot.output = '';
                await dieAndWakeAt(site, 3, 0, 7);
                assert.equal(await skills.recoverItems(bot), true, bot.output);
                assert.equal(count('blaze_rod'), 7, bot.output);
                assert.equal(bot.health, 20, 'unhurt');
            } finally {
                await command('/gamemode creative');
                await build('air');
            }
        }
    },
    {
        name: 'belongings: recoverItems with a full bag makes room, takes the hard things first and leaves the blocks',
        run: async (site) => {
            const { bot, teleport, gamemode, give, count, fill } = site;
            await gamemode('survival');
            for (const [x1, z1, x2, z2] of [[6, 0, 14, 0], [6, 14, 14, 14], [14, 0, 14, 14]]) await fill(x1, 0, z1, x2, 2, z2, 'glass'); // drops fly up to five blocks: a rim keeps them on the platform
            await teleport(10, 0, 7);
            for (const item of ['diamond_pickaxe', 'iron_chestplate', 'diamond_sword']) await give(item);
            await give('blaze_rod', 6);
            for (let i = 0; i < 6; i++) await give('netherrack', 64);
            await dieAndWakeAt(site, 1, 0, 2);
            for (const junk of ['dirt', 'granite', 'andesite', 'diorite', 'gravel', 'sand', 'basalt', 'tuff', 'calcite']) await give(junk, 256);
            assert.equal(bot.inventory.emptySlotCount(), 0, 'the bag is full');
            assert.equal(await skills.recoverItems(bot, true), true, bot.output);
            for (const item of ['blaze_rod', 'diamond_pickaxe', 'diamond_sword']) assert.ok(count(item) > 0, `${item} is back. ${bot.output}`);
            assert.equal(count('blaze_rod'), 6, bot.output);
            assert.ok(bot.inventory.slots[6]?.name === 'iron_chestplate' || count('iron_chestplate') === 1, bot.output);
            assert.ok(count('netherrack') <= 128, `it left the blocks lying, but for a stack or two: ${count('netherrack')}`);
        }
    },
    {
        name: 'belongings: what was picked up on the way is not said to be missing',
        run: async (site) => {
            const { bot, teleport, gamemode, give, count, at } = site;
            await gamemode('survival');
            await teleport(8, 0, 6);
            await give('blaze_rod', 7);
            await give('diamond', 2);
            const death = await dieAndWakeAt(site, 2, 0, 2);
            const place = at(8, 0, 6);
            await skills.goToPosition(bot, place.x, place.y, place.z, 1);
            await skills.pickupNearbyItems(bot);
            assert.deepEqual([count('blaze_rod'), count('diamond')], [7, 2], bot.output);
            assert.ok(!death.items.blaze_rod, 'the rods are struck off');
            bot.output = '';
            await skills.recoverItems(bot, true);
            assert.doesNotMatch(bot.output, /missing|Found none|Going back/i);
        }
    },
    {
        name: 'belongings: recoverItems leaves what is not its own, and stops when it has everything',
        run: async (site) => {
            const { bot, teleport, gamemode, give, count, command, at } = site;
            await gamemode('survival');
            await teleport(6, 0, 6);
            await give('blaze_rod', 7);
            await dieAndWakeAt(site, 2, 0, 2);
            const far = at(14, 0, 14);
            await command(`/summon item ${far.x + 0.5} ${far.y} ${far.z + 0.5} {Item:{id:"minecraft:rotten_flesh",count:3}}`);
            await sleep(500);
            assert.equal(await skills.recoverItems(bot), true, bot.output);
            assert.equal(count('blaze_rod'), 7, bot.output);
            assert.equal(count('rotten_flesh'), 0, 'went after a thing it never owned');
        }
    },
    {
        name: 'belongings: recoverItems fetches two heaps from one place and strikes both off',
        run: async (site) => {
            const { bot, teleport, gamemode, give, count } = site;
            await gamemode('survival');
            await teleport(6, 0, 6);
            await give('blaze_rod', 7);
            const first = await dieAndWakeAt(site, 2, 0, 2);
            await teleport(9, 0, 7);
            await give('diamond', 3);
            await give('blaze_rod', 2);
            await dieAndWakeAt(site, 2, 0, 2);
            bot.belongings.deaths.unshift(first);
            assert.equal(await skills.recoverItems(bot), true, bot.output);
            assert.equal(count('blaze_rod'), 9, bot.output);
            assert.equal(count('diamond'), 3, bot.output);
            assert.equal(bot.belongings.deaths.length, 0, 'nothing is said to lie there any more');
        }
    },
    {
        name: 'belongings: recoverItems that is interrupted remembers only what still lies there',
        run: async (site) => {
            const { bot, teleport, gamemode, give, count, command, at } = site;
            await gamemode('survival');
            await teleport(5, 0, 5);
            await give('blaze_rod', 7);
            const death = await dieAndWakeAt(site, 2, 0, 2);
            // some of it flew off to the far corner
            death.items.diamond = 3;
            const far = at(14, 0, 14);
            await command(`/summon item ${far.x + 0.5} ${far.y} ${far.z + 0.5} {Item:{id:"minecraft:diamond",count:3}}`);
            const going = skills.recoverItems(bot, true);
            await waitFor(() => count('blaze_rod') === 7, 20000, 'the rods to be picked up');
            await sleep(700); // on its way to the next
            bot.interrupt_code = true;
            bot.pathfinder.setGoal(null);
            await going;
            assert.equal(count('diamond'), 0, 'it was interrupted in time');
            assert.deepEqual(death.items, { diamond: 3 });
            bot.interrupt_code = false;
            assert.equal(await skills.recoverItems(bot, true), true, bot.output);
            assert.equal(count('diamond'), 3, bot.output);
        }
    },
    {
        name: 'belongings: recoverItems turns back for air when the way under water is longer than it looks',
        run: async (site) => {
            const { bot, teleport, gamemode, give, fill } = site;
            await gamemode('survival');
            // two channels side by side, joined at the far end only: from the way in it is 2 blocks to the drops
            // through the wall, and 24 by swimming
            await fill(2, 0, 3, 14, 2, 9, 'obsidian');
            await fill(3, 0, 5, 13, 1, 5, 'water');
            await fill(3, 0, 7, 13, 1, 7, 'water');
            await fill(13, 0, 5, 13, 1, 7, 'water');
            await fill(3, 2, 5, 3, 2, 5, 'water');
            await fill(1, 0, 5, 1, 1, 5, 'obsidian');
            await fill(0, 0, 5, 0, 0, 5, 'obsidian');
            await teleport(3, 0, 7);
            await give('blaze_rod', 7);
            await dieAndWakeAt(site, 1, 0, 2);
            let lowest = 20, air = 20;
            const watch = setInterval(() => { lowest = Math.min(lowest, bot.health); air = Math.min(air, bot.oxygenLevel ?? 20); }, 50);
            try { await skills.recoverItems(bot, true); } finally { clearInterval(watch); }
            console.log(`        lowest health ${lowest}, least air ${air}`);
            assert.equal(lowest, 20, `it ran out of air: ${bot.output}`);
        }
    },
    {
        name: 'belongings: bankItems goes on to a chest of its own when the known one is full',
        run: async (site) => {
            const { bot, teleport, gamemode, give, count, command, at, fill } = site;
            await gamemode('survival');
            await teleport(5, 0, 5);
            await fill(8, 0, 5, 8, 0, 5, 'chest');
            const full = at(8, 0, 5);
            for (let i = 0; i < 27; i++) bot.chat(`/item replace block ${full.x} ${full.y} ${full.z} container.${i} with dirt 64`);
            await sleep(1000);
            bot.belongings.chests = [];
            await skills.viewChest(bot);
            assert.deepEqual(skills.knownChests(bot).map(known => known.items), [{ dirt: 27 * 64 }]);
            await give('blaze_rod', 7);
            bot.output = '';
            assert.equal(await skills.bankItems(bot), false, 'nothing to make a chest of');
            assert.doesNotMatch(bot.output, /Banked/, 'claims nothing it did not do');
            assert.match(bot.output, /still carry 7 blaze_rod/);
            await give('oak_planks', 8);
            await give('crafting_table');
            assert.equal(await skills.bankItems(bot), true, bot.output);
            assert.equal(count('blaze_rod'), 0);
            assert.ok(skills.knownChests(bot).some(known => known.items.blaze_rod === 7), bot.output);
        }
    },
];

export const agent_tests = [
    {
        name: 'belongings: an agent with its reflexes on gets its things back from between two husks, and lives',
        gamemode: 'survival',
        run: async ({ bot, agent, command, teleport, at, fill, readLog }) => {
            const bed = at(1, 0, 1);
            // a rim, so that a blow throws nobody off the platform
            for (const [x1, z1, x2, z2] of [[-1, -1, 15, -1], [-1, 15, 15, 15], [-1, -1, -1, 15], [15, -1, 15, 15]]) await fill(x1, 0, z1, x2, 2, z2, 'glass');
            await command('/gamerule keepInventory false');
            await command(`/spawnpoint ${agent.name} ${bed.x} ${bed.y} ${bed.z}`);
            await teleport(9, 0, 9, agent.name);
            for (const item of ['blaze_rod 7', 'iron_chestplate', 'iron_leggings', 'iron_helmet', 'iron_boots', 'iron_sword', 'cooked_beef 8']) await command(`/give ${agent.name} ${item}`);
            await waitFor(() => agent.inventory.cooked_beef === 8, 5000, 'the items to arrive');
            await sleep(1100);
            await command(`/kill ${agent.name}`);
            await waitFor(() => !agent.inventory.blaze_rod && agent.state?.gameplay?.health > 0, 10000, 'the agent to be up again with nothing');
            // the modes come on after this: for three seconds the /kill is to self_preservation a blow that nearly killed
            // it, and it runs from that, through the rim and off the platform
            await sleep(4000);
            for (const [x, z] of [[11, 9], [9, 12]]) await command(`/summon husk ${at(x, 0, z).x + 0.5} ${at(x, 0, z).y} ${at(x, 0, z).z + 0.5}`);
            for (const mode of ['self_preservation', 'self_defense']) agent.command(`!setMode("${mode}", true)`);
            const husks = () => Object.values(bot.entities).filter(e => e.name === 'husk' && e.position.distanceTo(bed) < 25);
            await waitFor(() => husks().length === 2, 5000, 'both husks');
            // given again when a reflex ends it, as the model is told to
            let given = 0;
            const deaths = () => (readLog().match(/Agent died:/g) ?? []).length;
            const start = Date.now();
            let lowest = 20, nearest = Infinity;
            const watch = setInterval(() => {
                lowest = Math.min(lowest, agent.state?.gameplay?.health ?? 20);
                const body = bot.players[agent.name]?.entity;
                if (body) nearest = Math.min(nearest, ...husks().map(husk => husk.position.distanceTo(body.position)));
            }, 100);
            while (Date.now() - start < 70000 && !((agent.inventory.blaze_rod ?? 0) === 7 && agent.inventory.iron_sword) && deaths() < 2) {
                if (agent.state?.action?.isIdle) { agent.command('!recoverItems(true)'); given++; }
                await sleep(1500);
            }
            clearInterval(watch);
            for (const mode of ['self_preservation', 'self_defense']) agent.command(`!setMode("${mode}", false)`);
            console.log(`        given ${given} times, ${Math.round((Date.now() - start) / 1000)} s, lowest health ${lowest}, a husk as near as ${nearest.toFixed(1)}, deaths ${deaths()}`);
            assert.equal(agent.inventory.blaze_rod, 7, `rods. It said: ${agent.outputs.map(o => o.substring(0, 200)).join(' | ')}`);
            assert.ok(agent.inventory.iron_sword, 'the sword');
            assert.ok(nearest < 4, 'the husks had no part in it');
            assert.ok(agent.state.gameplay.position.y > bed.y - 2, 'it is still on the platform');
            assert.ok(deaths() < 2, 'it died again on the way back');
        }
    },
    {
        name: 'belongings: an agent that died is told what lies where, and fetches it with one command',
        gamemode: 'survival',
        run: async ({ agent, command, teleport, at }) => {
            const bed = at(1, 0, 1);
            await command('/gamerule keepInventory false');
            await command(`/spawnpoint ${agent.name} ${bed.x} ${bed.y} ${bed.z}`);
            await teleport(8, 0, 8, agent.name);
            await command(`/give ${agent.name} blaze_rod 7`);
            await command(`/give ${agent.name} iron_chestplate`);
            await waitFor(() => agent.inventory.blaze_rod === 7, 5000, 'the items to arrive');
            await sleep(1100);
            await command(`/kill ${agent.name}`);
            await waitFor(() => !agent.inventory.blaze_rod && agent.state?.gameplay?.health > 0, 10000, 'the agent to be up again with nothing');
            agent.command('!stats');
            await agent.expectOutput(/Dropped when you died at .*7 blaze_rod.*They vanish in 4:.*recoverItems/, 10000);
            agent.command('!recoverItems');
            await agent.expectOutput(/Recovered 7 blaze_rod, 1 iron_chestplate/, 40000);
            agent.outputs.length = 0;
            agent.command('!belongings');
            // an earlier run in this world may have left a record of another place
            const there = at(8, 0, 8);
            const said = await agent.expectOutput(/BELONGINGS/, 10000);
            assert.ok(!said.includes(`died at (${there.x}, ${there.y}, ${there.z})`), `struck off when it was fetched: ${said}`);
        }
    },
];
