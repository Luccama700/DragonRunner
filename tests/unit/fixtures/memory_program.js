// One program for memory_guard.test.js, in a process that ends itself at 700 MB.
import { EventEmitter } from 'node:events';
import { makeCompartment, lockdown } from '../../../src/agent/library/lockdown.js';
import { MemoryCap, capGlobals, watchProcess } from '../../../src/agent/library/memory_guard.js';
import { traceAwaits, makeTracer } from '../../../src/agent/library/progress.js';
import { makeMembrane } from '../../../src/agent/library/membrane.js';

const STEP = 5 * 1048576;
const PROGRAMS = {
    'one at once': `new Uint8Array(300 * 1048576);`,
    'as a word': `new Uint8Array('314572800');`,
    'frozen': `return /^(a+)+$/.test('a'.repeat(60) + '!');`,
    'many small': `const kept = []; while (true) kept.push(new Float64Array(${STEP} / 8).fill(1));`,
    'from': `const kept = []; while (true) kept.push(Uint8Array.from({ length: 500000 }));`,
    'resizable': `new ArrayBuffer(8, { maxByteLength: 300 * 1048576 });`,
    'slices': `const one = new Uint8Array(${STEP}).fill(1), kept = []; while (true) { kept.push(one.slice()); step(); }`,
    // a callback of a builtin: no loop of its own, and slice asks nobody
    'no loop': `const one = new Uint8Array(${STEP}).fill(1); return Array.from({ length: 1000 }, () => { step(); return one.slice(); }).length;`,
    'ordinary': `const a = new Uint8Array([1, 2, 3]), b = new Float32Array(new ArrayBuffer(16)); return 'fine ' + a.reduce((x, y) => x + y) + ' ' + b.length + ' ' + (a instanceof Uint8Array) + ' ' + (Uint8Array.of(1) instanceof Uint8Array);`,
};

lockdown();
let peak = 0;
const step = () => {
    peak = Math.max(peak, Math.round(process.memoryUsage.rss() / 1048576));
    if (peak > 700) { console.log(`SELF-STOP PEAK ${peak}`); process.exit(3); }
    for (const until = Date.now() + 10; Date.now() < until;); // slow enough for a watch that looks 20 times a second
};
const { wrap, unwrap } = makeMembrane({ guarded: new EventEmitter() });
const compartment = makeCompartment({ step: wrap(step) });
const cap = new MemoryCap(100);
const tracer = makeTracer({ cap });
capGlobals(compartment, wrap, cap);
tracer.attach(compartment, wrap);
const unwatch = watchProcess(350, process.argv[2] === 'frozen' ? 2000 : 25000);
await new Promise(resolve => setTimeout(resolve, 500)); // the watch is up
let answer;
try { answer = await compartment.evaluate(traceAwaits(`(async () => { ${PROGRAMS[process.argv[2]]} })`))(); } catch (err) { answer = unwrap(err).message; }
unwatch();
step();
console.log(`ENDED ${answer} PEAK ${peak}`);
process.exit(0);
