// Honest sight (src/agent/library/sight.js), on a world made here from real chunks: what is behind rock is not
// found, listed or handed to generated code, what was seen before is, and it stays cheap.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { mkdirSync, readFileSync, rmSync } from 'fs';
import { createRequire } from 'module';
import { Vec3 } from 'vec3';
import '../../src/agent/commands/index.js'; // before the queries: the two import each other
import settings from '../../src/agent/settings.js';
import { useVersion } from '../../src/utils/mcdata.js';
import { lookAround, findSeenBlocks, isKnown, knowsMob, mobNote, mobPlace, recallPlaces, sightNote } from '../../src/agent/library/sight.js';
import * as world from '../../src/agent/library/world.js';
import { queryList } from '../../src/agent/commands/queries.js';
import { actionsList } from '../../src/agent/commands/actions.js';
import { endReadiness, portalBlocks, setSpawnNearPortal } from '../../src/agent/library/end_spawn.js';
import { resolveTarget, ATTACKED, CHEST } from '../../src/agent/commands/target.js';
import { makeCompartment, lockdown } from '../../src/agent/library/lockdown.js';
import { makeBotFacade, makeSandbox } from '../../src/agent/library/sandbox.js';
import { nextLook, placesToLook, onFirmGround, sinkShaft } from '../../src/agent/library/search.js';
import { findReachable } from '../agent/reach.js';

const require = createRequire(import.meta.url);
const VERSION = '1.21.11';
const registry = require('prismarine-registry')(VERSION);
const Chunk = require('prismarine-chunk')(registry);
const World = require('prismarine-world')(registry);
const Block = require('prismarine-block')(registry);
const blocksPlugin = require('mineflayer/lib/plugins/blocks.js');
useVersion(VERSION);
settings.sight = 'honest'; // what is tested here. The default is "xray"

const id = (name) => registry.blocksByName[name].id;
const state = (name) => registry.blocksByName[name].defaultState;

/** A bot in a world of real chunks: `at(x, y, z)` names the block, or says nothing for air. */
function makeBot(at, { username = 'nobody', radius = 2, feet = new Vec3(0.5, 64, 0.5), low = 40, high = 80 } = {}) {
    const bot = new EventEmitter();
    bot.setMaxListeners(0);
    Object.assign(bot, { username, version: VERSION, registry, game: { dimension: 'overworld', minY: -64, height: 384 }, output: '', entities: {}, players: {} });
    bot._client = new EventEmitter();
    bot.supportFeature = registry.supportFeature;
    bot.entity = { position: feet, eyeHeight: 1.62 };
    blocksPlugin(bot, { version: VERSION, hideErrors: true }); // the real findBlocks and blockAt
    bot.world = new World(null, null).sync;
    bot.world.on('blockUpdate', (before, after) => bot.emit('blockUpdate', before, after));
    for (let cx = -radius; cx < radius; cx++)
        for (let cz = -radius; cz < radius; cz++) {
            const chunk = new Chunk({ minY: -64, worldHeight: 384 });
            for (let y = low; y < high; y++)
                for (let x = 0; x < 16; x++)
                    for (let z = 0; z < 16; z++) {
                        const name = at(cx * 16 + x, y, cz * 16 + z);
                        if (name) chunk.setBlockStateId(new Vec3(x, y, z), state(name));
                    }
            bot.world.setColumn(cx, cz, chunk);
        }
    bot.put = (x, y, z, name) => bot.world.setBlockStateId(new Vec3(x, y, z), state(name));
    return bot;
}

const query = (bot, name, ...args) => queryList.find(q => q.name === name).perform({ bot }, ...args);
const near = (bot, name, range = 32) => findSeenBlocks(bot, { matching: id(name), maxDistance: range, count: 50 }).map(String);

// solid rock with a room 9 wide and 5 high round the bot. One diamond in the wall, one two blocks behind it
const room = (x, y, z) => {
    if (x === 5 && y === 65 && z === 0) return 'diamond_ore';
    if (x === 7 && y === 65 && z === 0) return 'diamond_ore';
    if (x === -7 && y === 65 && z === 0) return 'chest';
    if (x === -8 && y === 65 && z === 0) return 'stone_bricks';
    return Math.abs(x) <= 4 && Math.abs(z) <= 4 && y >= 64 && y < 69 ? null : 'stone';
};

test('a block inside rock is not found, and one in the wall is', () => {
    const bot = makeBot(room);
    assert.equal(bot.findBlocks({ matching: id('diamond_ore'), maxDistance: 32, count: 9 }).length, 2, 'the client holds both');
    assert.deepEqual(near(bot, 'diamond_ore'), ['(5, 65, 0)']);
    assert.deepEqual(world.getNearestBlocks(bot, ['diamond_ore'], 32).map(b => b.position.x), [5]);
    assert.equal(world.getNearestBlock(bot, 'chest', 32), null);
    assert.ok(!world.getNearbyBlockTypes(bot, 16).includes('chest'));
});

test('digging to it shows it', () => {
    const bot = makeBot(room);
    bot.put(5, 65, 0, 'air');
    assert.deepEqual(near(bot, 'diamond_ore'), []);
    bot.put(6, 65, 0, 'air');
    assert.deepEqual(near(bot, 'diamond_ore'), ['(7, 65, 0)']);
});

test('the setting "xray" finds and names everything, as it used to', () => {
    const bot = makeBot(room);
    settings.sight = 'xray';
    try {
        assert.equal(near(bot, 'diamond_ore').length, 2);
        assert.match(query(bot, '!blockAt', 7, 65, 0), /diamond_ore/);
        assert.doesNotMatch(query(bot, '!scanBlocks', 5, 65, 0, 7, 65, 0), /hidden/);
        assert.equal(world.getNearestBlock(bot, 'chest', 32).name, 'chest');
        assert.doesNotMatch(query(bot, '!describeBlocks', 'gold_ore', 5), /can see/);
    } finally { settings.sight = 'honest'; }
});

