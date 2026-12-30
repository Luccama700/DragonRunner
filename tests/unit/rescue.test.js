import { test } from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import minecraftData from 'minecraft-data';
import { Physics, PlayerState } from 'prismarine-physics';
import { planAir, swimToAir, wayToAir } from '../../src/agent/library/rescue.js';

// a world from a function of coordinates to a block name
const world = (nameAt) => (pos) => {
    const name = nameAt(pos.x, pos.y, pos.z);
    return { name, position: pos, boundingBox: ['water', 'air', 'cave_air', 'lava'].includes(name) ? 'empty' : 'block', diggable: name !== 'bedrock', getProperties: () => ({}) };
};
const pickaxe = (block, standing) => standing ? 1.5 : 7.5; // stone, a diamond pickaxe, under water

// the place the live run drowned at, (62.7, 21.6, -52.5): a flooded shaft one block wide on its own cobblestone, that
// opens into a flooded cave with a ledge on one side and rock over it. No air anywhere
const drowned = (x, y, z) => {
    if (x === 62 && z === -53 && y >= 17 && y <= 23) return 'water';
    if (x === 63 && z === -53 && y >= 20 && y <= 23) return 'water';
    return x === 62 && z === -53 && y < 17 ? 'cobblestone' : 'stone';
};

test('with no air to swim to, one block of the roof is dug out', () => {
    const way = planAir(world(drowned), new Vec3(62, 17, -53), { digSeconds: pickaxe, canPlace: true });
    assert.ok(way);
    assert.equal(way.dig.y, 24);
    assert.ok(way.seconds < 7, `${way.seconds} s`);
    // up all the way, and never down
    for (let i = 1; i < way.cells.length; i++) assert.ok(way.cells[i].y >= way.cells[i - 1].y, way.cells.join(' '));
});

test('from further along the way it goes on to the same place', () => {
    const way = planAir(world(drowned), new Vec3(62, 17, -53), { digSeconds: pickaxe, canPlace: true });
    for (const cell of way.cells) {
        const again = planAir(world(drowned), cell, { digSeconds: pickaxe, canPlace: true });
        assert.deepEqual(again.dig, way.dig);
        assert.ok(again.cells.every(next => next.y >= cell.y), `from ${cell} it went down again`);
    }
});

test('with nothing to dig with and no air there is no way', () => {
    assert.equal(planAir(world(drowned), new Vec3(62, 17, -53)), null);
});

test('air that is near is swum to, and a far one is not when digging is quicker', () => {
    // a flooded tunnel two blocks high, with a hole in the roof at `hole`
    const tunnel = (hole) => (x, y, z) => {
        if (z === 0 && x >= 0 && x <= 60 && (y === 1 || y === 2)) return 'water';
        return z === 0 && x === hole && y > 2 ? 'air' : 'stone';
    };
    const near = planAir(world(tunnel(3)), new Vec3(0, 1, 0), { digSeconds: pickaxe });
    assert.equal(near.dig, null);
    assert.equal(near.cells.at(-1).x, 3);
    const far = planAir(world(tunnel(30)), new Vec3(0, 1, 0), { digSeconds: pickaxe });
    assert.ok(far.dig);
    assert.ok(far.seconds < 3);
    assert.equal(planAir(world(tunnel(30)), new Vec3(0, 1, 0)).cells.at(-1).x, 30);
});

test('a gap one block high is no way, and a cell found shut is gone round', () => {
    // two ways to the air: up at x 2 through a gap one block high, up at x -4 through one that is two high
    const gap = (x, y, z) => {
        if (z !== 0) return 'stone';
        if (y === 1 && x >= -4 && x <= 2) return 'water';
        if (y === 2 && x >= -4 && x <= 0) return 'water';
        if ((x === 2 || x === -4) && y >= 2) return y > 4 ? 'air' : 'water';
        return 'stone';
    };
    const way = planAir(world(gap), new Vec3(0, 1, 0));
    assert.equal(way.cells.at(-1).x, -4);
    assert.equal(planAir(world(gap), new Vec3(0, 1, 0), { shut: new Set(['-2,1,0']) }), null);
});

