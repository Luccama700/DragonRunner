import { test } from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { CASTS, castBlock, castFrame, frameShort, digStill, dropFate, frameCell, frameCost, lavaPools, liquidAim, nearestPortal, openShore, obsidianInReach, poolSpots, portalSite, pourAim, readySpots, safeRoute, safeToStandAt, shoresToDig, uncoverPool } from '../../src/agent/library/obsidian.js';

const EMPTY = ['air', 'cave_air', 'glow_lichen', 'water', 'lava', 'fire', 'nether_portal'];

// a bot in a world described by a function from coordinates to a block name. Liquids are sources
function fakeBot(blockAt) {
    return {
        game: { dimension: 'overworld' },
        blockAt: ({ x, y, z }) => {
            const name = blockAt(x, y, z);
            return { name, metadata: 0, diggable: name !== 'bedrock', boundingBox: EMPTY.includes(name) ? 'empty' : 'block', getProperties: () => ({}) };
        },
    };
}

/** Rock up to y 0 with a pool in it, 7 by 7, whose surface is at y 0. */
const inPool = (x, z) => x >= 0 && x <= 6 && z >= 0 && z <= 6;
const pool = (deep, top = 'lava') => fakeBot((x, y, z) => {
    if (y > 0) return 'air';
    if (!inPool(x, z) || y <= -deep) return 'stone';
    return y === 0 ? top : 'lava';
});
const surface = [];
for (let x = 0; x <= 6; x++) for (let z = 0; z <= 6; z++) surface.push(new Vec3(x, 0, z));

test('a drop is kept on a dry floor, burns over lava, and is saved by water over the block', () => {
    assert.equal(dropFate(pool(1, 'obsidian'), new Vec3(3, 0, 3)), 'dry');
    assert.equal(dropFate(pool(2, 'obsidian'), new Vec3(3, 0, 3)), 'burns');
    const wet = pool(2, 'obsidian');
    const dry_at = wet.blockAt;
    wet.blockAt = (p) => p.y === 1 ? { name: 'water', metadata: 3, boundingBox: 'empty' } : dry_at(p);
    assert.equal(dropFate(wet, new Vec3(3, 0, 3)), 'wet');
    // over a cave there is nothing to catch it
    assert.equal(dropFate(fakeBot((x, y) => y === 0 ? 'obsidian' : 'air'), new Vec3(0, 0, 0)), 'falls');
});

test('obsidian of a lit portal and of a frame the bot built is not mined', () => {
    const lit = fakeBot((x, y, z) => x === 0 && y >= 0 && y <= 3 && z === 2 ? 'obsidian' : x === 1 && y >= 1 && y <= 3 && z === 2 ? 'nether_portal' : y < 0 ? 'stone' : 'air');
    assert.deepEqual(obsidianInReach(lit, new Vec3(0.5, 1.62, 0.5), 'dry'), []);
    const frame = pool(1, 'obsidian');
    const eye = new Vec3(-0.5, 2.62, 3.5);
    const all = obsidianInReach(frame, eye, 'dry');
    assert.ok(all.length >= 10, `${all.length} in reach`);
    frame.portal_frames = [{ dimension: 'overworld', cells: [all[0]] }];
    assert.equal(obsidianInReach(frame, eye, 'dry').length, all.length - 1);
});

test('the place to work a pool from is dry ground beside it with ten blocks in reach', () => {
    const bot = pool(2);
    const [best] = poolSpots(bot, surface, 10, new Vec3(-6, 1, 3));
    assert.ok(best.all >= 11, `${best.all} in reach`);
    assert.ok(!inPool(best.stand.x, best.stand.z));
    assert.equal(best.stand.y, 1);
    assert.ok(safeToStandAt(bot, best.stand, true));
    assert.equal(best.stand.distanceTo(best.pool), Math.SQRT2);
});

test('ready-made obsidian that lies dry comes before a pool as near', () => {
    // lava in the west half and obsidian over rock in the east half
    const bot = fakeBot((x, y, z) => y > 0 ? 'air' : y < 0 || !inPool(x, z) ? 'stone' : x < 3 ? 'lava' : 'obsidian');
    const [best] = poolSpots(bot, surface, 6, new Vec3(3, 1, -4));
    assert.ok(best.dry >= 6, `${best.dry} dry in reach`);
});

