// What is sent to an agent on a rung. The commands are data, in plans.json, so that a branch with a better command
// is scored with it: see README.md, "Commands for a rung".

import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { holds } from './_checks.js';

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
export const PLANS = read(path.join(path.dirname(fileURLToPath(import.meta.url)), 'plans.json'));
export const IDLE = 'idle';
const OWN = 'speedrun/ladder-plans.json'; // in the framework's own folder, over the ones here

/** The plans for a rung, best first: the framework's own, then the ones of this suite. */
export function plansFor(rung, dir) {
    const own = dir && existsSync(path.join(dir, OWN)) ? read(path.join(dir, OWN)) : {};
    return [...(own[rung] ?? []), ...(PLANS[rung] ?? [])];
}

export const commandsOf = (plan) => [...new Set(plan.steps.map(step => step.name))];

/**
 * Words of a plan as they are in this course: "$log" a word of its own, "@pool+0,1,0" a place, "@pool.x" one number of
 * it, and "~eye,18" the place 18 blocks from the start toward what a step read out of its report as "eye".
 */
export function fillIn(value, course, abs, read = {}) {
    if (Array.isArray(value)) return value.map(v => fillIn(v, course, abs, read));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [fillIn(k, course, abs), fillIn(v, course, abs, read)]));
    if (typeof value !== 'string') return value;
    const toward = value.match(/^~(\w+),(\d+)$/);
    if (toward) {
        const from = abs(course.start), to = read[toward[1]];
        const [dx, dz] = [to[0] - from[0], to.at(-1) - from[2]], far = Math.hypot(dx, dz) || 1;
        return [Math.round(from[0] + dx / far * toward[2]), from[1], Math.round(from[2] + dz / far * toward[2])];
    }
    const place = value.match(/^@(\w+?)(?:\+(-?\d+),(-?\d+),(-?\d+))?(?:\.([xyz]))?$/);
    if (place) {
        const [, name, dx = 0, dy = 0, dz = 0, axis] = place;
        if (!course.marks?.[name]) throw new Error(`${course.name} has no place "${name}"`);
        const at = abs(course.marks[name].map((v, i) => v + Number([dx, dy, dz][i])));
        return axis ? at['xyz'.indexOf(axis)] : at;
    }
    const whole = value.match(/^\$(\w+)$/); // a word that is all of the value keeps its kind: a number, a list
    if (whole && course.words?.[whole[1]] !== undefined) return course.words[whole[1]];
    return value.replace(/\$(\w+)/g, (all, word) => {
        if (course.words?.[word] === undefined) throw new Error(`${course.name} has no word "${word}"`);
        return course.words[word];
    });
}

/** Block and item checks of a step are written with the same words and places, but in the course's own coordinates. */
const local = (check, course) => fillIn(check, course, (at) => at);

/**
 * goal.plan of every rung. The steps are given in order. One with `until` is given again until that holds, up to
 * `tries` times (4), and is passed over when it holds already. One with `when` is passed over while that does not hold. At the end of the list it starts over, as long as
 * there is time: that stands in for a model that keeps trying.
 */
export async function makePlan(run) {
    // the control: a body that is told to stay where it is, with its reflexes on. What it passes, a rung does not test
    if (run.solution.name === IDLE) return { used: 'idle', next: () => Promise.resolve({ name: 'stay', params: { seconds: run.course.timeout + 60 } }) };
    let names = null; // a busy process answers late: the oldest plan would then be judged in place of the version's own
    for (let i = 0; i < 3 && !names; i++) names = await run.solution.commandNames(run.agent);
    // a plan that says where the ore is, is for agents that can not find it through rock
    const sight = run.solution.options?.sight ?? 'xray';
    const plans = plansFor(run.course.rung, run.solution.dir).filter(p => !p.sight || p.sight === sight);
    // the oldest plan, the last, is for a framework that can not say which commands it has
    const plan = names ? plans.find(p => [...commandsOf(p), ...(p.needs ?? [])].every(name => names.includes(name))) : plans.at(-1);
    if (!plan) return { used: 'none', next: () => Promise.resolve(null) };
    let at = 0, tries = 0, last = null;
    const read = {}; // what steps with `read` found in what their command reported
    const params = (step) => fillIn(step.params ?? {}, run.course, (spot) => run.cell.abs(spot), read);
    const ready = (step) => [...JSON.stringify(step.params ?? {}).matchAll(/"~(\w+),/g)].every(([, name]) => read[name]);
    const can = async (step) => !step.when || await holds(run, local(step.when, run.course)) >= 1;
    return {
        used: plan.plan,
        next: async () => {
            for (const [name, pattern] of Object.entries(last?.read ?? {})) {
                const found = String(run.reports.at(-1)?.[1] ?? '').match(new RegExp(pattern));
                if (found) read[name] = found.slice(1).map(Number);
            }
            last = null;
            for (let looked = 0; looked <= plan.steps.length; looked++) {
                const step = plan.steps[at];
                const most = step.until ? step.tries ?? 4 : 1;
                if (tries < most && ready(step) && await can(step) && !(step.until && await holds(run, local(step.until, run.course)) >= 1)) {
                    tries++;
                    last = step;
                    return { name: step.name, params: params(step) };
                }
                at = (at + 1) % plan.steps.length;
                tries = 0;
            }
            // every step holds and the goal does not: the last is given once more
            const end = plan.steps.findLast(ready);
            return { name: end.name, params: params(end) };
        },
    };
}
