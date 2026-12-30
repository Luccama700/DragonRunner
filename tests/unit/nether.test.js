import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { mkdtempSync, rmSync, readFileSync } from 'fs';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import path from 'path';
import { Vec3 } from 'vec3';
import * as skills from '../../src/agent/library/skills.js';
import { homeLine, onward, tunnelTo, ENDERMAN_WAY as HUNT } from '../../src/agent/library/nether.js';
import { blazeUses, CELL_USES, AT_SPAWNER } from '../../src/agent/library/nether.js';
import { nextInFortress, blazeHints, mendFor, SPAWNER_SEARCH_S, LOW_ON_WAY } from '../../src/agent/library/nether.js';
import { walkFortress, HUNTED_WAIT_MS, foodBeforeBlazes } from '../../src/agent/library/nether.js';
import { blocksFirst, SEARCH_FROM, SEARCH_BLOCKS } from '../../src/agent/library/nether.js';
import { sweepVictims, guardSweep, noteAggro, watchAggro } from '../../src/agent/library/mobs.js';
import { watchPortals } from '../../src/agent/portals.js';
import { planStand, planPit, standsOn, planTunnel, nextLeg, groundRound, nearHome } from '../../src/agent/library/nether_plan.js';

const HUNTED = HUNT.way; // as it is played
HUNT.way = 'both'; // the tests of fights in the open have them
const mob = (id, name, x, y, z, more = {}) => ({ id, name, type: 'hostile', position: new Vec3(x, y, z), width: 0.6, height: 1.95, metadata: [], ...more });

/** A bot that writes down what was in its hand at each blow, and whether the server had it on the ground. */
function fighter(entities, hotbar = ['diamond_sword', 'cobblestone']) {
    const bot = {
        entity: { position: new Vec3(0.5, 0, 0.5), onGround: true }, quickBarSlot: 0, blows: [], ground: true,
        _client: { write: (name, packet) => { if (name === 'flying') { assert.equal(packet.flags.onGround, packet.onGround); bot.ground = packet.onGround; } } },
        inventory: { slots: { ...Object.fromEntries(hotbar.map((name, i) => [36 + i, name && { name }])) } },
        get heldItem() { return this.inventory.slots[36 + this.quickBarSlot] ?? null; },
        attack(target) { this.blows.push([target.name, this.heldItem?.name ?? 'nothing', this.ground ? 'sweeps' : 'no sweep']); },
    };
    bot.entities = Object.fromEntries(entities.map(e => [e.id, e]));
    guardSweep(bot);
    return bot;
}

test('a sword blow with a calm zombified piglin beside the target is made without the sweep', () => {
    const blaze = mob(1, 'blaze', 0.5, 0, 2.5), pig = mob(2, 'zombified_piglin', 1.7, 0, 2.5);
    const bot = fighter([blaze, pig]);
    assert.deepEqual(sweepVictims(bot, blaze).map(e => e.id), [2]);
    bot.attack(blaze);
    assert.deepEqual(bot.blows, [['blaze', 'diamond_sword', 'no sweep']]);
    assert.equal(bot.ground, true, 'the server knows again where the bot stands');
});

test('the sweep stays when nobody calm is near, or the neutral one has turned on the bot already', () => {
    const blaze = mob(11, 'blaze', 0.5, 0, 2.5);
    const far = fighter([blaze, mob(12, 'zombified_piglin', 6, 0, 2.5)]);
    far.attack(blaze);
    assert.deepEqual(far.blows, [['blaze', 'diamond_sword', 'sweeps']]);
    const angry = mob(13, 'zombified_piglin', 1.7, 0, 2.5);
    noteAggro(angry);
    const near = fighter([blaze, angry]);
    near.attack(blaze);
    assert.deepEqual(near.blows, [['blaze', 'diamond_sword', 'sweeps']]);
});

// ---- planners ----

/** blockAt for a world given by a function from coordinates to a block name. */
const blocks = (name_at) => (p) => {
    const name = name_at(p.x, p.y, p.z);
    return name === null ? null : { name, position: p, boundingBox: /air|lava|water|fire|roots/.test(name) ? 'empty' : 'block' };
};
const has = (cells, x, y, z) => cells.some(p => p.x === x && p.y === y && p.z === z);

test('a stand in the open: a wall at foot height all round, a roof two up, a slit between', () => {
    const plan = planStand(blocks((x, y) => y < 0 ? 'warped_nylium' : 'air'), new Vec3(0, 0, 0));
    for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) {
        assert.ok(has(plan.place, x, 2, z), `roof over ${x},${z}`);
        assert.equal(has(plan.place, x, 0, z), !!(x || z), `wall at ${x},${z}`);
    }
    // the slit is open but for the one corner that carries the roof
    assert.equal(plan.place.filter(p => p.y === 1).length, 1);
    assert.ok(![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([x, z]) => has(plan.place, x, 1, z)));
    // each block has something to be placed against
    const there = new Set();
    for (const p of plan.place) {
        assert.ok(p.y === 0 || [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => there.has(`${p.x + x},${p.y + y},${p.z + z}`)));
        there.add(`${p.x},${p.y},${p.z}`);
    }
});

test('no stand beside lava, over a hole or in solid rock', () => {
    assert.equal(planStand(blocks((x, y) => y < 0 ? (x === 2 ? 'lava' : 'netherrack') : 'air'), new Vec3(1, 0, 0)), null);
    assert.equal(planStand(blocks((x, y, z) => y < 0 && (x || z) ? 'netherrack' : 'air'), new Vec3(0, 0, 0)), null);
    assert.equal(planStand(blocks(() => 'netherrack'), new Vec3(0, 0, 0)), null);
});

test('the pit under a blaze is closed on every side and keeps the bot three blocks away', () => {
    const at = blocks((x, y) => y <= 0 ? 'nether_bricks' : 'air');
    const plan = planPit(at, [new Vec3(0, 0, 0)]);
    assert.equal(plan.fill.length, 0);
    assert.equal(Math.abs(plan.post.x) + Math.abs(plan.post.z), 3);
    assert.equal(plan.post.y, -2);
    assert.ok(!plan.dig.some(p => plan.sill.some(s => p.equals(s))), 'the sill stays, so that nothing walks to the bot');
    // a thin bridge: what is missing below it is filled in
    const bridge = planPit(blocks((x, y) => y === 0 || y === -3 ? 'nether_bricks' : 'air'), [new Vec3(0, 0, 0)]);
    assert.ok(bridge.fill.length > 5 && bridge.dig.length === 0);
});

test('no pit through a spawner or with lava at its side', () => {
    assert.equal(planPit(blocks((x, y) => y === -1 ? 'spawner' : 'nether_bricks'), [new Vec3(0, 0, 0)]), null);
    assert.equal(planPit(blocks((x, y, z) => y === -2 && x === 0 && z === 1 ? 'lava' : 'nether_bricks'), [new Vec3(0, 0, 0)]), null);
    const side = planPit(blocks((x, y, z) => x === 2 && y === -1 && z === 0 ? 'spawner' : 'nether_bricks'), [new Vec3(0, 0, 0)]);
    assert.notEqual(side.post.x, 3);
});

test('a blaze across two blocks gets a pit under both, with the post beside them', () => {
    const plan = planPit(blocks((x, y) => y <= 0 ? 'nether_bricks' : 'air'), [new Vec3(0, 0, 0), new Vec3(1, 0, 0)]);
    assert.equal(plan.pit.length, 4);
    assert.equal(plan.post.y, -2);
    assert.equal(Math.abs(plan.post.z), 3, `the post is at ${plan.post}`);
    // with rock open to be dug only at the ends, one would stand behind the other, out of reach
    const ends = blocks((x, y, z) => y > 0 ? 'air' : z !== 0 ? 'spawner' : 'nether_bricks');
    assert.ok(planPit(ends, [new Vec3(0, 0, 0)]) && !planPit(ends, [new Vec3(0, 0, 0), new Vec3(1, 0, 0)]));
});

test('a blaze stands on the blocks its feet touch, and in the air on none', () => {
    const at = blocks((x, y) => y <= 0 ? 'nether_bricks' : 'air');
    assert.deepEqual(standsOn(at, { position: new Vec3(0.5, 1, 0.5), width: 0.6 }).map(String), ['(0, 0, 0)']);
    assert.equal(standsOn(at, { position: new Vec3(1, 1, 0.5), width: 0.6 }).length, 2);
    assert.equal(standsOn(at, { position: new Vec3(0.5, 1.6, 0.5), width: 0.6 }).length, 0);
});

test('a tunnel goes round lava and out from under gravel, and climbs by stairs', () => {
    const at = blocks((x, y, z) => x === 3 && Math.abs(z) < 4 ? 'lava' : x === -3 ? 'gravel' : 'netherrack');
    const way = planTunnel(at, new Vec3(0, 0, 0), new Vec3(6, 3, 0));
    assert.ok(way && way[way.length - 1].equals(new Vec3(6, 3, 0)));
    let before = new Vec3(0, 0, 0);
    for (const p of way) {
        assert.equal(Math.abs(p.x - before.x) + Math.abs(p.z - before.z), 1);
        assert.ok(Math.abs(p.y - before.y) <= 1);
        assert.ok(!(p.x >= 2 && p.x <= 4 && Math.abs(p.z) < 4), `beside the lava at ${p}`);
        before = p;
    }
    assert.equal(planTunnel(at, new Vec3(0, 0, 0), new Vec3(-6, 0, 0), { max_cells: 3000 }), null);
});

test('a shelf or a pillar has no ground for a stand against endermen, a slope has', () => {
    const c = new Vec3(0, 0, 0);
    const shelf = blocks((x, y, z) => y < (Math.abs(x) <= 2 && Math.abs(z) <= 2 ? 0 : -5) ? 'netherrack' : 'air');
    assert.ok(groundRound(shelf, c).size <= 25);
    const slope = blocks((x, y) => y < Math.floor(x / 3) ? 'warped_nylium' : 'air');
    assert.ok(groundRound(slope, c).size > 400);
    // two blocks of room are not enough for one that is three high
    assert.equal(groundRound(blocks((x, y) => y < 0 || y === 2 ? 'netherrack' : 'air'), c).size, 1);
});

test('an enderman hunt does not follow one away from where it began, nor up a cliff or down a shaft', () => {
    const home = new Vec3(0, 64, 0);
    assert.ok(nearHome(home, home, new Vec3(30, 70, 30)));
    assert.ok(!nearHome(home, new Vec3(40, 64, 0), new Vec3(70, 64, 0)), 'from sight to sight');
    assert.ok(!nearHome(home, home, new Vec3(10, 100, 0)));
    assert.ok(!nearHome(home, new Vec3(0, 78, 0), new Vec3(10, 58, 0)));
});

test('a search goes on to what has not been seen and not back', () => {
    const seen = new Set();
    for (let x = -20; x <= 3; x++) for (let z = -20; z <= 20; z++) seen.add(`${x},${z}`);
    const leg = nextLeg(seen, { x: 0, z: 0 }, Math.PI);
    assert.ok(leg.x > 30, `went to ${leg.x}, ${leg.z}`);
    const other = nextLeg(seen, { x: 0, z: 0 }, Math.PI, [`${Math.floor(leg.x / 16)},${Math.floor(leg.z / 16)}`]);
    assert.ok(other.x !== leg.x || other.z !== leg.z);
});

test('the nether command and every skill behind it are there for the model, with docs', async () => {
    const { parseCommandBlock } = await import('../../src/agent/commands/index.js');
    const { getSkillDocs } = await import('../../src/agent/library/index.js');
    const command = parseCommandBlock('```command\n{"name": "nether", "params": {"job": "blazes", "num": 7}}\n```');
    assert.deepEqual(command.args, ['blazes', 7, 300, false]);
    const docs = getSkillDocs();
    for (const name of ['huntEndermen', 'huntHoglins', 'undermineBlazes', 'barterWithPiglins', 'findInNether', 'returnToPortal'])
        assert.ok(docs.some(doc => doc.startsWith(`skills.${name}\n`) && doc.includes('@returns')), `${name} has no docs`);
});

// ---- the skills, on a body in a world of blocks ----

/** A bot in a world that can be dug and built in, which walks where it looks and falls. Not Minecraft: blocks only. */
function walker(name_at, start, items = { netherrack: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 }) {
    const changed = new Map(), key = (p) => `${p.x},${p.y},${p.z}`;
    const bag = Object.entries(items).map(([name, count], type) => ({ name, count, type }));
    const keys = {};
    let look = new Vec3(0, 0, 0);
    const bot = new EventEmitter();
    Object.assign(bot, {
        output: '', interrupt_code: false, health: 20, food: 20, heldItem: null, quickBarSlot: 0, entities: {},
        entity: { position: start.offset(0.5, 0, 0.5), metadata: [], onGround: true, width: 0.6, height: 1.8 },
        registry: { foodsByName: { cooked_beef: { name: 'cooked_beef', foodPoints: 8 } }, blocksByName: { spawner: { id: 1 } } }, findBlocks: () => [], inventory: { items: () => bag.filter(i => i.count > 0), slots: [], emptySlotCount: () => 10 },
        modes: { pause: () => {}, unpause: () => {}, isOn: () => false }, pathfinder: { setGoal: () => {} },
        blockAt: (p) => blocks((x, y, z) => changed.get(`${x},${y},${z}`) ?? name_at(x, y, z))(p.floored()),
        tool: { equipForBlock: async () => { bot.heldItem = bag.find(i => i.name === 'iron_pickaxe'); } },
        equip: async (item) => { bot.heldItem = item; },
        digTime: () => 10, stopDigging: () => {},
        dig: async (block) => { assert.ok(block.position.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position.offset(0, 1.62, 0)) < 5, `dug out of reach: ${block.position}`); changed.set(key(block.position), 'air'); },
        _placeBlockWithOptions: async (against, face) => {
            const p = against.position.plus(face);
            assert.equal(bot.blockAt(p).boundingBox, 'empty');
            assert.ok(p.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position.offset(0, 1.62, 0)) < 5, `placed out of reach: ${p}`);
            changed.set(key(p), bot.heldItem.name);
            bot.heldItem.count--;
        },
        lookAt: async (p) => { look = p; }, look: async () => {},
        setControlState: (name, on) => { keys[name] = on; }, clearControlStates: () => { for (const k in keys) keys[k] = false; },
        attack: (e) => bot.emit('blow', e),
        nearestEntity: (fits = () => true) => Object.values(bot.entities).filter(fits).sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0] ?? null,
    });
    const solid = (p) => bot.blockAt(p).boundingBox === 'block';
    const ticks = setInterval(() => {
        const me = bot.entity.position;
        const flat = new Vec3(look.x - me.x, 0, look.z - me.z), far = flat.norm();
        if (keys.forward && far > 0.01) {
            const to = me.plus(flat.scaled(Math.min(0.15, far) / far));
            const rise = solid(to) && keys.jump ? 1 : 0;
            if (!solid(to.offset(0, rise + 0.1, 0)) && !solid(to.offset(0, rise + 1.1, 0))) bot.entity.position = to.offset(0, rise, 0);
        }
        while (!solid(bot.entity.position.offset(0, -0.5, 0)) && bot.entity.position.y > -20) bot.entity.position.y -= 1;
        for (const e of Object.values(bot.entities)) if (!solid(e.position.offset(0, -0.5, 0))) e.position.y -= 0.25;
        bot.emit('tick');
    }, 25);
    bot.stop = () => clearInterval(ticks);
    bot.gain = (name, count) => bag.push({ name, count, type: bag.length });
    return bot;
}

/** The openings around the cell a bot stands in. */
const openings = (bot) => {
    const c = bot.entity.position.offset(0, 0.2, 0).floored();
    return [[0, -1, 0], [0, 2, 0], ...[0, 1].flatMap(y => [[1, y, 0], [-1, y, 0], [0, y, 1], [0, y, -1]])].map(d => c.offset(...d)).filter(p => bot.blockAt(p).boundingBox !== 'block');
};

test('tunnelTo crosses rock and open air and ends sealed in', async () => {
    const bot = walker((x, y) => y > 30 || (x >= 3 && x <= 5) ? 'air' : 'netherrack', new Vec3(0, 0, 0));
    try {
        await bot.dig(bot.blockAt(new Vec3(0, 0, 0))); await bot.dig(bot.blockAt(new Vec3(0, 1, 0)));
        assert.equal(await tunnelTo(bot, 8, 2, 1, 40), true, bot.output);
        assert.deepEqual(bot.entity.position.floored(), new Vec3(8, 2, 1));
        assert.deepEqual(openings(bot).map(String), []);
    } finally { bot.stop(); }
});

test('undermineBlazes goes by closed tunnel to beside a blaze, opens one block and no more toward it and ends closed', async () => {
    const bot = walker((x, y) => y >= 0 ? 'air' : 'nether_bricks', new Vec3(0, -4, 0));
    const blaze = { id: 77, name: 'blaze', type: 'hostile', position: new Vec3(6.5, 0, 0.5), width: 0.6, height: 1.8, metadata: [], isValid: true };
    bot.entities[77] = blaze;
    let blows = 0;
    bot.on('blow', (e) => {
        // from a cell near it, closed but for one block: a blaze is two high and does not come in by that
        const c = bot.entity.position.floored();
        assert.ok(Math.hypot(c.x + 0.5 - e.position.x, c.z + 0.5 - e.position.z) <= 3, `hit from ${bot.entity.position}`);
        assert.ok(openings(bot).length <= 1, `open: ${openings(bot)}`);
        if (++blows === 3) { delete bot.entities[77]; bot.emit('entityDead', e); setTimeout(() => bot.gain('blaze_rod', 1), 1500); }
    });
    try {
        await bot.dig(bot.blockAt(new Vec3(0, -4, 0))); await bot.dig(bot.blockAt(new Vec3(0, -3, 0)));
        assert.equal(await skills.undermineBlazes(bot, 1, 20), true, bot.output);
        assert.equal(blows, 3, bot.output);
        assert.match(bot.output, /1 rods gained from 1 blazes killed/);
        assert.deepEqual(openings(bot).map(String), [], bot.output);
    } finally { bot.stop(); }
});

/** Runs a hunt that uses the stand only, whatever is about. */
async function fromStand(run) {
    const { ENDERMAN_WAY } = await import('../../src/agent/library/nether.js');
    ENDERMAN_WAY.way = 'stand';
    try { return await run(); } finally { ENDERMAN_WAY.way = 'both'; }
}

test('huntEndermen looks an enderman in the eyes until it is after the bot, not only until it has noticed', async () => {
    const bot = walker((x, y) => y < 0 ? 'warped_nylium' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 4 });
    bot.game = { dimension: 'overworld' };
    const enderman = { id: 79, name: 'enderman', type: 'hostile', position: new Vec3(8.5, 0, 0.5), width: 0.6, height: 2.9, metadata: [], isValid: true };
    bot.entities[79] = enderman;
    // as the server has it: "stared at" at the first look, and after five ticks of it in a row the enderman comes
    let looked = 0, eyes = false, blows = 0;
    const lookAt = bot.lookAt, look = bot.look;
    bot.lookAt = async (p) => { eyes = p.distanceTo(enderman.position.offset(0, 2.55, 0)) < 0.2; return lookAt(p); };
    bot.look = async (...how) => { eyes = false; return look(...how); };
    const mind = setInterval(() => {
        looked = eyes ? looked + 1 : 0;
        if (looked) enderman.metadata[18] = true;
        if (looked > 5) enderman.metadata[17] = true;
        if (enderman.metadata[17] && enderman.position.x > 2.4) enderman.position.x -= 0.4;
    }, 50);
    bot.on('blow', () => { if (++blows === 6) { delete bot.entities[79]; bot.emit('entityDead', enderman); bot.gain('ender_pearl', 1); } });
    try {
        assert.equal(await fromStand(() => skills.huntEndermen(bot, 1, 10)), true, bot.output);
        assert.equal(blows, 6, bot.output);
    } finally { clearInterval(mind); bot.stop(); }
});

