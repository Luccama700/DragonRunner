// The arithmetic behind end.js: no bot and no server in here, so all of it is tried out in tests/unit/end.test.js.

// ---- the eye of ender ----
// The server flies an eye from the thrower straight at the north-west corner (the lowest x and z) of the chunk the
// nearest stronghold starts in, and tells the client where the eye is to a few thousandths of a block. So a throw is
// not an estimate of a direction, as it is for a player who reads it off the screen: it is a line that goes through one
// corner of the chunk grid, and that corner has to lie in one of the rings the strongholds are in.

// strongholds lie in 8 rings around 0, 0: the first between 1280 and 2816 blocks out, each next one 3072 further
const RING_FROM = 1280, RING_TO = 2816, RING_STEP = 3072, RINGS = 8, RING_SLACK = 60;
/** By how much the direction may be off, in blocks at the eye: six times the worst seen on a server (0.0001). */
const EYE_ERROR = 0.0006;

export function inStrongholdRing(x, z) {
    const r = Math.hypot(x, z);
    for (let ring = 0; ring < RINGS; ring++)
        if (r >= RING_FROM + ring * RING_STEP - RING_SLACK && r <= RING_TO + ring * RING_STEP + RING_SLACK) return true;
    return false;
}

/** The line of one throw: from where the eye appeared to where it was last seen. Null when it did not move enough to tell. */
export function eyeLine(from, to) {
    const dx = to.x - from.x, dz = to.z - from.z, flown = Math.hypot(dx, dz);
    if (flown < 1) return null;
    return { x: from.x, z: from.z, dx: dx / flown, dz: dz / flown, flown };
}

/** By how many times the error of a throw a point is off its line. Infinite for a point behind the thrower. */
function missOf(line, x, z) {
    const px = x - line.x, pz = z - line.z;
    const along = px * line.dx + pz * line.dz;
    if (along <= 0) return Infinity;
    return Math.abs(px * line.dz - pz * line.dx) / Math.max(0.05, along * EYE_ERROR / line.flown);
}

/**
 * Where the stronghold is, from the lines of one throw or more: the chunk corners that all of them go through, best first.
 * @returns {{x: number, z: number, miss: number}[]} one entry when it is certain, none when the lines do not agree.
 */
export function strongholdCorners(lines) {
    if (lines.length === 0) return [];
    const best = lines.reduce((a, b) => (b.flown > a.flown ? b : a));
    const along_x = Math.abs(best.dx) >= Math.abs(best.dz);
    const [start, step] = along_x ? [best.x, best.dx] : [best.z, best.dz];
    const found = [];
    const reach = (RING_TO + RINGS * RING_STEP) * 2;
    for (let k = 0; k * 16 < reach; k++) {
        const main = (step > 0 ? Math.ceil(start / 16) + k : Math.floor(start / 16) - k) * 16;
        const t = (main - start) / step;
        const other = along_x ? best.z + best.dz * t : best.x + best.dx * t;
        const near = Math.round(other / 16) * 16;
        const spread = Math.ceil(t * EYE_ERROR / best.flown / 16);
        for (let j = -spread; j <= spread; j++) {
            const [x, z] = along_x ? [main, near + j * 16] : [near + j * 16, main];
            if (!inStrongholdRing(x, z)) continue;
            const misses = lines.map(line => missOf(line, x, z));
            if (misses.some(miss => miss > 1)) continue;
            found.push({ x, z, miss: Math.hypot(...misses) });
        }
    }
    // the eye goes to the nearest one: a corner in a ring further out is only one when the nearer rings have none
    const from = lines[lines.length - 1];
    const far = (c) => Math.hypot(c.x - from.x, c.z - from.z);
    const nearest = Math.min(...found.map(far));
    return found.filter(c => far(c) < nearest + RING_STEP).sort((a, b) => a.miss - b.miss);
}

/** Where two lines cross, or null when they run too much alike to say. */
export function crossing(a, b) {
    const det = a.dx * b.dz - a.dz * b.dx;
    if (Math.abs(det) < 0.004) return null;
    const t = ((b.x - a.x) * b.dz - (b.z - a.z) * b.dx) / det;
    return t > 0 ? { x: a.x + a.dx * t, z: a.z + a.dz * t } : null;
}

const WINDS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
export function windOf(dx, dz) {
    return WINDS[Math.round((Math.atan2(dx, -dz) * 4) / Math.PI + 8) % 8];
}

