import { test } from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import minecraftData from 'minecraft-data';
import prismarineBlock from 'prismarine-block';
import { Physics, PlayerState } from 'prismarine-physics';
import prismarineRegistry from 'prismarine-registry';
import { tunnelTo } from '../../src/agent/library/closed.js';
import { searchBelow } from '../../src/agent/library/search.js';
import { freshPickaxe, gatherIron } from '../../src/agent/library/start.js';
import settings from '../../src/agent/settings.js';
import { DIAMOND_SPARE, diamondThatDigs, freshPickaxe as digFresh, pickUses, pickUsesSaid, pickaxesShort, USES_LOW } from '../../src/agent/library/digging.js';
import { blocksFor, fillerOf, reckonTunnel, planWay, cellsOfStep, surveyor, toolFor, digStairs, digTunnel, isOwnWall, rememberCell, toolsUsed, usesToDig, wantsStonePickaxe, walkTunnel } from '../../src/agent/library/digging.js';

const AROUND = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
const ROCK = { kind: 'solid', seconds: 0.6, falls: false, floor: true };
const OPEN = { kind: 'open' };
const LAVA = { kind: 'liquid', name: 'lava' };
const WATER = { kind: 'liquid', name: 'water' };
const GRAVEL = { kind: 'solid', seconds: 0.4, falls: true, floor: true };

const start = new Vec3(0, 0, 0);
const toHeight = (y) => ({ left: (cell) => Math.abs(cell.y - y) });
const toPoint = (x, y, z) => ({ left: (cell) => Math.max(Math.abs(cell.x - x) + Math.abs(cell.z - z), Math.abs(cell.y - y)) });
/** Rock with a room for the bot at the start, and what `special` says of the other cells. */
const world = (special = () => null) => (x, y, z) =>
    special(x, y, z) ?? (x === 0 && z === 0 && (y === 0 || y === 1) ? OPEN : ROCK);

/** Every cell the way opens and every floor it stands on. */
function carved(path) {
    const steps = path.map((to, i) => cellsOfStep(path[i - 1] ?? start, to));
    return { open: steps.flatMap(s => s.open), floors: steps.map(s => s.floor) };
}

function assertWalkable(path) {
    path.forEach((to, i) => {
        const from = path[i - 1] ?? start;
        assert.equal(Math.abs(to.x - from.x) + Math.abs(to.z - from.z), 1, `${from} to ${to} is not one block over`);
        assert.ok(Math.abs(to.y - from.y) <= 1, `${from} to ${to} is not one step`);
    });
    const { open, floors } = carved(path);
    for (const floor of floors) assert.ok(!open.some(p => p.equals(floor)), `the floor at ${floor} is dug away`);
}

test('stairs through plain rock go straight and one down at a time', async () => {
    const { path, complete } = await planWay(world(), start, toHeight(-60));
    assert.ok(complete);
    assert.equal(path.length, 60);
    assertWalkable(path);
    assert.ok(path.every(p => p.x === 0 || p.z === 0), 'it turned for nothing');
});

test('a side that is asked for is kept to', async () => {
    const { path } = await planWay(world(), start, { ...toHeight(-20), side: [0, -1] });
    assert.deepEqual([path.at(-1).x, path.at(-1).y, path.at(-1).z], [0, -20, -20]);
});

test('a way in a small space turns without cutting its own floors', async () => {
    // a column of rock three wide between bedrock
    const bedrock = { ...ROCK, seconds: Infinity };
    const look = world((x, y, z) => Math.abs(x) > 1 || Math.abs(z) > 1 ? bedrock : null);
    const { path, complete } = await planWay(look, start, toHeight(-20), { max_nodes: 16000 });
    assert.ok(complete);
    assertWalkable(path);
});

test('nothing is opened next to lava or water when there is a way round', async () => {
    for (const liquid of [LAVA, WATER]) {
        const pool = (x, y, z) => x >= 5 && x <= 12 && y <= -4 && y >= -8 && Math.abs(z) <= 3;
        const look = world((x, y, z) => pool(x, y, z) ? liquid : null);
        const { path, complete } = await planWay(look, start, toPoint(18, -6, 0), { fillers: true });
        assert.ok(complete);
        assertWalkable(path);
        for (const p of carved(path).open) for (const [dx, dy, dz] of AROUND)
            assert.ok(!pool(p.x + dx, p.y + dy, p.z + dz), `${p} touches the pool`);
    }
});

test('over lava that is to be spared no floor is put down when there is a way round', async () => {
    // a bay of it, one deep, in the straight way along a corridor
    const pool = (x, y, z) => x >= 3 && x <= 5 && y === -1 && Math.abs(z) <= 2;
    const over = async (spared) => {
        const look = world((x, y, z) => pool(x, y, z) ? { ...LAVA, spared } : (y === 0 || y === 1) && z === 0 && x >= 0 && x <= 9 ? OPEN : null);
        const { path, complete } = await planWay(look, start, toPoint(9, 0, 0), { fillers: true });
        assert.ok(complete);
        return carved(path).floors.filter(p => pool(p.x, p.y, p.z)).length;
    };
    assert.equal(await over(false), 3, 'as it was');
    assert.equal(await over(true), 0);
});

test('gravel is gone around, and never opened with water on top of it', async () => {
    const look = world((x, y) => x === 3 ? (y >= 2 && y < 6 ? GRAVEL : y >= 6 ? WATER : null) : null);
    const { path, complete } = await planWay(look, start, toPoint(6, 0, 0), { fillers: true });
    assert.ok(complete);
    assert.ok(!carved(path).open.some(p => p.x === 3 && p.y === 1), 'it opened the cell under the gravel');
});

test('a wall of water with no way round is gone through only with blocks to close it off', async () => {
    const look = world((x) => x === 4 ? WATER : null);
    assert.equal((await planWay(look, start, toPoint(8, 0, 0), { fillers: true })).complete, true);
    assert.equal((await planWay(look, start, toPoint(8, 0, 0), { fillers: false })).complete, false);
});

test('stairs that are there are walked back up, not dug again', async () => {
    const stairs = new Set();
    let cell = start;
    for (let i = 0; i < 15; i++) {
        const up = cell.offset(0, 1, -1);
        for (const p of cellsOfStep(cell, up).open) stairs.add(`${p}`);
        cell = up;
    }
    const look = world((x, y, z) => stairs.has(`${new Vec3(x, y, z)}`) ? OPEN : null);
    const { path } = await planWay(look, start, toHeight(15));
    assert.ok(carved(path).open.every(p => look(p.x, p.y, p.z).kind === 'open'), 'it dug beside its own stairs');
});

test('a sealed tunnel stays in the rock, and crosses the open only with blocks to close it', async () => {
    const hall = (x, y, z) => x >= 3 && x <= 9 && y >= 0 && y <= 5 && z >= -4;
    const beside = await planWay(world((x, y, z) => hall(x, y, z) ? OPEN : null), start, toPoint(12, 0, 0), { sealed: true, fillers: true });
    assert.ok(beside.complete);
    assert.ok(beside.path.every(p => !hall(p.x, p.y, p.z)), 'it went through the hall');

    const gorge = world((x, y) => x >= 3 && x <= 6 ? (y < -20 ? LAVA : OPEN) : null);
    assert.equal((await planWay(gorge, start, toPoint(10, 0, 0), { sealed: true, fillers: true })).complete, true);
    const without = await planWay(gorge, start, toPoint(10, 0, 0), { sealed: true, fillers: false });
    assert.equal(without.complete, false);
    assert.ok(without.path.every(p => p.x < 3), 'it went out over the lava without blocks');
});

test('a cell that is closed after failing is gone around', async () => {
    const { path, complete } = await planWay(world(), start, toPoint(6, 0, 0), { closed: new Set(['2,0,0']) });
    assert.ok(complete);
    assert.ok(!path.some(p => p.x === 2 && p.y === 0 && p.z === 0));
});

const STONE = { name: 'stone', material: 'mineable/pickaxe', harvestTools: { 1: true, 2: true, 3: true }, diggable: true, hardness: 1.5,
    type: 1, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], getProperties: () => ({}),
    digTime: (type) => ({ 1: 600, 2: 400, 3: 300 })[type] ?? 7500 };
const DIRT = { name: 'dirt', material: 'mineable/shovel', type: 2, digTime: () => 750 };
const pick = (name, type, max, used) => ({ name: `${name}_pickaxe`, type, maxDurability: max, durabilityUsed: used, count: 1 });
const holding = (...items) => ({ inventory: { items: () => items } });

test('stone pickaxes go before the only iron one, whose last uses are kept', () => {
    const stone = pick('stone', 1, 131, 0), iron = pick('iron', 2, 250, 0), diamond = pick('diamond', 3, 1561, 0);
    assert.equal(toolFor(holding(iron, stone), STONE).item, stone);
    assert.equal(toolFor(holding(iron), STONE).item, iron);
    assert.equal(toolFor(Object.assign(holding(iron, stone), { iron_to_spare: true }), STONE).item, iron, 'where it has nothing to do later');
    assert.equal(toolFor(Object.assign(holding(pick('iron', 2, 250, 225), stone), { iron_to_spare: true }), STONE).item, stone, 'but for its last uses');
    assert.equal(toolFor(holding(pick('iron', 2, 250, 225)), STONE), null);
    const gem = { ...STONE, name: 'deepslate_diamond_ore', harvestTools: { 2: true, 3: true } }, last = pick('iron', 2, 250, 225);
    assert.equal(toolFor(holding(last, stone), gem).item, last, 'that is what they are kept for');
    assert.equal(toolFor(holding(pick('iron', 2, 250, 247), stone), gem), null, 'and not until it breaks');
    assert.equal(toolFor(holding(stone, iron, diamond), STONE).item, diamond);
    assert.equal(toolFor(holding(), STONE), null);
    // two iron ones dig the whole stairs, down to the last uses of one that are kept for ores
    const two = [pick('iron', 2, 250, 170), pick('iron', 2, 250, 150)], wood = pick('wooden', 0, 59, 0);
    assert.equal(toolFor(holding(stone, wood, ...two), STONE).item.name, 'iron_pickaxe', '180 uses left in both');
    two[0].durabilityUsed = 249; two[1].durabilityUsed = 219;
    assert.equal(toolFor(holding(stone, wood, ...two), STONE).item.name, 'iron_pickaxe');
    two[1].durabilityUsed = 221;
    assert.equal(toolFor(holding(stone, wood, ...two), STONE).item, stone);
    // no pickaxe is worn on dirt
    assert.equal(toolFor(holding(iron), DIRT).item, null);
});

