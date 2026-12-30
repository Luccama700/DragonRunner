// The last part of the game: eyes of ender, the stronghold and its portal, the crystals and the dragon.
// The arithmetic is in end_math.js. What the server does was measured on Paper 1.21.6 (tests/agent/end.tests.js).
import pf from 'mineflayer-pathfinder';
import Vec3 from 'vec3';
import * as world from './world.js';
import { isHostile } from './mobs.js';
import { lyingInWait } from './progress.js';
import { log, goToPosition, goToGoal, goToSurface, digDown, breakBlockAt, bestWeapon, eatToHeal, consume, canShoot } from './skills.js';
import { eyeLine, strongholdCorners, crossing, windOf, arrowArc, lobArc, arrowPath, PASS, HARD, perchedParts, isPerched, nearestIn, PHASE,
    PILLARS, ringWay, MIDDLE_KEEP_OFF, RING_OUT, wayOutOfClouds } from './end_math.js';
import { noteFrames } from './belongings.js';
import { BREAK_OFF_HEALTH, breakOff, isClosed, openings, cloudRadius } from './escape.js';
import { findPortalRoom, knownFrames, creeperFirst } from './portal_room.js';
import { findSeenBlocks, isHonest, isKnown } from './sight.js';
import { walkWithin } from './walk_within.js';
import { craftEyes } from './make_eyes.js';
import { afloat, swimTo, standsDry, toDryGround } from './afloat.js';
import { buried } from './travel.js';
import { byLava, damLava, frameInReach, goToFrames, leaveCellByFrames, lookFromEdges } from './by_the_portal.js';
import { spawnState, endReadiness, watchSpawn, clickable, blockFor, placeAt, leaveCell, bedHasRoom, makeRoom, READY, goingDownNote } from './end_spawn.js';
import { snowballsOn, CRYSTAL_SNOWBALLS } from './snowballs.js';

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const eyesOf = (bot) => bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
const countOf = (bot, name) => bot.inventory?.items().filter(i => i.name === name).reduce((sum, i) => sum + i.count, 0) ?? 0;
const inEnd = (bot) => String(bot.game.dimension).includes('end');
const inOverworld = (bot) => String(bot.game.dimension).includes('overworld');
const isSolid = (block) => !!block && block.boundingBox === 'block';
const entitiesNamed = (bot, name) => Object.values(bot.entities).filter(e => e.name === name && e.isValid !== false);

/** A walk that leaves everything as it is: nothing dug, nothing placed, no jump over a gap. False when there is no such way, or the watch says stop. */
async function walkOnly(bot, goal, ms = 8000, watch = null) {
    const movements = new pf.Movements(bot);
    movements.canDig = false; movements.allow1by1towers = false; movements.scafoldingBlocks = []; movements.allowParkour = false;
    bot.pathfinder.setMovements(movements);
    let timer, poll;
    try {
        await Promise.race([bot.pathfinder.goto(goal), new Promise((_, no) => {
            timer = setTimeout(() => no(new Error('too long')), ms);
            poll = setInterval(() => { if (watch?.stopped()) no(new Error('stopped')); }, 50);
        })]);
        return true;
    } catch (err) {
        bot.pathfinder.setGoal(null);
        return false;
    } finally { clearTimeout(timer); clearInterval(poll); }
}

/** Breaks one block from where the bot stands, with the right tool and without a word in the log. */
async function digOut(bot, pos) {
    const block = bot.blockAt(pos);
    if (!isSolid(block)) return true;
    if (!block.diggable || bot.interrupt_code) return false;
    try {
        await bot.tool.equipForBlock(block);
        await bot.dig(block, true);
    } catch (err) { return false; }
    return !isSolid(bot.blockAt(pos));
}

/** Eats when hurt: a golden apple when it is bad, otherwise food, which only helps on a stomach that is not full. */
async function heal(bot) {
    if (bot.health <= 10) {
        const apple = ['golden_apple', 'enchanted_golden_apple'].find(name => countOf(bot, name) > 0);
        if (apple) return await consume(bot, apple);
    }
    if (bot.health < 18 && bot.food < 18) return await eatToHeal(bot);
    return false;
}

/**
 * Runs a part in which the skill heals and fends off by itself, with the modes that would cut in on it paused. Without
 * this self_preservation ended the fight for a meal at 12 health, and under 5 health walked the bot out of its pit under
 * the dragon, or off the tower beside a pillar. The reflexes go on: they ask whether a mode is on, not whether it is
 * paused. What the caller had paused stays paused, and the rest is given back at the end, also inside a longer program.
 */
async function onItsOwn(bot, part) {
    const modes = ['self_preservation', 'self_defense', 'aggression', 'cowardice', 'unstuck'].filter(mode => !bot.modes.isPaused?.(mode));
    for (const mode of modes) bot.modes.pause(mode);
    try { return await part(); } finally { for (const mode of modes) bot.modes.unpause(mode); }
}

/** An enderman, or anything else, that has turned on the bot and is within reach. */
const attackerOf = (bot) => Object.values(bot.entities).filter(e => e !== bot.entity && e.isValid !== false && isHostile(e) && e.position.distanceTo(bot.entity.position) < 3.2)
    .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0] ?? null;

/** One blow at an attacker: at its body, not its face. */
async function strikeBack(bot, attacker) {
    await holdWeapon(bot);
    await bot.lookAt(attacker.position.offset(0, 1, 0), true);
    bot.attack(attacker);
}

// Water is what an enderman can not stand: it hurts it, and it teleports out of it. On normal an angry one takes 3 to 4 of
// a bot in iron at each blow. So it pours its bucket at its own feet and hits back from the middle of the water, until they
// are dead or gone, and takes the water up again.

const isWet = (bot, pos) => bot.blockAt(pos)?.name === 'water';
const feetOf = (bot) => bot.entity.position.offset(0, 0.01, 0).floored();

/** Whether the dragon is on its way to the bot, or near enough to be there in a moment. */
function dragonComing(bot, within = 30) {
    const dragon = dragonOf(bot);
    return !!dragon && COMING.includes(phaseOf(dragon)) && dragon.position.distanceTo(bot.entity.position) < within;
}

/** Pours the water bucket at the bot's own feet. True when it stands in water. The place is kept in bot.end_water. */
async function pourWater(bot) {
    const feet = feetOf(bot);
    if (isWet(bot, feet)) return true;
    const bucket = bot.inventory.items().find(i => i.name === 'water_bucket');
    // the bucket is what breaks the fall when the dragon throws the bot up: not while it is coming
    if (!bucket || !bot.entity.onGround || dragonComing(bot)) return false;
    // water runs off a step and takes the bot with it: once into a cloud beside it, and 18 health with that
    if (cloudsOf(bot).some(c => flat(c, bot.entity.position) < c.radius + 4)) return false;
    bot.clearControlStates();
    if (bot.heldItem?.name !== 'water_bucket') await bot.equip(bucket, 'hand');
    await bot.look(bot.entity.yaw, -Math.PI / 2, true);
    await wait(80); // the look has to be at the server first
    bot.activateItem();
    for (let i = 0; i < 10 && !isWet(bot, feet); i++) await wait(50);
    if (isWet(bot, feet)) bot.end_water = feet;
    return isWet(bot, feet);
}

/** There is no water in the End but what the bot poured, also in a fall (falls.js): a spring near it that is not written down yet. */
function noteWater(bot) {
    if (bot.end_water || !inEnd(bot) || !bot.findBlocks) return;
    const id = bot.registry?.blocksByName?.water?.id;
    if (id === undefined) return;
    bot.end_water = bot.findBlocks({ matching: b => b.type === id && b.metadata === 0, maxDistance: 8, count: 1 })[0] ?? null;
}

/**
 * Out of the water before the bot goes into the ground. Under its own water it digs five times slower, the hole does not
 * close and its air runs out: seen in the End, at 9 health, and an enderman was waiting when it came up for air.
 */
async function dryFeet(bot) {
    noteWater(bot);
    if (bot.end_water) await takeWater(bot);
    for (let i = 0; i < 40 && isWet(bot, feetOf(bot)) && !bot.interrupt_code && !bot.end_water; i++) await wait(50); // it runs off
    if (!isWet(bot, feetOf(bot)) || bot.interrupt_code) return;
    const from = bot.end_water ?? feetOf(bot);
    await walkOnly(bot, new pf.goals.GoalInvert(new pf.goals.GoalNear(from.x, from.y, from.z, 9)), 6000);
}

/** Takes the water that was poured back into its bucket, going up to it when it is not far: it is needed for the next fall. */
async function takeWater(bot, watch = null) {
    const at = bot.end_water;
    if (!at || !inEnd(bot)) { bot.end_water = null; return; }
    const bucket = () => bot.inventory.items().find(i => i.name === 'bucket');
    if (!isWet(bot, at) || !bucket() || at.distanceTo(bot.entity.position) > 40) return;
    if (at.offset(0.5, 0, 0.5).distanceTo(eyesOf(bot)) > 3.5) await walkOnly(bot, new pf.goals.GoalNear(at.x, at.y, at.z, 1), 5000, watch);
    for (let tries = 0; tries < 2 && isWet(bot, at) && bucket(); tries++) {
        await bot.equip(bucket(), 'hand');
        await bot.lookAt(at.offset(0.5, 0.4, 0.5), true);
        await wait(80);
        bot.activateItem();
        for (let i = 0; i < 8 && isWet(bot, at); i++) await wait(50);
    }
    if (!isWet(bot, at)) bot.end_water = null;
}

/** What to say of the water when it was left standing: without it nothing breaks a fall. */
const waterLeft = (bot) => (bot.end_water ? ` Your water bucket is empty: the water stands at ${bot.end_water.x}, ${bot.end_water.y}, ${bot.end_water.z}. Take it up again (bucket), it breaks a fall.` : '');

const angryEnderman = (bot, within) => entitiesNamed(bot, 'enderman').some(e => isHostile(e) && e.position.distanceTo(bot.entity.position) < within);

/** Hurt, with an angry enderman about: in the water until it is whole again, 25 s at most, eating. */
async function restInWater(bot) {
    if (!angryEnderman(bot, 16) || !await pourWater(bot)) return;
    for (const start = Date.now(); Date.now() - start < 25000 && !bot.interrupt_code && bot.health < 17 && !cloudAt(bot, bot.entity.position) && !dragonComing(bot);) {
        if (attackerOf(bot)) await fendOff(bot, 3000);
        else if (!await heal(bot)) await wait(250);
    }
}

/**
 * Hits back at what attacks the bot until it is dead or gone; from an enderman with its feet in water of its own bucket.
 * Measured on a server, two angry ones at a bot in iron on normal, six tries each: in the water without hitting back it lost
 * 26 health on average and fell to 1.8 at the worst; with the sword alone 21 and 5; with both 21 and 8.6. Up on three blocks
 * it died each time, on the way up. `ways` is for that test.
 */
export async function fendOff(bot, ms = 20000, watch = null, ways = { water: true, strike: true }) {
    const start = Date.now();
    if (ways.water && attackerOf(bot)?.name === 'enderman' && await pourWater(bot) && !ways.strike) return;
    let last_seen = 0;
    while (Date.now() - start < ms && !bot.interrupt_code && !watch?.stopped()) {
        const attacker = attackerOf(bot);
        if (attacker) { await strikeBack(bot, attacker); last_seen = Date.now(); await wait(620); }
        else if (Date.now() - last_seen < 1500) await wait(50);
        else return;
    }
}

/**
 * Endermen turn on whoever looks them in the face, from 64 blocks away. The pathfinder walks with the eyes level, which
 * is at an enderman's face for every one further off than a few steps. With this it walks with them on the ground.
 * Only that level look of the walk is changed: whatever is looked at on purpose is still looked at. Called once.
 */
export const walkEyesDown = (bot) => {
    watchSpawn(bot); // from the start too: a bed the model uses in a program of its own counts for readyForEnd
    const install = () => {
        const look = bot.look;
        bot.look = (yaw, pitch, force) => {
            const down = pitch === 0 && entitiesNamed(bot, 'enderman').some(e => e.position.distanceTo(bot.entity.position) < 64);
            return look.call(bot, yaw, down ? -0.8 : pitch, force);
        };
    };
    // mineflayer's plugins come later and put their own look over whatever is there: before them this did nothing
    if (bot.look) install(); else bot.once('inject_allowed', install);
};

// ---- eyes of ender ----

/** How far a long walk gets in a minute, with its hills and waters: half of what a player walks on flat ground (259). */
const WALK_A_MINUTE = 130;

const EYES_TAKEN = 12; // of a portal's frames: with fewer the way back for a pearl is far longer than a search for this one
const EYE_DEEP = 6; // blocks up or down that a fallen eye is fetched from

/** Under rock and lower than it was: back up to the land, for a minute and a half at most. */
export async function backUp(bot, from_y) {
    if (bot.interrupt_code || bot.entity.position.y > from_y - EYE_DEEP || !buried(bot)) return;
    await walkWithin(bot, () => Math.max(0, from_y - bot.entity.position.y), () => goToSurface(bot), { ms: 90000, stall: 40000, gain: 4 });
}

/**
 * Goes and picks up an eye that fell. One lay in a flooded cave under the land: the bot dug 24 blocks down for it and swam against
 * the water in its own tunnel until somebody looked. So not deep, and not for long; both only when it has too few without it.
 */
export async function fetchEye(bot, drop) {
    const from_y = bot.entity.position.y, off = () => drop.position.distanceTo(bot.entity.position), got = () => !bot.entities[drop.id];
    const needed = countOf(bot, 'ender_eye') < EYES_TAKEN;
    if (!needed && Math.abs(drop.position.y - from_y) > EYE_DEEP) return;
    if (bot.entity.isInWater && Math.abs(drop.position.y - from_y) < 4) await swimTo(bot, () => drop.position, { ms: 15000, near: 1, over: got });
    for (let tries = 0; tries < 2 && !bot.interrupt_code && !got(); tries++) {
        const { x, y, z } = drop.position;
        if (await walkOnly(bot, new pf.goals.GoalNear(x, y, z, 1))) continue;
        if (got()) return;
        if (await walkWithin(bot, off, () => goToPosition(bot, x, y, z, 1), needed ? { ms: 90000, gain: 4 } : { ms: 20000, stall: 12000, gain: 3, deep: EYE_DEEP, dry: true })) break;
    }
    await backUp(bot, from_y);
}