test('the commands keep quiet about what is hidden', () => {
    const bot = makeBot(room);
    assert.match(query(bot, '!describeBlocks', 'diamond_ore', 5), /\(5, 65, 0\), 5 blocks away$/m);
    assert.doesNotMatch(query(bot, '!describeBlocks', 'diamond_ore', 5), /\(7, 65, 0\)/);
    assert.match(query(bot, '!describeBlocks', 'chest', 5), /There is no chest within 64 blocks\. Only what you can see/);
    assert.match(query(bot, '!blockAt', 7, 65, 0), /can not see the block at \(7, 65, 0\)/);
    assert.match(query(bot, '!blockAt', 5, 65, 0), /diamond_ore/);
    assert.match(query(bot, '!locate', { block_type: 'chest' }, 64), /Could not find any chest/);
    assert.match(query(bot, '!locate', { block_loc: [-7, 65, 0] }, 64), /A block you have not seen is at/);
    const scan = query(bot, '!scanBlocks', 4, 65, 0, 7, 65, 0);
    assert.match(scan, /- diamond_ore: 1\n- air: 1\n- hidden \(not in sight, never seen\): 2/);
    assert.match(scan, /y=65:\n\.A##/);
    assert.match(resolveTarget(bot, { block_loc: [-7, 65, 0] }, CHEST).error, /can not see the block/, 'an error must not name it either');
    const nearby = query(bot, '!nearbyBlocks');
    assert.match(nearby, /diamond_ore/);
    assert.doesNotMatch(nearby, /chest/);
});

test('what was seen is remembered, with how long ago', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
    const bot = makeBot(room);
    lookAround(bot);
    t.mock.timers.tick(180000);
    bot.entity.position = new Vec3(0.5, 50, 20.5); // away, inside the rock
    bot.world.setBlockStateId(new Vec3(0, 50, 20), 0);
    bot.world.setBlockStateId(new Vec3(0, 51, 20), 0);
    assert.deepEqual(near(bot, 'diamond_ore', 40), ['(5, 65, 0)']);
    assert.match(sightNote(bot, new Vec3(5, 65, 0)), /out of sight, seen 3 min ago/);
    assert.match(query(bot, '!describeBlocks', 'diamond_ore', 5), /\(5, 65, 0\), 26 blocks away, out of sight, seen 3 min ago/);
    // and where no chunk is loaded any more
    bot.world.unloadColumn(0, 0);
    assert.deepEqual(near(bot, 'diamond_ore', 40), []);
    assert.equal(recallPlaces(bot, 'diamond_ore')[0].position.toString(), '(5, 65, 0)');
    assert.match(query(bot, '!describeBlocks', 'diamond_ore', 5), /too far to see now, seen 3 min ago/);
    assert.match(query(bot, '!locate', { block_type: 'diamond_ore' }, 64), /The nearest diamond_ore you remember is at \(5, 65, 0\)/);
    bot.game.dimension = 'the_nether';
    assert.deepEqual(recallPlaces(bot, 'diamond_ore'), [], 'each dimension has its own');
});

test('places are still known after a restart, when memory is loaded', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
    const folder = './bots/sight_unit_test';
    mkdirSync(folder, { recursive: true });
    try {
        const first = makeBot(room, { username: 'sight_unit_test' });
        lookAround(first);
        t.mock.timers.tick(30000);
        lookAround(first); // writes them down
        t.mock.timers.tick(270000);
        const start = () => makeBot((x, y, z) => x === 0 && z === 20 && (y === 50 || y === 51) ? null : room(x, y, z), { username: 'sight_unit_test', feet: new Vec3(0.5, 50, 20.5) });
        assert.deepEqual(near(start(), 'diamond_ore', 40), [], 'a new life starts knowing nothing');
        settings.load_memory = true;
        const second = start();
        assert.deepEqual(near(second, 'diamond_ore', 40), ['(5, 65, 0)']);
        assert.match(sightNote(second, new Vec3(5, 65, 0)), /seen 5 min ago/);
        assert.equal(isKnown(second, new Vec3(7, 65, 0)), false);
    } finally {
        delete settings.load_memory;
        rmSync(folder, { recursive: true, force: true });
    }
});

test('a block that changes out of sight is no longer known, and one mined is forgotten', () => {
    const bot = makeBot(room);
    lookAround(bot);
    bot.entity.position = new Vec3(0.5, 50, 20.5);
    bot.put(5, 65, 0, 'gold_ore');
    assert.deepEqual(near(bot, 'gold_ore', 40), []);
    assert.equal(isKnown(bot, new Vec3(5, 65, 0)), false);
    bot.world.unloadColumn(0, 0);
    assert.deepEqual(recallPlaces(bot, 'diamond_ore'), []);
});

test('what the bot puts down is known, also behind a pillar, and what another does there is not', () => {
    const bot = makeBot((x, y, z) => x === 2 && z === 0 && y < 66 && y > 63 ? 'stone' : room(x, y, z));
    bot.entity.position = new Vec3(3.5, 64, 0.5);
    lookAround(bot);
    bot.entity.position = new Vec3(0.5, 64, 0.5); // the pillar is between
    lookAround(bot);
    assert.equal(isKnown(bot, new Vec3(3, 64, 0)), true);
    const before = bot.blockAt(new Vec3(3, 64, 0));
    bot.put(3, 64, 0, 'furnace');
    assert.deepEqual(near(bot, 'furnace'), []);
    bot.emit('blockPlaced', before, bot.blockAt(new Vec3(3, 64, 0))); // as mineflayer tells of the bot's own
    assert.deepEqual(near(bot, 'furnace'), ['(3, 64, 0)']);
});