// ---- the bow ----
/**
 * How to aim a fully drawn bow so that the arrow goes from the eyes to a point with nothing in its way.
 * @param {(x: number, y: number, z: number) => boolean} solid - whether an arrow is stopped at this place.
 * @param {number} radius - how near the point the arrow has to pass, and from where on it no longer matters what is in the way.
 * @returns {{yaw: number, pitch: number, ticks: number} | null} mineflayer angles, the flattest shot there is, or null.
 */
export function arrowArc(eye, target, solid, radius = 0.6) {
    const dx = target.x - eye.x, dz = target.z - eye.z, far = Math.hypot(dx, dz);
    const yaw = Math.atan2(-dx, -dz), ux = far > 0 ? dx / far : 0, uz = far > 0 ? dz / far : 0;
    const height = target.y - eye.y;
    const flight = (pitch, look) => {
        let v = 3 * Math.cos(pitch), vy = 3 * Math.sin(pitch), d = 0, y = -0.1;
        for (let t = 1; t <= 120; t++) {
            const parts = look ? 12 : 1;
            for (let s = 1; s <= parts; s++) {
                const at = d + v * s / parts, up = y + vy * s / parts;
                if (look && Math.hypot(at - far, up - height) < radius) return { ticks: t };
                if (look && solid(eye.x + ux * at, eye.y + up, eye.z + uz * at)) return null;
            }
            if (d + v >= far) return look ? null : { miss: y + vy * (far - d) / v - height };
            d += v; y += vy;
            v *= 0.99; vy = vy * 0.99 - 0.05;
        }
        return null;
    };
    // the height at the target goes up with the pitch and, past the top, down again: a crossing on each side
    let before = null;
    for (let deg = -60; deg <= 88; deg += 1) {
        const now = flight(deg * Math.PI / 180, false);
        if (now && before && (now.miss >= 0) !== (before.miss >= 0)) {
            let low = (deg - 1) * Math.PI / 180, high = deg * Math.PI / 180;
            for (let i = 0; i < 14; i++) {
                const mid = (low + high) / 2, m = flight(mid, false);
                if (m && (m.miss >= 0) === (before.miss >= 0)) low = mid; else high = mid;
            }
            const clear = flight(low, true);
            if (clear) return { yaw, pitch: low, ticks: clear.ticks };
        }
        before = now;
    }
    return null;
}

// ---- the flight of an arrow through the blocks ----
/** What stops an arrow, for `arrowPath`: nothing, a block that may be dug out of the way, or one that may not. */
export const PASS = 0, DIG = 1, HARD = 2;

/**
 * The flight of one fully drawn arrow from the eyes at a pitch, straight toward a point, through the blocks.
 * @param {(x: number, y: number, z: number) => number} stopper - PASS, DIG or HARD for the block at this place.
 * @param {{reach?: number, radius?: number}} options - reach: how far from the eyes a block may be to be dug.
 * @returns {{hit: boolean, ticks: number, dig: {x: number, y: number, z: number}[], by: object | null, closest: number}}
 *   dig: the blocks to dig out first, the nearest first. by: the block that stops it, when one does.
 */
export function arrowPath(eye, target, pitch, stopper, { reach = 4.2, radius = 0.6 } = {}) {
    const dx = target.x - eye.x, dz = target.z - eye.z, far = Math.hypot(dx, dz);
    const ux = far > 0 ? dx / far : 0, uz = far > 0 ? dz / far : 0;
    let p = { x: eye.x, y: eye.y - 0.1, z: eye.z }; // the arrow leaves a tenth under the eyes
    let h = 3 * Math.cos(pitch), vy = 3 * Math.sin(pitch);
    const dig = [], seen = new Set();
    let closest = Infinity;
    for (let t = 1; t <= 120; t++) {
        const v = { x: ux * h, y: vy, z: uz * h };
        // the game looks along each tick's straight piece of the flight for a block first, and for what it hits before that
        let by = null;
        const stop = cellsOn(p, v, (x, y, z) => {
            const key = `${x},${y},${z}`;
            if (seen.has(key)) return false;
            seen.add(key);
            const kind = stopper(x, y, z);
            if (kind === PASS) return false;
            const near = Math.hypot(x + 0.5 - eye.x, y + 0.5 - eye.y, z + 0.5 - eye.z);
            if (kind === DIG && near <= reach) { dig.push({ x, y, z }); return false; }
            by = { x, y, z, kind };
            return true;
        });
        const miss = toSegment(p, v, target, stop ?? 1);
        closest = Math.min(closest, miss);
        if (miss < radius) return { hit: true, ticks: t, dig, by: null, closest };
        if (by) return { hit: false, ticks: t, dig, by, closest };
        p = { x: p.x + v.x, y: p.y + v.y, z: p.z + v.z };
        if ((p.x - eye.x) * ux + (p.z - eye.z) * uz > far + radius) break; // past it
        h *= 0.99; vy = vy * 0.99 - 0.05;
    }
    return { hit: false, ticks: 120, dig, by: null, closest };
}

