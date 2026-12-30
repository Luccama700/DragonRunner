// (v5) The tour of a fortress: the planner on made-up floors.
// (v481plus) The test that played the whole tour in the halls of the scene fortress_tour is left out: that scene and the harness's
// `turn` are not in this build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { planTour, tourFortress, tourState, insideCell, pickEnd, VISIT, LEG_MOST, RETRY_MS } from '../../src/agent/library/fortress_tour.js';

const v = (x, y, z) => new Vec3(x, y, z);
const hall = (x1, x2, z, y = 0) => Array.from({ length: x2 - x1 + 1 }, (_, i) => v(x1 + i, y, z));

test('the nearest unwalked floor first, and the leg runs on along the hall, 16 blocks at most', () => {
    const next = planTour({ me: v(0, 0, 0), floors: hall(0, 40, 0), visited: [v(0, 0, 0)] });
    assert.equal(next.first.x, VISIT + 1);
    assert.ok(next.to.x > next.first.x && next.to.x <= LEG_MOST, String(next.to));
    assert.equal(next.to.z, 0);
});

test('a hall is walked to its end before the one behind, and every floor walked ends the tour', () => {
    const floors = [...hall(-30, 30, 0)], visited = [v(0, 0, 0), v(4, 0, 0)];
    const on = planTour({ me: v(6, 0, 0), floors, visited, heading: [1, 0] });
    assert.ok(on.first.x > 6, `on, not back: ${on.first}`);
    const all = hall(-30, 30, 0).filter(c => c.x % 3 === 0);
    assert.equal(planTour({ me: v(0, 0, 0), floors, visited: all }), null);
});

test('a goal that failed is left for two minutes, tried twice more, and then never', () => {
    const floors = hall(6, 8, 0), me = v(0, 0, 0), failed = new Map([[String(v(7, 0, 0)), { times: 1, at: 1000 }]]);
    assert.equal(planTour({ me, floors, visited: [me], failed, now: 2000 }), null);
    assert.ok(planTour({ me, floors, visited: [me], failed, now: 1000 + RETRY_MS + 1 }));
    failed.set(String(v(7, 0, 0)), { times: 3, at: 1000 });
    assert.equal(planTour({ me, floors, visited: [me], failed, now: 1e9 }), null);
});

test('a roof or two walls make a cell an inside one; the top of a hall is none, and what is not known counts as nothing', () => {
    const blocks = new Map(), set = (x, y, z, name = 'nether_bricks') => blocks.set(`${x},${y},${z}`, { name, boundingBox: name.includes('fence') ? 'other' : 'block' });
    const at = (p) => blocks.get(`${p.x},${p.y},${p.z}`) ?? { name: 'air', boundingBox: 'empty' };
    assert.equal(insideCell(at, v(0, 1, 0)), false);
    set(0, 5, 0);
    assert.equal(insideCell(at, v(0, 1, 0)), true, 'a roof');
    set(10, 1, 2, 'nether_brick_fence'); set(10, 1, -2);
    assert.equal(insideCell(at, v(10, 1, 0)), true, 'a bridge with its walls');
    assert.equal(insideCell(at, v(10, 1, 1)), true);
    assert.equal(insideCell(() => null, v(0, 1, 0)), false);
});

test('the state of a tour is made anew far from where it began', () => {
    const bot = {};
    const first = tourState(bot, v(0, 70, 0));
    first.visited.push(v(1, 70, 1));
    assert.equal(tourState(bot, v(50, 70, 0)), first);
    assert.equal(tourState(bot, v(200, 70, 0)).visited.length, 0);
});