test('an angry enderman that stands by out of reach does not keep a stand going', { timeout: 90000 }, async () => {
    const bot = walker((x, y) => y < 0 ? 'warped_nylium' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    const enderman = { id: 80, name: 'enderman', type: 'hostile', position: new Vec3(12.5, 0, 0.5), width: 0.6, height: 2.9, metadata: [], isValid: true };
    bot.entities[80] = enderman;
    // angry once the stand is there (before that no stand is built), and from then on it stands off, wherever the bot is
    const mind = setInterval(() => { if (!/Stand built/.test(bot.output)) return; enderman.metadata[17] = true; enderman.position.x = bot.entity.position.x + 4.4; enderman.position.z = bot.entity.position.z; }, 50);
    const { ENDERMAN_WAY } = await import('../../src/agent/library/nether.js');
    ENDERMAN_WAY.barren = 35000; ENDERMAN_WAY.quiet = 1e9; ENDERMAN_WAY.way = 'stand'; // 60 s in play
    const began = Date.now(), print = console.log, traced = process.env.NETHER_TRACE;
    let left = null;
    process.env.NETHER_TRACE = '1';
    console.log = (line) => { if (/stand over/.test(line)) { left = { line, after: Date.now() - began }; bot.interrupt_code = true; } };
    const late = setTimeout(() => { bot.interrupt_code = true; }, 60000);
    try { await skills.huntEndermen(bot, 1, 200); } finally {
        ENDERMAN_WAY.barren = 60000; ENDERMAN_WAY.quiet = 6000; ENDERMAN_WAY.way = 'both'; console.log = print; clearTimeout(late); clearInterval(mind); bot.stop();
        if (traced === undefined) delete process.env.NETHER_TRACE; else process.env.NETHER_TRACE = traced;
    }
    assert.match(left?.line ?? 'it never left', /no enderman has come for 35 s/);
    assert.ok(left.after < 57000, `left after ${left.after} ms`);
});

test('huntHoglins builds its stand in the open, hits what comes to it from the middle, and ends sealed in', async () => {
    const bot = walker((x, y) => y < 0 ? 'crimson_nylium' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1 });
    bot.game = { dimension: 'overworld' };
    const hoglin = { id: 78, name: 'hoglin', type: 'animal', position: new Vec3(7.5, 0, 0.5), width: 1.4, height: 1.4, metadata: [], isValid: true };
    bot.entities[78] = hoglin;
    // it comes as near as the wall lets it
    const comes = setInterval(() => { if (hoglin.position.x > 2.7) hoglin.position.x -= 0.2; }, 50);
    let blows = 0;
    bot.on('blow', (e) => {
        const c = new Vec3(0, 0, 0);
        assert.ok(e === hoglin && bot.entity.position.distanceTo(new Vec3(0.5, 0, 0.5)) < 0.2, 'it strikes from the middle');
        assert.equal(bot.heldItem.name, 'diamond_sword');
        for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
            assert.equal(bot.blockAt(c.offset(x, 0, z)).boundingBox, 'block', 'the wall stands');
            assert.equal(bot.blockAt(c.offset(x, 2, z)).boundingBox, 'block', 'the roof stands');
        }
        if (++blows === 3) { delete bot.entities[78]; bot.emit('entityDead', e); bot.gain('porkchop', 2); }
    });
    try {
        assert.equal(await skills.huntHoglins(bot, 2, 8), true, bot.output);
        assert.equal(blows, 3, bot.output);
        assert.match(bot.output, /from 1 kills/);
        assert.deepEqual(openings(bot).map(String), []);
    } finally { clearInterval(comes); bot.stop(); }
});

test('the long skills stop soon after an interrupt', async () => {
    const far = { id: 80, name: 'hoglin', type: 'animal', position: new Vec3(8.5, 0, 0.5), width: 1.4, height: 1.4, metadata: [], isValid: true };
    for (const run of [(bot) => skills.huntHoglins(bot, 2, 60), (bot) => tunnelTo(bot, 25, -10, 9, 60), (bot) => skills.undermineBlazes(bot, 2, 60)]) {
        const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1 });
        bot.game = { dimension: 'overworld' };
        bot.entities[80] = far;
        try {
            const running = run(bot);
            await new Promise(resolve => setTimeout(resolve, 1500));
            bot.interrupt_code = true;
            const start = Date.now();
            await running;
            assert.ok(Date.now() - start < 2500, `took ${Date.now() - start} ms to stop`);
        } finally { bot.stop(); }
    }
});

test('near a mob a tunnel goes through rock only', () => {
    // a room at x 4 to 7 on the straight way, with a blaze in it
    const at = blocks((x, y, z) => x >= 4 && x <= 7 && Math.abs(z) < 3 && y >= 0 && y < 4 ? 'air' : 'nether_bricks');
    const inRoom = (p) => p.x >= 3 && p.x <= 8 && Math.abs(p.z) < 4 && p.y >= -2 && p.y < 5;
    const from = new Vec3(0, 0, 0), to = new Vec3(12, 0, 0);
    assert.ok(planTunnel(at, from, to).some(inRoom), 'with nobody in it the room is on the way');
    const way = planTunnel(at, from, to, { fear: [new Vec3(5.5, 0, 0.5)] });
    const over = blocks((x, y) => y > 2 || (x === 5 && y === 0) ? 'air' : 'nether_bricks');
    assert.ok(planTunnel(over, from, to, { fear: [new Vec3(5.5, 3, 0.5)], max_cells: 3000 })?.some(p => p.x === 4 && p.y === 0), 'one on the floor above is no reason to go round');
    for (const p of way) assert.ok([[1, 0], [-1, 0], [0, 1], [0, -1]].every(([x, z]) => at(p.offset(x, 0, z)).boundingBox === 'block' && at(p.offset(x, 1, z)).boundingBox === 'block'), `open beside ${p}`);
});

test('hurt, with a mob standing in the opening, the bot goes down into the rock and does not wait beside it', async () => {
    const bot = walker((x, y, z) => (x === 0 || x === 1) && z === 0 && (y === 0 || y === 1) ? 'air' : 'nether_bricks', new Vec3(0, 0, 0));
    bot.health = 7;
    bot.entities[81] = { id: 81, name: 'blaze', type: 'hostile', position: new Vec3(1.5, 0, 0.5), width: 0.6, height: 1.8, metadata: [], isValid: true };
    try {
        await tunnelTo(bot, -6, 0, 0, 6);
        assert.ok(bot.entity.position.y < 0, `still at ${bot.entity.position}`);
        assert.deepEqual(openings(bot).map(String), []);
    } finally { bot.stop(); }
});

test('bartering ends in its time with a drop that cannot be picked up and no piglin about', async () => {
    const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0), { gold_ingot: 4 });
    bot.inventory.slots = Object.assign(Array(46).fill(null), { 8: { name: 'golden_boots', count: 1 } });
    bot.entities[90] = { id: 90, name: 'item', position: new Vec3(4.5, 0, 0.5), metadata: [], isValid: true };
    try {
        const start = Date.now();
        await Promise.race([skills.barterWithPiglins(bot, 4, '', 20), new Promise((_, reject) => setTimeout(() => reject(new Error('still at it after 12 s')), 12000))]);
        assert.match(bot.output, /Bartering over \(no grown piglin/);
        assert.ok(Date.now() - start < 12000);
    } finally { bot.interrupt_code = true; bot.stop(); }
});

test('a block shot out of the stand is put back while the hunt goes on', async () => {
    const bot = walker((x, y) => y < 0 ? 'crimson_nylium' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1 });
    bot.game = { dimension: 'overworld' };
    bot.entities[82] = { id: 82, name: 'hoglin', type: 'animal', position: new Vec3(9.5, 0, 0.5), width: 1.4, height: 1.4, metadata: [], isValid: true };
    try {
        const hunt = skills.huntHoglins(bot, 1, 9);
        while (!/Stand built/.test(bot.output)) await new Promise(resolve => setTimeout(resolve, 20));
        const wall = new Vec3(1, 0, 0), roof = new Vec3(0, 2, 1);
        for (const p of [wall, roof]) await bot.dig(bot.blockAt(p));
        await new Promise(resolve => setTimeout(resolve, 4000));
        for (const p of [wall, roof]) assert.equal(bot.blockAt(p).boundingBox, 'block', `still open at ${p}`);
        bot.interrupt_code = true;
        await hunt;
    } finally { bot.stop(); }
});

test('hurt with no blocks to close itself in and no rock to go into, a job ends and does not stand there', async () => {
    const bot = walker((x, y) => y < 0 ? 'bedrock' : 'air', new Vec3(0, 0, 0), { iron_pickaxe: 1, diamond_sword: 1 });
    bot.health = 7;
    try {
        const start = Date.now();
        assert.equal(await tunnelTo(bot, -6, 0, 0, 40), false);
        assert.ok(Date.now() - start < 12000, `stood there for ${Date.now() - start} ms`);
        assert.match(bot.output, /NOT sealed in/);
    } finally { bot.stop(); }
});

test('no staring at an enderman with an enemy at arm\'s length', async () => {
    const bot = walker((x, y) => y < 0 ? 'warped_nylium' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 4 });
    bot.game = { dimension: 'overworld' };
    bot.entities[83] = { id: 83, name: 'enderman', type: 'hostile', position: new Vec3(8.5, 0, 0.5), width: 0.6, height: 2.9, metadata: [], isValid: true };
    let blows = 0, came = 0;
    bot.on('blow', (e) => { if (e.id === 84 && !blows++) assert.ok(Date.now() - came < 1500, `hit back after ${Date.now() - came} ms`); });
    try {
        const hunt = fromStand(() => skills.huntEndermen(bot, 1, 12));
        // its cell closed over its head: by then it is looking at the enderman through the slit
        const roofed = () => /cobblestone/.test(bot.blockAt(bot.entity.position.floored().offset(0, 2, 0))?.name ?? '');
        for (const until = Date.now() + 8000; !roofed();) {
            assert.ok(Date.now() < until, `no cell after 8 s: ${bot.output}`);
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        await new Promise(resolve => setTimeout(resolve, 700)); // it is staring by now
        came = Date.now();
        bot.entities[84] = { id: 84, name: 'zombie', type: 'hostile', position: new Vec3(2.3, 0, 0.5), width: 0.6, height: 1.95, metadata: [], isValid: true };
        await new Promise(resolve => setTimeout(resolve, 3000));
        bot.interrupt_code = true;
        await hunt;
        assert.ok(blows > 0, 'never hit back');
    } finally { bot.stop(); }
});

