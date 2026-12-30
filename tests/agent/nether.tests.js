// Tests of the Nether skills (src/agent/library/nether.js) with real mobs, on the test platform. What would turn into
// something else outside the Nether is summoned immune to it.

import assert from 'node:assert/strict';
import * as skills from '../../src/agent/library/skills.js';
import { sleep, waitFor } from './site.js';
import { watchPortals } from '../../src/agent/portals.js';
import { commandBlock } from '../../src/agent/commands/index.js';

const near = (bot, name, range = 24) => Object.values(bot.entities).filter(e => e.name === name && e.position.distanceTo(bot.entity.position) < range);

/** Summons a mob at a site position. */
async function summon({ at, command }, name, x, y, z, nbt = '') {
    const p = at(x, y, z);
    await command(`/summon ${name} ${p.x + 0.5} ${p.y} ${p.z + 0.5} {PersistenceRequired:1b${nbt ? ',' + nbt : ''}}`);
}

/** Survival with a sword, blocks and food, at night, and the lowest health from then on. */
async function equipHunter(ctx, x, y, z) {
    const { bot, command, gamemode, give, teleport } = ctx;
    await command('/time set midnight');
    await command('/gamerule doMobSpawning false');
    await gamemode('survival');
    await teleport(x, y, z);
    await give('diamond_sword');
    await give('cobblestone', 64);
    await give('cooked_beef', 8);
    await give('diamond_pickaxe');
    const low = { health: 20 };
    const onHealth = () => { low.health = Math.min(low.health, bot.health); };
    bot.on('health', onHealth);
    low.stop = () => {
        bot.removeListener('health', onHealth);
        bot.chat('/gamerule doMobSpawning true');
        bot.chat('/time set day');
    };
    return low;
}

/** A zombified piglin's memory of having been hit by the bot. */
const angryAt = (bot) => {
    const hex = bot.player.uuid.replaceAll('-', '');
    const ints = [0, 8, 16, 24].map(i => parseInt(hex.slice(i, i + 8), 16) | 0);
    return `AngerTime:2400,AngryAt:[I;${ints.join(',')}]`;
};