test('nothing to stand on beside a pool is no place', () => {
    assert.deepEqual(poolSpots(fakeBot((x, y, z) => y === 0 && inPool(x, z) ? 'lava' : 'air'), surface, 10, new Vec3(0, 1, 0)), []);
});

test('a safe walk goes round lava, and beside it only when there is no other way', () => {
    const bot = fakeBot((x, y, z) => y > 0 ? 'air' : y === 0 && x === 2 && z >= -2 && z <= 2 ? 'lava' : 'stone');
    const path = safeRoute(bot, new Vec3(0, 1, 0), c => c.equals(new Vec3(4, 1, 0)));
    assert.ok(path.every(c => safeToStandAt(bot, c)), path.join(' '));
    const ledge = fakeBot((x, y, z) => y > 0 ? 'air' : y === 0 && z !== 0 ? 'lava' : 'stone');
    assert.equal(safeRoute(ledge, new Vec3(0, 1, 0), c => c.x === 3).length, 3);
    const gap = fakeBot((x, y) => y > 0 ? 'air' : y === 0 && x === 2 ? 'lava' : 'stone');
    assert.equal(safeRoute(gap, new Vec3(0, 1, 0), c => c.x === 4), null);
});

test('a portal goes on flat ground with nothing to dig', () => {
    const site = portalSite(fakeBot((x, y) => y > 0 ? 'air' : 'grass_block'), new Vec3(0, 1, 0));
    assert.equal(site.dig.length, 0);
    assert.equal(site.fill.length, 0);
    assert.equal(site.stand.distanceTo(new Vec3(0, 1, 0)), 0);
});

test('a portal in a tunnel is dug into the wall that has no lava behind it', () => {
    const bot = fakeBot((x, y, z) => z === 0 && (y === 1 || y === 2) ? 'air' : z >= 2 ? 'lava' : 'stone');
    const site = portalSite(bot, new Vec3(0, 1, 0));
    assert.equal(site.into.z, -1);
    assert.ok(site.dig.length > 0 && site.dig.every(c => c.z < 0));
});

test('there is no portal on a ledge over lava or among chests', () => {
    assert.equal(portalSite(fakeBot((x, y, z) => y > 0 ? 'air' : y === 0 && z !== 0 ? 'lava' : 'stone'), new Vec3(0, 1, 0)), null);
    const chest = fakeBot((x, y, z) => y <= 0 ? 'stone' : y === 1 && x === 1 && z === -2 ? 'chest' : 'air');
    const site = { corner: new Vec3(0, 1, -2), along: new Vec3(1, 0, 0), into: new Vec3(0, 0, -1) };
    assert.equal(frameCost(chest, site), null);
});

test('a plant in a corner of the frame is cleared too: no block goes into it, and the side over the corner is put against that block', () => {
    const forest = fakeBot((x, y, z) => y <= 0 ? 'warped_nylium' : y === 1 && x === 3 && z === -2 ? 'glow_lichen' : 'air');
    const site = { corner: new Vec3(0, 1, -2), along: new Vec3(1, 0, 0), into: new Vec3(0, 0, -1) };
    assert.deepEqual(frameCost(forest, site).dig.map(String), ['(3, 1, -2)']);
});

test('a frame that was begun is gone on with', () => {
    const begun = [[4, 1], [5, 1], [3, 2], [3, 3]];
    const bot = fakeBot((x, y, z) => y <= 0 ? 'stone' : z === 3 && begun.some(([bx, by]) => bx === x && by === y) ? 'obsidian' : 'air');
    const site = portalSite(bot, new Vec3(0, 1, 0));
    assert.equal(site.have, 4);
    assert.deepEqual([site.corner.x, site.corner.y, site.corner.z], [3, 1, 3]);
});