test('the survey tells liquids, floors and what can not be dug apart', () => {
    const block = (name, more = {}) => ({ ...STONE, name, ...more });
    const cells = {
        0: block('stone'), 1: block('lava', { boundingBox: 'empty' }), 2: block('air', { boundingBox: 'empty' }),
        3: block('bedrock', { hardness: -1, diggable: false, type: 3 }), 4: block('gravel', { type: 4 }),
        5: block('stone_slab', { type: 5, shapes: [[0, 0, 0, 1, 0.5, 1]] }), 6: block('chest', { type: 6 }),
    };
    const look = surveyor({ ...holding(pick('stone', 1, 131, 0)), blockAt: (p) => cells[p.x] ?? null });
    assert.deepEqual([0, 1, 2, 3, 7].map(x => look(x, 0, 0).kind), ['solid', 'liquid', 'open', 'solid', 'unknown']);
    assert.equal(look(0, 0, 0).seconds, 0.6);
    assert.equal(look(3, 0, 0).seconds, Infinity);
    assert.equal(look(6, 0, 0).seconds, Infinity);
    assert.equal(look(4, 0, 0).falls, true);
    assert.equal(look(5, 0, 0).floor, false);
});

test('snow is dug by hand, and what needs a pickaxe is not, with the real blocks', () => {
    const data = minecraftData('1.21.6');
    const Block = prismarineBlock('1.21.6');
    const real = (name) => Block.fromStateId(data.blocksByName[name].defaultState, 0);
    const look = (name) => surveyor({ ...holding(pick('stone', data.itemsByName.stone_pickaxe.id, 131, 0)), blockAt: () => real(name) })(0, 0, 0);
    assert.ok(look('snow_block').seconds < 2, `snow takes ${look('snow_block').seconds} s`);
    assert.ok(look('deepslate').seconds < 2);
    for (const name of ['gold_ore', 'obsidian', 'bedrock']) assert.equal(look(name).seconds, Infinity, name);
});

// ---- the digging itself, with a body that moves a little at a time in a world of names ----
/* eslint-disable require-await */

const SOLID = new Set(['stone', 'gravel', 'cobblestone', 'bedrock', 'pointed_dripstone', 'oak_leaves']);
const NUMBERS = { air: 0, stone: 1, gravel: 4, cobblestone: 5, bedrock: 3, torch: 8, lava: 6, water: 7, pointed_dripstone: 9, oak_leaves: 10 };

/**
 * A bot in a world given by a function to block names. `refuse` says where the server lets no block be put. With
 * `loose`, gravel with nothing under it hangs until a block beside it changes, and then comes down as in the game.
 */
function simulate(nameAt, items, { refuse = () => false, loose = false } = {}) {
    const changed = new Map(), controls = {};
    const name = (p) => changed.get(`${p.x},${p.y},${p.z}`) ?? nameAt(p.x, p.y, p.z);
    const set = (p, to) => changed.set(`${p.x},${p.y},${p.z}`, to);
    const settle = (p) => {
        if (!loose) return;
        for (const [dx, dy, dz] of [...AROUND, [0, 0, 0]]) {
            const q = p.offset(dx, dy, dz);
            const hangs = () => name(q) === 'gravel' && !SOLID.has(name(q.offset(0, -1, 0)));
            if (hangs()) setTimeout(() => {
                if (!hangs()) return;
                set(q, 'air');
                settle(q);
                let to = q;
                while (to.y > q.y - 40 && !SOLID.has(name(to.offset(0, -1, 0)))) to = to.offset(0, -1, 0);
                setTimeout(() => {
                    while (SOLID.has(name(to))) to = to.offset(0, 1, 0);
                    set(to, 'gravel');
                }, 150 + 100 * (q.y - to.y));
            }, 100);
        }
    };
    const bot = {
        output: '', interrupt_code: false, health: 20, game: { dimension: 'overworld' }, targetDigBlock: null, refused: 0,
        entity: { position: new Vec3(0.5, 0, 0.5), onGround: true, isInWater: false, effects: {} },
        inventory: { items: () => items.filter(i => i.count > 0) },
        heldItem: null, name, set,
        equip: async (item) => { bot.heldItem = item; },
        stopDigging: () => {},
        blockAt: (at) => {
            const position = at.floored(), is = name(position);
            return { ...STONE, name: is, type: NUMBERS[is], position, light: 0, boundingBox: SOLID.has(is) ? 'block' : 'empty',
                diggable: is !== 'bedrock', hardness: is === 'bedrock' ? -1 : 1.5 };
        },
        digTime: () => 1,
        dig: async (block) => {
            set(block.position, 'air');
            if (bot.heldItem?.durabilityUsed !== undefined) bot.heldItem.durabilityUsed++;
            settle(block.position);
            for (let p = block.position; !loose && name(p.offset(0, 1, 0)) === 'gravel'; p = p.offset(0, 1, 0)) {
                set(p, 'gravel');
                set(p.offset(0, 1, 0), 'air');
            }
        },
        _placeBlockWithOptions: async (against, face) => {
            const p = against.position.plus(face);
            if (refuse(p)) { bot.refused++; throw new Error('refused'); }
            set(p, bot.heldItem.name);
            settle(p);
            bot.heldItem.count--;
        },
        lookAt: async (point) => {
            // the step is taken here: the controls are set just after, and off only when it has arrived
            const pos = bot.entity.position, cell = new Vec3(point.x, pos.y, point.z).floored();
            for (const y of [pos.y, pos.y - 1, pos.y + 1]) {
                const feet = new Vec3(cell.x, y, cell.z);
                if (SOLID.has(name(feet)) || SOLID.has(name(feet.offset(0, 1, 0))) || !SOLID.has(name(feet.offset(0, -1, 0)))) continue;
                bot.entity.position = new Vec3(point.x, y, point.z);
                return;
            }
        },
        setControlState: (control, on) => { controls[control] = on; },
        clearControlStates: () => {},
    };
    return bot;
}
const kit = () => [pick('stone', 1, 131, 0), { name: 'cobblestone', type: 9, count: 200 }];
const inRoom = (x, y, z) => x === 0 && z === 0 && (y === 0 || y === 1);

test('digStairs digs down and reports it, and walks its stairs back up', async () => {
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'stone', kit());
    assert.equal(await digStairs(bot, -10), true, bot.output);
    assert.equal(bot.entity.position.y, -10);
    assert.match(bot.output, /10 steps .*Got all the way there.*Dug 30 blocks/);
    bot.output = '';
    assert.equal(await digStairs(bot, 0), true, bot.output);
    assert.match(bot.output, /Dug 0 blocks/);
});

test('a gap where no floor can be put is tried twice and then gone around', async () => {
    const bot = simulate((x, y, z) => x >= 3 && x <= 5 ? 'air' : inRoom(x, y, z) ? 'air' : 'stone', kit(),
        { refuse: (p) => p.x === 3 && p.y === -1 && p.z === 0 });
    assert.equal(await digTunnel(bot, 8, 0, 0, false), true, bot.output);
    assert.match(bot.output, /Went around \(3, 0, 0\): no floor could be placed/);
    assert.ok(bot.refused <= 6, `${bot.refused} tries at the same gap`);
});

test('a sealed tunnel over lava is closed on every side', async () => {
    const bot = simulate((x, y, z) => x >= 3 && x <= 6 ? (y < -3 ? 'lava' : 'air') : inRoom(x, y, z) ? 'air' : 'stone', kit());
    assert.equal(await digTunnel(bot, 9, 0, 0, true), true, bot.output);
    const seen = new Set(['9,0,0']), cells = [new Vec3(9, 0, 0)];
    for (let i = 0; i < cells.length && cells.length < 200; i++) for (const [dx, dy, dz] of AROUND) {
        const next = cells[i].offset(dx, dy, dz);
        if (seen.has(`${next.x},${next.y},${next.z}`) || SOLID.has(bot.name(next))) continue;
        seen.add(`${next.x},${next.y},${next.z}`);
        cells.push(next);
    }
    assert.ok(cells.length < 40, 'the tunnel is open to the outside');
    assert.ok(seen.has('0,0,0'), 'the way back is closed');
});

test('a sealed tunnel begins in a portal: its other half takes no block, and needs none', async () => {
    const portal = (x, y, z) => z === 0 && x >= 0 && x <= 1 && y >= 0 && y <= 2;
    const frame = (x, y, z) => z === 0 && x >= -1 && x <= 2 && y >= -1 && y <= 3 && !portal(x, y, z);
    const bot = simulate((x, y, z) => portal(x, y, z) ? 'nether_portal' : frame(x, y, z) ? 'bedrock' : y < 0 ? 'stone' : 'air', kit(), { refuse: (p) => portal(p.x, p.y, p.z) });
    bot.game.dimension = 'the_nether';
    assert.equal(await digTunnel(bot, 7, 0, 3, true), true, bot.output);
    assert.doesNotMatch(bot.output, /OPEN, NOT SAFE/);
    assert.equal(bot.refused, 0, 'no block is tried in the portal');
    // but it is no wall: what walks into the other half would be in the tunnel
    assert.match(bot.output, /with a wall behind you as well: the tunnel you came by is open at [^.]*a portal/);
    const beside = simulate((x, y, z) => portal(x, y, z) ? 'nether_portal' : frame(x, y, z) ? 'bedrock' : y < 0 ? 'stone' : 'air', kit(), { refuse: (p) => portal(p.x, p.y, p.z) });
    beside.game.dimension = 'the_nether';
    assert.equal(await digTunnel(beside, 0, 0, 1, true), false);
    assert.match(beside.output, /OPEN, NOT SAFE.*to the portal beside you/);
});

test('out of a portal that stands in the open: a roof is built against the frame, not against the portal', async () => {
    // in the plane x 0, two wide and three high, open air on both sides
    const portal = (x, y, z) => x === 0 && z >= 0 && z <= 1 && y >= 0 && y <= 2;
    const frame = (x, y, z) => x === 0 && z >= -1 && z <= 2 && y >= -1 && y <= 3 && !portal(x, y, z);
    for (const [z, to] of [[0, 12], [1, 12], [1, -12]]) {
        const bot = simulate((x, y, z) => portal(x, y, z) ? 'nether_portal' : frame(x, y, z) ? 'bedrock' : y < 0 ? 'stone' : 'air', kit(), { refuse: (p) => portal(p.x, p.y, p.z) });
        bot.entity.position = new Vec3(0.5, 0, z + 0.5);
        bot.game.dimension = 'the_nether';
        assert.equal(await digTunnel(bot, to, 0, z, true), true, bot.output);
        assert.equal(bot.refused, 0, 'a block was tried in the portal');
        assert.doesNotMatch(bot.output, /Went around/);
    }
});