/** The blocks a straight piece from p to p + v goes through, in order. Stops at one that `visit` says so of: the part of the piece by then. */
function cellsOn(p, v, visit) {
    let x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
    const sx = Math.sign(v.x), sy = Math.sign(v.y), sz = Math.sign(v.z);
    const first = (c, at, d, s) => (s > 0 ? (c + 1 - at) / d : s < 0 ? (c - at) / d : Infinity);
    let nx = first(x, p.x, v.x, sx), ny = first(y, p.y, v.y, sy), nz = first(z, p.z, v.z, sz);
    const ex = sx ? Math.abs(1 / v.x) : Infinity, ey = sy ? Math.abs(1 / v.y) : Infinity, ez = sz ? Math.abs(1 / v.z) : Infinity;
    let t = 0;
    for (let i = 0; i < 64 && t <= 1; i++) {
        if (visit(x, y, z)) return t;
        if (nx <= ny && nx <= nz) { t = nx; x += sx; nx += ex; }
        else if (ny <= nz) { t = ny; y += sy; ny += ey; }
        else { t = nz; z += sz; nz += ez; }
    }
    return null;
}

/** How near the piece from p to p + v, up to the part `upto` of it, comes to a point. */
function toSegment(p, v, q, upto) {
    const len2 = v.x * v.x + v.y * v.y + v.z * v.z;
    const s = len2 > 0 ? Math.max(0, Math.min(upto, ((q.x - p.x) * v.x + (q.y - p.y) * v.y + (q.z - p.z) * v.z) / len2)) : 0;
    return Math.hypot(p.x + v.x * s - q.x, p.y + v.y * s - q.y, p.z + v.z * s - q.z);
}

// ---- a lob through the roof of a cage ----
// Bars are thin: the roof of a cage is a grid of them with holes of seven eighths of a block, and an arrow is a point to
// the blocks. One that comes down steeply mostly goes through a hole, and the crystal is right under the roof. So a cage
// needs no opening: a full draw nearly straight up, from the ground.

/** How far over a crystal's feet the aim is: near the top of its box, which is 2 high. */
const CRYSTAL_TOP = 1.8;
/** The flattest an arrow may come down, in degrees: flatter, it does not get past the bars of a roof one block thick. */
const STEEP = 60;

/**
 * The aim for a fully drawn arrow that comes down on a crystal from above.
 * @param {{x: number, y: number, z: number}} crystal - its feet, in the middle of its box.
 * @returns {{yaw: number, pitch: number, ticks: number, descent: number} | null} descent: how steep it comes down, in
 *   degrees. Null when it is too far off for that.
 */
export function lobArc(eye, crystal) {
    const dx = crystal.x - eye.x, dz = crystal.z - eye.z, far = Math.hypot(dx, dz), height = crystal.y + CRYSTAL_TOP - eye.y;
    /** Where along the ground the arrow of a pitch comes down through the height. */
    const landing = (pitch) => {
        let v = 3 * Math.cos(pitch), vy = 3 * Math.sin(pitch), d = 0, y = -0.1;
        for (let t = 1; t <= 200; t++) {
            if (vy < 0 && y + vy <= height) {
                if (y < height) return null; // it never got up there
                return { d: d + v * (height - y) / vy, ticks: t, descent: Math.atan2(-vy, v) * 180 / Math.PI };
            }
            d += v; y += vy;
            v *= 0.99; vy = vy * 0.99 - 0.05;
        }
        return null;
    };
    let low = 55 * Math.PI / 180, high = Math.PI / 2; // the further up it is shot, the nearer it comes down
    if (!landing(low) || !landing(high) || landing(low).d < far) return null;
    for (let i = 0; i < 40; i++) { const mid = (low + high) / 2; if (landing(mid).d > far) low = mid; else high = mid; }
    const found = landing(low);
    return found.descent < STEEP ? null : { yaw: Math.atan2(-dx, -dz), pitch: low, ticks: found.ticks, descent: found.descent };
}

// ---- the pillars ----
/** The middle of each of the ten pillars of the main island, as the game puts them: 42 out, a tenth of a turn apart. */
export const PILLARS = Array.from({ length: 10 }, (_, i) => {
    const angle = 2 * (-Math.PI + Math.PI / 10 * i);
    return { x: Math.floor(42 * Math.cos(angle)), z: Math.floor(42 * Math.sin(angle)) };
});

