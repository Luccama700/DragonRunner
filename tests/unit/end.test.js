import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { walkEyesDown, leaveSilverfishToUs, pitBehind, fightDragon, destroyCrystals, breakOffReason, watchOver, lookAtPillars, pillarsOf, crystalReport, lobAt, OPEN_BREAK_OFF_HEALTH } from '../../src/agent/library/end.js';
import { getSkillSignatures } from '../../src/agent/library/index.js';
import { isHostile } from '../../src/agent/library/mobs.js';
import { eyeLine, strongholdCorners, crossing, inStrongholdRing, windOf, arrowArc, perchedParts, nearestIn, lobArc, wayOutOfClouds, ringWay, nearestToMiddle, MIDDLE_KEEP_OFF, PILLARS, PHASE } from '../../src/agent/library/end_math.js';

/** A throw at a corner as the client sees it: 12 blocks along the line, off by what the server's rounding leaves. */
function throwAt(corner, from, off = 0.0001) {
    const d = Math.hypot(corner.x - from.x, corner.z - from.z);
    const ux = (corner.x - from.x) / d, uz = (corner.z - from.z) / d;
    return eyeLine(from, { x: from.x + ux * 11 - uz * off, z: from.z + uz * 11 + ux * off });
}

test('two throws a short walk apart give the very chunk of the stronghold', () => {
    let certain = 0;
    for (let i = 0; i < 200; i++) {
        const angle = i * 0.7, r = 1400 + (i * 37) % 1300;
        const corner = { x: Math.round(Math.cos(angle) * r / 16) * 16, z: Math.round(Math.sin(angle) * r / 16) * 16 };
        const from = { x: (i * 53) % 400 - 200 + 0.37, z: (i * 91) % 400 - 200 + 0.81 };
        const d = Math.hypot(corner.x - from.x, corner.z - from.z);
        const aside = { x: from.x - (corner.z - from.z) / d * 40, z: from.z + (corner.x - from.x) / d * 40 };
        const found = strongholdCorners([throwAt(corner, from), throwAt(corner, aside, -0.0001)]);
        assert.ok(found.some(c => c.x === corner.x && c.z === corner.z), `lost the corner ${corner.x}, ${corner.z}`);
        if (found.length === 1) certain++;
    }
    assert.ok(certain > 180, `only ${certain} of 200 came down to one corner`);
});

test('one throw already leaves few places, all on its line and in a ring', () => {
    const corner = { x: -1328, z: 912 }, from = { x: 12.4, z: -88.6 };
    const found = strongholdCorners([throwAt(corner, from)]);
    assert.ok(found.some(c => c.x === corner.x && c.z === corner.z));
    assert.ok(found.every(c => inStrongholdRing(c.x, c.z)));
    assert.ok(found.length < 6, `${found.length} places`);
});

test('nothing is made up from lines that do not agree, and an eye that did not fly is no line', () => {
    assert.equal(strongholdCorners([throwAt({ x: 1600, z: 0 }, { x: 0, z: 0 }), throwAt({ x: -1600, z: 0 }, { x: 0, z: 50 })]).length, 0);
    assert.equal(eyeLine({ x: 0, z: 0 }, { x: 0.2, z: 0.1 }), null);
});

test('two lines cross where they cross, and not when they run alike', () => {
    const at = crossing(eyeLine({ x: 0, z: 0 }, { x: 10, z: 10 }), eyeLine({ x: 100, z: 0 }, { x: 100, z: 12 }));
    assert.ok(Math.abs(at.x - 100) < 1e-6 && Math.abs(at.z - 100) < 1e-6);
    assert.equal(crossing(eyeLine({ x: 0, z: 0 }, { x: 10, z: 0 }), eyeLine({ x: 0, z: 5 }, { x: 10, z: 0 + 5 })), null);
});