test('every block of a frame can be cast from one place on the ground before it, whichever way it faces', () => {
    for (const into of [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]) for (const u of [1, 2]) for (const push of [0, 0.15, -0.15]) {
        const along = into.x ? new Vec3(0, 0, 1) : new Vec3(1, 0, 0);
        const stand = new Vec3(-7, 1, 3);
        const site = { stand, into, along, corner: stand.plus(into.scaled(2)).minus(along.scaled(u)) };
        const placed = new Map();
        const bot = fakeBot((x, y, z) => y <= 0 ? 'stone' : placed.get(`${x} ${y} ${z}`) ?? 'air');
        const put = (c, name) => placed.set(`${c.x} ${c.y} ${c.z}`, name);
        const { wall } = frameCost(bot, site, true);
        assert.equal(wall.length, 12);
        for (const cell of wall) put(cell, 'cobblestone');
        const eye = stand.offset(0.5 + push, 1.62, 0.5 + push);
        const how = `into ${into} from u ${u}, ${push} off`;
        for (const [cell, spring] of CASTS) {
            if (cell[1] === 1) for (const side of [0, 3]) put(frameCell(site, side, 0), 'cobblestone');
            const c = frameCell(site, ...cell), w = frameCell(site, ...spring);
            const side = w.minus(c);
            assert.ok(side.y >= 0 && side.norm() === 1, `the water for ${cell} is beside or over it, not at ${spring}`);
            assert.ok(pourAim(bot, eye, w), `the water for ${cell} can be poured at ${spring}, ${how}`);
            put(w, 'water');
            assert.ok(pourAim(bot, eye, c), `the lava for ${cell} can be poured, ${how}`);
            put(c, 'obsidian');
            assert.ok(liquidAim(bot, eye, w), `the water at ${spring} can be taken back, ${how}`);
            put(w, 'air');
        }
    }
});

test('a walled tunnel that ends at the shore opens it to the pool, and nothing beside', async () => {
    // rock all round, a low cave over the pool, and the bot in its tunnel with a wall of its own towards the lava
    const dug = new Set(), stand = new Vec3(-1, 1, 3), wall = (x, y, z) => x === 0 && z === 3 && (y === 1 || y === 2);
    const bot = fakeBot((x, y, z) => {
        if (dug.has(new Vec3(x, y, z).toString())) return 'air';
        if (y <= 0) return inPool(x, z) && y > -3 ? 'lava' : 'stone';
        if (x === -1 && z === 3 && y <= 2) return 'air';
        return wall(x, y, z) ? 'cobblestone' : inPool(x, z) && y <= 4 ? 'air' : 'stone';
    });
    const cells = surface.map(c => c.offset(0, 0, 0)), dig = (cell) => { dug.add(cell.toString()); return Promise.resolve(); };
    assert.equal(poolSpots(bot, cells, 10, stand).some(spot => spot.stand.equals(stand)), false, 'walled off it is no shore');
    assert.equal(await openShore(bot, stand, cells, dig), true);
    assert.equal(poolSpots(bot, cells, 10, stand).some(spot => spot.stand.equals(stand)), true);
    assert.deepEqual([...dug].sort(), ['(-1, 3, 3)', '(0, 1, 3)', '(0, 2, 3)']);
});

test('a pool under a roof of rock, two blocks straight under the tunnel, is opened from a shore until there is enough', async () => {
    // rock all over but for the tunnel along z 3 with its floor at y 1; the lava stands at y 0 and below, seven by seven
    const dug = new Set(), bot = fakeBot((x, y, z) => {
        if (dug.has(`(${x}, ${y}, ${z})`)) return 'air';
        if (z === 3 && x <= 3 && (y === 2 || y === 3)) return 'air';
        return y <= 0 && y > -3 && inPool(x, z) ? 'lava' : 'stone';
    });
    bot.registry = { blocksByName: { lava: { id: 1 } } };
    bot.entity = { position: new Vec3(3.5, 2, 3.5) };
    bot.findBlocks = () => surface.map(c => c.offset(0, 0, 0));
    assert.equal(lavaPools(bot, 10).length, 0, 'none of it is open');
    const dig = (cell) => { dug.add(cell.toString()); return Promise.resolve(); };
    const go = (cell) => { for (const up of [0, 1]) dug.add(cell.offset(0, up, 0).toString()); bot.entity.position = cell.offset(0.5, 0, 0.5); return Promise.resolve(); };
    const near = (x) => surface.filter(c => c.distanceTo(new Vec3(x, 2, 3)) < 3.5);
    assert.equal(await uncoverPool(bot, near(3), 10, { go, dig, known: () => false }), null, 'over the middle no shore is near');
    assert.equal(dug.size, 0);
    const heard = [-1, 0, 1, 2, 3].flatMap(near); // as it came in
    assert.equal(await uncoverPool(bot, heard, 10, { go, dig, known: () => true }), true);
    const [pool] = lavaPools(bot, 10);
    assert.ok(pool.cells.length >= 10, `${pool.cells.length} sources`);
    assert.ok(poolSpots(bot, pool.cells, 10, bot.entity.position)[0].all >= 5, 'and a shore to take them from');
    assert.ok(![...dug].some(cell => surface.some(c => c.toString() === cell)), 'no lava is dug at');
});