test('a tunnel and stairs end when the bot comes into another world, and nothing is dug there', async () => {
    for (const run of [(bot) => digTunnel(bot, 20, 0, 0, true), (bot) => digStairs(bot, -20, 'east')]) {
        const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'stone', kit());
        bot.game = { ...bot.game, dimension: 'the_nether' };
        const { dig } = bot;
        let after = 0;
        bot.dig = async (block) => { if (bot.game.dimension === 'overworld') after++; await dig(block); if (block.position.x === 5) bot.game.dimension = 'overworld'; };
        assert.equal(await run(bot), false);
        assert.match(bot.output, /into another world, overworld.*Nothing is closed around you here/);
        assert.doesNotMatch(bot.output, /Closed around you|OPEN, NOT SAFE/);
        assert.ok(after <= 2, `${after} blocks dug in the other world`); // the step that is on is ended
    }
});

test('a big magma cube reaches into a side of the tunnel: it is seen for as big as it is, hit until it is gone, and the side is closed', async () => {
    const cave = (x, y, z) => inRoom(x, y, z) || (x === 5 && y >= 0 && y <= 3 && z >= 1 && z <= 5) ? 'air' : 'stone';
    // the middle of it is well off the cell, as the smallest of its kind it would not touch it
    const cube = { id: 7, name: 'magma_cube', type: 'hostile', position: new Vec3(5.5, 0, 2.6), width: 0.52, height: 0.52, metadata: { 16: 4 } };
    let blows = 0;
    const bot = simulate(cave, kit(), { refuse: (p) => blows < 3 && p.x === 5 && p.z === 1 && p.y < 2 });
    bot.entities = { 7: cube };
    bot.attack = (mob) => { assert.equal(mob, cube); if (++blows === 3) delete bot.entities[7]; };
    assert.equal(await digTunnel(bot, 9, 0, 0, true), true, bot.output);
    assert.equal(blows, 3);
    assert.doesNotMatch(bot.output, /Went around|OPEN/);
});

test('a block that is refused once with nobody there is tried again, and a calm mob in the way is not hit', async () => {
    const cave = (x, y, z) => inRoom(x, y, z) || (x === 5 && y >= 0 && y <= 1 && z >= 1 && z <= 5) ? 'air' : 'stone';
    let times = 0;
    const once = simulate(cave, kit(), { refuse: (p) => p.x === 5 && p.y === 1 && p.z === 1 && times++ < 3 });
    assert.equal(await digTunnel(once, 9, 0, 0, true), true, once.output);
    assert.doesNotMatch(once.output, /Went around/);
    const calm = simulate(cave, kit(), { refuse: (p) => !!calm.entities[8] && p.x === 5 && p.z === 1 });
    calm.entities = { 8: { id: 8, name: 'zombified_piglin', type: 'hostile', position: new Vec3(5.5, 0, 1.5), width: 0.6, height: 1.95 } };
    calm.attack = () => assert.fail('it was hit');
    setTimeout(() => { delete calm.entities[8]; }, 700); // it walks on
    assert.equal(await digTunnel(calm, 9, 0, 0, true), true, calm.output);
});

test('a floor that is refused is tried again as well, and one that stays refused is named with its reason', async () => {
    const chasm = (x, y, z) => inRoom(x, y, z) || (x >= 4 && x <= 6 && Math.abs(y) < 20) ? 'air' : 'stone';
    let times = 0;
    const once = simulate(chasm, kit(), { refuse: (p) => p.x === 4 && p.y === -1 && p.z === 0 && times++ < 3 });
    assert.equal(await digTunnel(once, 9, 0, 0, true), true, once.output);
    assert.ok(times > 3, `${times} tries`);
    assert.doesNotMatch(once.output, /Went around/);
    const never = simulate(chasm, kit(), { refuse: (p) => p.x === 4 });
    await digTunnel(never, 9, 0, 0, true, 3);
    assert.match(never.output, /no floor could be placed at \([^)]*\) \(the block was not taken: refused\)/);
});

test('no more blocks are placed at once than a Paper server takes', async () => {
    let since = -Infinity, more = 0, dropped = 0; // as in its checkLimit
    const limit = () => {
        const now = Date.now();
        if (now - since < 300 && more++ >= 8) return !!++dropped;
        if (now - since >= 300) { since = now; more = 0; }
        return false;
    };
    const open = (x, y, z) => inRoom(x, y, z) || x >= 2 ? 'air' : 'stone';
    const bot = simulate(open, [pick('stone', 1, 131, 0), { name: 'cobblestone', type: 9, count: 640 }], { refuse: limit });
    assert.equal(await digTunnel(bot, 14, 8, 0, true), true, bot.output);
    assert.ok(bot.output.match(/placed (\d+)/)[1] > 70, bot.output);
    assert.equal(dropped, 0);
});

test('a sealed tunnel that runs out of blocks stops while it can still close itself in', async () => {
    const few = [pick('stone', 1, 131, 0), { name: 'cobblestone', type: 9, count: 40 }];
    const bot = simulate((x, y, z) => x >= 3 ? (y < -30 ? 'lava' : 'air') : inRoom(x, y, z) ? 'air' : 'stone', few);
    // (r4) first it says so, and digs nothing; given again it goes as far as they last
    assert.equal(await digTunnel(bot, 30, 0, 0, true), false);
    assert.match(bot.output, /do not last, so nothing was dug.* 30 steps to there takes about \d+ blocks.*You carry 40 .*Bring \d+ more, .*0 blocks, placed 0/);
    const [, placed] = bot.output.match(/takes about (\d+) blocks/), [, more] = bot.output.match(/Bring (\d+) more/);
    assert.ok(placed >= 150 && placed <= 190 && more >= 120 && more <= 165, bot.output); // six a step over the open
    assert.equal(bot.entity.position.floored().x, 0);
    bot.output = '';
    assert.equal(await digTunnel(bot, 30, 0, 0, true), false);
    assert.match(bot.output, /blocks like cobblestone to close gaps with, bring more.*Closed around you/);
    const feet = bot.entity.position.floored();
    assert.ok(feet.x >= 3, `it did not go out at all: ${bot.output}`);
    assert.ok(SOLID.has(bot.name(feet.offset(1, 0, 0))) && SOLID.has(bot.name(feet.offset(1, 1, 0))), 'the front is open');
});

test('the blocks for a tunnel are reckoned without digging, also when a part of the way is not loaded', async () => {
    const cave = (x, y, z) => x >= 3 && x < 12 ? 'air' : inRoom(x, y, z) ? 'air' : 'stone';
    const bot = simulate(cave, [pick('stone', 1, 131, 0), { name: 'cobblestone', type: 9, count: 30 }]);
    const all = await reckonTunnel(bot, 20, 0, 0);
    assert.equal(all.whole, true);
    assert.equal(all.unseen, 0);
    assert.ok(all.missing > 0 && all.placed >= 40 && all.lasts < 12, JSON.stringify(all));
    assert.equal((await reckonTunnel(bot, 20, 0, 0, 200)).missing, 0);
    // blocks that go into some cells only, as leaves do
    const way = Array.from({ length: 20 }, (_, i) => new Vec3(i + 1, 0, 0)), missing = (other) => blocksFor(surveyor(bot), new Vec3(0, 0, 0), way, 30, other).missing;
    assert.equal(missing({ count: 200, fits: () => true }), 0);
    assert.equal(missing({ count: 200, fits: () => false }), missing(null));
    assert.equal(missing({ count: 10, fits: () => true }), missing(null) - 10);
    const { blockAt } = bot;
    bot.blockAt = (p) => p.x > 15 ? null : blockAt(p);
    const part = await reckonTunnel(bot, 40, 0, 0);
    assert.equal(part.whole, false);
    assert.ok(part.unseen >= 25 && part.unseen <= 27, JSON.stringify(part));
    assert.equal(bot.entity.position.floored().x, 0);
});

test('with no table and sticks it says what a stone pickaxe takes, and not that making one failed', async () => {
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'stone', [pick('diamond', 3, 1561, 0), { name: 'cobblestone', type: 9, count: 64 }]);
    bot.game = { ...bot.game, dimension: 'the_nether' };
    bot.makeStonePickaxe = async () => false;
    assert.equal(await digTunnel(bot, 40, 0, 0, true), true, bot.output);
    assert.match(bot.output, /No stone pickaxe was made on the way.*crafting table, sticks/);
    assert.doesNotMatch(bot.output, /failed \d/);
});

test('(r4, 29 Dec) a diamond pickaxe digs to its end although an iron one has more left; its last 15 are kept only with the portal carried as obsidian', () => {
    const block = { name: 'basalt', type: 1, material: 'mineable/pickaxe', harvestTools: { 1: true, 2: true, 3: true }, digTime: (type) => ({ 1: 500, 2: 350, 3: 250 })[type] ?? 6000 };
    const bot = (items) => ({ inventory: { items: () => items }, entity: { effects: {} } });
    assert.equal(toolFor(bot([pick('diamond', 3, 1561, 1561 - 29), pick('iron', 2, 250, 0), pick('iron', 2, 250, 0)]), block).item.name, 'diamond_pickaxe');
    assert.equal(toolFor(bot([pick('diamond', 3, 1561, 1561 - 15), pick('iron', 2, 250, 0), { name: 'obsidian', type: 50, count: 10 }]), block).item.name, 'iron_pickaxe');
    assert.equal(toolFor(bot([pick('diamond', 3, 1561, 1561 - 3), pick('iron', 2, 250, 0)]), block).item.name, 'iron_pickaxe', 'the three that no pickaxe gives');
    assert.equal(toolFor(bot([pick('diamond', 3, 1561, 1000), pick('iron', 2, 250, 0)]), block).item.name, 'diamond_pickaxe');
});

test('a tunnel that its blocks last for, a short one and one with an enemy near are begun without a question', async () => {
    const cave = (x, y, z) => x >= 3 && x < 12 ? 'air' : inRoom(x, y, z) ? 'air' : 'stone';
    const kit_of = (count) => [pick('stone', 1, 131, 0), { name: 'cobblestone', type: 9, count }];
    const enough = simulate(cave, kit_of(100));
    assert.equal(await digTunnel(enough, 20, 0, 0, true), true, enough.output);
    const part = simulate(cave, kit_of(30));
    await digTunnel(part, 20, 0, 0, true, 30);
    assert.doesNotMatch(part.output, /do not last/);
    const hunted = simulate(cave, kit_of(30));
    hunted.entities = { 5: { id: 5, name: 'zombie', type: 'hostile', position: new Vec3(0.5, 0, 3.5), width: 0.6, height: 1.95 } };
    await digTunnel(hunted, 20, 0, 0, true);
    assert.doesNotMatch(hunted.output, /do not last/);
});