test('the winds are the ones of the game: north is -z, east is +x', () => {
    assert.deepEqual([[0, -1], [1, 0], [0, 1], [-1, 0], [1, -1]].map(([x, z]) => windOf(x, z)), ['north', 'east', 'south', 'west', 'north-east']);
});

test('an arrow is aimed at every pillar top from the ground, and not through what stops it', () => {
    const open = () => false;
    for (const height of [76, 85, 94, 103]) for (const far of [25, 40, 50]) {
        const arc = arrowArc({ x: 0, y: 63.6, z: 0 }, { x: far, y: height + 2, z: 0 }, open);
        assert.ok(arc, `no shot at ${height} from ${far}`);
        assert.ok(arc.pitch > 0 && Math.abs(arc.yaw + Math.PI / 2) < 1e-9);
    }
    // a wall of bars all round it stops every shot, and one with a hole in the side to the bow does not
    const cage = (hole) => (x, y) => Math.abs(x - 40) >= 2 && Math.abs(x - 40) < 2.6 && y < 83 && !(hole && x < 40 && y > 79);
    const roof = (hole) => (x, y, z) => cage(hole)(x, y, z) || (Math.abs(x - 40) < 2.6 && y >= 83 && y < 84);
    const eye = { x: 0, y: 63.6, z: 0 }, crystal = { x: 40, y: 81, z: 0 };
    assert.equal(arrowArc(eye, crystal, roof(false)), null);
    assert.ok(arrowArc(eye, crystal, roof(true)));
});

test('the head of a sitting dragon is six and a half blocks out from it, where its yaw points', () => {
    const [head, neck, body] = perchedParts(100, { x: 0.5, y: 67, z: 0.5 }, 0);
    assert.deepEqual([head.id, neck.id, body.id], [101, 102, 103]);
    assert.ok(Math.abs((head.min.z + head.max.z) / 2 - 7) < 1e-9 && head.min.y === 66);
    assert.equal(nearestIn(head, { x: 0.5, y: 64, z: 6.8 }).distance, 2);
});

test('a walk with an enderman about keeps its eyes on the ground, and what is looked at on purpose is still looked at', () => {
    const looks = [];
    const at = (x) => ({ x, distanceTo: (p) => Math.abs(p.x - x) });
    const bot = { on() {}, look: (yaw, pitch) => { looks.push(pitch); }, entity: { position: at(0) }, entities: { 1: { name: 'enderman', position: at(30) } } };
    walkEyesDown(bot);
    bot.look(1, 0);
    bot.look(1, 0.3);
    bot.entities[1].position = at(90);
    bot.look(1, 0);
    assert.ok(looks[0] < -0.5);
    assert.deepEqual(looks.slice(1), [0.3, 0]);
});

test('the dragon is not one of the mobs the reflexes walk at or run from', () => {
    assert.equal(isHostile({ id: 1, name: 'ender_dragon', type: 'mob', metadata: [] }), false);
    assert.equal(isHostile({ id: 2, name: 'zombie', type: 'hostile', metadata: [] }), true);
});

test('three bars by three out of the side of a cage let an arrow from the ground through, and none out does not', () => {
    for (const height of [79, 82]) {
        // a caged pillar as the game builds it: obsidian two blocks round, bars from its top four high, with a lid
        const pillar = (open) => (x, y, z) => {
            const [dx, dy, dz] = [Math.floor(x), Math.floor(y) - height, Math.floor(z)];
            if (y < 62 || (dy < 0 && dx * dx + dz * dz <= 5) || (dy === 0 && dx === 0 && dz === 0)) return true;
            if (Math.max(Math.abs(dx), Math.abs(dz)) > 2 || dy < 0 || dy > 3) return false;
            if (dy < 3 && Math.abs(dx) < 2 && Math.abs(dz) < 2) return false;
            return !(open && dx === 2 && Math.abs(dz) <= 1 && dy <= 2);
        };
        const crystal = { x: 0.5, y: height + 2, z: 0.5 };
        for (const far of [26, 34]) {
            assert.equal(arrowArc({ x: far, y: 63.62, z: 0.5 }, crystal, pillar(false)), null);
            assert.ok(arrowArc({ x: far, y: 63.62, z: 0.5 }, crystal, pillar(true)), `no shot at ${height} from ${far}`);
        }
    }
});