const ASIDE = 40, ENOUGH_ASIDE = 18; // blocks to the side for the second throw, and what does as well
/**
 * To the side of where the eye flew, over the land: whichever side can be walked to. First with nothing dug, then as goTo walks, but never
 * down into the ground, and in the water it swims on top. Where none of it gets far the next eye is thrown from where the bot is.
 */
export async function stepAside(bot, line) {
    const start = bot.entity.position.clone(), away = () => flat(start, bot.entity.position);
    for (const dig of [false, true]) for (const side of [1, -1]) {
        if (bot.interrupt_code || away() >= ENOUGH_ASIDE) break;
        const to = start.offset(-line.dz * ASIDE * side, 0, line.dx * ASIDE * side), goal = new pf.goals.GoalNearXZ(to.x, to.z, 5);
        if (bot.entity.isInWater) { await swimTo(bot, () => to, { ms: 25000, near: 5, over: () => away() >= ENOUGH_ASIDE }); if (bot.entity.isInWater) continue; }
        await walkWithin(bot, () => flat(bot.entity.position, to), () => dig ? goToGoal(bot, goal) : walkOnly(bot, goal, 40000), { ms: dig ? 60000 : 40000, stall: dig ? 25000 : 15000, deep: 8, dry: true });
        await backUp(bot, start.y);
    }
    return away();
}

// (r4) Eyes are thrown only where they come back. A bot whose portal came out in a flooded cave was given locateStronghold 14 times, each call was
// cut, and each threw one eye more against the roof: 14 eyes, none left.
export const EYES_KEPT = 12; // what the portal takes: with the place of the stronghold known no throw leaves fewer in the bag
export const EYES_LEAST = 10; // and with no place known yet none leaves fewer than this: a frame or two often holds an eye already, and without a place there is no portal at all
export const MISSES_MOST = 2; // throws in a row that showed nothing, after which no more are made at this place
const MISS_FAR = 100; // blocks from there at which it counts as another place
const eyesLying = (bot) => entitiesNamed(bot, 'item').filter(e => { try { return e.getDroppedItem?.()?.name === 'ender_eye'; } catch (err) { return false; } });

/** The first thing over the bot that an eye would fly against: a block or a liquid within 64 blocks over its head. Null under the open sky. */
export function roofOver(bot, known = (p) => isKnown(bot, p)) {
    const feet = bot.entity.position.floored();
    for (let up = 2; up <= 64; up++) {
        if (!known(feet.offset(0, up, 0))) continue; // (r4) what is over the bot is what it sees there: its underside, or the water
        const block = bot.blockAt(feet.offset(0, up, 0), false);
        if (block && (block.boundingBox === 'block' || /water|lava/.test(block.name))) return block;
    }
    return null;
}

/**
 * Why no eye is thrown here and now, in words that say what to do instead, or null: whatever command asks.
 * afloat: no dry place could be had (the open sea), so the top of the water does, with the head out of it.
 */
export function noThrow(bot, { afloat = false } = {}) {
    const eyes = countOf(bot, 'ender_eye'), me = bot.entity.position, known = bot.stronghold ?? bot.way_on?.stronghold ?? null;
    if (eyes <= EYES_KEPT && known) return `you have ${eyes} eyes of ender, the portal takes ${EYES_KEPT}, and the stronghold is worked out already, at x ${known.x}, z ${known.z}: none is thrown. Go to within 60 blocks of it and give openEndPortal`;
    if (eyes <= EYES_LEAST) return `you have ${eyes} eyes of ender, and none is thrown that would leave fewer than ${EYES_LEAST}. Make more first, each of an ender pearl and a blaze powder; or, if an eye has flown already, walk a few hundred blocks the way it flew and dig down where bricks show`;
    if ((bot.eye_misses ?? 0) >= MISSES_MOST && (!bot.eye_miss_at || flat(bot.eye_miss_at, me) < MISS_FAR))
        return `${bot.eye_misses} eyes were thrown here and showed nothing: no more are thrown at this place. Go ${MISS_FAR} blocks or more from here, onto open land, and call this again`;
    const wet = (up) => /water|lava/.test(bot.blockAt(me.offset(0, up, 0), false)?.name ?? '');
    const floats = afloat && !!bot.entity.isInWater && !bot.entity.isInLava && !wet(1.62); // the open sea: the head out of the water
    if (!floats && (bot.entity.isInWater || bot.entity.isInLava || !bot.entity.onGround || wet(0.1) || wet(1.62))) return 'you do not stand on dry ground: an eye is thrown only from there, where one that falls can be picked up again. Get onto a dry block first, or put one at the top of the water and stand on it';
    const roof = roofOver(bot);
    if (roof) return `there is no open sky over you (${roof.name} at y ${roof.position.y}): an eye that is thrown under a roof is lost. Up to the land first: nether job "stronghold" digs a closed stair up, or digStairs from a dry block`;
    return null;
}

/**
 * An eye that was thrown and not seen to its end (the command was cut) is open business: it is waited for and picked up before anything else.
 * True when that is settled, also when it is gone. False when it lies where the bot did not get to it, or this was cut too: then no other is thrown.
 */
async function settleEye(bot) {
    if (!bot.eye_out) return true;
    for (let i = 0; i < 120 && entitiesNamed(bot, 'eye_of_ender').length && !bot.interrupt_code; i++) await wait(50); // still in the air
    for (let i = 0; i < 20 && !eyesLying(bot).length && !bot.interrupt_code; i++) await wait(100); // it falls where it stopped
    const before = countOf(bot, 'ender_eye'), me = bot.entity.position;
    for (const drop of eyesLying(bot).sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me)).slice(0, 3)) {
        if (bot.interrupt_code) break;
        await fetchEye(bot, drop);
        for (let i = 0; i < 10 && bot.entities[drop.id] && !bot.interrupt_code; i++) await wait(50);
    }
    if (bot.interrupt_code) return false;
    const back = countOf(bot, 'ender_eye') > before, lying = eyesLying(bot);
    if (!back && lying.length) {
        log(bot, `The eye of ender that was thrown before lies at ${lying[0].position.floored()} and was not reached: no other is thrown before it is picked up. Go there, or dig to it.`);
        return false;
    }
    log(bot, `The eye of ender that was thrown before: ${back ? 'picked up again' : 'gone, it broke or fell out of sight'}. ${countOf(bot, 'ender_eye')} left.`);
    bot.eye_out = null;
    if (!back) noteMiss(bot);
    return true;
}
const noteMiss = (bot) => { bot.eye_misses = (bot.eye_misses ?? 0) + 1; bot.eye_miss_at = bot.entity.position.clone(); };

/** Throws one eye and follows it. Returns its line (end_math.js), and picks the eye up again if it did not break. */
async function throwEye(bot) {
    const item = bot.inventory.items().find(i => i.name === 'ender_eye');
    if (!item) return null;
    await bot.equip(item, 'hand');
    if (bot.interrupt_code) return null;
    bot.eye_out = { at: Date.now() }; // until it is seen to its end, see settleEye
    let eye = null, from = null;
    const seen = (entity) => {
        if (eye || entity.name !== 'eye_of_ender' || entity.position.distanceTo(bot.entity.position) > 4) return;
        eye = entity; from = entity.position.clone();
    };
    bot.on('entitySpawn', seen);
    try {
        const start = Date.now();
        bot.activateItem();
        while (Date.now() - start < 7000 && !bot.interrupt_code) {
            await wait(50);
            if (eye ? !bot.entities[eye.id] : Date.now() - start > 2500) break;
        }
    } finally { bot.removeListener('entitySpawn', seen); }
    if (!eye) { if (!bot.interrupt_code) bot.eye_out = null; return null; } // none was seen to fly: whoever called counts it
    const last = eye.position.clone();
    // four in five fall down where they stop, twelve blocks on
    await wait(300);
    const drop = entitiesNamed(bot, 'item').find(e => flat(e.position, last) < 3 && Math.abs(e.position.y - last.y) < 12);
    let back = false;
    if (drop) {
        const before = countOf(bot, 'ender_eye');
        for (let i = 0; i < 20 && !drop.onGround && !bot.interrupt_code; i++) await wait(100);
        await fetchEye(bot, drop);
        for (let i = 0; i < 10 && countOf(bot, 'ender_eye') <= before; i++) await wait(50);
        back = countOf(bot, 'ender_eye') > before;
    }
    log(bot, `Threw an eye of ender: ${drop ? (back ? 'picked it up again' : 'it fell down out of reach') : 'it broke'}. ${countOf(bot, 'ender_eye')} left.`);
    // seen to its end, unless the command was cut on the way to it or it lies where the bot did not get: then it stays open business
    if (!bot.interrupt_code && (back || !drop || !bot.entities[drop.id])) bot.eye_out = null;
    return eyeLine(from, last);
}

export async function locateStronghold(bot) {
    /**
     * Find where the nearest stronghold is, by throwing eyes of ender: the coordinates, exact to the block, from one throw or two a short walk apart. Makes the eyes from pearls and blaze rods or powder if you have none, and picks thrown ones up again (one in five breaks). Only in the overworld. Does not go there.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {Promise<{x: number, z: number} | null>} where its first staircase goes down, or null when it was not found.
     * @example
     * let stairs = await skills.locateStronghold(bot);
     * if (stairs) await skills.goToPosition(bot, stairs.x, 70, stairs.z, 10);
     **/
    if (!inOverworld(bot)) { log(bot, 'Eyes of ender only show the way in the overworld.'); return null; }
    await craftEyes(bot, 12 + 2);
    const lines = [];
    let corners = [];
    // (r4) nobody walks the bot off while an eye is in the air: unstuck cut this command where it stood and waited
    const unstuck = bot.modes?.isPaused && !bot.modes.isPaused('unstuck');
    if (unstuck) bot.modes.pause('unstuck');
    try {
    for (let nr = 0; nr < 4 && !bot.interrupt_code; nr++) {
        if (countOf(bot, 'ender_eye') === 0) {
            log(bot, 'You have no eye of ender, and not the ender pearl and blaze powder (or blaze rod) to make one.');
            break;
        }
        // (r4) first the eye that is still out, then whether one may be thrown here at all
        if (!await settleEye(bot)) break;
        // out of the water first, where dry ground is near or can be made: at the top of the sea an eye that falls sinks out of reach
        // (a block of its own at the top of the water is dry ground as any other. Where there is nothing to put one against, out at sea, it is
        // thrown from the top of the water after all: no land in reach is no reason for no throw at all)
        const no_dry = !standsDry(bot) && !await toDryGround(bot, { range: 24, ms: 30000 });
        if (bot.interrupt_code) break;
        const why = noThrow(bot, { afloat: no_dry });
        if (why) { log(bot, `No eye of ender is thrown: ${why}.`); break; }
        const line = no_dry ? await afloat(bot, () => throwEye(bot)) : await throwEye(bot);
        if (bot.interrupt_code) break;
        if (!line) noteMiss(bot); else bot.eye_misses = 0;
        if (line) {
            lines.push(line);
            corners = strongholdCorners(lines);
            // an eye that flew to another stronghold than the one before: go on from the new one
            if (corners.length === 0 && lines.length > 1) { lines.splice(0, lines.length - 1); corners = strongholdCorners(lines); }
            if (corners.length === 1) break;
        }
        // to the side of where the eye flew, whichever side can be walked to
        const last = lines[lines.length - 1] ?? { dx: 1, dz: 0 };
        if (nr < 3) await stepAside(bot, last);
    }
    } finally { if (unstuck) bot.modes.unpause('unstuck'); }
    if (bot.interrupt_code) return null;
    let at = corners[0] ?? null, sure = corners.length === 1;
    if (!at && lines.length > 1) at = crossing(lines[0], lines[lines.length - 1]);
    if (!at) {
        log(bot, lines.length ? 'The eyes did not give one place. Go a few hundred blocks the way they flew and throw again.' : 'No eye was seen flying.');
        return null;
    }
    const stairs = { x: Math.round(at.x) + 4, z: Math.round(at.z) + 4 };
    const me = bot.entity.position, far = flat(me, stairs);
    bot.stronghold = stairs;
    log(bot, `${sure ? 'The stronghold is' : 'The stronghold is probably'} at x ${stairs.x}, z ${stairs.z} (its first staircase, underground), ${Math.round(far)} blocks to the ${windOf(stairs.x - me.x, stairs.z - me.z)}, about ${Math.max(1, Math.round(far / WALK_A_MINUTE))} min on foot. ` +
        `You have ${countOf(bot, 'ender_eye')} eyes of ender, and the portal takes 12, less one for each frame that already has one (one in ten). Write the place down, go to within 60 blocks of it, then open the end portal.`);
    return stairs;
}

// ---- the portal room ----

const FRAME = 'end_portal_frame';
const hasEye = (block) => block?.getProperties?.().eye === true || block?.getProperties?.().eye === 'true';

/** The portal frames in the loaded chunks, or an empty list. On honest: those that were seen, and the rest of their ring. */
function portalFrames(bot) {
    if (isHonest()) return knownFrames(bot);
    const id = bot.registry.blocksByName[FRAME].id;
    return bot.findBlocks({ matching: id, maxDistance: 160, count: 12 });
}

function middleOf(frames) {
    const mid = (k) => Math.floor((Math.min(...frames.map(f => f[k])) + Math.max(...frames.map(f => f[k]))) / 2);
    return new Vec3(mid('x'), frames[0].y, mid('z'));
}

/** Where to stand by the frames: on the floor of the room or its stairs, no lava at the feet. The nearest first. */
function placesByPortal(bot, middle) {
    const found = [];
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    for (let dx = -5; dx <= 5; dx++) for (let dz = -5; dz <= 5; dz++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dz));
        if (ring < 3) continue;
        for (let dy = -3; dy <= 1; dy++) {
            const [x, y, z] = [middle.x + dx, middle.y + dy, middle.z + dz];
            const floor = at(x, y - 1, z);
            if (!isSolid(floor) || floor.name === 'spawner' || at(x, y, z)?.name !== 'air' && at(x, y, z)?.name !== 'cave_air' || isSolid(at(x, y + 1, z))) continue;
            if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => at(x + a, y, z + b)?.name === 'lava' || at(x + a, y - 1, z + b)?.name === 'lava')) continue;
            found.push({ pos: new Vec3(x, y, z), cost: ring * 3 + Math.abs(dy) });
        }
    }
    return found.sort((a, b) => a.cost - b.cost).map(f => f.pos);
}