test('a remembered place that is gone is forgotten when the bot sees that', () => {
    const bot = makeBot(room);
    lookAround(bot);
    const column = bot.world.getColumn(0, 0);
    bot.world.unloadColumn(0, 0);
    assert.equal(recallPlaces(bot, 'diamond_ore').length, 1);
    column.setBlockStateId(new Vec3(5, 65, 0), state('stone')); // changed while it was not loaded
    bot.world.setColumn(0, 0, column);
    for (let i = 0; i < 20; i++) lookAround(bot);
    bot.world.unloadColumn(0, 0);
    assert.deepEqual(recallPlaces(bot, 'diamond_ore'), []);
});

test('glass, water and leaves are seen through, farmland and slabs hide what is under them', () => {
    const behind = (cover) => near(makeBot((x, y, z) => x === 6 && y === 65 && z === 0 ? 'diamond_ore' : x === 5 && y === 65 && z === 0 ? cover : room(x, y, z)), 'diamond_ore').includes('(6, 65, 0)');
    for (const cover of ['glass', 'water', 'oak_leaves', 'torch']) assert.equal(behind(cover), true, cover);
    for (const cover of ['stone', 'lava', 'soul_sand', 'furnace']) assert.equal(behind(cover), false, cover);
    const under = (cover) => near(makeBot((x, y, z) => x === 3 && z === 0 && y === 63 ? 'diamond_ore' : x === 3 && z === 0 && y === 64 ? cover : room(x, y, z)), 'diamond_ore').includes('(3, 63, 0)');
    for (const cover of ['farmland', 'smooth_stone_slab']) assert.equal(under(cover), false, cover);
    assert.equal(under('air'), true);
});

test('lava within a few blocks is heard through rock, and is still not in a list', () => {
    const bot = makeBot((x, y, z) => x === 0 && z === 0 && y === 59 ? 'lava' : x === 20 && z === 0 && y === 59 ? 'lava' : room(x, y, z));
    assert.equal(isKnown(bot, new Vec3(0, 59, 0)), false, 'the feet are 4 blocks above it');
    bot.entity.position = new Vec3(0.5, 62, 0.5);
    assert.equal(isKnown(bot, new Vec3(0, 59, 0)), true, 'two blocks of rock between it and the feet');
    assert.equal(isKnown(bot, new Vec3(20, 59, 0)), false);
    assert.deepEqual(near(bot, 'lava'), []);
});

// ---- mobs ----

/** Puts a mob into the world of a test bot. */
function addMob(bot, mob_id, name, x, y, z) {
    const kind = registry.entitiesByName[name];
    return bot.entities[mob_id] = { id: mob_id, name, type: kind.type, width: kind.width, height: kind.height, metadata: [], isValid: true, position: new Vec3(x, y, z), velocity: new Vec3(0, 0, 0) };
}
/** A bot in the room of the tests above, in wider rock, with mineflayer's own nearestEntity. */
function makeMobBot(at = room) {
    const bot = makeBot(at, { radius: 4, low: 56, high: 76 });
    Object.assign(bot.entity, { id: 1, name: 'player', type: 'player', yaw: 0, pitch: 0, height: 1.8, width: 0.6 });
    bot.entities[1] = bot.entity;
    bot.nearestEntity = (match = () => true) => Object.values(bot.entities).filter(e => e !== bot.entity && match(e))
        .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0] ?? null;
    return bot;
}
const xray = (fn) => { settings.sight = 'xray'; try { return fn(); } finally { settings.sight = 'honest'; } };
const attacked = (bot, target) => resolveTarget(bot, target, ATTACKED);

test('a mob is known in view, for a moment after that, and within hearing', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
    const bot = makeMobBot();
    const seen = addMob(bot, 2, 'zombie', 3.5, 64, 0.5), heard = addMob(bot, 3, 'zombie', 12.5, 64, 0.5), far = addMob(bot, 4, 'zombie', 25.5, 64, 0.5);
    const drop = addMob(bot, 5, 'item', 8.5, 64, 0.5), dragon = addMob(bot, 6, 'ender_dragon', 40, 64, 0);
    assert.deepEqual([seen, heard, far, drop, dragon].map(e => knowsMob(bot, e)), [true, true, false, false, true]);
    assert.deepEqual([seen, heard, dragon].map(e => mobNote(bot, e)), ['', ', heard, not seen', ', out of sight']);
    // whichever way it faces: nothing here looks at the yaw. It goes behind the rock, out of hearing
    seen.position = new Vec3(30.5, 64, 0.5);
    t.mock.timers.tick(3000);
    assert.equal(knowsMob(bot, seen), true);
    assert.match(mobNote(bot, seen), /out of sight, seen 3 s ago/);
    assert.equal(mobPlace(bot, seen).x, 3.5, 'where it was last, not where it is');
    t.mock.timers.tick(2500);
    assert.equal(knowsMob(bot, seen), false);
    // one with the same id is another mob
    assert.equal(knowsMob(bot, addMob(bot, 2, 'zombie', 30.5, 64, 0.5)), false);
    xray(() => { for (const e of [seen, heard, far, drop]) { assert.equal(knowsMob(bot, e), true); assert.equal(mobNote(bot, e), ''); assert.equal(mobPlace(bot, e), e.position); } });
});