/** A bot in the End that is told to stop at once: enough to see what a skill sets up first and what it says after. */
function stoppedBot(at) {
    const paused = new Set(['unstuck']); // by whoever called the skill
    const during = [];
    return {
        output: '', interrupt_code: true, game: { dimension: 'the_end' }, health: 20, food: 20, entities: {},
        entity: { position: at }, clearControlStates: () => {}, blockAt: () => { during.push([...paused]); return null; }, on: () => {}, removeListener: () => {},
        modes: { pause: (mode) => paused.add(mode), unpause: (mode) => paused.delete(mode), isPaused: (mode) => paused.has(mode) },
        paused, during,
    };
}

test('the fight is not cut short by the modes: it heals by itself, and what was paused before stays paused', async () => {
    const bot = stoppedBot(new Vec3(0, 64, 0));
    bot.interrupt_code = false; // no bedrock pillar in sight, so it ends by itself
    for (const p of pillarsOf(bot)) p.state = 'gone';
    assert.equal(await fightDragon(bot), false);
    for (const mode of ['self_preservation', 'self_defense', 'aggression', 'cowardice', 'unstuck'])
        assert.ok(bot.during[0].includes(mode), `${mode} was not paused`);
    assert.deepEqual([...bot.paused], ['unstuck']);
});

test('no crystal in sight is not no crystal left, when no pillar was near enough for long enough', async () => {
    const bot = stoppedBot(new Vec3(35, 64, 0));
    assert.equal(await destroyCrystals(bot), false, bot.output);
    assert.match(bot.output, /0 of 10 gone\. 10 not seen from near enough to tell/);
});

test('no pit is taken under a breathing dragon that is not dug yet, lies under its breath or before its head', () => {
    const pits = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => ({ side: [a, b], stand: new Vec3(a * 6 + 0.5, 60, b * 6 + 0.5) }));
    const dragon = { yaw: Math.PI / 2, metadata: { 16: 5 }, position: new Vec3(0.5, 66, 0.5) }; // its head is to the east
    const bot = stoppedBot(new Vec3(-17, 62, 0));
    const dug = new Set(['-6', '6']); // the ones to the west and to the east
    bot.blockAt = (p) => ({ boundingBox: dug.has(String(Math.floor(p.x))) ? 'empty' : 'block' });
    assert.deepEqual(pitBehind(bot, pits, dragon)?.side, [-1, 0]);
    bot.entities = { 7: { name: 'area_effect_cloud', position: new Vec3(-8, 60, 4), metadata: { 8: 5 } } };
    assert.equal(pitBehind(bot, pits, dragon), null);
    bot.entities = {};
    assert.equal(pitBehind(bot, pits, { ...dragon, metadata: { 16: 6 } }), null, 'it looks round: its head may come');
    dug.delete('-6');
    assert.equal(pitBehind(bot, pits, dragon), null);
    dug.add('-6');
    bot.health = 9;
    assert.equal(pitBehind(bot, pits, dragon), null);
});

test('silverfish do not end the filling of the portal, and a creeper still gets its answer', () => {
    const bot = stoppedBot(new Vec3(0, 30, 0));
    bot.entities = { 1: { id: 1, name: 'silverfish', type: 'hostile', metadata: [], position: new Vec3(2, 30, 0) } };
    leaveSilverfishToUs(bot);
    assert.ok(bot.paused.has('self_defense') && bot.paused.has('aggression'));
    bot.entities[2] = { id: 2, name: 'creeper', type: 'hostile', metadata: [], position: new Vec3(9, 30, 0) };
    leaveSilverfishToUs(bot);
    assert.ok(!bot.paused.has('self_defense') && !bot.paused.has('aggression'));
});