test('the roof is not dug out under lava or sand', () => {
    for (const over of ['lava', 'gravel']) {
        const pool = (x, y, z) => {
            if (x === 0 && z === 0 && (y === 1 || y === 2)) return 'water';
            return y === 4 ? over : 'stone';
        };
        assert.equal(planAir(world(pool), new Vec3(0, 1, 0), { digSeconds: pickaxe }), null, over);
    }
});

test('deep open water: straight up to the surface, however far', () => {
    for (const depth of [10, 30, 45]) {
        const way = planAir(world((x, y) => y < 0 ? 'stone' : y < depth ? 'water' : 'air'), new Vec3(0, 0, 0), { digSeconds: pickaxe });
        assert.equal(way?.cells.length, depth - 1, `${depth} deep`);
        assert.equal(way.dig, null);
    }
});

test('too much water to search it all: as high as it gets, and it is looked at again from there', () => {
    // 60 deep, and a lid over the bot that it has to come out from under
    const lid = world((x, y, z) => y < 0 || (y === 6 && Math.abs(x) < 4 && Math.abs(z) < 4) ? 'bedrock' : y < 60 ? 'water' : 'air');
    let at = new Vec3(0, 0, 0);
    for (let i = 0; i < 10; i++) {
        const way = planAir(lid, at);
        assert.ok(way?.cells.length, `no way from ${at}`);
        const end = way.cells.at(-1);
        assert.ok(end.y > at.y);
        at = end;
        if (!way.partial) break;
    }
    assert.equal(at.y, 59);
});

test('a roof with water over it is dug through, and swum through after that', () => {
    // a flooded cave under one block of rock, with the sea over it
    let dug = false;
    const cave = world((x, y, z) => {
        if (y >= 8) return 'air';
        if (y >= 4) return 'water';
        if (dug && x === 2 && y === 3 && z === 2) return 'water';
        return y >= 0 && y < 3 && x >= 0 && x < 6 && z >= 0 && z < 6 ? 'water' : 'stone';
    });
    const way = planAir(cave, new Vec3(2, 0, 2), { digSeconds: pickaxe });
    assert.deepEqual({ ...way.dig }, { x: 2, y: 3, z: 2 });
    assert.equal(way.cells.at(-1).y, 1);
    dug = true;
    const on = planAir(cave, new Vec3(2, 1, 2), { digSeconds: pickaxe });
    assert.equal(on.dig, null);
    assert.equal(on.cells.at(-1).y, 7); // the feet in the topmost water, the head out of it
    assert.ok(on.seconds < way.seconds);
});

test('a waterlogged block dug out of the roof leaves water, not air', () => {
    const roofed = (top) => (pos) => {
        const wet = pos.x === 0 && pos.z === 0 && (pos.y === 0 || pos.y === 1);
        const slab = pos.x === 0 && pos.z === 0 && pos.y === 2;
        return { name: wet ? 'water' : slab ? 'stone_slab' : top, position: pos, boundingBox: wet ? 'empty' : 'block', diggable: slab, getProperties: () => ({ waterlogged: slab }) };
    };
    assert.equal(planAir(roofed('bedrock'), new Vec3(0, 0, 0), { digSeconds: pickaxe }), null);
});

test('an end that gave no air is not gone for again', () => {
    const well = world((x, y, z) => z === 0 && y >= 1 && ((x === 0) || (x <= 4 && x >= 0 && y <= 2) || x === 4) ? (y >= 3 || (x === 0 && y === 2) ? 'air' : 'water') : 'stone');
    assert.equal(planAir(well, new Vec3(0, 1, 0)).cells.length, 0);
    const way = planAir(well, new Vec3(0, 1, 0), { shut: new Set(['0,1,0']) });
    assert.notEqual(way?.cells.length, 0);
});

