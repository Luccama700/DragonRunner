import { getBlockId, getItemId } from "../../utils/mcdata.js";
import { actionsList } from './actions.js';
import { queryList } from './queries.js';
import { convertTarget, describeTargetType, TARGET_DOCS, TARGET_FIELDS } from './target.js';
import settings from '../settings.js';
import { sightRule } from '../library/sight.js';

// Commands are kept by their name with a "!" in front, as players type them. The models write them without.
//
// A model uses a command by ending its response with a code block labeled "command", holding JSON:
//
//     ```command
//     {"name": "collectBlocks", "params": {"type": "oak_log", "num": 10}}
//     ```
//
// Several commands go in the one block as a list, [{"name": ...}, {"name": ...}], and run in order (tempo.js).
//
// Nothing else in a response runs, so a model can talk about commands freely. Players can still type the old
// form in chat, !collectBlocks("oak_log", 10), with the arguments in the order the params are defined in.
//
// A command marked operatorOnly is for the people running the bot, like !restart. Players can type it and the
// MindServer page can run it, but it is not in the docs given to the model and a model's block can not use it.

const commandList = queryList.concat(actionsList);
const commandMap = {};
for (let command of commandList) {
    commandMap[command.name] = command;
}

const withBang = (name) => name.startsWith('!') ? name : '!' + name;
const withoutBang = (name) => name.startsWith('!') ? name.substring(1) : name;

export function getCommand(name) {
    return commandMap[withBang(name)];
}

export function blacklistCommands(commands) {
    const unblockable = ['!stop', '!stats', '!inventory', '!goal'];
    for (let command_name of commands) {
        command_name = withBang(command_name);
        if (unblockable.includes(command_name)){
            console.warn(`Command ${command_name} is unblockable`);
            continue;
        }
        delete commandMap[command_name];
        const index = commandList.findIndex(command => command.name === command_name);
        if (index !== -1)
            commandList.splice(index, 1);
    }
}

export function commandExists(commandName) {
    return getCommand(commandName) !== undefined;
}

export function isAction(name) {
    name = withBang(name);
    return actionsList.find(action => action.name === name) !== undefined;
}

/**
 * Converts a string into a boolean.
 * @param {string} input
 * @returns {boolean | null} the boolean or `null` if it could not be parsed.
 * */
function parseBoolean(input) {
    switch(String(input).toLowerCase()) {
        case 'false':
        case 'f':
        case '0':
        case 'off':
            return false;
        case 'true':
        case 't':
        case '1':
        case 'on':
            return true;
        default:
            return null;
    }
}

/**
 * @param {number} value - the value to check
 * @param {number} lowerBound
 * @param {number} upperBound
 * @param {string} endpointType - The type of the endpoints represented as a two character string. `'[)'` `'()'`
 */
function checkInInterval(number, lowerBound, upperBound, endpointType) {
    switch (endpointType) {
        case '[)':
            return lowerBound <= number && number < upperBound;
        case '()':
            return lowerBound < number && number < upperBound;
        case '(]':
            return lowerBound < number && number <= upperBound;
        case '[]':
            return lowerBound <= number && number <= upperBound;
        default:
            throw new Error('Unknown endpoint type:', endpointType)
    }
}

function commandParams(command) {
    return command.params ? Object.entries(command.params) : [];
}

const TYPE_NAMES = {
    'float': 'number',
    'int': 'integer',
    'BlockName': 'string',
    'ItemName': 'string',
    'BlockOrItemName': 'string',
    'boolean': 'boolean',
    'string': 'string',
    'ItemCounts': 'object of item name to count',
};

const fixItemName = (name) => name.endsWith('plank') || name.endsWith('seed') ? name + 's' : name; // "oak_plank", "wheat_seed"

/**
 * Checks an object of item names and counts, like {"oak_log": 5, "cobblestone": 32}. Text like
 * "oak_log 5, cobblestone 32" is taken too, which is what a form field gives.
 * @returns {{value: Object<string, number>} | {error: string}}
 */