test('the skills of this part are in the docs the model reads', () => {
    const signatures = getSkillSignatures();
    for (const name of ['locateStronghold', 'openEndPortal', 'enterEndPortal', 'destroyCrystals', 'fightDragon'])
        assert.match(signatures[`skills.${name}`] ?? '', new RegExp(`^skills\\.${name}\\(bot.*\\): \\S`));
});

test('a way across the island goes round the middle, and one that keeps off it goes straight', () => {
    for (let i = 0; i < 400; i++) {
        const a = i * 0.37, b = i * 1.91 + 1, ra = 25 + (i * 7) % 45, rb = 25 + (i * 13) % 45;
        const from = { x: Math.cos(a) * ra, z: Math.sin(a) * ra }, to = { x: Math.cos(b) * rb, z: Math.sin(b) * rb };
        const way = [from, ...ringWay(from, to), to];
        for (let k = 1; k < way.length; k++)
            assert.ok(nearestToMiddle(way[k - 1], way[k]) >= MIDDLE_KEEP_OFF - 1, `leg ${k} from ${JSON.stringify(way[k - 1])} to ${JSON.stringify(way[k])}`);
    }
    assert.deepEqual(ringWay({ x: 40, z: -30 }, { x: 40, z: 30 }), []);
    assert.ok(ringWay({ x: -20, z: -35 }, { x: 22, z: 33 }).length > 2, 'a way from one side of the island to the other goes round');
});

test('the ten pillars are where the game puts them', () => {
    assert.equal(PILLARS.length, 10);
    for (const p of PILLARS) assert.ok(Math.abs(Math.hypot(p.x, p.z) - 42) < 1.5);
});

test('a long command of the End breaks off under 10, and under 14 in the open with the dragon at the bot', () => {
    const botAt = (health, solid, dragon = null) => ({
        health, entity: { position: new Vec3(0.5, 64, 0.5) }, entities: dragon ? { 7: { name: 'ender_dragon', ...dragon } } : {},
        blockAt: (p) => ({ boundingBox: solid(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) ? 'block' : 'empty' }),
    });
    const ground = (x, y) => y < 64;
    const cell = (x, y, z) => !(x === 0 && z === 0 && (y === 64 || y === 65));
    const perched = { position: new Vec3(10, 66, 0), metadata: { 16: PHASE.BREATHING } };
    const strafing = { position: new Vec3(0, 80, 18), metadata: { 16: PHASE.STRAFING } };
    assert.match(breakOffReason(botAt(9, ground)), /health 9/);
    assert.match(breakOffReason(botAt(10, ground)), /health 10/, 'at 10 wake.js would stop it first');
    assert.match(breakOffReason(botAt(9, cell)), /health 9/, 'under 10 closed in or not');
    assert.equal(breakOffReason(botAt(OPEN_BREAK_OFF_HEALTH - 1, ground)), null, 'no dragon');
    assert.match(breakOffReason(botAt(13, ground, perched)), /in the open/);
    assert.match(breakOffReason(botAt(13, ground, strafing)), /in the open/);
    assert.equal(breakOffReason(botAt(13, cell, perched)), null, 'closed in');
    assert.equal(breakOffReason(botAt(13, ground, { ...strafing, position: new Vec3(0, 80, 40) })), null, 'far off');
    assert.equal(breakOffReason(botAt(13, ground, { ...perched, metadata: { 16: PHASE.CIRCLING } })), null, 'flying round');
    assert.equal(breakOffReason(botAt(OPEN_BREAK_OFF_HEALTH, ground, perched)), null);
    assert.equal(breakOffReason(botAt(0, ground)), null, 'dead is no reason');
    // hit a moment ago with nothing in reach to hit back: a fireball shot from far off, the breath, a fall
    const hit = (bot, ago) => Object.assign(bot, { lastDamageTime: Date.now() - ago });
    assert.match(breakOffReason(hit(botAt(13, ground), 1000)), /hurt by what can not be hit back/);
    assert.equal(breakOffReason(hit(botAt(13, cell), 1000)), null, 'closed in');
    assert.equal(breakOffReason(hit(botAt(13, ground), 10000)), null, 'long ago');
    const zombie = { 9: { name: 'zombie', type: 'hostile', position: new Vec3(1.5, 64, 0.5) } };
    assert.equal(breakOffReason(Object.assign(hit(botAt(13, ground), 1000), { entities: zombie })), null, 'what hits it can be hit back');
});

