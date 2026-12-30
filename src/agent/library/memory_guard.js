// What a program of the model may hold outside the V8 heap. The heap has a limit of its own, and what goes over it ends the
// process. Buffers (ArrayBuffer and the typed arrays on it) are not in the heap and had no limit: a test once took 12 GB of
// the PC that way. Three things hold it now:
//   1. the constructors a program is given ask first, and refuse what would go over the limit (cappedGlobals)
//   2. its loops look at what the process holds, for what is made some other way, like slice (MemoryCap.check)
//   3. a thread of its own ends the process when all of it is far too large. That works also while the program
//      lets nothing else run, in one long call for example (watchProcess). The same thread ends a process that has not
//      got round to anything else for 25 s: a sort or a pattern that never ends has no loop to stop it from, and the
//      server drops the bot after 30 s
// tests/unit/memory_guard.test.js shows each of them at work, well under 1 GB.

import { Worker } from 'worker_threads';

const MB = 1048576;
const held = () => process.memoryUsage().arrayBuffers;

/** The limit of one program, from what the process holds when it begins. */
export class MemoryCap {
    constructor(mb = 256) {
        this.mb = mb;
        this.limit = held() + mb * MB;
        this.unchecked = 0;
    }

    /** Throws when the buffers are over the limit, or would be with `more` bytes. Small ones are looked at together. */
    check(more = 0) {
        this.unchecked += more;
        if (more > 0 && this.unchecked < MB) return;
        const now = held() + Math.max(more, 0);
        this.unchecked = 0;
        if (now > this.limit)
            throw new RangeError(`This program would hold more than ${this.mb} MB in buffers (ArrayBuffer, Uint8Array and the like), which is the most. Keep less at a time.`);
    }
}

// Runs in the program's own compartment: the same constructors with a question before each. Their prototypes are the
// language's own, so what they make is as it always was. A program that goes round them by the constructor of an
// instance is met by the other two limits.
const CAPPED = `((ask) => {
    const { construct } = Reflect;
    const size = (args, width) => {
        const [first] = args;
        if (typeof first === 'number') return Math.max(first, Number(args[1]?.maxByteLength ?? 0) || 0) * width;
        if (first && typeof first === 'object') {
            if (typeof first.byteLength === 'number' && typeof first.length !== 'number') return 0; // a view on what is there already
            const { length } = first;
            return typeof length === 'number' ? length * width : 0;
        }
        return typeof first === 'string' || typeof first === 'boolean' ? (Number(first) || 0) * width : 0; // '300' is a length as well
    };
    const capped = {};
    for (const name of ['ArrayBuffer', 'SharedArrayBuffer', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array']) {
        const real = globalThis[name];
        if (typeof real !== 'function') continue;
        const width = real.BYTES_PER_ELEMENT ?? 1;
        const maker = new Proxy(real, { construct(target, args, new_target) {
            const bytes = size(args, width);
            if (bytes > 0) ask(bytes);
            return construct(target, args, new_target === maker ? target : new_target);
        } });
        capped[name] = maker;
    }
    return capped;
})`;

/** Puts the asking constructors into a compartment. `wrap` is the membrane's, since the question goes to the host. */
export function capGlobals(compartment, wrap, cap) {
    const capped = compartment.evaluate(CAPPED)(wrap((bytes) => cap.check(Number(bytes))));
    for (const [name, value] of Object.entries(capped))
        Object.defineProperty(compartment.globalThis, name, { value, writable: false, configurable: false, enumerable: false });
}

const armed = new Int32Array(new SharedArrayBuffer(16)); // [programs that run, MB the process may have, a count that goes on while the process lives, ms it may stand still]
let watcher = null;

/**
 * Has the process ended when it takes more than `mb` while a program runs. Returns the function that ends the watch.
 * The agent's parent starts it again, and its memory is on disk (tempo.js saves it before each command).
 */
export function watchProcess(mb = 3000, frozen_ms = 25000) {
    if (!(mb > 0)) return () => {};
    if (!watcher) {
        watcher = new Worker(new URL('./memory_watch.js', import.meta.url), { workerData: { armed }, execArgv: [] });
        watcher.on('error', (err) => { console.warn('The memory watch ended:', err.message); watcher = null; });
        watcher.unref();
        setInterval(() => Atomics.add(armed, 2, 1), 100).unref();
    }
    Atomics.add(armed, 2, 1);
    Atomics.store(armed, 3, frozen_ms);
    Atomics.store(armed, 1, mb);
    Atomics.add(armed, 0, 1);
    let over = false;
    return () => { if (!over) { over = true; Atomics.sub(armed, 0, 1); } };
}
