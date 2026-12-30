// Tests of basic bot abilities. Each gets an empty site and uses coordinates relative to its corner,
// where y=0 is the first layer of air above the ground.

import assert from 'node:assert/strict';
import * as skills from '../../src/agent/library/skills.js';
import * as world from '../../src/agent/library/world.js';
import pf from 'mineflayer-pathfinder';
import { SITE_SIZE, Vec3, sleep, waitFor } from './site.js';
import { watchFurnaces, furnacesAtWork, setFurnace } from '../../src/agent/library/smelting.js';

/**
 * Interrupts a running skill the way the agent does, again every 300 ms like ActionManager.stop,
 * and checks that the skill returns well before the agent would kill itself for it (10 seconds).
 */
async function expectStopsWhenInterrupted(bot, running, within = 3000) {
    let finished = false;
    running.then(() => { finished = true; }, () => { finished = true; });
    const listeners_before = bot.listenerCount('collectBlock_finished');
    const start = Date.now();
    while (!finished && Date.now() - start < within) {
        bot.interrupt_code = true;
        bot.stopDigging();
        bot.collectBlock.cancelTask();
        bot.pathfinder.stop();
        await sleep(300);
    }
    assert.ok(finished, `still running ${within} ms after the interrupt. Output: ${bot.output}`);
    await sleep(100);
    assert.ok(bot.listenerCount('collectBlock_finished') <= listeners_before,
        `${bot.listenerCount('collectBlock_finished')} collectBlock_finished listeners left behind`);
}