test('the watch stops the walk at once when the bot is hurt or told to stop, and a walk begun after that does not start', async () => {
    const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    for (const how of ['hurt', 'told']) {
        const goals = [];
        const bot = { health: 20, interrupt_code: false, entity: { position: new Vec3(40.5, 64, 0.5) }, entities: {}, blockAt: () => null,
            pathfinder: { setGoal: (goal) => goals.push(goal) }, clearControlStates() {}, on() {}, removeListener() {} };
        const watch = watchOver(bot);
        try {
            await pause(150);
            assert.equal(watch.stopped(), false, how);
            if (how === 'hurt') bot.health = 8; else bot.interrupt_code = true;
            await pause(150);
            assert.equal(watch.stopped(), true, how);
            assert.deepEqual(goals, [null], `${how}: the pathfinder is stopped once, by setGoal(null)`);
            if (how === 'hurt') {
                assert.match(watch.why, /health 8/);
                assert.match(bot.walk_care?.broke_off ?? '', /health 8/, 'goToGoal throws BrokeOff at its start');
                assert.equal(bot.breaking_off, true, 'wake.js leaves the low health to it');
            } else {
                assert.equal(watch.why, null, 'told to stop is not a reason to break off');
                assert.ok(!bot.breaking_off);
            }
        } finally { watch.end(); }
        assert.equal(bot.walk_care, null, how);
        assert.ok(!bot.breaking_off, how);
    }
});

// ---- the crystals ----

/** A bot in the End at a place, with crystals on the pillars of the given numbers in sight; everything is loaded. */
function endBot(at, numbers = [], { dimension = 'the_end', name = () => 'air' } = {}) {
    const bot = {
        game: { dimension }, health: 20, output: '', entity: { position: new Vec3(at.x, 60, at.z) }, entities: {},
        blockAt: (p) => ({ name: name(p), boundingBox: name(p) === 'air' ? 'empty' : 'block' }),
    };
    bot.show = (list) => { bot.entities = Object.fromEntries(list.map(i => [i + 1, { id: i + 1, name: 'end_crystal', position: new Vec3(PILLARS[i].x + 0.5, 90, PILLARS[i].z + 0.5) }])); };
    bot.show(numbers);
    return bot;
}
/** Looks for `ms` of a clock of its own, ten times a second. */
function look(bot, from, ms = 2000) { for (let t = 0; t <= ms; t += 100) lookAtPillars(bot, from + t); return from + ms; }
const nearTo = (i, out = 30) => ({ x: PILLARS[i].x / 42 * out, z: PILLARS[i].z / 42 * out });

test('a crystal that was seen and then went out of sight is not gone', () => {
    const bot = endBot(nearTo(0), [0]);
    let now = look(bot, 1000);
    assert.equal(pillarsOf(bot)[0].state, 'standing');
    // round to the far side, where the server shows it no more: run 3 said "None is left" here
    bot.entity.position = new Vec3(...Object.values({ x: nearTo(5).x, y: 60, z: nearTo(5).z }));
    bot.show([]);
    now = look(bot, now);
    assert.equal(pillarsOf(bot)[0].state, 'standing');
    assert.equal(pillarsOf(bot)[5].state, 'gone', 'near it for two seconds, and nothing on it');
    assert.match(crystalReport(bot), /1 standing: at/);
    assert.doesNotMatch(crystalReport(bot), /All 10/);
    // back, and still nothing there
    bot.entity.position = new Vec3(nearTo(0).x, 60, nearTo(0).z);
    look(bot, now);
    assert.equal(pillarsOf(bot)[0].state, 'gone');
});