test('the list and the places told hold only known mobs, and all of them on "xray"', async () => {
    const bot = makeMobBot();
    addMob(bot, 2, 'cow', 25.5, 64, 0.5); addMob(bot, 3, 'zombie', 12.5, 64, 0.5); addMob(bot, 4, 'item', 8.5, 64, 0.5);
    const list = () => query(bot, '!entities');
    bot.game.gameMode = 'survival';
    const honest = await list();
    assert.doesNotMatch(honest, /cow|dropped items/);
    assert.match(honest, /1 zombie\(s\), HOSTILE: id 3, heard, not seen, about 12 away, right \(east\)/);
    assert.doesNotMatch(honest, /12, 64, 0/, 'not to the block');
    assert.match(attacked(bot, { entity_type: 'cow' }).error, /Could not find any cow within 48 blocks\. Only what you can see/);
    assert.match(attacked(bot, { entity_id: 2 }).error, /No entity with id 2/);
    assert.equal(attacked(bot, { entity_type: 'zombie' }).entity.id, 3);
    assert.match(await query(bot, '!locate', { entity_type: 'cow' }, 64), /Could not find any cow/);
    // what the skills and the fights use is not held to it
    assert.deepEqual(world.getNearbyEntities(bot, 48).map(e => e.id).filter(n => n !== 1), [4, 3, 2]);
    assert.equal(world.getNearestEntityWhere(bot, e => e.name === 'cow', 48).id, 2);
    settings.sight = 'xray';
    try {
        const all = await list();
        assert.match(all, /1 cow\(s\): id 2 at \(25, 64, 0\), 25 away, right \(east\), behind blocks/);
        assert.match(all, /1 zombie\(s\), HOSTILE: id 3 at \(12, 64, 0\), 12 away, right \(east\), behind blocks/);
        assert.match(all, /dropped items: 1, nearest at \(8, 64, 0\)/);
        assert.equal(attacked(bot, { entity_type: 'cow' }).entity.id, 2);
        assert.equal(attacked(bot, { entity_id: 2 }).entity.id, 2);
        assert.equal(attacked(bot, { entity_type: 'pig' }).error, 'Could not find any pig within 48 blocks.');
        assert.deepEqual(world.getNearbyEntities(bot, 48).map(e => e.id).filter(n => n !== 1), [4, 3, 2]);
    } finally { settings.sight = 'honest'; }
});

test('mobs are cheap: a hundred of them behind rock and in view', () => {
    const bot = makeMobBot((x, y, z) => y < 64 ? 'stone' : (x * 7 + z * 13) % 11 === 0 && y < 68 ? 'stone' : null);
    for (let i = 0; i < 100; i++) addMob(bot, 10 + i, i % 5 ? 'enderman' : 'magma_cube', Math.cos(i) * (4 + i * 0.5), 64, Math.sin(i) * (4 + i * 0.5));
    const all = Object.values(bot.entities), clock = Date.now;
    let now = clock();
    Date.now = () => now;
    let fresh = 0, cached = 0;
    try {
        for (let i = 0; i < 50; i++) {
            now += 1000;
            let start = performance.now();
            for (const e of all) knowsMob(bot, e);
            fresh += performance.now() - start;
            start = performance.now();
            for (const e of all) knowsMob(bot, e);
            cached += performance.now() - start;
        }
    } finally { Date.now = clock; }
    console.log(`    100 mobs: ${(fresh / 50).toFixed(3)} ms looked at anew, ${(cached / 50).toFixed(3)} ms asked again`);
    assert.ok(fresh / 50 < 10, `${fresh / 50} ms`);
});

test('the End portal and a bed behind rock are not told. On "xray", and with no setting, they are, as before', async () => {
    const kept = settings.sight;
    const told = async (sight, blocks) => {
        const bot = makeMobBot((x, y, z) => blocks[`${x},${y},${z}`] ?? room(x, y, z));
        const searches = [], find = bot.findBlocks;
        bot.findBlocks = (options) => { searches.push([options.maxDistance, options.count]); return find(options); };
        Object.assign(bot, { health: 20, food: 20, inventory: { items: () => [], slots: [] }, modes: { isOn: () => false, isPaused: () => false, pause() {}, unpause() {} } });
        bot.end_spawn = { pos: new Vec3(300, 70, 0) };
        try {
            settings.sight = sight;
            if (sight === undefined) delete settings.sight;
            const ready = endReadiness(bot).text.match(/blocks from (this portal|you)/)[1];
            await setSpawnNearPortal(bot);
            return { ready, searches, said: bot.output };
        } finally { settings.sight = kept; }
    };
    const frame = { '3,64,3': 'end_portal_frame' }, hidden_frame = { '9,64,0': 'end_portal_frame' }, bed = { '-9,64,-3': 'red_bed' };
    assert.equal((await told('honest', hidden_frame)).ready, 'you');
    assert.equal((await told('honest', frame)).ready, 'this portal');
    const honest = await told('honest', { ...frame, ...bed });
    assert.match(honest.said, /No bed/);
    assert.doesNotMatch(honest.said, /There is a bed/);
    for (const sight of ['xray', undefined]) {
        assert.equal((await told(sight, hidden_frame)).ready, 'this portal');
        const { said, searches } = await told(sight, { ...frame, ...bed });
        assert.match(said, /No bed.*There is a bed .*at -9, 64, -3/);
        assert.deepEqual([searches[0], searches[1], searches.at(-1)], [[128, 64], [48, 64], [32, 8]], 'the searches it always made');
    }
});

test('of an End portal seen in part the whole ring counts, so that the cell for the bed keeps its distance from all of it', async () => {
    // a ring round (0, 66, 6), raised as in a portal room, seen through the doorway of the wall before it
    const ring = (x, y, z) => y === 66 && Math.max(Math.abs(x), Math.abs(z - 6)) === 2 && Math.min(Math.abs(x), Math.abs(z - 6)) < 2 ? 'end_portal_frame'
        : y === 66 && Math.max(Math.abs(x), Math.abs(z - 6)) < 2 ? 'end_portal' : null;
    const hall = (x, y, z) => ring(x, y, z) ?? (z === 2 && x !== 0 ? 'stone' : null) ?? (Math.abs(x) <= 9 && z >= -9 && z <= 20 && y >= 64 && y < 72 ? (y < 66 && Math.abs(x) <= 2 && Math.abs(z - 6) <= 2 ? 'stone_bricks' : null) : 'stone');
    const told = async (sight) => {
        const bot = makeMobBot(hall);
        Object.assign(bot, { health: 20, food: 20, inventory: { items: () => [], slots: [] }, modes: { isOn: () => false, isPaused: () => false, pause() {}, unpause() {} } });
        settings.sight = sight;
        try {
            const seen = findSeenBlocks(bot, { matching: [id('end_portal'), id('end_portal_frame')], maxDistance: 48, count: 64 }).length;
            bot.end_spawn = { pos: new Vec3(300, 70, 0) };
            return { seen, far: endReadiness(bot).text.match(/is (\d+) blocks from this portal/)[1], middle: portalBlocks(bot, 48).length };
        } finally { settings.sight = 'honest'; }
    };
    const honest = await told('honest'), xray = await told('xray');
    assert.ok(honest.seen > 0 && honest.seen < 21, `${honest.seen} of 21 seen`);
    assert.equal(honest.middle, 21);
    assert.deepEqual([xray.seen, xray.middle, xray.far], [21, 21, honest.far]);
});

