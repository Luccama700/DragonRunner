// The ladder of tests/challenges/courses/speedrun/ladder, as far as it can be checked without a server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nameSolution, solutionDir } from '../challenges/lib/solution.js';
import { holds } from '../challenges/courses/speedrun/ladder/_checks.js';
import { loadSuite, getCourses } from '../challenges/lib/suite.js';
import { voxelize } from '../challenges/lib/cell.js';
import { runJob } from '../challenges/lib/job.js';
import { PLANS, plansFor, fillIn, makePlan } from '../challenges/courses/speedrun/ladder/_plans.js';
import { RUNGS } from '../challenges/courses/speedrun/ladder/_rungs.js';

const abs = (at) => at;
const every = async () => [
    ...(await loadSuite('speedrun/ladder', 'all')).courses,
    ...(await loadSuite('speedrun/ladder', 'main', { seed: 'p2,p3,x1,x2,x3,x4,x5,x6,x7,x8' })).courses,
];

test('every rung of every seed is laid out inside its box, with room to stand at the start', async () => {
    for (const course of await every()) {
        const { grid, problems } = voxelize(course);
        assert.deepEqual(problems, [], course.name);
        if (course.place?.open) continue;
        const [x, y, z] = course.start;
        assert.ok(!grid.has(`${x},${y},${z}`) && !grid.has(`${x},${y + 1},${z}`), `${course.name}: the start is blocked`);
        assert.ok(grid.has(`${x},${y - 1},${z}`), `${course.name}: nothing to stand on`);
    }
});

test('a seed lays out the same arena each time, and another seed a different one', async () => {
    const of = async (seed) => JSON.stringify((await loadSuite('speedrun/ladder', 'main', { seed })).courses.map(c => [c.rung, c.marks, c.words, [...voxelize(c).grid]]));
    assert.equal(await of('p1'), await of('p1'));
    assert.notEqual(await of('p1'), await of('p2'));
});

test('practice and unseen layouts are kept apart', async () => {
    const main = (await loadSuite('speedrun/ladder', 'main')).courses, heldout = (await loadSuite('speedrun/ladder', 'heldout')).courses;
    assert.equal(main.length, RUNGS.length);
    assert.ok(main.every(c => c.set === 'practice') && heldout.every(c => c.set === 'unseen'));
    assert.equal(getCourses([], ['wood'], heldout).length, 3);
});

test('every plan can be filled in on every seed', async () => {
    for (const course of await every()) for (const plan of PLANS[course.rung] ?? []) for (const step of plan.steps) {
        const text = JSON.stringify([fillIn(step.params ?? {}, course, abs, { eye: [30, 40] }), fillIn(step.until ?? {}, course, abs)]);
        assert.ok(!/[@$~]/.test(text), `${course.name}: ${text}`);
    }
});

test('a plan is only used when the framework has its commands', async () => {
    const [course] = getCourses(['eyes'], [], (await loadSuite('speedrun/ladder')).courses);
    const run = (names) => ({ course, agent: 'a', state: {}, reports: [], cell: { abs }, rcon: { run: () => Promise.resolve('Test failed') }, solution: { dir: null, commandNames: () => Promise.resolve(names) } });
    assert.equal((await makePlan(run(['craftRecipe']))).used, 'v0.2.0');
    const none = await makePlan(run(['goTo']));
    assert.equal(none.used, 'none');
    assert.equal(await none.next(), null);
    assert.ok(plansFor('eyes', null).length);
});

test('a step is given again until it holds, then the next one', async () => {
    const [course] = getCourses(['eyes'], [], (await loadSuite('speedrun/ladder')).courses);
    let powder = 0;
    const rcon = { run: (c) => Promise.resolve(powder && /blaze_powder/.test(c) ? 'Test passed, count: 2' : 'Test failed') };
    const plan = await makePlan({ course, agent: 'a', state: {}, cell: { abs }, rcon, reports: [], solution: { dir: null, commandNames: () => Promise.resolve(null) } });
    assert.equal((await plan.next()).params.recipe_name, 'blaze_powder');
    assert.equal((await plan.next()).params.recipe_name, 'blaze_powder');
    powder = 1;
    assert.equal((await plan.next()).params.recipe_name, 'ender_eye');
});