test('two small steps of lava with a strip of rock between them are one pool, two that lie apart are none', () => {
    const at = (x0, y) => [0, 1, 2].flatMap(x => [0, 1].map(z => new Vec3(x0 + x, y, z)));
    for (const [apart, pools] of [[4, 1], [5, 0]]) {
        const all = [...at(0, 1), ...at(apart, 0)], bot = fakeBot((x, y, z) => all.some(c => c.x === x && c.y === y && c.z === z) ? 'lava' : all.some(c => c.x === x && c.y < y && c.z === z) ? 'air' : 'stone');
        bot.registry = { blocksByName: { lava: { id: 1 } } };
        bot.findBlocks = () => all;
        bot.entity = { position: new Vec3(0.5, 3, 4.5) };
        assert.equal(lavaPools(bot, 10).length, pools, `${apart - 3} blocks between them`);
    }
});

test('of lava that lies in steps the level with the most of it is opened, not the small top by the tunnel', async () => {
    // six sources at y 1, and three times as many beside them at y 0. The tunnel comes by on the side of the six
    const lava = (x, y, z) => (y === 1 && x >= 0 && x <= 1 && z >= 0 && z <= 2) || (y <= 0 && y > -3 && x >= -3 && x <= 1 && z >= 0 && z <= 6);
    const dug = new Set(), bot = fakeBot((x, y, z) => dug.has(`(${x}, ${y}, ${z})`) ? 'air' : x === 4 && (y === 2 || y === 3) ? 'air' : lava(x, y, z) ? 'lava' : 'stone');
    bot.registry = { blocksByName: { lava: { id: 1 } } };
    bot.entity = { position: new Vec3(4.5, 2, 1.5) };
    const all = []; for (let x = -3; x <= 1; x++) for (let z = 0; z <= 6; z++) for (let y = -2; y <= 1; y++) if (lava(x, y, z)) all.push(new Vec3(x, y, z));
    bot.findBlocks = () => all;
    const dig = (cell) => { dug.add(cell.toString()); return Promise.resolve(); };
    const go = (cell) => { for (const up of [0, 1]) dug.add(cell.offset(0, up, 0).toString()); bot.entity.position = cell.offset(0.5, 0, 0.5); return Promise.resolve(); };
    const known = (_, cell) => cell.distanceTo(bot.entity.position) < 4;
    assert.equal(await uncoverPool(bot, all.filter(cell => cell.x === 1), 10, { go, dig, known }), true);
    const [pool] = lavaPools(bot, 10);
    assert.ok(pool.cells.length >= 10 && pool.cells.some(cell => cell.y === 0), `${pool.cells.length} sources, on both steps`);
    assert.ok(![...dug].some(cell => all.some(c => c.toString() === cell)), 'no lava is dug at');
});

test('a frame is cast away from the pool, so that its water does not harden the lava', () => {
    const lava = surface.map(c => c.offset(0, 0, 0));
    const site = portalSite(pool(1), new Vec3(-1, 1, 3), 12, lava);
    assert.ok(Math.min(...lava.map(c => c.distanceTo(site.corner))) > 5);
});