test('a drop in the hole just dug is known though it is not in view, and one far behind rock is not', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
    const bot = makeMobBot();
    const drop = addMob(bot, 2, 'item', 6.3, 64, 0.5), far = addMob(bot, 3, 'item', 9.5, 64, 0.5);
    assert.equal(isKnown(bot, new Vec3(6, 64, 0)), false, 'the place itself is hidden');
    assert.deepEqual([drop, far].map(e => knowsMob(bot, e)), [true, false]);
    // the bot walks on: it knows for a minute that it lies there
    bot.entity.position = new Vec3(-3.5, 64, 0.5);
    t.mock.timers.tick(30000);
    assert.equal(knowsMob(bot, drop), true);
    t.mock.timers.tick(31000);
    assert.equal(knowsMob(bot, drop), false);
});

test('a thing that comes into view is known in the next tick', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
    const bot = makeMobBot(), cow = addMob(bot, 2, 'cow', 25.5, 64, 0.5);
    assert.equal(knowsMob(bot, cow), false);
    cow.position = new Vec3(3.5, 64, 0.5);
    t.mock.timers.tick(50);
    assert.equal(knowsMob(bot, cow), true);
});

test('attack, goTo and useOn begin for a type of mob only if one is known, and then go on as they always did', async () => {
    // begun: the first thing each skill does with the modes, before it looks for the mob
    const begins = async (name, args, mobs, sight = 'honest') => {
        const bot = makeMobBot();
        Object.assign(bot, { output: '', health: 20, food: 20, on() {}, removeListener() {}, inventory: { items: () => [], slots: [] } });
        let begun = false;
        const mode = () => { begun = true; throw new Error('it sets off'); };
        bot.modes = { isOn: mode, pause: mode, unpause: mode, isPaused: mode };
        const nearest = bot.nearestEntity;
        for (const [id, kind, x] of mobs) addMob(bot, id, kind, x, 64, 0.5);
        const agent = { bot, isIdle: () => true, history: {}, actions: { runAction: async (label, run) => { let success = null; try { success = await run(); } catch (err) { if (!/it sets off/.test(err.message)) throw err; } return { success, message: bot.output }; } } };
        bot.nearestEntity = (fits) => nearest(fits);
        settings.sight = sight;
        try { await actionsList.find(a => a.name === name).perform(agent, ...args); } finally { settings.sight = 'honest'; }
        return { begun: begun || /Found cow/.test(bot.output), said: bot.output };
    };
    const cow = { entity_type: 'cow' };
    for (const [name, args] of [['!attack', [cow, 3]], ['!goTo', [cow, 2, 64]]]) {
        const hidden = await begins(name, args, [[2, 'cow', 25.5]]), none = await begins(name, args, []);
        assert.equal(hidden.begun, false, name);
        assert.match(hidden.said, /There is no cow that you know of\. Only what you can see/);
        assert.equal(hidden.said, none.said, 'it is not told whether there is one behind rock');
        assert.equal((await begins(name, args, [[2, 'cow', 25.5], [3, 'cow', 3.5]])).begun, true, name);
        assert.equal((await begins(name, args, [[2, 'cow', 12.5]])).begun, true, 'heard');
        const xray = await begins(name, args, [[2, 'cow', 25.5]], 'xray');
        assert.equal(xray.begun, true, name);
        assert.doesNotMatch(xray.said, /know of/);
    }
    const use = await begins('!useOn', ['shears', cow], [[2, 'cow', 25.5]]);
    assert.match(use.said, /There is no cow that you know of/);
});

test('the look around, twice a second, does not look at mobs', () => {
    const bot = makeMobBot();
    Object.defineProperty(bot, 'entities', { get() { throw new Error('it asks for the mobs'); } });
    lookAround(bot);
});

// ---- generated code: from here on the clock is frozen by lockdown ----