function convertItemCounts(commandName, name, value) {
    const wanted = `Param '${name}' of ${commandName} must be an object of item names and how many of each, like {"oak_log": 5, "cobblestone": 32}`;
    let counts = value;
    if (typeof counts === 'string') {
        const text = counts.trim();
        if (text.startsWith('{')) {
            try { counts = JSON.parse(text); } catch (err) { return { error: `${wanted}, but was given ${JSON.stringify(value)}.` }; }
        } else {
            counts = {};
            for (const part of text.split(',').map(part => part.trim()).filter(part => part !== '')) {
                const match = part.match(/^["']?(\w+)["']?\s*[:=\s]\s*(-?[\d.]+)$/);
                if (!match)
                    return { error: `${wanted}, but was given ${JSON.stringify(value)}.` };
                counts[match[1]] = (counts[match[1]] ?? 0) + Number(match[2]);
            }
        }
    }
    if (counts === null || typeof counts !== 'object' || Array.isArray(counts))
        return { error: `${wanted}, but was given ${JSON.stringify(value)}.` };
    const checked = {};
    for (let [item, count] of Object.entries(counts)) {
        const given = count;
        item = fixItemName(item.trim());
        if (getItemId(item) == null)
            return { error: `Invalid item type: ${item}.` };
        if (typeof count === 'string' && count.trim() !== '')
            count = Number(count.trim());
        if (typeof count !== 'number' || !Number.isInteger(count) || count < 1)
            return { error: `The count of ${item} in param '${name}' of ${commandName} must be a whole number of 1 or more, but was given ${JSON.stringify(given)}.` };
        checked[item] = (checked[item] ?? 0) + count;
    }
    if (Object.keys(checked).length === 0)
        return { error: `${wanted}, but it was empty.` };
    return { value: checked };
}

function describeType(param) {
    let text = param.type === 'Target' ? describeTargetType(param) : TYPE_NAMES[param.type] ?? param.type;
    if (param.optional)
        text += param.default !== undefined ? `, optional, default ${JSON.stringify(param.default)}` : ', optional';
    return text;
}

/**
 * Checks one argument and converts it to the param's type. Numbers and booleans may come as strings, from players.
 * @returns {{value: any} | {error: string}}
 */
function convertArg(command, name, param, value) {
    const commandName = withoutBang(command.name);
    let arg = value;
    switch (param.type) {
        case 'int':
        case 'float': {
            if (typeof arg === 'string' && arg.trim() !== '')
                arg = Number(arg.trim());
            if (typeof arg !== 'number' || Number.isNaN(arg))
                return { error: `Param '${name}' of ${commandName} must be a ${TYPE_NAMES[param.type]}, but was given ${JSON.stringify(value)}.` };
            if (param.type === 'int' && !Number.isInteger(arg))
                return { error: `Param '${name}' of ${commandName} must be a whole number, but was given ${value}.` };
            const domain = param.domain;
            if (domain) {
                const endpoints = domain[2] ?? '[)'; // By default the lower bound is included and the upper is not.
                // a little too much of something that could have been left out is no reason to drop a whole list
                if (param.optional && arg >= domain[1] && !checkInInterval(arg, domain[0], domain[1], endpoints)) {
                    const most = endpoints[1] === ']' ? domain[1] : param.type === 'int' ? domain[1] - 1 : null;
                    if (most !== null) return { value: most, note: `${name} can be ${most} at the most, so that was used` };
                }
                if (!checkInInterval(arg, domain[0], domain[1], endpoints))
                    return { error: `Param '${name}' of ${commandName} must be in ${endpoints[0]}${domain[0]}, ${domain[1]}${endpoints[1]}, but was given ${arg}.` };
            }
            return { value: arg };
        }
        case 'boolean': {
            arg = typeof arg === 'boolean' ? arg : parseBoolean(arg);
            if (arg === null)
                return { error: `Param '${name}' of ${commandName} must be true or false, but was given ${JSON.stringify(value)}.` };
            return { value: arg };
        }
        case 'BlockName':
        case 'ItemName':
        case 'BlockOrItemName':
        case 'string': {
            if (typeof arg === 'number' || typeof arg === 'boolean')
                arg = String(arg);
            if (typeof arg !== 'string')
                return { error: `Param '${name}' of ${commandName} must be a string, but was given ${JSON.stringify(value)}.` };
            if (param.type === 'string')
                return { value: arg };
            arg = fixItemName(arg);
            if (param.type === 'BlockName' && getBlockId(arg) == null)
                return { error: `Invalid block type: ${arg}.` };
            if (param.type === 'ItemName' && getItemId(arg) == null)
                return { error: `Invalid item type: ${arg}.` };
            if (param.type === 'BlockOrItemName' && getBlockId(arg) == null && getItemId(arg) == null)
                return { error: `Invalid block or item type: ${arg}.` };
            return { value: arg };
        }
        case 'ItemCounts':
            return convertItemCounts(commandName, name, value);
        case 'Target':
            return convertTarget(commandName, name, param, value);
        default:
            throw new Error(`Command '${command.name}' parameter '${name}' has an unknown type: ${param.type}`);
    }
}

function describeParams(command) {
    const params = commandParams(command);
    if (params.length === 0)
        return `${withoutBang(command.name)} takes no params.`;
    return `The params of ${withoutBang(command.name)} are: ` +
        params.map(([name, param]) => `${name} (${describeType(param)})`).join(', ') + '.';
}

/**
 * Checks the params of a command by name and puts them in the order its perform function takes them.
 * @param {string} name - the command's name, with or without the "!".
 * @param {Object} params - the arguments by param name.
 * @returns {{commandName: string, args: any[], params: Object} | {error: string}}
 */
export function buildCommand(name, params = {}) {
    if (typeof name !== 'string' || name.trim() === '')
        return { error: 'The command has no "name".' };
    const command = getCommand(name.trim());
    if (!command)
        return { error: `${withoutBang(name.trim())} is not a command.` };
    if (params === null || params === undefined)
        params = {};
    if (typeof params !== 'object' || Array.isArray(params))
        return { error: `"params" must be an object of param names and values. ${describeParams(command)}` };

    const defined = commandParams(command);
    const unknown = Object.keys(params).filter(key => !command.params || !(key in command.params));
    if (unknown.length > 0)
        return { error: `${withoutBang(command.name)} has no param ${unknown.map(key => `'${key}'`).join(', ')}. ${describeParams(command)}` };

    const args = [];
    const checked = {}, notes = [];
    for (const [param_name, param] of defined) {
        // a target that can be left out may also be given as "nothing", which players type for no target
        const no_target = param.type === 'Target' && typeof params[param_name] === 'string' && /^(nothing|none|)$/i.test(params[param_name].trim());
        if (!(param_name in params) || params[param_name] === null || no_target) {
            if (param.optional) {
                args.push(param.default);
                continue;
            }
            return { error: `${withoutBang(command.name)} is missing param '${param_name}'. ${describeParams(command)}` };
        }
        const converted = convertArg(command, param_name, param, params[param_name]);
        if (converted.error)
            return { error: converted.error };
        args.push(converted.value);
        checked[param_name] = converted.value;
        if (converted.note) notes.push(converted.note);
    }
    return { commandName: command.name, args, params: checked, ...(notes.length && { note: notes.join('; ') }) };
}

const FENCE = /```([^\n`]*)\n?([\s\S]*?)```/g;
const COMMAND_LABEL = 'command';
const MAX_STEPS = 8; // commands in one block

/** One command as a model wrote it, checked: what buildCommand gives. */
function readCommand(json) {
    // other key names are common enough to accept
    const name = json.name ?? json.command;
    // only models write these blocks, and some commands are for the people running the bot
    if (typeof name === 'string' && getCommand(name.trim())?.operatorOnly)
        return { error: `${withoutBang(name.trim())} can only be used by a player, not by you.` };
    const built = buildCommand(name, json.params ?? json.parameters ?? json.args ?? json.arguments);
    return json.optional === true && !built.error ? { ...built, optional: true } : built;
}

/** A list of commands, checked as a whole before any of it runs: the first, with the others in `next`. */
function readCommands(list) {
    if (list.length > MAX_STEPS)
        return { error: `The command block holds ${list.length} commands, and ${MAX_STEPS} is the most. None was run.` };
    const steps = list.map(readCommand);
    const bad = steps.findIndex(step => step.error);
    if (bad >= 0)
        return { error: list.length > 1 ? `Command ${bad + 1} of ${list.length}: ${steps[bad].error} None was run.` : steps[bad].error };
    // what a program did has to be read before anything goes on: the list ends with it
    const program = steps.findIndex(step => step.commandName === '!newAction');
    if (program >= 0 && program < steps.length - 1) steps[program].dropped = steps.splice(program + 1);
    return list.length > 1 ? { ...steps[0], next: steps.slice(1) } : steps[0];
}

/**
 * The first command of a list that is still being written, checked, once that one is whole and more is to come.
 * @param {string} text - the start of a model's response.
 * @returns {null | {commandName: string, args: any[], params: Object, start: number} | {error: string}} start is
 *     where the command block begins. null as long as there is none.
 */
export function firstOfList(text) {
    const open = /```command[ \t]*\r?\n\s*\[\s*(?=\{)/.exec(text);
    if (!open) return null;
    const from = open.index + open[0].length;
    let depth = 0, quoted = false;
    for (let i = from; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '\\') i++;
            else if (c === '"') quoted = false;
        }
        else if (c === '"') quoted = true;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) {
            if (!/^\s*,/.test(text.substring(i + 1))) return null; // the only one, or not known yet
            try {
                return { ...readCommand(JSON.parse(text.substring(from, i + 1))), start: open.index };
            } catch (err) {
                return { error: err.message };
            }
        }
    }
    return null;
}