test('in rough caves every pour of a cast can be seen, with room to spare, at whatever place is chosen', () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let sites = 0;
    for (let cave = 0; cave < 60; cave++) {
        const world = new Map();
        for (let x = -14; x <= 14; x++) for (let z = -14; z <= 14; z++) {
            const floor = random() < 0.25 ? 1 : 0, roof = 4 + Math.floor(random() * 5), pillar = random() < 0.06;
            for (let y = -2; y <= 11; y++) world.set(`${x} ${y} ${z}`, y <= floor || y >= roof || pillar ? 'deepslate' : random() < 0.02 ? 'glow_lichen' : 'cave_air');
        }
        const bot = fakeBot((x, y, z) => world.get(`${x} ${y} ${z}`) ?? 'deepslate');
        const put = (c, name) => world.set(`${c.x} ${c.y} ${c.z}`, name);
        const site = portalSite(bot, new Vec3(0, 1, 0), 10, [new Vec3(-12, 0, -12)]);
        if (!site) continue;
        sites++;
        for (const cell of site.dig) put(cell, 'air');
        for (const cell of [...site.fill, ...site.wall]) put(cell, 'cobblestone');
        const eye = site.stand.offset(0.5, 1.62, 0.5);
        // a look that goes through a point this near a block may be stopped by it on the server
        const room = (aim, meant = null) => {
            for (let d = 0; d < eye.distanceTo(aim); d += 0.02) for (const [x, y, z] of [[0.04, 0, 0], [-0.04, 0, 0], [0, 0.04, 0], [0, -0.04, 0], [0, 0, 0.04], [0, 0, -0.04]]) {
                const cell = eye.plus(aim.minus(eye).scaled(d / eye.distanceTo(aim))).offset(x, y, z).floored();
                if (!/air|water|lava/.test(bot.blockAt(cell).name) && !meant?.equals(cell)) return false;
            }
            return true;
        };
        const about = (cell, what) => `${what} for ${cell} in cave ${cave}, stand ${site.stand} into ${site.into}`;
        for (const [cell, spring] of CASTS) {
            if (cell[1] > 0) for (const u of [0, 3]) put(frameCell(site, u, 0), 'cobblestone');
            const c = frameCell(site, ...cell), w = frameCell(site, ...spring);
            for (const [what, target, name] of [['water', w, 'water'], ['lava', c, 'obsidian']]) {
                const aim = pourAim(bot, eye, target);
                assert.ok(aim, about(cell, `no pour of ${what}`));
                assert.ok(room(aim, aim.floored()), about(cell, `a grazing pour of ${what}`));
                put(target, name);
            }
            const back = liquidAim(bot, eye, w);
            assert.ok(back && room(back), about(cell, 'the water can not be taken back'));
            put(w, 'air');
        }
    }
    assert.ok(sites >= 40, `a place in ${sites} of 60 caves`);
});

test('the pillars of a ruined portal can be dug from the ground before them', () => {
    // two pillars of three, the left one with nothing under it but the ground two blocks down, and lava under a third
    const pillar = (x, y, z) => z === 0 && (x === 0 || x === 3) && y >= 2 && y <= 4;
    const bot = fakeBot((x, y, z) => pillar(x, y, z) ? 'obsidian' : y > 0 ? 'air' : x > 8 ? 'lava' : 'stone');
    const cells = [0, 3].flatMap(x => [2, 3, 4].map(y => new Vec3(x, y, 0)));
    assert.deepEqual(poolSpots(bot, cells, 10, new Vec3(-4, 1, 3)), []);
    assert.equal(dropFate(bot, cells[0]), 'dry');
    const [best] = readySpots(bot, cells, 10, new Vec3(-4, 1, 3));
    assert.ok(best.dry >= 4, `${best.dry} in reach`);
    assert.ok(safeToStandAt(bot, best.stand));
    assert.equal(best.room, false, 'no water is poured there');
    // hanging over lava, the drop burns on the way
    const over = fakeBot((x, y) => y === 3 ? 'obsidian' : y > 0 ? 'air' : y === 0 ? 'lava' : 'stone');
    assert.equal(dropFate(over, new Vec3(0, 3, 0)), 'falls');
});

test('a block that fell into the frame is not taken for a cast one', async () => {
    const bot = fakeBot((x, y) => y <= 0 ? 'stone' : x === 1 && y === 1 ? 'gravel' : 'air');
    const held = [{ name: 'obsidian', count: 3 }];
    bot.inventory = { items: () => held, slots: held };
    bot.entity = { position: new Vec3(0.5, 1, 2.5), eyeHeight: 1.62 };
    const site = { corner: new Vec3(0, 1, 0), along: new Vec3(1, 0, 0), into: new Vec3(0, 0, -1) };
    assert.equal(await castBlock(bot, site, [1, 0], [2, 0]), false);
});

