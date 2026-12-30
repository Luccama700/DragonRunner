// Tests of a whole agent process driven by the mock model. Each test may give rules for what the model says,
// which only apply to that test. The agent starts each test at site position (2, 0, 2) with an empty inventory
// and an empty chat history. Coordinates are relative to the corner of the test site, as in the skill tests.

import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { sleep, waitFor } from './site.js';
import { commandBlock } from '../../src/agent/commands/index.js';

const code = (source) => '```\n' + source + '\n```';
// what the model writes to use a command
const use = (name, params) => commandBlock(name, params);
// and several at once: [name, params], ...
const list = (...steps) => '```command\n' + JSON.stringify(steps.map(([name, params]) => ({ name, params }))) + '\n```';
const xyz = (pos) => `${pos.x}, ${pos.y}, ${pos.z}`;
// runs a query on the agent and gives what it answers
const ask = (agent, name, params = {}) => new Promise((resolve, reject) => {
    agent.socket.emit('run-command', agent.name, { name, params }, ({ result, error }) => error ? reject(new Error(error)) : resolve(result));
});

/**
 * Puts a creeper near the agent, which is digging obsidian or not, on hard, and watches the agent until the creeper is
 * gone or ten seconds have passed: it has to come out of it with `least` health.
 */
async function creeperComes(context, { at: spot = [8, 0, 2], shield = false, digs = true, least, after }) {
    const { agent, command, at, fill, bot } = context;
    const place = at(...spot);
    const track = [];
    try {
        await command('/difficulty hard');
        if (shield) await command(`/item replace entity ${agent.name} weapon.offhand with shield`);
        if (digs) {
            await command(`/give ${agent.name} diamond_pickaxe`);
            await fill(0, -1, 0, 14, -1, 6, 'bedrock'); // the blast leaves the floor
            await fill(1, 0, 2, 1, 1, 2, 'obsidian'); // nine seconds a block
            await sleep(500);
            agent.command('!collectBlocks("obsidian", 1)');
            await waitFor(() => (bot.players[agent.name]?.entity?.heldItem?.name === 'diamond_pickaxe'), 10000, 'the agent to take its pickaxe');
            await sleep(1000);
        }
        await command(`/summon creeper ${place.x + 0.5} ${place.y} ${place.z + 0.5} {Tags:["test_creeper"]}`);
        const start = Date.now();
        while (Date.now() - start < 10000) {
            await sleep(200);
            const seen = bot.players[agent.name]?.entity;
            const creeper = Object.values(bot.entities).find(entity => entity.name === 'creeper' && entity.position.distanceTo(place) < 30);
            if (seen) track.push(`${seen.metadata?.[9]?.toFixed(0)}@${creeper ? creeper.position.distanceTo(seen.position).toFixed(1) + ((creeper.metadata?.[16] ?? -1) > 0 ? '!' : '') : 'gone'}${(seen.metadata?.[8] ?? 0) & 1 ? ' shield up' : ''}, facing ${(seen.yaw * 180 / Math.PI).toFixed(0)}`);
            const health = seen?.metadata?.[9] ?? 0;
            assert.ok(health >= least, `it has ${health} health left. Health@distance (! lit): ${track.join(' ')}`);
            if (!creeper && Date.now() - start > 3000) break;
        }
        await after?.(context);
        if (process.env.TRACK) console.log(`        ${track.join(' ')}`);
    } catch (err) {
        throw new Error(`${err.message}\n${track.join(' ')}`);
    } finally {
        await command('/kill @e[tag=test_creeper]');
        await command('/difficulty easy');
    }
}

/** Watches the agent, which is under water in a shaft at (9, 0, 9), until it has breathed for three seconds: it may not drown, or swim down again. */
async function breathes({ agent, at, bot }) {
    const track = [];
    let top = -Infinity, sank = 0, low = 300, breathed = 0;
    const start = Date.now();
    while (Date.now() - start < 45000 && breathed < 12) {
        await sleep(250);
        const seen = bot.players[agent.name]?.entity;
        if (!seen) continue;
        const y = seen.position.y - at(0, 0, 0).y, air = seen.metadata?.[1] ?? 300, health = seen.metadata?.[9] ?? 20;
        track.push(`${y.toFixed(1)}/${air}/${health.toFixed(0)}`);
        assert.ok(health > 0 && seen.position.distanceTo(at(9, 3, 9)) < 8, `it drowned after ${((Date.now() - start) / 1000).toFixed(0)} s. Height/air/health: ${track.join(' ')}`);
        low = Math.min(low, air);
        if (low < 200) { top = Math.max(top, y); sank = Math.max(sank, top - y); }
        breathed = low < 280 && air >= 295 ? breathed + 1 : 0;
    }
    assert.ok(breathed >= 12, `it got no air. Height/air/health: ${track.join(' ')}`);
    assert.ok(sank < 2, `it swam down again, ${sank.toFixed(1)} blocks. Height/air/health: ${track.join(' ')}`);
}