/**
 * Finds the command a model's response ends with: the last code block labeled "command". A block labeled
 * "json", or not labeled at all, also counts when its JSON names a command, since models fall back to those.
 * @param {string} message - a response from a model.
 * @returns {null | {start: number, end: number} & ({commandName: string, args: any[], params: Object, next?: Object[]} | {error: string})}
 *   null when there is no command. start and end are where the block is in the message. For a block that holds a list
 *   this is the first command of it, and the others are in next.
 */
export function parseCommandBlock(message) {
    if (typeof message !== 'string' || !message.includes('```'))
        return null;
    let found = null;
    for (const match of message.matchAll(FENCE)) {
        const label = match[1].trim().toLowerCase();
        const body = match[2].trim();
        const position = { start: match.index, end: match.index + match[0].length };
        const labeled = label === COMMAND_LABEL;
        if (!labeled && label !== 'json' && label !== '')
            continue;
        let json;
        try {
            json = JSON.parse(body);
        } catch (err) {
            if (labeled)
                found = { ...position, error: `The command block is not valid JSON (${err.message}). Write it like this:\n` + commandBlock('collectBlocks', { type: 'oak_log', num: 10 }) };
            continue;
        }
        const list = Array.isArray(json) ? json : [json];
        if (list.length === 0 || list.some(item => item === null || typeof item !== 'object' || Array.isArray(item))) {
            if (labeled)
                found = { ...position, error: 'The command block must hold one JSON object, with a "name" and "params", or a list of such objects.' };
            continue;
        }
        const named = (item) => { const name = item.name ?? item.command; return typeof name === 'string' && commandExists(name.trim()); };
        if (!labeled && !list.every(named))
            continue;
        found = { ...position, ...readCommands(list) };
    }
    return found;
}