/** Gets the bot from above ground, or from anywhere in the stronghold, into the portal room. */
async function goToPortalRoom(bot, middle) {
    const there = () => placesByPortal(bot, middle).some(pos => pos.offset(0.5, 0, 0.5).distanceTo(bot.entity.position) < 1.5);
    for (let round = 0; round < 5 && !there() && !bot.interrupt_code; round++) {
        const place = placesByPortal(bot, middle)[round] ?? placesByPortal(bot, middle)[0];
        if (!place) return false;
        const drop = bot.entity.position.y - place.y;
        if (drop > 10) {
            // straight down beside the room, on whichever side has the most solid way: the search of the
            // pathfinder does not get through forty blocks of stone, and a shaft into the room ends in a fall
            const top = Math.floor(bot.entity.position.y) - 1;
            const shafts = [];
            for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const out of [9, 13]) {
                const [x, z] = [middle.x + a * out, middle.z + b * out];
                let bad = 0;
                for (let y = place.y - 1; y <= top; y++) for (const [c, d] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
                    const block = bot.blockAt(new Vec3(x + c, y, z + d));
                    if (block && !isKnown(bot, block.position)) continue; // on honest nobody knows what is in the rock
                    if (!block || block.name === 'lava' || block.name === 'water') bad += 20;
                    else if (!isSolid(block)) bad += c || d ? 1 : 3;
                }
                shafts.push({ x, z, bad: bad + out });
            }
            shafts.sort((p, q) => p.bad - q.bad);
            const shaft = shafts[round % shafts.length];
            await walkWithin(bot, () => flat(bot.entity.position, shaft), () => goToGoal(bot, new pf.goals.GoalNearXZ(shaft.x + 0.5, shaft.z + 0.5, 1)));
            if (bot.interrupt_code) return false;
            if (flat(bot.entity.position, { x: shaft.x, z: shaft.z }) < 4) await digDown(bot, Math.round(bot.entity.position.y - place.y));
        }
        if (bot.interrupt_code) return false;
        await walkWithin(bot, () => place.distanceTo(bot.entity.position), () => goToPosition(bot, place.x + 0.5, place.y, place.z + 0.5, 1), { ms: 120000, stall: 40000, gain: 4 });
    }
    return there();
}

const FIGHT_MODES = ['self_defense', 'aggression', 'cowardice'];
/**
 * Silverfish are dealt with by openEndPortal, and self_defense would end it for each one. With anything else about (a
 * creeper) the modes answer.
 */
export function leaveSilverfishToUs(bot) {
    const others = Object.values(bot.entities).some(e => e !== bot.entity && e.name !== 'silverfish' && isHostile(e) && e.position.distanceTo(bot.entity.position) < 16);
    for (const mode of FIGHT_MODES) others ? bot.modes.unpause(mode) : bot.modes.pause(mode);
}

/** Hits the silverfish that come within reach, until none is near or the time is over. */
async function swatSilverfish(bot, ms = 15000, within = 8) {
    const start = Date.now();
    while (Date.now() - start < ms && !bot.interrupt_code) {
        const fish = entitiesNamed(bot, 'silverfish').filter(e => e.position.distanceTo(bot.entity.position) < within)
            .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0];
        if (!fish) return;
        const weapon = bestWeapon(bot, true);
        if (weapon && bot.heldItem?.type !== weapon.type) await bot.equip(weapon, 'hand');
        if (fish.position.distanceTo(bot.entity.position) < 3) {
            await bot.lookAt(fish.position.offset(0, 0.2, 0), true);
            bot.attack(fish);
            await wait(620);
        } else await wait(150);
    }
}

/**
 * In the overworld: whether the bot is ready for the End (end_spawn.js), and if not, says what is missing. `options`
 * go to endReadiness: the portal is opened before the bed cell beside its room is made, so that leaves out the spawn.
 */
function readyForEnd(bot, override, options = {}) {
    if (override || !inOverworld(bot)) return true;
    const ready = endReadiness(bot, options);
    if (ready.ready) return true;
    log(bot, `${ready.text} Give it again with override true to go anyway.`);
    return false;
}

export async function openEndPortal(bot, override = false) {
    /**
     * Open the end portal of a stronghold: dig down to its portal room, break the silverfish spawner, and put eyes of ender in the frames that have none. Start within about 60 blocks of the stronghold (see locateStronghold), with 12 eyes and a pickaxe. It does not ask whether you are ready for the End, it only says what is still missing (bow and arrows, blocks, a spare pickaxe, food): that is asked by enterEndPortal, at the step into it. The respawn point by the portal comes after, with setSpawnNearPortal. Can be called again to go on. Does not go through.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {boolean} override, go on even when not everything for the End is there. Defaults to false.
     * @returns {Promise<boolean>} true if the portal is open.
     * @example
     * if (await skills.openEndPortal(bot)) await skills.enterEndPortal(bot);
     **/
    // each go says in the log where it began and why it ended: what it told is lost when something interrupts it
    const at = () => `at ${bot.entity.position.floored()}, health ${Math.round(bot.health)}`, told = (bot.output ?? '').length;
    console.log(`openEndPortal begins ${at()}`);
    let open = false;
    try { open = await openPortal(bot, override); }
    catch (err) { log(bot, `Opening the portal broke off on an error: ${err.message}. Give it again to go on.`); }
    console.log(`openEndPortal ended ${at()}: ${open ? 'the portal is open' : 'not open'}${bot.interrupt_code ? ', interrupted' : ''}. ${(bot.output ?? '').slice(told).trim().slice(-400)}`);
    return open;
}

async function openPortal(bot, override) {
    if (!inOverworld(bot)) { log(bot, 'Strongholds are in the overworld.'); return false; }
    // (r4) no question here about bow, arrows, blocks or food: down there the bot is shut in, and up here it went about by night for them and
    // died. Only the step into the End asks (enterEndPortal). What is missing is said once
    const note = override ? '' : goingDownNote(bot);
    if (note) log(bot, note);
    await creeperFirst(bot); // not out of the cell that the reflexes built, with the creeper still outside
    if (bot.interrupt_code) return false;
    let frames = portalFrames(bot);
    const stairs = bot.stronghold;
    if (frames.length === 0 && stairs) {
        const far = flat(bot.entity.position, stairs);
        if (far > 100) { log(bot, `No portal frame in sight, and the stronghold at x ${stairs.x}, z ${stairs.z} is ${Math.round(far)} blocks away. Go there first.`); return false; }
        if (!isHonest() || far > 24) await walkWithin(bot, () => flat(bot.entity.position, stairs), () => goToGoal(bot, new pf.goals.GoalNearXZ(stairs.x, stairs.z, 2)), { ms: 120000, stall: 30000 });
        await wait(1500); // for the chunks there
        frames = portalFrames(bot);
    }
    if (frames.length === 0 && stairs && isHonest() && !bot.interrupt_code) {
        const tend = async () => { leaveSilverfishToUs(bot); await swatSilverfish(bot, 8000, 5); if (bot.health < 14) await heal(bot); };
        // all the way, not only at the stops: with the modes paused nothing hits back at a zombie that comes while it walks or digs
        const watch = setInterval(() => leaveSilverfishToUs(bot), 300);
        try { frames = (await findPortalRoom(bot, { tend })).frames; }
        finally { clearInterval(watch); for (const mode of FIGHT_MODES) bot.modes.unpause(mode); }
        if (frames.length === 0) return false; // it said why
    }
    if (bot.interrupt_code) return false;
    if (frames.length === 0) {
        log(bot, 'There is no end portal frame in the loaded chunks (about 100 blocks around you). Find the stronghold with eyes of ender, or go on to another side of it.');
        return false;
    }
    if (frames.length < 12) { // a chunk of the room is still to come
        await wait(2000);
        frames = portalFrames(bot);
    }
    const middle = middleOf(frames);
    log(bot, `The end portal is at ${middle.x}, ${middle.y}, ${middle.z}.`);
    if (!await goToPortalRoom(bot, middle)) {
        if (!bot.interrupt_code) log(bot, `Did not get into the portal room. You are at ${bot.entity.position.floored()}.`);
        return false;
    }
    try { return await fillFrames(bot, frames, middle); }
    finally {
        if (frames.every(f => bot.blockAt(f))) noteFrames(bot, frames.filter(f => hasEye(bot.blockAt(f))).length); // else it died, and is far off
        for (const mode of FIGHT_MODES) bot.modes.unpause(mode);
    }
}

/** In the portal room: the spawner broken, and an eye in every frame that has none. */
async function fillFrames(bot, frames, middle) {
    leaveSilverfishToUs(bot);
    const spawner = findSeenBlocks(bot, { matching: bot.registry.blocksByName.spawner.id, maxDistance: 16, count: 1 })[0];
    if (spawner && !bot.interrupt_code) {
        await breakBlockAt(bot, spawner.x, spawner.y, spawner.z);
        if (bot.blockAt(spawner)?.name === 'spawner') log(bot, 'The silverfish spawner is still there: silverfish keep coming.');
    }
    await swatSilverfish(bot);

    const empty = () => frames.filter(f => !hasEye(bot.blockAt(f)));
    await craftEyes(bot, empty().length);
    const misses = new Map(); // clicks that put no eye in: a silverfish in the way takes one, so the others first and then again
    let stuck = 0;
    while (!bot.interrupt_code && countOf(bot, 'ender_eye') > 0) {
        leaveSilverfishToUs(bot);
        await swatSilverfish(bot, 5000, 3); // one further off may be behind a wall
        const left_over = empty().filter(f => (misses.get(f) ?? 0) < 5), fewest = Math.min(...left_over.map(f => misses.get(f) ?? 0));
        const todo = left_over.filter(f => (misses.get(f) ?? 0) === fewest);
        if (!todo.length) break;
        // from a place clear of the lava, which can run out over the floor beside its pool (by_the_portal.js)
        let hit = byLava(bot, middle) ? null : frameInReach(bot, todo);
        if (!hit && await goToFrames(bot, todo, middle)) hit = frameInReach(bot, todo);
        // closed in by its own reflexes in the fight with the silverfish: no walk digs that open
        if (!hit && !bot.interrupt_code && await leaveCellByFrames(bot, middle)) { await swatSilverfish(bot, 5000, 4); continue; }
        if (!hit && !bot.interrupt_code) { // lava on the floor shuts it in, or shuts the rest off
            await damLava(bot, middle);
            if (await goToFrames(bot, todo, middle) || await goToFrames(bot, todo, middle, true)) hit = frameInReach(bot, todo);
            hit ??= frameInReach(bot, todo); // from where it stands, rather than not at all
        }
        if (bot.interrupt_code) break;
        if (!hit) {
            console.log(`By the portal: no way to the frames at ${todo.join(' ')} from ${bot.entity.position.floored()}, go ${stuck + 1}`);
            if (++stuck > 3) break;
            if (stuck === 2 && await lookFromEdges(bot, middle)) continue; // the floor beside the platform is not seen from its middle
            await wait(500);
            continue;
        }
        stuck = 0;
        const { frame, click } = hit;
        await bot.equip(bot.registry.itemsByName.ender_eye.id, 'hand');
        await bot.lookAt(click.point, true);
        try { await bot.activateBlock(bot.blockAt(frame), click.face, click.cursor); } catch (err) { /* seen by the frame, below */ }
        for (let i = 0; i < 20 && !hasEye(bot.blockAt(frame)); i++) await wait(50);
        if (!hasEye(bot.blockAt(frame))) {
            misses.set(frame, (misses.get(frame) ?? 0) + 1);
            console.log(`By the portal: no eye went into the frame at ${frame} from ${bot.entity.position.floored()}, try ${misses.get(frame)}`);
            await wait(300);
        }
    }
    if (bot.interrupt_code) return false;
    await wait(300);
    const open = bot.blockAt(middle)?.name === 'end_portal';
    const left = empty().length;
    if (open) log(bot, `The end portal is open. Before you go in: a bow with ${READY.arrows} arrows or more, ${READY.blocks} blocks to build with, a pickaxe and a spare one, a sword, food, and a water bucket. There is no way back until the dragon is dead.`);
    else if (left > 0 && countOf(bot, 'ender_eye') > 0) log(bot, `${12 - left} of 12 frames have an eye, and you have ${countOf(bot, 'ender_eye')} more, but ${misses.size ? 'none went into the rest' : 'I found no safe way to where the rest can be reached'} (${empty().join(' ')})${byLava(bot, middle) ? ': lava has run out over the floor by the frames' : ''}. You are at ${bot.entity.position.floored()}. Give it again; if that does not help, walk round the platform on its other side, put blocks into the lava on the floor, or a block or two under yourself to stand at the height of the frames, and put the eyes in by hand (useOn ender_eye).`);
    else if (left > 0) log(bot, `${12 - left} of 12 frames have an eye. ${left} more eyes of ender are needed, and you have ${countOf(bot, 'ender_eye')}.`);
    else log(bot, 'All the frames have an eye, but the portal did not open.');
    return open;
}

// ---- into the End, and onto its island ----

/** The highest solid block of a column between two heights, or null. */
function groundAt(bot, x, z, from = 100, to = 30) {
    for (let y = from; y >= to; y--) {
        const block = bot.blockAt(new Vec3(x, y, z));
        if (isSolid(block)) return block;
    }
    return null;
}

/** From the obsidian platform at 100, 48, 0 to the main island: over the void on blocks the bot lays, or out of the ground. */
async function crossToIsland(bot) {
    const start = bot.entity.position.floored();
    // the nearest place toward the middle with ground all round it, some steps in from the platform: where the island comes
    // up to the platform, the bot stopped on the last of its obsidian, with the void beside it
    let shore = null;
    for (let x = start.x - 10; x > 20 && !shore; x--) {
        const ground = groundAt(bot, x, start.z, 75);
        if (ground?.name === 'end_stone' && [[-2, 0], [-1, 1], [-1, -1], [1, 0]].every(([a, b]) => isSolid(bot.blockAt(ground.position.offset(a, 0, b))) || isSolid(bot.blockAt(ground.position.offset(a, -1, b))))) shore = ground.position;
    }
    if (!shore) { log(bot, 'Do not see the main island from here yet.'); return false; }
    if (flat(start, shore) > 3) await goToPosition(bot, shore.x + 0.5, shore.y + 1, shore.z + 0.5, 2);
    return !bot.interrupt_code && flat(bot.entity.position, shore) < 5;
}