export const tests = [
    {
        name: 'nether: a sword blow does not sweep into a calm zombified piglin',
        run: async (ctx) => {
            const { bot } = ctx;
            const low = await equipHunter(ctx, 7, 0, 5);
            await summon(ctx, 'husk', 7, 0, 7, 'NoAI:1b');
            await summon(ctx, 'zombified_piglin', 8, 0, 7, 'NoAI:1b');
            const husk = await waitFor(() => near(bot, 'husk')[0], 3000, 'the husk');
            const pig = await waitFor(() => near(bot, 'zombified_piglin')[0], 3000, 'the piglin');
            await bot.equip(bot.inventory.items().find(i => i.name === 'diamond_sword'), 'hand');
            const hurt = [];
            const onHurt = (e) => hurt.push(e.name);
            bot.on('entityHurt', onHurt);
            try {
                await bot.lookAt(husk.position.offset(0, 1.2, 0), true);
                await sleep(1500);
                bot.attack(husk);
                await sleep(1500);
                assert.deepEqual(hurt, ['husk'], 'only the husk is hit');
                assert.equal(bot.heldItem.name, 'diamond_sword');
                // (metadata 9 is a mob's health) without the sweep it is still a sword's blow: 7, less a husk's 2 of armour
                assert.ok(husk.metadata[9] <= 14, `the guarded blow left the husk at ${husk.metadata[9]} of 20`);
                // and that is the guard's doing: the plain blow takes the piglin too
                bot._sweepingAttack(husk);
                await sleep(800);
                assert.ok(hurt.includes('zombified_piglin') && pig, `the plain blow hit only ${hurt}`);
            } finally { bot.removeListener('entityHurt', onHurt); low.stop(); }
        }
    },
    {
        name: 'nether: pearls from a stand that angry zombified piglins cannot get into',
        run: async (ctx) => {
            const { bot, count } = ctx;
            const low = await equipHunter(ctx, 7, 0, 7);
            for (const [x, z] of [[2, 2], [12, 2], [2, 12], [12, 12], [7, 1], [1, 7]]) await summon(ctx, 'enderman', x, 0, z, 'equipment:{offhand:{id:"minecraft:ender_pearl",count:1}},drop_chances:{offhand:2.0f}'); // one drops for sure
            await sleep(500);
            try {
                const hunt = skills.huntEndermen(bot, 1, 75);
                await waitFor(() => /Stand built/.test(bot.output), 20000, 'the stand');
                for (const [x, z] of [[4, 7], [10, 7], [7, 11]]) await summon(ctx, 'zombified_piglin', x, 0, z, angryAt(bot));
                await hunt;
                assert.ok(count('ender_pearl') >= 1, `no pearl. ${bot.output}`);
                assert.ok(low.health >= 18, `health went down to ${low.health}. ${bot.output}`);
                assert.ok(skills.isSheltered(bot), 'it ends sealed in');
            } finally { low.stop(); }
        }
    },
    {
        name: 'nether: a baby zombified piglin that gets into the stand is killed there',
        run: async (ctx) => {
            const { bot } = ctx;
            const low = await equipHunter(ctx, 7, 0, 7);
            await ctx.give('iron_chestplate');
            await skills.equip(bot, 'iron_chestplate');
            await ctx.command('/kill @e[type=item]'); // pearls of the test before would end the hunt
            await summon(ctx, 'enderman', 1, 0, 1, 'NoAI:1b');
            await sleep(500);
            try {
                const hunt = skills.huntEndermen(bot, 1, 40);
                await waitFor(() => /Stand built/.test(bot.output), 20000, 'the stand');
                await summon(ctx, 'zombified_piglin', 10, 0, 7, `IsBaby:1b,equipment:{mainhand:{id:"minecraft:golden_sword",count:1}},${angryAt(bot)}`);
                const baby = await waitFor(() => near(bot, 'zombified_piglin')[0], 3000, 'the baby');
                await waitFor(() => !bot.entities[baby.id], 25000, 'the baby to die');
                bot.interrupt_code = true;
                await hunt;
                console.log(`        lowest health ${low.health}`);
                assert.ok(low.health >= 8, `health went down to ${low.health}. ${bot.output}`);
            } finally { bot.interrupt_code = false; low.stop(); }
        }
    },
    {
        name: 'nether: porkchops from hoglins without being hit',
        run: async (ctx) => {
            const { bot, count } = ctx;
            const low = await equipHunter(ctx, 7, 0, 7);
            for (const [x, z] of [[1, 1], [13, 13]]) await summon(ctx, 'hoglin', x, 0, z, 'IsImmuneToZombification:1b');
            try {
                await skills.huntHoglins(bot, 2, 75);
                assert.ok(count('porkchop') >= 2, `only ${count('porkchop')} porkchops. ${bot.output}`);
                assert.ok(low.health >= 18, `health went down to ${low.health}. ${bot.output}`);
                assert.ok(skills.isSheltered(bot), 'it ends sealed in');
            } finally { low.stop(); }
        }
    },
    {
        name: 'nether: a blaze is dropped into a pit from below and killed there',
        run: async (ctx) => {
            const { bot, fill, count } = ctx;
            // a floor four thick with a cell in it for the bot, and pens on top that keep two blazes in their place
            await fill(0, 0, 0, 14, 3, 14, 'nether_bricks');
            await fill(3, 1, 7, 3, 2, 7, 'air');
            await ctx.teleport(3, 1, 7);
            const low = await equipHunter(ctx, 3, 1, 7);
            for (const x of [8, 11]) {
                await fill(x - 1, 4, 6, x + 1, 5, 8, 'nether_brick_fence');
                await fill(x, 4, 7, x, 5, 7, 'air');
                await summon(ctx, 'blaze', x, 4, 7);
            }
            try {
                await sleep(1000);
                await skills.undermineBlazes(bot, 1, 80);
                assert.match(bot.output, /[12] dropped into a pit, [12] killed/, bot.output);
                assert.ok(low.health >= 14, `health went down to ${low.health}. ${bot.output}`);
                assert.ok(skills.isSheltered(bot), 'it ends sealed in');
                console.log(`        lowest health ${low.health}, rods ${count('blaze_rod')}: ${bot.output.trim().split('\n').pop()}`);
            } finally { low.stop(); }
        }
    },
    {
        name: 'nether: barters with piglins, with gold armour on',
        run: async (ctx) => {
            const { bot, give, count } = ctx;
            const low = await equipHunter(ctx, 7, 0, 7);
            await give('golden_boots');
            await give('gold_ingot', 4);
            // on before they see the bot: gold does not calm one that is angry already
            await skills.equip(bot, 'golden_boots');
            await sleep(2200);
            for (const x of [4, 10]) await summon(ctx, 'piglin', x, 0, 7, 'IsImmuneToZombification:1b,CannotHunt:1b');
            try {
                assert.equal(await skills.barterWithPiglins(bot, 4), true, bot.output);
                assert.equal(count('gold_ingot'), 0);
                assert.deepEqual(near(bot, 'item', 5).map(e => e.getDroppedItem()?.name), [], 'nothing they gave is left lying');
                assert.ok(low.health >= 18, `health went down to ${low.health}. ${bot.output}`);
                console.log(`        ${bot.output.trim().split('\n').pop()}`);
            } finally { low.stop(); }
        }
    },
    {
        name: 'nether: through a portal and back',
        run: async (ctx) => {
            const { bot, fill, command, at } = ctx;
            const low = await equipHunter(ctx, 2, 0, 2);
            watchPortals(bot);
            await fill(9, 0, 10, 12, 4, 10, 'obsidian');
            await fill(10, 1, 10, 11, 3, 10, 'nether_portal[axis=x]');
            try {
                await sleep(500);
                assert.equal(await skills.returnToPortal(bot), true, bot.output);
                assert.match(String(bot.game.dimension), /nether/);
                await bot.waitForChunksToLoad();
                await sleep(4000);
                assert.ok(bot.known_portals[bot.game.dimension], 'the portal it came out of is remembered');
                // nobody goes back through a portal in the first moments after
                assert.equal(await skills.returnToPortal(bot), true, bot.output);
                assert.match(String(bot.game.dimension), /overworld/);
            } finally {
                const p = at(7, 0, 7);
                await command(`/execute in minecraft:overworld run tp @s ${p.x} ${p.y} ${p.z}`);
                await sleep(1500);
                low.stop();
            }
        }
    },
];

/** Of a whole agent, with the mock model. */
export const agent_tests = [
    {
        name: 'nether: the command does a job, and names the jobs there are',
        rules: () => [
            { match: 'cook a dragon', respond: commandBlock('nether', { job: 'cook_dragon' }) },
            { match: 'There is no job "cook_dragon"', respond: commandBlock('nether', { job: 'barter', num: 2 }) },
            { match: 'No gold ingots to trade', respond: 'I have no gold to trade.' },
        ],
        run: async ({ agent }) => {
            agent.say('cook a dragon');
            await agent.expectOutput(/I have no gold to trade/, 30000);
        }
    },
];