export const tests = [
    {
        name: 'runCommand returns the error for a bad command',
        run: async ({ bot }) => {
            const reply = await skills.runCommand(bot, '/setblock here there nowhere stone');
            assert.notEqual(reply, '', 'expected an error message from the server');
        }
    },
    {
        name: 'runCommand changes the world',
        run: async ({ bot, at, expectBlock }) => {
            const pos = at(1, 0, 1);
            await skills.runCommand(bot, `setblock ${pos.x} ${pos.y} ${pos.z} gold_block`);
            await expectBlock(1, 0, 1, 'gold_block');
        }
    },
    {
        name: 'placeBlock with cheats places a block',
        run: async ({ bot, at, expectBlock }) => {
            bot.modes.setOn('cheat', true);
            const pos = at(2, 0, 2);
            assert.equal(await skills.placeBlock(bot, 'stone', pos.x, pos.y, pos.z), true);
            await expectBlock(2, 0, 2, 'stone');
        }
    },
    {
        name: 'placeBlock with cheats keeps a given block state',
        run: async ({ bot, at, expectBlock }) => {
            bot.modes.setOn('cheat', true);
            const pos = at(2, 0, 2);
            await skills.placeBlock(bot, 'oak_stairs[facing=north,half=top]', pos.x, pos.y, pos.z);
            const stairs = await expectBlock(2, 0, 2, 'oak_stairs');
            assert.equal(stairs.getProperties().facing, 'north');
            assert.equal(stairs.getProperties().half, 'top');
        }
    },
    {
        name: 'placeBlock with cheats places both halves of doors and beds',
        run: async ({ bot, at, expectBlock }) => {
            bot.modes.setOn('cheat', true);
            const door = at(1, 0, 4);
            await skills.placeBlock(bot, 'oak_door', door.x, door.y, door.z);
            await expectBlock(1, 0, 4, 'oak_door');
            const upper = await expectBlock(1, 1, 4, 'oak_door');
            assert.equal(upper.getProperties().half, 'upper');

            const bed = at(4, 0, 4);
            await skills.placeBlock(bot, 'red_bed[facing=east]', bed.x, bed.y, bed.z);
            await expectBlock(4, 0, 4, 'red_bed');
            const head = await expectBlock(5, 0, 4, 'red_bed');
            assert.equal(head.getProperties().part, 'head');
        }
    },
    {
        name: 'placeBlock by hand places a block within reach',
        run: async ({ bot, at, teleport, expectBlock }) => {
            await teleport(1, 0, 1);
            const pos = at(3, 0, 1);
            assert.equal(await skills.placeBlock(bot, 'oak_planks', pos.x, pos.y, pos.z), true, bot.output);
            await expectBlock(3, 0, 1, 'oak_planks');
        }
    },
    {
        name: 'pickupNearbyItems by hand picks up what lies around, one after another',
        run: async ({ bot, at, command, gamemode, count }) => {
            await gamemode('survival');
            for (const [x, z] of [[5, 2], [8, 5], [5, 7]]) {
                const p = at(x, 0, z);
                await command(`/summon item ${p.x} ${p.y} ${p.z} {Item:{id:"minecraft:emerald",count:1},Motion:[0.0,0.0,0.0]}`);
            }
            await sleep(700);
            await skills.pickupNearbyItems(bot);
            assert.equal(count('emerald'), 3, bot.output);
        }
    },
    {
        name: 'smelting in a sealed cell puts the furnace in the wall, and leaves no hole',
        run: async ({ bot, at, fill, teleport, gamemode, give, block, count }) => {
            await fill(5, 0, 5, 9, 4, 9, 'cobblestone');
            await fill(7, 1, 7, 7, 2, 7, 'air');
            await teleport(7, 1, 7);
            await gamemode('survival');
            for (const [item, n] of [['stone_pickaxe', 1], ['furnace', 1], ['raw_iron', 1], ['coal', 1]]) await give(item, n);
            assert.equal(skills.isSheltered(bot), true);
            assert.equal(await skills.startSmelting(bot, 'raw_iron', 1), true, bot.output);
            await sleep(300);
            assert.equal(skills.isSheltered(bot), true, `the cell is open: ${bot.output}`);
            const [job] = furnacesAtWork(bot);
            assert.equal(bot.blockAt(at(0, 0, 0).offset(job.x - at(0, 0, 0).x, job.y - at(0, 0, 0).y, job.z - at(0, 0, 0).z)).name, 'furnace');
            await sleep(10000);
            assert.equal(await skills.collectSmelted(bot), true, bot.output);
            assert.equal(count('iron_ingot'), 1);
            assert.equal(skills.isSheltered(bot), true, 'the furnace stays in the wall');
            assert.equal(block(7, 1, 7).name, 'air');
        }
    },
    {
        name: 'smelting beside a crafting table puts the furnace down, and does not open the table',
        run: async ({ bot, fill, teleport, gamemode, give }) => {
            await fill(9, 0, 7, 9, 0, 7, 'crafting_table');
            await fill(10, 0, 7, 10, 1, 7, 'stone');
            await teleport(7, 0, 7);
            await gamemode('survival');
            await give('furnace', 1);
            const start = Date.now();
            const set = await setFurnace(bot);
            assert.equal(set?.block.name, 'furnace', bot.output);
            assert.equal(bot.currentWindow, null);
            assert.ok(Date.now() - start < 3000, `it took ${Date.now() - start} ms`);
        }
    },
    {
        name: 'smelting on top of a pillar, with no floor within reach, still finds a place for the furnace',
        run: async ({ bot, fill, teleport, gamemode, give }) => {
            await fill(7, 0, 7, 7, 3, 7, 'cobblestone');
            await teleport(7, 4, 7);
            await gamemode('survival');
            await give('furnace', 1);
            // from four up no path leads down: it says so, and does not throw
            if (!await setFurnace(bot)) assert.match(bot.output, /Could not place the furnace/);
            await fill(7, 2, 7, 7, 3, 7, 'air');
            await teleport(7, 2, 7);
            await gamemode('survival');
            await give('furnace', 1);
            const set = await setFurnace(bot);
            assert.equal(set?.block.name, 'furnace', bot.output);
        }
    },
    {
        name: 'smelting with a full inventory leaves the ingots in the furnace until there is room',
        run: async ({ bot, fill, teleport, gamemode, give, command, count }) => {
            await fill(9, 0, 7, 9, 0, 7, 'furnace');
            await teleport(7, 0, 7);
            await gamemode('survival');
            await give('raw_iron', 2);
            await give('coal', 1);
            assert.equal(await skills.startSmelting(bot, 'raw_iron', 2), true, bot.output);
            await command('/give @s wooden_sword 36');
            await waitFor(() => bot.inventory.emptySlotCount() === 0, 3000, 'a full inventory');
            await sleep(20000);
            bot.output = '';
            assert.equal(await skills.collectSmelted(bot), false);
            assert.match(bot.output, /no room in your inventory for 2 iron_ingot/);
            assert.ok(!bot.nearestEntity(e => e.name === 'item' && /iron/.test(e.getDroppedItem?.()?.name ?? '')), 'the ingots lie on the ground');
            await command('/clear @s wooden_sword');
            await waitFor(() => bot.inventory.emptySlotCount() > 0, 3000, 'room');
            assert.equal(await skills.collectSmelted(bot), true, bot.output);
            assert.equal(count('iron_ingot'), 2);
        }
    },
    {
        name: 'smelting in a blast furnace and a smoker takes half the time',
        run: async ({ bot, fill, teleport, gamemode, give, block, count }) => {
            await fill(9, 0, 7, 9, 0, 7, 'blast_furnace');
            await fill(5, 0, 7, 5, 0, 7, 'smoker');
            await teleport(7, 0, 7);
            await gamemode('survival');
            await give('raw_iron', 2);
            await give('beef', 2);
            await give('oak_planks', 4);
            const listening = bot._client.listenerCount('craft_progress_bar');
            assert.equal(await skills.startSmelting(bot, 'raw_iron', 2), true, bot.output);
            assert.equal(await skills.startSmelting(bot, 'beef', 2), true, bot.output);
            assert.equal(bot._client.listenerCount('craft_progress_bar'), listening, 'something still listens to a closed furnace');
            assert.equal(count('oak_planks'), 0, 'two planks for two items, as in a plain furnace');
            assert.equal(block(9, 0, 7).getProperties().lit, true);
            await sleep(11500);
            const start = Date.now();
            assert.equal(await skills.collectSmelted(bot), true, bot.output);
            assert.ok(Date.now() - start < 6000, `it stood there for ${Date.now() - start} ms`);
            assert.equal(count('iron_ingot'), 2, bot.output);
            assert.equal(count('cooked_beef'), 2, bot.output);
        }
    },
    {
        name: 'smelting stands still while the bot is far away, goes on when it is back, and a furnace that is gone is told of',
        run: async ({ bot, at, fill, teleport, give, command }) => {
            const told = [];
            watchFurnaces(bot, { tell: (message) => { told.push(message); return true; } });
            try {
                await fill(9, 0, 7, 9, 0, 7, 'furnace');
                await fill(5, 0, 7, 5, 0, 7, 'furnace');
                await teleport(7, 0, 7);
                await command('/clear');
                await give('raw_iron', 3);
                await give('coal', 2);
                assert.equal(await skills.startSmelting(bot, 'raw_iron', 2, 1, bot.blockAt(at(9, 0, 7))), true, bot.output);
                assert.equal(await skills.startSmelting(bot, 'raw_iron', 1, 1, bot.blockAt(at(5, 0, 7))), true, bot.output);
                await fill(5, 0, 7, 5, 0, 7, 'air');
                await waitFor(() => /no longer there/.test(told.join('\n')), 9000, 'word of the furnace that is gone');
                const away = at(7, 0, 7);
                await command(`/tp @s ${away.x + 400} ${away.y + 20} ${away.z}`);
                await waitFor(() => /too far from the furnace/.test(told.join('\n')), 12000, 'word of the furnace that stands still');
                await sleep(6000);
                const [{ ticks }] = furnacesAtWork(bot);
                await teleport(7, 0, 7);
                assert.ok(ticks > 100, `${ticks} ticks left`);
                await waitFor(() => /2 iron_ingot done/.test(told.join('\n')), ticks * 50 + 8000, 'word that it is done');
                assert.notEqual(bot.blockAt(at(9, 0, 7)).getProperties().lit === true && furnacesAtWork(bot)[0].ticks > 0, true);
                const start = Date.now();
                assert.equal(await skills.collectSmelted(bot), true, bot.output);
                assert.ok(Date.now() - start < 6000, `told ${Date.now() - start} ms too early`);
                assert.match(bot.output, /Collected 2 iron_ingot/);
            } finally {
                watchFurnaces(bot).tell = null;
            }
        }
    },
    {
        name: 'placeBlock by hand walks to a block that is out of reach',
        run: async ({ bot, at, teleport, expectBlock }) => {
            await teleport(0, 0, 0);
            const far = SITE_SIZE - 1;
            const pos = at(far, 0, far);
            assert.equal(await skills.placeBlock(bot, 'oak_planks', pos.x, pos.y, pos.z), true, bot.output);
            await expectBlock(far, 0, far, 'oak_planks');
        }
    },
    {
        name: 'placeBlock by hand reaches a block overhead',
        run: async ({ bot, at, command, teleport, expectBlock }) => {
            const base = at(4, 0, 4);
            await command(`/fill ${base.x} ${base.y} ${base.z} ${base.x} ${base.y + 3} ${base.z} stone`);
            await expectBlock(4, 3, 4, 'stone');
            await teleport(2, 0, 4);
            assert.equal(await skills.placeBlock(bot, 'oak_planks', base.x, base.y + 4, base.z), true, bot.output);
            await expectBlock(4, 4, 4, 'oak_planks');
        }
    },
    {
        name: 'breakBlockAt by hand removes a block',
        run: async ({ bot, at, command, teleport, expectBlock }) => {
            const pos = at(3, 0, 3);
            await command(`/setblock ${pos.x} ${pos.y} ${pos.z} oak_planks`);
            await expectBlock(3, 0, 3, 'oak_planks');
            await teleport(1, 0, 3);
            assert.equal(await skills.breakBlockAt(bot, pos.x, pos.y, pos.z), true, bot.output);
            await expectBlock(3, 0, 3, 'air');
        }
    },
    {
        name: 'fillBlocks with cheats fills a box and reports a bad block type',
        run: async ({ bot, at, block, expectBlock }) => {
            bot.modes.setOn('cheat', true);
            const a = at(1, 0, 1);
            const b = at(3, 1, 3);
            assert.equal(await skills.fillBlocks(bot, 'glass', a.x, a.y, a.z, b.x, b.y, b.z), true, bot.output);
            await expectBlock(1, 0, 1, 'glass');
            await expectBlock(3, 1, 3, 'glass');
            assert.equal(block(4, 0, 1).name, 'air');
            assert.equal(await skills.fillBlocks(bot, 'not_a_block', a.x, a.y, a.z, b.x, b.y, b.z), false);
        }
    },
    {
        name: 'fillBlocks by hand fills a small box',
        run: async ({ bot, at, teleport, expectBlock }) => {
            await teleport(1, 0, 1);
            const a = at(3, 0, 1);
            const b = at(4, 0, 2);
            assert.equal(await skills.fillBlocks(bot, 'cobblestone', a.x, a.y, a.z, b.x, b.y, b.z), true, bot.output);
            for (const [x, z] of [[3, 1], [3, 2], [4, 1], [4, 2]])
                await expectBlock(x, 0, z, 'cobblestone');
        }
    },
    {
        name: 'scanBlocks lists blocks and maps them with their states',
        run: async ({ bot, at, command, expectBlock }) => {
            const a = at(1, 0, 1);
            await command(`/setblock ${a.x} ${a.y} ${a.z} oak_stairs[facing=west]`);
            await command(`/setblock ${a.x + 1} ${a.y} ${a.z} stone`);
            await expectBlock(2, 0, 1, 'stone');
            const scan = world.scanBlocks(bot, a.x, a.y, a.z, a.x + 2, a.y, a.z + 1);
            assert.match(scan, /- oak_stairs: 1/);
            assert.match(scan, /- stone: 1/);
            assert.match(scan, /A=oak_stairs\[facing=west,half=bottom\]|B=oak_stairs\[facing=west,half=bottom\]/);
            assert.match(scan, /\n[AB][AB]\.\n\.\.\./);
        }
    },
    {
        name: 'collectBlock in survival collects a stack of logs',
        run: async ({ bot, fill, teleport, gamemode, count }) => {
            await fill(5, 0, 5, 5, 3, 5, 'oak_log');
            await teleport(2, 0, 5);
            await gamemode('survival');
            assert.equal(await skills.collectBlock(bot, 'oak_log', 4), true, bot.output);
            assert.equal(count('oak_log'), 4, bot.output);
        }
    },
    {
        name: 'collectBlock stops when interrupted on the way to a block, in survival',
        run: async ({ bot, fill, teleport, gamemode }) => {
            await fill(14, 0, 14, 14, 0, 14, 'oak_log');
            await teleport(0, 0, 0);
            await gamemode('survival');
            const collecting = skills.collectBlock(bot, 'oak_log', 1);
            await waitFor(() => bot.pathfinder.isMoving(), 5000, 'the bot to start walking');
            await sleep(500);
            await expectStopsWhenInterrupted(bot, collecting);
        }
    },
    {
        name: 'collectBlock stops when interrupted while waiting to pick up a drop, in survival',
        run: async ({ bot, fill, teleport, gamemode, command }) => {
            await fill(5, 0, 5, 5, 0, 5, 'oak_log');
            await teleport(3, 0, 5);
            await gamemode('survival');
            // a drop that can't be picked up, like one stuck where the bot can't reach it, is waited on until it is gone
            const drop_spawned = new Promise(resolve => bot.once('itemDrop', resolve));
            const collecting = skills.collectBlock(bot, 'oak_log', 1);
            await drop_spawned;
            await command('/data merge entity @e[type=item,limit=1,sort=nearest] {PickupDelay:32767s}');
            await sleep(1000);
            await expectStopsWhenInterrupted(bot, collecting);
        }
    },
    {
        name: 'collectBlock in survival refuses a block it has no tool for',
        run: async ({ bot, fill, teleport, gamemode, block }) => {
            await fill(5, 0, 5, 5, 0, 5, 'iron_ore');
            await teleport(3, 0, 5);
            await gamemode('survival');
            assert.equal(await skills.collectBlock(bot, 'iron_ore', 1), false);
            assert.match(bot.output, /Don't have right tools/);
            assert.equal(block(5, 0, 5).name, 'iron_ore');
        }
    },
    {
        // with an endless tool search this one never ends, and takes the process down with it: out of memory
        name: 'collectBlock in survival ends with what it has when the pickaxe breaks on the way to an ore',
        run: async ({ bot, fill, teleport, gamemode, command, count, block }) => {
            // one ore in the open, one in a closed room behind a wall that has to be dug through. the pickaxe
            // lasts for the first ore and one block of the wall
            await fill(5, 0, 5, 5, 0, 5, 'iron_ore');
            await fill(8, 0, 3, 13, 2, 7, 'stone');
            await fill(9, 0, 4, 12, 1, 6, 'air');
            await fill(8, 1, 5, 8, 1, 5, 'air'); // a hole to see it through: an ore out of sight is not gone for
            await fill(12, 0, 5, 12, 0, 5, 'iron_ore');
            await teleport(3, 0, 5);
            await gamemode('survival');
            await command('/give @s stone_pickaxe[damage=129]');
            await waitFor(() => count('stone_pickaxe') === 1, 3000, 'the pickaxe');
            assert.equal(await skills.collectBlock(bot, 'iron_ore', 2), true, bot.output);
            assert.equal(count('stone_pickaxe'), 0, 'the pickaxe should have broken');
            assert.equal(count('raw_iron'), 1, bot.output);
            assert.match(bot.output, /Don't have right tools|broke/);
            assert.match(bot.output, /Collected 1 iron_ore/);
            assert.equal(block(12, 0, 5).name, 'iron_ore');
        }
    },
    {
        name: 'findRoute gives a way through rock and round lava that can be dug and walked, in survival',
        run: async ({ bot, fill, teleport, gamemode, give, at, site }) => {
            await fill(4, 0, 0, 12, 5, 14, 'stone');
            await fill(8, 0, 4, 8, 3, 10, 'lava');
            await teleport(2, 0, 7);
            await gamemode('survival');
            await give('iron_pickaxe');
            await give('cobblestone', 16);
            const goal = at(14, 0, 7);
            // inside the wall only: round the outside of it there is nothing to stand on
            const route = await skills.findRoute(bot, goal.x, goal.y, goal.z, { avoid: [{ x1: site.x + 3, y1: site.y, z1: site.z - 5, x2: site.x + 13, y2: site.y + 8, z2: site.z - 1 },
                { x1: site.x + 3, y1: site.y, z1: site.z + 15, x2: site.x + 13, y2: site.y + 8, z2: site.z + 20 }, { x1: site.x + 3, y1: site.y + 5, z1: site.z, x2: site.x + 13, y2: site.y + 9, z2: site.z + 14 }] });
            assert.equal(route.status, 'found', bot.output);
            assert.ok(route.digs >= 14, `${route.digs} digs`);
            for (const step of route.steps) {
                for (const b of step.dig) {
                    assert.equal(bot.blockAt(new Vec3(b.x, b.y, b.z)).name, b.name);
                    assert.equal(await skills.breakBlockAt(bot, b.x, b.y, b.z), true, bot.output);
                }
                await bot.pathfinder.goto(new pf.goals.GoalBlock(step.x, step.y, step.z));
            }
            assert.ok(bot.entity.position.floored().equals(goal), `ended at ${bot.entity.position}`);
            assert.equal(bot.health, 20, 'something hurt the bot on the way');
        }
    },
    {
        name: 'craftRecipe in survival crafts planks, then a table, then a pickaxe on it',
        run: async ({ bot, teleport, gamemode, give, count }) => {
            await teleport(3, 0, 3);
            await gamemode('survival');
            await give('oak_log', 3);
            assert.equal(await skills.craftRecipe(bot, 'oak_planks', 3), true, bot.output);
            assert.equal(count('oak_planks'), 12);
            assert.equal(await skills.craftRecipe(bot, 'stick', 1), true, bot.output);
            assert.equal(await skills.craftRecipe(bot, 'crafting_table', 1), true, bot.output);
            assert.equal(await skills.craftRecipe(bot, 'wooden_pickaxe', 1), true, bot.output);
            assert.equal(count('wooden_pickaxe'), 1, bot.output);
        }
    },
    {
        name: 'the inventory still matches the server after crafting, in survival',
        run: async ({ bot, teleport, gamemode, give }) => {
            await teleport(3, 0, 3);
            await gamemode('survival');
            await give('oak_log', 6);
            await give('cobblestone', 11);
            for (const [item, times] of [['oak_planks', 6], ['stick', 2], ['crafting_table', 1], ['wooden_pickaxe', 1], ['stone_pickaxe', 1], ['furnace', 1], ['oak_door', 1]]) {
                assert.equal(await skills.craftRecipe(bot, item, times), true, bot.output);
            }
            // a click with an impossible state id makes the server send the real inventory
            const believed = world.getInventoryCounts(bot);
            await bot._syncWindow(bot.inventory);
            assert.deepEqual(believed, world.getInventoryCounts(bot));
        }
    },
    {
        name: 'goToPosition walks across the site',
        run: async ({ bot, at, teleport }) => {
            await teleport(0, 0, 0);
            const far = SITE_SIZE - 1;
            const goal = at(far, 0, far);
            assert.equal(await skills.goToPosition(bot, goal.x, goal.y, goal.z, 1), true, bot.output);
            assert.ok(bot.entity.position.distanceTo(goal) <= 2.5, `ended ${bot.entity.position.distanceTo(goal).toFixed(1)} blocks away`);
        }
    },
    {
        // Paper teleports a player back when its hitbox overlaps a block by any amount, and a bot whose hitbox
        // is even 1e-8 smaller than the server's presses into every wall it walks against. Vanilla allows it.
        name: 'goToPosition jumps up steps and out of a hole without the server pulling it back, in survival',
        run: async ({ bot, at, fill, teleport, gamemode }) => {
            let pulled_back = 0;
            const count = () => pulled_back++;
            bot.on('forcedMove', count);
            try {
                await gamemode('survival');
                // two steps up along x
                await fill(6, 0, 5, 9, 0, 9, 'stone');
                await fill(8, 1, 5, 9, 1, 9, 'stone');
                await teleport(2, 0, 7);
                pulled_back = 0; // a teleport counts as a forced move too
                const top = at(9, 2, 7);
                assert.equal(await skills.goToPosition(bot, top.x, top.y, top.z, 0), true, bot.output);
                const pulled_on_steps = pulled_back;
                assert.ok(bot.entity.position.y >= top.y - 0.1, `stopped at y ${bot.entity.position.y.toFixed(2)}, below the top step`);
                // a hole one block deep and wide, in a layer of stone on the floor
                await fill(1, 0, 10, 5, 0, 13, 'stone');
                await fill(3, 0, 11, 3, 0, 11, 'air');
                await teleport(3, 0, 11);
                pulled_back = 0;
                assert.equal(await skills.moveAway(bot, 1), true, bot.output);
                assert.ok(bot.entity.position.y >= at(0, 1, 0).y - 0.1, `still in the hole at y ${bot.entity.position.y.toFixed(2)}`);
                assert.equal(pulled_on_steps + pulled_back, 0, `the server pulled the bot back ${pulled_on_steps} times on the steps and ${pulled_back} times getting out of the hole`);
            } finally {
                bot.off('forcedMove', count);
            }
        }
    },
    {
        name: 'goToPosition follows a path that doubles back while it is still being worked out, in survival',
        run: async ({ bot, at, fill, teleport, gamemode }) => {
            // the way out of this pit is a step up on one side and then a jump back across to the other.
            // with so little time to think per tick the search always takes several ticks, as it does for
            // far away goals, and the bot starts moving on the partial path in the meantime
            await fill(4, 0, 4, 10, 3, 10, 'dirt');
            await fill(7, 1, 7, 7, 3, 7, 'air');
            await fill(8, 2, 7, 8, 3, 7, 'air');
            await fill(6, 3, 7, 6, 3, 7, 'air');
            await teleport(7, 1, 7);
            await gamemode('survival');
            const tick_timeout = bot.pathfinder.tickTimeout;
            bot.pathfinder.tickTimeout = 1;
            try {
                const goal = at(1, 0, 1);
                assert.equal(await skills.goToPosition(bot, goal.x, goal.y, goal.z, 1), true, bot.output);
            } finally {
                bot.pathfinder.tickTimeout = tick_timeout;
            }
        }
    },
    {
        name: 'goToPosition gets out of a boat first, in survival',
        run: async ({ bot, at, command, teleport, gamemode }) => {
            await teleport(7, 0, 7);
            await gamemode('survival');
            await command(`/summon oak_boat ${at(7, 0, 7).x + 0.5} ${at(7, 0, 7).y} ${at(7, 0, 7).z + 0.5}`);
            await command('/ride @s mount @e[type=oak_boat,limit=1,sort=nearest]');
            await sleep(500);
            assert.ok(bot.vehicle, 'the bot did not get into the boat');
            const goal = at(1, 0, 1);
            assert.equal(await skills.goToPosition(bot, goal.x, goal.y, goal.z, 1), true, bot.output);
        }
    },
    {
        name: 'digDown refuses to dig a shaft while standing in water, in survival',
        run: async ({ bot, fill, teleport, gamemode, give, block }) => {
            await fill(4, 0, 4, 10, 2, 10, 'stone');
            await fill(5, 2, 5, 9, 2, 9, 'water');
            await teleport(7, 2, 7);
            await gamemode('survival');
            await give('stone_pickaxe');
            assert.equal(await skills.digDown(bot, 2), false);
            assert.match(bot.output, /standing in water/);
            assert.equal(block(7, 1, 7).name, 'stone');
        }
    },
    {
        name: 'digDown stops at the bottom and goToSurface climbs back out, in survival',
        run: async ({ bot, at, fill, teleport, gamemode, give }) => {
            await fill(4, 0, 4, 10, 5, 10, 'stone');
            await teleport(7, 6, 7);
            await gamemode('survival');
            await give('stone_pickaxe');
            assert.equal(await skills.digDown(bot, 4), true, bot.output);
            await sleep(1000);
            assert.ok(bot.entity.position.y <= at(7, 2, 7).y + 0.1, `only got down to y=${bot.entity.position.y}`);
            bot.output = '';
            assert.equal(await skills.goToSurface(bot), true, bot.output);
            assert.ok(bot.entity.position.y >= at(7, 6, 7).y - 0.1, `only got up to y=${bot.entity.position.y}, expected ${at(7, 6, 7).y}`);
        }
    },
    {
        name: 'goToPosition gives up when the goal is walled off',
        run: async ({ bot, at, command, teleport, expectBlock }) => {
            // a sealed box that the bot can't break into
            const a = at(4, 0, 4);
            await command(`/fill ${a.x} ${a.y} ${a.z} ${a.x + 2} ${a.y + 3} ${a.z + 2} bedrock hollow`);
            await expectBlock(4, 0, 4, 'bedrock');
            await teleport(0, 0, 0);
            const start = Date.now();
            assert.equal(await skills.goToPosition(bot, a.x + 1, a.y + 1, a.z + 1, 0), false, bot.output);
            assert.ok(Date.now() - start < 60000, 'took more than a minute to give up');
        }
    },
    {
        name: 'goToPosition says which blocks it has no tool to dig through, in survival',
        run: async ({ bot, at, command, teleport, expectBlock, gamemode }) => {
            const a = at(8, 0, 8);
            await command(`/fill ${a.x} ${a.y} ${a.z} ${a.x + 2} ${a.y + 3} ${a.z + 2} stone hollow`);
            await expectBlock(8, 0, 8, 'stone');
            await teleport(2, 0, 2);
            await gamemode('survival');
            assert.equal(await skills.goToPosition(bot, a.x + 1, a.y + 1, a.z + 1, 0), false, bot.output);
            assert.match(bot.output, /no tool that can mine stone/);
        }
    },
    {
        name: 'goToPosition stops the bot when it gives up, in survival',
        run: async ({ bot, at, command, teleport, expectBlock, gamemode }) => {
            // the pathfinder walks the best path it found even when it can't get all the way,
            // which must not go on after the skill has reported failure
            const a = at(10, 0, 10);
            await command(`/fill ${a.x} ${a.y} ${a.z} ${a.x + 2} ${a.y + 3} ${a.z + 2} bedrock hollow`);
            await expectBlock(10, 0, 10, 'bedrock');
            await teleport(0, 0, 0);
            await gamemode('survival');
            assert.equal(await skills.goToPosition(bot, a.x + 1, a.y + 1, a.z + 1, 0), false, bot.output);
            assert.equal(bot.pathfinder.goal, null, 'the pathfinder still has a goal');
            await sleep(500);
            const stopped_at = bot.entity.position.clone();
            await sleep(1500);
            assert.ok(bot.entity.position.distanceTo(stopped_at) < 0.1, `kept walking, from ${stopped_at.floored()} to ${bot.entity.position.floored()}`);
        }
    },
    {
        name: 'goToPosition climbs cave vines, in survival',
        run: async ({ bot, at, teleport, fill, gamemode }) => {
            // a pillar five high with nothing to get up it by but the cave vines hanging beside it
            await fill(6, 0, 6, 6, 4, 6, 'stone');
            await fill(5, 7, 6, 5, 7, 6, 'stone');
            await fill(5, 1, 6, 5, 6, 6, 'cave_vines_plant');
            await fill(5, 0, 6, 5, 0, 6, 'cave_vines');
            await teleport(3, 0, 6);
            await gamemode('survival');
            try {
                const top = at(6, 5, 6);
                assert.equal(await skills.goToPosition(bot, top.x, top.y, top.z, 0), true, bot.output);
                assert.ok(bot.entity.position.distanceTo(top.offset(0.5, 0, 0.5)) <= 1.5, `ended at ${bot.entity.position.floored()}, not on the pillar at ${top}`);
            } finally {
                await gamemode('creative');
            }
        }
    },
    {
        name: 'pace: a table is put down and taken along in a tunnel one wide',
        run: async ({ bot, gamemode, give, fill, teleport, count }) => {
            await gamemode('survival');
            await fill(1, 0, 1, 9, 5, 9, 'stone');
            await fill(3, 1, 5, 6, 2, 5, 'air');
            await teleport(4, 1, 5);
            await give('crafting_table'); await give('stone_pickaxe'); await give('iron_ingot', 3);
            assert.equal(await skills.craftRecipe(bot, 'bucket', 1), true, bot.output);
            assert.equal(count('crafting_table'), 1, `the table is in the bag again. ${bot.output}`);
        }
    },
    {
        name: 'pace: a stone pickaxe is made in a tunnel out of what is carried',
        run: async ({ bot, gamemode, give, fill, teleport, count }) => {
            await gamemode('survival');
            await fill(1, 0, 1, 9, 5, 9, 'netherrack');
            await fill(3, 1, 5, 6, 2, 5, 'air');
            await teleport(4, 1, 5);
            assert.equal(await skills.makeStonePickaxe(bot), false, 'nothing to make it of');
            await give('crafting_table'); await give('diamond_pickaxe'); await give('blackstone', 3); await give('stick', 2);
            assert.equal(await skills.makeStonePickaxe(bot), true, bot.output);
            assert.deepEqual([count('stone_pickaxe'), count('crafting_table')], [1, 1], bot.output);
        }
    },
    {
        name: 'pace: a block goes into the cell to the west or north that the bot stands half in',
        run: async ({ bot, gamemode, give, command, at, block }) => {
            await gamemode('survival');
            await give('cobblestone', 4);
            for (const [dx, dz, x, z] of [[0.1, 0.5, 6, 7], [0.5, 0.1, 7, 6]]) {
                const stand = at(7, 0, 7), cell = at(x, 0, z);
                await command(`/tp @s ${stand.x + dx} ${stand.y} ${stand.z + dz}`);
                await sleep(300);
                assert.equal(await skills.placeBlock(bot, 'cobblestone', cell.x, cell.y, cell.z), true, bot.output);
                assert.equal(block(x, 0, z).name, 'cobblestone', bot.output);
            }
        }
    },
    {
        name: 'pace: a bed a little before the night is waited for, and by day it takes the respawn point',
        run: async ({ bot, gamemode, command, at }) => {
            const foot = at(7, 0, 7);
            await command(`/setblock ${foot.x} ${foot.y} ${foot.z} white_bed[part=foot,facing=south]`);
            await command(`/setblock ${foot.x} ${foot.y} ${foot.z + 1} white_bed[part=head,facing=south]`);
            await gamemode('survival');
            await command('/gamerule doDaylightCycle true');
            await command('/time set 3000');
            await sleep(1200);
            await skills.goToBed(bot);
            assert.match(bot.output, /respawn point is set to this bed/);
            bot.output = '';
            await command('/time set 12340'); // ten seconds too early
            await sleep(1200);
            assert.equal(await skills.goToBed(bot), true, bot.output);
            assert.match(bot.output, /it is morning/);
            await command('/time set 6000');
        }
    },
    {
        name: 'pace: collectBlocks leaves the walls of its own sealed tunnel',
        run: async ({ bot, gamemode, give, fill, teleport, count, at, block }) => {
            await gamemode('survival');
            await fill(2, 1, 6, 12, 4, 8, 'netherrack'); // a beam as thick as the tunnel with its walls, and nothing else about
            await fill(3, 2, 7, 3, 3, 7, 'air');
            for (const [y, z] of [[1, 6], [1, 8], [4, 6], [4, 8]]) await fill(2, y, z, 12, y, z, 'air'); // its edges are no walls of the tunnel
            await fill(11, 1, 6, 12, 4, 8, 'air');
            await give('iron_pickaxe'); await give('cobblestone', 32);
            await teleport(3, 2, 7);
            const end = at(9, 2, 7);
            await skills.digTunnel(bot, end.x, end.y, end.z, true);
            assert.equal(block(7, 2, 7)?.name, 'air', `the tunnel is there. ${bot.output}`);
            const open = () => [4, 5, 6, 7, 8].flatMap(x => [[x, 1, 7], [x, 4, 7], [x, 2, 6], [x, 3, 6], [x, 2, 8], [x, 3, 8]]).filter(cell => block(...cell)?.name === 'air').length;
            assert.equal(open(), 0, 'closed to begin with');
            const before = count('netherrack');
            await skills.collectBlock(bot, 'netherrack', 40, null, 25);
            assert.equal(open(), 0, `it took ${open()} walls of its own tunnel, ${count('netherrack') - before} netherrack in all. ${bot.output}`);
            assert.match(bot.output, /your own tunnels/);
        }
    },
];