/**
 * The walk to a portal, until the bot is through. It can fall in while the walk still looks for its way, and the walk knows
 * nothing of worlds: it went on to the same place in the End, on a bridge out over the void.
 */
async function walkIntoPortal(bot, portal, through) {
    const said = bot.output;
    let over = false;
    const go = () => goToPosition(bot, portal.x + 0.5, portal.y + 1, portal.z + 0.5, 2);
    (inOverworld(bot) ? walkWithin(bot, () => portal.distanceTo(bot.entity.position), go, { ms: 120000, stall: 40000, gain: 2 }) : go()).catch(() => {}).finally(() => { over = true; });
    while (!over) {
        if (through()) {
            // the care's own way to stop for good: with the goal taken away alone it goes on in hops
            if (bot.walk_care) bot.walk_care.broke_off ??= 'through the portal';
            bot.pathfinder.setGoal(null);
        }
        await wait(50);
    }
    if (through()) bot.output = said; // how far it is to a place in the other world helps nobody
}

export async function enterEndPortal(bot, override = false, without_spawn = false) {
    /**
     * Step into the nearest open end portal. In a stronghold that leads to the End, and the bot goes on from the platform there to the main island (carry about 64 blocks: the way there can be over the void). In the overworld it first checks that you are ready for the End, and says what is missing. In the End, once the dragon is dead, it is the way home and the end of the game.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {boolean} override, in the overworld: go in even when not everything for the End is there. Defaults to false.
     * @param {boolean} without_spawn, in the overworld: go in without a respawn point by the portal. A death then sends you to the world spawn. Defaults to false.
     * @returns {Promise<boolean>} true if the bot came out on the other side.
     * @example
     * await skills.enterEndPortal(bot);
     **/
    if (inOverworld(bot) && !without_spawn) { // whatever the override: without it one death can end the run far from here
        const spawn = spawnState(bot);
        if (!spawn.ok) { log(bot, `Not going into the End: ${spawn.why}. Only if you mean to go in without a respawn point here, give without_spawn true.`); return false; }
    }
    if (!readyForEnd(bot, override)) return false;
    const was_end = inEnd(bot);
    const portals = () => findSeenBlocks(bot, { matching: bot.registry.blocksByName.end_portal.id, maxDistance: 128, count: 16 });
    let portal = portals();
    if (was_end && !portal.length && isHonest()) { // the way out is in the middle of the island in every world: go and look
        await goToGoal(bot, new pf.goals.GoalNearXZ(0, 0, 6)).catch(() => {});
        portal = portals();
    }
    // the exit portal opens when the dragon has done dying, ten seconds after the last blow
    for (let i = 0; i < 60 && was_end && !portal.length && !bot.interrupt_code && (!dragonOf(bot) || phaseOf(dragonOf(bot)) === PHASE.DYING); i++) { await wait(250); portal = portals(); }
    if (portal.length === 0) {
        log(bot, was_end ? 'There is no open exit portal: it opens in the middle of the island when the dragon is dead.' : 'There is no open end portal in the loaded chunks.');
        return false;
    }
    if (inOverworld(bot)) {
        await leaveCell(bot);
        if (bot.interrupt_code) return false;
        // a bed with no place to stand beside it is no respawn point: the server deletes it at the next death
        if (bedHasRoom(bot) === false && !await makeRoom(bot) && !bot.interrupt_code) {
            const told = bot.end_room_told;
            bot.end_room_told = true;
            log(bot, `The place to stand beside your bed is filled with blocks, and I could not dig it free: a death in the End would bring you to the world spawn. ${override && told ? 'Going in all the same, as you said.' : 'Did not go in. Dig it free, or give this again with override true to go anyway.'}`);
            if (!override || !told) return false;
        }
        if (bot.interrupt_code) return false;
    }
    let won = false;
    const credits = (packet) => {
        // the credits roll: the server waits for the client to close them before it lets the player back into the world
        if (packet.reason !== 4 && packet.reason !== 'win_game') return;
        won = true;
        bot._client.write('client_command', bot.supportFeature('respawnIsPayload') ? { payload: 0 } : { actionId: 0 });
    };
    bot._client.on('game_state_change', credits);
    const through = () => won || inEnd(bot) !== was_end;
    try {
        const near = portal.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0];
        await walkIntoPortal(bot, near, through);
        const start = Date.now();
        while (!through() && Date.now() - start < 16000 && !bot.interrupt_code) {
            // the nearest block of it, and every four seconds the next one: something may be in the way to the first
            portal.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
            const edge = portal[Math.floor((Date.now() - start) / 4000) % portal.length];
            if (flat(edge.offset(0.5, 0, 0.5), bot.entity.position) > 5) await walkIntoPortal(bot, edge, through);
            if (through()) break;
            await bot.lookAt(edge.offset(0.5, 1, 0.5), true);
            bot.setControlState('forward', true);
            bot.setControlState('jump', bot.entity.position.y < edge.y + 0.9);
            await wait(100);
        }
    } finally {
        bot.setControlState('forward', false);
        bot.setControlState('jump', false);
        await wait(300);
        bot._client.removeListener('game_state_change', credits);
    }
    if (!through()) { if (!bot.interrupt_code) { const p = bot.entity.position; log(bot, `Did not get into the portal: at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}, its nearest block at ${portal[0]}. Try it again.`); } return false; }
    if (was_end) { log(bot, won ? 'Went through the exit portal. The game is beaten.' : 'Went through the exit portal, back to the overworld.'); return true; }
    await Promise.race([bot.waitForChunksToLoad(), wait(6000)]);
    await wait(500);
    log(bot, `You are in the End, at ${bot.entity.position.floored()}.`);
    if (await crossToIsland(bot)) log(bot, `Crossed to the main island, now at ${bot.entity.position.floored()}. Next: the crystals on the pillars, then the dragon.`);
    else if (!bot.interrupt_code) log(bot, `Still at ${bot.entity.position.floored()}: get to the main island, toward 0, 0. Mind the void.`);
    return true;
}

// ---- the crystals ----

const isBar = (block) => block?.name === 'iron_bars';
const crystalMiddle = (crystal) => crystal.position.offset(0, 1, 0);
/** The crystals on the pillars (a ring 42 blocks out), not ones a player put on the exit portal. */
function pillarCrystals(bot) {
    return entitiesNamed(bot, 'end_crystal').filter(e => Math.hypot(e.position.x, e.position.z) > 25);
}
/** In a cage: under a roof of bars. */
const isRoofed = (bot, crystal) => isBar(bot.blockAt(crystal.position.floored().offset(0, 2, 0)));
/** On the main island, round whose middle the dragon flies. The arenas of the tests lie hundreds of blocks out in the void. */
const onIsland = (pos) => Math.hypot(pos.x, pos.z) < 160;

// ---- what is known of the ten crystals ----
// The server shows a crystal only from near (64 blocks on Paper), and one that was seen is gone from the list again a few
// steps further on. So "none in sight" says nothing: in run 3 a crystal that had been seen, and given up, was reported as
// gone twice, and the dragon healed for eight minutes. What counts is kept here, pillar by pillar, on the bot: it holds
// over a death and over commands. The pillars stand at the same ten places in every world (end_math.js); which are high
// and which have a cage is another matter in each, and is read off the world.

/** From this near a pillar with nothing on it is believed to have lost its crystal: well inside what the server shows. */
const SURE_WITHIN = 52;
/** ...after the bot has been that near for so long, in ms: the server looks for new things to show twice a second or less. */
const SURE_AFTER = 1500;

const freshLedger = () => PILLARS.map(({ x, z }) => ({ x, z, state: 'unknown', at: null, id: null, caged: false, why: null, near_since: null }));

/** The ten pillars as this bot knows them: state 'unknown', 'standing' or 'gone'; where its crystal is; why it was given up. */
export const pillarsOf = (bot) => (bot.end_pillars ??= freshLedger());

/** Looks once at what is in sight, and writes it down. Called all the time while a command of the End runs. */
export function lookAtPillars(bot, now = Date.now()) {
    const pillars = pillarsOf(bot);
    // a gap between two looks: how long the bot has been near is not known
    const gap = !inEnd(bot) || !(bot.health > 0) || now - (bot.end_looked_at ?? 0) > 1000;
    bot.end_looked_at = now;
    if (gap) for (const p of pillars) p.near_since = null;
    if (!inEnd(bot) || !(bot.health > 0)) return pillars; // dying, everything goes out of sight
    const crystals = entitiesNamed(bot, 'end_crystal'), me = bot.entity.position;
    for (const p of pillars) {
        const seen = crystals.find(e => flat(e.position, { x: p.x + 0.5, z: p.z + 0.5 }) < 3);
        const near = flat(me, p) < SURE_WITHIN && !!bot.blockAt(new Vec3(p.x, 60, p.z));
        p.near_since = near ? p.near_since ?? now : null;
        if (seen) Object.assign(p, { state: 'standing', at: seen.position.floored(), id: seen.id, caged: isRoofed(bot, seen) });
        else if (near && now - p.near_since >= SURE_AFTER) Object.assign(p, { state: 'gone', why: null });
    }
    return pillars;
}

const onPillar = (bot, crystal) => pillarsOf(bot).find(p => flat(crystal.position, { x: p.x + 0.5, z: p.z + 0.5 }) < 3) ?? null;

/** Keeps the bot looking until `ms` are over or every pillar is known. */
async function lookRound(bot, ms, watch = null) {
    const start = Date.now();
    do { lookAtPillars(bot); await wait(100); }
    while (Date.now() - start < ms && !(watch ? watch.stopped() : bot.interrupt_code) && pillarsOf(bot).some(p => p.state === 'unknown'));
    lookAtPillars(bot);
}

/** What is known of the crystals, for the model: never that none is left when that is not known. */
export function crystalReport(bot) {
    const pillars = pillarsOf(bot), of = (state) => pillars.filter(p => p.state === state);
    const standing = of('standing'), unknown = of('unknown'), gone = of('gone').length;
    if (gone === pillars.length) return 'All 10 crystals are gone.';
    const parts = [`${gone} of 10 gone`];
    if (standing.length) parts.push(`${standing.length} standing: ${standing.map(p => `${p.caged ? 'in a cage ' : ''}at ${p.at.x}, ${p.at.y}, ${p.at.z}${p.why ? ` (${p.why})` : ''}`).join('; ')}`);
    if (unknown.length) parts.push(`${unknown.length} not seen from near enough to tell: the pillar${unknown.length > 1 ? 's' : ''} at ${unknown.map(p => `x ${p.x}, z ${p.z}`).join('; ')}`);
    return `Crystals: ${parts.join('. ')}.`;
}

// ---- watching over a long command ----
// In run 2 destroyCrystals never looked at the health: it walked to the next cage straight past the fountain, where
// the dragon sat, and went from 20 to 4 in moments. The first stop came from the model's wake at 4,
// and the pathfinder's own stop then waits for the next step of the way, which a bot thrown about by the dragon never
// reaches: it ran on into it for a second more, and died. The modes that would have got it away were paused, as they
// are for the whole command (onItsOwn). So the command watches for itself, stops the walk at once, and closes in.

/**
 * In the open with the dragon at the bot it breaks off sooner than at BREAK_OFF_HEALTH: in run 2 three of its hits took
 * 6.4 and the fall after them 9, and closing in takes two to four seconds. From 14 that is still done before 5.
 */
export const OPEN_BREAK_OFF_HEALTH = 14;
/** The phases in which the dragon comes at a player: flies at it, shoots at it, or comes down to the fountain. */
const COMING = [PHASE.STRAFING, PHASE.CHARGING, PHASE.APPROACH, PHASE.LANDING];

const dragonOf = (bot) => entitiesNamed(bot, 'ender_dragon')[0] ?? null;

/** Nothing over the head, or a side of the feet or the head that is open to the sky. */
function inTheOpen(bot) {
    try { return !isClosed(bot) && openings(bot).some(opening => opening.sky); } catch (err) { return true; }
}

/**
 * Why a long command of the End should break off and close in now, or null: badly hurt; or hurt, in the open, with the
 * dragon at the bot or just hit by what can not be hit back (a fireball the dragon shot from far off, its breath, a fall
 * it threw the bot into: the dragon itself may be out of sight then).
 */
export function breakOffReason(bot, now = Date.now()) {
    const health = bot.health;
    if (!(health > 0)) return null;
    if (health <= BREAK_OFF_HEALTH) return `health ${Math.round(health)}`; // at it, as the modes do: wake.js stops the command at 10
    if (health >= OPEN_BREAK_OFF_HEALTH) return null;
    const dragon = dragonOf(bot), far = dragon ? dragon.position.distanceTo(bot.entity.position) : Infinity;
    const at_bot = !!dragon && (isPerched(phaseOf(dragon)) ? far < 20 : COMING.includes(phaseOf(dragon)) && far < 24);
    const hit_from_off = now - (bot.lastDamageTime ?? 0) < 4000 && !attackerOf(bot);
    if (!(at_bot || hit_from_off) || !inTheOpen(bot)) return null;
    return `health ${Math.round(health)} in the open, ` + (at_bot ? `with the dragon ${Math.round(far)} blocks off` : 'hurt by what can not be hit back');
}

/** Stops whatever moves the bot, at once: the pathfinder's own stop waits for the next step of the way. */
function halt(bot) {
    try { bot.pathfinder?.setGoal(null); } catch (err) { /* nothing to stop */ }
    try { bot.clearControlStates?.(); } catch (err) { /* idem */ }
    try { if (bot.targetDigBlock) bot.stopDigging?.(); } catch (err) { /* idem */ }
}

/**
 * Watches over a long command: every loop of it asks `stopped()`, which is true once it was told to stop from outside or
 * once breakOffReason has a reason (then in `why`). Either way the walk is stopped at once, and a goToGoal begun after
 * that throws at its start (bot.walk_care.broke_off, as for a goTo command). With a reason bot.breaking_off is set at
 * once, as breakOff does: wake.js then does not stop the command for the low health while it unwinds to close in.
 * `end()` when done, just before breakOff.
 */