test('generated code is held to the same', async () => {
    lockdown();
    const bot = makeBot(room);
    const run = async (body) => {
        const sandbox = makeSandbox(bot);
        return await makeCompartment(sandbox.endowments).evaluate(`(async (bot) => { ${body} })`)(sandbox.bot);
    };
    const ORE = id('diamond_ore');
    assert.equal(await run(`return bot.findBlocks({ matching: ${ORE}, maxDistance: 32, count: 9 }).length;`), 1);
    assert.equal(await run(`return bot.findBlock({ matching: b => b.name === 'chest', maxDistance: 32 });`), null);
    assert.equal(await run(`return Object.getOwnPropertyDescriptor(bot, 'findBlocks').value({ matching: ${ORE}, maxDistance: 32, count: 9 }).length;`), 1);
    assert.equal(await run(`return bot.blockAt(new Vec3(7, 65, 0)).name;`), 'unknown');
    assert.equal(await run(`const b = bot.blockAt(new Vec3(7, 65, 0)); return b.boundingBox === 'block' || b.boundingBox === 'empty';`), false, 'neither solid nor open');
    assert.equal(await run(`return bot.blockAt(new Vec3(5, 65, 0)).name;`), 'diamond_ore');
    assert.equal(await run(`return bot.world.getBlock(new Vec3(7, 65, 0)).name;`), 'unknown');
    assert.equal(await run(`return bot.world.getBlockStateId(new Vec3(7, 65, 0));`), -1, 'not 0, which is air');
    // the methods of the world, taken from what it inherits them from
    assert.deepEqual([...await run(`return [bot.world, bot.world.async].map(w => { try { return typeof Object.getPrototypeOf(w).getColumn.call(w, 0, 0).getBlock; } catch (err) { return 'closed'; } });`)], ['closed', 'closed']);
    assert.equal(await run(`return Object.getPrototypeOf(bot.world).getBlockStateId.call(bot.world, new Vec3(7, 65, 0));`), -1);
    // a predicate is not asked about what is only inside the rock
    const names = await run(`const names = new Set(); for (const search of [bot.findBlocks, ({ matching }) => world.getNearestBlocksWhere(bot, matching, 32, 9)]) search({ matching: b => { names.add(b.name); return false; }, maxDistance: 32, count: 9 }); return [...names].join();`);
    assert.match(names, /diamond_ore/);
    assert.doesNotMatch(names, /chest|stone_bricks/);
    // nor does following a vein into it tell of more
    bot.collectBlock = { findFromVein: () => [5, 7].map(x => bot.blockAt(new Vec3(x, 65, 0))) };
    assert.equal(await run(`return bot.collectBlock.findFromVein(bot.blockAt(new Vec3(5, 65, 0))).length;`), 1);
    assert.equal(await run(`return bot.world.getBlockType(new Vec3(5, 65, 0));`), ORE);
    await assert.rejects(run(`return bot.world.getColumn(0, 0).getBlock(new Vec3(7, 65, 0)).name;`), /not available in generated code/);
    await assert.rejects(run(`return bot.world.async.getLoadedColumn(0, 0).sections;`), /not available in generated code/);
    assert.equal(await run(`let seen = []; bot.world.raycast(new Vec3(0.5, 65.5, 0.5), new Vec3(1, 0, 0), 10, b => { seen.push(b.name); return false; }); return seen.filter(n => n === 'diamond_ore').length;`), 1);
    assert.equal(await run(`return world.getNearestBlocks(bot, ['diamond_ore'], 32).length;`), 1);
    // given back to the host it is the real block, so it can be dug
    bot.dig = (block) => block.name;
    assert.equal(await run(`return bot.dig(bot.blockAt(new Vec3(7, 65, 0)));`), 'diamond_ore');
    bot.digTime = () => 750;
    assert.deepEqual([...await run(`return [5, 7].map(x => bot.digTime(bot.blockAt(new Vec3(x, 65, 0))));`)], [750, Infinity]);
    settings.sight = 'xray';
    try { assert.equal(await run(`return bot.blockAt(new Vec3(7, 65, 0)).name;`), 'diamond_ore'); } finally { settings.sight = 'honest'; }
});

test('no way through the bot leads to the raw map', () => {
    const bot = makeBot(room);
    const facade = makeBotFacade(bot);
    settings.sight = 'xray';
    let raw;
    try {
        raw = new Map([[facade.world.getColumn(0, 0), 'a chunk'], [facade.world.async.columns, 'the chunks']]); // as generated code gets them
        assert.ok(findReachable(facade, raw, { maxDepth: 12 }).found.length > 0, 'the walk finds them on "xray"');
    } finally { settings.sight = 'honest'; }
    const { found, truncated } = findReachable(facade, raw, { maxDepth: 12 });
    assert.equal(truncated, false);
    assert.deepEqual(found, []);
});

test('nearest first, and no more than asked for, like bot.findBlocks', () => {
    const bot = makeBot((x, y, z) => y < 64 && (x * 7 + z * 13 + y) % 11 === 0 ? 'coal_ore' : y < 64 ? 'stone' : null, { radius: 3 });
    // the ground's top layer is in view. Counted by hand: bot.findBlocks leaves out some sections near its range
    const all = [];
    for (let x = -30; x <= 30; x++) for (let z = -30; z <= 30; z++) if ((x * 7 + z * 13 + 63) % 11 === 0 && Math.hypot(x, 1, z) <= 30) all.push(`(${x}, 63, ${z})`);
    const seen = findSeenBlocks(bot, { matching: id('coal_ore'), maxDistance: 30, count: 1e6 });
    const from = bot.entity.position.floored();
    assert.deepEqual(new Set(seen.map(String)), new Set(all));
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i].distanceTo(from) >= seen[i - 1].distanceTo(from));
    assert.deepEqual(findSeenBlocks(bot, { matching: id('coal_ore'), maxDistance: 30, count: 3 }).map(String), seen.slice(0, 3).map(String));
});

test('it is cheap: a look and the searches of a turn', () => {
    // hills, caves and ore, 8 chunks around the bot
    const wave = (x, y, z) => Math.sin(x / 9) + Math.sin(y / 5 + z / 11) + Math.sin(z / 8 - x / 13);
    const bot = makeBot((x, y, z) => {
        const top = 62 + Math.round(3 * Math.sin(x / 17) + 3 * Math.cos(z / 23));
        if (y > top) return (x * 31 + z * 17) % 97 === 0 && y < top + 6 ? 'oak_log' : null;
        if (wave(x, y, z) > 1.5) return null;
        if (y === top) return 'grass_block';
        const n = Math.abs(x * 73856093 ^ y * 19349663 ^ z * 83492791) % 1000;
        return n < 8 ? 'coal_ore' : n < 13 ? 'iron_ore' : n < 14 ? 'diamond_ore' : 'stone';
    }, { radius: 8, low: -40, high: 80, feet: new Vec3(0.5, 66, 0.5) });
    const time = (what, times, fn) => {
        const start = performance.now();
        for (let i = 0; i < times; i++) fn(i);
        const each = (performance.now() - start) / times;
        console.log(`    ${what}: ${each.toFixed(2)} ms`);
        return each;
    };
    time('first look, nothing met yet', 1, () => lookAround(bot));
    const look = time('a look', 100, (i) => { bot.entity.position.x = 0.5 + i % 9; lookAround(bot); });
    const before = {}, after = {};
    for (const name of ['diamond_ore', 'iron_ore', 'stone', 'oak_log']) {
        before[name] = time(`bot.findBlocks ${name}`, 3, () => bot.findBlocks({ matching: id(name), maxDistance: 64, count: 24 }));
        after[name] = time(`findSeenBlocks ${name}`, 3, () => findSeenBlocks(bot, { matching: id(name), maxDistance: 64, count: 24 }));
    }
    const nearby = time('!nearbyBlocks', 5, () => query(bot, '!nearbyBlocks'));
    // wide limits: this is to catch a mistake that makes it ten times slower, on a busy machine too
    assert.ok(look < 40, `a look took ${look} ms`);
    for (const name in after) assert.ok(after[name] < 600, `${name} took ${after[name]} ms`);
    assert.ok(nearby < 200, `nearbyBlocks took ${nearby} ms`);
});