// as much of a bot as the swim looks at
const swimmer = (blockAt, more = {}) => ({
    blockAt, entity: { position: new Vec3(0.5, 1, 0.5), effects: {}, onGround: false }, game: { gameMode: 'survival' }, output: '',
    inventory: { slots: [], items: () => [] }, getEquipmentDestSlot: () => 5, heldItem: null, pathfinder: { setGoal: () => {} },
    look: async () => {}, setControlState: () => {}, stopDigging: () => {}, ...more,
});

test('a blow that held it up does not close the only way there is', () => {
    const bot = swimmer(world((x, y, z) => x === 0 && z === 0 && y >= 0 ? (y < 9 ? 'water' : 'air') : 'stone'));
    bot.air_shut = new Map([['0,4,0', Date.now() + 20000]]);
    assert.equal(wayToAir(bot)?.cells.at(-1).y, 8);
    assert.equal(bot.air_shut.size, 0);
});

test('nothing cuts in on a slow dig of the roof', async () => {
    // stone dug floating: over seven seconds, and self_preservation leaves a swim alone for six after its last word
    let open = false, left_alone = null;
    const pool = world((x, y, z) => x === 0 && z === 0 && (y === 1 || y === 2) ? 'water' : x === 0 && z === 0 && y === 3 && open ? 'air' : 'stone');
    const at = (pos) => Object.assign(pool(pos), { digTime: () => 7500 });
    const bot = swimmer(at, { digTime: () => 7500 });
    bot.dig = async () => { left_alone = bot.surfacing + 6000 - Date.now(); open = true; bot.entity.position.y = 2; };
    assert.equal(await swimToAir(bot, 20, () => bot.entity.position.y < 2), true);
    assert.ok(left_alone >= 7500, `it is left alone for ${left_alone} ms`);
});

test('it goes down as fast as it goes along: a way that dips takes no longer than was worked out', async () => {
    // down a shaft, along under the rock and up on the other side, with the physics a bot has. Sinking with no key
    // held takes two seconds a block
    const dip = world((x, y, z) => {
        if (z !== 0 || y < 0) return 'stone';
        if (x === 0 || x === 3) return y < 6 ? 'water' : x === 3 ? 'air' : 'stone';
        return x > 0 && x < 3 && y < 2 ? 'water' : 'stone';
    });
    const data = minecraftData('1.21.6');
    const at = (pos) => {
        const block = dip(pos.floored());
        const { id, minStateId } = data.blocksByName[block.name];
        return Object.assign(block, { type: id, stateId: minStateId, metadata: 0, shapes: block.boundingBox === 'block' ? [[0, 0, 0, 1, 1, 1]] : [], getProperties: () => ({ level: 0 }) });
    };
    const keys = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
    const bot = swimmer(at, { version: '1.21.6', jumpTicks: 0, jumpQueued: false, setControlState: (key, on) => { keys[key] = on; } });
    bot.look = async (yaw) => { bot.entity.yaw = yaw; };
    Object.assign(bot.entity, { position: new Vec3(0.5, 4, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, isInWater: true, attributes: {} });
    const physics = Physics(data, { getBlock: at });
    let swum = 0; // in ticks: a busy PC does not make it slower
    const ticks = setInterval(() => { swum++; physics.simulatePlayer(new PlayerState(bot, { ...keys }), { getBlock: at }).apply(bot); }, 50);
    const planned = wayToAir(bot).seconds;
    try {
        assert.equal(await swimToAir(bot, 20, () => at(bot.entity.position.offset(0, 1.62, 0)).name === 'water'), true);
    } finally {
        clearInterval(ticks);
    }
    const took = swum / 20;
    assert.ok(bot.entity.position.x > 3, `it is at ${bot.entity.position}`);
    assert.ok(took < planned + 1.5, `${took} s, and ${planned} were planned`);
});