test('a sealed tunnel goes through rock beside a cavern and not through it', async () => {
    // an open hall on the straight way, rock from z 4 on
    const bot = simulate((x, y, z) => x >= 4 && x <= 26 && z < 4 && z > -40 && y > -30 && y < 30 ? 'air' : inRoom(x, y, z) ? 'air' : 'stone', [pick('diamond', 3, 1561, 0), { name: 'cobblestone', type: 9, count: 400 }]);
    assert.equal(await digTunnel(bot, 30, 0, 0, true), true, bot.output);
    const placed = Number(bot.output.match(/placed (\d+)/)[1]);
    assert.ok(placed < 30, `placed ${placed}: ${bot.output}`); // 130 straight through it
});

test('gravel that comes down is dug until it stops', async () => {
    const bedrock = (y, z) => y < -1 || y > 6 || z !== 0;
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : bedrock(y, z) ? 'bedrock' : x === 3 && y >= 1 ? 'gravel' : 'stone', kit());
    assert.equal(await digTunnel(bot, 6, 0, 0, false), true, bot.output);
});

test('torches go up behind it', async () => {
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'stone', [...kit(), { name: 'torch', type: 8, count: 5 }]);
    assert.equal(await digTunnel(bot, 20, 0, 0, false), true, bot.output);
    assert.match(bot.output, / 2 torches/);
    assert.equal(bot.name(new Vec3(7, 0, 0)), 'torch');
});

test('a height or a point that is no number, or a side that is none, is refused', async () => {
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'stone', kit());
    assert.equal(await digStairs(bot, undefined), false);
    assert.match(bot.output, /needs the height/);
    assert.equal(await digTunnel(bot, 4, NaN, 0), false);
    assert.match(bot.output, /needs the point/);
    assert.equal(await digStairs(bot, -4, 'constructor'), false);
    assert.match(bot.output, /Unknown direction "constructor"/);
    assert.equal(await digStairs(bot, -4, 'East', null), true, bot.output);
    assert.equal(bot.entity.position.floored().x, 4);
});

test('a bot that is falling into lava gets out at once, not after the wait for the ground', async () => {
    const bot = simulate((x, y) => y < 0 ? 'stone' : 'lava', kit());
    const begin = Date.now();
    let jumped = null;
    Object.assign(bot.entity, { onGround: false, isInLava: false });
    bot.pathfinder = { stop: () => {}, setGoal: () => {} };
    bot.blockAt = ((blockAt) => (at) => ({ ...blockAt(at), ...(bot.entity.isInLava || !blockAt(at).name.includes('lava') ? {} : { name: 'air' }) }))(bot.blockAt);
    setTimeout(() => { bot.entity.isInLava = true; }, 150);
    bot.setControlState = (control, on) => {
        if (control !== 'jump' || !on || jumped !== null) return;
        jumped = Date.now() - begin;
        bot.interrupt_code = true;
    };
    await digStairs(bot, -10);
    assert.ok(jumped !== null && jumped < 1000, `it swam up after ${jumped} ms`);
});

test('lava that touches it from the next cell counts as being in lava', async () => {
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'stone', kit());
    bot.entity.isInLava = true;
    let swam = false;
    bot.pathfinder = { stop: () => {}, setGoal: () => {} };
    bot.setControlState = (control, on) => {
        if (control === 'jump' && on) { swam = true; bot.entity.isInLava = false; }
    };
    assert.equal(await digStairs(bot, -10), false);
    assert.ok(swam, 'it did not try to get out');
    assert.match(bot.output, /Stopped: in lava/);
});

test('it stops and says so with a worn pickaxe, no way on, or no time', async () => {
    const rock = (x, y, z) => inRoom(x, y, z) ? 'air' : 'stone';
    const worn = simulate(rock, [pick('iron', 2, 250, 214)]);
    assert.equal(await digStairs(worn, -20), false);
    assert.match(worn.output, /no pickaxe with uses to spare for stone.*Uses left: iron_pickaxe 30/);
    const shut = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'bedrock', kit());
    assert.equal(await digStairs(shut, -20), false);
    assert.match(shut.output, /no safe way on/);
    const late = simulate(rock, kit());
    assert.equal(await digStairs(late, -20, null, 0), false);
    assert.match(late.output, /0 seconds are over.*Call it again to go on/);
});

/** The same bot, but moved by the game's physics, 20 ticks a second, instead of being put where it looks. */
function withPhysics(bot, controls) {
    const data = minecraftData('1.21.6');
    const Block = prismarineBlock('1.21.6');
    const blocks = new Map();
    const world = { getBlock: (at) => {
        const p = at.floored(), is = bot.name(p);
        if (!blocks.has(is)) blocks.set(is, Block.fromStateId(data.blocksByName[is].defaultState, 0));
        const block = Object.create(blocks.get(is));
        block.position = p;
        return block;
    } };
    const engine = Physics(data, world);
    Object.assign(bot, { version: '1.21.6', jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0 });
    bot.inventory.slots = [];
    Object.assign(bot.entity, { velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, isInLava: false, isInWeb: false, elytraFlying: false,
        isCollidedHorizontally: false, isCollidedVertically: false, attributes: {} });
    bot.lookAt = async (point) => {
        const to = point.minus(bot.entity.position);
        bot.entity.yaw = Math.atan2(-to.x, -to.z);
    };
    bot.setControlState = (control, on) => { controls[control] = on; };
    bot.lowest = Infinity;
    const timer = setInterval(() => {
        engine.simulatePlayer(new PlayerState(bot, controls), world).apply(bot);
        bot.lowest = Math.min(bot.lowest, bot.entity.position.y);
    }, 50);
    return () => clearInterval(timer);
}
const still = () => ({ forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false });

test('a body that moves as in the game gets down the stairs and up again without a failed step', async () => {
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'stone', kit());
    const stop = withPhysics(bot, still());
    try {
        assert.equal(await digStairs(bot, -8), true, bot.output);
        assert.equal(await digStairs(bot, 0), true, bot.output);
        assert.equal((bot.output.match(/8 steps/g) ?? []).length, 2, bot.output);
        assert.doesNotMatch(bot.output, /Went around/);
    } finally { stop(); }
});

test('a body that moves as in the game does not fall off a floor it puts over a gap', async () => {
    const bot = simulate((x, y, z) => x >= 3 && x <= 6 ? (y < -20 ? 'stone' : 'air') : inRoom(x, y, z) ? 'air' : 'stone', kit());
    const stop = withPhysics(bot, still());
    try {
        assert.equal(await digTunnel(bot, 9, 0, 0, false), true, bot.output);
        assert.ok(bot.lowest > -0.1, `it was as low as ${bot.lowest}`);
    } finally { stop(); }
});

test('a floor of gravel that hangs over a drop is replaced before it is stood on', async () => {
    // a slope between bedrock, one gravel thick under every step down, and lava far below
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : z !== 0 ? 'bedrock' : x < 1 || x > 6 || y >= -x ? 'stone'
        : y === -x - 1 ? 'gravel' : y < -30 ? 'lava' : 'air', kit(), { loose: true });
    bot.pathfinder = { stop: () => {}, setGoal: () => {} };
    const stop = withPhysics(bot, still());
    try {
        assert.equal(await digTunnel(bot, 7, -7, 0, false, 40), true, bot.output);
        assert.ok(bot.lowest > -7.1, `it was as low as ${bot.lowest}`);
    } finally { stop(); }
});

test('gravel that comes down on it and in front of it while it walks is dug out at once', async () => {
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'stone', kit());
    const stop = withPhysics(bot, still());
    const control = bot.setControlState;
    let buried = false, smothered = 0;
    bot.setControlState = (name, on) => {
        control(name, on);
        if (buried || name !== 'forward' || !on) return;
        buried = true;
        for (const x of [0, 1]) for (const y of [0, 1]) bot.set(new Vec3(x, y, 0), 'gravel');
    };
    const look = setInterval(() => { if (bot.name(bot.entity.position.offset(0, 1.62, 0).floored()) === 'gravel') smothered += 20; }, 20);
    try {
        assert.equal(await digTunnel(bot, 4, 0, 0, false, 20), true, bot.output);
        assert.ok(buried && smothered < 1000, `its head was in gravel for ${smothered} ms`);
    } finally { stop(); clearInterval(look); }
});

// ---- (r4) run 3, death 2: digTunnel said true with an open side, toward some endermen ----

/** Every cell that can be got to from where the bot stands without going through a block, up to 300. */
function reachable(bot) {
    const first = bot.entity.position.floored(), seen = new Set([`${first}`]), cells = [first];
    for (let i = 0; i < cells.length && cells.length < 300; i++) for (const [dx, dy, dz] of AROUND) {
        const next = cells[i].offset(dx, dy, dz);
        if (seen.has(`${next}`) || SOLID.has(bot.name(next))) continue;
        seen.add(`${next}`);
        cells.push(next);
    }
    return cells;
}
const mobAt = (id, name, x, y, z) => ({ id, name, type: 'hostile', position: new Vec3(x, y, z), width: 0.6, height: name === 'enderman' ? 2.9 : 1.95, metadata: [] });
/** Rock up to x 5, and past it a cavern with a floor. */
const cavern = (x, y, z) => inRoom(x, y, z) || (x >= 6 && y >= 0 && y < 6) ? 'air' : 'stone';

test('a sealed tunnel whose last cell can not be closed is not done: it steps back and closes the tunnel there', async () => {
    const bot = simulate(cavern, kit(), { refuse: (p) => p.x === 7 && p.y <= 1 && p.z === 0 });
    assert.equal(await digTunnel(bot, 6, 0, 0, true), false, bot.output);
    assert.doesNotMatch(bot.output, /OPEN, NOT SAFE|Got all the way/);
    assert.match(bot.output, /one step back and closed the tunnel in front of you.*/);
    assert.equal(bot.entity.position.floored().x, 5);
    assert.ok(reachable(bot).length < 30, 'the tunnel is open to the cavern');
});

test('a sealed tunnel that can not be closed at all says so first, with the sides, and gives false', async () => {
    let shut = false;
    const bot = simulate(cavern, kit(), { refuse: (p) => p.x >= 6 && (shut ||= p.x === 7) });
    assert.equal(await digTunnel(bot, 6, 0, 0, true), false, bot.output);
    assert.match(bot.output, /^OPEN, NOT SAFE: the sealed tunnel is not closed east \(\d+, \d+, 0\)/);
});

