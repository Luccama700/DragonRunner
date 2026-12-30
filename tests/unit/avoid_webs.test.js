import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { avoidWhy, guardMoves, keepOffTick, leaveZone, noteKeepOff, retarget, shouldLeave, stepCost, wayOut, zoneAt, SPAWNER_NEAR, WEB_NEAR } from '../../src/agent/library/keep_off.js';
import { seenOres } from '../../src/agent/library/search.js';

const IDS = { stone: 1, cobweb: 2, spawner: 3, coal_ore: 4, nether_bricks: 5, end_portal_frame: 6, air: 0 };
const key = (p) => `${p.x},${p.y},${p.z}`;

// a world of air over a floor at y 63, with what is put into it. All of it counts as seen: the search is the bot's own
function worldBot({ feet = new Vec3(0, 64, 0), blocks = [], mobs = {} } = {}) {
    const put = new Map(blocks.map(([name, x, y, z]) => [`${x},${y},${z}`, { name, position: new Vec3(x, y, z) }]));
    const bot = {
        output: '', interrupt_code: false, entity: { position: feet.offset(0.5, 0, 0.5), onGround: true }, game: { dimension: 'overworld' },
        registry: { blocksByName: Object.fromEntries(Object.entries(IDS).map(([name, id]) => [name, { id, name }])) },
        blockAt: (at) => {
            const cell = at.floored(), block = put.get(key(cell)), name = block?.name ?? (cell.y < 64 ? 'stone' : 'air');
            const mob = name === 'spawner' ? mobs[key(cell)] : null;
            return { name, position: cell, boundingBox: name === 'air' || name === 'cobweb' ? 'empty' : 'block', blockEntity: mob ? { SpawnData: { entity: { id: `minecraft:${mob}` } } } : undefined };
        },
        findBlocks: ({ matching, maxDistance, count }) => {
            const ids = [].concat(matching), me = bot.entity.position;
            return [...put.values()].filter(block => ids.includes(IDS[block.name]) && block.position.distanceTo(me) <= maxDistance)
                .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me)).slice(0, count).map(block => block.position);
        },
        put,
    };
    return bot;
}

// the cheapest way over the floor at y 64 as the pathfinder counts it: a step is 1 and what stepCost adds, a web is a wall, over 100 no step
function way(bot, from, to, { fits = () => true } = {}) {
    const cost = stepCost(bot) ?? (() => 0), best = new Map([[key(from), 0]]), came = new Map(), open = [from];
    while (open.length) {
        open.sort((a, b) => best.get(key(a)) - best.get(key(b)));
        const cell = open.shift();
        if (cell.equals(to)) break;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const next = cell.offset(dx, 0, dz), step = 1 + cost({ position: next });
            if (Math.abs(next.x) > 30 || Math.abs(next.z) > 30 || !fits(next) || bot.blockAt(next).name === 'cobweb' || step > 100) continue;
            const total = best.get(key(cell)) + step;
            if (total < (best.get(key(next)) ?? Infinity)) { best.set(key(next), total); came.set(key(next), cell); open.push(next); }
        }
    }
    if (!best.has(key(to))) return null;
    const cells = [to];
    while (came.has(key(cells[0]))) cells.unshift(came.get(key(cells[0])));
    return cells;
}

test('a web in the way: the walk goes round it, and no nearer than 3 blocks', () => {
    const bot = worldBot({ blocks: [['cobweb', 6, 64, 0]] });
    assert.equal(noteKeepOff(bot), true);
    const web = new Vec3(6, 64, 0), cells = way(bot, new Vec3(0, 64, 0), new Vec3(12, 64, 0));
    assert.ok(cells, 'there is a way');
    assert.ok(cells.every(cell => cell.distanceTo(web) > WEB_NEAR), 'no step within 3 of the web');
    // the movements get the cost once, however often they are set, and none in the End
    const moves = { exclusionAreasStep: [] };
    guardMoves(bot, moves); guardMoves(bot, moves);
    assert.equal(moves.exclusionAreasStep.length, 1);
    assert.ok(moves.exclusionAreasStep[0]({ position: new Vec3(6, 64, 2) }) > 0);
    assert.equal(moves.exclusionAreasStep[0]({ position: new Vec3(6, 64, 5) }), 0);
    bot.game.dimension = 'the_end';
    assert.equal(guardMoves(bot, moves).exclusionAreasStep.length, 0);
});