test('a frame that was begun counts what it lacks, and is not finished from elsewhere', async () => {
    const site = { corner: new Vec3(0, 1, 0), along: new Vec3(1, 0, 0), into: new Vec3(0, 0, -1), stand: new Vec3(1, 1, 2) };
    const cast = new Set(CASTS.slice(0, 6).map(([[u, v]]) => frameCell(site, u, v).toString()));
    const bot = fakeBot((x, y, z) => cast.has(new Vec3(x, y, z).toString()) ? 'obsidian' : y <= 0 ? 'stone' : 'air');
    bot.entity = { position: new Vec3(1.5, 1, 2.5) };
    assert.equal(frameShort(bot), null);
    bot.portal_cast = { dimension: 'overworld', site };
    assert.equal(frameShort(bot), 4);
    bot.entity.position = new Vec3(80, 1, 0);
    assert.equal(frameShort(bot), null);
    bot.entity.position = new Vec3(1.5, 1, 2.5);
    bot.game.dimension = 'the_nether';
    assert.equal(frameShort(bot), null);
});

test('each column of a portal is one place to go in by', () => {
    const gate = [1, 2].flatMap(x => [3, 2, 1].map(y => new Vec3(x, y, 0)));
    const bot = fakeBot((x, y, z) => gate.some(c => c.equals(new Vec3(x, y, z))) ? 'nether_portal' : 'stone');
    Object.assign(bot, { registry: { blocksByName: { nether_portal: { id: 1 } } }, findBlocks: () => gate, entity: { position: new Vec3(0, 1, 2) } });
    assert.deepEqual(nearestPortal(bot, 16).map(String), ['(1, 1, 0)', '(2, 1, 0)']);
});

test('no dig is begun once the bot is interrupted', async () => {
    const bot = fakeBot(() => 'obsidian');
    let digs = 0;
    Object.assign(bot, { entity: { onGround: true }, clearControlStates() {}, equip: async () => { bot.interrupt_code = true; }, digTime: () => 9400, stopDigging() {}, dig: async () => { digs++; } });
    assert.equal(await digStill(bot, new Vec3(0, 0, 0), {}), false);
    assert.equal(digs, 0);
});

test('lavaPools: a cave lake comes before the lakes at the bottom, puddles and closed ones do not count', () => {
    const cells = [];
    const lay = (x0, y, z0, n, open = true) => { for (let i = 0; i < n; i++) cells.push({ at: new Vec3(x0 + i % 4, y, z0 + Math.floor(i / 4)), open }); };
    lay(60, 20, 0, 14);
    lay(0, -55, 0, 40);
    lay(5, 60, 5, 6);
    lay(10, 55, 10, 20, false);
    const bot = fakeBot((x, y, z) => cells.some(c => c.at.x === x && c.at.y === y && c.at.z === z) ? 'lava' : cells.some(c => c.open && c.at.x === x && c.at.y === y - 1 && c.at.z === z) ? 'air' : 'stone');
    bot.registry = { blocksByName: { lava: { id: 1 } } };
    bot.findBlocks = () => cells.map(c => c.at);
    const pools = lavaPools(bot, 10, 128, new Vec3(0, 60, 0));
    assert.deepEqual(pools.map(pool => pool.cells.length), [14, 40]);
    assert.equal(pools[0].near.x, 60);
});

test('shoresToDig: beside a pool in solid rock, never where the body would touch a liquid', () => {
    // a lake of 5 by 5 at y 0 with a hollow of 5 by 5 over it, water in the rock to the west
    const inside = (x, z) => x >= 0 && x <= 4 && z >= 0 && z <= 4;
    const bot = fakeBot((x, y, z) => inside(x, z) && y <= 0 && y > -3 ? 'lava' : inside(x, z) && y > 0 && y < 3 ? 'cave_air' : x === -2 && y === 1 ? 'water' : 'stone');
    const cells = [];
    for (let x = 0; x <= 4; x++) for (let z = 0; z <= 4; z++) cells.push(new Vec3(x, 0, z));
    assert.deepEqual(poolSpots(bot, cells, 10, new Vec3(9, 1, 2)), [], 'no shore as it is');
    const shores = shoresToDig(bot, cells, new Vec3(9, 1, 2), 30);
    assert.equal(shores[0].x, 5);
    assert.ok(shores.every(c => c.y === 1 && !inside(c.x, c.z)));
    assert.ok(!shores.some(c => c.x === -1), 'not beside the water');
});
