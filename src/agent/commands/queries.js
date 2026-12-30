import * as world from '../library/world.js';
import * as mc from '../../utils/mcdata.js';
import * as senses from '../library/senses.js';
import { serverProxy } from '../mindserver_proxy.js';
import { Vec3 } from 'vec3';
import { resolveTarget, LOCATED, PLACE } from './target.js';
import { isHostile } from '../library/mobs.js';
import { isKnown, knowsMob, mobNote, mobPlace, onlyHeard, recallPlaces, sightNote, unseenHint } from '../library/sight.js';
import { furnaceReport } from '../library/smelting.js';
import { pickUses, pickUsesSaid, USES_LOW, USES_TOLD } from '../library/digging.js';
import { belongingsLines, chestsOf, describeDeath, listItems } from '../library/belongings.js';


const pad = (str) => {
    return '\n' + str + '\n';
}

const BOSSES = ['ender_dragon', 'end_crystal', 'wither'];
const DANGEROUS_BLOCKS = /^(lava|fire|soul_fire|magma_block|cactus|powder_snow|campfire|soul_campfire|sweet_berry_bush|wither_rose)$/;
const USEFUL_BLOCKS = /_ore$|_log$|_stem$|_bed$|^water$|chest$|spawner$|portal|^(ancient_debris|barrel|furnace|blast_furnace|smoker|crafting_table|anvil|obsidian|crying_obsidian|respawn_anchor|brewing_stand|ladder)$/;