test('one stray web does not stop the bot: with no way round it still walks, past the web and not through it', () => {
    const bot = worldBot({ blocks: [['cobweb', 6, 64, 1]] });
    noteKeepOff(bot);
    // a passage two wide: the web hangs in one half of it
    const cells = way(bot, new Vec3(0, 64, 0), new Vec3(12, 64, 0), { fits: (cell) => cell.z === 0 || cell.z === 1 });
    assert.ok(cells, 'the way is not refused');
    assert.ok(!cells.some(cell => bot.blockAt(cell).name === 'cobweb'));
    // and a goal beside the web is moved back from it, not refused
    const moved = retarget(bot, new Vec3(6, 64, 0));
    assert.ok(moved && !avoidWhy(bot, moved.to));
    assert.match(bot.output, /^AVOID: the goal \(6, 64, 0\) is not gone to/);
});

test('a field of webs is gone round whole', () => {
    const webs = [];
    for (let x = 5; x <= 8; x++) for (let z = -3; z <= 3; z++) if ((x + z) % 2 === 0) webs.push(['cobweb', x, 64, z]);
    const bot = worldBot({ blocks: webs });
    noteKeepOff(bot);
    assert.equal(bot.web_cells.size, webs.length);
    const cells = way(bot, new Vec3(0, 64, 0), new Vec3(14, 64, 0));
    assert.ok(cells);
    assert.ok(cells.every(cell => !avoidWhy(bot, cell)), 'no step in the field or within 3 of it');
    // ore in the field is no target
    assert.match(avoidWhy(bot, new Vec3(6, 63, 0)), /cobweb/);
    // a web that is cut is forgotten
    bot.put.clear();
    noteKeepOff(bot);
    assert.equal(bot.web_cells.size, 0);
});

test('coal beside a cave spider spawner is skipped, and other coal is taken', () => {
    const bot = worldBot({ feet: new Vec3(0, 40, 0), blocks: [['spawner', 6, 40, 0], ['coal_ore', 4, 40, 0], ['coal_ore', 5, 41, 1], ['coal_ore', 40, 40, 0]], mobs: { '6,40,0': 'cave_spider' } });
    const found = seenOres(bot, ['coal_ore'], 64, 1);
    assert.deepEqual(found.map(key), ['40,40,0']);
    assert.match(bot.output, /AVOID: 2 of the coal_ore seen left alone: within 16 blocks of a cave_spider spawner at \(6, 40, 0\)/);
    // a spawner whose mob is not told, with no fortress about it, is kept away from as well
    const dark = worldBot({ feet: new Vec3(0, 40, 0), blocks: [['spawner', 6, 40, 0], ['coal_ore', 4, 40, 0]] });
    assert.deepEqual(seenOres(dark, ['coal_ore'], 64, 5), []);
    assert.match(dark.output, /unknown mob/);
});

