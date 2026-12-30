import * as skills from '../library/skills.js';
import * as mc from '../../utils/mcdata.js';
import { ONE_BY_ONE } from '../library/nether.js';
import { craftForEyes } from '../library/make_eyes.js';
import settings from '../settings.js';
import { serverProxy } from '../mindserver_proxy.js';
import { endActions } from './end.js';
import { startActions } from './start.js'; // (r4)
import { resolveTarget, findTarget, knowsOfAny, CHEST, FURNACE, BED, ATTACKED, VILLAGER, USED_ON, DESTINATION, LOOKED_AT, FOLLOWED } from './target.js';
import { pickFirst } from '../library/pick_first.js';
import { keepSnowballs } from '../library/snowballs.js';

const LONGEST_STAY = 600;
/** How long a stay is to be. With a goal on nobody comes to end one for ever, and the model is not asked again until it is over. */
export function longestStay(agent, seconds) {
    return agent.self_prompter.isActive() && (seconds < 0 || seconds > LONGEST_STAY) ? LONGEST_STAY : seconds;
}

function runAsAction (actionFn, resume = false, timeout = -1) {
    let actionLabel = null;  // Will be set on first use
    
    const wrappedAction = async function (agent, ...args) {
        // Set actionLabel only once, when the action is first created
        if (!actionLabel) {
            const actionObj = actionsList.find(a => a.perform === wrappedAction);
            actionLabel = actionObj.name.substring(1); // Remove the ! prefix
        }

        const actionFnWithAgent = async () => {
            return await actionFn(agent, ...args); // false when it did not do what it was asked
        };
        const code_return = await agent.actions.runAction(`action:${actionLabel}`, actionFnWithAgent, { timeout, resume });
        if (code_return.interrupted && !code_return.timedout)
            return `${actionLabel} was INTERRUPTED before it finished (by a reflex, a death or another command). ${soFar(code_return)}Check your state before going on.`;
        return code_return.message;
    }

    return wrappedAction;
}

/** What an action that was cut short had reported by then, for the model. */
function soFar(code_return) {
    const output = code_return?.message?.trim();
    return output ? `How far it got: ${output}\n` : '';
}

/** Runs fn for each item of an items-and-counts param, one after another, until interrupted. False if one of them was. */
async function forEachItem(agent, items, fn) {
    let ok = true;
    for (const [item_name, num] of Object.entries(items)) {
        if (agent.bot.interrupt_code) break;
        if (await fn(item_name, num) === false) ok = false;
    }
    return ok;
}