export const tests = [
    {
        name: 'runs a direct command without the model',
        run: async ({ agent }) => {
            agent.command('!stats');
            const stats = await agent.expectOutput(/STATS/);
            assert.match(stats, /Gamemode: creative/);
        }
    },
    {
        name: 'says what the model answers',
        rules: () => [{ match: 'ping', respond: 'pong from the mock' }],
        run: async ({ agent }) => {
            agent.say('ping');
            await agent.expectOutput(/pong from the mock/);
        }
    },
    {
        name: 'runs a command for the model and gives it the result',
        rules: () => [
            { match: 'what are you carrying', respond: 'Let me look.\n' + use('inventory') },
            { match: 'INVENTORY', respond: 'I looked at my inventory.' },
        ],
        run: async ({ agent }) => {
            agent.say('what are you carrying?');
            await agent.expectOutput(/I looked at my inventory/);
        }
    },
    {
        name: 'shows the command it used in chat, after what it said',
        rules: () => [
            { match: 'how far can you see', respond: 'Let me check.\n' + use('setMode', { mode_name: 'hunting', on: false }) },
        ],
        run: async ({ agent }) => {
            agent.say('how far can you see?');
            const said = await agent.expectOutput(/Let me check/);
            assert.equal(said, 'Let me check. *setMode mode_name="hunting" on=false*');
        }
    },
    {
        name: 'does not run a command that the model only mentions',
        rules: () => [
            { match: 'what can you do', respond: 'I could use !stats, or stats("all"), to see how I am doing.' },
            { match: 'STATS', respond: 'I ran the stats command.' },
        ],
        run: async ({ agent }) => {
            agent.say('what can you do?');
            await agent.expectOutput(/I could use !stats/);
            await sleep(2000);
            assert.ok(!agent.outputs.some(output => /I ran the stats command/.test(output)), 'it ran a command it only mentioned');
        }
    },
    {
        name: 'tells the model when a command does not exist',
        rules: () => [
            { match: 'do a flip', respond: 'Sure!\n' + use('doAFlip') },
            { match: 'doAFlip is not a command', respond: 'I can not do that.' },
        ],
        run: async ({ agent }) => {
            agent.say('do a flip');
            await agent.expectOutput(/I can not do that/);
        }
    },
    {
        name: 'tells the model when a command has bad arguments',
        rules: () => [
            { match: 'come over', respond: use('blockAt', { x: 1, y: 2 }) },
            { match: "missing param 'z'", respond: 'I got the arguments wrong.' },
        ],
        run: async ({ agent }) => {
            agent.say('come over');
            await agent.expectOutput(/I got the arguments wrong/);
        }
    },
    {
        name: 'tells the model when its command block is not valid JSON',
        rules: () => [
            { match: 'jump around', respond: 'Okay!\n```command\n{"name": "moveAway", "params": {"distance": 3,}}\n```' },
            { match: 'not valid JSON', respond: 'My command was broken.' },
        ],
        run: async ({ agent }) => {
            agent.say('jump around');
            await agent.expectOutput(/My command was broken/);
        }
    },
    {
        name: 'does not take the output of another player\'s command for chat',
        rules: () => [{ match: 'Set the weather', respond: 'Thanks for telling me about the weather.' }],
        run: async ({ agent, command, readLog }) => {
            // operators are shown each other's command output as "[skill_tester: Set the weather to clear]"
            await command('/weather clear');
            await sleep(1500);
            assert.ok(!/received message from skill_tester/.test(readLog()), 'the agent treated command output as a chat message');
            assert.equal(agent.outputs.length, 0);
        }
    },
    {
        name: 'fills blocks by hand with the fillBlocks command',
        run: async ({ agent, at, expectBlock }) => {
            agent.command(`!fillBlocks("oak_planks", ${xyz(at(4, 0, 2))}, ${xyz(at(5, 0, 3))})`);
            await agent.expectOutput(/Filled 4 of 4 blocks/);
            for (const [x, z] of [[4, 2], [4, 3], [5, 2], [5, 3]])
                await expectBlock(x, 0, z, 'oak_planks');
        }
    },
    {
        name: 'scans a region with the scanBlocks command',
        run: async ({ agent, at, fill }) => {
            await fill(4, 0, 2, 4, 1, 2, 'gold_block');
            agent.command(`!scanBlocks(${xyz(at(3, 0, 2))}, ${xyz(at(5, 1, 2))})`);
            const scan = await agent.expectOutput(/gold_block: 2/);
            assert.match(scan, /\.A\./);
        }
    },
    {
        name: 'writes and runs code for newAction',
        rules: ({ at }) => [
            { match: 'build a pillar', respond: 'On it.\n' + use('newAction', { prompt: 'Build a 3 high cobblestone pillar.' }) },
            { match: 'Code generation started', respond: code(`for (let i = 0; i < 3; i++) {\n    await skills.placeBlock(bot, 'cobblestone', ${at(5, 0, 2).x}, ${at(5, 0, 2).y} + i, ${at(5, 0, 2).z});\n}`) },
            { match: 'Agent wrote this code', respond: 'The pillar is up.' },
        ],
        run: async ({ agent, expectBlock }) => {
            agent.say('build a pillar');
            await agent.expectOutput(/The pillar is up/, 30000);
            for (let y = 0; y < 3; y++) await expectBlock(5, y, 2, 'cobblestone');
        }
    },
    {
        name: 'gives code output back to the model, with if/else working as written',
        rules: () => [
            { match: 'count things', respond: use('newAction', { prompt: 'Count.' }) },
            { match: 'Code generation started', respond: code(`let ok = 0;\nconst bad = [];\nfor (const n of [1, 2, 3]) {\n    if (n > 0) ok++;\n    else bad.push(n);\n}\nawait skills.wait(bot, 10);\nlog(bot, ok + ' ok, ' + bad.length + ' bad');`) },
            { match: '3 ok, 0 bad', respond: 'Counted correctly.' },
            { match: 'ok, \\d bad', respond: 'The count came out wrong.' },
        ],
        run: async ({ agent }) => {
            agent.say('count things');
            await agent.expectOutput(/Counted correctly/, 30000);
        }
    },
    {
        name: 'asks for new code when the code has a syntax error',
        rules: ({ at }) => [
            { match: 'place some gold', respond: use('newAction', { prompt: 'Place a gold block.' }) },
            { match: 'Code generation started', respond: code('let where = ;') },
            { match: 'Code lint error', respond: code(`await skills.placeBlock(bot, 'gold_block', ${xyz(at(5, 0, 2))});`) },
            { match: 'Agent wrote this code', respond: 'Placed the gold.' },
        ],
        run: async ({ agent, expectBlock }) => {
            agent.say('place some gold');
            await agent.expectOutput(/Placed the gold/, 30000);
            await expectBlock(5, 0, 2, 'gold_block');
        }
    },
    {
        name: 'asks for new code when the response was cut off',
        rules: ({ at }) => [
            { match: 'place some iron', respond: use('newAction', { prompt: 'Place an iron block.' }) },
            { match: 'Code generation started', respond: '```\nawait skills.placeBlock(bot, ' },
            { match: 'never closed', respond: code(`await skills.placeBlock(bot, 'iron_block', ${xyz(at(5, 0, 2))});`) },
            { match: 'Agent wrote this code', respond: 'Placed the iron.' },
        ],
        run: async ({ agent, expectBlock }) => {
            agent.say('place some iron');
            await agent.expectOutput(/Placed the iron/, 30000);
            await expectBlock(5, 0, 2, 'iron_block');
        }
    },
    {
        name: 'asks for new code when the code throws, and shows the error',
        rules: ({ at }) => [
            { match: 'place some coal', respond: use('newAction', { prompt: 'Place a coal block.' }) },
            { match: 'Code generation started', respond: code('await skills.wait(bot, 10);\nthrow new Error("the first try always fails");') },
            { match: 'THREW ERROR: Error: the first try always fails', respond: code(`await skills.placeBlock(bot, 'coal_block', ${xyz(at(5, 0, 2))});`) },
            { match: 'Agent wrote this code', respond: 'Placed the coal.' },
        ],
        run: async ({ agent, expectBlock }) => {
            agent.say('place some coal');
            await agent.expectOutput(/Placed the coal/, 30000);
            await expectBlock(5, 0, 2, 'coal_block');
        }
    },
    {
        name: 'rejects code that calls a skill that does not exist',
        rules: () => [
            { match: 'teleport home', respond: use('newAction', { prompt: 'Teleport home.' }) },
            { match: 'Code generation started', respond: code('await skills.teleportHome(bot);') },
            { match: 'These functions do not exist:\\s*skills.teleportHome', respond: code("await skills.wait(bot, 10);\nlog(bot, 'There is no such skill.');") },
            { match: 'There is no such skill', respond: 'I can not teleport.' },
        ],
        run: async ({ agent }) => {
            agent.say('teleport home');
            await agent.expectOutput(/I can not teleport/, 30000);
        }
    },
    {
        name: 'stops code that would never end, and keeps running',
        rules: () => [
            { match: 'wait forever', respond: use('newAction', { prompt: 'Wait forever.' }) },
            { match: 'Code generation started', respond: code('while (true) {\n    await skills.wait(bot, 200);\n}') },
        ],
        run: async ({ agent, readLog }) => {
            agent.say('wait forever');
            await agent.untilAction('action:newAction');
            agent.command('!stop');
            await agent.expectOutput(/Agent stopped/, 15000);
            await agent.untilIdle();
            agent.outputs.length = 0;
            agent.command('!stats');
            await agent.expectOutput(/STATS/);
            assert.ok(!/Restarting agent|exited with code/.test(readLog()), 'the agent process restarted');
        }
    },
    {
        name: 'saves the conversation so it survives a restart',
        rules: () => [{ match: 'remember the word', respond: 'I will remember marmalade.' }],
        run: async ({ agent }) => {
            agent.say('remember the word marmalade');
            await agent.expectOutput(/I will remember marmalade/);
            await sleep(500);
            const saved = JSON.parse(readFileSync(`./bots/${agent.name}/memory.json`, 'utf8'));
            const turns = saved.turns.map(turn => turn.content).join('\n');
            assert.match(turns, /remember the word marmalade/);
            assert.match(turns, /I will remember marmalade/);
        }
    },
    {
        name: 'collects blocks and crafts in survival',
        gamemode: 'survival',
        run: async ({ agent, fill }) => {
            await fill(5, 0, 2, 5, 1, 2, 'oak_log');
            agent.command('!collectBlocks("oak_log", 2)');
            // the second log can get mined on the way to the first, so check what it reports gaining
            await agent.expectOutput(/Collected \d oak_log\. Gained 2 oak_log/, 40000);
            agent.outputs.length = 0;
            agent.command('!craftRecipe("oak_planks", 2)');
            await agent.expectOutput(/crafted/i, 20000);
            await agent.untilIdle();
            assert.equal(agent.inventory.oak_planks, 8);
        }
    },
    {
        name: 'runs a list of commands from one answer, and stops it where one fails',
        gamemode: 'survival',
        rules: () => [
            { match: 'make a pickaxe', respond: list(['craftRecipe', { recipe_name: 'oak_planks', num: 3 }], ['craftRecipe', { recipe_name: 'crafting_table' }],
                ['craftRecipe', { recipe_name: 'stick' }], ['craftRecipe', { recipe_name: 'wooden_pickaxe' }], ['equip', { item_name: 'wooden_pickaxe' }]) },
            { match: '5 of 5, equip', respond: list(['craftRecipe', { recipe_name: 'iron_pickaxe' }], ['equip', { item_name: 'iron_pickaxe' }]) },
            { match: 'Stopped here: it did not work\\. Not run: equip', respond: 'I have no iron.' },
        ],
        run: async ({ agent, command }) => {
            await command(`/give ${agent.name} oak_log 3`);
            await sleep(500);
            agent.say('make a pickaxe');
            await agent.expectOutput(/I have no iron/, 40000);
            await agent.untilIdle();
            assert.equal(agent.inventory.wooden_pickaxe, 1);
            assert.ok(!agent.outputs.some(output => /equip item_name="iron_pickaxe"/.test(output)), 'it went on after a step that failed');
        }
    },
    {
        name: 'stops a list of commands at a block it can not get to',
        gamemode: 'survival',
        rules: () => [
            { match: 'go to the gold', respond: list(['goTo', { target: { block_type: 'gold_block' }, closeness: 1 }], ['equip', { item_name: 'stick' }]) },
            { match: 'Stopped here: it did not work\\. Not run: equip', respond: 'I can not get up there.' },
        ],
        run: async ({ agent, command, fill }) => {
            await fill(9, 7, 9, 9, 7, 9, 'gold_block');
            await command(`/give ${agent.name} stick`);
            await sleep(500);
            agent.say('go to the gold');
            await agent.expectOutput(/I can not get up there/, 60000);
        }
    },
    {
        name: 'plans its next command while it still walks, with a goal on',
        gamemode: 'survival',
        rules: ({ at }) => [
            { match: 'PLANNING AHEAD', respond: use('equip', { item_name: 'stick' }) },
            { match: 'Go on with your goal', respond: [use('goTo', { target: { block_loc: [at(12, 0, 12).x, at(12, 0, 12).y, at(12, 0, 12).z] }, closeness: 1 }), 'I have nothing left to do.'] },
            { match: 'quipped stick', respond: [use('endGoal'), 'That is all.'] },
        ],
        run: async ({ agent, command, readLog }) => {
            await command(`/give ${agent.name} stick`);
            await sleep(500);
            agent.command(`!goal("Fetch it ${agent.tag}")`);
            await agent.expectOutput(/endGoal/, 30000).finally(() => agent.command('!endGoal'));
            const log = readLog();
            const [asked, walked, equipped] = ['Mock model matched /PLANNING AHEAD/', 'Agent executed: !goTo', 'executing command: !equip'].map(text => log.indexOf(text));
            assert.ok(asked >= 0 && asked < walked, 'it was not asked for the next command during the walk');
            assert.ok(walked < equipped);
            assert.doesNotMatch(log.substring(walked, equipped), /Mock model/, 'it was asked again after the walk');
        }
    },
    {
        name: 'smelts without restarting, and can craft with what it smelted',
        gamemode: 'survival',
        run: async ({ agent, command, readLog }) => {
            await command(`/give ${agent.name} furnace 1`);
            await command(`/give ${agent.name} raw_iron 2`);
            await command(`/give ${agent.name} coal 1`);
            agent.command('!smeltItem("raw_iron", 2)');
            await agent.expectOutput(/Successfully smelted raw_iron, got 2 iron_ingot/, 60000);
            agent.outputs.length = 0;
            agent.command('!craftRecipe("shears", 1)');
            await agent.expectOutput(/Successfully crafted shears/, 20000);
            assert.ok(!/Restarting agent|exited with code/.test(readLog()), 'the agent process restarted');
        }
    },
    {
        name: 'smelts in the furnace it is given, not the nearest',
        gamemode: 'survival',
        run: async ({ agent, command, at }) => {
            const near = at(4, 0, 2), far = at(11, 0, 11);
            try {
                await command(`/setblock ${near.x} ${near.y} ${near.z} furnace`);
                await command(`/setblock ${far.x} ${far.y} ${far.z} furnace`);
                await command(`/give ${agent.name} raw_iron 1`);
                await command(`/give ${agent.name} coal 1`);
                agent.command(`!smeltItem("raw_iron", 1, "${far.x}, ${far.y}, ${far.z}")`);
                await agent.expectOutput(/Successfully smelted raw_iron, got 1 iron_ingot/, 60000);
                const p = agent.state.gameplay.position;
                const to = (block) => Math.hypot(p.x - block.x - 0.5, p.y - block.y, p.z - block.z - 0.5);
                assert.ok(to(far) < 5 && to(near) > 5, `it is ${to(far).toFixed(1)} from the furnace it was given and ${to(near).toFixed(1)} from the nearest`);
            } finally {
                await command(`/setblock ${near.x} ${near.y} ${near.z} air`);
                await command(`/setblock ${far.x} ${far.y} ${far.z} air`);
            }
        }
    },
    {
        name: 'loads a furnace with startSmelting, is free to go, is told when it is done, and never burns blaze rods',
        gamemode: 'survival',
        rules: () => [
            { match: 'smelt the iron', respond: 'On it.\n' + use('startSmelting', { item_name: 'raw_iron', num: 3 }) },
            { match: '3 iron_ingot done in the furnace', respond: 'It is done.\n' + use('collectSmelted') },
        ],
        run: async ({ agent, command, at }) => {
            const spot = at(4, 0, 2);
            try {
                await command(`/setblock ${xyz(spot).replaceAll(',', '')} furnace`);
                await command(`/give ${agent.name} blaze_rod 2`);
                await command(`/give ${agent.name} coal 1`);
                await command(`/give ${agent.name} raw_iron 3`);
                await sleep(500);
                const start = Date.now();
                agent.say('smelt the iron');
                await agent.expectOutput(/On it/, 5000);
                await waitFor(() => !agent.inventory.raw_iron, 8000, 'the iron to be in the furnace');
                await agent.untilIdle(5000);
                assert.ok(Date.now() - start < 10000, `it was held for ${Date.now() - start} ms`);
                agent.command('!stats');
                await agent.expectOutput(/Furnaces at work: 3 raw_iron at .* done in \d+ s/, 5000);
                agent.outputs.length = 0;
                agent.command(`!goTo("${xyz(at(12, 0, 12))}", 1)`);
                await agent.expectOutput(/reached/i, 15000);
                await agent.expectOutput(/It is done/, 45000);
                await waitFor(() => agent.inventory.iron_ingot === 3, 20000, 'the ingots to be fetched');
                assert.equal(agent.inventory.blaze_rod, 2);
                agent.outputs.length = 0;
                agent.command('!stats');
                assert.doesNotMatch(await agent.expectOutput(/STATS/, 5000), /Furnaces at work/);
            } finally {
                await command(`/setblock ${xyz(spot).replaceAll(',', '')} air`);
            }
        }
    },
    {
        name: 'startSmelting shares items out over furnaces it carries, mixes fuels, and takes the furnaces along again',
        gamemode: 'survival',
        run: async ({ agent, command }) => {
            await command(`/give ${agent.name} stone_pickaxe 1`);
            await command(`/give ${agent.name} furnace 2`);
            await command(`/give ${agent.name} oak_planks 1`);
            await command(`/give ${agent.name} birch_log 3`);
            await command(`/give ${agent.name} beef 4`);
            await sleep(500);
            agent.command('!startSmelting("beef", 4, 2)');
            // two items take 400 ticks: a plank burns 300 and a log as long
            const said = await agent.expectOutput(/Go on with something else/, 20000);
            assert.equal(said.match(/Smelting 2 beef into cooked_beef/g)?.length, 2, said);
            assert.match(said, /1 oak_planks and 1 birch_log/);
            await sleep(21000);
            agent.outputs.length = 0;
            agent.command('!collectSmelted');
            await agent.expectOutput(/Collected 4 cooked_beef\./, 30000);
            await waitFor(() => agent.inventory.furnace === 2 && agent.inventory.cooked_beef === 4, 5000, 'the furnaces and the beef to be carried');
        }
    },
    {
        name: 'a smeltItem that is called off leaves the furnace at work, and a restart remembers it',
        gamemode: 'survival',
        run: async ({ agent, command, at, readLog }) => {
            const spot = at(4, 0, 2);
            try {
                await command(`/setblock ${xyz(spot).replaceAll(',', '')} furnace`);
                await command(`/give ${agent.name} coal 1`);
                await command(`/give ${agent.name} raw_iron 3`);
                await sleep(500);
                agent.command('!smeltItem("raw_iron", 3)');
                await sleep(5000);
                agent.command('!stop');
                await agent.untilIdle(10000);
                agent.command('!restart');
                await waitFor(() => /Restored 1 furnace\(s\) at work/.test(readLog()), 30000, 'the agent to come back and remember');
                await sleep(4000);
                await agent.untilIdle(30000);
                agent.outputs.length = 0;
                agent.command('!stats');
                await agent.expectOutput(/Furnaces at work: 3 (raw_iron|iron_ingot)/, 10000);
                // before the last ten seconds it says how long, and does not stand and wait
                for (let i = 0; i < 8 && !agent.outputs.some(output => /Collected/.test(output)); i++) {
                    agent.command('!collectSmelted');
                    await sleep(1000);
                    await agent.untilIdle(15000);
                    await sleep(3000);
                }
                await agent.expectOutput(/Collected 3 iron_ingot/, 1000);
                assert.equal(agent.inventory.iron_ingot, 3);
            } finally {
                await command(`/setblock ${xyz(spot).replaceAll(',', '')} air`);
            }
        }
    },
    {
        name: 'a smeltItem that was called off and is given again stays with its furnace and brings what it made',
        gamemode: 'survival',
        run: async ({ agent, command, at }) => {
            const spot = at(4, 0, 2);
            try {
                await command(`/setblock ${xyz(spot).replaceAll(',', '')} furnace`);
                await command(`/give ${agent.name} coal 1`);
                await command(`/give ${agent.name} raw_iron 2`);
                await sleep(500);
                agent.command('!smeltItem("raw_iron", 2)');
                await sleep(3000);
                agent.command('!stop');
                await agent.untilIdle(10000);
                agent.command('!smeltItem("raw_iron", 2)');
                await agent.expectOutput(/Collected 2 iron_ingot/, 35000);
                await agent.untilIdle(5000);
                assert.equal(agent.inventory.iron_ingot, 2);
                agent.command('!smeltItem("raw_iron", 2)');
                await agent.expectOutput(/do not have enough raw_iron/, 5000);
            } finally {
                await command(`/setblock ${xyz(spot).replaceAll(',', '')} air`);
            }
        }
    },
    {
        name: 'places a block from its inventory in survival',
        gamemode: 'survival',
        run: async ({ agent, command, at, expectBlock }) => {
            await command(`/give ${agent.name} cobblestone 4`);
            agent.command(`!fillBlocks("cobblestone", ${xyz(at(4, 0, 2))}, ${xyz(at(4, 0, 3))})`);
            await agent.expectOutput(/Filled 2 of 2 blocks/);
            await expectBlock(4, 0, 3, 'cobblestone');
            await agent.untilIdle();
            assert.equal(agent.inventory.cobblestone, 2);
        }
    },
    {
        name: 'puts several items in a chest with one command, and takes some back',
        gamemode: 'survival',
        rules: () => [
            { match: 'store your things', respond: 'Storing them.\n' + use('putInChest', { items: { cobblestone: 10, coal: 3 } }) },
            { match: /put 10 cobblestone in the chest[\s\S]*put 3 coal in the chest/, respond: 'Both are stored.' },
        ],
        run: async ({ agent, command, fill }) => {
            await fill(4, 0, 2, 4, 0, 2, 'chest');
            await command(`/give ${agent.name} cobblestone 12`);
            await command(`/give ${agent.name} coal 3`);
            agent.say('store your things');
            const said = await agent.expectOutput(/Storing them/);
            assert.equal(said, 'Storing them. *putInChest items=10 cobblestone, 3 coal*');
            await agent.expectOutput(/Both are stored/, 30000);
            await agent.untilIdle();
            assert.equal(agent.inventory.cobblestone, 2);
            assert.equal(agent.inventory.coal, undefined);
            agent.outputs.length = 0;
            // the old syntax, as a player types it: pairs of item and count
            agent.command('!takeFromChest("coal", 2, "cobblestone", 4)');
            await agent.expectOutput(/took 2 coal from the chest[\s\S]*took 4 cobblestone from the chest/, 30000);
            await agent.untilIdle();
            assert.equal(agent.inventory.cobblestone, 6);
            assert.equal(agent.inventory.coal, 2);
        }
    },
    {
        name: 'memory: keeps the chest it used and a named place, and goes back there',
        gamemode: 'survival',
        run: async ({ agent, command, at, fill }) => {
            await fill(4, 0, 2, 4, 0, 2, 'chest');
            await command(`/give ${agent.name} cobblestone 12`);
            agent.command('!putInChest("cobblestone", 10)');
            await agent.expectOutput(/put 10 cobblestone in the chest/, 30000);
            const chest = at(4, 0, 2);
            const facts = () => JSON.parse(readFileSync(`./bots/${agent.name}/facts.json`, 'utf8'));
            const kept = await waitFor(() => Object.values(facts().places).find(place => place.kind === 'chest' && place.x === chest.x && place.z === chest.z), 5000, 'the chest to be written down');
            assert.deepEqual([kept.y, kept.dimension, kept.items], [chest.y, agent.state.gameplay.dimension, { cobblestone: 10 }]);
            const far = at(12, 0, 12);
            agent.command(`!rememberPlace("far corner", "a test", "${far.x}, ${far.y}, ${far.z}")`);
            await agent.expectOutput(/Remembered far corner/);
            agent.command('!goToPlace("Far Corner")');
            await waitFor(() => {
                const p = agent.state.gameplay.position;
                return Math.hypot(p.x - far.x - 0.5, p.z - far.z - 0.5) < 3;
            }, 30000, 'the agent to be at the place');
        }
    },
    {
        name: 'memory: is told of its death once it has respawned, with where it is and what it lost',
        gamemode: 'survival',
        rules: () => [
            { match: 'hold on to your iron', respond: 'I hold it.' },
            { match: /You died: .*It was at .* in \w+, and is death .* You have respawned at .* with 20 health, carrying nothing\. You had .*5 iron_ingot/.source, respond: 'I died, and I know what I lost.' },
        ],
        run: async ({ agent, command, at }) => {
            await command('/gamerule keepInventory false'); // the challenges leave it on in a shared world
            await command(`/give ${agent.name} iron_ingot 5`);
            await command(`/item replace entity ${agent.name} armor.head with iron_helmet`);
            agent.say('hold on to your iron');
            await agent.expectOutput(/I hold it/);
            await sleep(1200);
            const home = at(2, 0, 2), dimension = agent.state.gameplay.dimension; // not always the overworld: the platform is where skill_tester was left
            await command(`/kill ${agent.name}`);
            await agent.expectOutput(/I died, and I know what I lost/, 15000);
            const death = JSON.parse(readFileSync(`./bots/${agent.name}/facts.json`, 'utf8')).deaths.at(-1);
            assert.deepEqual([death.x, death.y, death.z, death.dimension], [home.x, home.y, home.z, dimension]);
            assert.deepEqual(death.items, { iron_ingot: 5, iron_helmet: 1 });
            assert.match(death.cause, new RegExp(agent.name));
        }
    },
    {
        name: 'memory: writes down both ends of a nether portal, and the way into the End',
        gamemode: 'creative', // goes through at once
        run: async ({ agent, command, at, fill }) => {
            const places = () => Object.values(JSON.parse(readFileSync(`./bots/${agent.name}/facts.json`, 'utf8')).places).filter(place => place.kind === 'portal');
            const gate = at(8, 1, 8), home = at(2, 0, 2);
            try {
                await fill(7, 0, 8, 10, 4, 8, 'obsidian');
                await fill(8, 1, 8, 9, 3, 8, 'nether_portal[axis=x]');
                await command(`/tp ${agent.name} ${gate.x + 0.5} ${gate.y} ${gate.z + 0.5}`);
                const there = await waitFor(() => places().find(place => place.dimension === 'the_nether'), 40000, 'the far end to be written down');
                assert.equal(there.leads.dimension, 'overworld');
                assert.ok(Math.hypot(there.leads.x - gate.x, there.leads.z - gate.z) < 3, JSON.stringify(there));
                const here = places().find(place => place.dimension === 'overworld');
                assert.deepEqual([here.leads.x, here.leads.y, here.leads.z], [there.x, there.y, there.z]);
            } finally {
                await command(`/tp ${agent.name} ${home.x + 0.5} ${home.y} ${home.z + 0.5}`);
                await fill(7, 0, 8, 10, 4, 8, 'air');
            }
            await sleep(3000);
            const end = at(11, 0, 11);
            try {
                await fill(11, 0, 11, 11, 0, 11, 'end_portal');
                await command(`/tp ${agent.name} ${end.x + 0.5} ${end.y + 1} ${end.z + 0.5}`);
                const way = await waitFor(() => places().find(place => /END portal/.test(place.note ?? '')), 30000, 'the way into the End to be written down');
                assert.ok(Math.hypot(way.x - end.x, way.z - end.z) < 3, JSON.stringify(way));
            } finally {
                await fill(11, 0, 11, 11, 0, 11, 'air');
                await command(`/tp ${agent.name} ${home.x + 0.5} ${home.y} ${home.z + 0.5}`);
                await sleep(2000);
            }
        }
    },
    {
        name: 'fights a zombie when it is healthy',
        gamemode: 'survival',
        modes: ['aggression'],
        run: async ({ agent, command, at, fill }) => {
            await command(`/give ${agent.name} stone_sword`);
            // a roof, so the zombie does not burn in daylight before the agent notices it
            await fill(6, 3, 2, 6, 3, 2, 'stone');
            await command(`/summon zombie ${at(6, 0, 2).x + 0.5} ${at(6, 0, 2).y} ${at(6, 0, 2).z + 0.5} {NoAI:1b}`);
            await agent.expectOutput(/Fighting zombie/, 15000);
        }
    },
    {
        name: 'gets away from a zombie when it is badly hurt',
        gamemode: 'survival',
        modes: ['self_preservation', 'self_defense', 'aggression'],
        run: async ({ agent, command, at, fill }) => {
            // in three blows, none of which is most of what it has left: that is another reaction ("I'm dying!").
            // A second blow within half a second of the first does nothing, and health must not come back between
            for (const rule of ['natural_health_regeneration', 'naturalRegeneration']) await command(`/gamerule ${rule} false`); // the new name and the old
            try {
                for (const blow of [6, 5, 4]) {
                    await command(`/damage ${agent.name} ${blow}`);
                    await sleep(1100);
                }
                await fill(6, 3, 2, 6, 3, 2, 'stone');
                await command(`/summon zombie ${at(6, 0, 2).x + 0.5} ${at(6, 0, 2).y} ${at(6, 0, 2).z + 0.5} {NoAI:1b}`);
                await agent.expectOutput(/Too hurt to fight/, 15000);
                assert.ok(!agent.outputs.some(output => /Fighting zombie/.test(output)), 'it fought anyway');
            } finally {
                for (const rule of ['natural_health_regeneration', 'naturalRegeneration']) await command(`/gamerule ${rule} true`); // the new name and the old
            }
        }
    },
    {
        name: 'with aggression off, does not go to a zombie and hits one that is in reach',
        gamemode: 'survival',
        modes: ['self_preservation', 'self_defense'],
        run: async ({ agent, command, at, fill, bot }) => {
            await command(`/give ${agent.name} stone_sword`);
            await fill(1, 3, 1, 7, 3, 3, 'stone');
            const far = at(6, 0, 2), near = at(3, 0, 2);
            try {
                await command(`/summon zombie ${far.x + 0.5} ${far.y} ${far.z + 0.5} {NoAI:1b,Tags:["test_zombie"]}`);
                await sleep(5000);
                assert.ok(!agent.outputs.some(output => /Fighting zombie/.test(output)), 'it went to fight with aggression off');
                await command(`/summon zombie ${near.x + 0.5} ${near.y} ${near.z + 0.5} {NoAI:1b,Tags:["test_zombie","test_near"]}`);
                await sleep(6000);
                assert.ok(!agent.outputs.some(output => /Fighting zombie/.test(output)), 'it went to fight with aggression off');
                const seen = Object.values(bot.entities).find(entity => entity.name === 'zombie' && entity.position.distanceTo(near) < 1.5);
                assert.ok(!seen || seen.metadata[9] < 20, `the zombie in reach was not hit, its health is ${seen?.metadata[9]}`);
            } finally {
                await command('/kill @e[tag=test_zombie]');
            }
        }
    },
    {
        name: 'raises its shield to a skeleton that shoots at it',
        gamemode: 'survival',
        modes: ['self_defense'],
        run: async ({ agent, command, at, fill, bot }) => {
            await command(`/item replace entity ${agent.name} weapon.offhand with shield`);
            await fill(1, 3, 1, 12, 3, 3, 'stone');
            const spot = at(10, 0, 2);
            try {
                // it stands where it is and shoots: Silent, and no way to walk
                await command(`/summon skeleton ${spot.x + 0.5} ${spot.y} ${spot.z + 0.5} {Tags:["test_skeleton"],equipment:{mainhand:{id:"minecraft:bow"}},attributes:[{id:"minecraft:movement_speed",base:0}]}`);
                // the tester sees the agent's hand in use (the shield up) while the skeleton draws, several times over
                let raised = 0;
                for (let i = 0; i < 100; i++) {
                    await sleep(100);
                    const seen = bot.players[agent.name]?.entity;
                    if (seen && ((seen.metadata?.[8] ?? 0) & 1)) raised++;
                }
                assert.ok(raised > 10, `the shield was up for ${raised} of 100 looks`);
                assert.ok((bot.players[agent.name]?.entity?.metadata?.[9] ?? 20) >= 17, `it was hurt behind its shield: health ${bot.players[agent.name]?.entity?.metadata?.[9]}`);
            } finally {
                await command('/kill @e[tag=test_skeleton]');
                await command('/kill @e[type=arrow,distance=..40]');
            }
        }
    },
    {
        name: 'eats to heal after its shield was up for an archer that is gone',
        gamemode: 'survival',
        modes: ['self_defense'],
        run: async ({ agent, command, at, fill, bot }) => {
            await command(`/item replace entity ${agent.name} weapon.offhand with shield`);
            await command(`/give ${agent.name} bread 8`);
            await fill(1, 3, 1, 12, 3, 3, 'stone');
            const spot = at(10, 0, 2);
            try {
                await command(`/summon skeleton ${spot.x + 0.5} ${spot.y} ${spot.z + 0.5} {Tags:["test_skeleton"],equipment:{mainhand:{id:"minecraft:bow"}},attributes:[{id:"minecraft:movement_speed",base:0}]}`);
                await waitFor(() => ((bot.players[agent.name]?.entity?.metadata?.[8] ?? 0) & 1), 15000, 'the shield to go up');
            } finally {
                await command('/kill @e[tag=test_skeleton]');
                await command('/kill @e[type=arrow,distance=..40]');
            }
            // on only now: with the archer there it would have run from it
            await sleep(1500);
            agent.command('!setMode("self_preservation", true)');
            // hungry enough that health does not come back by itself, then hurt
            await command(`/effect give ${agent.name} hunger 5 200 true`); // through the 20 of saturation it starts with, and five more
            await sleep(5500);
            await command(`/damage ${agent.name} 9`); // under what it eats at, and not a blow to run from
            await agent.expectOutput(/Eating to heal/, 15000);
            // the meal is eaten: the server ignores a meal while it still has the shield up
            await waitFor(() => agent.inventory.bread < 8, 12000, 'the agent to eat its bread');
        }
    },
    {
        name: 'with aggression off, leaves a magma cube alone and only swipes at one in reach',
        gamemode: 'survival',
        modes: ['self_defense'],
        run: async ({ agent, command, at, bot }) => {
            // bare hands: a swipe does one point, and the cube outlasts the test
            const spot = at(4, 0, 2);
            try {
                await command(`/summon magma_cube ${spot.x + 0.5} ${spot.y} ${spot.z + 0.5} {NoAI:1b,Size:3,Tags:["test_cube"]}`);
                await sleep(5000);
                assert.ok(!agent.outputs.some(output => /magma/.test(output)), 'it took on a magma cube that had not hurt it');
                // the swipes land all the same: the cube has lost health
                const seen = Object.values(bot.entities).find(entity => entity.name === 'magma_cube' && entity.position.distanceTo(spot) < 2);
                assert.ok(seen, 'the tester does not see the cube');
                assert.ok(seen.metadata[9] < 16, `the cube in reach was not swiped at, its health is ${seen.metadata[9]}`);
            } finally {
                // shrunk first: a cube that is killed at this size leaves smaller ones behind, without the tag
                await command('/execute as @e[tag=test_cube] run data merge entity @s {Size:0}');
                await command('/kill @e[tag=test_cube]');
            }
        }
    },
    {
        name: 'with aggression on, fights a magma cube that is near and has not hurt it',
        gamemode: 'survival',
        modes: ['self_defense', 'aggression'],
        run: async ({ agent, command, at }) => {
            const spot = at(6, 0, 2);
            try {
                await command(`/summon magma_cube ${spot.x + 0.5} ${spot.y} ${spot.z + 0.5} {NoAI:1b,Size:3,Tags:["test_cube"]}`);
                await agent.expectOutput(/Fighting magma_cube/, 15000);
            } finally {
                // shrunk first: a cube that is killed at this size leaves smaller ones behind, without the tag
                await command('/execute as @e[tag=test_cube] run data merge entity @s {Size:0}');
                await command('/kill @e[tag=test_cube]');
            }
        }
    },
    {
        name: 'gets out of sight of a blaze that hits it from far off, when idle',
        gamemode: 'survival',
        modes: ['self_preservation', 'self_defense'],
        run: async ({ agent, command, at }) => {
            await command(`/give ${agent.name} stone_sword`);
            // a blow from the test before this one is not to count as the blaze's
            await sleep(5500);
            // 26 blocks off: further than a shooter was looked for, and no fight is picked with it before the hit
            await command(`/summon blaze ${at(28, 1, 2).x + 0.5} ${at(28, 1, 2).y} ${at(28, 1, 2).z + 0.5} {NoAI:1b,Tags:["far_blaze"]}`);
            await sleep(4000);
            assert.ok(!agent.outputs.some(output => /blaze/.test(output)), 'it answered a blaze that had not hurt it');
            await command(`/damage ${agent.name} 2`);
            try {
                await agent.expectOutput(/blaze is shooting at me from far off/, 15000);
            } finally {
                await command('/kill @e[tag=far_blaze]');
            }
        }
    },
    {
        name: 'comes up for air when an action keeps it under water',
        gamemode: 'survival',
        modes: ['self_preservation'],
        rules: () => [
            { match: 'hold your breath', respond: use('newAction', { prompt: 'Sit on the bottom of the pool.' }) },
            // the mode makes an idle bot float, so the action has to keep undoing that to stay down
            { match: 'Code generation started', respond: code(`const sink = () => bot.setControlState('jump', false);\nbot.on('physicsTick', sink);\ntry {\n    for (let i = 0; i < 600; i++) {\n        await skills.wait(bot, 100);\n    }\n} finally {\n    bot.removeListener('physicsTick', sink);\n}`) },
        ],
        run: async ({ agent, fill, teleport, at }) => {
            await fill(4, 0, 4, 10, 5, 10, 'stone');
            await fill(5, 1, 5, 9, 5, 9, 'water');
            await teleport(7, 1, 7, agent.name);
            agent.say('hold your breath');
            await agent.expectOutput(/running out of air/, 40000);
            // it should be back at the surface well before it would have drowned
            await waitFor(() => agent.state.gameplay.position.y >= at(7, 4, 7).y, 15000, 'the agent to reach the surface');
            assert.ok(agent.state.gameplay.health >= 16, `health dropped to ${agent.state.gameplay.health}`);
        }
    },
    {
        name: 'carries on with what it was doing after self_preservation interrupts it',
        gamemode: 'survival',
        modes: ['self_preservation'],
        rules: () => [
            { match: 'gather six logs', respond: use('collectBlocks', { type: 'oak_log', num: 6 }) },
            // a mode that cuts an action short tells the model so, and the model is what picks the action up again
            { match: 'was interrupted by self_preservation', respond: 'Back to the logs.\n' + use('collectBlocks', { type: 'oak_log', num: 6 }) },
        ],
        run: async ({ agent, fill, command, block }) => {
            // in the middle of the site: a drop knocked off the edge of the platform is a log the test can never count
            await fill(6, 0, 7, 8, 0, 8, 'oak_log');
            const logs = [6, 7, 8].flatMap(x => [7, 8].map(z => [x, 0, z]));
            await waitFor(() => logs.every(spot => block(...spot)?.name === 'oak_log'), 5000, 'the six logs to stand');
            agent.say('gather six logs');
            // the first log broken, not the first picked up: an agent that leaves the drops lying and fetches them
            // in one round has all six at once, and there is nothing left to interrupt
            await waitFor(() => logs.some(spot => block(...spot)?.name !== 'oak_log'), 40000, 'the agent to break its first log');
            await command(`/damage ${agent.name} 17`);
            await agent.expectOutput(/dying/, 10000);
            await agent.expectOutput(/Back to the logs/, 40000);
            await waitFor(() => agent.inventory.oak_log >= 6, 90000, 'the agent to have all six logs');
        }
    },
    {
        name: 'gives the model a turn when a zombie beats it during a long command',
        gamemode: 'survival',
        modes: ['self_preservation'],
        rules: () => [
            { match: 'wait here', respond: use('stay', { seconds: 90 }) },
            { match: 'stay was stopped because you are in danger[^]*by zombie', respond: 'Something is hitting me.' },
        ],
        run: async ({ agent, command, at }) => {
            const spot = at(7, 0, 2);
            agent.say('wait here');
            await agent.untilAction('action:stay');
            await command(`/summon zombie ${spot.x + 0.5} ${spot.y} ${spot.z + 0.5} {Tags:["test_wake"],equipment:{head:{id:"minecraft:leather_helmet"}}}`);
            try {
                await agent.expectOutput(/Something is hitting me/, 30000);
                assert.ok(agent.state.gameplay.health >= 9, `health was ${agent.state.gameplay.health} by then`);
            } finally {
                await command('/kill @e[tag=test_wake]');
            }
        }
    },
    {
        name: 'gives the model a turn when mobs gather round a program that paused its modes',
        gamemode: 'survival',
        modes: ['self_preservation'],
        rules: () => [
            { match: 'count the stars', respond: use('newAction', { prompt: 'Count the stars.' }) },
            { match: 'Code generation started', respond: code("for (const mode of ['self_preservation', 'self_defense', 'aggression', 'cowardice', 'unstuck']) bot.modes.pause(mode);\nlog(bot, 'one star so far');\nawait bot.waitForTicks(2000);") },
            { match: 'newAction was stopped because you are in danger[^]*3 zombie[^]*one star so far', respond: 'They are all around me.' },
        ],
        run: async ({ agent, command, at, readLog }) => {
            agent.say('count the stars');
            await waitFor(() => /Executing code\.\.\./.test(readLog()), 20000, 'the program to start');
            await sleep(500);
            for (const [x, z] of [[7, 2], [2, 7], [6, 6]])
                await command(`/summon zombie ${at(x, 0, z).x + 0.5} ${at(x, 0, z).y} ${at(x, 0, z).z + 0.5} {NoAI:1b,Tags:["test_wake"]}`);
            try {
                await agent.expectOutput(/They are all around me/, 8000);
                assert.ok(!/Restarting agent|exited with code/.test(readLog()), 'the agent process restarted');
            } finally {
                await command('/kill @e[tag=test_wake]');
            }
        }
    },
    {
        name: 'gives the model a turn when a creeper comes close, and only one',
        gamemode: 'survival',
        modes: ['self_preservation'],
        rules: () => [
            { match: 'wait here', respond: use('stay', { seconds: 90 }) },
            { match: 'in danger[^]*a creeper is 4 blocks away', respond: 'I trust this creeper.\n' + use('stay', { seconds: 90 }) },
            { match: 'INTERRUPTED', respond: 'Woken again.' },
        ],
        run: async ({ agent, command, at }) => {
            const spot = at(6, 0, 2);
            agent.say('wait here');
            await agent.untilAction('action:stay');
            await command(`/summon creeper ${spot.x + 0.5} ${spot.y} ${spot.z + 0.5} {NoAI:1b,Tags:["test_wake"]}`);
            try {
                await agent.expectOutput(/I trust this creeper/, 10000);
                await sleep(12000);
                assert.ok(!agent.outputs.some(output => /Woken again/.test(output)), 'woken twice for the same creeper');
                assert.equal(agent.state.action.current, 'action:stay');
            } finally {
                await command('/kill @e[tag=test_wake]');
            }
        }
    },
    {
        name: 'gives the model a turn when a zombie beats it at the furnace',
        gamemode: 'survival',
        modes: ['self_preservation'],
        rules: () => [
            { match: 'make iron', respond: use('smeltItem', { item_name: 'raw_iron', num: 8 }) },
            { match: 'smeltItem was stopped because you are in danger[^]*by zombie', respond: 'Leaving the furnace.' },
        ],
        run: async ({ agent, command, at, readLog }) => {
            for (const item of ['furnace 1', 'raw_iron 8', 'coal 2']) await command(`/give ${agent.name} ${item}`);
            agent.say('make iron');
            await waitFor(() => !agent.inventory.raw_iron && !agent.inventory.furnace, 20000, 'the iron to be in the furnace');
            const spot = at(5, 0, 2);
            await command(`/summon zombie ${spot.x + 0.5} ${spot.y} ${spot.z + 0.5} {Tags:["test_wake"],equipment:{head:{id:"minecraft:leather_helmet"}}}`);
            try {
                await agent.expectOutput(/Leaving the furnace/, 30000);
                assert.ok(agent.state.gameplay.health >= 9, `health was ${agent.state.gameplay.health} by then`);
                assert.ok(!/Restarting agent|exited with code/.test(readLog()), 'the agent process restarted');
            } finally {
                await command('/kill @e[tag=test_wake]');
            }
        }
    },
    {
        name: 'gives the model a turn when a program that paused its modes runs out of air, and comes up',
        gamemode: 'survival',
        modes: ['self_preservation'],
        rules: () => [
            // paused by a program, the mode still has the bot float and look for air (sandbox.js): so there is a roof here
            { match: 'look at the fish', respond: use('newAction', { prompt: 'Look at the fish.' }) },
            { match: 'Code generation started', respond: code("bot.modes.pause('self_preservation');\nbot.setControlState('jump', false);\nlog(bot, 'no fish so far');\nawait bot.waitForTicks(2000);") },
            { match: 'newAction was (stopped because you are in danger|interrupted by self_preservation)[^]*no fish so far', respond: 'I need to breathe.' },
        ],
        run: async ({ agent, command, at, fill, readLog }) => {
            await fill(4, 0, 4, 10, 5, 10, 'glass');
            await fill(5, 0, 5, 9, 5, 9, 'water');
            await fill(5, 6, 5, 9, 6, 9, 'glass');
            await fill(5, 6, 5, 5, 6, 5, 'air');
            const bottom = at(7, 0, 7);
            await command(`/tp ${agent.name} ${bottom.x + 0.5} ${bottom.y} ${bottom.z + 0.5}`);
            agent.say('look at the fish');
            await agent.expectOutput(/I need to breathe/, 45000);
            await sleep(3000);
            assert.ok(agent.state.gameplay.health >= 18, `health was ${agent.state.gameplay.health}`);
            assert.ok(!/Agent died|Restarting agent|exited with code/.test(readLog()), 'it died or restarted');
        }
    },
    {
        name: 'gives up on a goal it can not reach instead of hanging',
        gamemode: 'survival',
        run: async ({ agent, fill, at }) => {
            await fill(6, 0, 6, 10, 4, 10, 'bedrock hollow');
            agent.command(`!goTo("${xyz(at(8, 1, 8))}", 0)`);
            await agent.expectOutput(/Pathfinding stopped|Unable to reach|Path not found/, 60000);
            await agent.untilIdle(60000);
        }
    },
    {
        name: 'follows an entity for a number of seconds, and a player until it is stopped',
        modes: ['item_collecting'],
        run: async ({ agent, command, at, bot }) => {
            const spot = at(7, 1, 7);
            await command(`/summon cow ${spot.x} ${spot.y} ${spot.z} {NoAI:1b,Tags:["follow_test"]}`);
            try {
                // what lies near is picked up, once the bot is close to what it follows
                const drop = at(2, 1, 8); // off the way to the cow: it is gone for once the bot is up with the cow
                await command(`/summon item ${drop.x} ${drop.y} ${drop.z} {Item:{id:"minecraft:emerald",count:1}}`);
                agent.command('!follow("cow", 12, 2)');
                await agent.expectOutput(/actively following cow \(entity \d+\) for 12 seconds/);
                // picked up while it follows, well before the time is up and the idle bot's mode could do it
                await waitFor(() => agent.inventory.emerald >= 1, 9000, 'the emerald to be picked up while following');
                // it ends by itself when the time is up, and is not taken up again
                await agent.expectOutput(/Followed cow \(entity \d+\) for 1[23] seconds/, 20000);
                await agent.untilIdle(10000);
                // with no time limit it goes on until it is stopped
                agent.command(`!follow("${bot.username}", -1)`);
                await agent.untilAction('action:follow');
                agent.command('!stop');
                await agent.untilIdle(10000);
                // nothing there to follow is said, not thrown
                agent.command('!follow("warden", 5)');
                await agent.expectOutput(/warden/i);
                await agent.untilIdle(10000);
            } finally {
                await command('/kill @e[tag=follow_test]');
            }
        }
    },
    {
        name: 'three bots that running water keeps pushing together stop making room for each other',
        gamemode: 'survival',
        modes: ['elbow_room'],
        extras: 2,
        run: async ({ agent, extras, fill, command, teleport, readLog }) => {
            // a trench in bedrock, one wide and four deep, with water running down it to a dead end: no way out,
            // and whoever moves up it is carried back onto the others
            await fill(3, 0, 6, 12, 4, 8, 'bedrock');
            await fill(4, 1, 7, 11, 4, 7, 'air');
            await fill(4, 1, 7, 4, 1, 7, 'water');
            await sleep(2500); // the water has run to the end
            const all = [agent, ...extras];
            for (const [i, one] of all.entries()) {
                await command(`/gamemode survival ${one.name}`);
                await teleport(7 + i, 2, 7, one.name);
            }
            for (const extra of extras) extra.command('!setMode("elbow_room", true)');
            const moves = () => [readLog(), ...extras.map(extra => extra.readLog())]
                .map(log => (log.match(/Mode elbow_room finished/g) ?? []).length).reduce((a, b) => a + b, 0);
            // they do try: three moves each is what the mode allows before it rests
            await waitFor(() => moves() >= 3, 20000, 'the bots to try to make room');
            await sleep(15000);
            // and then they stay as they are. Without the rest it is some thirty moves in these twenty seconds
            const before = moves();
            await sleep(20000);
            assert.ok(moves() - before <= 3, `they made ${moves() - before} more moves in twenty seconds, ${moves()} in all`);
        }
    },
    {
        name: 'program: one that hangs is stopped in seconds with the line, and the next one runs',
        gamemode: 'survival',
        rules: () => [
            { match: 'open the vault', respond: use('newAction', { prompt: 'Open the vault.' }) },
            { match: 'try the other way', respond: use('newAction', { prompt: 'The other way.' }) },
            { match: 'Code generation started', respond: [
                code(`log(bot, 'at the vault');\nawait new Promise(resolve => bot.once('vault_open', resolve));\nlog(bot, 'in');`),
                code(`await skills.wait(bot, 100);\nlog(bot, 'the other way worked');`),
            ] },
            { match: 'YOUR PROGRAM WAS STOPPED[\\s\\S]*line 2: await new Promise', respond: 'It hung on line 2.' },
            { match: 'the other way worked', respond: 'That did it.' },
        ],
        run: async ({ agent, readLog }) => {
            const began = Date.now();
            agent.say('open the vault');
            await agent.expectOutput(/It hung on line 2/, 40000);
            const took = (Date.now() - began) / 1000;
            assert.ok(took > 19 && took < 32, `stopped after ${took.toFixed(1)} s`);
            await agent.untilIdle();
            agent.say('try the other way');
            await agent.expectOutput(/That did it/, 20000);
            assert.ok(!/Restarting agent|exited with code/.test(readLog()), 'the agent process restarted');
        }
    },
    {
        name: 'program: slow work on one spot is not taken for a stall',
        gamemode: 'survival',
        rules: ({ at }) => [
            { match: 'do the slow work', respond: use('newAction', { prompt: 'Break the iron block by hand, then smelt.' }) },
            // an iron block takes a bare hand 25 s, and three items take a furnace 30 s
            { match: 'Code generation started', respond: code(`const pos = new Vec3(${xyz(at(3, 0, 2))});\nawait bot.dig(bot.blockAt(pos));\nlog(bot, 'broken: ' + (bot.blockAt(pos).name === 'air'));\nlog(bot, 'smelted: ' + await skills.smeltItem(bot, 'raw_iron', 3));`) },
            { match: 'broken: true[\\s\\S]*smelted: true', respond: 'All done, slowly.' },
            { match: 'YOUR PROGRAM WAS STOPPED', respond: 'It was cut short.' },
        ],
        run: async ({ agent, fill, command, at }) => {
            await fill(3, 0, 2, 3, 0, 2, 'iron_block');
            const furnace = at(2, 0, 4);
            await command(`/setblock ${furnace.x} ${furnace.y} ${furnace.z} furnace`);
            await command(`/give ${agent.name} raw_iron 3`);
            await command(`/give ${agent.name} coal 1`);
            await sleep(500);
            agent.say('do the slow work');
            assert.match(await agent.expectOutput(/All done, slowly|cut short/, 90000), /All done/);
        }
    },
    {
        name: 'senses: tells the model its facing, wear, air, and what hurt it from where',
        gamemode: 'survival',
        run: async ({ agent, command, at, fill, teleport }) => {
            await command(`/give ${agent.name} iron_pickaxe[damage=240]`);
            await command(`/summon zombie ${at(7, 0, 11).x + 0.5} ${at(7, 0, 11).y} ${at(7, 0, 11).z + 0.5} {NoAI:1b,PersistenceRequired:1b,Tags:["senses"],equipment:{head:{id:"stone",count:1}}}`);
            const stand = () => command(`/tp ${agent.name} ${at(7, 0, 7).x + 0.5} ${at(7, 0, 7).y} ${at(7, 0, 7).z + 0.5} 90 0`); // 90 is west
            await stand();
            await sleep(500);
            await command(`/damage ${agent.name} 5 minecraft:mob_attack by @e[tag=senses,limit=1]`);
            await sleep(700);
            await command(`/damage ${agent.name} 2 minecraft:cactus`);
            await stand(); // the blow threw it back
            await sleep(500);
            const stats = await ask(agent, 'stats');
            assert.match(stats, /facing west/);
            assert.match(stats, /Hurt: lost [\d.]+ health to a cactus \d s ago; lost [\d.]+ health to zombie \(id \d+\) \d s ago, now 4 away left \(south\)/);
            assert.match(await ask(agent, 'inventory'), /iron_pickaxe: 1 \(uses left: 10\)/);
            assert.match(await ask(agent, 'entities'), /1 zombie\(s\), HOSTILE: id \d+ at .*, 4 away, left \(south\)/);
            await fill(5, 0, 9, 9, 3, 9, 'stone');
            await sleep(300);
            assert.match(await ask(agent, 'entities'), /1 zombie\(s\), HOSTILE: .*left \(south\), behind blocks/);
            // in a pool five deep, its feet on the bottom
            await fill(4, 0, 4, 10, 5, 10, 'stone');
            await fill(5, 1, 5, 9, 5, 9, 'water');
            await teleport(7, 1, 7, agent.name);
            await sleep(4000);
            const wet = await ask(agent, 'stats');
            assert.match(wet, /Air: 1\d \/ 20, HEAD UNDER WATER, you drown in about 1\d s, air 4 above your head/, wet);
        }
    },
    {
        name: 'senses: sees the dragon and a crystal from far off',
        run: async ({ agent, command, at }) => {
            const home = at(2, 0, 2);
            try {
                await command(`/summon ender_dragon ${home.x + 60} ${home.y + 5} ${home.z} {NoAI:1b,Tags:["senses"],Health:142f,DragonPhase:5}`);
                await command(`/summon end_crystal ${home.x} ${home.y + 20} ${home.z + 45} {Tags:["senses"]}`);
                await sleep(1500);
                const entities = await ask(agent, 'entities');
                // in the End there are others too, so these two are known by their place
                assert.match(entities, new RegExp(`ender_dragon\\(s\\), HOSTILE: .*id \\d+, 142 / 200 health, PERCHED at \\(${home.x + 60}, ${home.y + 5}, ${home.z}\\), 60 away, [a-z-]+ \\(east\\), 5 up`));
                assert.match(entities, new RegExp(`end_crystal\\(s\\): .*id \\d+ at \\(${home.x}, ${home.y + 20}, ${home.z + 45}\\), 49 away, [a-z-]+ \\(south\\), 20 up`));
            } finally {
                await command('/kill @e[tag=senses]');
            }
        }
    },
    {
        name: 'senses: the first prompt after a death is about the new body',
        gamemode: 'survival',
        rules: () => [
            { match: 'are you there', respond: 'Here.' },
            { match: 'You died:', respond: 'I am back.' },
        ],
        run: async ({ bot, agent, command, at, fill, teleport }) => {
            // other suites on the same server have it on, and get it back as it was
            let kept = 'true';
            const heard = (message) => { kept = message.match(/keepInventory.*\b(true|false)\b/)?.[1] ?? kept; };
            bot.on('messagestr', heard);
            await command('/gamerule keepInventory');
            await sleep(300);
            bot.removeListener('messagestr', heard);
            await command('/gamerule keepInventory false');
            try {
                await command(`/give ${agent.name} dirt 7`);
                // short of air and with an effect, which the new body has not
                await fill(5, 0, 5, 9, 4, 9, 'stone');
                await fill(6, 1, 6, 8, 4, 8, 'water');
                await teleport(7, 1, 7, agent.name);
                await command(`/effect give ${agent.name} slowness 600 1`);
                await sleep(3000);
                const before = await ask(agent, 'stats');
                assert.match(before, /Air: 1\d \/ 20, HEAD UNDER WATER/, before);
                assert.match(before, /Effects: Slowness 2\n/, before);
                agent.say('are you there');
                await agent.expectOutput(/Here\./);
                await command(`/kill ${agent.name}`);
                await agent.expectOutput(/I am back\./, 15000);
                const { system_prompt } = await new Promise(resolve => agent.socket.emit('get-history', agent.name, { system_prompt: true }, resolve));
                const told = system_prompt.match(/STATS[\s\S]*?Biome/)[0];
                assert.match(told, /Health: [1-9]/, told);
                assert.doesNotMatch(told, /- (Air|Effects|Hurt):/, told);
                assert.ok(!told.includes(`y: ${at(7, 1, 7).y}.`), `it still stands where it died: ${told}`);
                assert.doesNotMatch(system_prompt, /- dirt: 7/);
            } finally {
                await command(`/gamerule keepInventory ${kept}`);
            }
        }
    },
    {
        // the live run's third death (2026-12-24, at 62.7, 21.6, -52.5). From its log: a shaft one block wide that
        // stands on the bot's own cobblestone and flooded while the bot was at the bottom of it, a ledge beside it
        // three blocks up, no air anywhere, and a roof the bot floated up against. It swam up, down to where it had
        // last had air, up again, and drowned. What is made up: how thick the roof is, and that the ledge is one block
        name: 'does not drown in a shaft that flooded under a roof',
        gamemode: 'survival',
        modes: ['self_preservation'],
        run: async (context) => {
            const { agent, command, fill, teleport } = context;
            await fill(6, 0, 6, 12, 7, 12, 'stone');
            await fill(9, 0, 9, 9, 5, 9, 'air');
            await command(`/give ${agent.name} diamond_pickaxe`);
            await command(`/give ${agent.name} cobblestone 16`);
            await teleport(9, 0, 9, agent.name);
            await sleep(1500); // it sees that it has air here
            await fill(9, 0, 9, 9, 5, 9, 'water');
            await fill(10, 3, 9, 10, 5, 9, 'water');
            await breathes(context);
        }
    },
    {
        // nothing to stand on: the roof is dug floating, which takes stone and a diamond pickaxe over seven seconds
        name: 'does not drown under a roof with nothing to put under its feet',
        gamemode: 'survival',
        modes: ['self_preservation'],
        run: async (context) => {
            const { agent, command, fill, teleport } = context;
            await fill(6, 0, 6, 12, 7, 12, 'stone');
            await fill(9, 0, 9, 9, 5, 9, 'air');
            await command(`/give ${agent.name} diamond_pickaxe`);
            await teleport(9, 0, 9, agent.name);
            await sleep(1500);
            await fill(9, 0, 9, 9, 5, 9, 'water');
            await breathes(context);
        }
    },
    {
        // no hole in this roof ever has air in it: there is a pool over it, and the way is through that
        name: 'does not drown under a roof with water over it',
        gamemode: 'survival',
        modes: ['self_preservation'],
        run: async (context) => {
            const { agent, command, fill, teleport } = context;
            await fill(6, 0, 6, 12, 6, 12, 'stone');
            await fill(9, 0, 9, 9, 3, 9, 'air');
            await fill(8, 5, 8, 10, 6, 10, 'water');
            await command(`/give ${agent.name} diamond_pickaxe`);
            await command(`/give ${agent.name} cobblestone 16`);
            await teleport(9, 0, 9, agent.name);
            await sleep(1500);
            await fill(9, 0, 9, 9, 3, 9, 'water');
            await breathes(context);
        }
    },
    // Creepers with aggression off, as the live run had it. Its second death (2026-12-24, at 105, 90, -50): it dug ore
    // with a shield in its off hand, a creeper came up and blew up, and no reflex had answered it
    {
        name: 'holds its shield to a creeper and goes on digging',
        gamemode: 'survival',
        modes: ['self_preservation', 'self_defense'],
        run: (context) => creeperComes(context, { shield: true, least: 18, after: async ({ agent, at, bot }) => {
            // (15 seconds were not enough in one run of five, nobody knows why: where it was and what was left is told)
            const track = [];
            const look = setInterval(() => track.push(`${bot.players[agent.name]?.entity?.position.minus(at(0, 0, 0)).toString()} ${[0, 1].map(y => bot.blockAt(at(1, y, 2))?.name)}`), 1000);
            try {
                await waitFor(() => agent.inventory.obsidian > 0, 15000, 'the obsidian to be dug all the same');
            } catch (err) {
                const drops = Object.values(bot.entities).filter(entity => entity.name === 'item').map(entity => entity.position.minus(at(0, 0, 0)).toString());
                throw new Error(`${err.message}. ${track.join(' | ')} | items: ${drops.join(' ')}`);
            } finally {
                clearInterval(look);
            }
        } }),
    },
    {
        name: 'leaves its digging for a creeper when it has no shield',
        gamemode: 'survival',
        modes: ['self_preservation', 'self_defense'],
        run: (context) => creeperComes(context, { shield: false, least: 15 }),
    },
    {
        name: 'covers itself from a creeper over the hole it is in',
        gamemode: 'survival',
        modes: ['self_preservation', 'self_defense'],
        run: async (context) => {
            const { agent, command, fill, teleport } = context;
            // two deep: a creeper on the edge is within the 3 blocks it lights its fuse at
            await fill(4, 0, 4, 12, 1, 12, 'stone');
            await fill(8, 0, 8, 8, 1, 8, 'air');
            await command(`/give ${agent.name} cobblestone 16`);
            await teleport(8, 0, 8, agent.name);
            await sleep(1000);
            await creeperComes(context, { at: [9, 2, 8], digs: false, least: 16 });
        }
    },
    {
        name: 'gets out of lava and puts itself out',
        gamemode: 'survival',
        modes: ['self_preservation'],
        run: async ({ agent, command, at, fill, teleport, bot }) => {
            await fill(4, 0, 4, 10, 0, 10, 'stone');
            await fill(6, 0, 6, 8, 0, 8, 'lava');
            await command(`/give ${agent.name} water_bucket`);
            await teleport(7, 0, 7, agent.name);
            const inLava = () => bot.blockAt(bot.players[agent.name].entity.position)?.name === 'lava';
            await waitFor(() => bot.players[agent.name]?.entity && !inLava(), 5000, 'the agent to get out of the lava');
            // bit 0 of an entity's first metadata value: it is on fire
            await waitFor(() => !((bot.players[agent.name]?.entity?.metadata?.[0] ?? 0) & 1), 10000, 'the fire to be out');
            const seen = bot.players[agent.name]?.entity;
            assert.ok(seen.metadata?.[9] > 0 && seen.position.distanceTo(at(7, 1, 7)) < 12, `it burned to death: health ${seen.metadata?.[9]}`);
        }
    },
];