test('an enemy in the gap is hit until the block goes in, and a calm one is never hit', async () => {
    for (const [name, hits_wanted] of [['zombie', 3], ['enderman', 0]]) {
        let hits = 0;
        const mob = mobAt(name === 'zombie' ? 901 : 902, name, 7.4, 0, 0.5);
        // it comes when the bot is on its way into the last cell
        const bot = simulate(cavern, [...kit(), { name: 'iron_sword', type: 20, count: 1 }], { refuse: (p) => p.x === 7 && p.y <= 1 && p.z === 0 && !!bot.entities[mob.id] });
        bot.entities = {};
        bot.attack = (e) => { assert.equal(e, mob); if (++hits === 3) delete bot.entities[mob.id]; };
        const dig = bot.dig;
        bot.dig = async (block) => { await dig(block); if (block.position.x === 5) setTimeout(() => { bot.entities[mob.id] = mob; }, 60); };
        const look = bot.lookAt;
        bot.lookAt = async (point) => { if (point.x % 1 === 0.5) await look(point); if (bot.entity.position.x > 6) bot.entities[mob.id] ??= hits < 3 ? mob : undefined; if (!bot.entities[mob.id]) delete bot.entities[mob.id]; };
        const done = await digTunnel(bot, 6, 0, 0, true);
        assert.equal(hits, hits_wanted, `${name}: ${bot.output}`);
        if (name === 'zombie') assert.equal(done, true, bot.output);
        else assert.equal(done, false, bot.output);
        assert.ok(reachable(bot).length < 30, `${name}: the tunnel is open to the cavern. ${bot.output}`);
    }
});

test('with a mob right behind the last wall it stops one step short, closed', async () => {
    for (const name of ['zombie', 'enderman']) {
        const bot = simulate(cavern, kit());
        bot.entities = { 7: mobAt(7, name, 8.5, 0, 0.5) };
        assert.equal(await digTunnel(bot, 6, 0, 0, true), false, bot.output);
        assert.match(bot.output, new RegExp(`${name} 2\\.\\d blocks from the last cell.*Closed around you`));
        assert.equal(bot.entity.position.floored().x, 5);
        assert.ok(reachable(bot).length < 30);
    }
    // through rock it can not come in: the tunnel ends where it was asked to
    const bot = simulate((x, y, z) => inRoom(x, y, z) || (x >= 8 && y >= 0 && y < 6) ? 'air' : 'stone', kit());
    bot.entities = { 7: mobAt(7, 'zombie', 8.5, 0, 0.5) };
    assert.equal(await digTunnel(bot, 6, 0, 0, true), true, bot.output);
});

// ---- (r4) going back through a tunnel that is there ----

test('a sealed tunnel that is there is walked, with its bends, and not dug anew beside it', async () => {
    // 0,0 east to 6, south to 12, east to 20
    const old = (x, z) => (z === 0 && x >= 0 && x <= 6) || (x === 6 && z >= 0 && z <= 12) || (z === 12 && x >= 6 && x <= 20);
    const bot = simulate((x, y, z) => (y === 0 || y === 1) && old(x, z) ? 'air' : 'stone', kit());
    assert.equal(await digTunnel(bot, 20, 0, 0, true), true, bot.output);
    // the last twelve blocks are dug, or none of the way is worth it: never the straight way beside the old one and the old one both
    bot.output = '';
    const there = simulate((x, y, z) => (y === 0 || y === 1) && old(x, z) ? 'air' : 'stone', kit());
    assert.equal(await digTunnel(there, 20, 0, 12, true), true, there.output);
    assert.match(there.output, /32 of the 32 steps through a tunnel that was there.*Dug 0 blocks, placed 0/);
});

test('a new tunnel says that it is one', async () => {
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'stone', kit());
    assert.equal(await digTunnel(bot, 8, 0, 0, true), true, bot.output);
    assert.match(bot.output, /All of it a new tunnel/);
});

test('a body that moves as in the game does not stop at every step of a straight tunnel', async () => {
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'stone', kit());
    const stop = withPhysics(bot, still());
    try {
        const begin = Date.now();
        assert.equal(await digTunnel(bot, 20, 0, 0, true), true, bot.output);
        const seconds = (Date.now() - begin) / 1000;
        assert.match(bot.output, /20 steps.*Dug 40 blocks/);
        assert.ok(seconds < 9, `20 steps took ${seconds} s, with digging that takes no time`);
    } finally { stop(); }
});

test('what a job took off the tools is said, and most of all that one is gone', () => {
    const used = (before, after) => toolsUsed(before, after);
    assert.equal(used({ diamond_pickaxe: { count: 1, left: 601 } }, { diamond_pickaxe: { count: 1, left: 255 } }), ' Used up: 346 uses of diamond_pickaxe, 255 left.');
    assert.equal(used({ iron_pickaxe: { count: 3, left: 700 } }, { iron_pickaxe: { count: 2, left: 440 } }), ' Used up: 1 iron_pickaxe gone, 2 with 440 uses left.');
    assert.equal(used({ iron_pickaxe: { count: 1, left: 90 } }, {}), ' Used up: your only iron_pickaxe is gone (90 uses).');
    assert.equal(used({ iron_pickaxe: { count: 1, left: 90 } }, { iron_pickaxe: { count: 1, left: 84 } }), '');
});

test('soft rock is not dug with the diamond pickaxe when a cheaper one is as good as quick', () => {
    const data = minecraftData('1.21.6'), Block = prismarineBlock('1.21.6');
    const real = (name) => Block.fromStateId(data.blocksByName[name].defaultState, 0);
    const tool = (name, max, used = 0) => ({ name, type: data.itemsByName[name].id, maxDurability: max, durabilityUsed: used, count: 1 });
    const stone = tool('stone_pickaxe', 131), diamond = tool('diamond_pickaxe', 1561);
    assert.equal(toolFor(holding(diamond, stone), real('netherrack')).item, stone);
    assert.equal(toolFor(holding(diamond, stone), real('stone')).item, diamond);
    assert.equal(toolFor(holding(diamond, tool('stone_pickaxe', 131, 128)), real('netherrack')).item, diamond); // its last uses stay
});

test('the walls of a sealed tunnel are known as its own, also the rock that was there, and those of stairs only underfoot', async () => {
    const bot = simulate((x, y, z) => x >= 3 && x <= 6 ? (y < -3 ? 'lava' : 'air') : inRoom(x, y, z) ? 'air' : 'stone', kit());
    assert.equal(await digTunnel(bot, 9, 0, 0, true), true, bot.output);
    const own = (x, y, z) => isOwnWall(bot, new Vec3(x, y, z));
    for (const p of [[4, -1, 0], [4, 0, 1], [4, 1, -1], [4, 2, 0], [8, 0, 1], [8, -1, 0], [10, 1, 0]]) assert.equal(own(...p), true, `${p} is a wall`);
    for (const p of [[4, 0, 2], [4, 3, 0], [4, -2, 0], [8, 0, 3]]) assert.equal(own(...p), false, `${p} is none`);
    bot.game.dimension = 'the_nether';
    assert.equal(own(4, 0, 1), false); // another world
    const stairs = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'stone', kit());
    await digStairs(stairs, -5, 'east');
    assert.equal(isOwnWall(stairs, new Vec3(3, -4, 0)), true);
    assert.equal(isOwnWall(stairs, new Vec3(3, -3, 1)), false);
});

test('stairs of its own that begin near are gone to and walked, and no others dug beside them', async () => {
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'stone', kit());
    assert.equal(await digStairs(bot, -30, 'east'), true, bot.output);
    assert.equal(await digTunnel(bot, 30, -37, 6, false), true, bot.output); // on from their foot, down
    // the bot was put seven blocks under their foot, and five to the side, in a hole with no way out
    bot.own_tunnels.overworld.forEach((_, key) => { if (Number(key.split(',')[1]) < -30) bot.own_tunnels.overworld.delete(key); });
    for (const x of [-1, 0, 1]) bot.set(new Vec3(29 + x, -37, 11), 'air');
    bot.entity.position = new Vec3(30.5, -37, 11.5);
    bot.set(new Vec3(30, -37, 11), 'air'); bot.set(new Vec3(30, -36, 11), 'air');
    bot.output = '';
    assert.equal(await digStairs(bot, 0), true, bot.output);
    assert.match(bot.output, /Went by your own stairs/);
    const dug = Number(bot.output.match(/Dug (\d+) blocks/)[1]);
    assert.ok(dug <= 40, `it dug ${dug} blocks, and 37 new steps are 111: ${bot.output}`);
});

test('a hole in the tunnel behind is told, and a wall put behind the bot as well', async () => {
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'stone', kit());
    const dig = bot.dig;
    // a block of the wall is gone when the bot is past it, as after a fireball
    bot.dig = async (block) => { await dig(block); if (block.position.x === 7) { bot.set(new Vec3(3, 0, 1), 'air'); bot.set(new Vec3(3, 0, 2), 'air'); } };
    assert.equal(await digTunnel(bot, 10, 0, 0, true), true, bot.output);
    assert.match(bot.output, /Closed around you, with a wall behind you as well: the tunnel you came by is open at \(3, 0, 1\)/);
    assert.equal(reachable(bot).length, 2);
});

test('through a long tunnel with bends it walks to the point, digs nothing, and says when the tunnel does not lead there', async () => {
    const old = (x, z) => (z === 0 && x >= 0 && x <= 60) || (x === 60 && z >= 0 && z <= 40) || (z === 40 && x >= 20 && x <= 60);
    const rock = (x, y, z) => (y === 0 || y === 1) && old(x, z) ? 'air' : 'stone';
    const bot = simulate(rock, kit());
    let dug = 0;
    const dig = bot.dig;
    bot.dig = async (block) => { dug++; await dig(block); };
    const { there } = await walkTunnel(bot, 20, 0, 40);
    assert.equal(there, true);
    assert.deepEqual([bot.entity.position.floored().x, bot.entity.position.floored().z, dug], [20, 40, 0]);
    const away = simulate(rock, kit());
    const no = await walkTunnel(away, 20, 0, 70, 2);
    assert.equal(no.there, false);
    assert.equal(no.left, 28); // from its end at 20, 40
    assert.equal(away.entity.position.floored().x, 0, 'it walked although the tunnel does not lead there');
});

test('when no way leads to the tunnel of its own it wanted to go by, it goes without it', async () => {
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : z >= 5 ? 'bedrock' : 'stone', kit());
    for (let x = 0; x <= 50; x++) rememberCell(bot, new Vec3(x, 0, 8), false);
    assert.equal(await digTunnel(bot, 50, 0, 0, false), true, bot.output);
    assert.match(bot.output, /No way led to it/);
});

test('a sealed tunnel stays one for the wall rule when it is walked again without closing anything', () => {
    const bot = simulate(() => 'stone', kit());
    rememberCell(bot, new Vec3(5, 0, 5), true);
    rememberCell(bot, new Vec3(5, 0, 5), false);
    assert.equal(isOwnWall(bot, new Vec3(6, 1, 5)), true);
});

