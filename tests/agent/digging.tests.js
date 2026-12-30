// Tests of digging stairs and tunnels (src/agent/library/digging.js), in survival and in rock built on the site.
// The same helpers and coordinates as in skills.tests.js.

import assert from 'node:assert/strict';
import * as skills from '../../src/agent/library/skills.js';
import { sleep, waitFor } from './site.js';

const isSolid = (block) => block?.boundingBox === 'block';

/** Everything open that can be reached from where the bot stands without going through a block, up to `limit` cells. */
function openAround(bot, limit = 400) {
    const start = bot.entity.position.offset(0, 0.2, 0).floored();
    const seen = new Set([`${start}`]), cells = [start];
    for (let i = 0; i < cells.length && cells.length < limit; i++) {
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
            const next = cells[i].offset(dx, dy, dz);
            if (seen.has(`${next}`) || isSolid(bot.blockAt(next))) continue;
            seen.add(`${next}`);
            cells.push(next);
        }
    }
    return cells;
}

/** Runs something and gives its result with the lowest health on the way: at the end it may have healed again. */
async function watchHealth(bot, run) {
    let lowest = bot.health;
    const look = () => { lowest = Math.min(lowest, bot.health); };
    bot.on('health', look);
    try {
        const result = await run();
        return { result, lowest };
    } finally { bot.removeListener('health', look); }
}

/** Digs to a site position and checks that the bot stands in it, unhurt. */
async function expectTunnel({ bot, at }, [x, y, z], sealed) {
    const goal = at(x, y, z);
    const { result, lowest } = await watchHealth(bot, () => skills.digTunnel(bot, goal.x, goal.y, goal.z, sealed, 80));
    assert.equal(result, true, bot.output);
    const feet = bot.entity.position.offset(0, 0.2, 0).floored();
    assert.ok(feet.equals(goal), `stands at ${feet}, not ${goal}. ${bot.output}`);
    assert.equal(lowest, 20, `was down to ${lowest} health: ${bot.output}`);
}

/** Two banks of stone with a room for the bot in the first, and between them what `fill` puts there. */
async function buildBanks({ fill, teleport, gamemode, give }) {
    await fill(0, 0, 0, 4, 6, 14, 'stone');
    await fill(10, 0, 0, 14, 6, 14, 'stone');
    await fill(2, 3, 7, 2, 4, 7, 'air');
    await teleport(2, 3, 7);
    await gamemode('survival');
    await give('iron_pickaxe');
    await give('cobblestone', 128);
}