export function watchOver(bot) {
    const care = { safe: false, tunnel: false, broke_off: null }, before = bot.walk_care;
    const watch = { why: null, halted: false, stopped: () => !!bot.interrupt_code || !!watch.why };
    const look = () => {
        if (!watch.why && !bot.interrupt_code) watch.why = breakOffReason(bot);
        if (watch.why && !care.broke_off) { care.broke_off = `broke off: ${watch.why}`; bot.breaking_off = true; }
        if (watch.stopped() && !watch.halted) { watch.halted = true; halt(bot); }
    };
    if (!before) bot.walk_care = care;
    look(); // given while it is hurt already: no crystal may be left, and then the command is over before the first round
    const timer = setInterval(look, 100);
    bot.on?.('health', look);
    watch.end = () => {
        clearInterval(timer);
        bot.removeListener?.('health', look);
        if (bot.walk_care === care) bot.walk_care = before ?? null;
        if (care.broke_off) bot.breaking_off = false; // breakOff sets it again, before anything else can run
    };
    return watch;
}

/** Waits for a promise, or until the watch says stop: a block that the server refuses holds placeBlock up for five seconds. */
async function orStop(promise, watch) {
    let timer;
    promise.catch(() => {}); // what comes after a stop is nobody's business
    const stop = new Promise(resolve => { timer = setInterval(() => { if (watch.stopped()) resolve(null); }, 50); });
    try { return await Promise.race([promise, stop]); } finally { clearInterval(timer); }
}

/** goToGoal that ends when the watch says stop. True when it got there. */
async function walkTo(bot, goal, watch) {
    if (watch.stopped()) return false;
    const done = await orStop(goToGoal(bot, goal).then(() => true, () => false), watch);
    return done === true && !watch.stopped();
}

/**
 * A walk on the main island that keeps off its middle: round by the ring when the straight way would come near it.
 * With the dragon down there, not to a goal in the middle at all.
 */
async function travel(bot, goal, to, watch) {
    noteWater(bot);
    if (bot.end_water) await takeWater(bot, watch);
    if (onIsland(to) && Math.hypot(to.x, to.z) < MIDDLE_KEEP_OFF && dragonDown(bot)) return false;
    const legs = onIsland(bot.entity.position) && onIsland(to) ? ringWay(bot.entity.position, to) : [];
    for (const leg of legs) {
        if (flat(bot.entity.position, leg) < 4) continue;
        if (!await walkClear(bot, new pf.goals.GoalNearXZ(leg.x, leg.z, 3), watch) && watch.stopped()) return false;
    }
    return await walkClear(bot, goal, watch);
}

// ---- shots from the ground ----
// An open crystal is shot straight. One in a cage is shot from above, through the roof of its cage (lobArc in
// end_math.js): measured on 1.21.6, a lob from the ground hits about two times in five. So nobody has to climb a pillar,
// where the dragon throws a player down, and no cage has to be opened. Runs 2 and 3 each lost a life and 24 minutes
// in run 3 to shafts up a pillar.

/** The shot at a crystal from a place to stand (the feet), or null when something is in the way. */
function shotAt(bot, crystal, feet) {
    return arrowArc(feet.offset(0, 1.62, 0), crystalMiddle(crystal), (x, y, z) => isSolid(bot.blockAt(new Vec3(x, y, z))));
}

/** The lob at a crystal from a place to stand, or null: too far, or something other than the bars of its cage in the way. */
export function lobAt(bot, crystal, feet) {
    const eye = feet.offset(0, 1.62, 0), aim = lobArc(eye, crystal.position);
    if (!aim) return null;
    const path = arrowPath(eye, crystal.position.offset(0, 1.8, 0), aim.pitch, (x, y, z) => {
        const block = bot.blockAt(new Vec3(x, y, z));
        return isSolid(block) && !isBar(block) ? HARD : PASS;
    }, { radius: 1, reach: 0 });
    return path.hit ? aim : null;
}

/** A crystal goes off with a blast that reaches 12 blocks. */
const BLAST = 13;

/** Whether a place is one to stand and shoot from: not in the dragon's middle, not over the edge, no cloud by it, out of the blast. */
function fitToShootFrom(bot, crystal, feet) {
    const out = Math.hypot(feet.x, feet.z);
    if (onIsland(crystal.position) && (out < MIDDLE_KEEP_OFF || out > 60)) return false;
    return feet.distanceTo(crystal.position) >= BLAST && !cloudAt(bot, feet, 2.5);
}

/** Places on the ground from which `aim` (shotAt or lobAt) has a shot at a crystal, the nearest to the bot first, `most` of them. */
function shootingPlaces(bot, crystal, aim, most = 4) {
    const c = crystal.position, places = [];
    for (let deg = 0; deg < 360; deg += 15) for (const out of [8, 13, 18, 26, 34]) {
        const x = Math.floor(c.x + Math.cos(deg * Math.PI / 180) * out), z = Math.floor(c.z + Math.sin(deg * Math.PI / 180) * out);
        const ground = groundAt(bot, x, z, Math.floor(c.y), Math.floor(c.y) - 60);
        if (ground?.name !== 'end_stone') continue;
        const feet = ground.position.offset(0.5, 1, 0.5);
        if (fitToShootFrom(bot, crystal, feet)) places.push({ feet, far: feet.distanceTo(bot.entity.position) });
    }
    const found = [];
    for (const { feet } of places.sort((a, b) => a.far - b.far)) {
        if (found.length >= most) break;
        if (found.every(f => f.distanceTo(feet) > 6) && aim(bot, crystal, feet)) found.push(feet);
    }
    return found;
}

/** The nearest place on a ring round the middle of the island, on the side the bot is on: no way through the middle. */
function ringGoal(pos, out) {
    const angle = Math.atan2(pos.z, pos.x);
    return new pf.goals.GoalNearXZ(Math.round(Math.cos(angle) * out), Math.round(Math.sin(angle) * out), 2);
}

const cloudsOf = (bot) => entitiesNamed(bot, 'area_effect_cloud').map(e => ({ id: e.id, x: e.position.x, y: e.position.y, z: e.position.z, radius: cloudRadius(e) }));

/** The clouds that hurt: a breath or a fireball of the dragon that lies where the bot stands, or as good as. */
function cloudAt(bot, pos, margin = 0.6, clouds = cloudsOf(bot)) {
    return clouds.find(c => flat(c, pos) < c.radius + margin && c.y < pos.y + 1.8 && c.y + 0.5 > pos.y - 0.3) ?? null;
}

/** Whether a body can go on over the ground at this column, from feet at `y`: a step up, level, or as far as three down. */
function footing(bot, x, y, z) {
    for (const dy of [1, 0, -1, -2, -3]) {
        const feet = new Vec3(Math.floor(x), Math.floor(y + 0.01) + dy, Math.floor(z));
        if (isSolid(bot.blockAt(feet.offset(0, -1, 0)))) return !isSolid(bot.blockAt(feet)) && !isSolid(bot.blockAt(feet.offset(0, 1, 0)));
    }
    return false;
}

/**
 * Out of the clouds when the bot stands in one, by the keys and at once: every second in one takes 6 health on normal.
 * The reflex does the same when it is on, and then this only waits for it: two that steer end in the cloud.
 */
async function leaveCloud(bot, watch = null) {
    const stopped = () => (watch ? watch.stopped() : !!bot.interrupt_code);
    let ran = false;
    for (let i = 0; i < 100 && !stopped() && (bot.escaping || cloudAt(bot, bot.entity.position)); i++) {
        if (i === 0) bot.pathfinder.setGoal(null);
        if (!bot.escaping) {
            const p = bot.entity.position, yaw = wayOutOfClouds(p, cloudsOf(bot), (x, z) => footing(bot, x, p.y, z));
            if (yaw === null) { await goToGoal(bot, ringGoal(p, Math.hypot(p.x, p.z) + 8)).catch(() => {}); return; } // digging, if need be
            ran = true;
            await bot.look(yaw, 0, true);
            bot.setControlState('forward', true);
            bot.setControlState('sprint', true);
            bot.setControlState('jump', !!bot.entity.isCollidedHorizontally && bot.entity.onGround);
        }
        await wait(50);
    }
    if (ran) bot.clearControlStates();
}

/**
 * A walk over the open ground: nothing dug, and round every cloud. In run 3 the bot died between two that steered it: the
 * reflex ran out of a cloud, and the walk, which knew nothing of it, went on straight back through. So a cloud that
 * comes near ends the way, and it is worked out anew.
 */
async function walkClear(bot, goal, watch) {
    for (let plans = 0; plans < 8 && !watch.stopped(); plans++) {
        await leaveCloud(bot, watch);
        if (watch.stopped()) return false;
        const clouds = cloudsOf(bot), known = new Set(clouds.map(c => c.id));
        const movements = new pf.Movements(bot);
        movements.canDig = false; movements.allow1by1towers = false;
        // not through a cloud, and rather not close by one: it grows. One lies on the ground, half a block high: a step
        // higher up is over it. What a bot stands in or beside already is no wall to it, or it would have no way at all
        const beside = !!cloudAt(bot, bot.entity.position, 1.6);
        movements.exclusionAreasStep.push(block => {
            const feet = block.position.offset(0.5, 0, 0.5);
            return cloudAt(bot, feet, 0.6, clouds) ? (beside ? 40 : 100) : cloudAt(bot, feet, 1.5, clouds) ? 8 : 0;
        });
        bot.pathfinder.setMovements(movements);
        let why = null, poll;
        const cut = new Promise(resolve => {
            poll = setInterval(() => {
                if (watch.stopped()) why = 'stopped';
                else if (bot.escaping || cloudsOf(bot).some(c => !known.has(c.id) && flat(c, bot.entity.position) < c.radius + 10)) why = 'cloud';
                if (why) resolve(false);
            }, 50);
        });
        const there = await Promise.race([bot.pathfinder.goto(goal).then(() => true, () => false), cut]);
        clearInterval(poll);
        if (there) return !watch.stopped();
        bot.pathfinder.setGoal(null);
        if (!why) break; // no such way
    }
    return watch.stopped() ? false : await walkTo(bot, goal, watch);
}

/** The arrows carried. */
const arrowsOf = (bot) => countOf(bot, 'arrow');

/** One full draw, let go at what `aim()` says then: the bot may have been pushed. False when nothing was shot. */
/** Something is at it: that comes before any arrow. */
const underAttack = (bot) => !!attackerOf(bot);
/** ...or a cloud on it, or the reflex running out of one: what the bot is doing is dropped at once. */
const mustMove = (bot) => !!bot.escaping || underAttack(bot) || !!cloudAt(bot, bot.entity.position, 0.4);

async function looseArrow(bot, aim, watch, tally) {
    const bow = bot.inventory.items().find(i => i.name === 'bow');
    // thrown up by the dragon: the hands are for the water bucket until it is down (falls.js)
    for (let i = 0; i < 100 && (bot.falling_to_water || !bot.entity.onGround) && !watch.stopped(); i++) await wait(50);
    let to = aim();
    if (!bow || !to || watch.stopped()) return false;
    if (bot.heldItem?.name !== 'bow') await bot.equip(bow, 'hand');
    bot.clearControlStates();
    await bot.look(to.yaw, to.pitch, true);
    bot.activateItem();
    for (let i = 0; i < 22 && !watch.stopped() && !mustMove(bot); i++) await wait(50);
    // whatever is taken in the hand next lets the string go without a shot
    if (watch.stopped() || mustMove(bot)) return false;
    to = aim();
    if (!to) { bot.deactivateItem(); tally.shot++; return false; }
    await bot.look(to.yaw, to.pitch, true);
    await wait(60);
    bot.deactivateItem();
    tally.shot++;
    return true;
}

/** Waits for an arrow of so many ticks to come down. True once the crystal is gone, which is written down at once. */
async function untilGone(bot, crystal, ticks, watch) {
    for (let i = 0; i < ticks + 10 && bot.entities[crystal.id] && !watch.stopped() && !mustMove(bot); i++) await wait(50);
    // a death takes everything out of sight before the bot is told that it is somewhere else
    if (bot.entities[crystal.id] || !(bot.health > 0) || bot.interrupt_code) return false;
    // still in the End, and still near it: it did not only go out of sight
    if (!inEnd(bot) || flat(bot.entity.position, crystal.position) > SURE_WITHIN) return false;
    const pillar = onPillar(bot, crystal);
    if (pillar && onIsland(crystal.position)) Object.assign(pillar, { state: 'gone', why: null });
    return true;
}

/**
 * Shoots a crystal from the ground: straight when it is open, two arrows from each of two places, and from above when it
 * has a roof of bars or is not hit straight. Only arrows count as tries: driven off by a cloud or a mob it goes on, from
 * where it is or from another place. Returns 'gone', or why not.
 */
async function shootDown(bot, crystal, watch, tally) {
    const ways = isRoofed(bot, crystal) ? [lobAt] : [shotAt, lobAt], began = Date.now();
    let why = isRoofed(bot, crystal) ? 'no place on the ground has a shot at it: into a cage the arrow goes up some 65 blocks and comes down through the roof, with nothing over it' : 'no place on the ground has a shot at it', all = 0;
    for (const aim of ways) {
        const lob = aim === lobAt, aimed = () => aim(bot, crystal, bot.entity.position);
        const most = lob ? 16 : 4, a_place = lob ? 8 : 2;
        let shots = 0, from_here = 0, moves = 0;
        while (shots < most && moves < 10 && Date.now() - began < 120000 && !watch.stopped() && bot.entities[crystal.id]) {
            await leaveCloud(bot, watch);
            if (underAttack(bot)) await fendOff(bot, 20000, watch);
            if (bot.end_water && !angryEnderman(bot, 16)) await takeWater(bot, watch); // not before: poured, taken up and poured again it hit nobody, and died
            if (watch.stopped()) break;
            const elsewhere = from_here >= a_place, to = !elsewhere && fitToShootFrom(bot, crystal, bot.entity.position) ? aimed() : null;
            if (!to) {
                moves++;
                const places = shootingPlaces(bot, crystal, aim), place = (elsewhere ? places.find(p => p.distanceTo(bot.entity.position) > 6) : null) ?? places[0];
                if (!place && !cloudsOf(bot).length) break;
                if (!place) { await wait(1500); continue; } // clouds lie where it could stand: they go
                from_here = 0;
                // onto the very block: the way of the arrow was worked out from there
                await travel(bot, new pf.goals.GoalBlock(Math.floor(place.x), Math.floor(place.y), Math.floor(place.z)), place, watch);
                continue;
            }
            if (arrowsOf(bot) === 0) return 'no arrows left';
            // a lob is five seconds in the air: with arrows to spare three are sent up one behind the other
            const volley = lob && arrowsOf(bot) > 12 ? 3 : 1, before = shots;
            while (shots < before + volley && !watch.stopped() && bot.entities[crystal.id] && await looseArrow(bot, aimed, watch, tally)) { shots++; from_here++; all++; }
            if (shots === before) { await wait(100); continue; }
            why = `${all} arrows missed it`;
            if (await untilGone(bot, crystal, to.ticks, watch)) return 'gone';
        }
        if (!bot.entities[crystal.id]) return await untilGone(bot, crystal, 0, watch) ? 'gone' : 'out of sight before it was hit';
    }
    return watch.stopped() ? 'stopped' : why;
}

