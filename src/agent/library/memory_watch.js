// The thread behind watchProcess in memory_guard.js. It shares nothing with the program but four numbers.
import { workerData } from 'worker_threads';
import { writeSync } from 'fs';

const { armed } = workerData;
const EVERY = 50;
let count = -1, still = 0; // rounds of this thread, not the clock: a PC that sleeps stops both
const end = (why) => {
    try { writeSync(2, why); } catch { /* ended all the same */ }
    process.kill(process.pid, 'SIGKILL');
};
setInterval(() => {
    if (Atomics.load(armed, 0) <= 0) { still = 0; return; }
    const now = Atomics.load(armed, 2);
    still = now === count ? still + 1 : 0;
    count = now;
    if (still * EVERY > Atomics.load(armed, 3)) end(`FROZEN: a program of the model let nothing else run for ${Math.round(still * EVERY / 1000)} s. The process is ended.\n`);
    const mb = process.memoryUsage.rss() / 1048576, limit = Atomics.load(armed, 1);
    if (mb < limit) return;
    end(`MEMORY: the process holds ${Math.round(mb)} MB while a program of the model runs, and ${limit} is the most. It is ended.\n`);
}, EVERY);
