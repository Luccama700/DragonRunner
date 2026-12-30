import * as skills from '../library/skills.js';
import { startSteps } from '../library/start.js';

/** The command of the first part of the game. `runAsAction` is handed over by actions.js, which this list is part of. */
export const startActions = (runAsAction) => [
    {
        name: '!getReadyForNether',
        description: 'The whole first part of the game in one command, from empty hands: wood, stone tools, food and wool from animals about by day, wood enough for tools and to burn (coal only where it lies beside the way), iron, smelting in several furnaces, one iron pickaxe and stone ones beside it, an iron sword beside the stone one, shield, a water bucket and an empty one, flint and steel, then shears of 2 iron that is left over, and 128 leaves with them where it comes to stand among trees on the land by day (blocks for tunnels, bridges and pillars that cost no pickaxe; never climbed for), an iron chestplate, 2 iron ingots to take along, iron leggings last and only if the iron for them is found, a bed if there is wool, then down to the lava, 128 blocks or more for tunnels, six stone pickaxes or the uses of six with 24 planks or 8 logs and 64 cobblestone for new ones over there, and the portal, cast from the lava with the two buckets and lit down there. Only when that fails: three diamonds, a diamond pickaxe and 10 obsidian for it. Diamond ore that comes into sight is taken on the way with an iron pickaxe, until there are three for a diamond pickaxe. At a portal that is lit before minute 23 of the run, with diamond ore seen near it, up to 150 seconds go into three diamonds for a diamond pickaxe, which is no must: with it the first nether job takes the obsidian for a second portal out of the frame on the other side. It looks at what you have and goes on from there. A step that brings nothing is put off and the next one done. At the end it says what it did, what is missing, what went wrong and what comes next. Give it again to go on, or do a step yourself in between (after a death recoverItems first; after one in the Nether take pickaxes, a sword, blocks and food at hand, go back through the portal you know and recoverItems over there), until it says READY or DONE. Then enterNetherPortal.',
        params: {
            'max_minutes': { type: 'float', description: 'After how many minutes to stop and say how far it got.', domain: [1, 9, '[]'], optional: true, default: 9 },
            'first': { type: 'string', description: `A step to do first: ${startSteps.join(', ')}.`, optional: true, default: null },
            'skip': { type: 'string', description: 'Steps to leave out, like "wool, gold". Without "diamonds" there is no obsidian either: buildNetherPortal then casts the portal from a lava pool, which often does not work out.', optional: true, default: null },
        },
        perform: runAsAction(async (agent, max_minutes, first, skip) => { 
            // "second_portal": false in the profile leaves out the diamonds for the pickaxe of a second portal. "carry_obsidian": 10 mines that at the lava already. "cast_seconds" is how long the first may be cast
            // "boats": 2 takes those along. "open_when_armed": false keeps it to closed ways under the ground also with a shield and a chestplate on
            // "caves": "closed", "look", "walk" (when nothing is set) or "old", see closed.js: what it does below y 0 with a cave it meets
            // "diamonds_in_sight": false: diamond ore that comes into sight is not taken from any step, only from its own
            // "water_first": false: the bucket is filled only when all the iron is there, and known water counts to 150 blocks only
            // "ore_log": false: no lines in the log for ore that is seen and passed by
            // "shears": false: no shears are made of iron that is left over, and no leaves cut
            const { carry_obsidian, second_portal, cast_seconds, boats, open_when_armed, caves, diamonds_in_sight, water_first, ore_log, shears, wood_along, pick_stone, lean_iron, end_kit } = agent.prompter?.profile ?? {};
            // "end_kit": false: no bow is made of three string, and no flint is dug for the feathers in the pack but while furnaces burn
            // "lean_iron": false: iron for leggings is looked for beside the lit portal, and two ingots to take along are named as missing, as before
            // "wood_along": planks' worth of wood to take to the Nether for new pickaxes (24; 0 as it was). "pick_stone": cobblestone kept for them alone (64; 0 as it was)
            return await skills.getReadyForNether(agent.bot, max_minutes, first, skip, { carry: Number(carry_obsidian) || 0, gems: second_portal !== false, boats: Number(boats) || 0, open_when_armed: open_when_armed !== false, shine: diamonds_in_sight !== false, water_first: water_first !== false, ore_log: ore_log !== false, shears: shears !== false, lean: lean_iron !== false, end_kit: end_kit !== false, ...(wood_along === undefined ? {} : { wood_along: Number(wood_along) || 0 }), ...(pick_stone === undefined ? {} : { pick_stone: Number(pick_stone) || 0 }), ...(caves ? { caves: String(caves) } : {}), ...(Number(cast_seconds) > 0 ? { cast_ms: cast_seconds * 1000 } : {}) });
        }, false, 10)
    },
];