test('a stone pickaxe is made only for a long way in the Nether, with none left and no enemy near', () => {
    const pick = (name, uses) => ({ name: `${name}_pickaxe`, maxDurability: uses, durabilityUsed: 0 });
    const bot = (items, { dimension = 'the_nether', entities = {} } = {}) => ({ game: { dimension }, entities, entity: { position: new Vec3(0, 0, 0) }, inventory: { items: () => items } });
    assert.equal(wantsStonePickaxe(bot([pick('diamond', 1000)]), 100), true);
    assert.equal(wantsStonePickaxe(bot([pick('diamond', 1000), pick('stone', 2)]), 100), true, 'one at its last uses is none');
    assert.equal(wantsStonePickaxe(bot([pick('diamond', 1000), pick('stone', 50)]), 100), false);
    assert.equal(wantsStonePickaxe(bot([pick('stone', 30), pick('stone', 2)]), 100), true, 'the last one will not last for the way');
    assert.equal(wantsStonePickaxe(bot([pick('stone', 30)]), 10), false, 'it will');
    assert.equal(wantsStonePickaxe(bot([pick('stone', 30)], { dimension: 'overworld' }), 100), false);
    assert.equal(wantsStonePickaxe(bot([pick('diamond', 1000)]), 15), false);
    assert.equal(wantsStonePickaxe(bot([pick('diamond', 1000)], { dimension: 'overworld' }), 100), false);
    assert.equal(wantsStonePickaxe(bot([pick('stone', 2), pick('stone', 1)]), 5), true, 'the last ones are worn out and there is no better one');
    assert.equal(wantsStonePickaxe(bot([pick('stone', 2)], { dimension: 'overworld' }), 5), true);
    assert.equal(wantsStonePickaxe(bot([pick('wooden', 50), pick('stone', 2)]), 100), true, '(r4) 52 uses in all are too few for a long way');
    assert.equal(wantsStonePickaxe(bot([pick('wooden', 50), pick('stone', 2)]), 20), false, 'a short one is dug with them');
    assert.equal(wantsStonePickaxe(bot([pick('wooden', 50), pick('stone', 110)]), 100), false);
    assert.equal(wantsStonePickaxe(bot([]), 100), false);
    const blaze = { 3: { name: 'blaze', type: 'hostile', position: new Vec3(5, 0, 0) } };
    assert.equal(wantsStonePickaxe(bot([pick('diamond', 1000)], { entities: blaze }), 100), false);
});

test('the last stone for pickaxes is not built into the walls while there is anything else', () => {
    const put = (...items) => fillerOf({ inventory: { items: () => items.map(([name, count]) => ({ name, count })) } })?.name;
    const table = ['crafting_table', 1];
    assert.equal(put(['netherrack', 64], ['cobblestone', 40], table), 'cobblestone', 'more than that goes first, as ever');
    assert.equal(put(['netherrack', 64], ['cobblestone', 15], table), 'netherrack');
    assert.equal(put(['netherrack', 64], ['cobblestone', 5], ['blackstone', 40], table), 'cobblestone', 'one kind is enough');
    assert.equal(put(['cobblestone', 15], table), 'cobblestone', 'a closed wall comes before a pickaxe');
    assert.equal(put(['netherrack', 64], ['cobblestone', 15]), 'cobblestone', 'no table, no pickaxe');
    assert.equal(put(table), undefined);
});

test('on a long way in the Nether a new stone pickaxe is made each time the last one is worn out', async () => {
    const items = [pick('diamond', 3, 1561, 0), { name: 'cobblestone', type: 9, count: 200 }];
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'stone', items);
    const { blockAt } = bot; // as soft as netherrack
    bot.blockAt = (at) => ({ ...blockAt(at), digTime: (type) => ({ 1: 150, 3: 100 })[type] ?? 2000 });
    bot.game = { ...bot.game, dimension: 'the_nether' };
    let made = 0, asked = 0;
    const down = new Set(), { setControlState, clearControlStates } = bot;
    bot.setControlState = (control, on) => { down[on ? 'add' : 'delete'](control); setControlState(control, on); };
    bot.clearControlStates = () => { down.clear(); clearControlStates?.(); };
    bot.makeStonePickaxe = async () => {
        assert.equal(down.size, 0, `keys down while it is made: ${[...down]}`);
        if (++asked === 2) return false; // the window of the table did not open
        made++;
        items.push(pick('stone', 1, 131, 0));
        return true;
    };
    assert.equal(await digTunnel(bot, 150, 0, 0, true), true, bot.output);
    const diamond = items.find(item => item.name === 'diamond_pickaxe').durabilityUsed;
    assert.ok(made >= 2, `made ${made}`);
    assert.match(bot.output, /failed 1 time,/);
    assert.ok(diamond <= 60, `${diamond} uses of the diamond pickaxe, ${made} made: ${bot.output}`);
});

test('a bot that ran past the middle of its cell goes back to it to close the front: no block goes into its own body', async () => {
    const items = [pick('diamond', 3, 1561, 0), { name: 'cobblestone', type: 9, count: 200 }];
    const bot = simulate((x, y, z) => inRoom(x, y, z) ? 'air' : 'stone', items,
        { refuse: (p) => Math.abs(bot.entity.position.x - p.x - 0.5) < 0.8 && Math.abs(bot.entity.position.z - p.z - 0.5) < 0.8 && bot.entity.position.y < p.y + 1 && bot.entity.position.y + 1.8 > p.y });
    const { setControlState } = bot; // at a run it comes to stand a third of a block past the middle
    bot.setControlState = (control, on) => { setControlState(control, on); if (control === 'sprint' && on) bot.entity.position.x = Math.floor(bot.entity.position.x) + 0.85; };
    const { dig } = bot;
    bot.dig = async (block) => { await dig(block); if (block.position.x === 12) bot.health = 3; }; // it stops in the middle of the run
    assert.equal(await digTunnel(bot, 40, 0, 0, true), false);
    assert.equal(bot.refused, 0, bot.output);
    assert.match(bot.output, /Closed around you/);
});

// ---- (r4) with "sight" on "honest" ----

/** The simulated bot with eyes: its world as the columns that sight.js reads. */
function seeing(bot) {
    const registry = prismarineRegistry('1.21.6'), state = (name) => registry.blocksByName[name].defaultState;
    bot.registry = registry;
    bot.username = 'digging_unit_test';
    bot.world = { getColumn: (cx, cz) => ({ worldHeight: 512, getBlockStateId: ({ x, y, z }) => state(bot.name(new Vec3(cx * 16 + x, y, cz * 16 + z))) }) };
    return bot;
}
async function honestly(work) {
    settings.sight = 'honest';
    try { return await work(); } finally { settings.sight = 'xray'; }
}

test('on honest what is inside rock is planned as rock until it shows, and what shows is gone round', async () => {
    const wall = (x, y, z) => x >= 10 && x <= 11 && Math.abs(z) <= 2 && y >= -2 && y <= 3; // lava in the way, inside the rock
    const is = (x, y, z) => inRoom(x, y, z) ? 'air' : wall(x, y, z) ? 'lava' : 'stone';
    const near = simulate(is, kit());
    assert.equal(surveyor(near)(10, 0, 0).kind, 'liquid', 'on xray it is known at once');
    await honestly(async () => {
        const bot = seeing(simulate(is, kit()));
        const look = surveyor(bot);
        assert.equal(look(10, 0, 0).kind, 'solid');
        assert.ok(look(10, 0, 0).unseen && look(5, 0, 0).unseen && !look(1, 0, 0).unseen, 'the wall of the room is seen, what is behind it is not');
        const reckoned = await reckonTunnel(bot, 20, 0, 0);
        assert.equal(reckoned.steps, 20, 'straight through what it does not know of');
        assert.ok(reckoned.guessed >= 18, `${reckoned.guessed} steps guessed`);
        assert.equal(await digTunnel(bot, 20, 0, 0, true), true, bot.output);
        assert.equal(bot.health, 20);
        for (let x = 0; x <= 20; x++) for (const [y, z] of [[0, 0], [1, 0]]) if (wall(x, y, z)) assert.notEqual(bot.name(new Vec3(x, y, z)), 'air', 'it went through the lava');
        assert.doesNotMatch(bot.output, /every way tried|OPEN/);
    });
});

test('(r4) on honest a floor of magma that shows only when the step over it is dug is taken out and a block put there, before the bot steps on it', async () => {
    const hot = (x, y, z) => y === 9 && x >= 4 && x <= 9; // a sheet of it under the way, inside the rock: no way round at this height
    const is = (x, y, z) => x === 0 && z === 0 && (y === 10 || y === 11) ? 'air' : hot(x, y, z) ? 'magma_block' : 'stone';
    SOLID.add('magma_block'); // a full block, as in the game: taken for none here, it was replaced as a gap is filled, and the test said nothing
    try { await honestly(async () => {
        const bot = seeing(simulate(is, kit()));
        bot.entity.position = new Vec3(0.5, 10, 0.5);
        assert.ok(surveyor(bot)(6, 9, 0).unseen, 'not known before the tunnel is there');
        // what it stands on whenever it digs: in the run it dug the next step from a magma block, step after step
        const stood = [], dig = bot.dig;
        bot.dig = async (block, ...rest) => { const under = bot.name(bot.entity.position.offset(0, -0.5, 0).floored()); if (block.name !== 'magma_block') stood.push(under); return await dig(block, ...rest); };
        assert.equal(await digTunnel(bot, 14, 10, 0, true), true, bot.output);
        assert.equal(stood.filter(name => name === 'magma_block').length, 0, `it dug on from a magma floor ${stood.filter(name => name === 'magma_block').length} times`);
        const walked = [];
        for (let x = 1; x <= 14; x++) for (let y = 8; y <= 13; y++) if (bot.name(new Vec3(x, y, 0)) === 'air' && bot.name(new Vec3(x, y + 1, 0)) === 'air') walked.push(new Vec3(x, y, 0));
        assert.ok(walked.length >= 10, `${walked.length} cells of tunnel`);
        for (const cell of walked) assert.notEqual(bot.name(cell.offset(0, -1, 0)), 'magma_block', `it walked on magma at ${cell}`);
    }); } finally { SOLID.delete('magma_block'); }
});

test('on honest the unseen depth of the Nether is taken for the lava sea it mostly is, and kept out of', async () => {
    await honestly(async () => {
        const at = (y, dimension) => {
            const bot = seeing(simulate((x, by, z) => x === 0 && z === 0 && (by === y || by === y + 1) ? 'air' : 'stone', kit()));
            bot.entity.position = new Vec3(0.5, y, 0.5);
            bot.game = { dimension };
            return surveyor(bot);
        };
        const nether = at(36, 'the_nether');
        assert.ok(nether(10, 33, 0).unseen && nether(10, 33, 0).seconds > nether(10, 34, 0).seconds + 1);
        assert.equal(nether(10, 34, 0).seconds, 0.6);
        assert.equal(at(36, 'overworld')(10, 20, 0).seconds, 0.6);
        assert.equal(at(20, 'the_nether')(1, 20, 0).unseen, undefined, 'what is seen down there is what it is');
    });
});