// JSON on one line, with the spaces people put in: {"name": "stats"}
function oneLineJson(value) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value))
        return '{' + Object.entries(value).map(([key, v]) => JSON.stringify(key) + ': ' + oneLineJson(v)).join(', ') + '}';
    return JSON.stringify(value);
}

/** Writes a command the way models are asked to, as a labeled code block. */
export function commandBlock(name, params = {}) {
    const json = Object.keys(params).length > 0 ? { name, params } : { name };
    return '```' + COMMAND_LABEL + '\n' + oneLineJson(json) + '\n```';
}

const MAX_SHOWN_PARAM_LENGTH = 250;

/**
 * A param's value as a person would say it: a target is the thing it names, zombie, entity 4312 or (1, 64, -3),
 * and items and their counts are "5 oak_log, 32 cobblestone". Anything else is as it was written.
 */
function readableValue(value) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        const keys = Object.keys(value);
        if (keys.length === 1 && TARGET_FIELDS.includes(keys[0])) {
            const inner = value[keys[0]];
            if (keys[0] === 'block_loc') return `(${[].concat(inner).join(', ')})`;
            return keys[0] === 'entity_id' ? `entity ${inner}` : String(inner);
        }
        if (keys.length > 0 && keys.every(key => typeof value[key] === 'number'))
            return keys.map(key => `${value[key]} ${key}`).join(', ');
    }
    return JSON.stringify(value);
}