test('the tour ends and says why: nothing left, time up, cut six times, a wither skeleton that stays', async () => {
    const base = (more) => ({ now: () => 0, me: () => v(0, 0, 0), spawner: () => null, stopped: () => false, sleep: async () => {}, say: () => {}, floors: () => hall(0, 30, 0),
        hunter: () => null, hurt: () => false, heal: async () => true, seal: async () => {}, shut: () => false, open: async () => {}, walk: async () => null, ...more });
    assert.equal((await tourFortress({}, 1000, base({ floors: () => [] }))).why, 'every floor in sight was walked');
    assert.equal((await tourFortress({}, 0, base({}))).why, 'the time was up');
    assert.match((await tourFortress({}, 1000, base({ walk: async () => 'hurt, health 20 to 15' }))).why, /cut 6 times/);
    let clock = 0;
    const hunted = await tourFortress({}, 1e9, base({ now: () => clock, hunter: () => ({ name: 'wither_skeleton' }), sleep: async (ms) => { clock += ms; } }));
    assert.match(hunted.why, /wither skeleton within 10 blocks stays/);
    assert.ok(clock >= 20000, 'shut in for 20 s first');
    // no way to any of it: each goal fails once and is left, and the tour ends with nothing left
    const stuck = await tourFortress({}, 1000, base({}));
    assert.equal(stuck.why, 'every floor in sight was walked');
    assert.equal((await tourFortress({}, 1000, base({ spawner: () => v(5, 0, 5) }))).found.x, 5);
});

test('(mend 16) a blaze about and no spawner near: the tour goes on, strikes in passing, heals when shot and walks on to the spawner', async () => {
    let me = v(0, 0, 0), legs = 0, blows = 0, heals = 0;
    const io = {
        now: () => 0, me: () => me.clone(), spawner: () => (me.x >= 24 ? v(40, 0, 0) : null), stopped: () => false, sleep: async () => {}, say: () => {}, floors: () => hall(0, 30, 0),
        hunter: () => null, hurt: () => false, heal: async () => { heals++; return true; }, seal: async () => {}, shut: () => false, open: async () => {},
        strike: async () => { blows++; },
        // shot at on the second and third leg: the leg is cut half way, and the tour goes on after it
        walk: async (to, mark) => { legs++; const cut = legs === 2 || legs === 3, end = cut ? Math.round((me.x + to.x) / 2) : to.x; for (let x = me.x; x !== end; x += Math.sign(end - x)) { me = v(x + Math.sign(end - x), 0, 0); mark(); } return cut ? 'hurt, health 20 to 15' : null; },
    };
    const over = await tourFortress({}, 1000, io);
    assert.ok(over.found, `${over.why} at ${me}`);
    assert.equal(heals, 2);
    assert.ok(blows >= legs, 'a blow is tried before each leg');
});

test('(mend 16) from the outer wall, with no inside floor in sight, the tour walks the roofs and rims it sees', async () => {
    let me = v(0, 5, 0), asked_any = false;
    const io = {
        now: () => 0, me: () => me.clone(), spawner: () => (me.x >= 12 ? v(20, 0, 0) : null), stopped: () => false, sleep: async () => {}, say: () => {},
        floors: (any = false) => { if (any) asked_any = true; return any ? hall(0, 14, 0, 5) : []; },
        hunter: () => null, hurt: () => false, heal: async () => true, seal: async () => {}, shut: () => false, open: async () => {},
        walk: async (to, mark) => { me = to.clone(); mark(); return null; },
    };
    const over = await tourFortress({}, 1000, io);
    assert.ok(asked_any && over.found, over.why);
});

test('(tour_ends) the nearest end of the fortress that was seen and not walked, and not one gone for before', () => {
    const me = v(0, 0, 0), visited = hall(0, 20, 0).filter(c => c.x % 3 === 0);
    const floors = [...hall(0, 20, 0), v(40, 0, 0), v(41, 0, 0), v(0, 0, 60), v(-30, 12, 0)];
    assert.deepEqual(pickEnd({ me, floors, visited }), v(40, 0, 0));
    assert.deepEqual(pickEnd({ me, floors, visited, tried: [v(40, 0, 0)] }), v(-30, 12, 0), 'the one beside a tried end is the same end');
    assert.equal(pickEnd({ me, floors: hall(0, 20, 0), visited }), null);
});

