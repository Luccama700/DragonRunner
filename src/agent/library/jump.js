// A jump over a gap, in place of a bridge (r4): the walker never jumped. It stood on a ledge with soul sand beside it and refused
// "only safe steps" nine times, and it laid blocks over gaps a jump crosses.
//
// THE API (digging.js and the walker in skills.js call it):
//
//   findJump(bot, goal = null, opts = {})  ->  jump | null
//     goal: where the walk is going: {x, y, z}, or a pathfinder goal (its heuristic is asked), or null for any jump there is.
//           With a goal only a jump that ends nearer to it is given.
//     opts.toward: [x, y, z], the cell the walk's next step goes to (where it would lay its block): only a jump to that side.
//     opts.foe: true/false in place of our own look for a mob that strikes within 8 blocks (with one near there is no jump).
//     opts.blockAt (x, y, z) and opts.known (x, y, z): in place of the bot's world and its sight, for tests.
//     jump: { from: [x, y, z],   the cell of the feet it takes off from
//             to: [x, y, z],     the cell of the feet where it lands
//             dir: [dx, dz],     the side, one of the four
//             gap: 0 to 3,       open blocks with no floor between (0 only with a drop: a step off a ledge, no jump)
//             drop: 0 to 3,      how far the landing lies under the take-off
//             runup: 0 to 2,     blocks it goes back first, on ground it has
//             hop: boolean,      false for the step off a ledge
//             under: 'ground' | 'lava' | 'void' }   what a jump that fell short would come down on
//     Synchronous, moves nothing, never throws.
//
//   doJump(bot, jump)  ->  Promise<boolean>   true when it stands in jump.to. The caller stops the pathfinder first (setGoal(null)).
//     It flies the jump with the game's physics first (bot.physics), with and without a sprint and with the keys let go at several moments,
//     and takes the flight that comes down nearest the middle of the landing. Where none lands there it does not leave the ground.
//
//   bot._jumping (and bot.jumping_gap) is true while doJump holds the keys: a reflex that lets go of the keys in the air drops the bot into the gap.
//
//   findJumpIn(blockAt, feet, opts)  is findJump without a bot: feet [x, y, z], opts { goal, toward, known }.
//
// THE RULE: over a gap of 1 to 3 blocks, down at most 3, onto solid ground the bot has SEEN (soul sand counts; sight.js isKnown, as the
// walker asks it), with no lava in the landing cell or beside it, room for the body on the whole flight, and no mob that strikes near.
// A gap of 2 takes a run-up of 1 block, a gap of 3 one of 2: where there is no ground behind for it, there is no such jump.
// Not done: jumps upward, diagonal ones, and a gap of 4.

import Vec3 from 'vec3';
import { kindOf, feetCell, BRIDGE_FOE, DROP_LIMIT } from './nether_safety.js';
import { isKnown } from './sight.js';
import { isHostile } from './mobs.js';
import physics from 'prismarine-physics';

export const MAX_GAP = 3, MAX_DROP = DROP_LIMIT;
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const IN_THE_WAY = /lava|water|fire|web|powder_snow|berry|wither_rose|portal|vine|ladder|scaffolding/;
const NO_FLOOR = /magma_block|campfire|cactus|fence|wall|gate|door|pane|bars|chain/;
const FLYERS = /^(ghast|blaze|phantom|vex|bat|bee|parrot|allay)$/;

/** Room for a body to pass: nothing to stand on or be caught by, and loaded. */
const clear = (at, x, y, z) => { const block = at(x, y, z); return kindOf(block) === 'open' && !IN_THE_WAY.test(block.name); };
/** A block to land on or run on. */
const floor = (at, x, y, z) => { const block = at(x, y, z); return kindOf(block) === 'solid' && !NO_FLOOR.test(block.name); };
const stands = (at, x, y, z) => floor(at, x, y - 1, z) && clear(at, x, y, z) && clear(at, x, y + 1, z);

function lavaBeside(at, x, y, z) {
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++)
        if (kindOf(at(x + dx, y + dy, z + dz)) === 'lava') return true;
    return false;
}