test('the portal the bot came out of is remembered over a restart, and not into a new game', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'portals-')), file = path.join(dir, 'portals.json');
    const start = (load, portals) => {
        const bot = new EventEmitter();
        Object.assign(bot, { entity: { position: new Vec3(0, 64, 0) }, game: { dimension: 'the_nether' }, registry: { blocksByName: { nether_portal: { id: 1 } } }, findBlocks: () => portals });
        watchPortals(bot, file, load);
        return bot;
    };
    try {
        const first = start(false, [new Vec3(1, 65, 0), new Vec3(1, 64, 0)]);
        first.emit('spawn');
        await new Promise(resolve => setTimeout(resolve, 2700));
        assert.deepEqual(first.known_portals.the_nether, new Vec3(1, 64, 0));
        assert.deepEqual(start(true, []).known_portals.the_nether, new Vec3(1, 64, 0));
        assert.deepEqual(start(false, []).known_portals, {});
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('bartering ends at once when an enemy comes near, and not for one behind a wall', async () => {
    for (const wall of [false, true]) {
        const bot = walker((x, y) => y < 0 || (wall && x === 2 && y < 4) ? 'netherrack' : 'air', new Vec3(0, 0, 0), { gold_ingot: 4 });
        bot.inventory.slots = Object.assign(Array(46).fill(null), { 8: { name: 'golden_boots', count: 1 } });
        bot.entities[91] = { id: 91, name: 'magma_cube', type: 'hostile', position: new Vec3(5.5, 0, 0.5), width: 1, height: 1, metadata: [], isValid: true };
        try {
            await skills.barterWithPiglins(bot, 4, '', 10);
            assert.match(bot.output, wall ? /no grown piglin/ : /a magma_cube is 5 blocks away/);
        } finally { bot.interrupt_code = true; bot.stop(); }
    }
});

test('the bot\'s own closed cell and closed hollows do not keep it from tunnelling with a mob near', () => {
    // what is dug: the cell the bot stands in, and a closed pit beside it
    const dug = new Set(['0,0,0', '0,1,0', '1,-2,0', '1,-3,0']);
    const world = (more = []) => blocks((x, y, z) => y > 4 || dug.has(`${x},${y},${z}`) || more.includes(`${x},${y},${z}`) ? 'air' : 'nether_bricks');
    const from = new Vec3(0, 0, 0), to = new Vec3(8, -3, 0), fear = [new Vec3(3.5, 1, 3.5)];
    assert.ok(planTunnel(world(), from, to, { fear }), 'sealed in, there is a way out');
    // open to where the mob is, its cell is no place to dig on from
    assert.equal(planTunnel(world(['1,1,0', '2,1,0', '3,1,0', '3,2,0', '3,3,0', '3,4,0', '3,5,0']), from, to, { fear, max_cells: 2000 }), null);
    // and one that sits in the pit is not dug to
    const pit = [new Vec3(1.5, -3, 0.5)];
    const way = planTunnel(world(), from, to, { fear: pit });
    assert.ok(!way?.some(p => p.distanceTo(new Vec3(1, -3, 0)) <= 1), String(way));
});

test('undermineBlazes does not dig on to where a blaze no longer stands, and takes the one that stands near', async () => {
    const bot = walker((x, y) => y >= 0 ? 'air' : 'nether_bricks', new Vec3(0, -4, 0));
    const blaze = (id, x) => ({ id, name: 'blaze', type: 'hostile', position: new Vec3(x, 0, 0.5), width: 0.6, height: 1.8, metadata: [], isValid: true });
    bot.entities[92] = blaze(92, 22.5);
    let far = 0;
    bot.on('tick', () => { far = Math.max(far, bot.entity.position.x); });
    try {
        await bot.dig(bot.blockAt(new Vec3(0, -4, 0))); await bot.dig(bot.blockAt(new Vec3(0, -3, 0)));
        const job = skills.undermineBlazes(bot, 1, 25);
        await new Promise(resolve => setTimeout(resolve, 3000));
        bot.entities[92].position = new Vec3(60.5, 0, 0.5); // off, and another one comes to the other side
        bot.entities[93] = blaze(93, -5.5);
        bot.on('blow', (e) => { if (e.id === 93 && bot.entities[93]) { delete bot.entities[93]; bot.emit('entityDead', e); bot.gain('blaze_rod', 1); } });
        assert.equal(await job, true, bot.output);
        assert.ok(far < 17, `dug on to x ${far.toFixed(1)}`);
    } finally { bot.stop(); }
});

test('a hunt says what is missing before it goes, and does not send one that has food for food', async () => {
    const bot = walker((x, y) => y >= 0 ? 'air' : 'nether_bricks', new Vec3(0, -4, 0), { netherrack: 9, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    try {
        assert.equal(await skills.undermineBlazes(bot, 1, 20), false);
        assert.match(bot.output, /only 9 blocks to close yourself in with, 30 or more needed/);
        assert.doesNotMatch(bot.output, /meals|[Gg]et (cooked )?food/);
    } finally { bot.stop(); }
});

test('a blaze walled in with the bot is killed: a cell with a mob in it is not closed', async () => {
    const bot = walker((x, y, z) => x === 0 && z === 0 && (y === 0 || y === 1) ? 'air' : 'nether_bricks', new Vec3(0, 0, 0));
    bot.entities[97] = { id: 97, name: 'blaze', type: 'hostile', position: new Vec3(0.6, 0, 0.6), width: 0.6, height: 1.8, metadata: [], isValid: true };
    bot.health = 9;
    let blows = 0;
    bot.on('blow', () => { if (++blows === 3) { delete bot.entities[97]; bot.health = 20; } });
    try {
        await skills.undermineBlazes(bot, 1, 6);
        assert.equal(blows, 3, bot.output);
        assert.deepEqual(openings(bot).map(String), []);
    } finally { bot.stop(); }
});

test('no stairs are dug under a closed pit with a mob in it', () => {
    const pocket = ['3,2,0', '3,3,0'];
    const world = blocks((x, y, z) => pocket.includes(`${x},${y},${z}`) || (x === 2 && z === 0 && (y === 0 || y === 1)) ? 'air' : 'nether_bricks');
    const from = new Vec3(2, 0, 0), to = new Vec3(4, -2, 0);
    const way = planTunnel(world, from, to, { fear: [new Vec3(3.5, 2, 0.5)] });
    let cur = from;
    for (const p of way) {
        const cells = [p, p.offset(0, 1, 0), p.y > cur.y ? cur.offset(0, 2, 0) : p.offset(0, p.y < cur.y ? 2 : 0, 0)];
        for (const q of cells) assert.ok(!pocket.some(k => { const [x, y, z] = k.split(',').map(Number); return q.distanceTo(new Vec3(x, y, z)) < 1.01; }), `${q} is dug beside the pit`);
        cur = p;
    }
});

test('a blaze that stands in the opening is killed with the sword, not waited for', async () => {
    const bot = walker((x, y, z) => (x === 0 || x === 1) && z === 0 && (y === 0 || y === 1) ? 'air' : 'nether_bricks', new Vec3(0, 0, 0));
    bot.entities[95] = { id: 95, name: 'blaze', type: 'hostile', position: new Vec3(1.5, 0, 0.5), width: 0.6, height: 1.8, metadata: [], isValid: true };
    // as measured at a fortress: about 3 health a second from one at arm's length, through iron and diamond
    bot.health = 13;
    const hurts = setInterval(() => { if (bot.entities[95]) bot.health -= 0.6; }, 200);
    let blows = 0;
    bot.on('blow', () => { if (++blows === 4) { delete bot.entities[95]; bot.food = 20; } });
    try {
        const job = skills.undermineBlazes(bot, 1, 7);
        await job;
        assert.ok(bot.health > 0, `dead after ${blows} blows`);
        assert.equal(blows, 4);
        assert.deepEqual(openings(bot).map(String), []);
    } finally { clearInterval(hurts); bot.stop(); }
});

test('bartering waits for a piglin that still has the ingot in its other hand, however slow the server', async () => {
    const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0), { gold_ingot: 1 });
    bot.inventory.slots = Object.assign(Array(46).fill(null), { 8: { name: 'golden_boots', count: 1 } });
    bot.registry.itemsByName = { gold_ingot: { id: 0 } };
    const piglin = { id: 96, name: 'piglin', type: 'hostile', position: new Vec3(2.5, 0, 0.5), width: 0.6, height: 1.95, metadata: [], equipment: [], isValid: true };
    bot.entities[96] = piglin;
    watchAggro(bot); // which sees the gold armour, and takes the piglin for a neutral one
    bot.useOn = () => {
        bot.inventory.items()[0].count--;
        piglin.equipment[1] = { name: 'gold_ingot' };
        setTimeout(() => { piglin.equipment[1] = null; setTimeout(() => { bot.inventory.slots[20] = { name: 'ender_pearl', count: 2 }; }, 200); }, 9500);
    };
    try {
        assert.equal(await skills.barterWithPiglins(bot, 1, '', 20), true, bot.output);
        assert.match(bot.output, /gold spent.*2 ender_pearl/);
    } finally { bot.interrupt_code = true; bot.stop(); bot.emit('end'); }
});

test('no blow over the corner of a closed cell, a blow through a slit, and an enderman is struck below the face', async () => {
    const { strikePoint } = await import('../../src/agent/library/nether.js');
    const { fairBlow } = await import('../../src/agent/library/blows.js');
    // a cell of blocks round (0, 0, 0): the four sides at both heights, no corners
    const cell = (open) => (x, y, z) => y < 0 || (y < 2 && Math.abs(x) + Math.abs(z) === 1 && `${x},${y},${z}` !== open) || (y === 2 && x === 0 && z === 0) ? 'netherrack' : 'air';
    const body = (name_at) => ({ entity: { position: new Vec3(0.5, 0, 0.5) }, blockAt: (p) => blocks(name_at)(p.floored()) });
    const mob = (x, z, height = 1.95, name = 'wither_skeleton') => ({ id: 1, type: 'hostile', name, position: new Vec3(x, 0, z), width: 0.6, height, metadata: [] });
    const shut = body(cell()), slit = body(cell('1,1,0'));
    for (const at of [[1.5, 1.5], [1.4, 1.4], [1.32, 1.32], [-0.5, 1.5], [1.8, 1.8]]) {
        assert.equal(strikePoint(shut, mob(...at)), null, `struck over the corner at ${at}`);
        assert.equal(fairBlow(shut, mob(...at)), false);
    }
    assert.ok(strikePoint(slit, mob(2.5, 0.5)).d <= 2.95);
    assert.ok(fairBlow(slit, mob(2.5, 0.5)));
    // a block about to be opened is taken for gone, by the very same test
    assert.equal(strikePoint(shut, mob(2.5, 0.5)), null);
    assert.deepEqual(strikePoint(shut, mob(2.5, 0.5), [new Vec3(1, 1, 0)]), strikePoint(slit, mob(2.5, 0.5)));
    // one that stands a block lower has its face at the height of the bot's eyes
    const low = { ...mob(2.3, 0.5, 2.9, 'enderman'), position: new Vec3(2.3, -1, 0.5) };
    const open = body((x, y) => y < (x > 0 ? -1 : 0) ? 'netherrack' : 'air');
    const aim = strikePoint(open, low);
    assert.ok(aim && aim.p.y <= -1 + 1.9, `aimed at ${aim?.p}`);
    assert.ok(fairBlow(open, low));
});

test('a chest is put down outside the portal, and past one enemy some steps off but not a creeper or two', async () => {
    const { portalExit, bearable } = await import('../../src/agent/library/recover.js');
    // a portal across x, two wide and three high in its frame, on level ground
    const at = blocks((x, y, z) => y < 0 ? 'stone' : z !== 0 || x < -1 || x > 2 || y > 3 ? 'air' : x === -1 || x === 2 || y === 3 ? 'obsidian' : 'nether_portal');
    const out = portalExit(at, new Vec3(0, 0, 0));
    assert.ok([[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].every(([x, z]) => at(out.offset(x, 0, z)).name !== 'nether_portal'), `stepped to ${out}`);
    assert.equal(portalExit(at, new Vec3(0, 0, 3)), null, 'not in one');
    assert.equal(portalExit(blocks((x, y, z) => y < 0 && z === 0 ? 'stone' : z === 0 && y < 3 ? 'nether_portal' : 'air'), new Vec3(0, 0, 0)), null, 'a drop on both sides');
    const me = new Vec3(0, 0, 0), foe = (name, x) => ({ name, position: new Vec3(x, 0, 0) });
    assert.ok(bearable([foe('skeleton', 6)], 20, me));
    for (const [enemies, health] of [[[foe('skeleton', 6)], 13], [[foe('skeleton', 4)], 20], [[foe('creeper', 8)], 20], [[foe('skeleton', 6), foe('zombie', 9)], 20]])
        assert.ok(!bearable(enemies, health, me));
});

test('the blaze hunt stops at seven rods whatever it is asked for, and does not begin with fourteen halves', async () => {
    const kit = { netherrack: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 };
    const slots = (bot) => Object.defineProperty(bot.inventory, 'slots', { get: () => [...Array(9).fill(null), ...bot.inventory.items()] });
    const full = walker((x, y) => y >= 0 ? 'air' : 'nether_bricks', new Vec3(0, 0, 0), { ...kit, blaze_rod: 5, blaze_powder: 4 });
    slots(full);
    try {
        assert.equal(await skills.undermineBlazes(full, 9, 20), true);
        assert.match(full.output, /^No hunt: you have all the blaze rods you need/);
    } finally { full.stop(); }
    const bot = walker((x, y) => y >= 0 ? 'air' : 'nether_bricks', new Vec3(0, -4, 0), { ...kit, blaze_rod: 6 });
    slots(bot);
    bot.entities[77] = { id: 77, name: 'blaze', type: 'hostile', position: new Vec3(6.5, 0, 0.5), width: 0.6, height: 1.8, metadata: [], isValid: true };
    bot.on('blow', (e) => { if (!bot.entities[77]) return; delete bot.entities[77]; bot.emit('entityDead', e); setTimeout(() => bot.gain('blaze_rod', 1), 500); });
    try {
        await bot.dig(bot.blockAt(new Vec3(0, -4, 0))); await bot.dig(bot.blockAt(new Vec3(0, -3, 0)));
        assert.equal(await skills.undermineBlazes(bot, 9, 40), true, bot.output);
        assert.match(bot.output, /1 more blaze rod and it is enough/);
        assert.match(bot.output, /\(done\): 1 rods gained .* 7 rods in all/);
    } finally { bot.stop(); }
});

test('an enderman hunt keeps rods and pearls on the body, and uses a chest only when told to', async () => {
    const hunt = async (bank, items) => {
        const bot = walker((x, y) => y < 0 ? 'warped_nylium' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8, blaze_rod: 7, ...items });
        bot.game = { dimension: 'overworld' };
        // out of the stand's and the sword's reach, and never comes
        bot.entities[81] = { id: 81, name: 'enderman', type: 'hostile', position: new Vec3(40.5, 0, 0.5), width: 0.6, height: 2.9, metadata: [], isValid: true };
        const put = [], place = bot._placeBlockWithOptions;
        bot._placeBlockWithOptions = async (...how) => { put.push(bot.heldItem?.name); return place(...how); };
        setTimeout(() => { bot.interrupt_code = true; }, 4000);
        try { await fromStand(() => skills.huntEndermen(bot, 1, 8, ...bank)); } finally { bot.stop(); }
        return { put, output: bot.output, chests: bot.inventory.items().filter(i => i.name === 'chest').length };
    };
    const kept = await hunt([], { chest: 1 });
    assert.ok(!kept.put.includes('chest') && kept.chests === 1);
    assert.doesNotMatch(kept.output, /\bchests?\b(?! or)/i);
    assert.doesNotMatch((await hunt([], {})).output, /\bchests?\b(?! or)/i);
    assert.match((await hunt([true], {})).output, /Told to put them in a chest, but carrying none/);
});

test('a hunt for endermen that ends names the next group it can know of, and what a fight by hand takes', async () => {
    const { nextGroup } = await import('../../src/agent/library/nether.js');
    const hall = (wall = () => false) => {
        const bot = {
            entity: { position: new Vec3(0.5, 64, 0.5) }, entities: {},
            blockAt: (p) => ({ boundingBox: p.y < 64 || wall(p) ? 'block' : 'empty', name: p.y < 64 || wall(p) ? 'netherrack' : 'air', position: p }),
        };
        const add = (id, x, z, y = 64) => { bot.entities[id] = { id, name: 'enderman', type: 'hostile', position: new Vec3(x + 0.5, y, z + 0.5), metadata: [], isValid: true, height: 2.9, width: 0.6 }; };
        add(1, 5, 5); // here, where nothing came of it
        return { bot, add };
    };
    const none = /^Next: no other enderman is in sight, so go about 60 blocks on.*By hand \(attack\) only like this: a single one on your level/;
    assert.match(nextGroup(hall().bot), none);
    // a group before a single one that is nearer
    const many = (wall) => { const { bot, add } = hall(wall); add(2, 30, 0); add(3, -50, 3); add(4, -52, 0); add(5, -48, 6); return nextGroup(bot); };
    assert.match(many(), /^Next: 3 endermen are about \(-(48|50|52), 64, \d\), \d+ blocks away\. With 18 health or more and none angry, goTo there with closeness 12 and open=true, and call this again there/);
    assert.doesNotMatch(many(), /digTunnel/);
    // behind a wall the group is not known of, though the server tells of it. Within 32 blocks the model is told of one anyway
    assert.match(many(p => Math.floor(p.x) === -10), /^Next: one is about \(30, 64, 0\)/);
    assert.match(many(p => Math.abs(Math.floor(p.x)) === 10), /^Next: one is about \(30, 64, 0\)/);
    const far = hall(p => Math.floor(p.x) === -10); far.add(3, -50, 3);
    assert.match(nextGroup(far.bot), none);
});

test('attack on a calm enderman says what the fight takes to go well, and on one that comes it does not', async () => {
    await import('../../src/agent/commands/index.js'); // first: the two import each other
    const { actionsList } = await import('../../src/agent/commands/actions.js');
    const attack = actionsList.find(a => a.name === '!attack');
    assert.match(attack.description, /nether with job "endermen" is the way.*one at a time: a single one on your level, no other one angry, no drop.*18 health/);
    const told = async (angry) => {
        const enderman = { id: 5, name: 'enderman', type: 'hostile', position: new Vec3(3, 0, 0), metadata: Object.assign([], { 17: angry }), height: 2.9, width: 0.6 };
        const bot = { output: '', interrupt_code: true, entities: { 5: enderman }, nearestEntity: (fits) => fits(enderman) ? enderman : null, entity: { position: new Vec3(0, 0, 0) }, on() {}, removeListener() {} };
        const agent = { bot, actions: { runAction: async (name, run) => { await run(); return { message: bot.output }; } } };
        return await attack.perform(agent, { entity_type: 'enderman' }, 1);
    };
    assert.match(await told(false), /This enderman was calm.*a single one on your level.*nether job "endermen"/);
    assert.doesNotMatch(await told(true), /was calm/);
});

test('which way an enderman is hunted: the sword for a single one, the stand for two together and with food short', async () => {
    const { wayToHunt } = await import('../../src/agent/library/nether.js');
    const one = { about: 3, single: true, crowd: 1, angry: 0, health: 20, meals: 10, blocks: 128, drawn: true };
    const way = (other) => wayToHunt({ ...one, ...other });
    assert.equal(way(), 'sword');
    assert.equal(way({ crowd: 2 }), 'stand');
    assert.equal(way({ health: 13 }), 'sword'); // healed first: no walk to a stand while hurt
    assert.equal(way({ hungry: true }), 'stand');
    assert.equal(way({ hungry: true, drawn: false, meals: 2 }), 'none');
    assert.equal(way({ meals: 3 }), 'stand');
    assert.equal(way({ single: false, crowd: 0 }), 'stand');
    // where a stand has just drawn nobody, or with no blocks for one, the two together are taken one by one
    assert.equal(way({ crowd: 2, drawn: false }), 'sword');
    assert.equal(way({ crowd: 2, blocks: 20 }), 'sword');
    assert.equal(way({ angry: 1, crowd: 2 }), 'sword');
    // a stand near by drew nobody: the two are taken one by one, or where that can not be from another stand
    assert.equal(way({ crowd: 2, stood: true }), 'sword');
    assert.equal(way({ crowd: 2, stood: true, single: false }), 'stand');
    assert.equal(HUNTED, 'both'); // as it is played
    // stands only: in the open only what comes by itself
    HUNT.way = 'stand';
    try {
        assert.deepEqual([way(), way({ crowd: 2 }), way({ drawn: false }), way({ blocks: 20 }), way({ angry: 1 }), way({ angry: 2 }), way({ meals: 2 })], ['stand', 'stand', 'none', 'none', 'sword', 'sword', 'stand']);
    } finally { HUNT.way = 'both'; }
    // food for the way home is not fought for
    assert.equal(way({ meals: 2 }), 'stand');
    assert.equal(way({ meals: 2, drawn: false }), 'none');
    assert.equal(way({ single: false, drawn: false }), 'none');
    // no shield for an open fight: from a stand, and where none draws, one by one from a cell
    assert.equal(way({ shield: false }), 'stand');
    assert.equal(way({ shield: false, drawn: false }), 'sword');
});

/**
 * An enderman that comes when struck and strikes once a second from near, for a walker with a shield. Its clock stands still
 * while the whole program does, as on a busy machine: the bot can not raise its shield then, and a blow came through by chance.
 */
function sparring(bot, id, x) {
    const e = { id, name: 'enderman', type: 'hostile', position: new Vec3(x, 0, 0.5), width: 0.6, height: 2.9, metadata: [], isValid: true };
    let up = 0, struck = -1000, left = 7, passed = 1, was = performance.now();
    const clock = () => passed + Math.min(75, performance.now() - was);
    const told = { behind_shield: 0, stopped: 0, hits: 0 };
    bot.entities[id] = e;
    bot.inventory.slots[45] = { name: 'shield' };
    bot.activateItem = () => { up ||= clock(); };
    bot.deactivateItem = () => { up = 0; };
    const push = (by) => { const d = e.position.x >= bot.entity.position.x ? 1 : -1; e.position.x += d * by; };
    bot.on('blow', (hit) => {
        if (hit !== e || left <= 0) return;
        if (up) told.behind_shield++;
        e.metadata[17] = true;
        push(0.6);
        if (--left === 0) { delete bot.entities[id]; bot.emit('entityDead', e); setTimeout(() => bot.gain('ender_pearl', 1), 100); }
    });
    const mind = setInterval(() => {
        passed = clock(); was = performance.now();
        if (!bot.entities[id] || !e.metadata[17]) return;
        const d = bot.entity.position.x - e.position.x;
        if (Math.abs(d) > 1.3) e.position.x += Math.sign(d) * Math.min(0.22, Math.abs(d) - 1.2);
        if (Math.abs(d) > 1.43 || passed - struck < 1000) return;
        struck = passed;
        setTimeout(() => bot.emit('entitySwingArm', e), 60); // as long as it takes to be told
        if (up && passed - up >= 310) { told.stopped++; push(0.8); } else { told.hits++; bot.health -= 4; }
    }, 50);
    return { told, stop: () => clearInterval(mind) };
}

test('a single enderman is fought with the shield up when its blow is due, and struck with the shield down', { timeout: 40000 }, async () => {
    const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    const { told, stop } = sparring(bot, 91, 4.5);
    try {
        assert.equal(await skills.huntEndermen(bot, 1, 25), true, bot.output);
        assert.equal(told.behind_shield, 0);
        assert.ok(told.stopped >= 2 && told.hits === 0, JSON.stringify(told));
        assert.match(bot.output, /1 pearls from 1 endermen/);
    } finally { stop(); bot.stop(); }
});

test('a shield is good for a fight when it lasts through it and enough is left for the way after', async () => {
    const { shieldForFight } = await import('../../src/agent/library/nether.js');
    const shield = (left) => ({ name: 'shield', count: 1, maxDurability: 336, durabilityUsed: 336 - left });
    const fit = (on, ...bag) => shieldForFight({ inventory: { slots: { 45: on }, items: () => bag } });
    assert.equal(fit(shield(336)), true);
    assert.equal(fit(shield(224)), true);
    assert.equal(fit(shield(200)), false); // the last one: the rest is for the way after
    assert.equal(fit(shield(200), { name: 'iron_ingot', count: 1 }), true);
    assert.equal(fit(shield(200), shield(336)), true);
    assert.equal(fit(shield(40), shield(336)), false); // the other one on first
    assert.equal(fit(null, { name: 'iron_ingot', count: 3 }), false);
});

test('the wood for a shield: six planks of one kind, and four more of any when there is no table', async () => {
    const { shieldWood } = await import('../../src/agent/library/nether.js');
    const table = { crafting_table: 1 };
    assert.deepEqual(shieldWood({ ...table }), { done: false, saw: null, stems: 2 });
    assert.deepEqual(shieldWood({}), { done: false, saw: null, stems: 3 });
    assert.deepEqual(shieldWood({ ...table, oak_planks: 6 }), { done: true, saw: null, stems: 0 });
    assert.deepEqual(shieldWood({ oak_planks: 6 }), { done: false, saw: null, stems: 1 }); // the four for the table may be of another kind
    assert.deepEqual(shieldWood({ oak_planks: 6, birch_planks: 4 }), { done: true, saw: null, stems: 0 });
    assert.deepEqual(shieldWood({ ...table, oak_planks: 3, warped_planks: 3 }), { done: false, saw: null, stems: 1 });
    assert.deepEqual(shieldWood({ ...table, oak_planks: 2, oak_log: 5 }), { done: false, saw: 'oak_log', stems: 0 });
    assert.deepEqual(shieldWood({ stripped_warped_stem: 3 }), { done: false, saw: 'stripped_warped_stem', stems: 0 });
    assert.deepEqual(shieldWood({ warped_stem: 2 }), { done: false, saw: 'warped_stem', stems: 1 });
});

for (const table of [false, true]) test(`a worn shield is replaced by one made of stems and iron, ${table ? 'at the table of the pack' : 'at a table made for it'}, before the next fight`, { timeout: 30000 }, async () => {
    const { renewShield } = await import('../../src/agent/library/nether.js');
    const { useVersion } = await import('../../src/utils/mcdata.js');
    const require = createRequire(import.meta.url), registry = require('prismarine-registry')('1.21.6'), { Recipe } = require('prismarine-recipe')(registry);
    useVersion('1.21.6');
    const bot = walker((x, y) => y < 0 ? 'warped_nylium' : 'air', new Vec3(0, 0, 0), { iron_pickaxe: 1 }), bag = [];
    const id = (name) => registry.itemsByName[name].id, name_of = (type) => registry.items[type].name;
    const add = (name, n, more = {}) => { const i = bag.find(o => o.name === name); if (i) i.count += n; else bag.push({ name, type: id(name), count: n, metadata: null, ...more }); if (!bag.find(o => o.name === name).count) bag.splice(bag.findIndex(o => o.name === name), 1); };
    add('iron_pickaxe', 1); add('iron_ingot', 2); add('warped_stem', table ? 2 : 3); if (table) add('crafting_table', 1);
    const can = (r) => r.delta.every(d => d.count >= 0 || (bag.find(i => i.type === d.id)?.count ?? 0) >= -d.count);
    let made = 0, laid = 0, arm = { name: 'shield', type: id('shield'), count: 1, maxDurability: 336, durabilityUsed: 296 };
    Object.assign(bot, {
        registry: Object.assign(Object.create(registry), { foodsByName: {} }), world: { raycast: () => null }, supportFeature: () => false, closeWindow: () => {}, currentWindow: null,
        recipesFor: (type, _, n, at) => Recipe.find(type, null).filter(r => (at || !r.requiresTable) && can(r)),
        recipesAll: (type, _, at) => Recipe.find(type, null).filter(r => at || !r.requiresTable),
        craft: async (r) => { assert.ok(can(r)); if (name_of(r.result.id) === 'crafting_table') made++; for (const d of r.delta) add(name_of(d.id), d.count, name_of(d.id) === 'shield' ? { maxDurability: 336, durabilityUsed: 0 } : {}); },
        // (as the client does it: a shield clicked on a shield is taken for more of the same, and nothing is seen to change)
        equip: async (item, where) => { if (where !== 'off-hand') bot.heldItem = item; else if (!arm) { arm = { ...item, count: 1 }; bag.splice(bag.indexOf(item), 1); } },
        moveSlotItem: async (from) => { assert.equal(from, 45); bag.push(arm); arm = null; },
    });
    Object.assign(bot.inventory, { items: () => [...bag], firstEmptySlotRange: () => 40, findInventoryItem: (name) => bag.find(i => i.name === name || i.type === name) ?? null });
    const place = bot._placeBlockWithOptions, dig = bot.dig;
    bot._placeBlockWithOptions = async (against, face) => { const held = bot.heldItem, name = held.name; await place(against, face); held.count++; add(name, -1); laid++; };
    bot.dig = async (block) => { await dig(block); if (block.name === 'crafting_table') add('crafting_table', 1); };
    Object.defineProperty(bot.inventory, 'slots', { get: () => Object.assign(Array(46).fill(null), Object.fromEntries(bag.map((item, i) => [9 + i, item])), { 45: arm }) });
    try {
        // not with an angry one about, also when it was given up on
        bot.entities[105] = mob(105, 'enderman', 20.5, 0, 0.5, { height: 2.9 });
        bot.entities[105].metadata[17] = true;
        bot.enderman_memo = { quiet: [], given_up: new Map([[105, Date.now() + 30000]]) };
        await renewShield(bot, {});
        assert.equal(arm.durabilityUsed, 296);
        delete bot.entities[105];
        await renewShield(bot, {});
        const count = (name) => bag.filter(i => i.name === name).reduce((n, i) => n + i.count, 0);
        assert.equal(arm.durabilityUsed, 0, `the new one is on the arm. ${bot.output}`);
        assert.deepEqual([count('iron_ingot'), count('crafting_table'), made, laid], [1, 1, table ? 0 : 1, 1], bot.output);
    } finally { bot.stop(); }
});

test('a sword that breaks in the fight is followed by the other one in the pack at the next blow, and the end says what is left', { timeout: 40000 }, async () => {
    const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    const sword = (used) => ({ name: 'iron_sword', type: 900, count: 1, maxDurability: 250, durabilityUsed: used }), swords = [sword(247), sword(0)], items = bot.inventory.items, struck_with = [];
    bot.inventory.items = () => [...items(), ...swords];
    const { told, stop } = sparring(bot, 104, 4.5);
    bot.prependListener('blow', () => {
        const held = bot.heldItem;
        struck_with.push(swords.indexOf(held) < 0 ? held?.name ?? 'nothing' : held.maxDurability - held.durabilityUsed);
        // as the server does it: worn by one, and at the end of it gone from the hand
        if (swords.includes(held) && ++held.durabilityUsed >= held.maxDurability) { swords.splice(swords.indexOf(held), 1); bot.heldItem = null; }
    });
    try {
        assert.equal(await skills.huntEndermen(bot, 1, 25), true, bot.output);
        assert.deepEqual(struck_with, [3, 2, 1, 250, 249, 248, 247]);
        assert.ok(told.hits <= 1, JSON.stringify(told));
        assert.match(bot.output, /Sword: iron_sword good for 246 more blows\./);
    } finally { stop(); bot.stop(); }
});

test('an angry enderman that stands on another level is waited for behind the shield, and not walked to', { timeout: 30000 }, async () => {
    const bot = walker((x, y, z) => y < 0 || (y < 3 && x >= 5 && x <= 8) ? 'warped_nylium' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    bot.entities[106] = mob(106, 'enderman', 6.5, 3, 0.5, { height: 2.9 });
    bot.entities[106].metadata[17] = true;
    bot.inventory.slots[45] = { name: 'shield' };
    let up = false, down_for = 0, furthest = 0;
    bot.activateItem = () => { up = true; }; bot.deactivateItem = () => { up = false; };
    const from = Date.now(), step = setInterval(() => {
        const t = Date.now() - from;
        if (t > 800 && t < 4200) { if (!up) down_for += 20; furthest = Math.max(furthest, Math.abs(bot.entity.position.x - 0.5)); }
        if (t > 4400) bot.interrupt_code = true;
    }, 20);
    try {
        await skills.huntEndermen(bot, 1, 25);
        assert.ok(furthest < 0.5 && down_for < 100, `went ${furthest.toFixed(1)}, shield down for ${down_for} ms`);
    } finally { clearInterval(step); bot.stop(); }
});

test('between two fights the modes leave an angry enderman to the hunt, and are back for any other enemy', async () => {
    const { betweenFights } = await import('../../src/agent/library/nether.js');
    const paused = new Set(), bot = { health: 20, entity: { position: new Vec3(0, 0, 0) }, entities: {}, modes: { isPaused: (m) => paused.has(m), pause: (m) => paused.add(m), unpause: (m) => paused.delete(m) } };
    const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms)), on = () => !paused.has('aggression') && !paused.has('self_defense');
    const angry = mob(1, 'enderman', 3, 0, 0);
    angry.metadata[17] = true;
    bot.entities[1] = angry;
    await betweenFights(bot, async () => {
        await wait(250);
        assert.equal(on(), false);
        bot.health = 15; // its blow is the hunt's to answer
        await wait(250);
        assert.equal(on(), false);
        bot.entities[2] = mob(2, 'hoglin', 5, 0, 0);
        await wait(250);
        assert.equal(on(), true);
    });
    delete bot.entities[1]; delete bot.entities[2];
    await betweenFights(bot, async () => { bot.health = 10; await wait(250); assert.equal(on(), true); }); // struck by who knows whom
    assert.equal(paused.size, 0);
    // what others have paused stays so
    paused.add('aggression');
    await betweenFights(bot, async () => {});
    assert.deepEqual([...paused], ['aggression']);
});

