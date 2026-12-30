// Writes a run's tries as one JSON line each, the form every part of the speedrun evaluation shares:
//   { suite, scene, seed, solution, try, passed, died, seconds, hp_left, detail }
// and beside it: set (practice or unseen), limit (seconds allowed), progress (0 to 1), plan (which commands were
// used), void (why a try does not count: the runner or the server failed, not the framework).

import { writeFileSync } from 'fs';

const LAG_MS = 45; // a tick has 50 ms. Slower than this on average and the game itself ran late

export function writeLines(file, { suite, courses, results, load, run_began, set }) {
    const by_name = new Map(courses.map(course => [course.name, course]));
    const lines = results.filter(row => !row.match).map(row => {
        const course = by_name.get(row.course);
        const during = load.filter(s => s.mspt && s.t <= row.until && s.t >= row.until - row.time - 10).map(s => s.mspt[0]);
        const lag = Math.max(0, ...during);
        const broken = /runner error|build problems/.exec(row.note ?? '')?.[0] ?? (lag > LAG_MS ? `server lag: ${lag.toFixed(0)} ms a tick` : null);
        return {
            suite: suite.name, scene: course.rung ?? row.course, seed: course.seed ?? '-', solution: row.solution, try: row.repeat,
            passed: !!row.success, died: row.deaths > 0, seconds: row.time, hp_left: row.hp_left ?? null, sight: row.sight ?? null,
            detail: row.no_command ? 'no command for it' : String(row.note ?? '').substring(0, 300),
            set: course.set ?? (set === 'heldout' ? 'unseen' : 'practice'), limit: course.timeout, progress: row.progress, plan: row.plan ?? null, damage: row.damage,
            ...(broken && { void: broken }),
        };
    });
    writeFileSync(file, lines.map(line => JSON.stringify(line)).join('\n') + '\n');
}