test('on honest a cave shows when the tunnel comes to it, and the tunnel goes on closed', async () => {
    await honestly(async () => {
        const is = (x, y, z) => inRoom(x, y, z) || (x >= 6 && x <= 9 && y >= -6 && y <= 6) ? 'air' : 'stone';
        const bot = seeing(simulate(is, kit()));
        assert.equal(surveyor(bot)(7, 0, 0).kind, 'solid');
        assert.equal(await digTunnel(bot, 16, 0, 0, true), true, bot.output);
        assert.match(bot.output, /Closed around you/);
    });
});

// ---- (r4/start) bot.keep_to_rock: caves are kept out of, for the start under the ground ----

/** Digs with a cave in the way that is not known of, and notes what the bot does with it: cells of it stood in, and digs between an opening and its wall. */
async function pastCave(cave, goal, keep_to_rock) {
    return await honestly(async () => {
        const bot = seeing(simulate((x, y, z) => inRoom(x, y, z) || cave(x, y, z) ? 'air' : 'stone', [pick('diamond', 3, 1561, 0), { name: 'cobblestone', type: 9, count: 400 }]));
        bot.keep_to_rock = keep_to_rock;
        const seen = { stood: 0, open: 0, most: 0 }, dig = bot.dig;
        const open = () => reachable(bot).some(({ x, y, z }) => cave(x, y, z));
        bot.dig = async (block, ...rest) => {
            const { x, y, z } = bot.entity.position.floored();
            if (cave(x, y, z)) seen.stood++;
            seen.open = open() ? seen.open + 1 : 0; // dug on with the cave open behind it
            seen.most = Math.max(seen.most, seen.open);
            return await dig(block, ...rest);
        };
        const done = await digTunnel(bot, ...goal, true);
        return { bot, done, ...seen, left_open: open() };
    });
}

test('kept to the rock: a cave ahead is walled as soon as it shows, never stood in, and gone round', async () => {
    const cave = (x, y, z) => x >= 8 && x <= 14 && Math.abs(z) <= 5 && y >= 0 && y <= 5;
    const kept = await pastCave(cave, [22, 0, 0], true);
    assert.equal(kept.stood, 0, kept.bot.output);
    assert.ok(kept.most <= 1, `${kept.most} blocks dug on with it open: ${kept.bot.output}`);
    assert.equal(kept.left_open, false, kept.bot.output);
    // over the top of it, and right above the end it does not dig its own floor away
    assert.ok(kept.bot.entity.position.distanceTo(new Vec3(22.5, 0, 0.5)) <= 1.1, kept.bot.output);
    const [, steps, blocks] = kept.bot.output.match(/(\d+) steps in .*?Dug (\d+) blocks/s).map(Number);
    assert.ok(blocks <= 3 * steps, `${blocks} blocks dug in ${steps} steps: ${kept.bot.output}`);
});

test('kept to the rock: a cave under its floor or beside it is walled too', async () => {
    for (const cave of [(x, y, z) => x >= 6 && x <= 12 && Math.abs(z) <= 3 && y >= -6 && y <= -1, (x, y, z) => x >= 6 && x <= 12 && z >= 1 && z <= 6 && y >= -2 && y <= 3]) {
        const kept = await pastCave(cave, [18, 0, 0], true);
        assert.equal(kept.stood, 0, kept.bot.output);
        assert.equal(kept.left_open, false, kept.bot.output);
        assert.equal(kept.done, true, kept.bot.output);
    }
});

test('kept to the rock: a cell to dig in the wall of a cave is reached, with the cave shut out', async () => {
    const cave = (x, y, z) => x >= 8 && x <= 14 && Math.abs(z) <= 5 && y >= 0 && y <= 5;
    const kept = await pastCave(cave, [7, 0, 0], true);
    assert.equal(kept.done, true, kept.bot.output);
    assert.equal(kept.left_open, false, kept.bot.output);
});

test('kept to the rock: through plain rock it digs no more and goes no further than without', async () => {
    const dug = async (keep) => {
        const { bot, done } = await pastCave(() => false, [16, 0, 0], keep);
        assert.equal(done, true, bot.output);
        const [, steps, blocks] = bot.output.match(/(\d+) steps in .*?Dug (\d+) blocks/s).map(Number);
        return { steps, blocks };
    };
    // what it dug ahead of itself was taken for a cave: it was walled up, and gone round up and down
    assert.deepEqual(await dug(true), await dug(false));
    assert.equal((await dug(true)).steps, 16);
});

/** Lava as in the overworld: every 1.5 s it goes a block down, or where it can not, up to three to the sides. */
function flowing(bot, sources, box) {
    const far = new Map(sources.map(p => [`${p.x},${p.y},${p.z}`, 0]));
    const timer = setInterval(() => {
        for (const [key, level] of [...far]) {
            const p = new Vec3(...key.split(',').map(Number));
            if (bot.name(p) !== 'lava') { far.delete(key); continue; }
            const down = p.offset(0, -1, 0), into = (q, l) => { if (bot.name(q) === 'air' && Math.abs(q.x) < box && Math.abs(q.z) < box) { bot.set(q, 'lava'); far.set(`${q.x},${q.y},${q.z}`, l); } };
            if (bot.name(down) === 'air') into(down, 0);
            else if (level < 3 && SOLID.has(bot.name(down))) for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) into(p.offset(x, 0, z), level + 1);
        }
    }, 1500);
    return () => clearInterval(timer);
}

test('a spike for a floor that goes as the block over it is dug is not stepped on, and spikes are gone round when they are known', async () => {
    // spikes hang from the blocks of the way itself, over a cave: when their block is dug they fall, a moment later
    const spike = (x, y, z) => x >= 3 && x <= 5 && y === -1 && Math.abs(z) <= 4;
    const world = (x, y, z) => inRoom(x, y, z) ? 'air' : spike(x, y, z) ? 'pointed_dripstone' : x >= 3 && x <= 5 && y < -1 && y > -12 ? 'air' : 'stone';
    const run = async (sight) => {
        const bot = seeing(simulate(world, kit())), { dig, lookAt } = bot;
        let on_spikes = 0;
        bot.dig = async (block) => { await dig(block); const under = block.position.offset(0, -1, 0); if (bot.name(under) === 'pointed_dripstone') setTimeout(() => bot.set(under, 'air'), 150); };
        bot.lookAt = async (point) => { await lookAt(point); if (bot.name(bot.entity.position.floored().offset(0, -1, 0)) === 'pointed_dripstone') on_spikes++; };
        assert.equal(await sight(() => digTunnel(bot, 9, 0, 0, true, 60)), true, bot.output);
        assert.equal(on_spikes, 0);
        return bot;
    };
    await run(honestly);
    const known = await run(work => work());
    assert.ok([3, 4, 5].every(x => known.name(new Vec3(x, -1, 0)) !== 'air'), 'seen before, none of them is brought down');
    // and what one hangs from costs more than to go round it
    const cost = (above) => surveyor({ ...simulate((x, y, z) => y === -1 && above ? 'pointed_dripstone' : 'stone', kit()) })(4, 0, 0).seconds;
    assert.ok(cost(true) > cost(false) + 5);
});

test('lava beside a bed of gravel over the way comes down into an open tunnel after the gravel, and into a sealed one not', async () => {
    const pool = (x, y, z) => y === 3 && x >= 9 && x <= 11 && Math.abs(z) <= 4;
    const gravel = (x, y, z) => Math.abs(z) <= 4 && y >= 1 && x >= 7 && x <= 11 && y <= (x <= 8 ? 3 : 2);
    const in_lava = async (go) => {
        const bot = seeing(simulate((x, y, z) => inRoom(x, y, z) ? 'air' : pool(x, y, z) ? 'lava' : gravel(x, y, z) ? 'gravel'
            : x >= 5 && x <= 14 && Math.abs(z) <= 5 && y >= 3 && y <= 6 ? 'air' : 'stone', kit(), { loose: true }));
        const { dig } = bot;
        bot.dig = async (block) => { await new Promise(resolve => setTimeout(resolve, 350)); await dig(block); };
        const sources = [];
        for (let x = 9; x <= 11; x++) for (let z = -4; z <= 4; z++) sources.push(new Vec3(x, 3, z));
        const stop = flowing(bot, sources, 20);
        let times = 0;
        const watch = setInterval(() => { if ([0, 1].some(up => bot.name(bot.entity.position.floored().offset(0, up, 0)) === 'lava')) times++; }, 50);
        try { assert.equal(await go(bot), true, bot.output); } finally { stop(); clearInterval(watch); }
        return times;
    };
    await honestly(async () => {
        const [open, sealed, kept] = await Promise.all([in_lava(bot => digTunnel(bot, 14, 0, 0, false, 60)), in_lava(bot => digTunnel(bot, 14, 0, 0, true, 60)), in_lava(bot => tunnelTo(bot, { x: 14, y: 0, z: 0 }, 60))]);
        assert.ok(open > 0, 'the lava does come down here');
        assert.deepEqual([sealed, kept], [0, 0]);
    });
});

test('a worn pickaxe shuts no way: the search ends at once, asks for another, and goes on with it', async () => {
    const worn = pick('iron', 2, 250, 222), items = [worn, { name: 'cobblestone', type: 9, count: 200 }];
    const bot = seeing(simulate((x, y, z) => inRoom(x, y, z) ? 'air' : y > 40 ? 'air' : 'stone', items));
    bot.inventory.slots = items;
    Object.assign(bot, { entities: {}, on: () => {}, once: () => {}, removeListener: () => {} });
    assert.equal(usesToDig(bot), 0, 'its last uses are kept for ores');
    const run = { failed: new Map([['iron', { times: 2 }], ['wood', { times: 2 }]]) };
    assert.equal(freshPickaxe(bot, run), false);
    await honestly(async () => {
        const began = Date.now();
        assert.equal(await searchBelow(bot, () => false, 0, 30), false);
        assert.ok(Date.now() - began < 5000, `${Date.now() - began} ms`);
        assert.match(bot.output, /without another pickaxe/);
        assert.deepEqual(bot.start_search.shut, []);
        assert.equal(await gatherIron(bot, 3, 30), false, 'nor does it begin to look for iron');
        bot.start_search.shut.push(new Vec3(14, 0, 0));
        items.push(pick('stone', 1, 131, 0));
        assert.equal(freshPickaxe(bot, run), true);
        assert.deepEqual([bot.start_search.shut.length, [...run.failed.keys()]], [0, ['wood']]);
        assert.equal(freshPickaxe(bot, run), false, 'once for each');
        const from = bot.entity.position.clone();
        await searchBelow(bot, () => bot.entity.position.distanceTo(from) > 6, 0, 30);
        assert.ok(bot.entity.position.distanceTo(from) > 6, bot.output);
    });
});