test('with two angry endermen at it the bot neither digs nor builds: it stands behind the shield, and most blows are stopped', { timeout: 40000 }, async () => {
    const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    bot.registry.itemsByName = {}; bot.entity.velocity = new Vec3(0, 0, 0); bot.entity.effects = {};
    bot.inventory.slots[45] = { name: 'shield' };
    let up = 0, work = 0, stopped = 0, through = 0;
    bot.activateItem = () => { up ||= Date.now(); };
    bot.deactivateItem = () => { up = 0; };
    for (const name of ['dig', '_placeBlockWithOptions']) { const real = bot[name]; bot[name] = async (...args) => { work++; return await real(...args); }; }
    const two = [mob(107, 'enderman', 7, 0, 0.5, { height: 2.9 }), mob(108, 'enderman', 0.5, 0, 7.5, { height: 2.9 })], from = Date.now(), struck = [0, 0];
    for (const e of two) { e.metadata[17] = true; bot.entities[e.id] = e; }
    // they come at 5 blocks a second, strike once a second, and every blow moves the bot on by most of a block
    const mind = setInterval(() => {
        const me = bot.entity.position;
        two.forEach((e, i) => {
            const d = me.minus(e.position), flat = Math.hypot(d.x, d.z);
            if (flat > 1.2) { const by = Math.min(0.25, flat - 1.1) / flat; e.position.x += d.x * by; e.position.z += d.z * by; }
            if (flat > 1.43 || Math.abs(d.y) > 1.7 || Date.now() - struck[i] < 1000) return;
            struck[i] = Date.now();
            setTimeout(() => bot.emit('entitySwingArm', e), 60);
            if (up && Date.now() - up >= 250) { stopped++; return; }
            through++;
            bot.health -= 4;
            const to = me.plus(new Vec3(d.x / (flat || 1) * 0.8, 0, d.z / (flat || 1) * 0.8));
            if (bot.blockAt(to.floored()).boundingBox !== 'block') bot.entity.position = to;
        });
        if (Date.now() - from > 9000 || bot.health <= 0) bot.interrupt_code = true;
    }, 50);
    try {
        await skills.huntEndermen(bot, 1, 60);
        assert.ok(work === 0 && bot.health > 0 && stopped > through, `${work} blocks dug or laid, ${stopped} blows stopped, ${through} not, at ${bot.entity.position}`);
    } finally { clearInterval(mind); bot.stop(); }
});

for (const spare of [true, false]) test(`a shield that breaks in the fight is noticed at once: ${spare ? 'the spare one is put on' : 'the fight is broken off, straight down into the ground'}`, { timeout: 60000 }, async () => {
    const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8, ...(spare ? { shield: 1 } : {}) });
    bot.game = { dimension: 'overworld' };
    bot.registry.itemsByName = {}; bot.entity.velocity = new Vec3(0, 0, 0); bot.entity.effects = {};
    const { told, stop } = sparring(bot, 103, 4.5), equip = bot.equip;
    let broken = 0, put_on = 0;
    bot.equip = async (item, where) => {
        if (where !== 'off-hand') return await equip?.call(bot, item, where);
        put_on = Date.now(); bot.inventory.slots[45] = item;
    };
    const raise = bot.activateItem;
    bot.activateItem = (...args) => { if (bot.inventory.slots[45]) raise(...args); }; // an empty hand stops nothing
    const step = setInterval(() => {
        if (!broken && told.stopped >= 2) { broken = Date.now(); bot.inventory.slots[45] = null; bot.deactivateItem(); }
        const wall = /cobblestone/.test(bot.blockAt(new Vec3(1, 0, 0)).name), e = bot.entities[103];
        if ((wall || bot.entity.position.y < -1.5) && e) e.position.x = Math.max(bot.entity.position.x + 2.3, e.position.x); // behind a wall, or up at the rim, it does not reach the bot
    }, 10);
    const late = setTimeout(() => { bot.interrupt_code = true; }, 22000);
    try {
        await skills.huntEndermen(bot, 1, 40);
        assert.ok(broken, 'it never broke');
        assert.match(bot.output, spare ? /from 1 endermen/ : /Sealed in at \(-?\d+, -3, 0\)/);
        if (spare) assert.ok(put_on >= broken && put_on - broken < 600 && told.stopped >= 4, `${put_on - broken} ms, ${JSON.stringify(told)}`);
        else assert.match(bot.output, /Shield: none on, 0 spare\. One more takes 6 planks of one kind \(warped stems\) and 1 iron ingot, and you have no iron/);
        assert.ok(told.hits <= (spare ? 1 : 3) && bot.health >= 8, JSON.stringify(told) + bot.health);
    } finally { clearTimeout(late); clearInterval(step); stop(); bot.stop(); }
});

test('with two meals left no enderman is fought in the open, and the end of the hunt says what they are kept for', { timeout: 40000 }, async () => {
    const bot = walker((x, y) => y < 0 ? 'warped_nylium' : 'air', new Vec3(0, 0, 0), { cobblestone: 20, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 3 });
    bot.game = { dimension: 'overworld' };
    bot.inventory.items().find(i => i.name === 'cobblestone').count = 30;
    const { told, stop } = sparring(bot, 92, 4.5);
    bot.enderman_memo = { quiet: [{ at: new Vec3(4, 0, 0), until: Date.now() + 60000 }], given_up: new Map() }; // a stand has drawn nobody here
    const start = skills.huntEndermen(bot, 1, 25);
    bot.inventory.items().find(i => i.name === 'cooked_beef').count = 2; // eaten on the way
    try {
        assert.equal(await start, false);
        assert.deepEqual(told, { behind_shield: 0, stopped: 0, hits: 0 });
        assert.match(bot.output, /only 2 meals left, kept for the way on.*Meat is on hoglins, in a crimson forest/);
    } finally { stop(); bot.stop(); }
});

test('on honest sight a mob behind a wall is not known of, one in view is, for a while after too, and one near is heard', async (t) => {
    if ((await import('../../src/agent/library/sight.js')).knowsMob) return t.skip('sight.js has the rule');
    const { SENSES } = await import('../../src/agent/library/nether.js'), knows = () => SENSES.knows(bot, e);
    const settings = (await import('../../src/agent/settings.js')).default, before = settings.sight;
    const bot = walker((x, y) => y < 0 || (x === 20 && y < 12) ? 'warped_nylium' : 'air', new Vec3(0, 0, 0));
    const e = { id: 96, name: 'enderman', type: 'hostile', position: new Vec3(30.5, 0, 0.5), width: 0.6, height: 2.9, metadata: [], isValid: true };
    const later = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    try {
        settings.sight = 'xray';
        assert.equal(knows(), true);
        settings.sight = 'honest';
        assert.equal(knows(), false);
        bot.entity.position = new Vec3(15.5, 0, 0.5); // 15 off: heard
        assert.equal(knows(), true);
        bot.mobs_seen = null;
        bot.entity.position = new Vec3(0.5, 0, 0.5);
        e.position = new Vec3(0.5, 0, 40.5); // in the open
        assert.equal(knows(), true);
        e.position = new Vec3(30.5, 0, 0.5); // gone behind the wall
        await later(420);
        assert.equal(knows(), true);
        await later(5000);
        assert.equal(knows(), false);
    } finally { settings.sight = before; bot.stop(); }
});

test('with no enderman to be seen the hunt goes on over forest ground it has seen, and stops when one shows', { timeout: 60000 }, async () => {
    const { SENSES } = await import('../../src/agent/library/nether.js'), before = SENSES.knows;
    // a hill in the way: the one behind it shows from beyond z = 20
    const bot = walker((x, y, z) => y < 0 || (x === 20 && y < 12 && z < 12) ? 'warped_nylium' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    bot.registry = { ...createRequire(import.meta.url)('prismarine-registry')('1.21.6'), foodsByName: bot.registry.foodsByName };
    bot.entity.velocity = new Vec3(0, 0, 0); bot.entity.effects = {};
    bot.entities[97] = { id: 97, name: 'enderman', type: 'hostile', position: new Vec3(45.5, 0, 0.5), width: 0.6, height: 2.9, metadata: [], isValid: true };
    bot.findBlocks = () => { const all = []; for (let x = -30; x <= 16; x += 4) for (let z = -36; z <= 36; z += 4) all.push(new Vec3(x, -1, z)); return all; };
    const walks = [];
    bot.pathfinder.setMovements = () => {};
    bot.pathfinder.getPathFromTo = function* (mv, from, goal) {
        const g = goal.goals ? goal.goals[0] : goal;
        yield { result: { status: 'success', path: [new Vec3(g.x, g.y, g.z)].map(p => Object.assign(p, { toBreak: [], toPlace: [] })) } };
    };
    bot.pathfinder.goto = async (goal) => {
        walks.push([goal.x, goal.z]);
        const from = bot.entity.position.clone(), to = new Vec3(goal.x + 0.5, 0, goal.z + 0.5);
        for (let i = 1; i <= 10 && !bot.halted; i++) { bot.entity.position = from.plus(to.minus(from).scaled(i / 10)); await new Promise(resolve => setTimeout(resolve, 100)); }
    };
    let shown = false;
    // seen from beyond the hill
    SENSES.knows = () => { if (bot.entity.position.z < 24) return false; shown = bot.interrupt_code = true; return true; };
    const late = setTimeout(() => { bot.interrupt_code = true; }, 40000);
    try {
        await skills.huntEndermen(bot, 1, 60);
        assert.ok(shown, `not found in ${walks.length} walks: ${JSON.stringify(walks)}`);
        assert.ok(new Set(walks.map(String)).size === walks.length, 'no place twice');
    } finally { SENSES.knows = before; clearTimeout(late); bot.stop(); }
});
test('a hunt begun with two meals goes from a stand, at 16 health or more; with less it says where meat is', { timeout: 30000 }, async () => {
    const start = async (health) => {
        const bot = walker((x, y) => y < 0 ? 'warped_nylium' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 2 });
        bot.game = { dimension: 'overworld' };
        bot.health = health;
        bot.entities[98] = { id: 98, name: 'enderman', type: 'hostile', position: new Vec3(7.5, 0, 0.5), width: 0.6, height: 2.9, metadata: [], isValid: true };
        const late = setTimeout(() => { bot.interrupt_code = true; }, 6000);
        try { await skills.huntEndermen(bot, 1, 60); } finally { clearTimeout(late); bot.stop(); }
        return bot.output;
    };
    const [well, hurt] = await Promise.all([start(20), start(12)]);
    assert.match(well, /Stand built/);
    assert.match(hurt, /only 2 meals.*Meat is on hoglins, in a crimson forest.*never throw away your one furnace.*16 health or more/s);
    assert.doesNotMatch(hurt, /Stand built/);
});