/** A short, readable form of a parsed command, for chat.*/
export function formatCommand(parsed) {
    const params = Object.entries(parsed.params ?? {}).map(([name, value]) => {
        if (typeof value === 'string' && value.length > MAX_SHOWN_PARAM_LENGTH)
            value = value.substring(0, MAX_SHOWN_PARAM_LENGTH) + '...';
        return `${name}=${readableValue(value)}`;
    });
    return [withoutBang(parsed.commandName), ...params].join(' ');
}

// The old syntax, which players can still type in chat: !commandName or !commandName("arg", 1.2, true)
const legacyRegex = /!(\w+)(?:\(((?:-?\d+(?:\.\d+)?|true|false|"[^"]*"|'[^']*')(?:\s*,\s*(?:-?\d+(?:\.\d+)?|true|false|"[^"]*"|'[^']*'))*)\))?/
const legacyArgRegex = /-?\d+(?:\.\d+)?|true|false|"[^"]*"|'[^']*'/g;

/** Returns the name of the old-style command in a player's message, like "!stop", or null. */
export function containsLegacyCommand(message) {
    const match = message.match(legacyRegex);
    return match ? '!' + match[1] : null;
}

/**
 * Parses an old-style command from a player's message. Arguments are matched to params in the order they are defined.
 * @returns {{commandName: string, args: any[], params: Object} | {error: string}}
 */
export function parseLegacyCommand(message) {
    const match = message.match(legacyRegex);
    if (!match)
        return { error: 'Command is incorrectly formatted.' };
    const command = getCommand(match[1]);
    if (!command)
        return { error: `${match[1]} is not a command.` };
    const args = (match[2] ? match[2].match(legacyArgRegex) : []).map(arg => {
        arg = arg.trim();
        if ((arg.startsWith('"') && arg.endsWith('"')) || (arg.startsWith("'") && arg.endsWith("'")))
            arg = arg.substring(1, arg.length - 1);
        return arg;
    });
    let defined = commandParams(command);
    const params = {};
    // a param of items and counts takes the rest of the arguments, as pairs: "oak_log", 5, "cobblestone", 32.
    // an optional param after it, like which chest, can then not be given in this form
    const counts_at = defined.findIndex(([, param]) => param.type === 'ItemCounts');
    if (counts_at >= 0 && defined.slice(counts_at + 1).every(([, param]) => param.optional))
        defined = defined.slice(0, counts_at + 1);
    const last = defined[defined.length - 1];
    if (last && last[1].type === 'ItemCounts') {
        const pairs = args.splice(defined.length - 1);
        if (args.length < defined.length - 1 || pairs.length < 2 || pairs.length % 2 !== 0)
            return { error: `Command ${command.name} takes ${defined.slice(0, -1).map(([name]) => name + ', ').join('')}then an item name and a count, any number of times. Like ${command.name}(${defined.slice(0, -1).map(([name]) => `"${name}", `).join('')}"oak_log", 5, "cobblestone", 32)` };
        const counts = {};
        for (let i = 0; i < pairs.length; i += 2) {
            const count = Number(pairs[i + 1]);
            if (Number.isNaN(count) || pairs[i + 1] === '')
                return { error: `Command ${command.name} was given ${JSON.stringify(pairs[i + 1])} as the count of ${pairs[i]}.` };
            counts[pairs[i]] = (counts[pairs[i]] ?? 0) + count;
        }
        params[last[0]] = counts;
    }
    const required = defined.filter(([, param]) => !param.optional).length;
    if (!(last && last[0] in params) && (args.length < required || args.length > defined.length)) {
        const wanted = required === defined.length ? `${defined.length}` : `${required} to ${defined.length}`;
        return { error: `Command ${command.name} was given ${args.length} args, but requires ${wanted} args. ${describeParams(command)}` };
    }
    args.forEach((arg, i) => { params[defined[i][0]] = arg; });
    return buildCommand(command.name, params);
}

/**
 * Runs a command.
 * @param {Agent} agent
 * @param {{commandName: string, args: any[]} | {error: string} | {name: string, params: Object}} command -
 *   a command from parseCommandBlock, parseLegacyCommand or buildCommand, or a name and params to build one from.
 * @returns {Promise<string | undefined>} what the command reports, or an error message.
 */
export async function executeCommand(agent, command) {
    if (command.name !== undefined && command.commandName === undefined)
        command = buildCommand(command.name, command.params);
    if (command.error)
        return command.error;
    console.log('executing command:', command.commandName, command.params);
    return await getCommand(command.commandName).perform(agent, ...command.args);
}

/**
 * Every command the agent can use, described as data, for building a form for each one in the MindServer page.
 * @returns {{name: string, description: string, action: boolean,
 *   params: {name: string, type: string, description: string, optional: boolean, default?: any, domain?: Array}[]}[]}
 */
export function getCommandSpec() {
    return commandList.map(command => ({
        name: withoutBang(command.name),
        description: command.description,
        action: isAction(command.name),
        params: commandParams(command).map(([name, param]) => ({
            name,
            type: param.type,
            description: param.description,
            optional: !!param.optional,
            ...(param.default !== undefined && { default: param.default }),
            ...(param.domain && { domain: param.domain }),
            ...(param.type === 'Target' && { accepts: param.accepts }),
        })),
    }));
}

// words that say nothing in a param's description when the rest of it only repeats the command's own
const EMPTY_WORDS = new Set(('a an the this that it its is are of to in on by for or and with from at we you your trying which what where who how far many much ' +
    'number quantity amount name value time times if left out leave nearest given one first opposite coordinate item thing each look list get close whether enable disable command').split(' '));
const wordsOf = (text) => text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z]+|-?\d+/g)?.map(word => word.length > 3 ? word.replace(/s$/, '') : word) ?? [];