/** What lies under the open cell at x, y, z within 64 blocks: 'ground' (within 4), 'lava' or 'void' (nothing, a long fall, or not loaded). */
function underOf(at, x, y, z) {
    for (let d = 1; d <= 64; d++) {
        const kind = kindOf(at(x, y - d, z));
        if (kind === 'lava') return 'lava';
        if (kind === 'solid') return d <= MAX_DROP + 1 ? 'ground' : 'void';
        if (kind === 'unknown') return 'void';
    }
    return 'void';
}

const WORSE = { ground: 0, void: 1, lava: 2 };

/**
 * The jump from the cell `feet`, by the rule at the top of this file, or null.
 * @param {(x: number, y: number, z: number) => object | null} blockAt
 * @param {number[]} feet - [x, y, z]
 * @param {{goal?: object | null, toward?: number[] | null, known?: (x: number, y: number, z: number) => boolean}} [opts]
 */
export function findJumpIn(blockAt, feet, { goal = null, toward = null, known = () => true } = {}) {
    const [fx, fy, fz] = feet;
    if (!stands(blockAt, fx, fy, fz)) return null;
    const far = (x, y, z) => !goal ? 0 : typeof goal.heuristic === 'function' ? goal.heuristic({ x, y, z })
        : Math.hypot(x - Math.floor(goal.x), z - Math.floor(goal.z)) + Math.abs(y - Math.floor(goal.y ?? y));
    const here = far(fx, fy, fz);
    let best = null;
    for (const [dx, dz] of DIRS) {
        if (toward) {
            const tx = toward[0] - fx, tz = toward[2] - fz;
            if (tx * dx + tz * dz <= 0 || Math.abs(tx * dz + tz * dx) > Math.abs(tx * dx + tz * dz) || toward[1] > fy) continue;
        }
        const roof = clear(blockAt, fx, fy + 2, fz);
        let under = 'ground';
        for (let i = 1; i <= MAX_GAP + 1; i++) {
            const x = fx + dx * i, z = fz + dz * i;
            if (!clear(blockAt, x, fy, z) || !clear(blockAt, x, fy + 1, z)) break;
            const hop = i >= 2;
            if (hop && !(roof && clear(blockAt, x, fy + 2, z))) break; // a jump rises a block and a quarter
            let drop = -1;
            if (kindOf(blockAt(x, fy - 1, z)) !== 'open') drop = 0;
            else for (let d = 1; d <= MAX_DROP && drop < 0; d++) {
                const kind = kindOf(blockAt(x, fy - d - 1, z));
                if (kind === 'solid') drop = d;
                else if (kind !== 'open' || !clear(blockAt, x, fy - d, z)) break;
            }
            if (drop < 0 || (drop > 0 && !clear(blockAt, x, fy - 1, z))) {
                const below = underOf(blockAt, x, fy, z);
                if (WORSE[below] > WORSE[under]) under = below;
                continue; // a part of the gap
            }
            // something to come down on in this column: the nearest landing on this side, or the end of it
            const ly = fy - drop, gap = i - 1, runup = gap >= 3 ? 2 : gap >= 2 ? 1 : 0;
            let ok = (gap >= 1 || drop >= 1) && stands(blockAt, x, ly, z) && known(x, ly - 1, z) && !lavaBeside(blockAt, x, ly, z);
            for (let k = 1; ok && k <= runup; k++) ok = stands(blockAt, fx - dx * k, fy, fz - dz * k) && clear(blockAt, fx - dx * k, fy + 2, fz - dz * k);
            if (ok && goal && !(far(x, ly, z) < here - 0.5)) ok = false;
            if (ok) {
                const jump = { from: [fx, fy, fz], to: [x, ly, z], dir: [dx, dz], gap, drop, runup, hop, under, far: far(x, ly, z) };
                if (!best || jump.far < best.far - 1e-9 || (Math.abs(jump.far - best.far) <= 1e-9 && gap + drop < best.gap + best.drop)) best = jump;
            }
            if (drop === 0) break; // ground at the height of the feet: nothing is jumped past it
            const below = underOf(blockAt, x, fy, z);
            if (WORSE[below] > WORSE[under]) under = below;
        }
    }
    if (best) delete best.far;
    return best;
}