test('(tour_ends) every floor near walked and the spawner not found: the tour goes on to an end seen across a gap, and finds it from there', async () => {
    // a hall from 0 to 20, a gap, and the bridge on from 40: no way on foot across, so the legs to it fail and the floors there are barred
    let me = v(0, 0, 0);
    const said = [], far_asked = [];
    const io = {
        now: () => 0, me: () => me.clone(), spawner: () => (me.x >= 40 ? v(60, 0, 0) : null), stopped: () => false, sleep: async () => {}, say: (text) => said.push(text),
        floors: () => [...hall(0, 20, 0), ...hall(40, 50, 0)],
        hunter: () => null, hurt: () => false, heal: async () => true, seal: async () => {}, shut: () => false, open: async () => {},
        walk: async (to, mark) => { if (to.x > 20) return null; for (let x = me.x; x !== to.x; x += Math.sign(to.x - x)) { me = v(x + Math.sign(to.x - x), 0, 0); mark(); } return null; },
        far: async (to) => { far_asked.push(to); me = to.clone(); },
    };
    const bot = {};
    const over = await tourFortress(bot, 1000, io);
    assert.ok(over.found, `${over.why} at ${me}`);
    assert.equal(far_asked.length, 1);
    assert.ok(far_asked[0].x >= 40 && over.ends === 1, String(far_asked[0]));
    assert.match(said.join(' '), /on to an end of the fortress not walked yet, at \(4\d, 0, 0\)/);
    // without the walk to an end (tour_ends off) the same tour ends as it did
    me = v(0, 0, 0);
    const old = await tourFortress({}, 1000, { ...io, far: undefined, spawner: () => null });
    assert.equal(old.why, 'every floor in sight was walked');
});

test('(tour_ends) a second tour of the same fortress does not end at once on the same floors: it goes to the next end', async () => {
    let me = v(0, 0, 0);
    const far_asked = [], bot = {};
    const io = {
        now: () => 0, me: () => me.clone(), spawner: () => null, stopped: () => false, sleep: async () => {}, say: () => {},
        floors: () => [...hall(0, 8, 0), v(40, 0, 0), v(0, 0, 70)],
        hunter: () => null, hurt: () => false, heal: async () => true, seal: async () => {}, shut: () => false, open: async () => {},
        walk: async (to, mark) => { if (to.x <= 8 && to.z === 0) { me = to.clone(); mark(); } return null; },   // no way on foot to the far ones
        far: async (to) => { far_asked.push(to); },   // and it does not get there by the long walk either
    };
    const first = await tourFortress(bot, 1000, io);
    assert.match(first.why, /the 2 ends of it that were seen were gone to/);
    assert.deepEqual(far_asked.map(String), ['(40, 0, 0)', '(0, 0, 70)']);
});

test('(B8) cut by a reflex the tour ends at once: no sleep after the cell, no leg begun, and it says interrupted', async () => {
    const calls = [];
    let cut = false;
    const base = (more) => ({ now: () => 0, me: () => v(0, 0, 0), spawner: () => null, stopped: () => cut, sleep: async () => { calls.push('sleep'); }, say: () => {}, floors: () => hall(0, 30, 0),
        hunter: () => null, hurt: () => false, heal: async () => true, seal: async () => {}, shut: () => false, open: async () => {}, walk: async () => { calls.push('walk'); return null; }, ...more });
    // a wither skeleton near: the cell is closed, and the cut comes while it closes
    const hunted = await tourFortress({}, 1e9, base({ hunter: () => ({ name: 'wither_skeleton' }), seal: async () => { calls.push('seal'); cut = true; } }));
    assert.equal(hunted.why, 'interrupted');
    assert.deepEqual(calls, ['seal'], 'no sleep of 2 s after it, and no walk');
    // the cut comes while it heals, or while it strikes in passing: no leg after it
    for (const more of [{ hurt: () => true, heal: async () => { cut = true; return false; } }, { strike: async () => { cut = true; } }, { shut: () => true, open: async () => { cut = true; } }]) {
        cut = false; calls.length = 0;
        const over = await tourFortress({}, 1e9, base(more));
        assert.equal(over.why, 'interrupted');
        assert.deepEqual(calls, []);
    }
    // and in a leg: the tour is over with that leg, nothing is booked as failed and nothing healed
    cut = false; calls.length = 0;
    const bot = {};
    const in_leg = await tourFortress(bot, 1e9, base({ walk: async () => { calls.push('walk'); cut = true; return 'hurt, health 20 to 15'; }, heal: async () => { calls.push('heal'); return true; } }));
    assert.deepEqual([in_leg.why, calls.join(' ')], ['interrupted', 'walk']);
    assert.equal(bot.fortress_tour.failed.size, 0);
});