// queries are commands that just return strings and don't affect anything in the world
export const queryList = [
    {
        name: "!writeNote",
        description: "Keep a fact for the whole run. Notes are shown to you every turn, survive restarts and are never summarised away. Same key again replaces it, empty text deletes it. Use it for coordinates with dimension (home, chests, portals, fortress, stronghold, deaths), eye bearings, lessons and the current plan.",
        params: {
            'key': { type: 'string', description: 'A short name, like nether_portal_1.' },
            'text': { type: 'string', description: 'The fact, at most 1500 characters. All notes together: at most 20000.' }
        },
        perform: function (agent, key, text) { return agent.history.note(key, text); }
    },
    {
        name: "!rememberPlace",
        description: "Remember a place under a name, with the dimension you are in. It is shown to you every turn with its distance and direction, and goToPlace takes you there. Portals you use, chests you open, the bed you slept in and your deaths are remembered without this.",
        params: {
            'name': { type: 'string', description: 'A short name, like home. The same name again replaces it.' },
            'note': { type: 'string', description: 'What is there, at most 200 characters.', optional: true },
            'position': { ...PLACE, description: 'Where it is. Where you stand if left out.' }
        },
        perform: function (agent, name, note, position) {
            const [x, y, z] = position?.block_loc ?? agent.bot.entity.position.toArray();
            return agent.bank.remember(name, { x, y, z }, agent.bot.game.dimension, note);
        }
    },
    {
        name: "!forgetPlace",
        description: "Forget a remembered place that is no longer of use.",
        params: { 'name': { type: 'string', description: 'The name of the place.' } },
        perform: function (agent, name) { return agent.bank.forget(name); }
    },
    {
        name: "!recall",
        description: "Search your older messages, which are no longer in the conversation: what a command answered, code you wrote, what you saw. Use it before doing something over because you forgot how it went.",
        params: { 'words': { type: 'string', description: 'One to three words that are all in the message, like "stronghold angle".' } },
        perform: function (agent, words) { return agent.history.recall(words); }
    },
    {
        name: "!stats",
        description: "Your place, health, hunger, armour, what hurt you, the time, and the run clock with the time to beat. Already in every prompt, as are inventory, nearbyBlocks and entities within 32 blocks.", 
        perform: function (agent) {
            let bot = agent.bot;
            let res = 'STATS';
            let pos = bot.entity.position;
            // display position to 2 decimal places
            res += `\n- Position: x: ${pos.x.toFixed(2)}, y: ${pos.y.toFixed(2)}, z: ${pos.z.toFixed(2)}, facing ${senses.facing(bot)}`;
            // Gameplay
            res += `\n- Gamemode: ${bot.game.gameMode}`;
            // to one decimal: rounded, half a heart was "0 / 20" on a bot that was alive
            res += `\n- Health: ${Math.round(bot.health * 10) / 10} / 20`;
            res += `\n- Hunger: ${Math.round(bot.food)} / 20${bot.food <= 6 ? ' (too low to heal or sprint)' : bot.food < 18 ? ' (too low to heal)' : ''}`;
            // what the body feels, each only when there is something to say
            for (const [name, felt] of [['Air', senses.breath(bot)], ['Hurt', senses.recentHits(bot)], ['Effects', senses.effects(bot)]])
                if (felt) res += `\n- ${name}: ${felt}`;
            res += `\n- Armour: ${senses.armourPoints(bot)} / 20`;
            // (r4) the pickaxes, once they are nearly worn out: a bot dug by hand in the open Nether with none left
            const picks = bot.inventory.items().some(item => item.name.endsWith('_pickaxe'));
            if ((picks || bot.game.dimension !== 'overworld') && pickUses(bot) < USES_TOLD) res += `\n- Pickaxes: ${pickUsesSaid(bot)}${pickUses(bot) < USES_LOW ? '. TOO FEW for a new cell or a long tunnel: make stone pickaxes first, shut in' : ''}`;
            res += `\n- Dimension: ${bot.game.dimension}`;
            res += `\n- Biome: ${world.getBiomeName(bot)}`;
            let weather = "Clear";
            if (bot.rainState > 0)
                weather = "Rain";
            if (bot.thunderState > 0)
                weather = "Thunderstorm";
            res += `\n- Weather: ${weather}`;
            // let block = bot.blockAt(pos);
            // res += `\n- Artficial light: ${block.skyLight}`;
            // res += `\n- Sky light: ${block.light}`;
            // light properties are bugged, they are not accurate


            // the clock, where tick 0 of the day is 6:00 am, and the part of the day after it
            const ticks = bot.time.timeOfDay;
            const minutes = Math.floor(((ticks + 6000) % 24000) * 0.06);
            const hour = Math.floor(minutes / 60);
            const clock = `${hour % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${hour < 12 ? 'am' : 'pm'}`;
            if (bot.game.dimension === 'overworld') res += `\n- Time: ${clock} (${ticks < 6000 ? 'Morning' : ticks < 12000 ? 'Afternoon' : ticks < 12542 ? `Evening, you can sleep in ${Math.ceil((12542 - ticks) / 20)} s` : 'Night'}`;
            else res += `\n- Time: no day or night here (it is ${clock} in the overworld`;
            // monsters come out from tick 13000 to about 23500
            if (bot.game.dimension === 'overworld')
                res += ticks < 13000 ? `, monsters come out in ${Math.ceil((13000 - ticks) / 1200)} min` : ticks < 23500 ? `, monsters are out, light in ${Math.ceil((23500 - ticks) / 1200)} min` : '';
            res += ')';

            // get the bot's current action
            let action = agent.actions.currentActionLabel;
            if (agent.isIdle())
                action = 'Idle';
            res += `\n- Current Action: ${action}`;
            const furnaces = furnaceReport(bot);
            if (furnaces) res += `\n- Furnaces at work: ${furnaces}`;
            for (const line of belongingsLines(bot)) res += `\n- ${line}`;

            // players and other bots are in entities, which tells the near ones from the rest
            const modes = Object.entries(bot.modes.getJson());
            const named = (on) => modes.filter(mode => !!mode[1] === on).map(mode => mode[0]).join(', ') || 'none';
            res += `\n- Agent Modes ON: ${named(true)}. OFF: ${named(false)}.\n`;
            const run_clock = agent.bank?.clockLine?.();
            if (run_clock) res += `- ${run_clock}\n`;
            return pad(res);
        }
    },
    {
        name: "!inventory",
        description: "What you carry and wear, with the uses left.",
        perform: function (agent) {
            let bot = agent.bot;
            let inventory = world.getInventoryCounts(bot);
            let res = 'INVENTORY';
            // the uses left of each tool, weapon and piece of armour, for the kinds of which one has been used
            const uses = {};
            const worn = new Set(bot.inventory.slots.filter(item => item?.durabilityUsed > 0).map(item => item.name));
            for (const item of bot.inventory.slots) {
                if (item && worn.has(item.name) && senses.usesLeft(item) !== null) (uses[item.name] ??= []).push(senses.usesLeft(item));
            }
            for (const item in inventory) {
                if (inventory[item] && inventory[item] > 0)
                    res += `\n- ${item}: ${inventory[item]}${uses[item] ? ` (uses left: ${uses[item].sort((a, b) => a - b).join(', ')})` : ''}`;
            }
            if (res === 'INVENTORY') {
                res += ': Nothing';
            }
            if (agent.bot.game.gameMode === 'creative') {
                res += '\n(You have infinite items in creative mode. You do not need to gather resources, and placing a block does not need it in your inventory!!)';
            }

            let helmet = bot.inventory.slots[5];
            let chestplate = bot.inventory.slots[6];
            let leggings = bot.inventory.slots[7];
            let boots = bot.inventory.slots[8];
            res += '\nWEARING: ';
            if (helmet)
                res += `\nHead: ${helmet.name}`;
            if (chestplate)
                res += `\nTorso: ${chestplate.name}`;
            if (leggings)
                res += `\nLegs: ${leggings.name}`;
            if (boots)
                res += `\nFeet: ${boots.name}`;
            if (!helmet && !chestplate && !leggings && !boots)
                res += 'Nothing';

            // these are in the counts above too: this says which of them are in the hands
            let off_hand = bot.inventory.slots[bot.getEquipmentDestSlot('off-hand')];
            if (bot.heldItem || off_hand) {
                res += '\nHOLDING: ';
                if (bot.heldItem)
                    res += `\nMain hand: ${bot.heldItem.name}`;
                if (off_hand)
                    res += `\nOff hand: ${off_hand.name}`;
            }
            const free = bot.inventory.emptySlotCount();
            if (free <= 6)
                res += `\nFREE SLOTS: ${free}`;

            return pad(res);
        }
    },
    {
        name: "!belongings",
        description: "What you own and do not carry: which chest holds what, as you last saw it, and what lies where you died. Survives restarts.",
        perform: function (agent) {
            const bot = agent.bot;
            const lines = (bot.belongings?.deaths ?? []).map(death => describeDeath(bot, death));
            for (const { at, dimension, kind, items, distance } of chestsOf(bot))
                lines.push(`${kind} at (${at.x}, ${at.y}, ${at.z}) in the ${dimension}${Number.isFinite(distance) ? `, ${Math.round(distance)} blocks away` : ''}: ${listItems(items, 20) || 'empty'}`);
            return pad('BELONGINGS\n' + (lines.map(line => `- ${line}`).join('\n') || 'No chest opened yet, and nothing dropped by a death.'));
        }
    },
    {
        name: "!nearbyBlocks",
        description: "Get the blocks near the bot.",
        perform: function (agent) {
            let bot = agent.bot;
            let res = 'NEARBY_BLOCKS';
            let blocks = world.getNearestBlocks(bot);
            let block_details = new Map(); // what each kind is called, with its nearest block and how many there are
            
            for (let block of blocks) {
                let details = block.name;
                if (block.name === 'water' || block.name === 'lava') {
                    details += block.metadata === 0 ? ' (source)' : ' (flowing)';
                }
                const kind = block_details.get(details);
                if (kind) kind.count++;
                else block_details.set(details, { block, count: 1 });
            }
            // what burns or hurts, and what is worth going to, with its place. The rest is only named
            const located = [], named = [];
            for (let [details, { block, count }] of block_details) {
                const danger = DANGEROUS_BLOCKS.test(block.name);
                if (!danger && !USEFUL_BLOCKS.test(block.name)) { named.push(details); continue; }
                const { x, y, z } = block.position;
                const line = `\n- ${danger ? 'DANGER ' : ''}${details}: ${count}, nearest at (${x}, ${y}, ${z}), ${Math.round(bot.entity.position.distanceTo(block.position.offset(0.5, 0, 0.5)))} away, ${senses.direction(bot, block.position.offset(0.5, 0, 0.5))}`;
                if (danger) located.unshift(line); else located.push(line);
            }
            res += located.join('');
            if (named.length) res += `\n- also within 8 blocks: ${named.join(', ')}`;
            if (block_details.size === 0) {
                res += ': none';
            } 
            else {
                res += '\n- ' + world.getSurroundingBlocks(bot).join('\n- ');
                res += `\n- First Solid Block Above Head: ${world.getFirstBlockAboveHead(bot, null, 32)}`;
            }
            return pad(res);
        }
    },
    {
        name: "!blockAt",
        description: "The block at the given coordinates, with its state like facing or half.",
        params: {
            'x': { type: 'int', description: 'x coordinate' },
            'y': { type: 'int', description: 'y coordinate' },
            'z': { type: 'int', description: 'z coordinate' }
        },
        perform: function (agent, x, y, z) {
            const block = agent.bot.blockAt(new Vec3(x, y, z));
            if (!block) return pad(`The block at (${x}, ${y}, ${z}) is too far away to read.`);
            if (!isKnown(agent.bot, block.position)) return pad(`You can not see the block at (${x}, ${y}, ${z}) and have not seen it before.`);
            const state = Object.entries(block.getProperties()).map(([key, value]) => `${key}=${value}`).join(',');
            return pad(`Block at (${x}, ${y}, ${z}): ${block.name}${state ? `[${state}]` : ''}`);
        }
    },
    {
        name: "!locate",
        description: 'Find where a target is, without going there.',
        params: {
            'target': LOCATED,
            'search_range': { type: 'float', description: 'How far to look for the nearest entity or block of a type.', domain: [10, 512, '[]'], optional: true, default: 64 }
        },
        perform: function (agent, target, range) {
            const bot = agent.bot;
            const found = resolveTarget(bot, target, { ...LOCATED, range });
            if (found.error) return pad(found.error);
            const entity = found.entity;
            const position = found.block ? found.block.position : entity.position.floored();
            const what = found.hidden ? 'A block you have not seen' : found.block ? found.block.name : entity.type === 'player' ? `Player ${entity.username}` : `${entity.name} (entity ${entity.id})`;
            const away = Math.round(bot.entity.position.distanceTo(found.block ? position.offset(0.5, 0.5, 0.5) : entity.position));
            return pad(`${what} is at (${position.x}, ${position.y}, ${position.z}), ${away} blocks away${found.block && !found.hidden ? sightNote(bot, position) : ''}.`);
        }
    },
    {
        name: "!describeBlocks",
        description: 'List where the nearest blocks of a type are, nearest first.',
        params: {
            'type': { type: 'BlockName', description: 'The block type to look for.' },
            'num': { type: 'int', description: 'How many of the nearest to list, 10 at most.', domain: [1, 10, '[]'], optional: true, default: 5 }
        },
        perform: function (agent, type, num) {
            const bot = agent.bot;
            const RANGE = 64;
            const blocks = world.getNearestBlocks(bot, type, RANGE, num);
            const far = blocks.length < num ? recallPlaces(bot, type, 512, Math.min(3, num - blocks.length)) : [];
            if (blocks.length === 0 && far.length === 0) return pad(`There is no ${type} within ${RANGE} blocks.${unseenHint(bot)}`);
            let res = `NEAREST ${type}`;
            for (const block of blocks) {
                const { x, y, z } = block.position;
                res += `\n- (${x}, ${y}, ${z}), ${Math.round(bot.entity.position.distanceTo(block.position.offset(0.5, 0.5, 0.5)))} blocks away${sightNote(bot, block.position)}`;
            }
            for (const { position: { x, y, z }, distance, note } of far)
                res += `\n- (${x}, ${y}, ${z}), ${Math.round(distance)} blocks away, too far to see now, ${note}`;
            return pad(res);
        }
    },
    {
        name: "!scanBlocks",
        description: "List the blocks inside a box between two corners. Boxes of up to 2048 blocks also get a top-down map of every layer. Blocks only, no entities.",
        params: {
            'x1': { type: 'int', description: 'x coordinate of the first corner' },
            'y1': { type: 'int', description: 'y coordinate of the first corner' },
            'z1': { type: 'int', description: 'z coordinate of the first corner' },
            'x2': { type: 'int', description: 'x coordinate of the opposite corner' },
            'y2': { type: 'int', description: 'y coordinate of the opposite corner' },
            'z2': { type: 'int', description: 'z coordinate of the opposite corner' }
        },
        perform: function (agent, x1, y1, z1, x2, y2, z2) {
            return pad(world.scanBlocks(agent.bot, x1, y1, z1, x2, y2, z2));
        }
    },
    {
        name: "!craftable",
        description: "What you can craft with what you carry.",
        perform: function (agent) {
            let craftable = world.getCraftableItems(agent.bot);
            let res = 'CRAFTABLE_ITEMS';
            for (const item of craftable) {
                res += `\n- ${item}`;
            }
            if (res == 'CRAFTABLE_ITEMS') {
                res += ': none';
            }
            return pad(res);
        }
    },
    {
        name: "!entities",
        description: "The players and entities near you, with their ids.",
        params: {
            'range': { type: 'int', description: 'How far to look for entities, in blocks.', domain: [1, 128], optional: true, default: 32 }
        },
        perform: async function (agent, range = 32) {
            let bot = agent.bot;
            let res = 'NEARBY_ENTITIES';
            let players = world.getNearbyPlayers(bot, 64).filter(player => knowsMob(bot, player)).map(player => player.username);
            let bots = serverProxy.getInGameAgents().filter(b => b !== agent.name);
            // a bot is nearby when it is seen, like a player. The rest are in the world somewhere, another dimension
            // perhaps, and are listed apart: called nearby, they were looked for where they were not
            const seen = players;
            players = players.filter(p => !bots.includes(p));

            for (const player of players) {
                res += `\n- Human player: ${player}`;
            }
            // what each bot is doing, so that a message to it can be judged: it is asked of the MindServer
            const statuses = bots.length ? await serverProxy.getAgentStatuses() : [];
            const botLine = (name) => {
                const state = statuses.find(s => s.name === name);
                const doing = !state || state.status === 'no answer' ? '' : state.status === 'acting' ? ` (busy: ${state.action})` : ` (${state.status})`;
                return `\n- Bot player: ${name}${doing}`;
            };
            for (const name of bots.filter(b => seen.includes(b))) res += botLine(name);
            const others = bots.filter(b => !seen.includes(b));

            // every entity by type, nearest first, each with the id a command can take as a target and where it is
            const MAX_LISTED = 6; // of one type: a herd is not listed whole
            const byType = new Map();
            const dropped = []; // items on the ground are only counted: there can be a great many
            // the dragon and its crystals are told however far off they are: the fight is as wide as the island
            const near = world.getNearbyEntities(bot, range).filter(entity => knowsMob(bot, entity));
            const far = world.getNearbyEntities(bot, 512).filter(entity => BOSSES.includes(entity.name) && !near.includes(entity) && knowsMob(bot, entity));
            for (const entity of [...near, ...far]) {
                if (entity.name === 'item') dropped.push(entity);
                if (entity.type === 'player' || entity.name === 'item' || entity === bot.entity)
                    continue;
                if (!byType.has(entity.name)) byType.set(entity.name, []);
                byType.get(entity.name).push(entity);
            }
            // the enemies first, and of a type those that are after the bot
            const enemies = (entities) => entities.filter(isHostile).length;
            const types = [...byType].sort((a, b) => (enemies(b[1]) > 0) - (enemies(a[1]) > 0));
            for (const [entityType, entities] of types) {
                entities.sort((a, b) => isHostile(b) - isHostile(a));
                const threat = senses.threat(bot, entities[0]);
                const alike = entities.every(entity => senses.threat(bot, entity) === threat); // then it is said once
                const most = BOSSES.includes(entityType) ? 10 : MAX_LISTED;
                const listed = entities.slice(0, most).map(entity => {
                    const place = mobPlace(bot, entity), { x, y, z } = place.floored(), unseen = mobNote(bot, entity);
                    let note = '';
                    if (entityType === 'villager')
                        note = entity.metadata && entity.metadata[16] === 1 ? ' (baby, cannot trade)' : ` (${world.getVillagerProfession(entity)})`;
                    if (entityType === 'ender_dragon') note = senses.dragonState(bot, entity);
                    if (!alike) note += senses.threat(bot, entity);
                    // one that is only heard is not placed to the block
                    if (onlyHeard(bot, entity)) return `id ${entity.id}${note}${unseen}, about ${Math.round(place.distanceTo(bot.entity.position))} away, ${senses.direction(bot, place).split(', ')[0]}`;
                    return `id ${entity.id}${note} at (${x}, ${y}, ${z}), ${Math.round(place.distanceTo(bot.entity.position))} away, ${senses.direction(bot, place)}${unseen || (senses.isBehindBlocks(bot, entity) ? ', behind blocks' : '')}`;
                });
                // the enemies are listed first, so what is left out can be nearer than they are
                const more = entities.length > most ? `, and ${entities.length - most} more, the nearest ${Math.round(Math.min(...entities.slice(most).map(entity => entity.position.distanceTo(bot.entity.position))))} away` : '';
                res += `\n- entities: ${entities.length} ${entityType}(s)${alike ? threat : ''}: ${listed.join('; ')}${more}`;
            }

            if (dropped.length) {
                const { x, y, z } = dropped[0].position.floored();
                res += `\n- dropped items: ${dropped.length}, nearest at (${x}, ${y}, ${z}), ${senses.direction(bot, dropped[0].position)}`;
            }

            if (res == 'NEARBY_ENTITIES') {
                res += ': none';
            }
            if (others.length) res += '\nOther bots in world:' + others.map(botLine).join('');
            return pad(res);
        }
    },
    {
        name: "!modes",
        description: "What each mode does, and whether it is on.",
        perform: function (agent) {
            return agent.bot.modes.getDocs();
        }
    },
    {
        name: '!getCraftingPlan',
        description: "The steps to craft an item from raw materials, and what of them you do not have yet.",
        params: {
            item_name: { 
                type: 'string', 
                description: 'The item that we are trying to craft' 
            },
            num: { 
                type: 'int',
                description: 'The quantity of the item that we are trying to craft',
                optional: true,
                domain: [1, Infinity, '[)'], // Quantity must be at least 1,
                default: 1
            }
        },
        perform: function (agent, targetItem, quantity = 1) {
            let bot = agent.bot;

            // Fetch the bot's inventory
            const curr_inventory = world.getInventoryCounts(bot); 
            const target_item = targetItem;
            let existingCount = curr_inventory[target_item] || 0;
            let prefixMessage = '';
            if (existingCount > 0) {
                curr_inventory[target_item] -= existingCount;
                prefixMessage = `You already have ${existingCount} ${target_item} in your inventory. If you need to craft more,\n`;
            }

            // Generate crafting plan
            try {
                let craftingPlan = mc.getDetailedCraftingPlan(target_item, quantity, curr_inventory);
                craftingPlan = prefixMessage + craftingPlan;
                return pad(craftingPlan);
            } catch (error) {
                console.error("Error generating crafting plan:", error);
                return `An error occurred while generating the crafting plan: ${error.message}`;
            }
            
            
        },
    },
];
