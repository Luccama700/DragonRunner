// Honest sight (src/agent/library/sight.js) with a real bot in a real world: a block inside a wall is not found,
// collected or named until the wall is opened, what was seen is remembered, and a look costs next to nothing.

import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import settings from '../../src/agent/settings.js';
import * as skills from '../../src/agent/library/skills.js';
import * as world from '../../src/agent/library/world.js';
import { lookAround } from '../../src/agent/library/sight.js';
import { makeBotFacade } from '../../src/agent/library/sandbox.js';

/** A solid cube of stone, 5 wide, with one block in the middle of it. The bot stands beside it. */
async function sealed({ fill, teleport, expectBlock }, name) {
    await teleport(3, 0, 6); // first: a test before may have left the bot where the cube goes, and there it would see the block
    await fill(6, 0, 4, 10, 4, 8, 'stone');
    await fill(8, 1, 6, 8, 1, 6, name);
    await expectBlock(8, 1, 6, name);
}

const sight_tests = [
    {
        name: 'sight: collectBlock leaves an ore inside a wall alone, and takes it once the wall is open',
        run: async (site) => {
            const { bot, at, fill, gamemode, give, count, block } = site;
            await sealed(site, 'diamond_ore');
            await gamemode('survival');
            await give('iron_pickaxe');
            assert.equal(bot.findBlocks({ matching: bot.registry.blocksByName.diamond_ore.id, maxDistance: 16 }).length, 1, 'the client holds it');
            assert.equal(await skills.collectBlock(bot, 'diamond_ore', 1), false, bot.output);
            assert.match(bot.output, /No diamond_ore nearby to collect\. Only what you can see/);
            assert.equal(block(8, 1, 6).name, 'diamond_ore');
            assert.equal(makeBotFacade(bot).blockAt(at(8, 1, 6)).name, 'unknown');
            await fill(6, 1, 6, 7, 2, 6, 'air');
            assert.equal(await skills.collectBlock(bot, 'diamond_ore', 1), true, bot.output);
            assert.equal(count('diamond'), 1, bot.output);
        }
    },
    {
        name: 'sight: a chest seen before is found again from behind a wall, one never seen is not',
        run: async (site) => {
            const { bot, fill, teleport, expectBlock } = site;
            await fill(12, 0, 6, 12, 0, 6, 'chest');
            await expectBlock(12, 0, 6, 'chest');
            await teleport(9, 0, 6);
            lookAround(bot);
            await fill(6, 0, 0, 6, 5, 14, 'stone'); // a wall between
            await fill(12, 0, 12, 12, 0, 12, 'stone');
            await teleport(3, 0, 6);
            await fill(12, 0, 12, 12, 0, 12, 'barrel'); // behind it, and only now
            await expectBlock(12, 0, 12, 'barrel');
            assert.equal(world.getNearestBlock(bot, 'chest', 16)?.name, 'chest');
            assert.equal(world.getNearestBlock(bot, 'barrel', 16), null);
        }
    },
    {
        name: 'sight: goToNearestBlock says so when what it remembered is gone',
        run: async ({ bot, at, fill, expectBlock }) => {
            await fill(10, 0, 6, 10, 0, 6, 'barrel');
            await expectBlock(10, 0, 6, 'barrel');
            lookAround(bot);
            // its chunk is not loaded when the bot sets out, and has no barrel when it comes back
            const spot = at(10, 0, 6), cx = spot.x >> 4, cz = spot.z >> 4, column = bot.world.getColumn(cx, cz);
            bot.world.unloadColumn(cx, cz);
            const going = skills.goToNearestBlock(bot, 'barrel');
            column.setBlockStateId(new Vec3(spot.x & 15, spot.y, spot.z & 15), 0);
            bot.world.setColumn(cx, cz, column);
            assert.equal(await going, false, bot.output);
            assert.match(bot.output, /Found barrel at .*, seen .* ago\. Navigating[^]*There is no barrel at .* any more/);
        }
    },
    {
        name: 'sight: "xray" finds what is inside a wall',
        run: async (site) => {
            const { bot } = site;
            await sealed(site, 'diamond_ore');
            settings.sight = 'honest';
            assert.equal(world.getNearestBlock(bot, 'diamond_ore', 16), null);
            settings.sight = 'xray';
            try { assert.equal(world.getNearestBlock(bot, 'diamond_ore', 16)?.name, 'diamond_ore'); } finally { settings.sight = 'honest'; }
        }
    },
    {
        name: 'sight: a look and a search are cheap in a real world',
        run: async ({ bot }) => {
            const time = (what, times, fn) => {
                const start = performance.now();
                for (let i = 0; i < times; i++) fn();
                const each = (performance.now() - start) / times;
                console.log(`        ${what}: ${each.toFixed(2)} ms`);
                return each;
            };
            const here = bot.entity.position.clone();
            const ground = bot.world.getColumnAt(here) && [...Array(300).keys()].map(d => here.offset(0, -d - 3, 0)).find(p => !['air', 'cave_air', 'void_air', 'smooth_stone'].includes(bot.blockAt(p)?.name));
            // from the platform, and as if standing on the ground below, where there is something to see
            for (const [where, position] of [['on the platform', here], ['on the ground', ground ? new Vec3(ground.x, Math.floor(ground.y) + 1, ground.z) : here]]) {
                const real = bot.entity.position;
                bot.entity.position = position.clone();
                try {
                    lookAround(bot);
                    assert.ok(time(`a look ${where}`, 20, () => lookAround(bot)) < 40);
                    for (const name of ['diamond_ore', 'coal_ore', 'stone'])
                        assert.ok(time(`the nearest ${name} ${where}`, 3, () => world.getNearestBlock(bot, name, 64)) < 600);
                } finally { bot.entity.position = real; }
            }
        }
    },
];

// they are about "honest", and the default is "xray"
export const tests = sight_tests.map(test => ({ ...test, run: async (site) => {
    const before = settings.sight;
    settings.sight = 'honest';
    try { await test.run(site); } finally { settings.sight = before; }
} }));