/** Picks up the arrows that lie about, the bot's own: those near it and not in the dragon's middle. */
async function gatherArrows(bot, watch) {
    const start = Date.now(), before = arrowsOf(bot), left = new Set();
    while (!watch.stopped() && Date.now() - start < 25000) {
        const me = bot.entity.position;
        const arrow = entitiesNamed(bot, 'arrow').filter(e => !left.has(e.id) && flat(e.position, me) < 32 && Math.abs(e.position.y - me.y) < 8
            && !(onIsland(e.position) && Math.hypot(e.position.x, e.position.z) < MIDDLE_KEEP_OFF)).sort((a, b) => flat(a.position, me) - flat(b.position, me))[0];
        if (!arrow) break;
        left.add(arrow.id);
        const p = arrow.position;
        await walkOnly(bot, new pf.goals.GoalNear(p.x, p.y, p.z, 0.8), 6000, watch);
        await wait(150);
    }
    return arrowsOf(bot) - before;
}

export async function destroyCrystals(bot) {
    /**
     * Destroy the end crystals on the ten pillars, which heal the dragon, with the bow from the ground: the open ones straight, the ones in cages of iron bars from above, by an arrow shot nearly straight up that comes down through the roof of the cage. So never climb a pillar and never open a cage. Goes round the island to every pillar whose crystal is not known to be gone, keeps off the middle, where the dragon sits, and breaks off and closes in when hurt (at 10 or under, or under 14 in the open with the dragon coming). Says for each crystal whether it is gone, stands, or was not seen, and remembers that. Needs a bow and 28 arrows (about 20 are used), and a few blocks to close in with. Start on the main island. Can be called again to go on.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {Promise<boolean>} true if all ten are known to be gone.
     * @example
     * await skills.destroyCrystals(bot);
     **/
    if (!inEnd(bot)) { log(bot, `The crystals are in the End.${bot.end_pillars ? ` ${crystalReport(bot)}` : ''}`); return false; }
    return await onItsOwn(bot, () => shootThemAll(bot));
}

/** What there is to do: the pillars whose crystal stands or may stand, or away from the island whatever crystal is in sight. */
function crystalsToDo(bot) {
    if (onIsland(bot.entity.position)) return pillarsOf(bot).filter(p => p.state !== 'gone');
    return pillarCrystals(bot).map(e => ({ x: Math.floor(e.position.x), z: Math.floor(e.position.z), state: 'standing', at: e.position.floored(), id: e.id, caged: isRoofed(bot, e) }));
}

async function shootThemAll(bot) {
    if (!bot.interrupt_code && !canShoot(bot)) {
        await lookRound(bot, SURE_AFTER + 200);
        log(bot, `No bow with arrows, so nothing was done.${snowballsOn() ? ' ' + CRYSTAL_SNOWBALLS : ''} ${onIsland(bot.entity.position) ? crystalReport(bot) : ''}`);
        return false;
    }
    const watch = watchOver(bot);
    const tried = new Map(); // by pillar: how often it was gone to, and why it was given up
    const recordOf = (p) => { const key = `${p.x},${p.z}`; if (!tried.has(key)) tried.set(key, { visits: 0, why: null }); return tried.get(key); };
    const tally = { shot: 0, destroyed: 0 }, arrows_before = arrowsOf(bot);
    const stood = new Set(); // the pillars whose crystal was seen standing under this command: an arrow can also hit after its time, or another one
    const looking = setInterval(() => { for (const p of lookAtPillars(bot)) if (p.state === 'standing') stood.add(p); }, 100);
    const on_island = onIsland(bot.entity.position);
    let no_arrows = false;
    try {
        await lookRound(bot, on_island ? SURE_AFTER + 200 : 0, watch);
        while (!watch.stopped() && inEnd(bot)) {
            await leaveCloud(bot, watch);
            await fendOff(bot, 20000, watch);
            if (watch.stopped()) break;
            if (bot.health < 18) await heal(bot);
            const me = bot.entity.position;
            // the nearest first, a cage a little later: with few arrows the open ones, one arrow each, come before it
            const later = (p) => (p.caged ? (arrowsOf(bot) < 15 ? 200 : 15) : 0);
            const next = crystalsToDo(bot).filter(p => !recordOf(p).why).sort((a, b) => flat(a, me) + later(a) - flat(b, me) - later(b))[0];
            if (!next) break;
            const record = recordOf(next), crystal = next.state === 'standing' ? bot.entities[next.id] : null;
            if (!crystal) {
                // out of sight from here: to the ring round the middle on its side, and a look
                if (record.visits++ >= 6) { record.why = 'could not get near it'; continue; }
                const out = Math.hypot(next.x, next.z), there = { x: Math.round(next.x / out * RING_OUT), z: Math.round(next.z / out * RING_OUT) };
                await travel(bot, new pf.goals.GoalNearXZ(there.x, there.z, 3), there, watch);
                for (let i = 0; i < 25 && !watch.stopped() && !mustMove(bot) && flat(bot.entity.position, next) < SURE_WITHIN && next.state !== 'gone' && !bot.entities[next.id]; i++) await wait(100);
                continue;
            }
            if (!canShoot(bot)) {
                if (no_arrows || await gatherArrows(bot, watch) <= 0) { record.why = 'no bow and arrows left'; break; }
                continue;
            }
            const at = crystal.position.floored(), how = await shootDown(bot, crystal, watch, tally);
            if (how === 'gone') { tally.destroyed++; log(bot, `Destroyed the crystal at ${at.x}, ${at.y}, ${at.z}${next.caged ? ', in its cage' : ''}.`); }
            else if (how === 'no arrows left') { if (no_arrows || await gatherArrows(bot, watch) <= 0) { no_arrows = true; record.why = how; } }
            else if (!watch.stopped()) { if (how !== 'out of sight before it was hit' || record.visits++ >= 2) record.why = how; }
        }
    } finally {
        clearInterval(looking);
        watch.end();
    }
    for (const p of pillarsOf(bot)) p.why = p.state === 'standing' ? recordOf(p).why : null;
    const destroyed = on_island ? [...stood].filter(p => p.state === 'gone').length : tally.destroyed;
    const used = `Destroyed ${destroyed} crystals with ${Math.max(tally.shot, arrows_before - arrowsOf(bot))} arrows, ${arrowsOf(bot)} left.`;
    // after a death nothing round the bot tells of the End: only what was written down before
    if (!inEnd(bot)) { log(bot, `Ended by your death: you are not in the End any more. ${used} ${on_island ? crystalReport(bot) : ''}`); return false; }
    const all = () => (on_island ? pillarsOf(bot).every(p => p.state === 'gone') : pillarCrystals(bot).length === 0);
    // done or broken off, it does not stay standing in the open with the dragon about: into the ground at once, whatever
    // the health (run 2, death 6 came after the crystals in reach were gone)
    if (watch.why) bot.breaking_off = true; // until breakOff takes over, or a mode comes in between
    if (watch.why && !bot.interrupt_code) { await leaveCloud(bot); await restInWater(bot); }
    if (!bot.interrupt_code) await dryFeet(bot);
    bot.breaking_off = false;
    if (watch.why && !bot.interrupt_code) await breakOff(bot, { why: watch.why });
    // not when all ten are gone and it is well: the dragon lands soon then, and its first look for a player counts for good.
    // The game keeps for each mob whom it can see, and never clears that for the dragon: a bot that was closed in at the first
    // landing is not seen at any later one either, and then it sits for five seconds only, without turning to the bot
    else if (!bot.interrupt_code && !isClosed(bot) && !(all() && bot.health > 12)) await breakOff(bot, { why: all() ? 'the crystals are done' : 'no more to do from here', heal_to: Math.min(16, bot.health) });
    const whyNot = (e) => recordOf({ x: Math.floor(e.position.x), z: Math.floor(e.position.z) }).why;
    const others = pillarCrystals(bot).map(e => `${e.position.floored()}${isRoofed(bot, e) ? ' (caged)' : ''}${whyNot(e) ? `: ${whyNot(e)}` : ''}`);
    log(bot, `${used} ${watch.why ? `Broke off: ${watch.why}. ` : ''}` + (on_island ? crystalReport(bot) : others.length ? `${others.length} in sight: ${others.join('; ')}.` : 'None is in sight.') + waterLeft(bot));
    return all();
}

// ---- the dragon ----
// It can be hit by hand only while it sits on the bedrock pillar in the middle. Then its head hangs six and a half
// blocks out, a block below its feet. Measured with the bot on the ground under it: the neck and the head hit what they
// touch for 10 and throw it six blocks up, and the breath lies on the ground from four blocks out to fourteen. A bot
// that stands two blocks down in the ground is under both, and still reaches the head. While it looks round it turns its
// head to the nearest player, but only to one that is as far out as its head: from a pit nearer to the pillar it sat
// through eight breaths with its head on another side, out of reach of the bot.

const phaseOf = (dragon) => dragon?.metadata?.[16];
const healthOf = (dragon) => dragon?.metadata?.[9];

/** The top of the bedrock pillar the dragon lands on, or null when that chunk is not loaded. */
export function perchOf(bot) {
    for (let y = 100; y > 40; y--) if (bot.blockAt(new Vec3(0, y, 0))?.name === 'bedrock') return new Vec3(0, y, 0);
    return null;
}

/** The pit on one side of the pillar, under where the head comes: three by three and two deep, with a step toward the fountain. */
export function pitAt(bot, pillar, [a, b]) {
    const ground = pillar.y - 3; // the blocks of the island's surface there, level with the rim
    const cell = (out, w, y) => new Vec3(a * out + b * w, y, b * out + a * w);
    const across = [0, 1, -1], deep = [7, 6, 5];
    const layer = (y) => deep.flatMap(out => across.map(w => cell(out, w, y)));
    // where the ground is lower than the rim the breath lies lower too, and would reach into the pit
    let low = 0;
    for (let out = 5; out <= 13; out++) for (let w = -2; w <= 2; w++) if (!isSolid(bot.blockAt(cell(out, w, ground)))) low++;
    return {
        side: [a, b], floor: ground - 1, low, cell,
        stand: cell(6, 0, ground - 1).offset(0.5, 0, 0.5),
        above: [4, 5, 6, 7].flatMap(out => across.flatMap(w => [2, 1].map(up => cell(out, w, ground + up)))),
        // the way out before all else: a bot was shut in with the cloud of a fireball, and died of it
        way_out: [cell(5, 0, ground), cell(4, 0, ground)],
        upper: layer(ground), lower: layer(ground - 1),
        under: layer(ground - 2),
        /** The place in the pit nearest to a point, a hand's breadth from its walls. */
        toward: (x, z) => {
            const out = Math.min(7.15, Math.max(4.9, (x - 0.5) * a + (z - 0.5) * b));
            const w = Math.min(1.15, Math.max(-1.15, (x - 0.5) * b + (z - 0.5) * a));
            return { x: a * out + b * w + 0.5, z: b * out + a * w + 0.5 };
        },
    };
}

const inPit = (bot, pit) => flat(bot.entity.position, pit.stand) < 2.1 && bot.entity.position.y < pit.floor + 0.6;

/** True while the dragon sits on the pillar or comes down on it: no time to be beside it on the open ground. */
function dragonDown(bot) {
    const dragon = entitiesNamed(bot, 'ender_dragon')[0];
    return !!dragon && (isPerched(phaseOf(dragon)) || (phaseOf(dragon) === PHASE.LANDING && Math.hypot(dragon.position.x, dragon.position.z) < 18));
}

/** How much a place is on the side of the dragon's head as it sits: 1 straight before it, -1 behind it. */
const toHead = (dragon, x, z) => (x * Math.sin(dragon.yaw) + z * Math.cos(dragon.yaw)) / Math.max(1, Math.hypot(x, z));

/**
 * The pit that is safe to get into while the dragon breathes: away from its head, dug already, and with no cloud on it.
 * Without the last two the bot ran in and out of the breath on such a pit until it was dead. Null when there is none.
 */
export function pitBehind(bot, pits, dragon) {
    const at = bot.entity.position;
    if (bot.health < 12 || phaseOf(dragon) !== PHASE.BREATHING || toHead(dragon, at.x, at.z) >= 0.4) return null;
    return pits.filter(p => toHead(dragon, ...p.side) < 0.3 && !isSolid(bot.blockAt(p.stand)) && !isSolid(bot.blockAt(p.stand.offset(0, 1, 0))) && !cloudAt(bot, p.stand, 1.5))
        .sort((p, q) => flat(p.stand, at) - flat(q.stand, at))[0] ?? null;
}

/** Out of the cloud that lies on the bot, from the pit or beside it. `up` false is the way it was, for the test. */
export async function quitPit(bot, pit, up = true) {
    const dragon = entitiesNamed(bot, 'ender_dragon')[0];
    if (up && flat(bot.entity.position, pit.stand) < 2.1 && bot.entity.position.y < pit.floor + 1.9 && !isPerched(phaseOf(dragon)) && await riseAbove(bot, pit)) return;
    if (inPit(bot, pit)) await climbOut(bot, pit);
    await leaveCloud(bot);
}

/**
 * Gets into a pit. A new one is first a hole of one block two deep, which is done in three seconds and already keeps
 * the bot safe: widenPit makes the rest from in there. Digging it all from above took so long that the dragon came down.
 */
