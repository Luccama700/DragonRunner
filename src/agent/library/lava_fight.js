// (r4) No fight by hand beside lava in the Nether. A bot fought a magma cube with its sword at the end of a bridge, was
// knocked into the lava beside it, and burned from 18 health to nothing in seconds. A blow there is a step, and the
// mob's blow is a push: so with lava or fire within four blocks of the bot or of the mob, or a drop beside either of
// them, it is not fought by hand. The bot steps back to safe ground, walls the mob off, or goes round. A magma cube is
// never fought by hand there: it jumps, and every landing pushes.
// Blazes are left out: they are shot, or fought at the spawner by the blaze job (nether.js), which has its own post.

const NEAR = 4; // blocks from lava or fire
const DROP = 3; // blocks down beside the feet that count as an edge
const HOT = /^(lava|fire|soul_fire)$/;
const KEPT_MS = 400; // how long an answer holds: it is asked every round of the modes, for the same two places

const inNether = (bot) => String(bot.game?.dimension ?? '').includes('nether');
const isSolid = (block) => !!block && block.boundingBox === 'block';

/** Lava or fire within `range` blocks of a place, two up and three down. */
export function hotNear(bot, at, range = NEAR) {
    const x = Math.floor(at.x), y = Math.floor(at.y + 0.01), z = Math.floor(at.z);
    for (let dx = -range; dx <= range; dx++) for (let dz = -range; dz <= range; dz++) {
        if (Math.hypot(dx, dz) > range + 0.5) continue;
        for (let dy = -3; dy <= 2; dy++) if (HOT.test(bot.blockAt(at.offset(dx, dy, dz).floored())?.name ?? '')) return true;
    }
    return false;
}

/** A drop of DROP blocks or more beside the feet: the end of a bridge, or an edge. What is not loaded is no drop. */
export function dropBeside(bot, at) {
    const feet = at.offset(0, 0.01, 0).floored();
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const side = feet.offset(dx, 0, dz), here = bot.blockAt(side);
        if (!here || isSolid(here)) continue; // a wall, no way to be pushed there
        let ground = false;
        for (let down = 1; down <= DROP && !ground; down++) {
            const under = bot.blockAt(side.offset(0, -down, 0));
            if (!under || isSolid(under)) ground = true;
        }
        if (!ground) return true;
    }
    return false;
}

const kept = new WeakMap(); // bot -> { key, at, why }
// (4.8, 29 Dec) every refusal goes into the log once per mob and reason in 10 s, so a run can count how often the check bites
const told = new Map();
const tell = (bot, mob, why) => {
    const k = `${mob.id} ${why}`, now = Date.now();
    if (now - (told.get(k) ?? 0) < 10000) return why;
    told.set(k, now); if (told.size > 200) told.clear();
    console.log(`LAVA CHECK: no fight by hand with the ${mob.name}: ${why} (health ${Math.round(bot.health ?? 0)})`);
    return why;
};

/**
 * Why this mob is not to be fought by hand where it and the bot stand, or null when it may be.
 * @returns {string|null}
 */
export function noMeleeHere(bot, mob) {
    if (!inNether(bot) || !mob?.position || !bot.entity?.position || typeof bot.blockAt !== 'function') return null;
    if (mob.name === 'blaze') return null;
    if (mob.name === 'magma_cube') return tell(bot, mob, 'a magma cube is never fought by hand in the Nether');
    const me = bot.entity.position, it = mob.position;
    const key = `${mob.id} ${me.floored()} ${it.floored()}`, last = kept.get(bot), now = Date.now();
    if (last && last.key === key && now - last.at < KEPT_MS) return last.why;
    let why = null;
    try {
        if (hotNear(bot, me)) why = `lava or fire within ${NEAR} blocks of you`;
        else if (hotNear(bot, it)) why = `lava or fire within ${NEAR} blocks of the ${mob.name}`;
        else if (dropBeside(bot, me)) why = 'a drop beside you';
        else if (dropBeside(bot, it)) why = `a drop beside the ${mob.name}`;
    } catch (err) { why = null; }
    kept.set(bot, { key, at: now, why });
    return why ? tell(bot, mob, why) : why;
}

/**
 * What is done in place of the fight, in this order: back to safe ground, the mob walled off, and else nothing, which
 * leaves the walk to go round. The three are handed in, since they are the modes' own (combat.js).
 * @returns {Promise<'back'|'walled'|'round'>}
 */
export async function insteadOfMelee({ stepBack, canWall, wallOff }) {
    const did = await stepBack() ? 'back' : canWall() && await wallOff() ? 'walled' : 'round';
    console.log(`LAVA CHECK: instead of the fight: ${did === 'back' ? 'stepped back to safe ground' : did === 'walled' ? 'walled the mob off' : 'left it, to go round'}`);
    return did;
}

/**
 * Burning beside lava: away from the lava first, and only then closed in and the meal. Eating where it stood took 1.6 s
 * beside what had set it alight.
 * @returns {Promise<string[]>} what was done, in order.
 */
export async function burntByLava({ away, canClose, closeIn, eat }) {
    const done = [];
    await away();
    done.push('away');
    if (canClose()) { await closeIn(); done.push('closed'); }
    await eat();
    done.push('ate');
    return done;
}