// ---- out of the clouds ----
/**
 * Which way to run out of every cloud the bot is in, or would run into: the shortest of sixteen. Away from the middle of
 * one cloud can be into the next, and back.
 * @param {{x: number, z: number, radius: number}[]} clouds
 * @param {(x: number, z: number) => boolean} footing - whether a body can go on over the ground there.
 * @returns {number | null} the yaw, or null when there is no way out within 14 blocks.
 */
export function wayOutOfClouds(pos, clouds, footing, margin = 0.8) {
    let best = null, shortest = Infinity;
    for (let i = 0; i < 16; i++) {
        const angle = i * Math.PI / 8, dx = Math.cos(angle), dz = Math.sin(angle);
        for (let d = 0.5; d <= 14 && d < shortest; d += 0.5) {
            const x = pos.x + dx * d, z = pos.z + dz * d;
            if (!footing(x, z)) break;
            if (clouds.every(c => Math.hypot(c.x - x, c.z - z) >= c.radius + margin)) { shortest = d; best = Math.atan2(-dx, -dz); break; }
        }
    }
    return best;
}

// ---- the way round the middle ----
// The dragon sits on the bedrock in the middle, breathes from 4 to 14 blocks out, and swings its neck and wings over
// whoever is near. In run 2 a walk to a cage on the far side went straight past it, and the bot died on the way.

/** Nearer to the middle than this, a walk does not go: it goes round. */
export const MIDDLE_KEEP_OFF = 24;
/** How far out the way round goes: between the dragon's breath and the pillars (42 out, up to 5 wide). */
export const RING_OUT = 30;

/** How near a straight way from one place to another comes to the middle of the island. */
export function nearestToMiddle(from, to) {
    const dx = to.x - from.x, dz = to.z - from.z, len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, -(from.x * dx + from.z * dz) / len2)) : 0;
    return Math.hypot(from.x + dx * t, from.z + dz * t);
}

/**
 * The places to walk by, in order, so that a way from one place on the island to another keeps off the middle:
 * none when the straight way does, else points on a ring round it, the shorter way round, a twelfth of a turn apart.
 */
export function ringWay(from, to, keep_off = MIDDLE_KEEP_OFF, out = RING_OUT) {
    if (nearestToMiddle(from, to) >= keep_off) return [];
    const r = Math.max(out, keep_off + 3);
    const a = Math.atan2(from.z, from.x);
    let turn = Math.atan2(to.z, to.x) - a;
    while (turn > Math.PI) turn -= 2 * Math.PI;
    while (turn < -Math.PI) turn += 2 * Math.PI;
    const legs = Math.max(1, Math.ceil(Math.abs(turn) / (Math.PI / 6)));
    const way = [];
    for (let i = 0; i <= legs; i++) {
        const angle = a + turn * i / legs;
        way.push({ x: Math.round(r * Math.cos(angle)), z: Math.round(r * Math.sin(angle)) });
    }
    return way;
}

// ---- the dragon ----
export const PHASE = { CIRCLING: 0, STRAFING: 1, APPROACH: 2, LANDING: 3, TAKEOFF: 4, BREATHING: 5, SCANNING: 6, ROARING: 7, CHARGING: 8, DYING: 9, HOVER: 10 };
export const isPerched = (phase) => phase === PHASE.BREATHING || phase === PHASE.SCANNING || phase === PHASE.ROARING;

/**
 * The parts of a dragon that sits: what can be hit is these and not the dragon, and each has an id of its own, counted
 * on from the dragon's. A dragon's yaw points out of its tail, so its head is where another mob's back would be.
 * @param {number} yaw - as mineflayer has it.
 */
export function perchedParts(id, pos, yaw) {
    const s = Math.sin(yaw), c = Math.cos(yaw);
    const part = (name, nr, out, up, width, height) => {
        const x = pos.x + s * out, z = pos.z + c * out, y = pos.y + up;
        return { name, id: id + nr, min: { x: x - width / 2, y, z: z - width / 2 }, max: { x: x + width / 2, y: y + height, z: z + width / 2 } };
    };
    return [part('head', 1, 6.5, -1, 1, 1), part('neck', 2, 5.5, -1, 3, 3), part('body', 3, 0.5, 0, 5, 3)];
}

/** The point of a box that is nearest to another point, and how far that is. */
export function nearestIn(box, point) {
    const at = {};
    for (const k of ['x', 'y', 'z']) at[k] = Math.min(Math.max(point[k], box.min[k]), box.max[k]);
    return { at, distance: Math.hypot(at.x - point.x, at.y - point.y, at.z - point.z) };
}