test('more ores than one look checks are all noticed in a few', () => {
    const ground = (x, y, z) => y < 63 ? 'stone' : y === 63 ? x % 3 === 0 && z % 3 === 0 ? 'coal_ore' : 'stone' : y > 75 ? 'stone' : null;
    const all = (bot) => findSeenBlocks(bot, { matching: id('coal_ore'), point: new Vec3(0.5, 64, 0.5), maxDistance: 40, count: 1e4 }).length;
    const in_view = all(makeBot(ground, { radius: 3, low: 56 }));
    assert.ok(in_view > 450, `${in_view} in view`);
    const known = (looks) => {
        const bot = makeBot(ground, { radius: 3, low: 56 });
        for (let i = 0; i < looks; i++) lookAround(bot);
        bot.entity.position = new Vec3(0.5, 57, 0.5); // in the rock: what it knows now it remembers
        return all(bot);
    };
    assert.ok(known(1) < in_view);
    assert.equal(known(4), in_view);
});

test('it stays cheap over a sea of lava, in a fortress and above closed caves', () => {
    const each = (times, fn) => { const start = performance.now(); for (let i = 0; i < times; i++) fn(i); return (performance.now() - start) / times; };
    const nether = makeBot((x, y, z) => y < 50 || y > 90 ? 'netherrack' : y < 58 ? 'lava' : (x * 7 + z) % 37 === 0 && y < 70 ? 'nether_bricks' : (x * 5 + z * 3) % 41 === 0 && y === 58 ? 'nether_gold_ore' : null,
        { radius: 5, low: 40, high: 100, feet: new Vec3(0.5, 66, 0.5) });
    lookAround(nether);
    const look = each(20, (i) => { nether.entity.position.x = 0.5 + i % 9; lookAround(nether); });
    console.log(`    a look over lava: ${look.toFixed(2)} ms`);
    assert.ok(look < 25, `a look took ${look} ms`); // it was 70 when every lava block was checked
    // the caves under the grass have thousands of open blocks and none is in view
    const closed = makeBot((x, y, z) => y > 63 ? null : y > 59 ? 'dirt' : Math.sin(x / 9) + Math.sin(y / 5 + z / 11) + Math.sin(z / 8 - x / 13) > 0.8 ? null : 'stone', { radius: 4, low: 0 });
    const search = each(2, () => assert.deepEqual(near(closed, 'stone', 64), []));
    console.log(`    a search that finds nothing: ${search.toFixed(2)} ms`);
    assert.ok(search < 600, `a search took ${search} ms`);
});

test('the manual fits the setting: nothing about walls that hide blocks on "xray", the rule on "honest"', async () => {
    const { getCommandDocs } = await import('../../src/agent/commands/index.js');
    const { getSkillDocs } = await import('../../src/agent/library/index.js');
    const { SkillLibrary } = await import('../../src/agent/library/skill_library.js');
    const { default: defaults } = await import('../../settings.js');
    const library = new SkillLibrary({}, null);
    await library.initSkillLibrary();
    const profiles = ['dragon', 'speedrunner', 'defaults/_default'].map(name => readFileSync(new URL(`../../profiles/${name}.json`, import.meta.url), 'utf8'));
    const texts = async () => [getCommandDocs({}), getSkillDocs().join('\n'), await library.getRelevantSkillDocs('', -1)];
    const hides = /(can not|can) see (and|from|or|them)|seen (it |them )?before|have not seen|inside rock|named 'unknown'/;
    settings.sight = 'xray';
    try {
        for (const text of [...await texts(), ...profiles]) assert.doesNotMatch(text, hides);
    } finally { settings.sight = 'honest'; }
    const [commands, , code] = await texts();
    assert.match(commands, hides);
    assert.match(code, /named 'unknown'/);
    assert.equal(defaults.sight, 'xray');
    assert.equal(JSON.parse(readFileSync(new URL('../../src/mindcraft/public/settings_spec.json', import.meta.url), 'utf8')).sight.default, 'xray');
});