/** True with a mob that strikes by hand within `range` blocks and about level with the bot. */
export function foeNear(bot, range = BRIDGE_FOE) {
    const me = bot.entity?.position;
    if (!me) return false;
    for (const e of Object.values(bot.entities ?? {})) {
        if (e === bot.entity || !e?.position || e.isValid === false || Math.abs(e.position.y - me.y) > 4) continue;
        if (e.position.distanceTo(me) <= range && isHostile(e) && !FLYERS.test(e.name ?? '')) return true;
    }
    return false;
}

/**
 * The jump the bot has from where it stands, or null: see the top of this file.
 * @param {object} bot
 * @param {object | null} [goal] - {x, y, z}, a pathfinder goal, or null
 * @param {{toward?: number[] | null, foe?: boolean, blockAt?: Function, known?: Function}} [opts]
 */
export function findJump(bot, goal = null, opts = {}) {
    try {
        const e = bot?.entity;
        if (!e?.position || e.isInLava || e.isInWater || e.onGround === false) return null;
        if (opts.foe ?? foeNear(bot)) return null;
        const at = opts.blockAt ?? ((x, y, z) => bot.blockAt(new Vec3(x, y, z), false) ?? null);
        const known = opts.known ?? ((x, y, z) => isKnown(bot, new Vec3(x, y, z)));
        return findJumpIn(at, feetCell(at, e.position.x, e.position.y, e.position.z), { goal, toward: opts.toward ?? null, known });
    } catch (err) {
        return null;
    }
}

/** One tick of the flight, for the trial and for the bot alike: the keys in `control` by where the body is. */
function steer(mem, plan, a, on_ground, control) {
    mem.ticks++;
    if (mem.landed) return;
    if (plan.hop && mem.off < 0 && on_ground && a >= plan.take) { control.jump = true; mem.off = mem.ticks; }
    else if (mem.off >= 0 && mem.ticks > mem.off + 1) control.jump = false;
    if (!plan.hop && mem.off < 0 && !on_ground) mem.off = mem.ticks;
    if (!plan.hop && mem.off < 0 && a >= plan.take) control.forward = false; // a step off: it lets go before the rim and goes over it slowly
    if (mem.off >= 0 && mem.ticks - mem.off >= plan.release) { control.forward = false; control.sprint = false; }
    if (!on_ground && mem.off >= 0) mem.left = true;
    if (mem.left && on_ground) { mem.landed = true; control.forward = false; control.sprint = false; control.jump = false; control.sneak = true; }
}
const keysOf = (plan) => ({ forward: true, back: false, left: false, right: false, jump: false, sprint: plan.sprint, sneak: false });
const newMem = () => ({ ticks: 0, off: -1, left: false, landed: false });

/** The flight of a plan by the game's physics from where the bot stands: how far from the middle of the landing it ends, or null when it does not end there. */
function trial(bot, jump, plan, along) {
    const [tx, ty, tz] = jump.to, control = keysOf(plan), state = new physics.PlayerState(bot, control), mem = newMem();
    for (let t = 0, after = 0; t < 80; t++) {
        bot.physics.simulatePlayer(state, bot.world);
        if (state.isInLava || state.isInWater || state.pos.y < ty - 1.5) return null;
        steer(mem, plan, along(state.pos), state.onGround, control);
        if (mem.landed && ++after >= 10) break;
    }
    if (!mem.landed || !state.onGround || Math.floor(state.pos.x) !== tx || Math.floor(state.pos.z) !== tz || Math.abs(state.pos.y - ty) > 1.1) return null;
    return Math.hypot(state.pos.x - tx - 0.5, state.pos.z - tz - 0.5);
}

/** The flight that ends nearest the middle of the landing, or null: no flight lands there, or the bot has no physics to try it with. */
function planFlight(bot, jump, along) {
    if (typeof bot.physics?.simulatePlayer !== 'function' || !bot.world) return null;
    let best = null;
    for (const sprint of jump.hop ? [false, true] : [false]) for (const take of jump.hop ? [0.45, 0.6, 0.3, 0.15] : [99, 0.9, 0.8, 0.7, 0.6, 0.5]) for (const release of [99, 10, 8, 6, 4, 2, 0]) {
        const plan = { hop: jump.hop, sprint, take, release };
        let miss = null;
        try { miss = trial(bot, jump, plan, along); } catch (err) { miss = null; }
        if (miss !== null && (!best || miss < best.miss - 1e-9)) best = { ...plan, miss };
    }
    return best;
}

