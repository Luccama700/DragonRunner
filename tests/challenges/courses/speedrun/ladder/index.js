// The ladder: 25 rungs from bare hands to the dead dragon. Each is a small arena with a fixed kit, a time limit and
// a check the server answers. What is sent to the agent is in plans.json. See README.md.
//
//   node tests/challenges/courses/run.js --suite speedrun/ladder --solutions base,smelt=C:/work/smelt --tags wood,iron
//
// A rung is { rung, phase, about, size, start, kit, timeout, check, build(b, rng, words) } and may have words and
// marks (what a plan calls "$log" and "@pool"), made from the seed by lay(rng). The same seed lays out the same arena.

import { seeded, hashSeed } from '../../../lib/cell.js';
import { holds } from './_checks.js';
import { makePlan, fillIn } from './_plans.js';
import { RUNGS } from './_rungs.js';

export const settings = {
    title: 'speedrun ladder',
    difficulty: 'easy',  // what the live run plays on
    time: 'noon',
    fatal: true,         // a death on the way is a failed rung
    evaluated: false,    // evaluate.js scores the author's suites. This one is judged by its own lines
    lines: true,         // results.jsonl beside results.json
    apart: true,         // every try in a place of its own, so that nothing an agent remembers of one reaches the next
};

export const PRACTICE = ['p1', 'p2', 'p3']; // to work on
export const UNSEEN = ['u1', 'u2', 'u3'];   // for the last look only: run them with --set heldout, and do not tune to them

/** The rungs laid out from one seed. The first seed's have the bare name, the others name@seed. */
export function rungsOf(seed, { set = 'practice', bare = false } = {}) {
    return RUNGS.map((rung, n) => {
        const rng = seeded(hashSeed(`${seed}|${rung.rung}`));
        const laid = rung.lay?.(rng) ?? {};
        const course = {
            start: rung.start, kit: rung.kit, size: rung.size, ...laid,
            name: bare ? rung.rung : `${rung.rung}@${seed}`, rung: rung.rung, number: n + 1, seed, set,
            tags: [rung.rung, rung.phase, `rung${n + 1}`], about: rung.about, timeout: rung.timeout,
            place: rung.place, travels: rung.travels, settle: rung.settle, modes: rung.modes, setup: rung.setup, calm: true,
        };
        const inside = (at) => at;
        course.kit = fillIn(course.kit ?? [], course, inside);
        const check = fillIn(rung.check, course, inside);
        course.goal = { text: rung.about, check: (run) => holds(run, check), plan: makePlan };
        // the arena is built and measured more than once a run, so what is random in it starts over each time
        course.build = (b) => rung.build(b, seeded(hashSeed(`${seed}|${rung.rung}|build`)), course);
        return course;
    });
}

/** --seed p1,p2 lays out every rung once for each seed. */
export const generate = ({ seed }) => String(seed).split(',').map(s => s.trim()).filter(Boolean)
    .flatMap((s, i, all) => rungsOf(s, { bare: all.length === 1, set: UNSEEN.includes(s) || /unseen/i.test(s) ? 'unseen' : 'practice' }));

export const courses = rungsOf(PRACTICE[0], { bare: true });