test('generated code gets only known mobs: by the lists, the searches, what it holds of one, and the events', async () => {
    lockdown();
    const bot = makeMobBot();
    const cow = addMob(bot, 2, 'cow', 25.5, 64, 0.5);
    addMob(bot, 3, 'zombie', 12.5, 64, 0.5); addMob(bot, 4, 'pig', 3.5, 64, 0.5);
    const other = Object.assign(addMob(bot, 5, 'player', 28.5, 64, 0.5), { username: 'other' });
    bot.players = { other: { username: 'other', entity: other } };
    const run = async (body) => {
        const sandbox = makeSandbox(bot);
        return await makeCompartment(sandbox.endowments).evaluate(`(async (bot) => { ${body} })`)(sandbox.bot);
    };
    const ways = `const has = (e) => !!e && e.name === 'cow';
        return [Object.values(bot.entities).some(has), has(bot.entities[2]), 2 in bot.entities, has(bot.nearestEntity(has)), has(world.getNearestEntityWhere(bot, has, 64)),
            world.getNearbyEntities(bot, 64).some(has), !!bot.players.other.entity, world.getNearbyPlayers(bot, 64).some(p => p.username === 'other'), world.getNearbyPlayerNames(bot).includes('other'), has(Object.getOwnPropertyDescriptor(bot, 'entities').value[2])];`;
    assert.deepEqual([...await run(ways)], Array(10).fill(false));
    assert.equal(await run(`return bot.nearestEntity().name;`), 'pig');
    assert.deepEqual([...await run(`return world.getNearbyEntityTypes(bot);`)], ['player', 'pig', 'zombie']);
    assert.equal(await run(`return bot.nearestEntity(e => e.name === 'zombie').id;`), 3);
    assert.equal(await run(`return bot.players.other.username;`), 'other');
    assert.equal(await run(`return bot.entities[1] === bot.entity && bot.entity.position.x;`), 0.5);
    // one it was handed by an event says nothing of where it is
    bot.last_event = cow;
    assert.equal(await run(`return Number.isNaN(bot.last_event.position.x);`), true);
    // nor does it hear of one at all
    const heardOf = async () => {
        await run(`const told = []; bot.told = told; bot.on('entitySpawn', e => told.push(e.id)); bot.on('blockUpdate', (was, is) => told.push(is.name));`);
        for (const e of [cow, bot.entities[4]]) bot.emit('entitySpawn', e);
        bot.emit('blockUpdate', null, bot.blockAt(new Vec3(5, 65, 0)));
        return [...await run(`return bot.told;`)];
    };
    assert.deepEqual(await heardOf(), [4, 'diamond_ore']);
    bot.removeAllListeners('entitySpawn'); bot.removeAllListeners('blockUpdate');
    settings.sight = 'xray';
    try {
        assert.deepEqual(await heardOf(), [2, 4, 'diamond_ore']);
        assert.deepEqual([...await run(ways)], Array(10).fill(true));
        assert.equal(await run(`return bot.last_event.position.x;`), 25.5);
    } finally { settings.sight = 'honest'; }
});

// a cave 5 wide that runs east from the bot, bends out of sight at its end, and a second one behind rock
const cave = (x, y, z) => {
    const first = x >= -2 && x <= 20 && Math.abs(z) <= 2, second = Math.abs(x) <= 6 && z >= 12 && z <= 17;
    if (x === 23 && y === 65 && z === 0) return 'diamond_ore';
    return (first || second) && y >= 64 && y < 68 ? null : 'stone';
};

test('the search goes on to where it has seen that it can stand, and knows nothing of a cave behind rock', () => {
    const bot = makeBot(cave, { username: 'searcher' });
    for (let i = 0; i < 20; i++) lookAround(bot);
    const places = placesToLook(bot, [bot.entity.position.floored()]);
    assert.ok(places.length > 0);
    assert.ok(places.every(cell => cell.z <= 2 && cell.x >= 6), places.join(' '));
    const next = nextLook(bot, { looked: [bot.entity.position.floored()], level: 64, heading: 0 });
    assert.ok(next.walk && next.walk.x >= 6, JSON.stringify(next));
    // all of it looked at: it digs, down to the level and no further
    const looked = [0, 7, 14, 20].map(x => new Vec3(x, 64, 0));
    assert.deepEqual(nextLook(bot, { looked, level: 64, heading: 0 }).dig, new Vec3(0, 64, 14), 'not back to where it has been');
    assert.deepEqual(nextLook(bot, { looked, level: 60, heading: 1 }).dig, new Vec3(0, 60, 14));
    assert.deepEqual(nextLook(bot, { looked, level: 16, heading: 1 }), { shaft: 48 }, 'straight down where it is far');
    assert.ok(nextLook(bot, { looked, level: 16, heading: 1, no_shaft: true }).dig, 'and by stairs where a shaft ended');
    assert.deepEqual(near(bot, 'diamond_ore'), [], 'and what is in the rock beyond is not known');
});

// a bot on the edge of a block: nothing under its middle, and the block that carries it one to the west
function edgeBot({ walks }) {
    const solid = (cell) => cell.y < 64 && cell.x < 0;
    const bot = {
        output: '', interrupt_code: false, controls: {}, entity: { position: new Vec3(0.2, 64, 0.5), onGround: true }, entities: {}, game: { dimension: 'overworld' },
        blockAt: (cell) => ({ name: solid(cell.floored()) ? 'stone' : 'air', boundingBox: solid(cell.floored()) ? 'block' : 'empty', position: cell.floored() }),
        lookAt: async () => {}, setControlState: (name, on) => { bot.controls[name] = on; if (walks && name === 'forward' && on) bot.entity.position = new Vec3(-0.3, 64, 0.5); },
    };
    return bot;
}

test('on the edge of a block it steps onto the block before it digs down', async () => {
    const bot = edgeBot({ walks: true });
    assert.equal(await onFirmGround(bot), true);
    assert.equal(bot.entity.position.x, -0.3);
    assert.deepEqual(bot.controls, { sneak: false, forward: false });
});

test('with a foot on the next block it goes to the middle of its own before it digs down', async () => {
    const bot = edgeBot({ walks: false });
    bot.entity.position = new Vec3(-0.1, 64, 0.5);
    bot.setControlState = (name, on) => { bot.controls[name] = on; if (name === 'forward' && on) bot.entity.position = bot.entity.position.offset(-0.07, 0, 0); };
    assert.equal(await onFirmGround(bot), true);
    assert.ok(Math.abs(bot.entity.position.x + 0.5) <= 0.18, `at ${bot.entity.position.x}`);
    assert.deepEqual(bot.controls, { sneak: false, forward: false });
});

test('a shaft that gets no deeper ends, and lets the rest of the program run meanwhile', async () => {
    const bot = edgeBot({ walks: false });
    let turns = 0;
    const others = setInterval(() => turns++, 20);
    const began = Date.now();
    try { assert.equal(await sinkShaft(bot, 16, () => false), false); } finally { clearInterval(others); }
    assert.ok(Date.now() - began < 5000);
    assert.ok(turns > 5, `${turns} turns for the others`);
});