// ---- (r4) leaves that are carried, see leaf_rule.js ----

const leafKit = (stone = 60) => [pick('stone', 1, 131, 0), { name: 'cobblestone', type: 9, count: stone }, { name: 'oak_leaves', type: 10, count: 64 }, { name: 'oak_leaves', type: 10, count: 64 }];
const placedIn = (bot, name) => { const at = []; for (let x = 0; x <= 14; x++) for (let y = -3; y <= 3; y++) for (let z = -2; z <= 2; z++) if (bot.name(new Vec3(x, y, z)) === name) at.push([x, y, z]); return at; };
const overTheOpen = (x, y, z) => x >= 3 ? 'air' : inRoom(x, y, z) ? 'air' : 'stone';

test('a sealed tunnel through the open is closed with leaves, the last cell too, and the stone stays in the pack', async () => {
    const bot = simulate(overTheOpen, leafKit());
    assert.equal(await digTunnel(bot, 9, 0, 0, true), true, bot.output);
    assert.ok(placedIn(bot, 'oak_leaves').length > 20, 'it used no leaves');
    assert.deepEqual(placedIn(bot, 'cobblestone'), []);
    assert.equal(bot.inventory.items().find(i => i.name === 'cobblestone').count, 60);
    assert.match(bot.output, /Closed around you/);
});

test('"leaves_first": false puts no leaf anywhere', async () => {
    const bot = simulate(overTheOpen, leafKit());
    bot.leaves_first = false;
    assert.equal(await digTunnel(bot, 9, 0, 0, true), true, bot.output);
    assert.deepEqual(placedIn(bot, 'oak_leaves'), []);
    assert.ok(placedIn(bot, 'cobblestone').length > 20);
});

test('no leaves within five blocks of lava, and there the stone does it', async () => {
    const bot = simulate((x, y, z) => x >= 3 ? (x >= 10 && y < -4 ? 'lava' : 'air') : inRoom(x, y, z) ? 'air' : 'stone', leafKit(120));
    assert.equal(await digTunnel(bot, 13, 0, 0, true), true, bot.output);
    const leaves = placedIn(bot, 'oak_leaves');
    assert.ok(leaves.length > 0 && leaves.every(([x, y]) => x < 5 || y > 0), JSON.stringify(leaves));
    assert.ok(placedIn(bot, 'cobblestone').length > 0, 'no stone near the lava');
});

test('with leaves to go on with it does not stop at its last stones, and keeps them', async () => {
    const bot = simulate(overTheOpen, leafKit(16));
    assert.equal(await digTunnel(bot, 12, 0, 0, true), true, bot.output);
    assert.equal(bot.inventory.items().find(i => i.name === 'cobblestone')?.count, 16);
});

// ---- (r4) "diamond_digs" in the profile ----

test('"diamond_digs": a diamond pickaxe with uses to spare digs everything, and no stone one is made beside it', async () => {
    const stone = pick('stone', 1, 131, 0), iron = pick('iron', 2, 250, 0), diamond = pick('diamond', 3, 1561, 0);
    const soft = { ...STONE, name: 'netherrack', digTime: (type) => ({ 1: 150, 2: 100, 3: 100 })[type] ?? 2000 };
    const on = (...items) => Object.assign(holding(...items), { diamond_digs: true });
    assert.equal(toolFor(holding(stone, diamond), soft).item, stone, 'without the switch as it was');
    assert.equal(toolFor(Object.assign(holding(stone, diamond), { diamond_digs: false }), soft).item, stone);
    assert.equal(toolFor(on(stone, diamond), soft).item, diamond);
    assert.equal(toolFor(on(stone, iron, diamond), STONE).item, diamond);
    assert.equal(toolFor(on(stone, iron), STONE).item, stone, 'an iron one is no diamond one');
    // down to the uses that are its spare: from there stone first, as before
    const low = pick('diamond', 3, 1561, 1561 - DIAMOND_SPARE);
    assert.equal(toolFor(on(stone, low), soft).item, stone);
    assert.equal(toolFor(on(stone, low), STONE).item, stone);
    assert.equal(toolFor(on(low), STONE).item, low, 'and with no other it digs on, to its end');
    assert.equal(toolFor(on(pick('diamond', 3, 1561, 1561 - 3)), STONE), null);
    assert.equal(diamondThatDigs(on(stone, low)), undefined);
    assert.equal(diamondThatDigs(on(stone, diamond)), diamond);
    assert.equal(diamondThatDigs(holding(stone, diamond)), undefined);
    // no stone pickaxe on the way through the Nether, where one was made before
    const below = (items, digs) => ({ game: { dimension: 'the_nether' }, entities: {}, entity: { position: new Vec3(0, 0, 0) }, inventory: { items: () => items }, diamond_digs: digs });
    assert.equal(wantsStonePickaxe(below([diamond], false), 100), true);
    assert.equal(wantsStonePickaxe(below([diamond], true), 100), false);
    assert.equal(wantsStonePickaxe(below([low], true), 100), true, 'at its spare uses one is made again');
    let made = 0;
    const hunter = (digs) => Object.assign(below([diamond], digs), { makeStonePickaxe: async () => { made++; return true; } });
    assert.equal(await digFresh(hunter(true)), false);
    assert.equal(made, 0);
    assert.equal(await digFresh(hunter(false)), true);
    assert.equal(made, 1);
});

// ---- (r4) the pickaxes in the Nether: new ones before the last uses, or the job ends and says so ----

test('under 150 uses in all, new pickaxes are made until there are enough, and where none can be made it is said with the uses left', async () => {
    const worn = (uses) => pick('stone', 1, 131, 131 - uses);
    const below = (items, more = {}) => ({ game: { dimension: 'the_nether' }, entities: {}, entity: { position: new Vec3(0, 0, 0) }, inventory: { items: () => items }, ...more });
    assert.equal(pickUses(below([worn(60), worn(45), pick('iron', 2, 250, 240)])), 115, 'read from the items');
    assert.equal(pickUses(below([])), 0);
    assert.equal(pickUsesSaid(below([worn(60), pick('iron', 2, 250, 240)])), '70 uses left in all (stone 60, iron 10)');
    assert.equal(pickaxesShort(below([worn(100), worn(50)])), null);
    assert.match(pickaxesShort(below([worn(100), worn(49)])), /149 uses left in all \(stone 100, stone 49\), fewer than 150, and no new one could be made/);
    assert.equal(pickaxesShort(below([])) === null, false, 'none at all is too few');
    // a job that digs little asks with its own number, and the words say what to do first
    assert.equal(pickaxesShort(below([worn(100), worn(49)]), 40), null);
    assert.match(pickaxesShort(below([worn(39)]), 40), /39 uses left in all \(stone 39\), fewer than 40, and no new one could be made here\. MAKE STONE PICKAXES FIRST, and do not give this job again before that/);
    assert.equal(pickaxesShort(Object.assign(below([worn(10)]), { game: { dimension: 'overworld' } })), null, 'the rule is for the Nether');
    assert.equal(USES_LOW, 150);
    // two stone ones with 60 and 45: before, nothing was made, since one had more than 40
    const items = [worn(60), worn(45)];
    let asked = null;
    const bot = below(items, { makeStonePickaxe: async (_bot, place) => { asked = place; items.push(worn(131)); return true; } });
    assert.equal(await digFresh(bot, { shut: true }), true);
    assert.deepEqual(asked, { walled: true }, 'from the closed cell, the table in its wall');
    assert.equal(items.length, 3, 'one was enough: 236');
    // from nearly nothing two are made
    const few = [worn(5)], poor = below(few, { makeStonePickaxe: async () => { few.push(worn(131)); return true; } });
    assert.equal(await digFresh(poor, { shut: true }), true);
    assert.equal(few.length, 3);
    // nothing to make them of: false, and the caller has what to say
    const none = below([worn(60), worn(45)], { makeStonePickaxe: async () => false });
    assert.equal(await digFresh(none, { shut: true }), false);
    assert.match(pickaxesShort(none), /105 uses left in all/);
    // with enough left none is made
    let made = 0;
    assert.equal(await digFresh(below([worn(100), worn(60)], { makeStonePickaxe: async () => { made++; return true; } }), { shut: true }), false);
    assert.equal(made, 0);
});

test('"pick_stone": so much stone is kept for new pickaxes and goes into no wall while there is anything else', () => {
    const pack = (stone, more = {}) => ({ inventory: { items: () => [{ name: 'cobblestone', count: stone }, { name: 'netherrack', count: 30 }, { name: 'crafting_table', count: 1 }] }, ...more });
    assert.equal(fillerOf(pack(40)).name, 'cobblestone', 'as it was: fifteen are kept');
    assert.equal(fillerOf(pack(15)).name, 'netherrack');
    assert.equal(fillerOf(pack(40, { pick_stone: 64 })).name, 'netherrack');
    assert.equal(fillerOf(pack(65, { pick_stone: 64 })).name, 'cobblestone');
});

// ---- (r4) sand or gravel over its own head ----

test('the cell over its own head is not opened for a step up with sand or gravel lying on it', async () => {
    // one way only: a step up at once, which takes the cell over the head for the jump
    const world = (loose) => (x, y, z) => inRoom(x, y, z) ? 'air' : x === 0 && z === 0 && y === 2 ? 'stone' : x === 0 && z === 0 && y === 3 ? loose : x === 1 && z === 0 && y >= 0 && y <= 2 ? 'stone' : x === 0 && z === 0 && y === -1 ? 'stone' : 'bedrock';
    const free = simulate(world('stone'), kit());
    assert.equal(await digTunnel(free, 1, 1, 0, false, 15), true, free.output);
    const bot = simulate(world('gravel'), kit());
    assert.equal(await digTunnel(bot, 1, 1, 0, false, 15), false, bot.output);
    assert.equal(bot.name(new Vec3(0, 2, 0)), 'stone', 'it was dug from under the gravel');
    assert.equal(bot.name(new Vec3(0, 3, 0)), 'gravel');
});

// ---- (r4, 29 Dec) the diamond pickaxe is for anything ----

test('(r4) nothing of a diamond pickaxe is kept back, but its last 15 uses while the portal is carried as obsidian; the only iron one keeps its 30', () => {
    const diamond = pick('diamond', 3, 1561, 1541), stone = pick('stone', 1, 131, 0);
    assert.equal(usesToDig(holding(diamond)), 17, 'all but the three that no pickaxe gives');
    assert.equal(usesToDig(holding(diamond, { name: 'obsidian', type: 50, count: 10 })), 5);
    assert.equal(usesToDig(holding(diamond, { name: 'obsidian', type: 50, count: 9 })), 17);
    assert.equal(usesToDig(holding(pick('iron', 2, 250, 200), stone)), 20 + 128, 'iron as before');
});