async function takePit(bot, pit) {
    if (inPit(bot, pit)) return true;
    if (pit.under.some(pos => !isSolid(bot.blockAt(pos)))) return false;
    const x = Math.floor(pit.stand.x), z = Math.floor(pit.stand.z);
    const top = groundAt(bot, x, z, pit.floor + 6, pit.floor - 1);
    if (!top) return false;
    const feet = new pf.goals.GoalBlock(x, top.position.y + 1, z);
    const stopped = () => !!bot.interrupt_code;
    if (!await (cloudsOf(bot).length ? walkClear(bot, feet, { stopped }) : walkOnly(bot, feet)) && !stopped()) await goToGoal(bot, feet).catch(() => {});
    if (flat(bot.entity.position, pit.stand) > 0.8) return false;
    await edgeTo(bot, pit.stand.x, pit.stand.z); // the middle of the block, or it hangs on the edge of the next one
    for (let i = 0; i < 7 && bot.entity.position.y > pit.floor + 0.5; i++) {
        if (bot.interrupt_code || !await digOut(bot, new Vec3(x, Math.ceil(bot.entity.position.y - 0.01) - 1, z))) return false;
        for (let t = 0; t < 12 && !(t > 2 && bot.entity.onGround); t++) await bot.waitForTicks(1);
    }
    return inPit(bot, pit);
}

/** Whether some side of a block can be seen and reached from the eyes: only such a one is dug, as a player would. */
const inSight = (bot, pos) => [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(face => clickable(p => bot.blockAt(p), eyesOf(bot), pos, new Vec3(...face)));

/** Digs the next block of the pit from inside. False when it is done. */
async function widenPit(bot, pit) {
    const next = [...pit.way_out, ...pit.upper, ...pit.lower, ...pit.above].find(pos => isSolid(bot.blockAt(pos)) && pos.offset(0.5, 0.5, 0.5).distanceTo(eyesOf(bot)) < 4.4 && inSight(bot, pos));
    return !!next && await digOut(bot, next);
}

/** By how much the dragon's health has to go up before that is taken for a crystal: it heals 1 each half second, by nothing else. */
const HEALED = 6;

/** How far a jump lifts the eyes at the time of the blow. */
const JUMP = 1.1;

/**
 * A blow from the top of a jump. The dragon does not always sit at the same height: up to a block higher its head is
 * out of reach from the floor of the pit, and its neck then passes over a bot that jumps.
 */
async function jumpAndHit(bot, dragon, head) {
    bot.clearControlStates();
    bot.rising = Date.now(); // the reflex for clouds took a jump into the edge of the breath for standing in it, and ran out under the neck
    bot.setControlState('jump', true);
    for (let i = 0; i < 9 && !(i > 3 && bot.entity.velocity.y < 0); i++) await bot.waitForTicks(1);
    bot.setControlState('jump', false);
    const { at, distance } = aimAt(bot, head, eyesOf(bot));
    const hit = distance <= 3 && isPerched(phaseOf(dragon));
    if (hit) {
        await bot.lookAt(new Vec3(at.x, at.y, at.z), true);
        bot.attack({ id: head.id });
    }
    // down again before anything else is decided: in the air the bot counted as out of its pit, or in the breath
    // above it, and climbed out to flee, right into the neck
    for (let i = 0; i < 14 && !bot.entity.onGround; i++) await bot.waitForTicks(1);
    bot.rising = null;
    return hit;
}

/** One block up, on one put under its own feet. */
async function upOne(bot, name) {
    for (let i = 0; i < 12 && !bot.entity.onGround; i++) await bot.waitForTicks(1);
    const feet = bot.entity.position.offset(0, 0.01, 0).floored(), ground = bot.blockAt(feet.offset(0, -1, 0));
    if (!isSolid(ground) || isSolid(bot.blockAt(feet.offset(0, 2, 0)))) return false;
    const item = bot.inventory.items().find(i => i.name === name);
    if (!item) return false;
    if (bot.heldItem?.name !== name) await bot.equip(item, 'hand');
    await bot.look(bot.entity.yaw, -Math.PI / 2, true);
    bot.setControlState('jump', true);
    for (let i = 0; i < 9 && bot.entity.position.y < feet.y + 1.02; i++) await bot.waitForTicks(1);
    bot.setControlState('jump', false);
    bot._placeBlockWithOptions(ground, new Vec3(0, 1, 0), { delta: new Vec3(0.5, 1, 0.5), forceLook: true, swingArm: 'right' }).catch(() => {});
    for (let i = 0; i < 12 && !(i > 2 && bot.entity.onGround); i++) await bot.waitForTicks(1);
    return bot.entity.position.y > feet.y + 0.9;
}

/** The ground beside a hole that is lowest and out of every cloud, one or two blocks from where the bot stands in it. */
function rimBeside(bot, cell) {
    const found = [];
    for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const far of [1, 2]) {
        const top = groundAt(bot, cell.x + a * far, cell.z + b * far, cell.y + 5, cell.y - 1);
        if (!top) break;
        const feet = top.position.offset(0.5, 1, 0.5);
        if (feet.y > cell.y + 1 && !isSolid(bot.blockAt(top.position.offset(0, 2, 0))) && !cloudAt(bot, feet, 0.6)) { found.push({ feet, far }); break; }
        if (feet.y > cell.y + 1) break; // a wall, and nothing to stand on behind it
    }
    return found.sort((p, q) => p.feet.y - q.feet.y || p.far - q.far)[0] ?? null;
}

/**
 * Out of a cloud in a pit: up on blocks of its own under its feet, and over on to the ground beside the pit. A cloud is half
 * a block high and stays where it lies, so one block up is out of it, in half a second; the way out by the step leads three
 * blocks and more through it, and that was the death of a bot four times. The way down off the block leads back into it.
 * While it goes up `bot.rising` tells the reflex for clouds to keep its hands off the keys.
 */
async function riseAbove(bot, pit) {
    const name = blockFor(bot, false);
    if (!name) return false;
    try {
        bot.rising = Date.now();
        if (bot.targetDigBlock) bot.stopDigging();
        bot.clearControlStates();
        // a pit is a shaft first and is made wide at the bottom: rock over its head there, and open sky over the middle
        const roof = () => { const p = bot.entity.position.offset(0, 0.01, 0).floored(); return [2, 3, 4].some(up => isSolid(bot.blockAt(p.offset(0, up, 0)))); };
        if (roof()) await edgeTo(bot, pit.stand.x, pit.stand.z);
        const from = bot.entity.position.offset(0, 0.01, 0).floored();
        for (let up = 2; up < 5; up++) if (isSolid(bot.blockAt(from.offset(0, up, 0)))) { bot.rising = Date.now(); await digOut(bot, from.offset(0, up, 0)); }
        for (let up = 0; up < 3 && cloudAt(bot, bot.entity.position) && !bot.interrupt_code; up++) { bot.rising = Date.now(); if (!await upOne(bot, name)) break; }
        const rim = rimBeside(bot, from);
        if (rim) {
            for (let up = 0; up < 4 && bot.entity.position.y < rim.feet.y - (rim.far === 1 ? 1.1 : 0.1) && !bot.interrupt_code; up++) { bot.rising = Date.now(); if (!await upOne(bot, name)) break; }
            bot.rising = Date.now();
            for (let i = 0; i < 24 && bot.entity.position.y > rim.feet.y - 1.2 && flat(bot.entity.position, rim.feet) > 0.35 && !bot.interrupt_code; i++) {
                await bot.look(Math.atan2(bot.entity.position.x - rim.feet.x, bot.entity.position.z - rim.feet.z), 0, true);
                bot.setControlState('forward', true);
                bot.setControlState('jump', bot.entity.onGround && (rim.far === 2 || bot.entity.position.y < rim.feet.y - 0.5));
                await bot.waitForTicks(1);
            }
        }
    } catch (err) { /* looked at below */ } finally {
        bot.setControlState('forward', false);
        bot.setControlState('jump', false);
        bot.rising = null;
    }
    return !cloudAt(bot, bot.entity.position);
}

/** Out of the pit by its step, by the keys. Only for when it can not go up on a block: the head of a sitting dragon hangs over it. */
async function climbOut(bot, pit) {
    const [a, b] = pit.side;
    for (const out of [5, 3.4]) for (let i = 0; i < 24 && !bot.interrupt_code; i++) {
        const to = { x: a * out + 0.5, z: b * out + 0.5 }, p = bot.entity.position;
        if (flat(p, to) < 0.35) break;
        await bot.look(Math.atan2(p.x - to.x, p.z - to.z), -0.5, true);
        bot.setControlState('forward', true);
        bot.setControlState('jump', true);
        await bot.waitForTicks(1);
    }
    bot.clearControlStates();
}

/** A step or two to a place in the pit, by the keys: the pathfinder is too coarse for half a block. */
async function edgeTo(bot, x, z) {
    for (let i = 0; i < 14 && flat(bot.entity.position, { x, z }) > 0.15; i++) {
        await bot.look(Math.atan2(bot.entity.position.x - x, bot.entity.position.z - z), 0, true);
        bot.setControlState('sneak', flat(bot.entity.position, { x, z }) < 0.6);
        bot.setControlState('forward', true);
        await bot.waitForTicks(1);
    }
    bot.setControlState('forward', false);
    bot.setControlState('sneak', false);
}

export async function fightDragon(bot, max_minutes = 8, with_crystals = false) {
    /**
     * Kill the ender dragon with the sword: dig a small pit by the exit portal in the middle of the island, where its breath and its neck pass over the bot, wait there until it lands, and hit its head for as long as it sits. It takes off after 50 damage and comes back: four to six landings. Heals in between. Destroy the crystals first (destroyCrystals): one that is left heals back all that the sword takes, so this does not begin while one stands or is not known to be gone, and it stops when the dragon's health goes up again. Needs a sword and a pickaxe, food, a water bucket for when the dragon throws the bot up, best also golden apples. Can be called again to go on.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} max_minutes, after how long to stop and report. Defaults to 8.
     * @param {boolean} with_crystals, fight although crystals are left. Defaults to false.
     * @returns {Promise<boolean>} true if the dragon is dead.
     * @example
     * if (await skills.fightDragon(bot)) await skills.enterEndPortal(bot);
     **/
    if (!inEnd(bot)) { log(bot, 'The dragon is in the End.'); return false; }
    return await lyingInWait(bot, 'the dragon to land', max_minutes * 60000, () => onItsOwn(bot, () => fight(bot, max_minutes, with_crystals)));
}

/** Looks at the pillars from where the bot is and, for those not known from there, from the far side of the ring. */
async function knowThePillars(bot) {
    const watch = { stopped: () => !!bot.interrupt_code };
    await lookRound(bot, SURE_AFTER + 200);
    for (let looks = 0; looks < 2 && !watch.stopped(); looks++) {
        const unknown = pillarsOf(bot).filter(p => p.state === 'unknown');
        if (!unknown.length) return;
        const x = unknown.reduce((sum, p) => sum + p.x, 0), z = unknown.reduce((sum, p) => sum + p.z, 0), out = Math.max(1, Math.hypot(x, z));
        const there = { x: Math.round(x / out * RING_OUT), z: Math.round(z / out * RING_OUT) };
        await travel(bot, new pf.goals.GoalNearXZ(there.x, there.z, 3), there, watch);
        await lookRound(bot, SURE_AFTER + 1500);
    }
}

/** Whether nothing solid is between the eyes and a point: a blow goes through no wall and no bedrock. */
function clearLine(bot, eye, point) {
    if (!bot.world?.raycast) return true;
    const to = new Vec3(point.x, point.y, point.z).minus(eye), far = to.norm();
    return far < 0.05 || !bot.world.raycast(eye, to.scaled(1 / far), far - 0.02);
}

/** The nearest point of a part of the dragon that the bot sees within reach, with its distance. Not in sight: at Infinity. */
export function aimAt(bot, part, eye, reach = 3) {
    const near = nearestIn(part, eye);
    if (near.distance > reach || clearLine(bot, eye, near.at)) return near;
    let best = { at: near.at, distance: Infinity };
    for (const u of [0.1, 0.5, 0.9]) for (const v of [0.1, 0.5, 0.9]) for (const w of [0.1, 0.5, 0.9]) {
        const at = { x: part.min.x + u * (part.max.x - part.min.x), y: part.min.y + v * (part.max.y - part.min.y), z: part.min.z + w * (part.max.z - part.min.z) };
        const distance = Math.hypot(at.x - eye.x, at.y - eye.y, at.z - eye.z);
        if (distance <= reach && distance < best.distance && clearLine(bot, eye, at)) best = { at, distance };
    }
    return best;
}

/**
 * One step of the fight with a sitting dragon that does not see the bot. The game keeps for good whether it could see a
 * player at the first look: one that could not then sits for five seconds only, turns to nobody and does not breathe, and in
 * a pit the bot waits for nothing. So as soon as it sits the bot goes up beside the pillar and hits its body from below, a
 * quarter of a blow at the head but at every landing. Not under head and neck: one block round them hurts, sitting or not.
 */
async function strikeBlind(bot, dragon, last_hit, pit) {
    const me = bot.entity.position, x = Math.sin(dragon.yaw), z = Math.cos(dragon.yaw);
    // how far round the pillar from its head the bot is, and a place beside the pillar well off the neck
    const round = Math.atan2(z * (me.x - 0.5) - x * (me.z - 0.5), x * (me.x - 0.5) + z * (me.z - 0.5));
    const turn = Math.sign(round || 1) * Math.max(Math.abs(round), 1.2), out = 4.2;
    const spot = { x: 0.5 + out * (x * Math.cos(turn) + z * Math.sin(turn)), z: 0.5 + out * (z * Math.cos(turn) - x * Math.sin(turn)) };
    const eye = eyesOf(bot), parts = perchedParts(dragon.id, dragon.position, dragon.yaw).map(part => ({ ...part, ...aimAt(bot, part, eye) }));
    const part = parts.find(p => p.distance <= 3);
    if (part && Date.now() - last_hit >= 640) {
        await holdWeapon(bot);
        await bot.lookAt(new Vec3(part.at.x, part.at.y, part.at.z), true);
        bot.attack({ id: part.id });
        return Date.now();
    }
    if (!part && inPit(bot, pit)) { await climbOut(bot, pit); return last_hit; }
    if (part || flat(me, spot) < 0.4) { bot.clearControlStates(); await wait(30); return last_hit; }
    await bot.look(Math.atan2(me.x - spot.x, me.z - spot.z), 0, true);
    bot.setControlState('forward', true);
    bot.setControlState('jump', !!bot.entity.isCollidedHorizontally && bot.entity.onGround);
    await bot.waitForTicks(1);
    return last_hit;
}