/** Whether a param's description says something its name, its type and the command's description do not. */
function addsSomething(command, name, param) {
    const known = new Set(wordsOf(`${command.name} ${command.description} ${name} ${describeType(param)} ${param.type === 'Target' ? TARGET_DOCS : ''}`));
    const text = param.type === 'ItemCounts' ? param.description.replace(/, like \{.*?\}/, '') : param.description; // one example, with the type, will do
    if (/[*"]/.test(text)) return true; // a sign or a word to write as it stands, like * for all bots
    return wordsOf(text).some(word => !known.has(word) && !EMPTY_WORDS.has(word));
}

/**
 * The docs of every command, for the prompt. They are most of it, so each command is one line, and a param's
 * description is left out when it only says the command's again. The forms and the errors have them all.
 */
export function getCommandDocs(agent) {
    let docs = `\n*COMMAND DOCS\nYou can use the following commands to perform actions and get information about the world.\n` +
        `To use a command, end your response with a code block labeled "command" that holds a JSON object with the command's name and params, like this:\n` +
        commandBlock('collectBlocks', { type: 'oak_log', num: 10 }) + '\n' +
        `Leave out "params" for a command without any, and leave out an optional param to get its default. Use one block per response, at the very end of it: anything after it is ignored. ` +
        `To do several things in a row, put up to ${MAX_STEPS} commands in that block as a list, like [{"name": "craftRecipe", "params": {"recipe_name": "stick"}}, {"name": "craftRecipe", "params": {"recipe_name": "wooden_pickaxe"}}]. ` +
        `They run in order without waiting for you, which saves the seconds each answer takes, and you get all their results. ` +
        `The rest is dropped when one fails or is interrupted, you are hurt or an enemy comes near. Put "optional": true beside the name of one the rest does not hang on, and the list goes on when it does not work. List what you are sure of, and end the list where you need to see a result before you can decide. ` +
        `Only these blocks run commands. Writing a command's name in your message does nothing, so you can mention commands freely, ` +
        `but don't say you are doing something without the block. Never write the old form with an exclamation mark.\n` +
        sightRule('commands') + TARGET_DOCS;
    for (let command of commandList) {
        if (command.operatorOnly || agent.blocked_actions?.map(withBang).includes(command.name)) {
            continue;
        }
        if (command.name === '!newAction' && settings.allow_insecure_coding === false)
            continue; // it would only answer that it is off
        docs += withoutBang(command.name) + ': ' + command.description.trim();
        const params = commandParams(command).map(([name, param]) =>
            `${name}: (${describeType(param).replace(TYPE_NAMES.ItemCounts, 'item names and counts, like {"oak_log": 5, "coal": 12}')})${addsSomething(command, name, param) ? ' ' + param.description.trim().replace(/\.$/, '') : ''}`);
        docs += (params.length > 0 ? ' Params: ' + params.join('; ') : '') + '\n';
    }
    return docs + '*\n';
}