test('a pillar is not cleared by a glance, nor by the time before a gap, nor in the overworld after a death', () => {
    const bot = endBot(nearTo(0), []);
    look(bot, 1000, 1000);
    assert.equal(pillarsOf(bot)[0].state, 'unknown', 'a second is not enough: the crystal may not have been sent yet');
    lookAtPillars(bot, 9000);
    assert.equal(pillarsOf(bot)[0].state, 'unknown', 'the clock starts again after a gap');
    bot.show([0]);
    look(bot, 9100, 300);
    // it dies and wakes up in the overworld: no crystal in sight there, and none is gone for it
    bot.game.dimension = 'overworld';
    bot.show([]);
    look(bot, 9500, 5000);
    assert.equal(pillarsOf(bot)[0].state, 'standing');
    assert.match(crystalReport(bot), /not seen from near enough/);
});

test('only when every pillar is known to be empty the report says that all are gone', () => {
    const bot = endBot({ x: 0, z: 0 }, [3]);
    look(bot, 1000);
    assert.match(crystalReport(bot), /^Crystals: 9 of 10 gone\. 1 standing: at /);
    bot.show([]);
    look(bot, 3100);
    assert.equal(crystalReport(bot), 'All 10 crystals are gone.');
});

test('destroyCrystals in the overworld says what is known and never that none is left', async () => {
    const bot = endBot({ x: 0, z: 0 }, [2, 3]);
    look(bot, 1000);
    bot.game.dimension = 'overworld'; bot.entities = {};
    assert.equal(await destroyCrystals(bot), false);
    assert.match(bot.output, /2 standing/);
});

test('fightDragon does not begin while a crystal is known to stand, and says which', async () => {
    const bot = endBot({ x: 17, z: 0 }, [2]);
    bot.modes = { pause() {}, unpause() {}, isPaused: () => false };
    look(bot, Date.now() - 2000);
    assert.equal(await fightDragon(bot, 1), false);
    assert.match(bot.output, /Did not begin\. Crystals: \d of 10 gone.*1 standing: at/);
});

/** The game's own arithmetic for one arrow, flown through a cage of bars: the crystal's feet at 0, 0, 0 of it. */
function flies(eye, yaw, pitch) {
    let v = { x: -Math.sin(yaw) * Math.cos(pitch) * 3, y: Math.sin(pitch) * 3, z: -Math.cos(yaw) * Math.cos(pitch) * 3 }, p = { x: eye.x, y: eye.y - 0.1, z: eye.z };
    const near = (n) => Math.abs(n - Math.round(n)) < 1 / 16;
    for (let t = 0; t < 150; t++) {
        for (let i = 1; i <= 60; i++) {
            const [x, y, z] = [p.x + v.x * i / 60, p.y + v.y * i / 60, p.z + v.z * i / 60];
            if (Math.abs(x) < 1.3 && Math.abs(z) < 1.3 && y > -0.3 && y < 2.3) return true;
            const inside = Math.abs(x) < 2.07 && Math.abs(z) < 2.07;
            if (inside && y >= 2 && y < 3 && (near(x) || near(z))) return false; // the roof: a grid of thin bars
            if (inside && y >= -1 && y < 2 && (Math.abs(x) > 1.93 || Math.abs(z) > 1.93)) return false; // the sides
            if (inside && y < -1) return false; // the pillar
        }
        p = { x: p.x + v.x, y: p.y + v.y, z: p.z + v.z };
        v = { x: v.x * 0.99, y: v.y * 0.99 - 0.05, z: v.z * 0.99 };
    }
    return false;
}