/**
 * Whether the dragon, sitting on the pillar, would see a bot with its feet there. Its eyes are 6.8 over its feet. What counts
 * is its first look: the game keeps for good whether that one met the player. A shaft of one block, three deep, hid the bot.
 */
const eyesOfDragon = (pillar) => ({ x: 0.5, y: pillar.y + 7.8, z: 0.5 });
/** Digs away what is between the eyes of the bot and those of the dragon when it sits. True while there was something to dig. */
async function openView(bot, pillar) {
    if (!bot.world?.raycast) return false;
    const eye = eyesOf(bot), to = eyesOfDragon(pillar), line = new Vec3(to.x, to.y, to.z).minus(eye), far = line.norm();
    const block = bot.world.raycast(eye, line.scaled(1 / far), Math.min(far - 1, 4.4));
    return !!block && block.name !== 'bedrock' && isSolid(block) && await digOut(bot, block.position);
}
const seenFrom = (bot, pillar, feet) => clearLine(bot, new Vec3(feet.x, feet.y + 1.62, feet.z), eyesOfDragon(pillar));

/**
 * The places before a pit that are lower than its rim, from which the breath would reach into it: 8 to 10 blocks from the
 * middle, and as far to both sides as a cloud of five blocks still touches the pit. Column by column, from the bottom up.
 */
export const lowBefore = (bot, pit) => {
    const [a, b] = pit.side, cells = [];
    for (let x = -10; x <= 10; x++) for (let z = -10; z <= 10; z++) {
        const far = Math.hypot(x, z);
        if (far < 7.6 || far > 10.4 || (x * a + z * b) / far < 0.8) continue;
        const column = [];
        for (let down = 0; down < 6; down++) { const pos = new Vec3(x, pit.floor + 1 - down, z); if (isSolid(bot.blockAt(pos))) break; column.unshift(pos); }
        cells.push({ turn: x * b - z * a, column });
    }
    return cells.sort((p, q) => p.turn - q.turn).flatMap(c => c.column);
};

/**
 * The breath of the sitting dragon is put down 2.5 blocks before its head, on the first block under that (8.1 to 9.8 from the
 * middle in ten breaths on a server), and lies there half a block high and five wide. Where the ground is lower than the rim it reaches into the pit: the bot
 * fled from it, up into the neck, and died of that twice. So the few low places there are filled up before it goes in.
 */
export async function levelGround(bot, pit) {
    if (pit.level || dragonDown(bot)) return;
    pit.level = true;
    const stopped = () => bot.interrupt_code || bot.escaping || dragonDown(bot) || attackerOf(bot) || cloudAt(bot, bot.entity.position);
    for (let round = 0; round < 3; round++) for (const pos of lowBefore(bot, pit)) {
        if (stopped()) { pit.level = false; return; }
        const name = blockFor(bot, false);
        if (!name) return;
        if (flat(bot.entity.position, pos.offset(0.5, 0, 0.5)) > 3.4) await walkOnly(bot, new pf.goals.GoalNearXZ(pos.x, pos.z, 2), 2500);
        const p = bot.entity.position;
        const in_it = Math.abs(p.x - pos.x - 0.5) < 0.8 && Math.abs(p.z - pos.z - 0.5) < 0.8 && p.y < pos.y + 1 && p.y > pos.y - 1.8;
        if (!in_it) await placeAt(bot, pos, name);
        else if (Math.floor(p.x) === pos.x && Math.floor(p.z) === pos.z) await upOne(bot, name); // it stands in it itself
    }
}

async function fight(bot, max_minutes, with_crystals) {
    const crystals_left = () => pillarsOf(bot).some(p => p.state !== 'gone');
    if (!with_crystals) {
        lookAtPillars(bot);
        if (!pillarsOf(bot).some(p => p.state === 'standing')) await knowThePillars(bot);
        if (bot.interrupt_code) return false;
        if (crystals_left()) {
            log(bot, `Did not begin. ${crystalReport(bot)} One crystal heals the dragon faster than a sword hurts it: destroyCrystals first. Only when that can not be done: this with with_crystals true.`);
            return false;
        }
    }
    // no nearer than this yet: the dragon may be sitting there and breathing
    if (Math.hypot(bot.entity.position.x, bot.entity.position.z) > 20) await walkClear(bot, ringGoal(bot.entity.position, 17), { stopped: () => !!bot.interrupt_code }); // round the clouds: straight in took 13 health
    if (bot.interrupt_code) return false;
    const pillar = perchOf(bot);
    if (!pillar) { log(bot, `Do not see the bedrock pillar at 0, 0. You are at ${bot.entity.position.floored()}: go to the middle of the island.`); return false; }

    const near = bot.entity.position;
    // the sides with level ground before them. Only when there are not two of these, the next best ones, made level first
    const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(side => { const p = pitAt(bot, pillar, side); return { ...p, low: lowBefore(bot, p).length }; })
        .sort((p, q) => p.low - q.low || flat(p.stand, near) - flat(q.stand, near));
    const even = sides.filter(p => p.low === 0), fit = sides.filter(p => p.low <= 36).slice(0, 2);
    const pits = even.length > 1 ? even : fit.length ? fit : sides.slice(0, 1);
    let pit = pits[0];
    let dragon = null, seen_at = Date.now(), dead = false, health = null;
    let hits = 0, landings = 0, sat = false, last_hit = 0, failed = 0, low = bot.health;
    let phase = null, phase_since = 0, least = Infinity, healed = null, blind = 0, known = false; // the landing at which it did not see the bot; whether it has seen it once
    const lowest = () => { low = Math.min(low, bot.health); };
    bot.on('health', lowest);
    const began = Date.now();
    const end = began + max_minutes * 60000;
    const report = () => `${hits} blows in ${landings} landings, ${Math.round((Date.now() - began) / 1000)} s. Your lowest health was ${Math.round(low)}, now ${Math.round(bot.health)}.`;
    while (!bot.interrupt_code && Date.now() < end) {
        const now = Date.now();
        dragon = entitiesNamed(bot, 'ender_dragon')[0] ?? null;
        if (dragon) { seen_at = now; health = healthOf(dragon) ?? health; }
        lookAtPillars(bot, now);
        if (health !== null) least = Math.min(least, health);
        if (health >= least + HEALED && !with_crystals && !sat) { healed = `Stopped: the dragon's health went up from ${Math.round(least)} to ${Math.round(health)}, so a crystal is healing it. ${crystalReport(bot)}`; break; }
        if (dragon && (phaseOf(dragon) === PHASE.DYING || healthOf(dragon) <= 0)) { dead = true; break; }
        if (!dragon && now - seen_at > 15000) break;
        const perched = !!dragon && isPerched(phaseOf(dragon));
        if (phaseOf(dragon) !== phase) { phase = phaseOf(dragon); phase_since = now; }
        if (perched && !sat) landings++;
        sat = perched;
        // one that sees somebody near roars after a second and a quarter
        if (perched && phase !== PHASE.SCANNING) { blind = 0; known = true; }
        else if (perched && !blind && now - phase_since > 2500 && flat(bot.entity.position, pillar) < 18) blind = landings;

        // the breath of a fireball settles on whom it hits, in the pit too: over to another one
        // (not the one that lies over the pit, while the bot is only up in it from a jump: down in the pit it is safe)
        const from_jump = perched && flat(bot.entity.position, pit.stand) < 2.1 && !cloudAt(bot, { ...bot.entity.position, y: pit.floor }, 0.3);
        if (from_jump && !bot.entity.onGround) { bot.clearControlStates(); await wait(30); continue; }
        if (!from_jump && cloudAt(bot, bot.entity.position, 0.3)) {
            await quitPit(bot, pit);
            const other = pits.filter(p => p !== pit); // they are in order: the one with level ground before it first
            pit = other.find(p => !cloudAt(bot, p.stand, 1)) ?? other[0] ?? pit;
            await wait(50);
            continue;
        }
        const attacker = now - last_hit > 640 ? attackerOf(bot) : null;
        if (attacker) {
            await strikeBack(bot, attacker);
            last_hit = now;
            continue;
        }
        // under 18 food nothing comes back by itself. A meal is 1.6 s in which nothing is dodged: not beside the
        // pillar while it comes down, and not while it takes aim with a fireball
        const quiet = !perched && (inPit(bot, pit) || !dragonDown(bot)) && phaseOf(dragon) !== PHASE.STRAFING && !entitiesNamed(bot, 'dragon_fireball').length;
        if (bot.health < 18 && quiet && await heal(bot)) continue;
        if (blind && perched && landings > blind) {
            const hit = await strikeBlind(bot, dragon, last_hit, pit);
            if (hit !== last_hit) hits++;
            last_hit = hit;
            continue;
        }
        pit = pits.find(p => inPit(bot, p)) ?? pit;
        if (!inPit(bot, pit)) {
            if (dragonDown(bot) || !known && phase === PHASE.LANDING && !seenFrom(bot, pillar, pit.stand)) {
                // not across the ground while the neck sweeps over it. While it breathes it does not turn: then a pit
                // on another side than its head is safe to get into
                const at = bot.entity.position, far = flat(at, pillar);
                const behind = now - phase_since < 5000 ? pitBehind(bot, pits, dragon) : null; // a breath lasts ten seconds
                if (behind) { pit = behind; if (await takePit(bot, pit)) continue; }
                // until then out of its reach, but no further than 20: with nobody that near it takes off and charges
                // Before its head: round to the side of it, straight out first when that is near
                const before = toHead(dragon, at.x, at.z) >= 0.4;
                if (far < 14.5 || far > 19 || before) {
                    const angle = Math.atan2(at.z, at.x) + (before && far > 12 ? 0.6 : 0);
                    await walkOnly(bot, new pf.goals.GoalNearXZ(Math.round(Math.cos(angle) * 17), Math.round(Math.sin(angle) * 17), 1), 3000);
                } else await heal(bot);
                await wait(100);
                continue;
            }
            // not into one that a cloud lies in
            if (cloudAt(bot, pit.stand, 1)) {
                const free = pits.find(p => !cloudAt(bot, p.stand, 1));
                if (!free) { // one lies in each of them: out here, away from the pillar, until the first is gone
                    const at = bot.entity.position, far = flat(at, pillar);
                    if (far < 12) await walkClear(bot, ringGoal(at, 15), { stopped: () => !!bot.interrupt_code }); else if (!await heal(bot)) await wait(200);
                    continue;
                }
                pit = free;
            }
            await levelGround(bot, pit);
            if (await takePit(bot, pit)) failed = 0;
            else if (!dragonDown(bot) && ++failed >= 2) { failed = 0; pit = pits[(pits.indexOf(pit) + 1) % pits.length]; }
            await wait(100);
            continue;
        }
        if (!perched) {
            if (!known && await openView(bot, pillar)) continue; // before all else: its first look counts for good
            if (await widenPit(bot, pit)) continue;
            // eyes on the ground: every enderman of the island is in sight of the pit
            const outer = pit.toward(pit.stand.x + pit.side[0] * 3, pit.stand.z + pit.side[1] * 3);
            if (flat(bot.entity.position, outer) > 0.4) await edgeTo(bot, outer.x, outer.z);
            if (now - last_hit > 1000) await bot.look(bot.entity.yaw, -1.2, true);
            await holdWeapon(bot);
            await wait(100);
            continue;
        }
        if (bot.health < 6 && await heal(bot)) continue;
        const eye = eyesOf(bot);
        const parts = perchedParts(dragon.id, dragon.position, dragon.yaw).map(part => ({ ...part, ...aimAt(bot, part, eye) }));
        const head = parts[0];
        // to where in the pit the head is nearest. When it is out of reach from all of it, or still turning: to the
        // outer side, so that it turns to the bot the next time it looks round
        const middle = { x: (head.min.x + head.max.x) / 2, z: (head.min.z + head.max.z) / 2 };
        // sitting high: from a jump, when neither the neck nor the breath is where the jump goes
        const jump = head.distance > 3 && dragon.position.y - 2 > pit.floor + 3.3 && pit.lower.every(pos => !isSolid(bot.blockAt(pos))) && !cloudAt(bot, bot.entity.position.offset(0, JUMP, 0), 0.4);
        const lift = jump ? JUMP : 0;
        let spot = pit.toward(middle.x, middle.z);
        if (phaseOf(dragon) === PHASE.SCANNING || nearestIn(head, { ...spot, y: eye.y + lift }).distance > 2.9) spot = pit.toward(pit.stand.x + pit.side[0] * 3, pit.stand.z + pit.side[1] * 3);
        if (!parts.some(p => p.distance <= 3) && await widenPit(bot, pit)) continue;
        if (jump && nearestIn(head, eye.offset(0, JUMP, 0)).distance <= 2.9) {
            if (now - last_hit < 400 || !bot.entity.onGround) { await wait(30); continue; } // the jump takes the rest of the 640
            await holdWeapon(bot);
            if (await jumpAndHit(bot, dragon, head)) { last_hit = Date.now(); hits++; }
            continue;
        }
        if (head.distance > 2.7 && flat(bot.entity.position, spot) > 0.2) { await edgeTo(bot, spot.x, spot.z); if (head.distance > 3) continue; }
        // the head takes the whole blow, the neck a quarter: that is for when the head does not come over
        const part = head.distance <= 3 ? head : (phaseOf(dragon) !== PHASE.SCANNING ? parts.find(p => p.distance <= 3) : null);
        if (!part || now - last_hit < 640) { await wait(30); continue; }
        await holdWeapon(bot);
        await bot.lookAt(new Vec3(part.at.x, part.at.y, part.at.z), true);
        bot.attack({ id: part.id });
        last_hit = now;
        hits++;
    }
    bot.removeListener('health', lowest);
    bot.clearControlStates();
    if (dead) {
        log(bot, `The ender dragon is dead! ${report()} The exit portal opens in the middle of the island in about ten seconds: step into it to finish the game.`);
        return true;
    }
    if (bot.interrupt_code) return false;
    if (healed) { log(bot, `${healed} ${report()}`); return false; }
    log(bot, dragon ? `The dragon has ${Math.round(health)} of 200 health. ${report()}` : `No dragon is in sight: that it is not loaded does not mean it is dead. ${report()}`);
    return false;
}

async function holdWeapon(bot) {
    const weapon = bestWeapon(bot, true);
    if (weapon && bot.heldItem?.type !== weapon.type) await bot.equip(weapon, 'hand');
}
