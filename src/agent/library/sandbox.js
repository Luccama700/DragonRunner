// What generated code is given to work with: the bot, the skills, and a few packages. All of it goes through one
// membrane (membrane.js), so none of it is a bare host object. The SES compartment (lockdown.js) keeps generated
// code away from process, fs and the network, and this keeps what it is handed from being a way round that.
//
// The bot is handed over nearly whole. newAction exists to do things we did not think of, so this is a DENY list:
// only properties with no benign use for generated code are blocked.
//
//   _client, socket, session, options - the raw protocol client: arbitrary packets,
//       the connection socket, and the account's session/access token
//   loadPlugin, loadPlugins            - loading host code as a "plugin"
//   end, quit, connect                 - connection control
//   emit, _events, _eventsCount        - faking lifecycle events like 'kicked' or 'idle'
//       confuses the agent; listening with on/once still works
//   (what these stand for is refused by whatever other way it comes, too: see membrane.js)
//   belongings                         - the record of deaths and chests, saved to a file and read on every tick of
//       the clock; skills.knownChests is how code reads it
//
// tests/unit/sandbox.test.js tries the known ways out, and tests/agent/sandbox.tests.js walks everything reachable
// from the bot on a real server. Run both after adding a plugin or a package.

import { createRequire } from 'module';
import { EventEmitter } from 'events';
import { types } from 'util';
import { Vec3 } from 'vec3';
import { makeMembrane } from './membrane.js';
import { honestProperty, honestValue, isHonest, knowsMob, nearestKnown } from './sight.js';
import * as skills from './skills.js';
import * as world from './world.js';

const hostRequire = createRequire(import.meta.url);

export const BLOCKED = [
    '_client', 'socket', 'session', 'options',
    'loadPlugin', 'loadPlugins',
    'end', 'quit', 'connect',
    'emit', '_events', '_eventsCount',
    'belongings',
];

/**
 * The packages generated code can ask for with require(). Each is here because it only computes: it holds game
 * data or builds plain objects, and opens no file, socket or process. A package that can do more than that must
 * not be added, the membrane does not make it safe. Models know these from mineflayer code, and write
 * `require('minecraft-data')(bot.version)` without being asked to.
 * Each entry is given the membrane and the bot, and returns what require() answers with.
 */
const PACKAGES = {
    // game data: blocks, items, recipes, foods, entities... Shared with mineflayer, so it is read-only
    'minecraft-data': ({ readOnly }, bot) => (version) => readOnly(hostRequire('minecraft-data')(version ?? bot.version)),
    'vec3': () => hostRequire('vec3'),
    // the goals to give bot.pathfinder, and Movements to configure it. Not the plugin itself
    'mineflayer-pathfinder': () => {
        const { goals, Movements } = hostRequire('mineflayer-pathfinder');
        return { goals, Movements };
    },
    'prismarine-item': () => hostRequire('prismarine-item'),
    'prismarine-block': () => hostRequire('prismarine-block'),
    'prismarine-entity': () => hostRequire('prismarine-entity'),
    'prismarine-recipe': () => hostRequire('prismarine-recipe'),
};
export const PACKAGE_NAMES = Object.keys(PACKAGES);

let intrinsics = null;
/**
 * Everything of the language itself that a program has without being given it. Nothing until lockdown() has frozen it.
 * Not the methods of a Map, a promise or a typed array: those only work on the real one, so they go through a proxy.
 */
function sharedIntrinsics() {
    if (intrinsics) return intrinsics;
    if (typeof Compartment !== 'function' || !Object.isFrozen(Object.prototype)) return new WeakSet();
    intrinsics = new WeakSet();
    const generic = new Set([Object.prototype, Function.prototype, Array.prototype]); // these work on a proxy just as well
    const visit = (value, is_global = false) => {
        if ((typeof value !== 'object' || value === null) && typeof value !== 'function' || intrinsics.has(value) || !Object.isFrozen(value)) return;
        intrinsics.add(value);
        visit(Reflect.getPrototypeOf(value));
        if (!is_global && typeof value !== 'function' && !generic.has(value)) return;
        for (const key of Reflect.ownKeys(value)) {
            const { value: held, get, set } = Reflect.getOwnPropertyDescriptor(value, key);
            for (const part of [held, get, set]) visit(part);
        }
    };
    const { globalThis: bare } = new Compartment();
    for (const key of Reflect.ownKeys(bare)) if (key !== 'globalThis') visit(Reflect.getOwnPropertyDescriptor(bare, key).value, true);
    return intrinsics;
}

const LISTENING = ['on', 'once', 'addListener', 'prependListener', 'prependOnceListener'];
const guarding = new WeakMap(); // a program's listener -> the one that is really on the bot
const from_programs = new WeakSet(); // the ones that are really on the bot
const written = new WeakMap(); // and back: what the program wrote
/**
 * A listener of a program that throws does so in the middle of the bot's own work, with nobody to catch it, and that
 * ended the whole process. What it throws goes to the program's output, twenty times at most: some events come every tick.
 */