const WALL_CLOCK = { now: () => Date.now(), wait: (ms) => new Promise(resolve => setTimeout(resolve, ms)), after: (fn, ms) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); } };

/**
 * Makes the jump findJump gave: back for the run-up (crouched, so that no step takes it over an edge), toward the landing, off the ground
 * near the end of the block, and crouched again where it comes down, which holds it on a landing one block wide. The flight is tried with
 * the game's physics first (planFlight): without one that lands in jump.to it stays where it is.
 * `clock` is for the unit tests, which count the time in ticks of the physics: in the game it is the clock of the machine.
 * @returns {Promise<boolean>} true when it stands in jump.to.
 */
export async function doJump(bot, jump, { timeout_ms = 3500, clock = WALL_CLOCK } = {}) {
    const e = bot?.entity;
    if (!e?.position || !jump || e.onGround === false) return false;
    const [fx, fy, fz] = jump.from, [tx, ty, tz] = jump.to, [dx, dz] = jump.dir;
    const wait = clock.wait, now = clock.now;
    const key = (name, on) => bot.setControlState?.(name, on);
    const look = (x, z) => Promise.race([Promise.resolve(bot.lookAt?.(new Vec3(x, e.position.y + 1.62, z), true)).catch(() => {}), wait(250)]);
    const along = (p) => (p.x - (fx + 0.5)) * dx + (p.z - (fz + 0.5)) * dz;
    const start = { x: fx + 0.5 - dx * jump.runup, z: fz + 0.5 - dz * jump.runup };
    const off = () => Math.hypot(start.x - e.position.x, start.z - e.position.z);
    const still = () => Math.hypot(e.velocity?.x ?? 0, e.velocity?.z ?? 0) < 0.003;
    bot.clearControlStates?.();
    bot.jumping_gap = bot._jumping = true; // for the reflexes (the fireball one waits on _jumping): the keys are ours until it has landed
    try {
        // to the start of the run-up, or the middle of the block it stands on
        key('sneak', true);
        for (const end = now() + 1500 + 700 * jump.runup; off() > 0.15 && now() < end && !bot.interrupt_code;) {
            await look(start.x, start.z);
            key('forward', true);
            await wait(50);
        }
        key('forward', false);
        if (off() > 0.4 || bot.interrupt_code || Math.abs(e.position.y - fy) > 0.6) return false;
        for (const end = now() + 600; !still() && now() < end;) await wait(25);
        await look(tx + 0.5, tz + 0.5);
        key('sneak', false);
        await wait(60); // the game has let go of the crouch
        if (!e.onGround || !still() || bot.interrupt_code) return false;
        const plan = planFlight(bot, jump, along);
        if (!plan) return false;
        const control = keysOf(plan), mem = newMem();
        const press = () => { for (const name of ['forward', 'sprint', 'jump', 'sneak']) key(name, control[name]); };
        await new Promise(resolve => {
            const cancel = clock.after(() => done(), timeout_ms);
            function done() { cancel(); bot.removeListener?.('physicsTick', tick); resolve(); }
            function tick() {
                if ((bot.interrupt_code && e.onGround) || e.isInLava || e.isInWater) return done(); // (r4) cut only on the ground: let go in the air, it falls into the gap
                steer(mem, plan, along(e.position), e.onGround, control);
                press();
                if (mem.landed) done();
            }
            if (typeof bot.on !== 'function') return done();
            bot.on('physicsTick', tick);
            press();
        });
        key('forward', false); key('sprint', false); key('jump', false); key('sneak', true);
        await wait(300);
        const p = e.position;
        return Math.floor(p.x) === tx && Math.floor(p.z) === tz && Math.abs(p.y - ty) < 1.1;
    } finally {
        bot.jumping_gap = bot._jumping = false;
        bot.clearControlStates?.();
    }
}