export const actionsList = [
    {
        name: '!newAction',
        description: 'Perform new and unknown custom behaviors that are not available as a command. In a list it is the last one: what comes after it is not run.',
        params: {
            'prompt': { type: 'string', description: 'A short, simple description for the desired action. ' }
        },
        perform: async function(agent, prompt) {
            // just ignore prompt - it is now in context in chat history
            if (!settings.allow_insecure_coding) { 
                agent.openChat('newAction is disabled. Enable with allow_insecure_coding=true in settings.js');
                return "newAction not allowed! Code writing is disabled in settings. Notify the user.";
            }
            let result = "";
            const actionFn = async () => {
                try {
                    result = await agent.coder.generateCode(agent.history);
                } catch (e) {
                    result = 'Error generating code: ' + e.toString();
                }
            };
            const code_return = await agent.actions.runAction('action:newAction', actionFn, {timeout: settings.code_timeout_mins});
            return result || `Your code was INTERRUPTED before it finished (by a reflex, a death or another command). What it did until then has happened. ${soFar(code_return)}Check your state before going on.`;
        }
    },
    {
        name: '!stop',
        description: 'Force stop all actions and commands that are currently executing.',
        perform: async function (agent) {
            await agent.actions.stop();
            agent.clearBotLogs();
            agent.actions.cancelResume();
            agent.bot.emit('idle');
            let msg = 'Agent stopped.';
            if (agent.self_prompter.isActive())
                msg += ' Self-prompting still active.';
            return msg;
        }
    },
    {
        name: '!stfu',
        operatorOnly: true,
        description: 'Stop all chatting and self prompting, but continue current action.',
        perform: async function (agent) {
            agent.openChat('Shutting up.');
            agent.shutUp();
            return;
        }
    },
    {
        name: '!restart',
        operatorOnly: true,
        description: 'Restart the agent process.',
        perform: async function (agent) {
            agent.cleanKill();
        }
    },
    {
        name: '!clearChat',
        operatorOnly: true,
        description: 'Clear the chat history.',
        perform: async function (agent) {
            agent.history.clear();
            return agent.name + "'s chat history was cleared, starting new conversation from scratch.";
        }
    },
    {
        name: '!goTo',
        description: 'Go to a target: a player, the nearest entity or block of a type, one entity by its id, or the block at a position. In the overworld also a far one: over land in one go.',
        params: {
            'target': DESTINATION,
            'closeness': {type: 'float', description: 'How close to get to it.', domain: [0, Infinity], optional: true, default: 3},
            'search_range': { type: 'float', description: 'How far to look for the nearest entity or block of a type.', domain: [10, 512, '[]'], optional: true, default: 64 },
            'open': { type: 'boolean', description: 'In the Nether, let the way leave the closed tunnel you are in for the open. Left false, a goTo that starts in a tunnel keeps to it, and when the way leaves it says so at once and does not go. True also lets it take a way right beside or over lava, when there is no other.', optional: true, default: false }
        },
        perform: runAsAction(async (agent, target, closeness, range, open) => {
            const bot = agent.bot;
            // (r3) while this runs the walk keeps to a Nether tunnel unless open, and stops when health falls low from a
            // hurt (see withCare in skills.js), whatever the target is
            bot.goto_command = { open: !!open };
            try {
                if (target.player) {
                    return await skills.goToPlayer(bot, target.player, closeness).catch(err => {
                        if (err.name !== 'LeavesTunnel' && err.name !== 'BrokeOff') throw err;
                        skills.log(bot, err.name === 'BrokeOff' ? `Stopped the walk: ${err.message}.` : err.message);
                        return false;
                    });
                }
                if (target.block_type) return await skills.goToNearestBlock(bot, target.block_type, closeness, range, !!open);
                if (target.entity_type) return knowsOfAny(bot, target.entity_type) && await skills.goToNearestEntity(bot, target.entity_type, closeness, range);
                // a position is gone to as it is: the block there may be too far away to see yet
                if (target.block_loc) {
                    const [x, y, z] = target.block_loc;
                    return await skills.goToPosition(bot, x + 0.5, y, z + 0.5, closeness, !!open); // the middle of the block
                }
                const found = findTarget(agent, target, DESTINATION);
                if (!found) return false;
                const { x, y, z } = found.entity.position;
                skills.log(bot, `Going to ${found.entity.name} (entity ${found.entity.id}) at (${Math.floor(x)}, ${Math.floor(y)}, ${Math.floor(z)}).`);
                return await skills.goToPosition(bot, x, y, z, closeness, !!open);
            } finally {
                bot.goto_command = null;
            }
        })
    },
    {
        name: '!goToPlace',
        description: 'Go to a remembered place by its name, as the facts in your notes list them: one from rememberPlace, or like portal_1, chest_2, bed or death_3. It must be in the dimension you are in.',
        params: {
            'name': { type: 'string', description: 'The name of the place.' },
            'closeness': {type: 'float', description: 'How close to get to it.', domain: [0, Infinity], optional: true, default: 2}
        },
        perform: runAsAction(async (agent, name, closeness) => {
            const bot = agent.bot, place = agent.bank.find(name);
            if (!place) { skills.log(bot, `There is no place called ${name}. ${agent.bank.names()}`); return false; }
            if (place.dimension !== bot.game.dimension) {
                const portals = agent.bank.ofKind('portal').filter(portal => portal.dimension === bot.game.dimension && portal.leads?.dimension === place.dimension);
                skills.log(bot, `${place.name} is in ${place.dimension} and you are in ${bot.game.dimension}. ${portals.length ? `${portals.map(portal => `${portal.name} at (${portal.x}, ${portal.y}, ${portal.z})`).join(' and ')} leads there` : 'You know no portal here that leads there'}.`);
                return false;
            }
            return await skills.goToPosition(bot, place.x + 0.5, place.y, place.z + 0.5, closeness);
        })
    },
    {
        name: '!follow',
        description: 'Follow a player or an entity for a number of seconds. Being interrupted ends it, when you defend yourself for one: give the command again to go on following.',
        params: {
            'target': FOLLOWED,
            'seconds': { type: 'int', description: 'The number of seconds to follow for. -1 for until interrupted.', domain: [-1, Number.MAX_SAFE_INTEGER] },
            'follow_dist': {type: 'float', description: 'The distance to follow from.', domain: [0, Infinity], optional: true, default: 4}
        },
        perform: runAsAction(async (agent, target, seconds, follow_dist) => {
            const bot = agent.bot;
            if (target.player) return await skills.followPlayer(bot, target.player, follow_dist, seconds);
            const first = findTarget(agent, target, FOLLOWED);
            if (!first) return false;
            // one entity by its id is followed until it is gone. The nearest of a type: when that one is lost, the nearest again
            let entity = first.entity;
            const find = () => {
                if (bot.entities[entity.id] === entity) return entity;
                if (!target.entity_type) return null;
                const again = resolveTarget(bot, target, FOLLOWED);
                if (again.error) return null;
                entity = again.entity;
                return entity;
            };
            return await skills.followEntity(bot, find, follow_dist, seconds);
        })
    },
    {
        name: '!moveAway',
        description: 'Move away from the current location in any direction by a given distance.',
        params: {'distance': { type: 'float', description: 'The distance to move away.', domain: [0, Infinity] }},
        perform: runAsAction(async (agent, distance) => {
            return await skills.moveAway(agent.bot, distance);
        })
    },
    {
        name: '!givePlayer',
        description: 'Give items to the given player.',
        params: {
            'player_name': { type: 'string', description: 'The name of the player to give the items to.' },
            'items': { type: 'ItemCounts', description: 'The items to give and how many of each, like {"stone": 10, "stick": 2}.' }
        },
        perform: runAsAction(async (agent, player_name, items) => {
            return await forEachItem(agent, items, (item_name, num) => skills.giveToPlayer(agent.bot, item_name, player_name, num));
        })
    },
    {
        name: '!consume',
        description: 'Eat/drink the given item.',
        params: {'item_name': { type: 'ItemName', description: 'The name of the item to consume.' }},
        perform: runAsAction(async (agent, item_name) => {
            // not hungry is what it was given for: the rest of a list does not hang on the bite
            return await skills.consume(agent.bot, item_name) || (!agent.bot.interrupt_code && agent.bot.food >= 20);
        })
    },
    {
        name: '!equip',
        description: 'Equip the given item. Commands that dig or fight choose their own tool or weapon, so this does not spare a good one.',
        params: {'item_name': { type: 'ItemName', description: 'The name of the item to equip.' }},
        perform: runAsAction(async (agent, item_name) => {
            return await skills.equip(agent.bot, item_name);
        })
    },
    {
        name: '!putInChest',
        description: 'Put items in a chest: the nearest, or the one given.',
        params: {
            'items': { type: 'ItemCounts', description: 'The items to put in the chest and how many of each, like {"cobblestone": 64, "coal": 12}.' },
            'chest': CHEST,
        },
        perform: runAsAction(async (agent, items, chest) => {
            const found = chest ? findTarget(agent, chest, CHEST) : {};
            if (!found) return false;
            return await forEachItem(agent, items, (item_name, num) => skills.putInChest(agent.bot, item_name, num, found.block));
        })
    },
    {
        name: '!takeFromChest',
        description: 'Take items from a chest: the nearest, or the one given.',
        params: {
            'items': { type: 'ItemCounts', description: 'The items to take and how many of each, like {"iron_ingot": 3, "bread": 5}.' },
            'chest': CHEST,
        },
        perform: runAsAction(async (agent, items, chest) => {
            const found = chest ? findTarget(agent, chest, CHEST) : {};
            if (!found) return false;
            return await forEachItem(agent, items, (item_name, num) => skills.takeFromChest(agent.bot, item_name, num, found.block));
        })
    },
    {
        name: '!viewChest',
        description: 'View the items/counts of a chest: the nearest, or the one given.',
        params: { 'chest': CHEST },
        perform: runAsAction(async (agent, chest) => {
            const found = chest ? findTarget(agent, chest, CHEST) : {};
            if (!found) return false;
            return await skills.viewChest(agent.bot, found.block);
        })
    },
    {
        name: '!recoverItems',
        description: 'After a death: go back for what you dropped, pick it all up and put the armour on. Judges first whether it is worth it. Give it again if something interrupted it.',
        params: {
            'force': { type: 'boolean', description: 'Go even when it is judged not worth it.', optional: true, default: false }
        },
        perform: runAsAction(async (agent, force) => {
            return await skills.recoverItems(agent.bot, force);
        }, false, 10)
    },
    {
        name: '!bankItems',
        description: 'Put what must not be lost in the nearest known chest, or in a new one placed here. Worth it where a chest is on your way or you leave things behind for good, not as a detour. The belongings command says what is in which chest.',
        params: {
            'items': { type: 'ItemCounts', description: 'What to put away and how many of each, like {"blaze_rod": 5}. All rods, pearls, eyes, diamonds, obsidian and netherite if left out.', optional: true }
        },
        perform: runAsAction(async (agent, items) => {
            return await skills.bankItems(agent.bot, items ?? null);
        })
    },
    {
        name: '!discard',
        description: 'Throw items away from where you stand. For five minutes you do not pick up that kind by yourself again. In a closed cell or tunnel they are shut in the wall.',
        params: {
            'items': { type: 'ItemCounts', description: 'The items to discard and how many of each, like {"dirt": 64, "rotten_flesh": 3}.' }
        },
        perform: runAsAction(async (agent, items) => {
            const kept = keepSnowballs(agent.bot, items); // (4.9) snowballs stay for the crystals
            if (kept.said) skills.log(agent.bot, kept.said);
            if (!Object.keys(kept.items).length) return true;
            return await skills.throwAway(agent.bot, kept.items);
        })
    },
    {
        name: '!collectBlocks',
        description: 'Collect the nearest blocks of a given type.',
        params: {
            'type': { type: 'BlockName', description: 'The block type to collect.' },
            'num': { type: 'int', description: 'The number of blocks to collect.', domain: [1, Number.MAX_SAFE_INTEGER], optional: true, default: 1 },
            'max_seconds': { type: 'int', description: 'Stop after this many seconds and say what was collected. If left out, 120 in the Nether and 540 elsewhere.', domain: [10, 540, '[]'], optional: true }
        },
        perform: runAsAction(async (agent, type, num, max_seconds) => {
            const ok = await skills.collectBlock(agent.bot, type, num, null, max_seconds);
            const got = [...agent.bot.output.matchAll(/Collected (\d+) /g)].at(-1); // some, but fewer than asked for, is not done
            // a few short of a big number is near enough for the rest of a list to go on: a craft says itself what it lacks
            return ok && !(got && Number(got[1]) < num * 0.75);
        }, false, 10) // 10 minute timeout
    },
    {
        name: '!gatherLeaves',
        description: 'Cut leaves off the trees around with shears (made of 2 iron ingots when you carry none) and pick them up: blocks for tunnels, bridges and pillars that cost no pickaxe, 128 in under a minute. Be among trees. They burn, so what is built near lava, fire or blazes and in the End still takes stone by itself: keep a stack of it.',
        params: {
            'num': { type: 'int', description: 'How many. One pair of shears cuts 238.', domain: [1, 1024, '[]'], optional: true, default: 128 },
            'max_minutes': { type: 'float', description: 'After how many minutes to stop.', domain: [0.5, 9, '[]'], optional: true, default: 3 },
        },
        perform: runAsAction(async (agent, num, max_minutes) => { return await skills.gatherLeaves(agent.bot, num, max_minutes); }, false, 10)
    },
    {
        name: '!collectObsidian',
        description: 'Collect obsidian without losing drops to lava: ready-made, or made from a lava pool with your water bucket. Needs a diamond pickaxe, about 10 s a block.',
        params: { 'num': { type: 'int', description: 'How many. A Nether portal takes 10.', domain: [1, 64, '[]'], optional: true, default: 10 } },
        perform: runAsAction(async (agent, num) => {
            return await skills.collectObsidian(agent.bot, num);
        }, false, 15)
    },
    {
        name: '!buildNetherPortal',
        description: 'Build and light a Nether portal in a safe place near you, from 10 obsidian: the sure way is a diamond pickaxe and collectObsidian first. With fewer it tries to cast one from a lava pool, to which it goes when one is within about 128 blocks. That often does not work out, and for it you need a water bucket, an empty bucket or more and 25 cobblestone. Needs flint and steel, or flint and an iron ingot.',
        params: {},
        perform: runAsAction(async (agent) => {
            return await skills.buildNetherPortal(agent.bot);
        }, false, 10)
    },
    {
        name: '!enterNetherPortal',
        description: 'Go through the lit Nether portal that is near, either way, and wait for the other side. Bring into the Nether: a shield, 2 iron ingots and a crafting table for new ones, iron chestplate, leggings too if the iron for them was found, gold boots, an iron sword and a stone one, an iron pickaxe, six stone ones and 8 sticks for more (it wears out two or three in ten minutes over there), blocks and 15 cooked meals; once the portal is lit go through with what you have, never up to the land for more: with fewer than 12 food is a job over there, hoglins: before the rods when no fortress is known or you have under 3 meals, and after them when a fortress is within about 150 blocks. Only with not one meal getReadyForNether goes up for food first. When getReadyForNether says READY you have what it takes: never go back for more iron, with something missing neither. Where both ends are is remembered. From far off, nether with the job portal walks back to it first.',
        params: {},
        perform: runAsAction(async (agent) => {
            return await skills.enterNetherPortal(agent.bot); // memory_bank.js writes down where both ends are
        }, false, 3)
    },
    {
        name: '!getFlint',
        description: 'Get flint out of gravel you carry: puts it down, digs it and takes the drop until there is enough. About one dig in ten gives a flint and uses that gravel up, the others give the gravel back: one gravel for each flint is enough. Four arrows take one flint, one stick and one feather.',
        params: {
            'num': { type: 'int', description: 'How many more flint you want.', domain: [1, 64, '[]'] },
            'max_seconds': { type: 'int', description: 'Stop after this many seconds.', domain: [10, 300, '[]'], optional: true, default: 90 }
        },
        perform: runAsAction(async (agent, num, max_seconds) => {
            return await skills.flintFromGravel(agent.bot, num, max_seconds);
        })
    },
    {
        name: '!craftRecipe',
        description: 'Craft the given recipe a given number of times.',
        params: {
            'recipe_name': { type: 'ItemName', description: 'The name of the output item to craft.' },
            'num': { type: 'int', description: 'The number of times to craft the recipe. This is NOT the number of output items, as it may craft many more items depending on the recipe.', domain: [1, Number.MAX_SAFE_INTEGER], optional: true, default: 1 }
        },
        perform: runAsAction(async (agent, recipe_name, num) => {
            // (r4) for these there is no way back to get more: a craft of their own that throws none on the ground
            const made = /^(ender_eye|blaze_powder)$/.test(recipe_name) ? await craftForEyes(agent.bot, recipe_name, num) : null;
            if (made) return made;
            const instead = pickFirst(agent.bot, recipe_name); // (4.9.1) the first diamonds make a pickaxe
            if (instead) { skills.log(agent.bot, instead.why); return await skills.craftRecipe(agent.bot, instead.recipe, 1); }
            return await skills.craftRecipe(agent.bot, recipe_name, num);
        })
    },
    {
        name: '!smeltItem',
        description: 'Smelt the given item the given number of times, in the nearest furnace or the one given, and STAND there until it is done: 10 seconds an item. For more than one or two use startSmelting. Places a furnace you carry if there is none near.',
        params: {
            'item_name': { type: 'ItemName', description: 'The name of the input item to smelt.' },
            'num': { type: 'int', description: 'The number of times to smelt the item.', domain: [1, Number.MAX_SAFE_INTEGER], optional: true, default: 1 },
            'furnace': FURNACE
        },
        perform: runAsAction(async (agent, item_name, num, furnace) => {
            const found = furnace ? findTarget(agent, furnace, FURNACE) : {};
            if (!found) return false;
            return await skills.smeltItem(agent.bot, item_name, num, found.block);
        })
    },
    {
        name: '!startSmelting',
        description: 'Load a furnace and leave it: done in seconds, and it smelts by itself while you do other things within about 80 blocks. The stats show your furnaces at work, you are told when one is done, and collectSmelted fetches it. What is in a furnace is safe if you die. Uses free furnaces near you, then furnaces you carry, and picks the fuel itself.',
        params: {
            'item_name': { type: 'ItemName', description: 'The name of the input item to smelt.' },
            'num': { type: 'int', description: 'How many to smelt.', domain: [1, Number.MAX_SAFE_INTEGER], optional: true, default: 1 },
            'spread': { type: 'int', description: 'Over how many furnaces to share them out. 16 items take 160 s in one, 40 s in four.', domain: [1, 16, '[]'], optional: true, default: 1 },
            'furnace': { ...FURNACE, description: 'Which furnace to fill first. The nearest free one if left out.' }
        },
        perform: runAsAction(async (agent, item_name, num, spread, furnace) => {
            const found = furnace ? findTarget(agent, furnace, FURNACE) : {};
            if (!found) return false;
            return await skills.startSmelting(agent.bot, item_name, num, spread, found.block);
        })
    },
    {
        name: '!collectSmelted',
        description: 'Go to your furnaces that are done, wherever they are in this dimension, and take what they made, along with the furnaces you had put down for it. With a furnace given, take what that one has made so far and let it go on.',
        params: { 'furnace': { ...FURNACE, description: 'Which furnace. All of yours that are done if left out.' } },
        perform: runAsAction(async (agent, furnace) => {
            const found = furnace ? findTarget(agent, furnace, FURNACE) : {};
            if (!found) return false;
            return await skills.collectSmelted(agent.bot, found.block);
        })
    },
    {
        name: '!clearFurnace',
        description: 'Take all items out of a furnace: the nearest, or the one given.',
        params: { 'furnace': FURNACE },
        perform: runAsAction(async (agent, furnace) => {
            const found = furnace ? findTarget(agent, furnace, FURNACE) : {};
            if (!found) return false;
            return await skills.clearNearestFurnace(agent.bot, found.block);
        })
    },
        {
        name: '!placeHere',
        description: 'Place a given block in the current location. Do NOT use to build structures, only use for single blocks/torches.',
        params: {'type': { type: 'BlockOrItemName', description: 'The block type to place.' }},
        perform: runAsAction(async (agent, type) => {
            let pos = agent.bot.entity.position;
            return await skills.placeBlock(agent.bot, type, pos.x, pos.y, pos.z);
        })
    },
    {
        name: '!fillBlocks',
        description: 'Fill a box between two corners with one block type, or clear it with "air". Much faster than newAction for simple shapes like floors, walls and pillars.',
        params: {
            'type': { type: 'string', description: 'The block type to fill with.' },
            'x1': { type: 'int', description: 'x coordinate of the first corner' },
            'y1': { type: 'int', description: 'y coordinate of the first corner' },
            'z1': { type: 'int', description: 'z coordinate of the first corner' },
            'x2': { type: 'int', description: 'x coordinate of the opposite corner' },
            'y2': { type: 'int', description: 'y coordinate of the opposite corner' },
            'z2': { type: 'int', description: 'z coordinate of the opposite corner' }
        },
        perform: runAsAction(async (agent, type, x1, y1, z1, x2, y2, z2) => {
            return await skills.fillBlocks(agent.bot, type, x1, y1, z1, x2, y2, z2);
        })
    },
    {
        name: '!attack',
        description: 'Attack and kill an entity or a player: the nearest entity of a given type, one by its id, or a player by name, until they die or get away. Remember this is just a game and does not cause real life harm. For pearls nether with job "endermen" is the way: it picks them and heals between. Endermen by hand go well one at a time: ' + ONE_BY_ONE + '. Two at once take most of your health in seconds.',
        params: {
            'target': ATTACKED,
            // (y2b) a hunt in one call: without it a herd takes a call, and a turn of the model, for each animal
            'num': { type: 'int', description: 'With an entity_type: how many of that type to kill, one after another, picking up what each drops.', domain: [1, Number.MAX_SAFE_INTEGER], optional: true, default: 1 }
        },
        perform: runAsAction(async (agent, target, num) => {
            if (target.entity_type && !knowsOfAny(agent.bot, target.entity_type)) return false;
            // (r4) said first, so that it is there too when the fight is cut short
            const enderman = target.entity_type === 'enderman' ? agent.bot.nearestEntity?.(e => e.name === 'enderman') : agent.bot.entities?.[target.entity_id];
            if (enderman?.name === 'enderman' && !mc.isHostile(enderman)) skills.log(agent.bot, `This enderman was calm. That goes well with ${ONE_BY_ONE}. The nether job "endermen" does it that way by itself.`);
            if (target.entity_type) {
                // a fight with a pack kills others than the one it began with: all that die within reach count
                const bot = agent.bot, dead = new Set();
                const died = (entity) => { if (entity?.name === target.entity_type && entity.position.distanceTo(bot.entity.position) < 6) dead.add(entity.id); };
                let killed = 0, alone = 0; // alone: as told by the skill, for a server that does not say who died
                bot.on('entityDead', died);
                try {
                    while (killed < (num ?? 1) && !bot.interrupt_code) {
                        const ok = await skills.attackNearest(bot, target.entity_type, true);
                        if (ok) alone++;
                        killed = Math.max(alone, dead.size);
                        if (!ok) break;
                    }
                } finally { bot.removeListener('entityDead', died); }
                if ((num ?? 1) > 1) skills.log(agent.bot, `Killed ${killed} of the ${num} ${target.entity_type} asked for.`);
                return killed > 0; // fewer than asked for is said, and is no reason to drop the rest of a list
            }
            const found = findTarget(agent, target, ATTACKED);
            // one that is gone is no danger any more, and what it dropped is not what the rest of a list hangs on
            if (!found) return target.entity_id !== undefined;
            if (found.entity.type === 'player') return await skills.attackEntity(agent.bot, found.entity, true);
            return await skills.attackNearest(agent.bot, found.entity.name, true, found.entity);
        })
    },
    {
        name: '!goToBed',
        description: 'Go to a bed and sleep: the nearest, or the one given. By day it sets your respawn point there and does not sleep, and within half a minute of the time to sleep it waits for it.',
        params: { 'bed': BED },
        perform: runAsAction(async (agent, bed) => {
            const found = bed ? findTarget(agent, bed, BED) : {};
            if (!found) return false;
            return await skills.goToBed(agent.bot, found.block);
        })
    },
    {
        name: '!stay',
        description: 'Stay in the current location. You still defend yourself and avoid danger, which ends the stay, and you pick up items dropped near you. It is not a way to rest or heal.',
        params: {
            'seconds': { type: 'int', description: 'The number of seconds to stay. -1 for forever, which is ten minutes while you have a goal.', domain: [-1, Number.MAX_SAFE_INTEGER] },
            'strict': { type: 'boolean', description: 'Stay no matter what: pauses all modes, so you will not defend yourself, flee or pick anything up. Only drowning, lava and fire still end it. Only somewhere safe.', optional: true, default: false },
        },
        perform: runAsAction(async (agent, seconds, strict) => {
            return await skills.stay(agent.bot, longestStay(agent, seconds), strict);
        })
    },
    {
        name: '!setMode',
        description: 'Set a mode to on or off. A mode is an automatic behavior that constantly checks and responds to the environment.',
        params: {
            'mode_name': { type: 'string', description: 'The name of the mode to enable.' },
            'on': { type: 'boolean', description: 'Whether to enable or disable the mode.' }
        },
        perform: async function (agent, mode_name, on) {
            const modes = agent.bot.modes;
            if (!modes.exists(mode_name))
            return `Mode ${mode_name} does not exist.` + modes.getDocs();
            if (modes.isOn(mode_name) === on)
            return `Mode ${mode_name} is already ${on ? 'on' : 'off'}.`;
            modes.setOn(mode_name, on);
            serverProxy.reportModes(modes.getList()); // kept by the MindServer: a restart starts from it
            return `Mode ${mode_name} is now ${on ? 'on' : 'off'}.${modes.whatStays(mode_name, on)}`;
        }
    },
    {
        name: '!goal',
        description: 'Set a goal prompt to endlessly work towards with continuous self-prompting.',
        params: {
            'prompt': { type: 'string', description: 'The goal prompt.' },
        },
        perform: async function (agent, prompt) {
            agent.self_prompter.start(prompt);
        }
    },
    {
        name: '!endGoal',
        description: 'Call when you have accomplished your goal. It will stop self-prompting and the current action. ',
        perform: async function (agent) {
            agent.self_prompter.stop();
            return 'Self-prompting stopped.';
        }
    },
    {
        name: '!showVillagerTrades',
        description: 'Show trades of a specified villager.',
        params: {'villager': VILLAGER},
        perform: runAsAction(async (agent, villager) => {
            const found = findTarget(agent, villager, VILLAGER);
            if (!found) return false;
            return await skills.showVillagerTrades(agent.bot, found.entity.id);
        })
    },
    {
        name: '!tradeWithVillager',
        description: 'Trade with a specified villager.',
        params: {
            'villager': VILLAGER,
            'index': { type: 'int', description: 'The index of the trade you want executed (1-indexed).', domain: [1, Number.MAX_SAFE_INTEGER] },
            'num': { type: 'int', description: 'How many times that trade should be executed.', domain: [1, Number.MAX_SAFE_INTEGER], optional: true, default: 1 },
        },
        perform: runAsAction(async (agent, villager, index, count) => {
            const found = findTarget(agent, villager, VILLAGER);
            if (!found) return false;
            return await skills.tradeWithVillager(agent.bot, found.entity.id, index, count);
        })
    },
    {
        name: '!messageBot',
        description: 'Send a message to another bot, or to all bots. This is the only way to talk to a bot: they do not hear what you say in chat. The message is shown to them with their next prompt, and no reply is owed.',
        params: {
            'recipient': { type: 'string', description: 'The name of the bot, or * for all bots.' },
            'message': { type: 'string', description: 'The message to send.' },
            'interrupt': { type: 'boolean', description: 'Wake the bot to read the message now, whatever it is doing. Use sparingly, when the message cannot wait.', optional: true, default: false },
        },
        perform: async function (agent, target, message, interrupt) {
            target = target.trim();
            if (target !== '*' && !serverProxy.isOtherAgent(target)) {
                const bots = serverProxy.getInGameAgents().filter(b => b !== agent.name);
                return `${target} is not a bot. ` + (bots.length ? `Bots in the game: ${bots.join(', ')}.` : 'There are no other bots in the game.');
            }
            const res = await serverProxy.sendBotMessage(target, message, interrupt);
            if (res.error) return `Message not sent: ${res.error}`;
            if (res.recipients.length === 0) return 'Message not sent: there are no other bots in the game.';
            if (res.recipients.length > 1) {
                // to several bots: one short line for each state they are in, not a sentence for each bot
                const groups = new Map();
                for (const { name, status, action, refused } of res.recipients) {
                    let state;
                    if (status === 'offline' || status === 'no answer') state = 'Not in the game, did not get it';
                    else if (interrupt && !refused) state = 'Reading it now';
                    else if (refused === 'quiet') state = 'Not interrupted (told to be quiet)';
                    else if (refused === 'turn') state = 'Not interrupted (no turn taken since your last interrupt)';
                    else if (refused === 'cooldown') state = 'Not interrupted (you interrupted them a moment ago)';
                    else if (status === 'acting' && action !== 'its goal') state = 'Busy, will see it when done';
                    else if (status === 'idle') state = "Idle, won't see it until woken";
                    else state = 'Will see it with their next prompt';
                    groups.set(state, [...(groups.get(state) ?? []), name]);
                }
                const names = (list) => list.length > 6 ? `${list.slice(0, 6).join(', ')} and ${list.length - 6} more` : list.join(', ');
                return `Message sent to ${res.recipients.length} bots${interrupt ? ' with interrupt' : ''}. `
                    + [...groups].map(([state, list]) => `${state}: ${names(list)}.`).join(' ');
            }
            const told = res.recipients.map(({ name, status, action, refused, wait }) => {
                if (status === 'offline' || status === 'no answer') return `${name} is not in the game and did not get it`;
                const doing = status === 'acting' ? `busy (${action})` : status;
                if (interrupt && !refused) return `${name} was ${doing} and is reading it now`;
                // an interrupt the bot refused is delivered like a message without one, and the sender is told why
                let not_woken = '';
                if (refused === 'quiet') not_woken = `${name} was not interrupted: they have been told to be quiet and take no interrupts. `;
                else if (refused === 'turn') not_woken = `${name} was not interrupted, since they have not taken a turn since your last interrupt. `;
                else if (refused === 'cooldown') not_woken = `${name} was not interrupted, since you interrupted them a moment ago (${wait} s until you can again). `;
                if (status === 'acting' && action === 'its goal') return `${not_woken}${name} is working on a goal, they will see your message with their next prompt`;
                if (status === 'acting') return `${not_woken}${name} is ${doing}, they will see your message when done`;
                if (status === 'thinking') return `${not_woken}${name} is mid-turn, they will see your message with their next prompt, if they take one`;
                return `${not_woken}${name} is idle, they won't see your message until woken`;
            });
            return `Message sent${interrupt ? ' with interrupt' : ''}. ${told.join('. ')}.`;
        }
    },
    {
        name: '!setTimer',
        description: 'Start a timer. When it runs out you are prompted with your message, whatever you are doing then. Use it to come back to something later: to check on a furnace or a crop, to wait for another bot, to do something at a set time. Up to 3 timers can run at once.',
        params: {
            'seconds': { type: 'int', description: 'How many seconds until the timer runs out.', domain: [1, 86400, '[]'] },
            'message': { type: 'string', description: 'What to be reminded of when it runs out.' },
        },
        perform: async function (agent, seconds, message) {
            const res = agent.setTimer(seconds, message);
            const list = res.running.map(t => `"${t.message}" in ${t.left} s`).join(', ');
            if (res.error) return `Timer not set. ${res.error} Running: ${list}.`;
            return `Timer set for ${seconds} seconds. Running (${res.running.length} of 3): ${list}.`;
        }
    },
    {
        name: '!lookAt',
        description: 'Look at a target and get a description of what you see.',
        params: { 'target': LOOKED_AT },
        perform: async function(agent, target) {
            let result = "";
            const actionFn = async () => {
                const found = resolveTarget(agent.bot, target, LOOKED_AT);
                result = found.error ?? await agent.vision_interpreter.lookAt(found);
            };
            await agent.actions.runAction('action:lookAt', actionFn);
            return result;
        }
    },
    {
        name: '!digDown',
        description: 'Digs down a specified distance. Will stop if it reaches lava, water, or a fall of >=4 blocks below the bot.',
        params: {'distance': { type: 'int', description: 'Distance to dig down', domain: [1, Number.MAX_SAFE_INTEGER] }},
        perform: runAsAction(async (agent, distance) => {
            return await skills.digDown(agent.bot, distance)
        })
    },
    {
        name: '!digStairs',
        description: 'Dig a staircase through rock to a height, down or up, that can be walked again both ways. Goes around lava, water, caves and gravel or closes them off, puts up torches if you have any, and reports how far it got. Up again it takes the stairs that are there. Bring a pickaxe and some cobblestone. Safer than digDown and no code needed. Give it again to go on from where it stopped.',
        params: {
            'y': { type: 'int', description: 'The height to stand at in the end, like -54 for diamonds.', domain: [-64, 320] },
            'direction': { type: 'string', description: 'The side to dig to: north, south, east or west. Whichever is best if left out.', optional: true },
        },
        perform: runAsAction(async (agent, y, direction) => {
            return await skills.digStairs(agent.bot, y, direction);
        })
    },
    {
        name: '!digTunnel',
        description: 'Dig a tunnel, 1 wide and 2 high, to a point, with stairs where it goes up or down. Goes around lava, water and gravel or closes them off, bridges gaps, and reports how far it got. The tunnel is open unless you ask for sealed. A sealed tunnel is closed on every side as it goes. It is for solid rock, for getting away from a fight, or to make a cell to eat or fight in: NOT the way to travel in the Nether. Through open air it lays about 6 blocks a step and wears out the pickaxes, and it does not start where the way is mostly open. Over open ground walk or sprint with the shield in hand; over a gap or lava bridge with ONE block under your feet, no sides and no roof (a walk lays it, and stops by itself while a mob that strikes is within 8 blocks). A ghast is no reason for a tunnel or a cell: its fireball is hit back by reflex. Give it again to go on from where it stopped.',
        params: {
            'x': { type: 'int', description: 'The x coordinate to stand at in the end.' },
            'y': { type: 'int', description: 'The y coordinate to stand at in the end.', domain: [-64, 320] },
            'z': { type: 'int', description: 'The z coordinate to stand at in the end.' },
            'sealed': { type: 'boolean', description: 'sealed: only to get away from something, or to sit in. It takes about 6 blocks a step in the open. Left out, the tunnel is open, in the Nether too.', optional: true },
        },
        perform: runAsAction(async (agent, x, y, z, sealed) => {
            // (r4) through the open it is a walk: said, and nothing dug. Only for the player's own command
            const walk = sealed === true ? skills.walkNotTunnel(agent.bot, x, y, z, sealed) : null;
            if (walk) { skills.log(agent.bot, walk); return false; }
            return await skills.digTunnel(agent.bot, x, y, z, sealed);
        })
    },
    ...startActions(runAsAction), // (r4)
    ...endActions(runAsAction),
    {
        name: '!goToSurface',
        description: 'Moves the bot to the highest block above it (usually the surface).',
        params: {},
        perform: runAsAction(async (agent) => {
            return await skills.goToSurface(agent.bot);
        })
    },
    {
        name: '!useOn',
        description: 'Use (right click) the given tool on a target, or on nothing.',
        params: {
            'tool_name': { type: 'string', description: 'Name of the tool to use, or "hand" for no tool.' },
            'target': USED_ON,
        },
        perform: runAsAction(async (agent, tool_name, target) => {
            // the nearest of a type is found by the skill, which knows to take a liquid from its source
            if (target?.entity_type && !knowsOfAny(agent.bot, target.entity_type)) return false;
            const type = target?.entity_type ?? target?.block_type;
            if (!target || type) return await skills.useToolOn(agent.bot, tool_name, type ?? 'nothing');
            const found = findTarget(agent, target, USED_ON);
            if (!found) return false;
            return await skills.useToolOn(agent.bot, tool_name, '', found);
        })
    },
    {
        name: '!nether',
        description: 'Do one of the big jobs of the Nether with a ready routine. Bring: a shield in the off hand and 2 iron ingots for new ones (one lasts for 6 to 8 endermen; a new one takes 1 ingot and 6 planks of one kind, which warped stems make), a crafting table, iron chestplate, leggings too if the iron for them was found, gold boots against piglins, an iron sword (it lasts 250 blows, and the hunt for the pearls alone takes about 200) and a stone one, an iron pickaxe, six stone ones, and 8 sticks and 15 cobblestone or blackstone for more (netherrack makes none), blocks (netherrack from solid rock, or cobblestone; nether bricks only by the blazes, and never out of your own tunnel or cell) and 15 cooked meals (that hunt eats most of them). A helmet is not needed, and no iron is worth a way back home. A closed way is only to get away from something or to sit in: it takes no blocks through rock and about 6 a step through open air. Blocks are stocked once, and again only under 40; a job says so before it starts when it has too few. Jobs: '
            + '"find_fortress", "find_warped_forest", "find_crimson_forest": an open walk until one is in sight, call again to go on. Another place seen on the way is kept and told. '
            + '"blazes": blaze rods. Best given with a blaze spawner in sight and within 64 blocks (a far fortress may be approached on foot to 40): it goes there by a closed tunnel and fights from a closed cell that opens one block only while a blaze is in reach. A crowd of blazes is no hindrance. Heals by itself and ends closed in. About half the blazes drop a rod. 7 rods are enough for the 14 eyes, never more: it stops there by itself, with powder, eyes and the chests you know counted. Give it time (seconds=600 or more). Then do not stay at the spawner: out of sight of the blazes by the shortest safe way, walking where nothing hostile is near and closed in only while something is after you, heal there, and on to the endermen in the warped forest with the rods on you, no way back to a chest. '
            + '"endermen": ender pearls, 14 in all and never more: it stops there by itself, with eyes and the chests you know counted. Call it IN the warped forest, down among the endermen, not from a cliff over them. It goes from one to the next by itself: one that stands alone on firm ground with the sword and the shield, two or more together, or with food short, from a stand they can not get into, and heals closed in between. Pearls and rods stay on you, no chest is needed (bank=true puts them in one you carry). About half drop a pearl. It goes on through the forest by itself and keeps two meals for the way on; with no more than that it needs 16 health and goes from stands alone. When nobody is left to be got at it says so and ends. '
            + '"hoglins": raw porkchops, in a crimson forest, at 18 health with the shield: the way to food in the Nether. Cook them (never throw away your one furnace and the coal), or eat them raw for a quarter of the healing. "barter": give gold ingots to piglins. "portal": back to the known portal and through it, or, when its obsidian is in your bag, one built where you stand. With a diamond pickaxe on you the first job you give beside the portal you came in by takes ten obsidian out of its frame first, closed in, about two minutes: that portal is gone then, and you carry the next one. '
            + '"stronghold": from the last pearl to the stronghold, much quicker than home first and over land (seconds=900). With 7 rods, 14 pearls, 10 obsidian, flint and steel and a diamond pickaxe on you it builds a portal near where you stand, throws the eyes outside and walks to the stronghold from there, all in one call: you do not come home on the way. Without the obsidian it goes home by the known portal and throws the eyes there. When it stops on the way, call it again: it goes on from there.',
        params: {
            'job': { type: 'string', description: 'One of the jobs above.' },
            'num': { type: 'int', description: 'How many more pearls, rods or porkchops to get (never past 14 pearls and 7 rods in all), or how many ingots to spend.', domain: [1, 64, '[]'], optional: true, default: 6 },
            'seconds': { type: 'int', description: 'The time limit.', domain: [20, 900, '[]'], optional: true, default: 300 },
            'bank': { type: 'boolean', description: 'Only for "endermen": put pearls and rods in a chest you carry after every few.', optional: true, default: false }
        },
        perform: runAsAction(async (agent, job, num, seconds, bank) => {
            const bot = agent.bot;
            const jobs = {
                find_fortress: () => skills.findInNether(bot, 'fortress', seconds),
                find_warped_forest: () => skills.findInNether(bot, 'warped_forest', seconds),
                find_crimson_forest: () => skills.findInNether(bot, 'crimson_forest', seconds),
                endermen: () => skills.huntEndermen(bot, num, seconds, bank),
                hoglins: () => skills.huntHoglins(bot, num, seconds),
                blazes: () => skills.undermineBlazes(bot, num, seconds),
                barter: () => skills.barterWithPiglins(bot, num, '', seconds),
                portal: () => skills.wayOut(bot),
                stronghold: () => skills.strongholdThroughNether(bot, seconds),
            };
            if (!Object.hasOwn(jobs, job)) {
                skills.log(bot, `There is no job "${job}". Jobs: ${Object.keys(jobs).join(', ')}.`);
                return false;
            }
            // the obsidian for a second portal, right beside the first: these two see to the frame by themselves
            if (!['portal', 'stronghold'].includes(job)) { await skills.frameFirst(bot); if (bot.interrupt_code) return false; }
            return !!await jobs[job]();
        })
    },
];