test('a cell that does not close is given up at the first blow, for the shield', { timeout: 60000 }, async () => {
    const bot = walker((x, y) => y < 0 ? 'warped_nylium' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    bot.registry.itemsByName = {}; bot.entity.velocity = new Vec3(0, 0, 0); bot.entity.effects = {};
    bot._placeBlockWithOptions = async () => { throw new Error('something stands there'); };
    const { told, stop } = sparring(bot, 102, 3.5);
    bot.health = 11.5; // too little to begin a duel with one that comes: a cell first
    bot.entities[102].metadata[17] = true;
    const late = setTimeout(() => { bot.interrupt_code = true; }, 30000);
    try {
        await skills.huntEndermen(bot, 1, 40);
        assert.ok(bot.health >= 7 && told.hits <= 1 && told.stopped >= 2, JSON.stringify(told) + bot.health);
        assert.match(bot.output, /from 1 endermen/);
    } finally { clearTimeout(late); stop(); bot.stop(); }
});

test('no stand is built for one that has been given up on', { timeout: 30000 }, async () => {
    const bot = walker((x, y) => y < 0 ? 'warped_nylium' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    bot.entities[103] = { id: 103, name: 'enderman', type: 'hostile', position: new Vec3(7.5, 0, 0.5), width: 0.6, height: 2.9, metadata: [], isValid: true };
    bot.enderman_memo = { quiet: [], given_up: new Map([[103, Date.now() + 60000]]) };
    try {
        assert.equal(await skills.huntEndermen(bot, 1, 60), false);
        assert.doesNotMatch(bot.output, /Stand built/);
        assert.match(bot.output, /no enderman here that a stand draws/);
    } finally { bot.stop(); }
});

test('the shield is up from the moment an enderman turns on the bot, before it has come', { timeout: 40000 }, async () => {
    const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    const { stop } = sparring(bot, 104, 12.5), e = bot.entities[104], raise = bot.activateItem;
    let angry_at = 0, up_after = null;
    const watch = setInterval(() => { if (!angry_at && e.metadata[17]) angry_at = Date.now(); }, 5);
    const lookAt = bot.lookAt;
    bot.lookAt = async (p) => { if (p.distanceTo(e.position.offset(0, 2.55, 0)) < 0.2) e.metadata[17] = true; return lookAt(p); };
    bot.activateItem = (off) => { if (angry_at) up_after ??= Date.now() - angry_at; return raise(off); };
    try {
        await skills.huntEndermen(bot, 1, 25);
        assert.ok(up_after !== null && up_after < 400, `up after ${up_after} ms`);
    } finally { clearInterval(watch); stop(); bot.stop(); }
});

test('healed in a closed cell the bot comes out of it again and the hunt goes on', { timeout: 60000 }, async () => {
    const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    bot.entity.velocity = new Vec3(0, 0, 0); bot.entity.effects = {};
    bot.health = 9; bot.food = 17;
    let meals = 0;
    bot.consume = async () => { if (++meals === 1) throw new Error('cut short'); bot.food = 20; }; // one that fails does not end it
    const { told, stop } = sparring(bot, 99, 4.5);
    const shut = () => ['1,0,0', '-1,0,0', '0,0,1', '0,0,-1'].every(k => /cobblestone/.test(bot.blockAt(new Vec3(...k.split(',').map(Number))).name));
    let was_shut = false;
    const heal = setInterval(() => { if (shut()) { was_shut = true; if (bot.food >= 18) bot.health = Math.min(20, bot.health + 0.5); } }, 50);
    try {
        await skills.huntEndermen(bot, 1, 50);
        assert.ok(was_shut && meals >= 2, `shut ${was_shut}, ${meals} meals`);
        assert.match(bot.output, /1 pearls from 1 endermen/);
        assert.ok(told.hits === 0, JSON.stringify(told));
    } finally { clearInterval(heal); stop(); bot.stop(); }
});

test('the armour word is for a missing chestplate or leggings, and a spawner far off is told with its place', async () => {
    const worn = (slots) => {
        const bot = walker((x, y, z) => x === 90 && y === 2 && z === 0 ? 'spawner' : x > 80 || y < 0 ? 'nether_bricks' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
        bot.game = { dimension: 'the_nether' };
        bot.findBlocks = ({ maxDistance }) => maxDistance >= 90 ? [new Vec3(90, 2, 0)] : [];
        for (const [slot, name] of Object.entries(slots)) bot.inventory.slots[slot] = { name };
        return bot;
    };
    const bot = worn({});
    try {
        assert.equal(await skills.undermineBlazes(bot, 7, 20), false);
        assert.match(bot.output, /The spawner is at \(90, 2, 0\), 90 blocks off: walk to about 40 blocks from it/);
    } finally { bot.stop(); }
    const kit = { 6: 'iron_chestplate', 7: 'iron_leggings' };
    for (const [slots, thin] of [[{ ...kit }, false], [{ ...kit, 8: 'golden_boots' }, false], [{ 6: 'iron_chestplate', 8: 'golden_boots' }, true]]) {
        const other = worn(slots);
        other.entities[101] = { id: 101, name: 'enderman', type: 'hostile', position: new Vec3(40.5, 0, 0.5), width: 0.6, height: 2.9, metadata: [], isValid: true };
        setTimeout(() => { other.interrupt_code = true; }, 300);
        try { await skills.huntEndermen(other, 1, 30); } finally { other.stop(); }
        assert.equal(/chestplate or leggings missing/.test(other.output), thin, JSON.stringify(slots));
    }
});

test('a fight with an enderman that goes badly is broken off into a closed cell, and ended from there', { timeout: 60000 }, async () => {
    const bot = walker((x, y) => y < 0 ? 'warped_nylium' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    bot.registry.itemsByName = {}; bot.entity.velocity = new Vec3(0, 0, 0); bot.entity.effects = {};
    const { told, stop } = sparring(bot, 94, 3.5);
    bot.activateItem = () => {}; // the shield stops nothing
    bot.health = 13;
    bot.entities[94].metadata[17] = true;
    const step = setInterval(() => {
        const wall = /cobblestone/.test(bot.blockAt(new Vec3(1, 0, 0)).name);
        if (wall && bot.entities[94]) bot.entities[94].position.x = Math.max(2.3, bot.entities[94].position.x);
        if (wall && bot.health < 20) bot.health += 0.02; // fed, and out of its reach
    }, 10);
    try {
        await skills.huntEndermen(bot, 1, 40);
        assert.match(bot.output, /Fought from the closed cell, through a slit at head height: 1 killed/);
        assert.ok(bot.health > 0 && told.hits <= 3, JSON.stringify(told) + bot.health);
    } finally { clearInterval(step); stop(); bot.stop(); }
});
test('an angry enderman met where a blow would knock the bot down is fought from a closed cell', { timeout: 60000 }, async () => {
    // a ridge three wide, ten high
    const bot = walker((x, y, z) => y < -10 || (y < 0 && Math.abs(z) <= 1) ? 'warped_nylium' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    bot.registry.itemsByName = {}; bot.entity.velocity = new Vec3(0, 0, 0); bot.entity.effects = {};
    const { told, stop } = sparring(bot, 93, 3.5);
    bot.entities[93].metadata[17] = true;
    const step = setInterval(() => { // behind the wall of the cell it does not reach the bot
        const wall = /cobblestone/.test(bot.blockAt(new Vec3(1, 0, 0)).name);
        if (wall && bot.entities[93]) bot.entities[93].position.x = Math.max(2.3, bot.entities[93].position.x);
    }, 10);
    try {
        await skills.huntEndermen(bot, 1, 30);
        assert.match(bot.output, /Fought from the closed cell, through a slit at head height: 1 killed/);
        assert.match(bot.output, /from 1 endermen/);
        assert.ok(told.hits <= 2, JSON.stringify(told));
    } finally { clearInterval(step); stop(); bot.stop(); }
});

test('a forest seen on the way to a fortress is told, and known when it is looked for later', async () => {
    const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0));
    bot.game = { dimension: 'the_nether' };
    bot.world = { getColumn: () => null };
    const names = ['nether_bricks', 'nether_brick_fence', 'warped_nylium', 'warped_stem', 'spawner'];
    bot.registry.blocksByName = Object.fromEntries(names.map((name, id) => [name, { id }]));
    let in_view = true;
    const row = (x, z) => Array.from({ length: 12 }, (_, i) => new Vec3(x, 0, z + i));
    bot.findBlocks = ({ matching }) => !in_view ? [] : [].concat(matching).includes(0) ? row(40, 0) : [].concat(matching).includes(2) ? row(-90, 10) : [];
    try {
        assert.ok(await skills.findInNether(bot, 'fortress', 5));
        assert.match(bot.output, /Found a fortress: nearest block at \(40, 0, 0\).*Seen on the way too: warped_forest at \(-90, 0, 10\)/);
        in_view = false;
        bot.entity.position = new Vec3(60.5, 0, 0.5);
        bot.output = '';
        assert.ok((await skills.findInNether(bot, 'warped_forest', 5)).equals(new Vec3(-90, 0, 10)));
        assert.match(bot.output, /A warped_forest was seen before: nearest block at \(-90, 0, 10\), 151 blocks from here/);
    } finally { bot.stop(); }
});

test('(4.8) with too few meals the search goes on, and the food is advice at the end of its answer: "break off" only under 2 meals with the bar under 14', async () => {
    const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0));
    bot.game = { dimension: 'the_nether' };
    bot.world = { getColumn: () => null };
    bot.registry.blocksByName = Object.fromEntries(['nether_bricks', 'nether_brick_fence', 'crimson_nylium', 'crimson_stem', 'spawner'].map((name, id) => [name, { id }]));
    bot.registry.foodsByName = { cooked_beef: {} };
    // no open walk is found to anything: no place may be named then
    bot.pathfinder.getPathFromTo = function* () { yield { result: { status: 'noPath', path: [] } }; };
    const row = (x, z) => Array.from({ length: 12 }, (_, i) => new Vec3(x, 0, z + i));
    let forest = false;
    bot.findBlocks = ({ matching }) => [].concat(matching).includes(0) ? row(40, 0) : forest && [].concat(matching).includes(2) ? row(-60, 10) : [];
    let meals = 6, more = [];
    bot.inventory.items = () => [{ name: 'cooked_beef', count: meals, slot: 9 }, ...more];
    Object.defineProperty(bot.inventory, 'slots', { get: () => bot.inventory.items() });
    const search = async () => { bot.output = ''; return await skills.findInNether(bot, 'fortress', 5); };
    try {
        bot.entities[7] = mob(7, 'hoglin', 12.5, 0, 0.5);
        // (r4, 29 Dec) a fortress in sight within 150 blocks and 3 meals or more: the fortress first, and nothing about food
        assert.ok(await search(), 'the fortress first');
        assert.doesNotMatch(bot.output, /FOOD/);
        meals = 2;
        assert.ok(await search(), 'food stops no search');
        assert.doesNotMatch(bot.output, /Stopped looking/);
        assert.match(bot.output, /Found a fortress[^]*FOOD, as advice for after this job: 2 meals, and .* takes some 12. A hoglin was seen, no way on foot known. Do not break off for it/);
        assert.doesNotMatch(bot.output, /FOOD FIRST|\(12, 0, 0\)/);
        bot.hoglins_told = undefined;
        meals = 1; bot.food = 13;
        assert.ok(await search(), 'not even then: the job ends by itself, and the advice says to break off');
        assert.match(bot.output, /Found a fortress[^]*FOOD FIRST: 1 meals and the food bar at 13, [^]*Break off for food now: nether job "hoglins", num 11/);
        bot.food = 20;
        bot.hoglins_told = undefined;
        meals = 7;
        more = [{ name: 'blaze_rod', count: 7, slot: 10 }];
        delete bot.entities[7];
        forest = true;
        assert.ok(await search());
        assert.match(bot.output, /takes some 8\. A crimson forest was seen, no way on foot known\./, 'with the rods in hand only for the pearls');
        assert.doesNotMatch(bot.output.slice(bot.output.indexOf('FOOD')), /-60, 0, 10/, 'no coordinates in the food line without an open walk (the search names what it saw, before it)');
        assert.match(onward(bot), /^Food, as advice: you have 7 meals, and the pearls take some 8\. A crimson forest was seen, no way on foot known\./);
        assert.match(onward(bot, true), /A crimson forest was seen at \(-60, 0, 10\), and a way on foot to it was found/);
        bot.nether_search.places = {};
        meals = 1;
        assert.match(onward(bot), /^Food, as advice: you have 1 meals[^]*do not break off for it/, 'a full bar: no break');
        bot.food = 10;
        assert.match(onward(bot), /^FOOD FIRST.*you have 1 meals and the food bar at 10.*the one trip home for food is now, not in the middle of the hunt/);
        bot.food = 20;
        meals = 8;
        bot.hoglins_told = undefined;
        assert.ok(await search());
        assert.match(onward(bot), /^Keep the rods on you/);
    } finally { bot.stop(); }
});

test('(4.8) the food line names a place only where an open walk to it was found, and says break off only when food is really short', () => {
    const me = new Vec3(0, 64, 0), meals = (n) => [{ name: 'cooked_beef', count: n, slot: 9 }];
    const forest_at = new Vec3(-60, 64, 10);
    const bot = (n, bar, sight = 'forest') => ({
        game: { dimension: 'the_nether' }, health: 20, food: bar, entity: { position: me }, output: '',
        registry: { foodsByName: { cooked_beef: {} }, blocksByName: { crimson_nylium: { id: 2 }, crimson_stem: { id: 3 } } },
        inventory: { items: () => meals(n), slots: [] },
        entities: sight === 'hoglin' ? { 3: { id: 3, name: 'hoglin', type: 'hostile', position: me.offset(9, 0, 0), isValid: true, metadata: [] } } : {},
        findBlocks: ({ matching }) => sight === 'forest' && [].concat(matching).some(id => id === 2 || id === 3) ? Array.from({ length: 12 }, (_, i) => forest_at.offset(0, 0, i)) : [],
        world: { getColumn: () => null },
    });
    assert.equal(nether_food.foodBreakOff(1, 13), true);
    assert.equal(nether_food.foodBreakOff(1, 14), false);
    assert.equal(nether_food.foodBreakOff(2, 5), false);
    const shut = nether_food.foodFirst(bot(4, 20));
    assert.match(shut, /^FOOD, as advice for after this job: 4 meals[^]*A crimson forest was seen, no way on foot known\. Do not break off/);
    assert.doesNotMatch(shut, /-60/);
    assert.match(nether_food.foodFirst(bot(4, 20), { forest: true }), /A crimson forest is in sight at \(-60, 64, 10\), where the hoglins are, and a way on foot to it was found/);
    const hungry = nether_food.foodFirst(bot(1, 10, 'hoglin'), { hoglin: true });
    assert.match(hungry, /^FOOD FIRST: 1 meals and the food bar at 10[^]*A hoglin is 9 blocks away at \(9, 64, 0\), and a way on foot to it was found\. Break off for food now/);
    assert.match(nether_food.foodFirst(bot(1, 10, 'hoglin')), /A hoglin was seen, no way on foot known\. Break off/);
    assert.match(nether_food.foodFirst(bot(1, 20, 'hoglin')), /^FOOD, as advice for after this job: 1 meals/);
});

test('with rods and pearls complete the end of a hunt names the blocks for the way home, before it is begun', () => {
    const stacks = (items) => Object.entries(items).map(([name, count], i) => ({ name, count, slot: 9 + i }));
    const bot = (items, off = 300, dimension = 'the_nether') => ({ game: { dimension }, entity: { position: new Vec3(off, 70, 0) }, known_portals: { the_nether: new Vec3(0, 70, 0) },
        belongings: { chests: [], eyes: { rods: false, pearls: false, filled: null } }, inventory: { slots: [null, ...stacks(items)], items: () => stacks(items) } });
    const all = { blaze_rod: 7, ender_pearl: 14 };
    assert.match(homeLine(bot({ ...all, netherrack: 128, cobblestone: 32 })), /portal at \(0, 70, 0\), 300 blocks off.* BEFORE you set out get 80 more blocks .* take about 240 and you have 160/);
    assert.match(homeLine(bot({ ...all, netherrack: 60 }, 1000)), /get 196 more blocks .* about 256 /);
    assert.match(homeLine(bot({ ...all, netherrack: 240 })), /You have 240 blocks for its bridges, enough\./);
    assert.equal(homeLine(bot({ blaze_rod: 7, ender_pearl: 13, netherrack: 10 })), '', 'a pearl is wanting');
    assert.equal(homeLine(bot({ ...all }, 300, 'overworld')), '');
});

test('netherrack collected for the way home may be used for its bridges at once', async () => {
    const later = Date.now() + 300000, reserved = new Map([['netherrack', later], ['cobblestone', later], ['blaze_rod', later], ['ancient_debris', later]]);
    const bot = Object.assign(new EventEmitter(), { output: '', interrupt_code: true, game: { dimension: 'the_nether' }, entity: { position: new Vec3(0, 60, 0) }, entities: {}, reserved_blocks: reserved,
        registry: { blocksByName: { nether_portal: { id: 1 } } }, findBlocks: () => [], findBlock: () => null, blockAt: () => null, inventory: { items: () => [], slots: [] } });
    await skills.returnToPortal(bot, 100, 60, 0).catch(() => {});
    assert.deepEqual([...reserved.keys()], ['blaze_rod', 'ancient_debris']);
});

test('in the open an enderman is fought only where the bot can go straight down, and elsewhere from a stand', { timeout: 40000 }, async () => {
    // netherrack, but the third block down is missing: nothing to go down in
    for (const hollow of [false, true]) {
        const bot = walker((x, y) => y >= 0 || (hollow && y === -3) ? 'air' : 'netherrack', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
        bot.game = { dimension: 'overworld' };
        bot.registry.itemsByName = {}; bot.entity.velocity = new Vec3(0, 0, 0); bot.entity.effects = {};
        const { stop } = sparring(bot, 109, 4.5);
        let open = null;
        bot.on('blow', () => { open ??= !/Stand built/.test(bot.output); if (hollow) bot.interrupt_code = true; });
        const late = setTimeout(() => { bot.interrupt_code = true; }, 15000), seen = setInterval(() => { if (/Stand built/.test(bot.output)) bot.interrupt_code = true; }, 50);
        try {
            await skills.huntEndermen(bot, 1, 25);
            assert.equal(open, hollow ? null : true, bot.output);
            assert.equal(/Stand built/.test(bot.output), hollow, bot.output);
        } finally { clearTimeout(late); clearInterval(seen); stop(); bot.stop(); }
    }
});

test('from two angry endermen that are not near yet the bot goes straight down at once, comes up when they have gone and hunts on', { timeout: 60000 }, async () => {
    const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    bot.registry.itemsByName = {}; bot.entity.velocity = new Vec3(0, 0, 0); bot.entity.effects = {};
    bot.inventory.slots[45] = { name: 'shield' };
    bot.activateItem = bot.deactivateItem = () => {};
    const two = [mob(110, 'enderman', 17.5, 0, 0.5, { height: 2.9 }), mob(111, 'enderman', 0.5, 0, 18.5, { height: 2.9 })];
    for (const e of two) bot.entities[e.id] = e;
    let both = Date.now(), down = 0, up_again = 0, gone = 0;
    for (const e of two) e.metadata[17] = true;
    const mind = setInterval(() => {
        const y = bot.entity.position.y;
        if (both && !down && y <= -2.9 && skills.isSheltered(bot)) down = Date.now();
        // they forget it, and one of them goes
        if (down && !gone && Date.now() - down > 2000) { gone = Date.now(); two[0].metadata[17] = two[1].metadata[17] = false; delete bot.entities[111]; }
        if (gone && !up_again && y >= -0.1) { up_again = Date.now(); bot.interrupt_code = true; }
    }, 25);
    const late = setTimeout(() => { bot.interrupt_code = true; }, 45000);
    try {
        await skills.huntEndermen(bot, 1, 50);
        assert.ok(both && down && down - both < 2500, `down after ${down - both} ms, at ${bot.entity.position}. ${bot.output}`);
        assert.doesNotMatch(bot.output, /Stand built/);
        assert.ok(up_again && up_again - gone < 15000, `up again after ${up_again - gone} ms, at ${bot.entity.position}. ${bot.output}`);
    } finally { clearTimeout(late); clearInterval(mind); bot.stop(); }
});

test('a stand that drew nobody closes its own spot, not the round about it', { timeout: 40000 }, async () => {
    const { ENDERMAN_WAY } = await import('../../src/agent/library/nether.js');
    const bot = walker((x, y) => y < 0 ? 'warped_nylium' : 'air', new Vec3(0, 0, 0), { cobblestone: 200, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    // where a stand has just stood for nothing, and an enderman 13 blocks from there
    bot.enderman_memo = { quiet: [{ at: new Vec3(-5, 0, 0), r: 4, until: Date.now() + 120000 }], given_up: new Map() };
    bot.entities[112] = mob(112, 'enderman', 8.5, 0, 0.5, { height: 2.9 });
    ENDERMAN_WAY.way = 'stand';
    const seen = setInterval(() => { if (/Stand built/.test(bot.output)) bot.interrupt_code = true; }, 50), late = setTimeout(() => { bot.interrupt_code = true; }, 20000);
    try {
        await skills.huntEndermen(bot, 1, 60);
        assert.match(bot.output, /Stand built at \(0, 0, 0\)/);
    } finally { ENDERMAN_WAY.way = 'both'; clearInterval(seen); clearTimeout(late); bot.stop(); }
});

test('from under the ground the bot does not come up to an enderman that is still angry, however long it takes, and says so', { timeout: 120000 }, async () => {
    const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    bot.registry.itemsByName = {}; bot.entity.velocity = new Vec3(0, 0, 0); bot.entity.effects = {};
    bot.inventory.slots[45] = { name: 'shield' };
    bot.activateItem = bot.deactivateItem = () => {};
    for (const e of [mob(120, 'enderman', 8.5, 0, 0.5, { height: 2.9 }), mob(121, 'enderman', 0.5, 0, 8.5, { height: 2.9 })]) { e.metadata[17] = true; bot.entities[e.id] = e; }
    let down = 0, up = 0;
    const mind = setInterval(() => { const y = bot.entity.position.y; if (y <= -2.9) down ||= Date.now(); else if (down) up ||= Date.now(); }, 25);
    try {
        await skills.huntEndermen(bot, 1, 100);
        assert.ok(down && !up && skills.isSheltered(bot), `down ${down}, up ${up && up - down}, at ${bot.entity.position}. ${bot.output}`);
        assert.match(bot.output, /an enderman above is still angry\).*STILL ANGRY/);
        assert.doesNotMatch(bot.output, /go about 60 blocks on/);
        // called again with them gone it comes up
        for (const id of [120, 121]) bot.entities[id].metadata[17] = false;
        delete bot.entities[121];
        const again = setInterval(() => { if (up) bot.interrupt_code = true; }, 25);
        try { await skills.huntEndermen(bot, 1, 25); } finally { clearInterval(again); }
        assert.ok(up, `it stayed down at ${bot.entity.position}. ${bot.output}`);
    } finally { clearInterval(mind); bot.stop(); }
});

test('a hunt begun with few blocks says how many it needs and gets them first, and not with an angry enderman about', { timeout: 30000 }, async () => {
    for (const angry of [false, true]) {
        const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0), { cobblestone: 20, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
        bot.game = { dimension: 'overworld' };
        bot.registry.blocksByName.netherrack = { id: 2, name: 'netherrack' }; bot.registry.itemsByName = {};
        bot.findBlocks = () => [new Vec3(3, -1, 0)];
        const e = bot.entities[130] = mob(130, 'enderman', 20.5, 0, 0.5, { height: 2.9 });
        if (angry) e.metadata[17] = true;
        setTimeout(() => { bot.interrupt_code = true; }, 1500);
        try { await skills.huntEndermen(bot, 1, 30); } catch (err) { /* there is no ground to walk on here */ } finally { bot.stop(); }
        assert.equal(/A hunt needs about 64 blocks for its stands and cells, I have 20/.test(bot.output), !angry, bot.output);
    }
});

test('the stones and planks of the next pickaxes are built with last, and count all the same', async () => {
    const { fillers } = await import('../../src/agent/library/nether.js');
    const order = (items, extra = {}) => fillers({ inventory: { items: () => Object.entries(items).map(([name, count]) => ({ name, count })) }, ...extra }).map(item => item.name);
    assert.deepEqual(order({ cobblestone: 15, oak_planks: 4, netherrack: 9 }), ['netherrack', 'oak_planks', 'cobblestone']);
    assert.deepEqual(order({ cobblestone: 10, blackstone: 6, netherrack: 9 }), ['cobblestone', 'blackstone', 'netherrack'], 'more than five pickaxes take');
    // in a blaze's reach netherrack burns: only the stones of one pickaxe are kept back there
    const fire = { _fill_last: /^netherrack$|_planks$/ };
    assert.deepEqual(order({ netherrack: 9, blackstone: 4 }, fire), ['blackstone', 'netherrack']);
    assert.deepEqual(order({ blackstone: 3, netherrack: 9 }, fire), ['netherrack', 'blackstone']);
});

test('the hunts and the search see to a new pickaxe: the blaze cell only when shut, the enderman hunt with no angry one about', { timeout: 60000 }, async () => {
    const world_of = (rock, at) => {
        const bot = walker((x, y) => y < 0 ? rock : 'air', at, { cobblestone: 64, diamond_pickaxe: 1, diamond_sword: 1, cooked_beef: 20 });
        const tries = [];
        bot.game = { dimension: 'the_nether' };
        bot.world = { getColumn: () => null };
        bot.makeStonePickaxe = async (b, place) => { tries.push({ place, open: openings(bot).length, angry: Object.values(bot.entities).some(e => e.name === 'enderman' && e.metadata?.[17]) }); return false; };
        return { bot, tries };
    };
    const cell = world_of('nether_bricks', new Vec3(0, -4, 0));
    cell.bot.entities[77] = { id: 77, name: 'blaze', type: 'hostile', position: new Vec3(9.5, 0, 0.5), width: 0.6, height: 1.8, metadata: [], isValid: true };
    try {
        await cell.bot.dig(cell.bot.blockAt(new Vec3(0, -4, 0))); await cell.bot.dig(cell.bot.blockAt(new Vec3(0, -3, 0)));
        await skills.undermineBlazes(cell.bot, 1, 5);
        assert.deepEqual(cell.tries, [{ place: { walled: true }, open: 0, angry: false }], 'once in 20 s, and in a shut cell');
    } finally { cell.bot.stop(); }

    const hunt = world_of('warped_nylium', new Vec3(0, 0, 0));
    hunt.bot.entities[90] = mob(90, 'enderman', 25.5, 0, 0.5, { height: 2.9 });
    hunt.bot.entities[90].metadata[17] = true;
    const calm = setTimeout(() => { hunt.bot.interrupt_code = true; }, 1500);
    try { await skills.huntEndermen(hunt.bot, 1, 30); assert.deepEqual(hunt.tries, [], 'not with an angry one within 32'); } finally { clearTimeout(calm); hunt.bot.stop(); }
    const quiet = world_of('warped_nylium', new Vec3(0, 0, 0));
    quiet.bot.entities[90] = mob(90, 'enderman', 25.5, 0, 0.5, { height: 2.9 });
    const stop = setTimeout(() => { quiet.bot.interrupt_code = true; }, 1500);
    try { await skills.huntEndermen(quiet.bot, 1, 30); assert.equal(quiet.tries.length, 1); assert.equal(quiet.tries[0].place, null); } finally { clearTimeout(stop); quiet.bot.stop(); }

    const search = world_of('netherrack', new Vec3(0, 0, 0));
    search.bot.registry.blocksByName = Object.fromEntries(['nether_bricks', 'nether_brick_fence', 'spawner'].map((name, id) => [name, { id }]));
    search.bot.findBlocks = () => [];
    const over = setTimeout(() => { search.bot.interrupt_code = true; }, 2500);
    try { await skills.findInNether(search.bot, 'fortress', 5); assert.equal(search.tries.length, 1); } finally { clearTimeout(over); search.bot.stop(); }
});

test('hurt, with an angry enderman near that was given up on, the bot stands behind the shield first and closes itself in after', { timeout: 60000 }, async () => {
    const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    bot.registry.itemsByName = {}; bot.entity.velocity = new Vec3(0, 0, 0); bot.entity.effects = {};
    const { told, stop } = sparring(bot, 140, 13.5);
    bot.entities[140].metadata[17] = true;
    bot.enderman_memo = { quiet: [], given_up: new Map([[140, Date.now() + 30000]]) };
    bot.health = 12;
    let built_near = 0;
    const place = bot._placeBlockWithOptions, heal = setInterval(() => { if (!bot.entities[140] && bot.health < 20) bot.health += 0.1; }, 10);
    bot._placeBlockWithOptions = async (...args) => { if (bot.entities[140]) built_near++; return await place(...args); };
    try {
        await skills.huntEndermen(bot, 1, 30);
        assert.deepEqual([bot.entities[140], built_near, told.hits], [undefined, 0, 0], JSON.stringify(told) + bot.output);
    } finally { clearInterval(heal); stop(); bot.stop(); }
});

test('on the way to a spawner the closed cell is not opened while a skeleton walks up, only for the blow at it, and not waited for without end', { timeout: 90000 }, async () => {
    for (const comes of [true, false]) {
        // an open floor, and the spawner on a solid platform
        const bot = walker((x, y, z) => x === 30 && y === 3 && z === 0 ? 'spawner' : y < 0 || (x >= 25 && y < 3) ? 'nether_bricks' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, netherrack: 128, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
        bot.game = { dimension: 'the_nether' };
        bot.findBlocks = () => [new Vec3(30, 3, 0)];
        const e = bot.entities[150] = { id: 150, name: 'wither_skeleton', type: 'hostile', position: new Vec3(11.5, 0, 0.5), width: 0.7, height: 2.4, metadata: [], isValid: true };
        let opened = 0, blows = 0, first_dig = null;
        const began = Date.now(), dig = bot.dig;
        const step = setInterval(() => { if (comes && bot.entities[150]) e.position.x = Math.max(bot.entity.position.x + 1.4, e.position.x - 0.1); }, 50);
        bot.on('blow', (hit) => { if (hit === e && ++blows === 3) { delete bot.entities[150]; bot.emit('entityDead', e); } });
        bot.dig = async (block) => { first_dig ??= Date.now() - began; await dig(block); if (bot.entities[150] && openings(bot).length > 1) opened++; };
        const stop = setTimeout(() => { bot.interrupt_code = true; }, comes ? 12000 : 45000);
        try { await skills.undermineBlazes(bot, 1, 60); } finally { clearTimeout(stop); clearInterval(step); bot.stop(); }
        if (comes) assert.ok(blows === 3 && opened === 0, `${blows} blows, ${opened} times open with it about. ${bot.output}`);
        else assert.ok(first_dig > 10000 && first_dig < 40000 && bot.entity.position.x > 2, `first dug after ${first_dig} ms, at ${bot.entity.position}. ${bot.output}`);
    }
});

test('under the edge of a spawner, where the hole over the head has nothing but the spawner beside it, the cell is closed all the same', { timeout: 40000 }, async () => {
    // a solid platform with the spawner on it, and the bot in a cell in it, right beside the block under the spawner
    const bot = walker((x, y, z) => x === 1 && y === 2 && z === 0 ? 'spawner' : y < 2 && !(x === 0 && z === 0 && y >= 0) ? 'nether_bricks' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'the_nether' };
    bot.findBlocks = () => [new Vec3(1, 2, 0)];
    let closed = false;
    const place = bot._placeBlockWithOptions, stop = setTimeout(() => { bot.interrupt_code = true; }, 8000);
    bot._placeBlockWithOptions = async (against, ...more) => { assert.notEqual(against.name, 'spawner'); await place(against, ...more); closed ||= !openings(bot).length; };
    try { await skills.undermineBlazes(bot, 1, 20); } finally { clearTimeout(stop); bot.stop(); }
    assert.ok(closed, `open: ${openings(bot)}. ${bot.output}`);
});

test('an angry enderman that stands in the sword\'s reach and comes no nearer is struck, and not waited for behind the shield', { timeout: 60000 }, async () => {
    const bot = walker((x, y) => y < 0 ? 'netherrack' : 'air', new Vec3(0, 0, 0), { cobblestone: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'overworld' };
    bot.registry.itemsByName = {}; bot.entity.velocity = new Vec3(0, 0, 0); bot.entity.effects = {};
    const e = bot.entities[160] = mob(160, 'enderman', 2.96, 0, 0.5, { height: 2.9 });
    e.metadata[17] = true;
    bot.inventory.slots[45] = { name: 'shield' };
    bot.activateItem = bot.deactivateItem = () => {};
    let blows = 0;
    const hold = setInterval(() => { e.position.x = bot.entity.position.x + 2.46; }, 20); // as with a step between that it does not get over
    bot.on('blow', (hit) => { if (hit === e && ++blows === 7) { delete bot.entities[160]; bot.emit('entityDead', e); setTimeout(() => bot.gain('ender_pearl', 1), 100); } });
    try { await skills.huntEndermen(bot, 1, 30); assert.equal(blows, 7, bot.output); } finally { clearInterval(hold); bot.stop(); }
});

test('(r4) before the search for a fortress, and for nothing else, netherrack is taken with under 100 blocks, up to 160', () => {
    assert.deepEqual([SEARCH_FROM, SEARCH_BLOCKS], [100, 160]);
    assert.equal(blocksFirst('fortress', 22), true);
    assert.equal(blocksFirst('fortress', 99), true);
    assert.equal(blocksFirst('fortress', 100), false);
    assert.equal(blocksFirst('warped_forest', 22), false, 'the hunts fetch their own');
    assert.equal(blocksFirst('crimson_forest', 0), false);
    // (r4) once: a search that was stocked before fetches again only under 40
    assert.equal(blocksFirst('fortress', 60, true), false);
    assert.equal(blocksFirst('fortress', 39, true), true);
});

test('(r4) at the spawner the blaze job asks for the uses of a cell, not for those of a way', () => {
    assert.deepEqual([CELL_USES, AT_SPAWNER], [30, 16]);
    assert.equal(blazeUses(2), 4, 'sealed in under it with 131 uses: the fight goes on, down to what a window takes');
    assert.equal(blazeUses(16), 4);
    assert.equal(blazeUses(17), 150, 'on the way to it there is a tunnel and a cell still to dig');
    assert.equal(blazeUses(59), 150);
    assert.equal(blazeUses(null), 150, 'no spawner known');
});

test('(r4) in a fortress with no spawner seen it goes to the nearest floor it has not been near, on before back, and to blazes that stay', () => {
    assert.deepEqual([SPAWNER_SEARCH_S, LOW_ON_WAY], [480, 40]);
    const me = new Vec3(78, 66, -88), floor = (z, x = 78) => new Vec3(x, 66, z);
    const north = [-102, -114, -126, -138, -150].map(z => floor(z)), south = [-75, -63, -51].map(z => floor(z));
    // nothing walked yet: the nearest end, which is the south one here
    assert.equal(nextInFortress({ me, floors: [...north, ...south], walked: [me] }).to.z, -75);
    // going north already: on that way, though a floor behind is as near
    assert.equal(nextInFortress({ me, floors: [...north, ...south], walked: [me], heading: [0, -1] }).to.z, -102);
    // where it has been is not gone to again: the arm it walked is done, the other one comes
    const walked = [me, ...north];
    assert.equal(nextInFortress({ me: floor(-150), floors: [...north, ...south], walked, heading: [0, -1] }).to.z, -75);
    assert.equal(nextInFortress({ me, floors: north, walked }), null, 'all of it walked');
    // blazes that hover or are several come first, wherever they are; where it has been they are no news
    const hint = floor(-151, 75);
    assert.deepEqual(nextInFortress({ me, floors: south, walked: [me], hints: [hint] }), { to: hint, hint: true });
    assert.equal(nextInFortress({ me, floors: south, walked: [me, floor(-150, 75)], hints: [hint] }).hint, false);
});

test('(r4) one blaze that passes is no hint; one that stays five seconds, or two together, is', () => {
    const blaze = (id, x, z) => ({ id, position: new Vec3(x, 68, z) }), seen = new Map();
    assert.deepEqual(blazeHints([blaze(1, 67, -59)], seen, 0), []);
    assert.deepEqual(blazeHints([blaze(1, 80, -59)], seen, 6000), [], 'it has moved on');
    assert.equal(blazeHints([blaze(1, 81, -60)], seen, 12000).length, 1, 'it hovers there');
    assert.equal(blazeHints([blaze(2, 75, -150), blaze(3, 78, -152)], new Map(), 0).length, 2, 'several together');
    assert.deepEqual(blazeHints([blaze(2, 75, -150), blaze(3, 30, -10)], new Map(), 0), []);
});

test('(r4) every refusal of the blaze job names the one command that mends it', () => {
    assert.match(mendFor('only 22 blocks to close yourself in with, 30 or more needed'), /one command: collectBlocks.*"netherrack", num 100.*never out of the walls of your own tunnel or cell/);
    assert.match(mendFor('only 2 meals'), /one command: nether, job "hoglins"/);
    assert.match(mendFor('pickaxe'), /one command: craftRecipe.*stone_pickaxe/);
    assert.equal(mendFor('something else'), '');
});

// ---- (r4) the walk through a fortress, played on a made-up floor: one corridor 90 blocks north, the spawner at its end ----

function madeUpFortress({ skeleton = false, walled = false, can_open = true } = {}) {
    let pos = new Vec3(0, 66, 0), clock = 0, shut = walled;
    const floors = [], spawner = new Vec3(0, 70, -84), did = [], origin = new Vec3(0, 66, 0);
    for (let z = 0; z >= -90; z -= 3) floors.push(new Vec3(0, 66, z));
    const step = (to, most) => { const far = to.distanceTo(pos) || 1, part = Math.min(1, most / far); pos = new Vec3(Math.round(pos.x + (to.x - pos.x) * part), 66, Math.round(pos.z + (to.z - pos.z) * part)); };
    const io = {
        now: () => clock, sleep: async (ms) => { clock += ms; }, me: () => pos.clone(), say: () => {},
        spawner: () => (pos.distanceTo(spawner) < 20 ? spawner : null),
        floors: () => floors.filter(cell => cell.distanceTo(pos) <= 48),
        blazes: () => [], hurt: () => false, heal: async () => true, bricks: async () => {},
        // it stays where the bot began, and comes no further
        hunter: () => (skeleton && pos.distanceTo(origin) < 10 ? { name: 'wither_skeleton', position: new Vec3(4, 66, 2) } : null),
        seal: async () => { did.push('seal'); clock += 500; shut = true; }, shut: () => shut,
        open: async () => { did.push('open'); if (can_open) shut = false; },
        tunnel: async (to) => { did.push('tunnel'); clock += 15000; step(to, 12); },
        // a walk that may not dig gets nowhere out of a cell that is shut
        walk: async (to) => { did.push('walk'); clock += shut ? 0 : 5000; if (!shut) step(to, 24); return null; },
    };
    return { io, did, bot: { interrupt_code: false }, at: () => pos, clock: () => clock };
}

test('(r4) a wither skeleton that stays is waited out for 20 s and then left by a closed tunnel: the search comes on', async () => {
    const world = madeUpFortress({ skeleton: true });
    const { found } = await walkFortress(world.bot, 480000, world.io);
    assert.ok(found, `no spawner after ${world.clock() / 1000} s, at ${world.at()}: ${world.did.join(' ')}`);
    assert.ok(world.at().z <= -40, `only ${-world.at().z} blocks on`);
    const waited = world.did.indexOf('tunnel');
    assert.ok(waited > 0 && world.did.slice(0, waited).every(what => what === 'seal'), 'shut in first, then out by tunnel');
    assert.ok(world.did.slice(0, waited).length * 2500 >= HUNTED_WAIT_MS && world.did.slice(0, waited).length * 2500 < 2 * HUNTED_WAIT_MS, 'for about 20 s and no longer');
    assert.ok(world.did.includes('open') && world.did.includes('walk'), 'and on foot again once it is away from it');
    assert.ok(world.clock() < 240000, `${world.clock() / 1000} s`);
});

test('(r4) walled in after a cell, the search opens it and walks; where it can not be opened it goes on by tunnel, and no place is booked that was not tried', async () => {
    const opened = madeUpFortress({ walled: true });
    assert.ok((await walkFortress(opened.bot, 480000, opened.io)).found, opened.did.join(' '));
    assert.equal(opened.did[0], 'open');
    assert.ok(opened.did.includes('walk') && !opened.did.includes('tunnel'), 'on foot: a tunnel costs pickaxe');
    assert.ok(opened.at().z <= -40);
    const stuck = madeUpFortress({ walled: true, can_open: false });
    assert.ok((await walkFortress(stuck.bot, 480000, stuck.io)).found, stuck.did.join(' '));
    assert.ok(stuck.at().z <= -40, `only ${-stuck.at().z} blocks on`);
    assert.ok(!stuck.did.includes('walk'), 'no walk that can not dig out of a shut cell');
    assert.ok(stuck.bot.fortress_walk.walked.every(place => place.z >= stuck.at().z - 1), 'nothing ahead of it is booked as walked');
    assert.ok(stuck.clock() < 240000);
});

test('(r4) food before the blazes only with under 6 meals, and never in the fortress', () => {
    assert.equal(foodBeforeBlazes(8, false), false);
    assert.equal(foodBeforeBlazes(5, false), true);
    assert.equal(foodBeforeBlazes(2, true), false);
});

// ---- (r4, 29 Dec) the fight at the spawner: no refusal that repeats, and the arrival on foot ----
import * as nether_now from '../../src/agent/library/nether.js';
import * as nether_food from '../../src/agent/library/nether.js';
// (the tests of this file up to the last part play the cell under the spawner's edge, as it was: the cell outside the box has its own at the end)
nether_now.BLAZE_WAY.post = 'edge';

/** A wide slab of nether brick with its top at y 2, a spawner on it, and what is dug goes into the pack. */
function spawnerSlab(spawner, start, items) {
    const bot = walker((x, y, z) => x === spawner.x && y === spawner.y && z === spawner.z ? 'spawner' : y < 2 ? 'nether_bricks' : 'air', start, items);
    bot.game = { dimension: 'the_nether' };
    bot.findBlocks = () => [spawner];
    const dig = bot.dig;
    bot.dug = [];
    bot.dig = async (block) => { const name = block.name; await dig(block); bot.dug.push(block.position.clone()); if (name === 'nether_bricks') bot.gain(name, 1); };
    bot.blocks = () => bot.inventory.items().filter(i => i.name === 'nether_bricks').reduce((n, i) => n + i.count, 0);
    return bot;
}
const blazeAt = (bot, id, x, y, z) => (bot.entities[id] = { id, name: 'blaze', type: 'hostile', position: new Vec3(x, y, z), width: 0.6, height: 1.8, metadata: [], isValid: true });

test('(r4) shut in under the spawner with 9 blocks the blaze job takes brick from beside its cell and goes on: it does not end at once', { timeout: 90000 }, async () => {
    assert.equal(nether_now.FIGHT_BLOCKS, 12);
    const bot = spawnerSlab(new Vec3(0, 2, 0), new Vec3(0, -1, 0), { nether_bricks: 9, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    blazeAt(bot, 77, 2.5, 2, 2.5);
    let most = 9, blows = 0;
    const watch = setInterval(() => { most = Math.max(most, bot.blocks()); }, 20), began = Date.now();
    bot.on('blow', () => { if (++blows === 1) bot.interrupt_code = true; });
    const stop = setTimeout(() => { bot.interrupt_code = true; }, 60000);
    try {
        // a closed cell right under the block the spawner stands on
        await bot.dig(bot.blockAt(new Vec3(0, -1, 0))); await bot.dig(bot.blockAt(new Vec3(0, 0, 0)));
        most = 9;
        await skills.undermineBlazes(bot, 7, 80);
    } finally { clearTimeout(stop); clearInterval(watch); bot.stop(); }
    assert.doesNotMatch(bot.output, /Not going for blazes|only \d+ blocks left/, bot.output);
    assert.ok(most >= 16, `never more than ${most} blocks. ${bot.output}`);
    assert.ok(blows >= 1 && Date.now() - began > 500, `${blows} blows. ${bot.output}`);
});

test('(r4) shut in at the spawner with 20 pickaxe uses the cell stays and strikes through its window: no "make pickaxes first"', { timeout: 60000 }, async () => {
    const bot = spawnerSlab(new Vec3(-1, 2, 0), new Vec3(0, 2, 0), { nether_bricks: 30, diamond_sword: 1, cooked_beef: 8 });
    const items = bot.inventory.items, pick = { name: 'stone_pickaxe', count: 1, type: 99, maxDurability: 131, durabilityUsed: 111 };
    bot.inventory.items = () => [...items(), pick];
    const blaze = blazeAt(bot, 77, 2.5, 2, 0.5);
    let blows = 0;
    bot.on('blow', (e) => { if (++blows === 3) { delete bot.entities[77]; bot.emit('entityDead', e); setTimeout(() => bot.gain('blaze_rod', 1), 300); } });
    const stop = setTimeout(() => { bot.interrupt_code = true; }, 30000);
    try {
        await bot.dig(bot.blockAt(new Vec3(0, 1, 0)));
        await new Promise(r => setTimeout(r, 100));
        const cell = bot.entity.position.floored();
        assert.equal(cell.y, 1);
        assert.equal(await skills.undermineBlazes(bot, 1, 40), true, bot.output);
        assert.deepEqual(bot.entity.position.floored(), cell, 'the cell did not move');
    } finally { clearTimeout(stop); bot.stop(); }
    assert.ok(blaze && blows === 3, bot.output);
    assert.doesNotMatch(bot.output, /MAKE STONE PICKAXES|Not going for blazes/);
});

test('(r4) in the floor of a platform, at its edge, with 5 blocks: the brick is fetched from the solid further in, and the cell is shut after', { timeout: 90000 }, async () => {
    // a platform 7 wide over open air, the spawner on its middle. The cell is in its floor one from the edge, under a roof of one block: the brick
    // beside its head has open air over it, that toward the edge has open air beyond it, and under its floor there is a hole
    const spawner = new Vec3(0, 2, 0), cell = (x, y, z) => x === 0 && z === 2 && (y === 0 || y === 1);
    const bot = walker((x, y, z) => x === 0 && y === 2 && z === 0 ? 'spawner' : cell(x, y, z) || (x === 0 && y === -2 && z === 2) ? 'air' : (x === 0 && y === 2 && z === 2) || (y < 2 && y >= -6 && Math.abs(x) <= 3 && Math.abs(z) <= 3) ? 'nether_bricks' : 'air',
        new Vec3(0, 0, 2), { nether_bricks: 5, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'the_nether' };
    bot.findBlocks = () => [spawner];
    const dig = bot.dig;
    bot.dig = async (block) => { const name = block.name; await dig(block); if (name === 'nether_bricks') bot.gain(name, 1); };
    const blocks = () => bot.inventory.items().filter(i => i.name === 'nether_bricks').reduce((sum, i) => sum + i.count, 0);
    try {
        assert.deepEqual(openings(bot).map(String), []);
        const got = await nether_now.brickBeside(bot, 20, [spawner]);
        assert.ok(got >= 4 && blocks() === 5 + got, `${got} blocks gained, 5 to ${blocks()}, at ${bot.entity.position}`);
        assert.deepEqual(openings(bot).map(String), []);
    } finally { bot.stop(); }
});

test('(r4) the same outcome twice in a row from the same place is said as such, and a new place or a new outcome begins the count again', () => {
    const bot = { entity: { position: new Vec3(-114.5, 65, 118.5) } };
    assert.equal(nether_now.sameTwice(bot, 'could not close the cell'), '');
    assert.match(nether_now.sameTwice(bot, 'could not close the cell'), /THE SAME 2 TIMES IN A ROW at \(-115, 65, 118\): "could not close the cell"\. It is not done a third time from here: given again, this job goes nearer to its spawner or to another side of it, or says why it cannot/);
    assert.match(nether_now.sameTwice(bot, 'could not close the cell'), /THE SAME 3 TIMES/);
    assert.equal(nether_now.sameTwice(bot, 'none of the 8 blazes within 32 blocks came in reach'), '', 'another outcome');
    assert.match(nether_now.sameTwice(bot, 'none of the 11 blazes within 32 blocks came in reach'), /THE SAME 2 TIMES/, 'numbers do not make it another');
    bot.entity.position = new Vec3(-100.5, 65, 118.5);
    assert.equal(nether_now.sameTwice(bot, 'none of the 11 blazes within 32 blocks came in reach'), '', 'from another place');
});

test('(r4) a blaze job that is refused twice for the same thing says the second time that giving it again changes nothing', { timeout: 30000 }, async () => {
    const bot = spawnerSlab(new Vec3(0, 2, 0), new Vec3(3, 2, 0), { nether_bricks: 20, cooked_beef: 8, iron_pickaxe: 1 });
    try {
        assert.equal(await skills.undermineBlazes(bot, 7, 20), false);
        assert.match(bot.output, /Not going for blazes yet: no sword/);
        assert.doesNotMatch(bot.output, /THE SAME/);
        assert.equal(await skills.undermineBlazes(bot, 7, 20), false);
        assert.match(bot.output, /THE SAME 2 TIMES IN A ROW at \(3, 2, 0\): "lacking: no sword"/);
    } finally { bot.stop(); }
});

test('(r4) on a slab or a stair, half a block up in its own cell, the cell is closed all the same: the half block is taken from under the feet first', { timeout: 40000 }, async () => {
    const bot = walker((x, y, z) => x === 0 && y === 0 && z === 0 ? 'nether_brick_slab' : y < 0 ? 'nether_bricks' : 'air', new Vec3(0, 0, 0), { nether_bricks: 40, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.entity.position = new Vec3(0.5, 0.5, 0.5);
    const dig = bot.dig, dug = [];
    // (the walker of this file falls by whole blocks: it is set down on the floor as the game would)
    bot.dig = async (block) => { await dig(block); dug.push(String(block.position)); if (block.position.equals(new Vec3(0, 0, 0))) bot.entity.position = new Vec3(0.5, 0, 0.5); };
    try {
        assert.equal(bot.blockAt(new Vec3(0, 0, 0)).boundingBox, 'block');
        assert.equal(await tunnelTo(bot, 0, 0, 0, 20), true, bot.output);
        assert.equal(dug[0], '(0, 0, 0)');
        assert.deepEqual(openings(bot).map(String), []);
    } finally { bot.stop(); }
});

// ---- (r4, 29 Dec) the way to a spawner that is known: on foot in the open, and a cell to wait in only at it ----

/** The walks of the blaze job, played: each leg sets the body up to `stride` blocks on toward the goal, at the height it has. 0: no way on foot. */
function playedWalk(bot, spawner, stride, more = {}) {
    const io = {
        legs: 0, opened: 0,
        now: () => Date.now(), me: () => bot.entity.position.floored(), near: () => nether_now.waitsAt(bot, spawner),
        hurt: () => false, heal: async () => true, hunter: () => null, shut: () => skills.isSheltered(bot), open: async () => { io.opened++; },
        walk: async (to, { until = () => false } = {}) => {
            io.legs++;
            for (let i = 0; i < stride && !until(); i++) {
                const me = bot.entity.position, far = Math.hypot(to.x + 0.5 - me.x, to.z + 0.5 - me.z);
                if (far < 1) break;
                bot.entity.position = me.offset((to.x + 0.5 - me.x) / far, 0, (to.z + 0.5 - me.z) / far);
            }
            return null;
        },
        ...more,
    };
    io.careful ??= io.walk;
    return io;
}

test('(r4) a spawner known 32 blocks off, the bot in open fortress air: it walks on toward it, and lays no block before it is at it', { timeout: 60000 }, async () => {
    const spawner = new Vec3(32, 2, 0);
    const bot = spawnerSlab(spawner, new Vec3(0, 2, 0), { nether_bricks: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    const off = () => bot.entity.position.distanceTo(spawner.offset(0.5, 0, 0.5));
    const laid = [], place = bot._placeBlockWithOptions;
    // (the first block laid far from it ends the turn: before the mend that was the cell it then waited in for a minute)
    bot._placeBlockWithOptions = async (...all) => { laid.push(Math.round(off())); if (off() > 12) bot.interrupt_code = true; await place(...all); };
    const io = playedWalk(bot, spawner, 6);
    nether_now.BLAZE_WAY.io = () => io;
    let shut_at = null;
    const watch = setInterval(() => { if (off() <= 10 && !openings(bot).length) { shut_at ??= Math.round(off()); bot.interrupt_code = true; } }, 20);
    const stop = setTimeout(() => { bot.interrupt_code = true; }, 30000);
    try { await skills.undermineBlazes(bot, 7, 60); } finally { clearTimeout(stop); clearInterval(watch); nether_now.BLAZE_WAY.io = null; bot.stop(); }
    assert.ok(laid.length && Math.max(...laid) <= 12, `blocks laid at ${laid.slice(0, 8)} blocks from the spawner. ${bot.output}`);
    assert.ok(io.legs >= 3, `${io.legs} legs walked. ${bot.output}`);
    assert.ok(shut_at !== null, `never shut in within 10 blocks of it: at ${Math.round(off())}. ${bot.output}`);
    assert.doesNotMatch(bot.output, /blocks short of it/, bot.output);
});

/** toSpawner on a line, no world: the spawner at 40, a cell may wait within 10 of it. */
function playedLine({ walk = 6, careful = 6, cuts = [], shut = false, hunter = false } = {}) {
    const bot = { interrupt_code: false }, spawner = new Vec3(40, 70, 0), did = [];
    let x = 0, clock = 0;
    const leg = (name, stride) => async (to, how) => {
        did.push(name);
        clock += 5000;
        assert.deepEqual([how.blaze_stop, how.near], [nether_now.CELL_NEAR, 7], 'a blaze ends the leg at 10 blocks, not at 24: at a spawner there is always one. And the walk ends outside the box');
        const cut = cuts.shift() ?? null;
        for (let i = 0; i < (cut ? 2 : stride) && !how.until(); i++) x++;
        return cut;
    };
    const io = {
        now: () => clock, me: () => new Vec3(x, 70, 0), near: () => 40 - x <= 10, hurt: () => false, hunter: () => (hunter ? { name: 'wither_skeleton' } : null),
        heal: async () => { did.push('heal'); shut = true; return true; }, shut: () => shut, open: async () => { did.push('open'); shut = false; },
        walk: leg('walk', walk), careful: leg('careful', careful),
    };
    return { bot, spawner, io, did, at: () => x };
}

test('(r4) the way to a known spawner: on foot, with goTo\'s care where that gets nowhere, out of a cell first, and over when shot at twice', async () => {
    const plain = playedLine();
    assert.deepEqual(await nether_now.toSpawner(plain.bot, plain.spawner, 600000, plain.io), { near: true, why: '', from: 40, off: 10 });
    assert.deepEqual(plain.did, ['walk', 'walk', 'walk', 'walk', 'walk']);
    const walled = playedLine({ walk: 0, shut: true });
    assert.equal((await nether_now.toSpawner(walled.bot, walled.spawner, 600000, walled.io)).near, true);
    assert.deepEqual(walled.did.slice(0, 3), ['open', 'walk', 'careful'], 'the cell is opened, and the walk that digs nothing is tried first');
    const none = playedLine({ walk: 0, careful: 1 });
    assert.deepEqual(await nether_now.toSpawner(none.bot, none.spawner, 600000, none.io), { near: false, why: 'no way on foot was found', from: 40, off: 39 });
    assert.deepEqual(none.did, ['walk', 'careful']);
    const shot = playedLine({ cuts: ['hurt, health 20 to 15', null, 'alight'] });
    const over = await nether_now.toSpawner(shot.bot, shot.spawner, 600000, shot.io);
    assert.deepEqual([over.near, over.why, over.off], [false, 'shot at twice on the way (alight)', 30]);
    assert.deepEqual(shot.did, ['walk', 'heal', 'open', 'walk', 'walk', 'heal'], 'healed shut in after the first, and on');
    const blaze = playedLine({ cuts: ['a blaze 9 blocks off'] });
    assert.equal((await nether_now.toSpawner(blaze.bot, blaze.spawner, 600000, blaze.io)).why, 'a blaze 9 blocks off');
    const hunted = playedLine({ hunter: true });
    assert.equal((await nether_now.toSpawner(hunted.bot, hunted.spawner, 600000, hunted.io)).why, 'a wither skeleton within 10 blocks');
    assert.deepEqual(hunted.did, [], 'not walked with a wither skeleton at hand');
});

/** A slab with a spawner 32 blocks off and lava from top to bottom between: no way on foot, and none for a closed tunnel. */
function cutOff(items = { nether_bricks: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 }) {
    const spawner = new Vec3(32, 2, 0);
    const bot = walker((x, y, z) => x === 32 && y === 2 && z === 0 ? 'spawner' : x >= 14 && x <= 16 ? 'lava' : y < 2 ? 'nether_bricks' : 'air', new Vec3(0, 2, 0), items);
    bot.game = { dimension: 'the_nether' };
    bot.findBlocks = () => [spawner];
    bot.laid = 0;
    const place = bot._placeBlockWithOptions;
    bot._placeBlockWithOptions = async (...all) => { bot.laid++; await place(...all); };
    return { bot, spawner, io: playedWalk(bot, spawner, 0) };
}

test('(r4) with no way to the spawner on foot or closed, the job ends at once: it waits for no blaze 32 blocks from it', { timeout: 60000 }, async () => {
    const { bot, io } = cutOff();
    nether_now.BLAZE_WAY.io = () => io;
    const began = Date.now(), stop = setTimeout(() => { bot.interrupt_code = true; }, 30000);
    try { assert.equal(await skills.undermineBlazes(bot, 7, 120), false); } finally { clearTimeout(stop); nether_now.BLAZE_WAY.io = null; bot.stop(); }
    assert.ok(Date.now() - began < 15000, `${Date.now() - began} ms. ${bot.output}`);
    assert.equal(io.legs, 2, 'the walk, then the walk with care');
    assert.match(bot.output, /30 blocks short of it over \(no closed way on to the spawner from this cell, and so far from it no blaze comes: nothing was waited for\)/, bot.output);
    assert.match(bot.output, /It got NO nearer to the spawner from here\. The walk in the open ended for this: no way on foot was found\. Mend it with one command: goTo, to \(30, 1, 0\), closeness 4, open true/, bot.output);
    assert.doesNotMatch(bot.output, /no blaze came|call it again to go on/, bot.output);
});

// ---- (r4, 29 Dec) the same twice is not done a third time ----

test('(r4) what ended the same twice from this place is known at the next call, and a thing that is missing is no such end', () => {
    const bot = { entity: { position: new Vec3(8.5, 70, 8.5) } };
    assert.equal(nether_now.sameBefore(bot), null);
    nether_now.sameTwice(bot, 'no blaze came for 60 s');
    assert.equal(nether_now.notAThirdTime(nether_now.sameBefore(bot)), false, 'once');
    nether_now.sameTwice(bot, 'no blaze came for 60 s');
    assert.equal(nether_now.notAThirdTime(nether_now.sameBefore(bot)), true);
    assert.equal(nether_now.sameBefore(bot, new Vec3(12, 70, 8)), null, 'the body has moved: it begins again');
    nether_now.sameTwice(bot, 'lacking: no sword'); nether_now.sameTwice(bot, 'lacking: no sword');
    assert.equal(nether_now.notAThirdTime(nether_now.sameBefore(bot)), false, 'the refusal names it each time');
});

test('(r4) twice the same 30 blocks short of the spawner: the third call walks, gets no nearer, lays no block and says why', { timeout: 60000 }, async () => {
    const { bot, io } = cutOff();
    io.shut = () => false; // (the played walk leaves no cell: it is asked to walk from where it is)
    nether_now.BLAZE_WAY.io = () => io;
    const stop = setTimeout(() => { bot.interrupt_code = true; }, 40000);
    try {
        assert.equal(await skills.undermineBlazes(bot, 7, 120), false);
        assert.doesNotMatch(bot.output, /THE SAME/);
        bot.output = '';
        assert.equal(await skills.undermineBlazes(bot, 7, 120), false);
        assert.match(bot.output, /nothing was waited for\).*THE SAME 2 TIMES IN A ROW at \(0, 2, 0\).*It is not done a third time from here/s, bot.output);
        bot.output = '';
        const laid = bot.laid, legs = io.legs, began = Date.now();
        assert.equal(await skills.undermineBlazes(bot, 7, 120), false);
        assert.equal(bot.laid, laid, 'no block laid');
        assert.equal(io.legs, legs + 2, 'the walk is what it does: both kinds');
        assert.ok(Date.now() - began < 5000);
        assert.match(bot.output, /Not shut in here a third time: twice the hunt ended "no closed way on to the spawner from this cell.*" at this place, 3\d blocks from the spawner at \(32, 2, 0\), and this time the walk got no nearer \(no way on foot was found\)\. Mend it with one command: goTo, to \(32, 2, 0\), closeness 4, open true/, bot.output);
        assert.doesNotMatch(bot.output, /Blaze hunt/, 'no hunt was begun');
    } finally { clearTimeout(stop); nether_now.BLAZE_WAY.io = null; bot.stop(); }
});

test('(r4) twice "no blaze came" from one cell at the spawner: the third call takes the cell to another side of it', { timeout: 60000 }, async () => {
    const spawner = new Vec3(0, 2, 0);
    const bot = spawnerSlab(spawner, new Vec3(2, 2, 0), { nether_bricks: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    let moved = false;
    try {
        await bot.dig(bot.blockAt(new Vec3(2, 1, 0)));
        await new Promise(r => setTimeout(r, 100));
        const cell = bot.entity.position.floored();
        assert.deepEqual(cell, new Vec3(2, 1, 0));
        nether_now.sameTwice(bot, 'no blaze came for 60 s'); nether_now.sameTwice(bot, 'no blaze came for 60 s');
        const watch = setInterval(() => { if (bot.entity.position.floored().distanceTo(cell) > 2.5 && !openings(bot).length) { moved = true; bot.interrupt_code = true; } }, 20);
        const stop = setTimeout(() => { bot.interrupt_code = true; }, 30000);
        try { await skills.undermineBlazes(bot, 7, 60); } finally { clearTimeout(stop); clearInterval(watch); }
        assert.match(bot.output, /Twice the same from this cell \("no blaze came for N s"\): to another side of the spawner, a cell at \(0, 1, -?2\)/, bot.output);
        assert.ok(moved && bot.entity.position.distanceTo(spawner) < 4, `at ${bot.entity.position}. ${bot.output}`);
        assert.ok(!bot.dug.some(p => p.equals(spawner)), 'not through the spawner');
    } finally { bot.stop(); }
});

// ---- (r4, 29 Dec) the dash for a rod that lies in front of the cell ----

/** A floor of brick with its top at y 2 and a cell in it at (2, 1, 0); `other` names what is not as that. */
const dashFloor = (other = () => null) => blocks((x, y, z) => other(x, y, z) ?? (x === 2 && z === 0 && (y === 1 || y === 2) ? 'air' : y < 2 ? 'nether_bricks' : 'air'));
const rodAt = (x, y, z, more = {}) => ({ position: new Vec3(x, y, z), ...more });

test('(r4) the way of a dash: on foot over full blocks to a rod that lies still, 8 steps at the most, the first out of the cell\'s own wall', () => {
    const cell = new Vec3(2, 1, 0);
    const near = nether_now.planDash(dashFloor(), cell, rodAt(6.5, 2, 0.5));
    assert.deepEqual(near.way.map(String), ['(3, 2, 0)', '(4, 2, 0)', '(5, 2, 0)', '(6, 2, 0)']);
    // the wall of the cell is in the way of the first step only
    const walled = dashFloor((x, y, z) => (x === 3 && y === 2 && z === 0) || (x === 2 && y === 3 && z === 0) ? 'nether_bricks' : null);
    assert.equal(nether_now.planDash(walled, cell, rodAt(6.5, 2, 0.5)).way.length, 4);
    assert.equal(nether_now.planDash(dashFloor((x, y, z) => x === 5 && y >= 2 && z === 0 ? 'nether_bricks' : null), cell, rodAt(6.5, 2, 0.5)).way.length, 6, 'round a pillar that stands further on: nothing is dug there');
    assert.deepEqual(nether_now.planDash(dashFloor(), cell, rodAt(12.5, 2, 0.5)), { way: null, why: 'no way on foot to it within 8 blocks' });
    assert.equal(nether_now.planDash(dashFloor(), cell, rodAt(6.5, 2, 0.5, { velocity: new Vec3(0.2, 0, 0) })).why, 'it does not lie still yet');
    assert.equal(nether_now.planDash(dashFloor(), cell, rodAt(6.5, 3.2, 0.5)).why, 'it lies over a gap, on no block', 'in the air');
});

test('(r4) no dash to a rod over a gap, on a fence or a slab, under a low roof, or past lava, fire or a drop of more than 3: each with its reason', () => {
    const cell = new Vec3(2, 1, 0), why = (other, rod = rodAt(6.5, 2, 0.5)) => nether_now.planDash(dashFloor(other), cell, rod).why;
    assert.equal(why((x) => x === 6 ? 'air' : null), 'it lies over a gap, on no block');
    assert.equal(why((x) => x === 4 ? 'air' : null), 'no way on foot to it within 8 blocks', 'a gap across the way');
    assert.equal(why((x, y, z) => x === 6 && y === 2 && z === 0 ? 'nether_brick_fence' : null, rodAt(6.5, 3, 0.5)), 'it lies on nether_brick_fence, which is no full block to walk onto');
    assert.equal(why((x, y, z) => x === 6 && y === 2 && z === 0 ? 'nether_brick_slab' : null, rodAt(6.5, 3, 0.5)), 'it lies on nether_brick_slab, which is no full block to walk onto');
    assert.equal(why((x, y, z) => x === 6 && y === 3 && z === 0 ? 'nether_bricks' : null), 'there are no 2 blocks of air over it');
    assert.equal(why((x, y, z) => x === 4 && y === 1 && Math.abs(z) <= 9 && z !== 0 ? 'lava' : null), 'lava, fire or a drop of more than 3 lies beside the way to it');
    assert.equal(why((x, y, z) => x === 5 && y === 2 && z === 1 ? 'fire' : null), null ?? '', 'round the fire on the other side');
    assert.equal(why((x, y, z) => z !== 0 && x >= 3 ? 'air' : null), 'lava, fire or a drop of more than 3 lies beside the way to it', 'a bridge one wide');
    assert.equal(why((x, y, z) => z !== 0 && x >= 3 && y >= -1 ? 'air' : null), '', 'a drop of 3 beside it is none');
    assert.equal(nether_now.dashHealth({ game: { difficulty: 'easy' } }), 12);
    assert.equal(nether_now.dashHealth({ game: { difficulty: 'normal' } }), 16);
    assert.equal(nether_now.dashHealth({}), 16, 'not known: as on normal');
});

/** A bot shut in at (2, 1, 0) in a brick floor, 2 from the spawner, a rod on the floor, and blazes that stand off. */
async function rodScene({ rod = [6.5, 2, 0.5], blazes = 1, difficulty = 'easy', health = 15, other = () => null } = {}) {
    const spawner = new Vec3(0, 2, 0);
    const bot = walker((x, y, z) => other(x, y, z) ?? (x === 0 && y === 2 && z === 0 ? 'spawner' : y < 2 ? 'nether_bricks' : 'air'), new Vec3(2, 2, 0), { nether_bricks: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    bot.game = { dimension: 'the_nether', difficulty };
    bot.findBlocks = () => [spawner];
    await bot.dig(bot.blockAt(new Vec3(2, 1, 0)));
    await new Promise(r => setTimeout(r, 100));
    bot.health = health;
    for (let i = 0; i < blazes; i++) blazeAt(bot, 70 + i, 16.5 + i, 2, 5.5); // (too far from the spawner for the cell to go to them)
    const lying = bot.entities[900] = { id: 900, name: 'item', position: new Vec3(...rod), getDroppedItem: () => ({ name: 'blaze_rod' }) };
    bot.far = 2.5; bot.out = 0;
    bot.on('tick', () => {
        bot.far = Math.max(bot.far, bot.entity.position.x);
        if (bot.entity.position.floored().distanceTo(new Vec3(2, 1, 0)) > 0.5) bot.out++;
        // (and well again with the rod: the end of a hunt heals to 16 first, which this body cannot)
        if (bot.entities[900] && bot.entity.position.distanceTo(lying.position) < 1.1) { delete bot.entities[900]; bot.gain('blaze_rod', 1); bot.health = 20; }
    });
    return bot;
}
const inCell = (bot) => bot.entity.position.floored().equals(new Vec3(2, 1, 0)) && !openings(bot).length;

for (const [blazes, x] of [[1, 5.5], [2, 8.5]]) test(`(r4) on Easy, at 15 health, a rod on the floor ${x - 2.5} blocks off is run for with ${blazes} blaze${blazes > 1 ? 's' : ''} about, and the cell is shut again`, { timeout: 60000 }, async () => {
    const bot = await rodScene({ rod: [x, 2, 0.5], blazes });
    const stop = setTimeout(() => { bot.interrupt_code = true; }, 30000);
    try {
        assert.equal(await skills.undermineBlazes(bot, 1, 40), true, bot.output);
        assert.ok(inCell(bot), `at ${bot.entity.position}, open ${openings(bot)}. ${bot.output}`);
        assert.ok(bot.out * 25 < 5000, `${bot.out * 25} ms out of the cell`);
        assert.match(bot.output, /1 rods gained.*Rods: 0 kills, 1 seen lying, 1 fetched, 0 left\./, bot.output);
    } finally { clearTimeout(stop); bot.stop(); }
});

test('(r4) a rod on a fence, a rod past a gap, and one on Normal at 15 health are left where they lie: the cell stays shut and the end says why', { timeout: 90000 }, async () => {
    const fence = (x, y, z) => x === 6 && y === 2 && z === 0 ? 'nether_brick_fence' : null, gap = (x) => x === 4 || x === 5 ? 'air' : null;
    for (const [scene, said] of [[{ rod: [6.5, 3, 0.5], other: fence }, /1 seen lying, 0 fetched, 1 left \(1 it lies on nether_brick_fence, which is no full block to walk onto\)/],
        [{ rod: [7.5, 2, 0.5], other: gap }, /1 left \(1 no way on foot to it within 8 blocks\)/], [{ difficulty: 'normal' }, /1 left \(1 health 15, under the 16 a dash takes\)/]]) {
        const bot = await rodScene(scene), stop = setTimeout(() => { bot.interrupt_code = true; }, 4000);
        try {
            assert.equal(await skills.undermineBlazes(bot, 1, 40), false, bot.output);
            clearTimeout(stop);
            assert.equal(bot.out, 0, `out of the cell. ${bot.output}`);
            assert.match(bot.output, said, bot.output);
        } finally { bot.stop(); }
    }
});

for (const [name, hurt, said] of [['under 8 health', (bot) => { bot.health = 7; }, /turned back: health 7/], ['at the second hit', (bot, n) => { if (n < 2) bot.health -= 1; }, /turned back: hit twice/]])
    test(`(r4) ${name} on the way out the dash turns back at once, and the cell is shut again without the rod`, { timeout: 60000 }, async () => {
        const bot = await rodScene({ rod: [8.5, 2, 0.5] });
        let hits = 0, back = false;
        bot.on('tick', () => { if (bot.entity.position.x > 4.5 + hits * 0.4 && !back) hurt(bot, hits++); });
        const watch = setInterval(() => { if (hits && inCell(bot)) { back = true; bot.interrupt_code = true; } }, 20), stop = setTimeout(() => { bot.interrupt_code = true; }, 30000);
        try { await skills.undermineBlazes(bot, 1, 40); } finally { clearTimeout(stop); clearInterval(watch); bot.stop(); }
        assert.ok(back && bot.far < 6.5, `as far as x ${bot.far.toFixed(1)}. ${bot.output}`);
        assert.ok(bot.entities[900], 'the rod lies there still');
        assert.match(bot.output, said, bot.output);
    });

test('(r4) with three blazes at their volley the dash waits in the shut cell for the gap, and goes in it', { timeout: 60000 }, async () => {
    const bot = await rodScene({ blazes: 3 });
    for (const id of [70, 71, 72]) bot.entities[id].metadata[16] = 1;
    let out_early = 0;
    const calm = setTimeout(() => { out_early = bot.out; for (const id of [70, 71, 72]) bot.entities[id].metadata[16] = 0; }, 2500), stop = setTimeout(() => { bot.interrupt_code = true; }, 30000);
    try { assert.equal(await skills.undermineBlazes(bot, 1, 40), true, bot.output); } finally { clearTimeout(stop); clearTimeout(calm); bot.stop(); }
    assert.equal(out_early, 0, 'not out while they shot');
    assert.ok(inCell(bot));
});

test('(r4) the count of a hunt\'s rods: kills, seen, fetched, and left with each reason', () => {
    const tally = { seen: new Map([[1, 0], [2, 0], [3, 0]]), left: new Map([[2, 'it lies over a gap, on no block'], [3, 'it lies over a gap, on no block']]) };
    assert.equal(nether_now.rodLine(5, tally, 1), ' Rods: 5 kills, 3 seen lying, 1 fetched, 2 left (2 it lies over a gap, on no block).');
    assert.equal(nether_now.rodLine(2, { seen: new Map(), left: new Map() }, 0), '');
});

// ---- (r4, 29 Dec) the box a spawner spawns in stays free: the cell outside it, the ways round it, our own blocks out of it again ----

/** A platform of brick round a spawner at (0, 2, 0), its floor at y 1, `half` blocks to each side and 4 deep; `more` adds to it. */
const platform = (half, more = () => null) => blocks((x, y, z) => more(x, y, z) ?? (x === 0 && y === 2 && z === 0 ? 'spawner' : y <= 1 && y >= -3 && Math.abs(x) <= half && Math.abs(z) <= half ? 'nether_bricks' : 'air'));
const SPAWNER = new Vec3(0, 2, 0);

test('(r4) the box a spawner spawns in: 4 blocks to each side, from one below it to two above, and 16 blocks for the player', () => {
    assert.deepEqual([nether_now.SPAWN_RANGE, nether_now.SPAWN_DOWN, nether_now.SPAWN_UP, nether_now.PLAYER_RANGE], [4, 1, 2, 16]);
    const inside = (x, y, z, grow) => nether_now.inSpawnBox(SPAWNER, new Vec3(x, y, z), grow);
    assert.ok(inside(4, 1, -4) && inside(-4, 4, 4) && inside(1, 2, 0), 'a blaze with its feet one above the spawner has its head two above');
    assert.ok(!inside(5, 2, 0) && !inside(0, 0, 0) && !inside(0, 5, 0));
    assert.ok(inside(5, 2, 0, 1) && !inside(6, 2, 0, 1) && !inside(0, 0, 0, 1), 'grown to the sides only: under it a way is free');
    assert.equal(nether_now.spawnBoxCells(SPAWNER).length, 11 * 11 * 4);
});

test('(r4) a cell at a spawner is never planned in its box, nor with a wall in it: 6 blocks off, within the 16, with a way on foot onto the platform', () => {
    const posts = nether_now.outsidePosts(platform(9), SPAWNER, new Vec3(1, 1, 0));
    assert.ok(posts.length >= 12, `${posts.length} places`);
    for (const { cell } of posts) {
        const all = [cell, cell.offset(0, 1, 0), cell.offset(0, -1, 0), cell.offset(0, 2, 0), ...[[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([x, z]) => [cell.offset(x, 0, z), cell.offset(x, 1, z)])];
        assert.ok(all.every(p => !nether_now.inSpawnBox(SPAWNER, p)), `${cell} has a block of its own in the box`);
        assert.ok(cell.distanceTo(SPAWNER) <= nether_now.PLAYER_RANGE && Math.max(Math.abs(cell.x), Math.abs(cell.z)) === 6);
    }
    assert.deepEqual([String(posts[0].cell), posts[0].walk], ['(6, 1, 0)', true], 'the nearest side, in the floor, and the dash has its way');
    assert.ok(nether_now.planDash(platform(9), posts[0].cell, { position: new Vec3(3.5, 2, 0.5) }).way, 'from the cell onto the platform floor, no gap');
    // a platform that ends 3 blocks out, and a bridge 3 wide off one side of it: only there is anything to build a cell in
    const bridged = nether_now.outsidePosts(platform(3, (x, y, z) => x > 3 && x < 14 && Math.abs(z) <= 1 && y === 1 ? 'nether_bricks' : null), SPAWNER);
    assert.ok(bridged.length && bridged.every(o => o.cell.x === 6), bridged.map(o => String(o.cell)).join(' '));
    assert.equal(bridged[0].walk, true);
    assert.deepEqual(nether_now.outsidePosts(platform(3), SPAWNER), [], 'open air all round: none, and none in the box for it');
});

test('(r4) a closed way planned past a spawner goes round its box or under it, 3 below the spawner at the least', () => {
    // (a floor one block thick: the straight way is over it, past the spawner)
    const from = new Vec3(-12, 2, 0), to = new Vec3(12, 2, 0), world = blocks((x, y, z) => x === 0 && y === 2 && z === 0 ? 'spawner' : y === 1 && Math.abs(x) <= 20 && Math.abs(z) <= 20 ? 'nether_bricks' : 'air');
    const straight = planTunnel(world, from, to, { avoid: [SPAWNER], max_cells: 60000 });
    assert.ok(straight.some(p => nether_now.inSpawnBox(SPAWNER, p) || nether_now.inSpawnBox(SPAWNER, p.offset(0, 1, 0))), 'as it was: through it');
    const way = planTunnel(world, from, to, { avoid: nether_now.spawnBoxCells(SPAWNER), max_cells: 60000 });
    assert.ok(way, 'there is a way');
    for (const p of way) {
        assert.ok(![p, p.offset(0, 1, 0)].some(q => nether_now.inSpawnBox(SPAWNER, q, 1)), `${p} is in the box or beside it`);
        if (Math.abs(p.x) <= 5 && Math.abs(p.z) <= 5) assert.ok(p.y <= SPAWNER.y - 3, `${p} is under it, and not 3 below`);
    }
});

test('(r4) our own blocks in the box are listed to be taken out again; the floor blazes stand on, ours or not, is not', () => {
    const laid = [new Vec3(1, 2, 0), new Vec3(2, 3, 1), new Vec3(3, 1, 3), new Vec3(6, 2, 0), new Vec3(-2, 2, -2)];
    const world = platform(9, (x, y, z) => laid.slice(0, 4).some(p => p.x === x && p.y === y && p.z === z) ? 'netherrack' : null);
    assert.deepEqual(nether_now.boxClutter(world, SPAWNER, laid).map(String), ['(1, 2, 0)', '(2, 3, 1)'],
        'not the one in the floor layer, not the one outside the box, not the one that is gone again; and no brick of the platform, which we did not lay');
    assert.deepEqual(nether_now.boxClutter(world, SPAWNER, [SPAWNER]), [], 'never the spawner');
});

test('(r4) from a cell one block from the spawner the job takes the cell out of the box, and takes its own blocks out of the box after it', { timeout: 120000 }, async () => {
    const bot = spawnerSlab(SPAWNER, new Vec3(1, 2, 0), { nether_bricks: 64, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    nether_now.BLAZE_WAY.post = 'outside';
    const inBox = () => nether_now.inSpawnBox(SPAWNER, bot.entity.position.floored(), 1);
    let out_at = null;
    const watch = setInterval(() => { if (!inBox() && !openings(bot).length) out_at ??= Date.now(); if (out_at && Date.now() - out_at > 25000) bot.interrupt_code = true; }, 50);
    const stop = setTimeout(() => { bot.interrupt_code = true; }, 90000);
    try {
        await bot.dig(bot.blockAt(new Vec3(1, 1, 0)));
        await new Promise(r => setTimeout(r, 100));
        await skills.undermineBlazes(bot, 7, 100);
    } finally { clearTimeout(stop); clearInterval(watch); nether_now.BLAZE_WAY.post = 'edge'; bot.stop(); }
    assert.match(bot.output, /by a closed tunnel, to fight from a cell 6 blocks from it, outside the space it spawns in, at \(6, 1, 0\)/, bot.output);
    assert.ok(out_at && !inBox(), `at ${bot.entity.position}. ${bot.output}`);
    const still = nether_now.boxClutter((p) => bot.blockAt(p), SPAWNER, bot.own_put.values());
    assert.match(bot.output, /In the space the spawner spawns in: [1-9]\d* of our blocks taken out again, \d+ still there/, bot.output);
    assert.equal(still.length, 0, `still in the box: ${still.join(' ')}. ${bot.output}`);
});

// ---- (r4, 29 Dec) a leg of a search: on foot, round what stands in the way, and dug only with no way on foot ----

/** A flat ground with walls, as rows of text ('#' a wall, 'S' where the bot stands): on foot it goes where there is a way, up to 40 steps a walk. */
function playedGround(rows) {
    const wall = (x, z) => rows[z]?.[x] === '#' || rows[z]?.[x] === undefined;
    const sz = rows.findIndex(r => r.includes('S'));
    let me = new Vec3(rows[sz].indexOf('S'), 64, sz);
    const did = [], said = [];
    const io = {
        me: () => me.clone(), stop: () => false, say: (text) => said.push(text),
        // the nearest it gets to the goal within 8, by steps over free ground only
        foot: async (goal) => {
            const seen = new Map([[`${me.x},${me.z}`, 0]]);
            let edge = [me], best = me;
            const off = (p) => Math.hypot(p.x - goal.x, p.z - goal.z);
            for (let steps = 1; steps <= 40 && edge.length; steps++) {
                const next = [];
                for (const p of edge) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                    const q = new Vec3(p.x + dx, 64, p.z + dz);
                    if (wall(q.x, q.z) || seen.has(`${q.x},${q.z}`)) continue;
                    seen.set(`${q.x},${q.z}`, steps);
                    next.push(q);
                    if (off(q) < off(best)) best = q;
                }
                edge = next;
            }
            did.push(off(best) <= 8 ? 'foot there' : 'foot short');
            if (off(best) <= 8) me = best;
        },
        dig: async (goal, most) => { did.push(`dig ${most}`); me = new Vec3(me.x + 6, 64, me.z); return { dug: 12, laid: 3 }; },
    };
    return { io, did, said, at: () => me };
}

test('(r4) a leg of a search with a way on foot digs nothing; with a wall across it goes round by a detour; with no way it digs a short way and says why and how far', async () => {
    const open = playedGround(['........................................', 'S.......................................', '........................................']);
    assert.deepEqual(await nether_now.searchLeg(new Vec3(30, 64, 1), open.io), { how: 'foot' });
    assert.deepEqual(open.did, ['foot there']);
    // a wall across the line, open at one end: the straight walk finds its own way round it
    const gap = playedGround(['....................#...................', 'S...................#...................', '....................#...................', '........................................']);
    assert.equal((await nether_now.searchLeg(new Vec3(30, 64, 1), gap.io)).how, 'foot');
    assert.ok(gap.at().x > 20 && !gap.did.some(what => what.startsWith('dig')), gap.did.join(', '));
    // a pocket in the line: straight on there is no way within the walk, to the side there is
    const rows = Array.from({ length: 60 }, (_, z) => Array.from({ length: 60 }, (_, x) => (x === 24 && z >= 4 && z <= 56) || ((z === 4 || z === 56) && x >= 4 && x <= 24) ? '#' : '.').join(''));
    rows[30] = `${rows[30].slice(0, 10)}S${rows[30].slice(11)}`;
    const pocket = playedGround(rows);
    const round = await nether_now.searchLeg(new Vec3(50, 64, 30), pocket.io);
    assert.deepEqual([round.how, pocket.did.join(', ')], ['detour', 'foot short, foot there']);
    // walled in on every side: the three walks on foot first, then the one that digs, for 24 blocks at the most
    const shut = playedGround(['#######', '#..S..#', '#######']);
    assert.deepEqual(await nether_now.searchLeg(new Vec3(40, 64, 1), shut.io), { how: 'dug', dug: 12, laid: 3 });
    assert.deepEqual(shut.did, ['foot short', 'foot short', 'foot short', 'dig 24']);
    assert.match(shut.said[0], /^Tunnelled and bridged toward \(40, 1\): 12 blocks dug, 3 laid, 6 blocks on\. The reason: no way on foot got 8 blocks on from \(3, 64, 1\), straight or by a detour to either side\. The next leg is on foot again\.$/);
    assert.equal(open.said.length + gap.said.length + pocket.said.length, 0, 'nothing is said of a leg that was walked');
});

test('(r4) the detours of a leg lie 50 degrees to each side of it, 32 blocks on at the most', () => {
    const [left, right] = nether_now.detours(new Vec3(0, 64, 0), new Vec3(100, 64, 0));
    assert.deepEqual([left.x, left.z, right.x, right.z], [21, 25, 21, -25]);
    assert.equal(Math.round(nether_now.detours(new Vec3(0, 64, 0), new Vec3(0, 64, 10))[0].distanceTo(new Vec3(0, 64, 0))), 10, 'no further than the leg itself');
});

// ---- (r4, 29 Dec) no log is built with: planks first, stone before planks, no plank beside lava or fire; and blocks before a way to a forest ----

/** A bot on a brick floor whose placed blocks are written down by name, and whose logs are sawn by hand as the game does it: one for four. */
function builder(items, other = () => null) {
    const bot = walker((x, y, z) => other(x, y, z) ?? (y < 0 ? 'nether_bricks' : 'air'), new Vec3(0, 0, 0), items);
    bot.laid = []; bot.sawn = 0;
    const place = bot._placeBlockWithOptions;
    bot._placeBlockWithOptions = async (...all) => { const name = bot.heldItem.name; await place(...all); bot.laid.push(name); };
    nether_now.WOOD.craft = async (b, name) => {
        const log = b.inventory.items().find(i => /_(log|stem)$/.test(i.name) && name === i.name.replace(/_(log|stem)$/, '_planks'));
        if (!log) return false;
        log.count--; b.gain(name, 4); b.sawn++;
        return true;
    };
    const stop = bot.stop;
    bot.stop = () => { nether_now.WOOD.craft = null; stop(); };
    return bot;
}
const carried = (bot, name) => bot.inventory.items().filter(i => i.name === name).reduce((n, i) => n + i.count, 0);

test('(r4) a closed way with nothing but logs in the pack saws planks first and lays those: no log is laid, and one is kept for sticks', { timeout: 60000 }, async () => {
    const bot = builder({ oak_log: 7, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    try {
        assert.deepEqual(nether_now.sawable(bot), [{ name: 'oak_log', count: 6 }], 'one stays a log while there are no sticks');
        assert.equal(await tunnelTo(bot, 3, 0, 0, 30), true, bot.output);
        assert.ok(bot.laid.length >= 8 && bot.laid.every(name => name === 'oak_planks'), `laid: ${bot.laid.join(' ')}`);
        assert.ok(bot.sawn >= 2 && carried(bot, 'oak_log') === 7 - bot.sawn && carried(bot, 'oak_log') >= 1, `${bot.sawn} sawn, ${carried(bot, 'oak_log')} logs left`);
        assert.deepEqual(openings(bot).map(String), []);
    } finally { bot.stop(); }
    const sticks = builder({ oak_log: 2, stick: 4 });
    try { assert.deepEqual(nether_now.sawable(sticks), [{ name: 'oak_log', count: 2 }], 'with sticks in the pack none is kept'); } finally { sticks.stop(); }
});

test('(r4) with stone and planks the stone is laid first, the planks after it, and the logs stay whole', { timeout: 60000 }, async () => {
    const bot = builder({ oak_planks: 40, netherrack: 5, oak_log: 3, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 8 });
    try {
        assert.equal(await tunnelTo(bot, 3, 0, 0, 30), true, bot.output);
        assert.deepEqual(bot.laid.slice(0, 5), Array(5).fill('netherrack'), `laid: ${bot.laid.join(' ')}`);
        assert.ok(bot.laid.length > 5 && bot.laid.slice(5).every(name => name === 'oak_planks'));
        assert.deepEqual([bot.sawn, carried(bot, 'oak_log')], [0, 3]);
    } finally { bot.stop(); }
});

test('(r4) no plank is laid beside lava or fire: stone is, and with planks alone the place stays open', async () => {
    for (const hot of ['lava', 'fire']) {
        const scene = (items) => builder(items, (x, y, z) => x === 2 && y === 0 && z === 0 ? hot : null);
        const wood = scene({ oak_planks: 20 });
        try {
            assert.equal(await nether_now.layBlock(wood, new Vec3(1, 0, 0)), false, `a plank beside ${hot}`);
            assert.deepEqual(wood.laid, []);
            assert.equal(await nether_now.layBlock(wood, new Vec3(-1, 0, 0)), true, 'away from it planks do');
        } finally { wood.stop(); }
        const both = scene({ oak_planks: 20, cobbled_deepslate: 20 });
        try {
            assert.equal(await nether_now.layBlock(both, new Vec3(1, 0, 0)), true);
            assert.deepEqual(both.laid, ['cobbled_deepslate']);
        } finally { both.stop(); }
    }
});

test('(r4) before a way that the pathfinder may bridge the logs are kept out of its bridges, and sawn while other blocks are few', async () => {
    const few = builder({ oak_log: 5, cobbled_deepslate: 10 });
    try {
        assert.equal(await nether_now.woodForWay(few), 4);
        assert.ok(few.reserved_blocks.get('oak_log') > Date.now() + 9 * 60000, 'what the pathfinder asks before it builds with a thing');
        assert.deepEqual([carried(few, 'oak_log'), carried(few, 'oak_planks')], [1, 16]);
    } finally { few.stop(); }
    const many = builder({ warped_stem: 5, netherrack: 64 });
    try {
        assert.equal(await nether_now.woodForWay(many), 0, 'with blocks enough the logs stay whole');
        assert.ok(many.reserved_blocks.get('warped_stem') > Date.now());
    } finally { many.stop(); }
});

test('(r4) a way to a forest is not begun with under 40 blocks where none can be taken: said once, and asked again it goes; a fortress has its own rule', async () => {
    const check = nether_now.leaveCheck;
    assert.deepEqual([nether_now.LEAVE_BLOCKS, nether_now.LEAVE_FILL, nether_now.LEAVE_LEAST], [64, 128, 40]);
    assert.equal(check({ what: 'warped_forest', blocks: 64 }), 'go');
    assert.equal(check({ what: 'warped_forest', blocks: 38 }), 'fill', 'rock is taken first');
    assert.equal(check({ what: 'warped_forest', blocks: 38, filled: true }), 'stop');
    assert.equal(check({ what: 'warped_forest', blocks: 45, filled: true }), 'go', '40 do for a beginning, and it fills up on the way');
    assert.equal(check({ what: 'warped_forest', blocks: 38, filled: true, told_ago: 60000 }), 'go', 'it was said a minute ago');
    assert.equal(check({ what: 'fortress', blocks: 3 }), 'go');
    // the search itself: 38 blocks, no rock in sight to take
    const bot = walker((x, y) => y < 0 ? 'soul_sand' : 'air', new Vec3(0, 0, 0), { cobbled_deepslate: 38, iron_pickaxe: 1, diamond_sword: 1, cooked_beef: 12 });
    bot.game = { dimension: 'the_nether' };
    bot.world = { getColumn: () => null };
    bot.registry.blocksByName = Object.fromEntries(['nether_bricks', 'nether_brick_fence', 'warped_nylium', 'warped_stem', 'spawner'].map((name, id) => [name, { id }]));
    bot.registry.foodsByName = { cooked_beef: {} };
    const stop = setTimeout(() => { bot.interrupt_code = true; }, 6000);
    try {
        assert.equal(await skills.findInNether(bot, 'warped_forest', 5), null);
        assert.match(bot.output, /Not setting out for a warped_forest with 38 blocks: .*Mend it with one command: collectBlocks, type "netherrack" \(or "blackstone", or "nether_bricks" where there is nothing else\), num 90, max_seconds 60, from solid ground\. Then this again\. Given again without them, it goes all the same\./, bot.output);
        bot.output = '';
        await skills.findInNether(bot, 'warped_forest', 2);
        assert.doesNotMatch(bot.output, /Not setting out/, bot.output);
    } finally { clearTimeout(stop); bot.stop(); }
});

test('(r4) the blocks for a way are taken from netherrack, and from blackstone where none is in sight', async () => {
    const src = readFileSync(new URL('../../src/agent/library/nether.js', import.meta.url), 'utf8');
    assert.match(src, /const rock = rockAbout\(bot\) \? 'netherrack' : rockAbout\(bot, 'blackstone'\) \? 'blackstone' : null;/);
});