test('a lob from the ground comes down on a crystal through the roof of its cage', () => {
    let hits = 0, tries = 0;
    for (const far of [6, 13, 20, 34]) for (const under of [17, 25]) for (let i = 0; i < 12; i++) {
        const angle = i * 0.55, eye = { x: Math.cos(angle) * far, y: 1.62 - under, z: Math.sin(angle) * far };
        const aim = lobArc(eye, { x: 0, y: 0, z: 0 });
        assert.ok(aim && aim.descent > 60, `none from ${far} off`);
        // off by what the bow adds, a little to each side: straight down the middle there is a bar
        for (const off of [0.004, -0.004]) { tries++; if (flies(eye, aim.yaw + off, aim.pitch + off / 2)) hits++; }
    }
    assert.ok(hits / tries > 0.5, `${hits} of ${tries}`);
    assert.equal(lobArc({ x: 100, y: -20, z: 0 }, { x: 0, y: 0, z: 0 }), null, 'too far to come down steeply');
});

test('the lob goes through bars, and not through a roof of stone over the bot', () => {
    const crystal = { position: new Vec3(20.5, 83, 0.5) };
    const caged = (p) => (Math.abs(p.x - 20) <= 2 && Math.abs(p.z) <= 2 && p.y === 85 ? 'iron_bars' : 'air');
    const feet = new Vec3(0.5, 60, 0.5);
    assert.ok(lobAt(endBot(feet, [], { name: caged }), crystal, feet));
    assert.equal(lobAt(endBot(feet, [], { name: (p) => (p.y === 64 ? 'end_stone' : caged(p)) }), crystal, feet), null);
});

test('out of two clouds the bot runs the way that leaves both, and not over the edge', () => {
    const clouds = [{ x: 0, z: 0, radius: 3 }, { x: 4, z: 0, radius: 3 }], pos = { x: 1.5, z: 0.2 };
    const ends = (yaw) => { for (let d = 0; d < 15; d += 0.1) { const at = { x: pos.x - Math.sin(yaw) * d, z: pos.z - Math.cos(yaw) * d }; if (clouds.every(c => Math.hypot(c.x - at.x, c.z - at.z) > c.radius)) return { ...at, d }; } return null; };
    const out = ends(wayOutOfClouds(pos, clouds, () => true));
    assert.ok(out.d < 4 && Math.abs(out.z) > 2, `ran ${JSON.stringify(out)}`);
    const other = ends(wayOutOfClouds(pos, clouds, (x, z) => z < 1)); // a drop on that side
    assert.ok(other.z < 0);
    assert.equal(wayOutOfClouds(pos, clouds, () => false), null);
});

test('the modes keep a reserve of arrows for the End: at it or under it they shoot only a ghast or a blaze that is hurting the bot', async () => {
    const { mayShootAt, arrowsCarried, ARROW_RESERVE } = await import('../../src/agent/combat.js');
    const now = Date.now();
    const bot = (arrows, hurt_ago) => ({ lastDamageTime: now - hurt_ago, inventory: { slots: [], items: () => [{ name: 'arrow', count: arrows }] } });
    assert.equal(arrowsCarried(bot(17, 0)), 17);
    for (const name of ['skeleton', 'zombie', 'phantom', 'ghast', 'blaze']) {
        assert.equal(mayShootAt(bot(ARROW_RESERVE + 1, 60000), { name }, now), true, `${name}, arrows to spare`);
        assert.equal(mayShootAt(bot(ARROW_RESERVE, 60000), { name }, now), false, `${name}, nothing to spare and not hurt`);
        assert.equal(mayShootAt(bot(10, 1000), { name }, now), name === 'ghast' || name === 'blaze', `${name}, hurt a second ago`);
    }
});
