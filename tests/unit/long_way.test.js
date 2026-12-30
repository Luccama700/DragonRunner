// (v5, key long_way) The long way in legs, as r4/v5's long_way.test.js (8a15eede), for tour_ends only.
// (v481plus) No trail is recorded in this build (no noteTrail, no startTrail), so the trail cases build their trail by hand, and one
// case walks with none, as every walk here does. The noteTrail, portalQuicker and scene portal_far cases are left out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wayLeg, longWay, LEG, LONG_MS } from '../../src/agent/library/long_way.js';

const p = (x, z, y = 70) => ({ x, y, z });
/** A trail walked from (0,0) east to (100,0), north... an L: 100 east, then 200 south. (v481plus: the points noteTrail wrote, laid by hand) */
function ell() { const t = []; for (let x = 0; x <= 100; x += 8) t.push(p(x, 0)); for (let z = 8; z <= 200; z += 8) t.push(p(100, z)); return t; }

test('a leg goes along the trail, about 56 blocks of it, back the way it was walked; not across the corner', () => {
    const t = ell(), from = p(100, 200), to = p(0, 0);
    const leg = wayLeg(t, from, to);
    assert.equal(leg.by, 'trail');
    assert.deepEqual([leg.x, leg.z], [100, 144], 'north along the trail, not straight at the portal');
    const corner = wayLeg(t, p(100, 40), to);
    assert.equal(corner.by, 'trail');
    assert.ok(corner.z === 0 && corner.x >= 72 && corner.x <= 92, `40 to the corner and some 16 on, round it: ${corner.x}, ${corner.z}`);
    assert.equal(wayLeg(t, p(30, 0), to).by, 'there', 'within a leg: the place itself');
});

test('with no trail near, a gap in it, or one that does not lead there, the leg goes straight toward the place', () => {
    const to = p(0, 0);
    const line = wayLeg([], p(300, 0), to);
    assert.deepEqual([line.by, line.x, line.z], ['line', 300 - LEG, 0]);
    assert.equal(wayLeg(ell(), p(400, 400), to).by, 'line', 'the bot is far from its trail');
    assert.equal(wayLeg(ell(), p(100, 200), p(-300, -300)).by, 'line', 'the trail never came near that place');
    const gap = ell().filter(q => !(q.x === 100 && q.z > 100 && q.z < 160));
    assert.equal(wayLeg(gap, p(100, 200), to).by, 'line', 'a gap of more than 24 blocks is no way that was walked');
});

/** A body that walks what it is asked, at 4 blocks a second, unless the leg is barred. */
function walker(start, { barred = () => false, trail = [] } = {}) {
    let me = { ...start }, clock = 0;
    const asked = [];
    return {
        asked, at: () => me, clock: () => clock,
        io: {
            me: () => ({ ...me }), now: () => clock, stop: () => '', trail: () => trail,
            leg: async (goal) => { asked.push(goal); if (barred(goal, me)) { clock += 20000; return; } clock += Math.hypot(goal.x - me.x, goal.z - me.z) * 250; me = { x: goal.x, y: goal.y ?? me.y, z: goal.z }; },
        },
    };
}

test('(v481plus) with no trail, as in this build: 300 blocks in straight legs of about 56, there', async () => {
    const w = walker(p(300, 0));
    const over = await longWay(p(0, 0), w.io, { near: 8 });
    assert.equal(over.there, true, over.why);
    assert.equal(over.by_trail, 0);
    assert.ok(w.asked.every(g => g.by === 'line' || g.by === 'there'), JSON.stringify(w.asked.map(g => g.by)));
    assert.ok(over.legs >= 5 && over.legs <= 7, `${over.legs} legs`);
    assert.ok(over.ms < LONG_MS);
});

test('it ends with an honest line only when no leg gets on three times, or when its clock runs out', async () => {
    const stuck = walker(p(300, 0), { barred: () => true });
    const none = await longWay(p(0, 0), stuck.io);
    assert.equal(none.there, false);
    assert.match(none.why, /no leg got on from here, 3 times/);
    assert.equal(none.left, 300);
    const slow = walker(p(3000, 0));
    const late = await longWay(p(0, 0), slow.io);
    assert.match(late.why, /clock of 240 s ran out/);
    assert.ok(late.left < 3000 - 800, `it got on meanwhile: ${late.left} left`);
    const cut = walker(p(300, 0));
    cut.io.stop = () => 'interrupted';
    assert.equal((await longWay(p(0, 0), cut.io)).why, 'interrupted');
});