test('a step can read a place out of a report, and the next one goes that way', async () => {
    const [course] = getCourses(['stronghold'], [], (await loadSuite('speedrun/ladder')).courses);
    const reports = [], rcon = { run: () => Promise.resolve('Test failed') };
    const plan = await makePlan({ course, agent: 'a', state: {}, reports, cell: { abs }, rcon, solution: { dir: null, commandNames: () => Promise.resolve(null) } });
    assert.equal((await plan.next()).name, 'useOn');
    reports.push([1, 'Used ender_eye.']);
    assert.equal((await plan.next()).name, 'entities');
    reports.push([2, 'NEARBY_ENTITIES\n- entities: 1 eye_of_ender(s): id 31 at (35, 12, 25), 13 away']);
    const go = await plan.next();
    assert.deepEqual([go.name, go.params.target.block_loc], ['goTo', [43, 3, 25]]);
});

test('a framework in any folder, with a plan of its own, is given that plan first', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ladder-'));
    try {
        mkdirSync(path.join(dir, 'speedrun'));
        writeFileSync(path.join(dir, 'speedrun/ladder-plans.json'), JSON.stringify({ eyes: [{ plan: 'mine', steps: [{ name: 'makeEyes' }] }] }));
        assert.equal(nameSolution(`mine=${dir}`), 'mine');
        assert.equal(solutionDir('mine'), path.resolve(dir));
        assert.notEqual(solutionDir(nameSolution('base')), solutionDir('mine'));
        const [course] = getCourses(['eyes'], [], (await loadSuite('speedrun/ladder')).courses);
        const used = async (names) => (await makePlan({ course, agent: 'a', state: {}, reports: [], cell: { abs }, rcon: null, solution: { dir: solutionDir('mine'), commandNames: () => Promise.resolve(names) } })).used;
        assert.equal(await used(['makeEyes', 'craftRecipe']), 'mine');
        assert.equal(await used(['craftRecipe']), 'v0.2.0');
    } finally { rmSync(dir, { recursive: true }); }
});

test('an arena that begins without its crystals is an error, not a failed try', async () => {
    const run = (left) => ({ rcon: { run: () => Promise.resolve(left ? `Test passed, count: ${left}` : 'Test failed') }, cell: { abs }, course: { size: [9, 9, 9] }, state: {} });
    await assert.rejects(holds(run(0), { gone: 'end_crystal' }), /to begin with/);
    assert.equal(await holds(run(3), { gone: 'end_crystal' }), 0);
});

test('piglins count as traded with only when what they give was picked up', async () => {
    const has = {};
    const rcon = { run: (c) => { const item = c.split(' ').at(-1), n = / container\.\* /.test(c) ? has[item] ?? 0 : 0; return Promise.resolve(n ? `Test passed, count: ${n}` : 'Test failed'); } };
    const run = { rcon, agent: 'a', state: {}, cell: { abs }, course: { kit: [['gold_ingot', 16]] } };
    has.gold_ingot = 16;
    assert.equal(await holds(run, { traded: { gold_ingot: 6 } }), 0);
    Object.assign(has, { gold_ingot: 10, netherrack: 3 });
    assert.ok(await holds(run, { traded: { gold_ingot: 6 } }) < 1); // gold thrown away and the ground dug up
    has.string = 4;
    assert.equal(await holds(run, { traded: { gold_ingot: 6 } }), 1);
});

