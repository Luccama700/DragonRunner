import * as skills from '../library/skills.js';
import { setSpawnNearPortal, endReadiness } from '../library/end_spawn.js';
import { snowballsOn, CRYSTAL_SNOWBALLS } from '../library/snowballs.js';

const SWORD_BLOWS = 100; // the dragon takes about 35 with an iron sword, and there are endermen, and blows that miss
/** What to say of the sword before the End: nothing when one of iron or better has enough blows left. It holds nobody back. */
export function swordNote(bot) {
    if (String(bot.game?.dimension).includes('end')) return ''; // too late for it
    const swords = bot.inventory.items().filter(item => /^(iron|diamond|netherite)_sword$/.test(item.name));
    const left = swords.reduce((sum, item) => sum + (item.maxDurability ?? 250) - (item.durabilityUsed ?? 0), 0);
    if (left >= SWORD_BLOWS) return '';
    return ` ${swords.length ? `Your sword has only ${left} blows left` : 'You have no iron or diamond sword'}: make a new one before you go in (2 iron, 1 stick). The dragon alone takes about 35 blows with an iron sword.`;
}

/** The commands of the last part of the game. `runAsAction` is handed over by actions.js, which this list is part of. */
export const endActions = (runAsAction) => [
    {
        name: '!locateStronghold',
        description: 'Throw eyes of ender (made from pearls and blaze rods or powder if you have none) and work out exactly where the nearest stronghold is, one or two throws. Overworld only. Does not go there.',
        perform: runAsAction(async (agent) => { return !!await skills.locateStronghold(agent.bot); })
    },
    {
        name: '!openEndPortal',
        description: 'Within about 60 blocks of a stronghold: dig down to its portal room, closed in, break the silverfish spawner and put eyes of ender in the empty frames. It needs 12 eyes and a pickaxe and asks for nothing else: bow, arrows and food are asked only by enterEndPortal, so go down at once and do not look for them up there first. Give it again to go on. Then setSpawnNearPortal, before you go in.',
        params: {
            'override': { type: 'boolean', description: 'Not needed any more: it goes down whatever is missing for the End, and only does not say what that is.', optional: true, default: false },
        },
        perform: runAsAction(async (agent, override) => { return await skills.openEndPortal(agent.bot, override); })
    },
    {
        name: '!setSpawnNearPortal',
        description: 'In the portal room of the stronghold, before you go into the End: digs a small closed cell into a wall 5 blocks or more from the portal, or builds one, puts your bed in it and uses it (by day too), so a death in the End brings you back here instead of to the world spawn, maybe far away. Any other bed you use within 40 blocks of the portal counts as well. Needs a bed (or 3 wool of one colour and 3 planks), a pickaxe and about 20 blocks, best with 2 dirt or planks for the way out. Overworld only: beds explode in the Nether and the End. Leaves you in the cell, its way out toward the portal (a walk digs through it; never break the bed). After a death you wake there with empty hands and dig out by hand.',
        perform: runAsAction(async (agent) => { return await setSpawnNearPortal(agent.bot); })
    },
    {
        name: '!readyForEnd',
        description: 'Says what is still missing before you go into the End, the most important first: the respawn point by the portal (setSpawnNearPortal), a bow and 28 arrows, 64 blocks, a spare pickaxe, full health and food at 18. Says too when the sword is nearly worn out.',
        perform: function (agent) { return endReadiness(agent.bot).text + swordNote(agent.bot); }
    },
    {
        name: '!enterEndPortal',
        description: 'Step into the open end portal and get from the platform in the End to the main island (carry 64 blocks). Set the respawn point first with setSpawnNearPortal. In the End, after the dragon is dead: step into the exit portal, which ends the game.',
        params: {
            'override': { type: 'boolean', description: 'Go on even though readyForEnd says something is missing (bow and 28 arrows, 64 blocks, a spare pickaxe, full health and food). Not for the respawn point. Only when you know what is missing and why it can wait.', optional: true, default: false },
            'without_spawn': { type: 'boolean', description: 'Go in without a respawn point by the portal: a death in the End then sends you to the world spawn, with nothing. Only when setSpawnNearPortal can not work at all.', optional: true, default: false },
        },
        perform: runAsAction(async (agent, override, without_spawn) => { return await skills.enterEndPortal(agent.bot, override, without_spawn); })
    },
    {
        name: '!destroyCrystals',
        description: 'In the End: destroy the ten crystals that heal the dragon, with the bow from the ground, also the ones in cages: an arrow from above goes through the bars of the roof. So never climb a pillar and never open a cage. Goes round the island and says of all ten which are gone, which stand and which were not seen. Needs a bow and 28 arrows (about 20 are used), a few blocks to close in with, and a water bucket, which breaks the fall when the dragon throws you up. Give it again to go on.' + (snowballsOn() ? ' ' + CRYSTAL_SNOWBALLS : ''),
        perform: runAsAction(async (agent) => { return await skills.destroyCrystals(agent.bot); })
    },
    {
        name: '!fightDragon',
        description: 'In the End, with the crystals gone: wait for the dragon in a pit by the exit portal, under its breath, and hit its head at each landing until it is dead. Does not begin while a crystal stands or is not known to be gone, and stops when the dragon heals. Needs an iron sword or better with 100 blows left, a pickaxe, food and a water bucket (it breaks a long fall). Give it again to go on.',
        params: {
            'max_minutes': { type: 'float', description: 'After how many minutes to stop and report.', domain: [0.5, 30, '[]'], optional: true, default: 8 },
            'with_crystals': { type: 'boolean', description: 'Fight although crystals are left. One heals the dragon faster than a sword hurts it, so only when destroyCrystals can not be made to work.', optional: true, default: false },
        },
        perform: runAsAction(async (agent, max_minutes, with_crystals) => { return await skills.fightDragon(agent.bot, max_minutes, with_crystals); })
    },
];