function ownListeners(bot, object, prop) {
    const adds = LISTENING.includes(prop);
    if (!(object instanceof EventEmitter)) return undefined;
    // the bot's own listeners are its reflexes, its walking and its connection: a program neither gets them, to call or
    // to take off, nor takes them off all together. It wrote bot.removeAllListeners('physicsTick') to clean up, and no
    // path was walked again until the process was started anew
    const own = (event) => object.rawListeners(event).filter(listener => from_programs.has(listener) || from_programs.has(listener.listener));
    if (prop === 'listeners' || prop === 'rawListeners') return (event) => own(event).map(listener => written.get(listener.listener ?? listener));
    if (prop === 'removeAllListeners') return (...events) => {
        for (const event of events.length ? [events[0]] : object.eventNames())
            for (const listener of own(event)) object.removeListener(event, listener.listener ?? listener);
        return object;
    };
    if (!adds && prop !== 'removeListener' && prop !== 'off') return undefined;
    return (event, listener) => {
        if (typeof listener === 'function' && adds && !guarding.has(listener)) {
            let times = 0;
            const failed = (err) => { if (++times <= 20) skills.log(bot, `Your listener for ${String(event)} threw: ${err?.message ?? err}`); };
            const guard = function (...args) {
                // on "honest" an event about a mob it can not know of does not reach a program (a mob has a speed, a block has none)
                if (isHonest() && args.some(thing => thing?.velocity && thing.id !== undefined && !knowsMob(bot, thing))) return;
                try {
                    const result = Reflect.apply(listener, this, args);
                    if (types.isPromise(result)) result.catch(failed);
                } catch (err) { failed(err); }
            };
            guarding.set(listener, guard);
            written.set(guard, listener);
            from_programs.add(guard);
        }
        // one that is not the program's own stays on
        if (!adds && typeof listener === 'function' && !guarding.has(listener)) return object;
        object[prop](event, guarding.get(listener) ?? listener); // what is no function, node says so itself
        return object;
    };
}

/** On "honest" the mob lists of world hold for a program only what the bot knows of. The skills and fights use them as they are. */
function knownMobs(bot, object, prop) {
    if (object !== world || !isHonest()) return undefined;
    const known = (entity) => knowsMob(bot, entity);
    if (prop === 'getNearestEntityWhere') return (_, fits, range = 16) => nearestKnown(bot, fits, range);
    if (prop === 'getNearbyEntities' || prop === 'getNearbyPlayers') return (_, range) => world[prop](bot, range).filter(known);
    if (prop === 'getNearbyEntityTypes') return () => [...new Set(world.getNearbyEntities(bot, 16).filter(known).map(entity => entity.name))];
    if (prop === 'getNearbyPlayerNames') return () => [...new Set(world.getNearbyPlayers(bot, 64).filter(known).map(player => player.username))];
    return undefined;
}

/** A program that pauses self_preservation, or turns it off, keeps the part of it that saves the bot from drowning, lava and fire. */
function ownModes(bot, object, prop) {
    if (!bot.modes?.pauseFromCode || object !== bot.modes) return undefined;
    if (prop === 'pause') return (name) => bot.modes.pauseFromCode(name);
    if (prop === 'unpause') return (name) => bot.modes.unpauseFromCode(name);
    if (prop === 'setOn') return (name, on) => name === 'self_preservation' && !on ? bot.modes.pauseFromCode(name) : bot.modes.setOn(name, on);
    return undefined;
}

/**
 * @param {import('mineflayer').Bot} bot the real mineflayer bot.
 * @returns {{ bot: object, endowments: object, wrap: Function, unwrap: Function, isGuest: Function }} the `bot` to call generated code with, the
 *   globals for its compartment, and unwrap(value) to get the host's own object back from something it threw.
 */
export function makeSandbox(bot) {
    // what the bot has not seen is kept from generated code too: see sight.js
    const membrane = makeMembrane({
        guarded: bot, blocked: BLOCKED,
        shared: sharedIntrinsics(),
        instead: (object, prop) => knownMobs(bot, object, prop) ?? ownModes(bot, object, prop) ?? ownListeners(bot, object, prop) ?? honestProperty(bot, object, prop),
        disguise: (value) => honestValue(bot, value),
    });
    const loaded = new Map();
    const load = (name) => {
        if (!Object.hasOwn(PACKAGES, name))
            throw new Error(`Can not require '${name}'. Available in generated code: ${PACKAGE_NAMES.join(', ')}.`);
        if (!loaded.has(name)) loaded.set(name, PACKAGES[name](membrane, bot));
        return loaded.get(name);
    };
    if (bot.registry) membrane.readOnly(bot.registry);

    const endowments = {
        skills: membrane.wrap(skills),
        world: membrane.wrap(world),
        log: membrane.wrap(skills.log),
        Vec3: membrane.wrap(Vec3),
        require: membrane.wrap((name) => load(String(name))),
    };
    // the two things nearly all mineflayer code starts by requiring, ready to use
    endowments.goals = membrane.wrap(load('mineflayer-pathfinder').goals);
    if (bot.version) endowments.mcData = membrane.wrap(load('minecraft-data')());

    return { bot: membrane.wrap(bot), endowments, wrap: membrane.wrap, unwrap: membrane.unwrap, isGuest: (value) => from_programs.has(value) || membrane.isGuest(value) };
}

/** Just the wrapped bot, for tests. */
export function makeBotFacade(bot) {
    return makeSandbox(bot).bot;
}