test('the dragon that counts is the one of this try', async () => {
    let reply = 'No entity was found';
    const asked = [], run = { rcon: { run: (c) => { asked.push(c); return Promise.resolve(reply); } }, state: {} };
    await assert.rejects(holds(run, { slain: 'ender_dragon' }), /to begin with/);
    reply = 'Ender Dragon has the following entity data: 100.0f';
    assert.equal(await holds(run, { slain: 'ender_dragon' }), 0);
    reply = 'Ender Dragon has the following entity data: 0.0f';
    assert.equal(await holds(run, { slain: 'ender_dragon' }), 1);
    const dying = { rcon: { run: (c) => Promise.resolve(`Ender Dragon has the following entity data: ${c.endsWith('DragonPhase') ? '9' : '1.0f'}`) }, state: { full: 100 } };
    assert.equal(await holds(dying, { slain: 'ender_dragon' }), 1);
    const gone = (health) => ({ rcon: { run: () => Promise.resolve('No entity was found') }, state: { full: 100, health, tag: 'x' } });
    for (const [left, passes] of [[8, 1], [60, 0.4]]) { // unloaded, or healed out of sight, is not dead
        const run = gone(left);
        await holds(run, { slain: 'ender_dragon' });
        assert.equal(await holds(run, { slain: 'ender_dragon' }), passes);
    }
    const tags = asked.filter(c => c.startsWith('data get')).map(c => c.match(/tag=(\w+)/)[1]);
    assert.ok(tags.every(tag => tag === run.state.tag && tag !== 'ch_dragon')); // an old one may still have that
    assert.ok(asked.some(c => c === `kill @e[type=ender_dragon,tag=!${run.state.tag}]`));
    const setup = RUNGS.find(r => r.rung === 'dragon').setup;
    assert.ok(setup.findIndex(c => /^kill @e\[type=!player/.test(c)) < setup.findIndex(c => /^summon ender_dragon .*ch_dragon/.test(c)));
});

test('a silent server is not an arena without crystals', async () => {
    const run = { rcon: { run: () => Promise.resolve('') }, cell: { abs }, course: { size: [9, 9, 9] }, state: { first: 3 } };
    await assert.rejects(holds(run, { gone: 'end_crystal' }), /no count/);
});

test('the control body only stays, on every rung', async () => {
    for (const course of (await loadSuite('speedrun/ladder')).courses) {
        const plan = await makePlan({ course, solution: { name: 'idle' } });
        assert.equal(plan.used, 'idle');
        assert.equal((await plan.next()).name, 'stay');
    }
});

test('places in the End lie apart from each other, and from both the island and the outer ones', () => {
    const spots = RUNGS.find(r => r.rung === 'pearls').place.spots;
    assert.ok(spots.length >= 24);
    for (const [i, a] of spots.entries()) {
        const far = Math.hypot(Math.max(Math.abs(a[0]), Math.abs(a[0] + 48)), Math.max(Math.abs(a[2]), Math.abs(a[2] + 48)));
        assert.ok(far < 1000 && Math.min(Math.abs(a[0]), Math.abs(a[0] + 48)) >= 300, String(a));
        for (const b of spots.slice(i + 1)) assert.ok(Math.max(Math.abs(a[0] - b[0]), Math.abs(a[2] - b[2])) >= 128, `${a} and ${b}`);
    }
});

test('a try that meets its goal and dies in the same moment is failed', async () => {
    let asked = 0;
    const rcon = { run: (c) => Promise.resolve(/^tp /.test(c) ? 'Teleported' : /Pos$/.test(c) ? 'data: [0.5d, 3.0d, 0.5d]' : /Health$/.test(c) ? 'data: 20.0f'
        : /players get a pf_deaths/.test(c) ? `a has ${asked++ ? 1 : 0} [pf_deaths]` : /players get/.test(c) ? 'a has 0 [x]' : '') }; // dead from the second look on
    const cell = { rcon, abs, lobby: [0, 9, 0], build: () => Promise.resolve([]), killEntities: () => Promise.resolve() };
    const solution = { name: 's', inGame: () => true, command: () => Promise.resolve({}) };
    let looks = 0;
    const course = { name: 'c', size: [9, 9, 9], start: [0, 3, 0], timeout: 20, settle: 0, fatal: true, goal: { check: () => Promise.resolve(looks++ ? 1 : 0), plan: () => Promise.resolve({ next: () => Promise.resolve({ name: 'stay' }) }) } };
    const result = await runJob({ course, repeat: 0, solution, agent: 'a', cell, template: { entities: [] } });
    assert.deepEqual([result.success, result.deaths, result.hp_left], [false, 1, 0]);
    assert.match(result.note, /died/);
});