export const tests = [
    {
        name: 'digStairs goes down past lava and gravel, and back up its own stairs, in survival',
        run: async (world) => {
            const { bot, at, fill, teleport, gamemode, give } = world;
            await fill(0, 0, 0, 14, 7, 14, 'stone');
            await fill(6, 2, 6, 7, 3, 8, 'lava');
            await fill(3, 3, 7, 3, 7, 7, 'gravel');
            await teleport(1, 8, 7);
            await gamemode('survival');
            await give('stone_pickaxe', 2);
            await give('cobblestone', 16);
            await give('torch', 4);
            const { result, lowest } = await watchHealth(bot, () => skills.digStairs(bot, at(0, 1, 0).y, 'east', 80));
            assert.equal(result, true, bot.output);
            assert.ok(Math.abs(bot.entity.position.y - at(0, 1, 0).y) < 0.1, `at y ${bot.entity.position.y}`);
            assert.equal(lowest, 20, bot.output);
            assert.ok(!openAround(bot, 60).some(p => bot.blockAt(p).name === 'lava'), 'the stairs are open to the lava');

            bot.output = '';
            assert.equal(await skills.digStairs(bot, at(0, 8, 0).y, null, 80), true, bot.output);
            assert.match(bot.output, /Dug 0 blocks/);
        }
    },
    {
        name: 'digTunnel bridges a gap, in survival',
        run: async (world) => {
            await buildBanks(world);
            await world.give('torch', 2);
            await expectTunnel(world, [12, 3, 7], false);
            assert.match(world.bot.output, / 1 torches/);
            await world.expectBlock(9, 3, 7, 'torch');
        }
    },
    {
        name: 'digTunnel sealed crosses open air over lava closed on every side, in survival',
        run: async (world) => {
            await buildBanks(world);
            await world.fill(5, 0, 0, 9, 0, 14, 'lava');
            await expectTunnel(world, [12, 3, 7], true);
            const open = openAround(world.bot);
            assert.ok(open.length < 60, `the tunnel is open to the outside: ${open.length} cells`);
            assert.ok(open.length >= 22, `only ${open.length} cells are open, the way back is not`);
        }
    },
    {
        name: 'digTunnel goes through a wall of water without letting it in, in survival',
        run: async (world) => {
            const { bot, fill } = world;
            await buildBanks(world);
            await fill(5, 0, 0, 9, 6, 14, 'stone');
            await fill(7, 1, 1, 7, 5, 13, 'water');
            // no way round the end of it either
            for (const z of [0, 14]) await fill(7, 0, z, 7, 6, z, 'bedrock');
            for (const y of [0, 6]) await fill(7, y, 0, 7, y, 14, 'bedrock');
            await fill(0, 7, 0, 14, 7, 14, 'bedrock');
            await expectTunnel(world, [12, 3, 7], false);
            await sleep(500);
            assert.ok(!openAround(bot, 60).some(p => bot.blockAt(p).name === 'water'), 'water came in');
        }
    },
    {
        name: 'digTunnel goes another way when a gap fails twice, in survival',
        run: async (world) => {
            const { bot, at, command } = world;
            await buildBanks(world);
            // where the first floor over the gap goes, something stands that no block can be put into
            const stand = at(5, 2, 7);
            await command(`/summon armor_stand ${stand.x + 0.5} ${stand.y} ${stand.z + 0.5} {NoGravity:1b,Invulnerable:1b}`);
            await expectTunnel(world, [12, 3, 7], false);
            assert.match(bot.output, /Went around \(/);
        }
    },
    {
        name: 'digStairs says why it can not go on, in survival',
        run: async ({ bot, at, fill, teleport, gamemode }) => {
            await fill(4, 0, 4, 10, 5, 10, 'stone');
            await teleport(7, 6, 7);
            await gamemode('survival');
            assert.equal(await skills.digStairs(bot, at(0, 1, 0).y), false);
            assert.match(bot.output, /no pickaxe with uses to spare for stone/);
        }
    },
    {
        name: 'digStairs stops when interrupted, in survival',
        run: async ({ bot, at, fill, teleport, gamemode, give }) => {
            await fill(0, 0, 0, 14, 7, 14, 'stone');
            await teleport(1, 8, 7);
            await gamemode('survival');
            await give('stone_pickaxe');
            let finished = false;
            const running = skills.digStairs(bot, at(0, 1, 0).y).then(result => { finished = true; return result; });
            await sleep(3000);
            bot.interrupt_code = true;
            bot.stopDigging();
            await waitFor(() => finished, 2000, 'the stairs to stop');
            assert.equal(await running, false);
            assert.match(bot.output, /Stopped: interrupted/);
        }
    },
    {
        name: 'digTunnel does not go down on gravel that hangs over lava, in survival',
        run: async (world) => {
            const { bot, at, fill, command, teleport, gamemode, give } = world;
            await fill(0, 0, 0, 14, 7, 14, 'stone');
            await fill(0, 0, 6, 14, 7, 6, 'bedrock');
            await fill(0, 0, 8, 14, 7, 8, 'bedrock');
            // nor by going back or on first: five down in five steps is the only way
            await fill(0, 0, 7, 1, 7, 7, 'bedrock');
            await fill(8, 0, 7, 14, 7, 7, 'bedrock');
            for (let x = 3; x <= 6; x++) { // the floors of the only way down, one block of gravel each
                if (x < 6) await fill(x, 1, 7, x, 6 - x, 7, 'air');
                await fill(x, 0, 7, x, 0, 7, 'lava');
                const p = at(x, 7 - x, 7);
                await command(`/setblock ${p.x} ${p.y} ${p.z} gravel strict`);
            }
            await fill(2, 6, 7, 2, 7, 7, 'air');
            await teleport(2, 6, 7);
            await gamemode('survival');
            await give('iron_pickaxe');
            await give('cobblestone', 64);
            for (let x = 3; x <= 6; x++) assert.equal(bot.blockAt(at(x, 7 - x, 7)).name, 'gravel', 'the gravel does not hang');
            await expectTunnel(world, [7, 1, 7], false);
        }
    },
    {
        name: 'digStairs goes up under a column of gravel and is not smothered, in survival',
        run: async (world) => {
            const { bot, at, fill, teleport, gamemode, give } = world;
            await fill(0, 0, 0, 14, 7, 14, 'stone');
            await fill(0, 0, 6, 14, 7, 6, 'bedrock');
            await fill(0, 0, 8, 14, 7, 8, 'bedrock');
            await fill(1, 3, 7, 12, 6, 7, 'gravel');
            await fill(2, 0, 7, 2, 1, 7, 'air');
            await teleport(2, 0, 7);
            await gamemode('survival');
            await give('iron_pickaxe');
            await give('cobblestone', 32);
            const { result, lowest } = await watchHealth(bot, () => skills.digStairs(bot, at(0, 5, 0).y, null, 80));
            assert.equal(result, true, bot.output);
            assert.ok(lowest >= 16, `down to ${lowest} health. ${bot.output}`);
        }
    },
];

const MODES = ['self_preservation', 'unstuck', 'self_defense', 'torch_placing', 'item_collecting'];

/** Everything the agent said since its outputs were last emptied. */
const said = (agent) => agent.outputs.join('\n');

// the same as commands of a whole agent, with the modes it plays with
export const agent_tests = [
    {
        name: '!digStairs goes down and up again with the modes on',
        gamemode: 'survival',
        modes: MODES,
        run: async ({ agent, at, fill, teleport, command }) => {
            await fill(0, 0, 0, 14, 7, 14, 'stone');
            await fill(6, 2, 6, 7, 3, 8, 'lava');
            await fill(3, 3, 7, 3, 7, 7, 'gravel');
            await teleport(1, 8, 7, agent.name);
            for (const item of ['stone_pickaxe 2', 'cobblestone 32', 'torch 4']) await command(`/give ${agent.name} ${item}`);
            agent.outputs.length = 0; // the modes that were switched on
            agent.command(`!digStairs(${at(0, 1, 0).y}, "east")`);
            await agent.expectOutput(/Stairs from .*Got all the way there/, 60000);
            assert.ok(!/stuck|INTERRUPTED|on fire/.test(said(agent)), said(agent));
            agent.outputs.length = 0;
            agent.command(`!digStairs(${at(0, 8, 0).y})`);
            await agent.expectOutput(/Got all the way there.*Dug 0 blocks/, 40000);
        }
    },
    {
        name: '!digTunnel sealed over lava with the modes on, and a zombie outside',
        gamemode: 'survival',
        modes: MODES,
        run: async ({ agent, at, fill, teleport, command }) => {
            await fill(0, 0, 0, 4, 6, 14, 'stone');
            await fill(10, 0, 0, 14, 6, 14, 'stone');
            await fill(5, 0, 0, 9, 0, 14, 'lava');
            await fill(2, 3, 7, 2, 4, 7, 'air');
            await teleport(2, 3, 7, agent.name);
            for (const item of ['iron_pickaxe', 'cobblestone 128']) await command(`/give ${agent.name} ${item}`);
            const roof = at(2, 7, 3);
            await command(`/summon zombie ${roof.x + 0.5} ${roof.y} ${roof.z + 0.5} {ArmorItems:[{},{},{},{id:"stone_button",count:1}]}`);
            const goal = at(12, 3, 7);
            // what a reflex cuts short is given again, as the model does
            for (let i = 0; i < 4 && !/Got all the way there/.test(said(agent)); i++) {
                agent.command(`!digTunnel(${goal.x}, ${goal.y}, ${goal.z}, true)`);
                await agent.expectOutput(/Got all the way there|INTERRUPTED|Stopped:/, 50000);
                if (/Got all the way there/.test(said(agent))) break;
                console.log(`        cut short: ${said(agent).slice(0, 400)}`);
                agent.outputs.length = 0;
                await agent.untilIdle();
            }
            assert.match(said(agent), /Got all the way there. Closed around you/);
            assert.ok(agent.state.gameplay.health >= 16, `down to ${agent.state.gameplay.health} health`);
        }
    },
];