test('a blaze spawner, a spawner in a fortress and the portal room\'s are left as they are', () => {
    const blaze = worldBot({ blocks: [['spawner', 6, 64, 0], ['coal_ore', 4, 64, 0]], mobs: { '6,64,0': 'blaze' } });
    assert.equal(noteKeepOff(blaze), false);
    assert.equal(zoneAt(blaze, new Vec3(4, 64, 0)), null);
    assert.deepEqual(seenOres(blaze, ['coal_ore'], 64, 5).map(key), ['4,64,0']);
    assert.equal(retarget(blaze, new Vec3(6, 65, 0)), null);
    assert.equal(blaze.output, '');
    // mob not told, nether bricks under it: a fortress
    const fortress = worldBot({ blocks: [['spawner', 6, 64, 0], ['nether_bricks', 6, 63, 0]] });
    noteKeepOff(fortress);
    assert.equal(fortress.spawner_zones.size, 0);
    assert.equal(stepCost(fortress), null);
    // the silverfish spawner by the end portal: the stronghold job stands at it
    const room = worldBot({ blocks: [['spawner', 6, 64, 0], ['end_portal_frame', 10, 64, 0]] });
    noteKeepOff(room);
    assert.equal(room.spawner_zones.size, 0);
    // and a zombie's is not
    const zombie = worldBot({ blocks: [['spawner', 6, 64, 0]], mobs: { '6,64,0': 'zombie' } });
    assert.equal(noteKeepOff(zombie), true);
    assert.match(avoidWhy(zombie, new Vec3(0, 64, 0)), /zombie spawner/);
});

test('already inside the zone: it walks out the way it came first, unless it is being hit', async () => {
    // it comes along a bend, and sees the spawner only when it stands 4 blocks from it
    const bot = worldBot({ feet: new Vec3(30, 64, 10) }), came = [];
    for (let x = 30; x >= 4; x -= 2) { const z = x > 16 ? 10 : 0; came.push(new Vec3(x, 64, z)); bot.entity.position = new Vec3(x + 0.5, 64, z + 0.5); bot.keep_off_ticked = 0; keepOffTick(bot); }
    assert.equal(wayOut(bot), null);
    bot.put.set('0,64,0', { name: 'spawner', position: new Vec3(0, 64, 0) });
    bot.keep_off_ticked = bot.keep_off_looked = 0;
    keepOffTick(bot);
    assert.ok(zoneAt(bot, bot.entity.position.floored()));
    // being hit, the fight comes first
    bot.lastDamageTime = Date.now();
    assert.equal(shouldLeave(bot), false);
    bot.lastDamageTime = Date.now() - 5000;
    assert.equal(shouldLeave(bot), true);
    const walked = [];
    const out = await leaveZone(bot, async (cell) => { walked.push(cell); bot.entity.position = cell.offset(0.5, 0, 0.5); });
    assert.equal(out, true);
    assert.ok(walked.length > 1 && walked.every(cell => came.some(c => c.equals(cell))), 'only cells it came by');
    assert.ok(walked.every((cell, i) => i === 0 || cell.distanceTo(new Vec3(0, 64, 0)) > walked[i - 1].distanceTo(new Vec3(0, 64, 0))), 'each further out');
    assert.ok(bot.entity.position.distanceTo(new Vec3(0, 64, 0)) >= SPAWNER_NEAR);
    assert.match(bot.output, /AVOID: left the way I came/);
    assert.equal(shouldLeave(bot), false);
    // hit on the way, it stops: the reflexes fight
    const hit = worldBot({ feet: new Vec3(30, 64, 0) });
    for (let x = 30; x >= 4; x -= 2) { hit.entity.position = new Vec3(x + 0.5, 64, 0.5); hit.keep_off_ticked = 0; keepOffTick(hit); }
    hit.put.set('0,64,0', { name: 'spawner', position: new Vec3(0, 64, 0) });
    hit.keep_off_looked = 0; noteKeepOff(hit);
    let steps = 0;
    assert.equal(await leaveZone(hit, async () => { steps++; hit.lastDamageTime = Date.now() + 5; }), false);
    assert.equal(steps, 1);
    // and hit in the middle of a leg, the leg is ended: the walk is told to stop
    hit.lastDamageTime = 0; hit.keep_off_left = 0;
    let stopped = 0, end;
    hit.pathfinder = { setGoal: (goal) => { if (goal === null) { stopped++; end(); } } };
    setTimeout(() => { hit.lastDamageTime = Date.now() + 5; }, 50);
    assert.equal(await leaveZone(hit, () => new Promise(resolve => { end = resolve; })), false);
    assert.ok(stopped >= 1);
});
