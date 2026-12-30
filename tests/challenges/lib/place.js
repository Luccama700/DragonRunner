// Courses that are not in the overworld. A course with a `place` runs in a cell of its own there, made for the run
// and taken away after it, while the agent's usual cell stands empty:
//
//   { dimension, shift: [x, y, z] }              a sealed cell like any other, x and z moved by that much, at height y
//   { dimension, spots: [[x, y, z], ...] }       the same, each run at the next of these places
//   { dimension, origin, well, open: true }      a piece of the world itself (the dragon's island). Nothing is cleared
//                                                or built but what the course's `setup` commands do. There is one of
//                                                it, so its runs wait for each other

import { Cell } from './cell.js';

/** The same connection, with every command run in a dimension. */
const inDimension = (rcon, dimension) => ({ run: (command) => rcon.run(`execute in minecraft:${dimension} run ${command}`), close: () => {} });

class OpenCell extends Cell {
    area() {
        const [x, , z] = this.origin;
        return `${x - 64} ${z - 64} ${x + 79} ${z + 79}`;
    }
    async prepare() {
        await this.rcon.run(`forceload add ${this.area()}`);
        const [x, y, z] = this.abs(this.well);
        await this.rcon.run(`fill ${x} ${y} ${z} ${x + 2} ${y + 3} ${z + 2} barrier`);
        await this.rcon.run(`fill ${x + 1} ${y + 1} ${z + 1} ${x + 1} ${y + 2} ${z + 1} air`);
    }
    async build(course) {
        const failures = [];
        for (const command of course.setup ?? []) {
            const reply = await this.rcon.run(command);
            if (/^(Unknown|Incorrect|Invalid|Expected|That position|Could not|An unexpected|Too many)/.test(reply)) failures.push(`${command} -> ${reply.substring(0, 120)}`);
        }
        return failures;
    }
    async clear() { /* it is the world's own */ }
    async unload() { await this.rcon.run(`forceload remove ${this.area()}`); }
}

let island = Promise.resolve();
const given_out = new Map(); // place -> how many of its spots were given out

/**
 * Runs a job in the place its course wants.
 * @param {function} runIn - (job) => result, with job.cell the cell of that place.
 * @param {function} goHome - () => moves the agent back to its usual cell, before this one goes.
 */
export function runInPlace(job, runIn, goHome) {
    const { place } = job.course, home = job.cell;
    const rcon = inDimension(home.rcon, place.dimension);
    const spot = () => { const n = given_out.get(place) ?? 0; given_out.set(place, n + 1); return place.spots[n % place.spots.length]; };
    const cell = place.open ? new OpenCell(rcon, place.origin, { well: place.well })
        : new Cell(rcon, place.spots ? spot() : [home.origin[0] + place.shift[0], place.shift[1], home.origin[2] + place.shift[2]]);
    const go = async () => {
        try {
            await cell.prepare();
            return { ...await runIn({ ...job, cell }), origin: cell.origin };
        } finally {
            await goHome();
            await cell.release();
            await cell.unload();
        }
    };
    if (!place.open) return go();
    const mine = island.then(go);
    island = mine.catch(() => {});
    return mine;
}
