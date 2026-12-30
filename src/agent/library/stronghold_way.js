// (r4) From the last pearl to the stronghold through the Nether: home by the old portal, two eyes thrown there, back in, the
// ten obsidian taken out of the frame the portal has on this side, a closed tunnel to an eighth of the stronghold's
// coordinates, and the portal built again there. One block here is eight outside. It goes in parts: each call looks where
// the bot is and what it has, and goes on from there.
//
// Reckoned over random worlds by the rule the game sets strongholds by, no world's seed: the first three lie a third of a
// turn apart, 1408 to 2688 blocks from 0, 0 and up to 112 off that. From home the nearest is about 1700 blocks away, that is
// some 270 steps of tunnel, against thirteen minutes over land.
import { Vec3 } from 'vec3';
import * as mc from '../../utils/mcdata.js';
import * as world from './world.js';
import { log, goToPosition, goToSurface, swimToSurface } from './skills.js';
import { walkWithin } from './walk_within.js';
import { standsDry, toDryGround } from './afloat.js';
import { solid, count, cellOf, middle, sleep, at, stepTo, putAll, propped, recover, fillerCount, returnToPortal } from './nether.js';
import { buildNetherPortal, enterNetherPortal, digStill } from './obsidian.js';
import { locateStronghold } from './end.js';
import { endReadiness } from './end_spawn.js';
import { digTunnel, reckonTunnel } from './digging.js';
import { threats } from './escape.js';
import { portalInSight, noteWay } from '../portals.js';
import { isHonest, isKnown, knowsMob } from './sight.js';

const GOOD_BLOCKS = 192; // enough at the start for about three in four of the tunnels measured on saved worlds, with what they dug put back into the walls
const PICK_AFTER = 300; // uses left for the way to the portal room
export const PACK = { blocks: 128, meals: 2, uses: 15, health: 14 };
/**
 * Nearer than this many blocks it is walked over land. Measured on servers: 1119 blocks took 250 s on foot, and 358 s by taking the portal
 * apart, a tunnel that ran out of blocks and a second portal. The tunnel has the better sum only from here on.
 */
export const OVER_LAND = 2200;
const FOR_FOREST = 64; // blocks before a portal is built near the forest: its corners, and a few bridges outside
/**
 * Farther than this from the old portal, a portal is built where the bot stands instead of going back: from there the nearest stronghold is
 * some 210 steps of tunnel away and not 280, and the way home is saved. closed: when that would have to be tunnelled for the most part.
 */
export const BUILD_HERE = { open: 100, closed: 70 };
/** Deeper than this a portal comes out in a cave three times in four, against one time in two from here up: then a closed stair up first. */
const TOO_LOW = 45, HIGH_ENOUGH = 60;
/** A portal comes out by the one that stands there when that is within 128 blocks outside, 16 in here: so far on goes a second look, and some more. */
const NEXT_LOOK = 26;
const LOOKS = 3; // portals built to find a sky over the exit, at the most
/** The height that is made for: near it, the game sets the other end of the portal on open ground more often than in a cave. */
const LEVEL = 70;

const usesLeft = (item) => (item.maxDurability ?? Infinity) - (item.durabilityUsed ?? 0);
const obsidianPick = (bot) => bot.inventory.items().filter(i => /^(diamond|netherite)_pickaxe$/.test(i.name)).sort((a, b) => usesLeft(b) - usesLeft(a))[0] ?? null;
const nearestFoe = (bot, range) => world.getNearestEntityWhere(bot, e => mc.isHostile(e) && knowsMob(bot, e), range); // (r4) one it knows of: seen, or heard
const mealsOf = (bot) => {
    const foods = bot.registry.foodsByName ?? {};
    return bot.inventory.items().filter(i => foods[i.name] && !/rotten|spider_eye|poisonous|pufferfish|chorus|suspicious/.test(i.name)).reduce((n, i) => n + i.count, 0);
};
const inNether = (bot) => String(bot.game.dimension).includes('nether');
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/**
 * Where to come out blind, with no throw made yet: the place nearest to the bot from which the nearest stronghold is the
 * shortest walk on average. That is a band about 0, 0, the same in every world.
 */
export function ringSpot({ x, z }) {
    const r = Math.hypot(x, z), to = Math.min(255, Math.max(165, r));
    return r < 1 ? { x: to, z: 0 } : { x: Math.round(x * to / r), z: Math.round(z * to / r) };
}

/** Whether most of the way to a place, as far as it is loaded, has no ground to walk on within ten blocks up or down. Ground that is not known is none. */
export function mostlyClosed(blockAt, from, to, known = () => true) {
    const far = flat(from, to), ground = (x, y, z) => known(new Vec3(x, y - 1, z)) && blockAt(new Vec3(x, y - 1, z))?.boundingBox === 'block' && [0, 1].every(up => /air$/.test(blockAt(new Vec3(x, y + up, z))?.name ?? ''));
    let seen = 0, open = 0;
    for (let d = 8; d < Math.min(far, 128); d += 4) {
        const x = Math.floor(from.x + (to.x - from.x) * d / far), z = Math.floor(from.z + (to.z - from.z) * d / far), y = Math.floor(from.y);
        if (!blockAt(new Vec3(x, y, z))) break;
        seen++;
        for (let dy = 0; dy <= 20; dy++) if (ground(x, y + (dy % 2 ? -1 : 1) * Math.ceil(dy / 2), z)) { open++; break; }
    }
    return seen >= 5 && open < seen / 2;
}

/**
 * Whether a portal is built right here instead of going back to the old one, and why, in words; or null: with ten obsidian or more, a
 * lighter, and a pickaxe to take its frame apart again, when the old portal is far. One that was begun is finished.
 */
export function buildsHere(bot, home) {
    const begun = bot.portal_build, me = bot.entity.position;
    if (begun && begun.dimension === bot.game.dimension && begun.stand.distanceTo(me) < 48) return 'the portal that was begun here is finished';
    const far = home ? flat(me, home) : Infinity, carried = count(bot, 'obsidian'), pick = obsidianPick(bot);
    if (carried < 10 || far <= BUILD_HERE.closed || (carried < 20 && !(pick && usesLeft(pick) >= PACK.uses))) return null;
    const items = bot.inventory.items();
    if (!items.some(i => /^(flint_and_steel|fire_charge)$/.test(i.name)) && !(count(bot, 'flint') && count(bot, 'iron_ingot'))) return null;
    if (!home) return `no portal is known here, and you carry ${carried} obsidian`;
    const closed = mostlyClosed((p) => bot.blockAt(p), me, home, (p) => isKnown(bot, p));
    if (far <= (closed ? BUILD_HERE.closed : BUILD_HERE.open)) return null;
    return `your old portal is ${Math.round(far)} blocks away${closed ? ', most of the way through rock' : ''}, and you carry ${carried} obsidian`;
}

/** What the End takes and only the world outside has: bow, arrows, bed. Blocks and a spare pickaxe the Nether gives too, eating can wait. */
function lackingForEnd(bot) {
    const missing = endReadiness(bot, { spawn: false, health: 0 }).missing.filter(why => !/^food at|more blocks to build|pickaxe/.test(why));
    if (!bot.inventory.items().some(i => i.name.endsWith('_bed'))) missing.push('a bed');
    return missing;
}

/** Outside by its own portal, with the eyes thrown: whether it goes straight back in, and what it says. What the End takes besides is no reason to stay: nothing of it is near. */
export function strongholdOutside(bot) {
    const lack = lackingForWay(bot), needs = lackingForEnd(bot), gate = bot.known_portals?.[bot.game.dimension];
    const end = needs.length ? ` Still missing for the End: ${needs.join('; ')}. That is fetched after the portal room is found, by day, and not before you go down.` : '';
    if (!lack) return { go: true, say: `All for the way is in the bag: straight back in.${end}` };
    return { go: false, say: `Not back in yet. For the way: ${lack}. Get it out here, keep the portal${gate ? ` at ${at(gate)}` : ''} in reach, and call this again.${end}` };
}

/** Meals under which food is looked for outside before the bot goes down, and then only by day: with fewer the way down and the search of the rooms can not be healed from. A guess, not counted. */
export const FOOD_OUT = 4;
const isNight = (bot) => { const t = bot.time?.timeOfDay; return typeof t === 'number' && t >= 12500 && t < 23500; };
/**
 * What to do at the stronghold, said where the bot arrives: down at once, closed. A bot that came there at night with 12 eyes, 14 health and no food
 * was told what the End still takes, went about on the ice for food, arrows and string, and died there. What is missing is no reason to stay up:
 * the way down and the portal room need none of it, and it is fetched from there by day.
 */
export function atStronghold(bot, needs = lackingForEnd(bot)) {
    const meals = mealsOf(bot), night = isNight(bot), hungry = meals < FOOD_OUT;
    const missing = needs.length ? ` Still missing for the End: ${needs.join('; ')}.` : '';
    const down = 'openEndPortal: it asks for no bow, arrows or food, digs down to the stronghold closed in, finds the portal room and puts the eyes in. It does not go through, and down there nothing gets at you';
    const later = needs.length || hungry ? ' What is missing is fetched after that, with your bed set in the portal room (setSpawnNearPortal) and by day only: from the chests of the stronghold first, and outside never by night and never over ice or open water.' : '';
    if (!night && hungry) return `${missing} You have ${meals} meals, fewer than ${FOOD_OUT}, and it is day: food first, 3 minutes at most, from animals in sight on land. Then ${down}.${later}`;
    return `${missing} GO IN NOW${night ? ', it is night' : ''}: ${down}. Do not walk about up here for food, a bow, arrows or string first.${later}`;
}

/** The place in the Nether that lies under a place outside. */
export const underSpot = ({ x, z }) => ({ x: Math.floor(x / 8), z: Math.floor(z / 8) });

// ---- the frame ----

/**
 * What of a portal's frame can be mined from inside it with its two open faces closed: the sides, the top, the upper corners
 * through the gap under them, and the floor where there is ground under it. Null when it is not two wide and three high.
 * @param {(p: Vec3) => object} blockAt
 * @param {Vec3} gate - any block of the lit portal.
 * @returns {{inside: Vec3[], faces: Vec3[], pieces: {p: Vec3, from: Vec3, open?: boolean}[]} | null} pieces in the order to
 *   take them, each with the cell to stand in; open: the gap is left for the next one, which is behind it.
 */
export function framePieces(blockAt, gate) {
    const name = (p) => blockAt(p)?.name ?? '', lit = (p) => name(p) === 'nether_portal';
    const along = [new Vec3(1, 0, 0), new Vec3(0, 0, 1)].find(d => lit(gate.plus(d)) || lit(gate.minus(d)));
    if (!along || !lit(gate)) return null;
    let low = gate;
    while (lit(low.offset(0, -1, 0))) low = low.offset(0, -1, 0);
    while (lit(low.minus(along))) low = low.minus(along);
    const out = new Vec3(along.z, 0, along.x), cell = (u, v, o = 0) => low.plus(along.scaled(u - 1)).plus(out.scaled(o)).offset(0, v - 1, 0);
    const inside = [1, 2, 3].flatMap(v => [cell(1, v), cell(2, v)]);
    if (!inside.every(lit) || lit(cell(3, 1)) || lit(cell(1, 4))) return null;
    const faces = [1, 2, 3].flatMap(v => [1, -1].flatMap(o => [cell(1, v, o), cell(2, v, o)]));
    const AROUND = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    const good = (p) => name(p) === 'obsidian' && AROUND.every(d => !/lava|water|fire/.test(name(p.offset(...d)))) && !/gravel|sand$|concrete_powder/.test(name(p.offset(0, 1, 0)));
    const pieces = [];
    for (const [side, from] of [[0, 1], [3, 2]]) {
        for (const v of [1, 2]) if (good(cell(side, v))) pieces.push({ p: cell(side, v), from: cell(from, 1) });
        if (!good(cell(side, 3))) continue;
        const corner = good(cell(side, 4));
        pieces.push({ p: cell(side, 3), from: cell(from, 1), open: corner });
        if (corner) pieces.push({ p: cell(side, 4), from: cell(from, 1), shut: cell(side, 3) });
    }
    for (const u of [1, 2]) if (good(cell(u, 4))) pieces.push({ p: cell(u, 4), from: cell(u, 1) });
    for (const u of [1, 2]) if (good(cell(u, 0)) && blockAt(cell(u, -1))?.boundingBox === 'block') pieces.push({ p: cell(u, 0), from: cell(3 - u, 1) });
    // the two corners at the floor, for when some of the others were lost: down through the gap over them,
    // which has to be two high for a body
    for (const [side, from] of [[0, 1], [3, 2]]) if ([0, 1, 2].every(v => good(cell(side, v))) && blockAt(cell(side, -1))?.boundingBox === 'block') pieces.push({ p: cell(side, 0), from: cell(from, 1), via: [cell(side, 2), cell(side, 1)] });
    return { inside, faces, pieces };
}

/** Takes obsidian out of the frame until the bot has ten. The portal is out with the first one; what was begun is gone on with. */
export async function takeFrame(bot) {
    // the modes it pauses are given back: the job that was asked for comes right after it (frameFirst), and went on without them
    const paused = FRAME_PAUSED.filter(mode => !bot.modes?.isPaused?.(mode));
    try { return await mineFrame(bot); } finally { for (const mode of paused) bot.modes?.unpause?.(mode); }
}
const FRAME_PAUSED = ['unstuck', 'item_collecting', 'hunting', 'torch_placing', 'elbow_room'];
async function mineFrame(bot) {
    const have = () => count(bot, 'obsidian'), carried = have();
    let frame = bot.way_on?.frame;
    if (!frame) {
        const gate = portalInSight(bot, 48);
        frame = gate && framePieces((p) => bot.blockAt(p), gate);
        if (!frame) { log(bot, `No portal frame here to take the obsidian from. You carry ${have()} of 10.`); return false; }
        // with the portal gone and fewer than ten in hand there is no way out by it. One the bot built has just ten: two carried make up
        // for what is lost
        if (have() + frame.pieces.length < 10) { log(bot, `Only ${frame.pieces.length} blocks of the frame can be mined safely and you carry ${have()} obsidian: 10 are needed. The portal is left as it is.`); return false; }
    }
    for (const mode of FRAME_PAUSED) bot.modes.pause(mode);
    const is_in = () => frame.inside.some(p => p.equals(cellOf(bot)));
    const lit = () => frame.inside.some(p => bot.blockAt(p)?.name === 'nether_portal');
    if (!is_in()) {
        // before the lit portal, not into it: it would take the bot along
        const to = lit() ? frame.faces.filter(p => p.y === frame.inside[0].y && !solid(bot, p) && solid(bot, p.offset(0, -1, 0))).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0] : frame.inside[0];
        if (!to) { log(bot, 'No place to stand before the portal.'); return false; }
        await goToPosition(bot, to.x + 0.5, to.y, to.z + 0.5, 0.5);
        if (!await stepTo(bot, middle(to), 3000, 0.2)) { log(bot, `Did not get to the portal at ${at(to)}.`); return false; }
    }
    // the upper blocks are mined from one block higher: what is mined up there falls to either side, onto the closed faces, and
    // from the floor it is out of reach (3 of 10 were lost so)
    const floor = frame.inside.filter(p => p.y === Math.min(...frame.inside.map(q => q.y))), raised = () => floor.every(p => solid(bot, p));
    const raise = async () => {
        const [a, b] = cellOf(bot).equals(floor[0]) ? [floor[1], floor[0]] : floor;
        if (raised()) return true;
        await stepTo(bot, middle(b), 2500, 0.15);
        if (!await putAll(bot, [a], 3000) || !await stepTo(bot, middle(a.offset(0, 1, 0)), 3000, 0.15)) return false;
        return await putAll(bot, [b], 3000);
    };
    const take = async ({ p, from: low, open, shut }, stay = false) => {
        const from = raised() ? low.offset(0, 1, 0) : low;
        if (!stay && !cellOf(bot).equals(from)) await stepTo(bot, middle(from), 2500, 0.15);
        const before = have(), pick = obsidianPick(bot);
        if (!pick) return;
        await digStill(bot, p, pick);
        for (let i = 0; i < 40 && have() === before && !bot.interrupt_code; i++) {
            // it falls into the room: a step toward it when it does not come by itself
            if (i === 12 && !stay) await stepTo(bot, middle(frame.inside.find(c => c.y === from.y && !c.equals(from))), 1200, 0.2);
            await sleep(50);
        }
        const fill = shut ? [shut] : open ? [] : [p];
        if (!stay && fill.length) await putAll(bot, fill, 3000);
    };
    // one of the lowest row: from the floor, a corner through the gap over it (via), and down into its place for what it drops, which
    // lies too low to be picked up from above
    const takeDeep = async ({ p, from, via = [] }) => {
        if (solid(bot, from)) {
            if (raised()) await stepTo(bot, middle(floor.find(q => !q.equals(from)).offset(0, 1, 0)), 2500, 0.15);
            await digStill(bot, from);
        }
        if (!await stepTo(bot, middle(from), 3000, 0.15)) return;
        const before = have(), pick = obsidianPick(bot);
        if (!pick) return;
        for (const q of via) await digStill(bot, q);
        await digStill(bot, p, pick);
        if (bot.blockAt(p)?.name !== 'obsidian') {
            await stepTo(bot, middle(p), 2500, 0.2);
            for (let i = 0; i < 40 && have() === before && !bot.interrupt_code; i++) await sleep(50);
            await stepTo(bot, middle(from), 3000, 0.15);
        }
        await putAll(bot, via.length ? [...via].reverse() : [p], 3000);
    };
    // the first one while the portal is lit: it goes out then
    let first = null;
    if (lit()) {
        first = frame.pieces.find(o => !o.shut && !o.open && !o.via) ?? frame.pieces[0];
        noteWay(bot, { frame });
        await take(first, true);
        for (let i = 0; i < 40 && lit() && !bot.interrupt_code; i++) await sleep(50);
        if (!inNether(bot)) { log(bot, 'The portal took you along before its frame was open: go in again and call this again.'); return false; }
        if (lit()) { noteWay(bot, { frame: null }); log(bot, 'The frame could not be mined: the portal still stands.'); return false; }
    }
    if (!is_in() && !await stepTo(bot, middle(frame.inside[0].offset(0, raised() ? 1 : 0, 0)), 3000, 0.2)) { await goToPosition(bot, frame.inside[0].x + 0.5, frame.inside[0].y + (raised() ? 1 : 0), frame.inside[0].z + 0.5, 0.5); }
    const closed = async () => await putAll(bot, propped(bot, frame.faces, frame.inside), 15000);
    if (is_in() && !await closed()) log(bot, 'The faces of the frame could not all be closed.');
    if (first) {
        // its drop is taken and its gap shut only now, with the room round it closed
        await stepTo(bot, middle(first.from), 2500, 0.15);
        for (let i = 0; i < 20 && have() === carried && !bot.interrupt_code; i++) await sleep(50);
        await putAll(bot, [first.p], 3000);
    }
    const upper = (o) => o.p.y > floor[0].y + 1;
    // the bag is counted before each, so that what was lost is made up for by the next, the corners at the floor last
    const kind = (o) => o.via ? 2 : upper(o) ? 1 : 0;
    for (const piece of [...frame.pieces].sort((a, b) => kind(a) - kind(b))) {
        if (bot.interrupt_code || have() >= 10) break;
        if (nearestFoe(bot, 6) && !await closed()) break;
        if (bot.health < 10) await recover(bot, 16, Date.now() + 45000);
        if (bot.blockAt(piece.p)?.name !== 'obsidian') continue;
        if (piece.p.y < floor[0].y) { await takeDeep(piece); continue; }
        if (upper(piece) && !await raise()) log(bot, 'Could not raise the floor under the upper blocks of the frame.');
        await take(piece);
    }
    // what fell outside all the same
    const lying = () => Object.values(bot.entities).filter(e => {
        try { return e.name === 'item' && e.position.distanceTo(bot.entity.position) < 10 && e.getDroppedItem()?.name === 'obsidian'; } catch { return false; }
    });
    for (let tries = 0; tries < 6 && have() < 10 && lying().length && !bot.interrupt_code && !nearestFoe(bot, 12); tries++) {
        const { x, y, z } = lying()[0].position;
        await inTheOpen(bot, () => goToPosition(bot, x, y, z, 1));
        await sleep(600);
    }
    if (bot.interrupt_code) return false;
    const got = have() >= 10;
    if (got) log(bot, `Took ${have()} obsidian out of the portal's frame. That portal is gone.`);
    else if (frame.pieces.some(o => bot.blockAt(o.p)?.name === 'obsidian')) log(bot, `The portal is out of use, and only ${have()} of 10 obsidian are in hand: ${10 - have()} missing. Call this again to take the rest of its frame. Stay in this room until ten are in hand.`);
    else log(bot, `The portal is out of use, and ${10 - have()} of 10 obsidian are MISSING, with nothing left of its frame. ${lying().length ? `First: ${lying().length} lie at ${lying().map(e => at(e.position)).join(', ')}, pick them up. ` : ''}Other ways out of the Nether, the surest first: another portal you know of or see; the chests of a bastion or a ruined portal, and a ruined portal's own frame, for obsidian; gold to piglins (nether job "barter", about 1 trade in 11 gives one). Then call this again.`);
    if (got) noteWay(bot, { frame: null, gone: true });
    return got;
}

// ---- the parts ----

const stepsTo = (a, b) => Math.round(Math.abs(a.x - b.x) + Math.abs(a.z - b.z));

/** What closing up the frame while it is mined takes: twelve for its faces, ten where the obsidian was. */
const FRAME_BLOCKS = 22;
/**
 * Blocks kept for each step of the way that lies out of sight. Of 56 tunnels of 212 blocks in two worlds, three in four took
 * 162 at the start or fewer. The rest cross a great cavern and take up to four times that: for them the portal is built
 * where the blocks run out.
 */
const UNSEEN = 0.76;

/** How many blocks are missing for a tunnel, by what reckonTunnel says of it. */
export function shortBy({ missing, placed, back, whole, unseen }, have) {
    const over = have + back - placed - 12; // twelve stay for closing up
    return Math.max(0, Math.ceil(Math.max(missing, whole ? 0 : unseen * UNSEEN - over)));
}

/** Why the tunnel is not to be begun with `have` blocks, by what reckonTunnel says of it, or null. */
export function blocksShort({ missing, placed, back, steps, whole, unseen }, have) {
    if (!whole && !steps) return 'no way for a tunnel was found from here. Go some blocks on, or up or down, and call this again.';
    const more = shortBy({ missing, placed, back, whole, unseen }, have);
    return more > 0 ? `the tunnel takes about ${more} blocks more than you have${whole ? '' : `, ${unseen} steps of it out of sight and guessed`}. Dig them here, netherrack goes fast, then call this again.` : null;
}

/** What is missing for the way through the Nether, in words, or null. frame: the obsidian is still in the old portal. */
export function lackingForWay(bot, frame = true) {
    const lack = [], items = bot.inventory.items(), pick = obsidianPick(bot);
    if (!items.some(i => /^(flint_and_steel|fire_charge)$/.test(i.name)) && !(count(bot, 'flint') && count(bot, 'iron_ingot'))) lack.push('nothing to light a portal with (flint and steel)');
    if (count(bot, 'obsidian') < 10 && frame && !(pick && usesLeft(pick) >= PACK.uses)) lack.push(`no diamond pickaxe with ${PACK.uses} uses left for the obsidian`);
    if (!items.some(i => i.name.endsWith('_pickaxe'))) lack.push('no pickaxe');
    if (fillerCount(bot) < PACK.blocks) lack.push(`only ${fillerCount(bot)} blocks of ${PACK.blocks} for the way`);
    if (mealsOf(bot) < PACK.meals) lack.push(`only ${mealsOf(bot)} meals of ${PACK.meals}`);
    if (bot.health < PACK.health) lack.push(`${bot.health.toFixed(0)} health, ${PACK.health} or more needed`);
    return lack.length ? lack.join('; ') : null;
}

const minutes = (blocks) => `about ${Math.max(1, Math.round(blocks / 130))} min`;

const STOCK_MOST = 160, STOCK_MS = 100000, BRANCH = 16;

/**
 * More blocks out of the rock about the bot, before the tunnel comes to a gap they would not last for: closed tunnels to the side, where
 * the way there is known to give the most. Nothing is dug where no rock is seen.
 */
async function stockUp(bot, want, end) {
    const until = Math.min(end, Date.now() + STOCK_MS), had = fillerCount(bot);
    while (fillerCount(bot) - had < want && Date.now() < until - 10000 && !bot.interrupt_code) {
        const me = cellOf(bot), before = fillerCount(bot), ways = [];
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, -6]) {
            if (bot.interrupt_code || Date.now() > until) break;
            const to = me.offset(dx * BRANCH, dy, dz * BRANCH), way = await reckonTunnel(bot, to.x, to.y, to.z, before);
            if (way.whole && way.back - way.placed >= BRANCH / 2) ways.push({ to, gives: (way.back - way.placed) / way.steps });
        }
        const best = ways.sort((a, b) => b.gives - a.gives)[0];
        if (!best) break;
        await digTunnel(bot, best.to.x, best.to.y, best.to.z, afterIt(bot), Math.min(60, Math.round((until - Date.now()) / 1000)));
        if (fillerCount(bot) - before < 6) break;
    }
    log(bot, `Dug ${fillerCount(bot) - had} blocks for the gap ahead, ${fillerCount(bot)} now.`);
    return fillerCount(bot) - had;
}

/**
 * (r4) Whether the tunnel on the long way is closed on every side: only while something that strikes is after the bot, within 12 blocks. A ghast
 * is no reason. Else it is open: digTunnel then walks over open ground, goes over a gap on one block, and places nothing in solid rock. Closed
 * all the way it placed about 6 blocks a step and wore the pickaxe out. The cells it heals in (recover) are closed by themselves.
 */
export function afterIt(bot, look = threats) {
    try { const { reach = [], at_arm = [] } = look(bot, 12); return [...reach, ...at_arm].some(mob => mob.name !== 'ghast'); } catch (err) { return false; }
}

/** By tunnel to over the spot, open unless something is after it. Stops when two digs in a row bring it no nearer. Where the blocks will not last it digs more first, twice at the most. */
async function tunnelTo(bot, spot, end) {
    const left = () => Math.abs(spot.x - Math.floor(bot.entity.position.x)) + Math.abs(spot.z - Math.floor(bot.entity.position.z));
    let stuck = 0, stocked = 0;
    while (left() > 6 && !bot.interrupt_code && Date.now() < end - 5000) {
        const before = left();
        if (stocked < 2) {
            const have = fillerCount(bot), short = shortBy(await reckonTunnel(bot, spot.x, LEVEL, spot.z, have), have);
            if (bot.interrupt_code) break;
            if (short > 0 && short <= STOCK_MOST) { stocked++; await stockUp(bot, short + 12, end); }
        }
        // (r4) in legs, so that it is asked again: a closed leg is short and ends when nobody is after it any more
        const closed = afterIt(bot);
        await digTunnel(bot, spot.x, LEVEL, spot.z, closed, Math.min(closed ? 45 : 90, Math.round((end - Date.now()) / 1000)));
        if (bot.health < 12 && !bot.interrupt_code) await recover(bot, 16, Math.min(end, Date.now() + 45000));
        if (left() <= before - 6) stuck = 0; else if (++stuck >= 2) break;
    }
    return left();
}

/** What the new portal leads to, for the report: how far the stronghold is, and whether there is open ground. */
function arrival(bot, stronghold) {
    const me = cellOf(bot);
    let over = 0;
    // on honest sight only what shows: a roof over it is seen, how thick it is is not
    for (let y = me.y + 2; y < 256; y++) if (isKnown(bot, new Vec3(me.x, y, me.z)) && solid(bot, new Vec3(me.x, y, me.z))) over++;
    const roof = isHonest() ? over > 0 : over > 3;
    let sea = 0;
    for (let dx = -8; dx <= 8; dx += 4) for (let dz = -8; dz <= 8; dz += 4) for (let y = me.y; y > me.y - 24; y--) {
        const p = new Vec3(me.x + dx, y, me.z + dz), block = bot.blockAt(p, false);
        if (!isKnown(bot, p)) break;
        if (block?.name === 'water') { sea++; break; }
        if (block?.boundingBox === 'block') break;
    }
    return `Outside at ${at(me)}${roof ? `, under the ground${isHonest() ? '' : `: ${over} blocks of rock over you`}, dig stairs up before a long walk` : sea > 12 ? ', with water all about: a boat or blocks to bridge' : ', in the open'}.`
        + (stronghold ? ` The stronghold at x ${stronghold.x}, z ${stronghold.z} is ${Math.round(flat(me, stronghold))} blocks away.` : '');
}

/**
 * Whether there is real rock over the bot, in which an eye that is thrown is lost: a tree or a hut is none. On honest sight a roof that is
 * seen and no light of the sky, as nobody sees how thick it is.
 */
export function underRock(bot) {
    const me = cellOf(bot), honest = isHonest();
    let rock = 0;
    for (let y = me.y + 2; y < 320; y++) {
        const p = new Vec3(me.x, y, me.z);
        if (solid(bot, p) && !/leaves|_log$|_wood$|_stem$|mushroom_block|planks|_slab$|_stairs$|glass/.test(bot.blockAt(p).name) && (!honest || isKnown(bot, p))) rock++;
    }
    return honest ? rock > 0 && !bot.blockAt(me.offset(0, 1, 0))?.skyLight : rock > 8;
}

/** The nearest dry ground under the sky within so many blocks, by the height of the land that is loaded, or null: then there is water over it. */
export function dryAbove(bot, range = 24, known = (p) => isKnown(bot, p)) {
    const me = cellOf(bot), spots = [];
    for (let dx = -range; dx <= range; dx += 2) for (let dz = -range; dz <= range; dz += 2) {
        for (let y = 200; y > me.y; y--) {
            const p = new Vec3(me.x + dx, y, me.z + dz), block = bot.blockAt(p, false);
            if (!block || /^(air|cave_air|void_air)$/.test(block.name) || /leaves|_log$|_wood$|mushroom_block|vine/.test(block.name)) continue;
            // (r4) only ground that the bot has seen (sight.js: in view now, or seen before, as where it has walked). What is loaded and was never
            // seen is no knowledge: it knew the land over a cave it had never left, and how far it was
            if (block.boundingBox === 'block' && !/ice$/.test(block.name)) { if (known(p)) spots.push(p.offset(0, 1, 0)); }
            // (r4) a column of bubbles is water as any other: over a magma block it was taken for grass, the magma for land, and a bot 34 blocks
            // under the sea for one "3 blocks under the land"
            else if (!/water|bubble_column|ice$|lava|kelp|seagrass/.test(block.name)) continue; // grass and snow: the ground is under it
            break;
        }
    }
    const far = (p) => Math.max(Math.abs(p.x - me.x) + Math.abs(p.z - me.z), p.y - me.y);
    return spots.sort((a, b) => far(a) - far(b))[0] ?? null;
}

/** Water that is swum up through at the most: two to three blocks a second, and the air lasts for fifteen. */
export const DEEP_WATER = 30;
const LAND_FAR = 60; // blocks to dry land that a closed stair under the sea floor is still dug to
const MAGMA_OFF = 3; // blocks between the column that is swum up and one with magma under it, which pulls down
const SWIM_HEALTH = 14;

/**
 * Why the bot does not swim up through so much water, in words, or null: more than DEEP_WATER blocks, health under 14, the air not full, or a
 * drowned in sight by night with no shield on the arm.
 */
export function noSwimUp(bot, water, { drowned = () => Object.values(bot.entities ?? {}).some(e => e?.name === 'drowned' && e.position && e.position.distanceTo(bot.entity.position) < 24 && knowsMob(bot, e)) } = {}) {
    if (water > DEEP_WATER) return `${water} blocks of water stand over it, and ${DEEP_WATER} are the most that the air lasts for`;
    if ((bot.health ?? 20) < SWIM_HEALTH) return `health is ${Math.round(bot.health)}, and it takes ${SWIM_HEALTH}: eat first, shut in`;
    if ((bot.oxygenLevel ?? 20) < 20) return `the air is not full (${bot.oxygenLevel} of 20): wait in the dry cell first`;
    const t = bot.time?.timeOfDay, night = typeof t === 'number' && t >= 12500 && t < 23500;
    if (night && bot.inventory?.slots?.[45]?.name !== 'shield' && drowned()) return 'a drowned is in sight, it is night, and there is no shield on the arm: by day, or with a shield';
    return null;
}
const UNDER_FLOOR = 4; // blocks under the floor of the sea at which the closed stair ends: floor and head stay dry, and the hand reaches through
/** One long dive is worth many steps of stair: a block of water counts as this many of rock. */
const DIVE = 1.5;

/**
 * The best place to come up through the floor of the sea from a cave under it: { x, z, floor, water }, floor being the height of its last block
 * and water how much stands on it. The floor is about level there, and nothing but water between it and the sky. Null when there is none.
 */
export function seaFloorAbove(bot, range = 24) {
    const me = cellOf(bot), seen = new Map(), spots = [];
    const column = (x, z) => {
        const k = `${x},${z}`;
        if (seen.has(k)) return seen.get(k);
        let top = null, found = null;
        for (let y = 200; y > me.y + 2; y--) {
            const block = bot.blockAt(new Vec3(x, y, z), false), name = block?.name ?? '';
            if (/^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/.test(name)) { top ??= y; continue; }
            if (!block || !top && /^(air|cave_air|void_air)$/.test(name)) continue;
            if (top && block.boundingBox === 'block' && !/ice$/.test(name)) found = /magma/.test(name) ? { magma: true } : { floor: y, water: top - y };
            break; // ice or land over it, or something in the water
        }
        seen.set(k, found);
        return found;
    };
    for (let dx = -range; dx <= range; dx += 2) for (let dz = -range; dz <= range; dz += 2) {
        const x = me.x + dx, z = me.z + dz, here = column(x, z);
        if (!here || here.magma || here.water > DEEP_WATER) continue;
        const about = [-1, 0, 1].flatMap(a => [-1, 0, 1].map(b => column(x + a, z + b)));
        if (about.some(c => !c || c.magma || c.floor < here.floor - 1)) continue;
        // (r4) and no magma under the water within MAGMA_OFF blocks: its bubbles pull a swimmer down
        let pulls = false;
        for (let a = -MAGMA_OFF; a <= MAGMA_OFF && !pulls; a++) for (let b = -MAGMA_OFF; b <= MAGMA_OFF; b++) if (column(x + a, z + b)?.magma) { pulls = true; break; }
        if (pulls) continue;
        spots.push({ x, z, ...here, cost: Math.max(Math.abs(dx) + Math.abs(dz), Math.abs(here.floor - UNDER_FLOOR - me.y)) + DIVE * here.water });
    }
    const best = spots.sort((a, b) => a.cost - b.cost)[0];
    return best ? { x: best.x, z: best.z, floor: best.floor, water: best.water } : null;
}

/** Up out of a cave under the sea: a closed stair to under its floor, through that from below, and the last of it swum. */
const SEA_LEVEL = 63; // the top of the sea: what a player knows of the water over him without seeing it, with his own height
/** How much water stands over a cell at height y at the most, by that alone. */
export const waterAtMost = (y) => Math.max(0, SEA_LEVEL - y);

/** (r4) The side, of the four, on which the bot has seen least water above its own height within `range` blocks: { x, z }. The first of them when it has seen none. */
export function leastWater(bot, range = 16, known = (p) => isKnown(bot, p)) {
    const me = cellOf(bot);
    let best = null, least = Infinity;
    for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        let wet = 0;
        for (let on = 1; on <= range; on++) for (let side = -4; side <= 4; side += 2) for (let up = 1; up <= 12; up += 2) {
            const p = new Vec3(me.x + x * on + z * side, me.y + up, me.z + z * on + x * side);
            if (known(p) && /water|bubble_column/.test(bot.blockAt(p, false)?.name ?? '')) wet++;
        }
        if (wet < least) { least = wet; best = { x, z }; }
    }
    return best;
}

/** (r4) Magma, or the bubbles over it, that the bot has seen within `off` blocks of its own column, from its feet to eight blocks up. */
export function magmaSeen(bot, off = MAGMA_OFF, known = (p) => isKnown(bot, p)) {
    const me = cellOf(bot);
    for (let x = -off; x <= off; x++) for (let z = -off; z <= off; z++) for (let up = -1; up <= 8; up++) {
        const p = me.offset(x, up, z);
        if (known(p) && /magma_block|bubble_column/.test(bot.blockAt(p, false)?.name ?? '')) return p;
    }
    return null;
}

/**
 * (r4) With no land seen, on honest sight: a closed stair up toward where least water was seen, and what is over it found out block by block as it
 * is opened. Nothing is read of the sea that is not in view: how deep it is at the most is the level of the sea less the bot's own height.
 */
async function blindUp(bot, end) {
    const start = cellOf(bot), dir = leastWater(bot), rise = SEA_LEVEL - 1 - start.y;
    log(bot, `No land was seen from here, and what is over this cave is not known: a closed stair up, ${rise > 0 ? `${rise} blocks to the level of the sea` : 'to the land'}, and where it meets water, up through that.`);
    if (!standsDry(bot)) await toDryGround(bot);
    for (let tries = 0; tries < 2 && rise > 3 && underRock(bot) && SEA_LEVEL - 1 - cellOf(bot).y > 3 && !bot.interrupt_code && Date.now() < end - 30000; tries++) {
        const from = cellOf(bot);
        await digTunnel(bot, start.x + dir.x * rise, SEA_LEVEL - 1, start.z + dir.z * rise, true, Math.min(180, Math.round((end - Date.now()) / 1000)));
        if (bot.health < 12 && !bot.interrupt_code) await recover(bot, 16, Math.min(end, Date.now() + 45000));
        if (cellOf(bot).distanceTo(from) < 3) break; // it does not get on: water, most likely
    }
    if (bot.interrupt_code) return 'no';
    if (!underRock(bot)) return 'up';
    // three blocks aside from magma that it has seen, twice at the most
    for (let shift = 0; shift < 2 && magmaSeen(bot) && !bot.interrupt_code; shift++) {
        const me = cellOf(bot), hot = magmaSeen(bot), away = { x: Math.sign(me.x - hot.x) || dir.x || 1, z: Math.sign(me.z - hot.z) || dir.z };
        log(bot, `Magma at ${at(hot)}: its bubbles pull down. ${MAGMA_OFF + 1} blocks aside first.`);
        await digTunnel(bot, me.x + away.x * (MAGMA_OFF + 1), me.y, me.z + away.z * (MAGMA_OFF + 1), true, 60);
    }
    if (bot.interrupt_code) return 'no';
    if (magmaSeen(bot)) { log(bot, 'Magma is still within three blocks: not up through the water here.'); return 'sea'; }
    const me = cellOf(bot);
    return await upThroughSea(bot, { x: me.x, z: me.z, floor: SEA_LEVEL, water: waterAtMost(me.y + 2), here: true }, end) ? 'up' : bot.interrupt_code || !underRock(bot) ? 'no' : 'sea';
}

async function upThroughSea(bot, { x, z, floor, water, here = false }, end) {
    const stand = here ? cellOf(bot).y : floor - UNDER_FLOOR, there = () => { const c = cellOf(bot); return c.x === x && c.z === z && Math.abs(c.y - stand) <= 1; };
    log(bot, here ? `Up through what is over this cell, block by block: ${water} blocks of water at the most, by the level of the sea.`
        : `In a cave under the sea: a closed stair to under its floor, ${Math.abs(stand - cellOf(bot).y)} blocks up, and then ${water} blocks swum up. Eyes fly from the top of the water as well.`);
    for (let tries = 0; tries < 3 && !there() && !bot.interrupt_code && Date.now() < end - 30000; tries++)
        await digTunnel(bot, x, stand, z, true, Math.min(180, Math.round((end - Date.now()) / 1000)));
    if (bot.interrupt_code) return false;
    if (!there()) { log(bot, `Did not get under the floor of the sea: at ${at(cellOf(bot))}, and not at ${x}, ${stand}, ${z}.`); return false; }
    if (bot.health < 16) await recover(bot, 16, Math.min(end, Date.now() + 45000));
    // (r4) only with the air full and in health, and not to a drowned by night: asked here, in the dry cell under the floor
    for (let i = 0; i < 100 && (bot.oxygenLevel ?? 20) < 20 && !bot.interrupt_code; i++) await sleep(100);
    const bar = noSwimUp(bot, water);
    if (bar) { log(bot, `Not up through the water from here: ${bar}.`); return false; }
    // from below, one after the other. Sand and gravel fall in after them, and are dug out until the water comes
    const wet = () => [1, 2].some(up => /water/.test(bot.blockAt(cellOf(bot).offset(0, up, 0))?.name ?? ''));
    for (let digs = 0; digs < 30 && !bot.interrupt_code; digs++) {
        const me = cellOf(bot), next = [0, 1, 2, 3, 4, 5].map(up => me.offset(0, up, 0)).find(p => p.y <= floor && solid(bot, p));
        if (!next && wet()) break;
        // (r4) felt out from below: more rock than the hand reaches through and no water yet is no way up from this cell
        if (!next && here && digs > 2) { log(bot, 'No water came down and no block is left in reach over this cell: not up from here.'); return false; }
        if (next) await digStill(bot, next);
        await sleep(next ? 150 : 250); // for what falls, and for the water
    }
    if (bot.interrupt_code) return false;
    const up = await swimToSurface(bot, 25);
    if (!up) log(bot, 'Did not come up to the top of the water.');
    // (r4) at the top at once onto dry ground, or onto a block of its own: eyes fly from there, and nothing pulls at its feet
    if (up && !bot.interrupt_code) await toDryGround(bot, { range: 24, ms: 30000 });
    return up && !underRock(bot);
}

/** Out of a cave under the sky: a stair closed on every side from the first step to just under the land, and only the last blocks open. */
async function upToSky(bot, end) {
    // (r4) two ways, the first that fits. Land near by, or within LAND_FAR blocks: a closed stair to it, under the floor of the sea where that lies between
    const spot = dryAbove(bot) ?? dryAbove(bot, LAND_FAR);
    if (spot) {
        const far = Math.round(Math.hypot(spot.x - cellOf(bot).x, spot.z - cellOf(bot).z));
        log(bot, `In a cave, ${spot.y - cellOf(bot).y} blocks under the land${far > 24 ? `, which lies ${far} blocks off under the sky` : ''}: a closed stair up first, eyes only fly under the sky.`);
        // no stair begins in water: to dry ground first, or onto a block of its own. It was refused there again and again, with nothing dug
        if (!standsDry(bot) && !await toDryGround(bot) && !bot.interrupt_code) log(bot, 'No dry ground was reached from the water you stand in: the stair may not begin. Get onto a dry block by hand, and call this again.');
        for (let tries = 0; tries < 3 && spot.y - cellOf(bot).y > 4 && !bot.interrupt_code && Date.now() < end - 20000; tries++) {
            await digTunnel(bot, spot.x, spot.y - 3, spot.z, true, Math.min(180, Math.round((end - Date.now()) / 1000)));
            if (bot.health < 12 && !bot.interrupt_code) await recover(bot, 16, Math.min(end, Date.now() + 45000));
        }
        if (bot.interrupt_code) return 'no';
        if (spot.y - cellOf(bot).y <= 8) {
            await inTheOpen(bot, () => walkWithin(bot, () => Math.max(0, spot.y - bot.entity.position.y), () => goToSurface(bot), { ms: 90000, stall: 40000, gain: 3 }));
            if (!underRock(bot)) return 'up';
        }
        log(bot, `Did not get up to the land by the stair: still ${spot.y - cellOf(bot).y} blocks under it.`);
        if (bot.interrupt_code) return 'no';
    }
    // (r4) on honest sight nothing is known of the sea over a cave: a stair up, and the water felt out from under it
    if (isHonest()) return await blindUp(bot, end);
    // else, or when that did not do: straight up through the water, where it is not too deep and nothing pulls down
    const floor = seaFloorAbove(bot);
    if (floor) return await upThroughSea(bot, floor, end) ? 'up' : bot.interrupt_code || !underRock(bot) ? 'no' : 'sea';
    if (!spot) log(bot, `This is a cave with water over it: no place within 24 blocks where it is ${DEEP_WATER} deep or less with no magma under it, and no dry land within ${LAND_FAR} blocks. No way up to throw eyes from here.`);
    // water over the head and neither way did: 'sea', and the way further on through the Nether is next (findIt)
    const me = cellOf(bot);
    let wet = false;
    for (let y = me.y + 2; y < me.y + 80 && !wet; y++) wet = /water|bubble_column/.test(bot.blockAt(new Vec3(me.x, y, me.z), false)?.name ?? '');
    return !spot || wet ? 'sea' : 'no';
}

const SEA_TRIES = 3; // exits with no way up after which this command does not look for another
/**
 * (r4) With no way up at this exit: what the way further on through the Nether takes, in words, or null when it can be gone: the portal near, the
 * eyes or what makes them on the bot, a lighter, and the obsidian or a pickaxe that takes it out of the frame.
 */
export function noWayOn(bot) {
    const gate = portalInSight(bot, 64) ?? bot.known_portals?.[bot.game.dimension], lack = [];
    if (!gate || gate.distanceTo(bot.entity.position) > 64) return 'the portal you came by is not near';
    const eyes = count(bot, 'ender_eye') + Math.min(count(bot, 'ender_pearl'), count(bot, 'blaze_powder') + 2 * count(bot, 'blaze_rod')), pick = obsidianPick(bot);
    if (eyes < 12) lack.push(`only ${eyes} eyes of ender or what makes them`);
    if (count(bot, 'obsidian') < 10 && !(pick && usesLeft(pick) >= PACK.uses)) lack.push('neither 10 obsidian nor a diamond pickaxe to take them out of the frame');
    if (!bot.inventory.items().some(i => /^(flint_and_steel|fire_charge)$/.test(i.name)) && !(count(bot, 'flint') && count(bot, 'iron_ingot'))) lack.push('nothing to light a portal with');
    return lack.length ? lack.join('; ') : null;
}

/** Throws the eyes, but not under rock: two lost ones are the whole reserve. 'sea' when there is no sky to be reached here. */
async function throwEyes(bot, end = Date.now() + 240000) {
    if (underRock(bot)) {
        const got = await upToSky(bot, end);
        if (got !== 'up') return got === 'sea' ? 'sea' : null;
    }
    return await locateStronghold(bot);
}

/** Whether the blocks in the bag are enough for most tunnels, for the last stop at home. */
export function blocksForWay(bot) {
    const have = fillerCount(bot);
    return ` Blocks: you have ${have}. ${GOOD_BLOCKS} are enough for about 3 in 4 such tunnels, as what it digs goes back into the walls${have < GOOD_BLOCKS ? `: take ${GOOD_BLOCKS - have} more if they are at hand` : ', and more hardly helps'}.`;
}

/** What the tunnel does to the pickaxes, for the last stop at home. A warning, never a refusal: where they run out the portal is built. */
export function picksForWay(bot, spot, far) {
    const inside = bot.known_portals?.the_nether ?? bot.known_portals?.['minecraft:the_nether'];
    const steps = Math.round(inside ? stepsTo(inside, spot) : far / 8 * 1.3), uses = 2 * steps;
    const picks = bot.inventory.items().filter(i => i.name.endsWith('_pickaxe')), left = picks.reduce((sum, i) => sum + usesLeft(i), 0);
    const short = Math.ceil((uses + PICK_AFTER - left) / 129); // stone ones
    return ` The tunnel is about ${steps} steps and takes about ${uses} uses of pickaxes, and the stronghold about ${PICK_AFTER} more; yours have ${left}.`
        + (short > 0 ? ` Too few: with a crafting table, ${2 * short} sticks and ${3 * short} cobblestone in the bag it makes ${short} stone one${short > 1 ? 's' : ''} on the way.` : ' With a crafting table, sticks and cobblestone in the bag it makes stone ones on the way and spares yours.');
}

// ---- the frame at once, right after the first way in ----

const NEAR_GATE = 12;      // blocks from the portal it has just come out of
const FIRST_BLOCKS = 64;   // the room takes 22 of them, and the first way on should not begin without any
const FIRST_FOE = 16;
const FIRST_TRIES = 2;

/** Whether the portal the bot last came in by is another than that of the frame that was begun: after a death it comes back by a new one. */
const cameByAnother = (bot) => {
    const known = bot.known_portals?.[bot.game.dimension], frame = bot.way_on?.frame;
    return !!known && !!frame && !frame.inside.some(p => p.equals(known));
};
/** The frame that was begun, when some of it still stands: its portal is out, and with fewer than ten in the bag there is no way home. */
const begunFrame = (bot) => {
    const frame = bot.way_on?.frame;
    return frame && !cameByAnother(bot) && frame.pieces.some(({ p }) => bot.blockAt(p)?.name === 'obsidian' || !bot.blockAt(p)) ? frame : null; // or not loaded
};

/**
 * Why the obsidian of a second portal is not taken out of the frame here and now, in words, or null when it is time for it: beside the
 * portal the bot came in by, which the game always builds with fourteen blocks. Every diamond pickaxe does that, so there is no lava to be found
 * for it. '' when it is not even in question. Ten in the bag are a way home from wherever it stands.
 */
export function frameLater(bot) {
    if (!inNether(bot) || count(bot, 'obsidian') >= 10) return '';
    const pick = obsidianPick(bot), begun = begunFrame(bot), me = bot.entity.position;
    if (!pick) return '';
    if (begun && begun.inside[0].distanceTo(me) < NEAR_GATE) return null; // however often: without the rest there is no way home
    const gate = portalInSight(bot, NEAR_GATE);
    if (begun && !gate) return `only ${count(bot, 'obsidian')} of 10 are in your bag and that portal is out, so there is NO WAY HOME yet. The rest of its frame stands at ${at(begun.inside[0])}: nether job "portal" takes it and builds one`;
    if (!gate) return '';
    if ((bot.frame_tries ?? 0) >= FIRST_TRIES) return 'it was tried before';
    if (usesLeft(pick) < PACK.uses) return 'the diamond pickaxe is nearly worn out';
    const items = bot.inventory.items();
    if (!items.some(i => /^(flint_and_steel|fire_charge)$/.test(i.name)) && !(count(bot, 'flint') && count(bot, 'iron_ingot'))) return 'nothing to light the next portal with';
    if (fillerCount(bot) < FIRST_BLOCKS) return `only ${fillerCount(bot)} blocks, ${FIRST_BLOCKS} are wanted`;
    if (bot.health < PACK.health) return `${bot.health.toFixed(0)} health`;
    if (nearestFoe(bot, FIRST_FOE)) return `a ${nearestFoe(bot, FIRST_FOE).name} is near`;
    const frame = framePieces((p) => bot.blockAt(p), gate);
    return frame && count(bot, 'obsidian') + frame.pieces.length >= 10 ? null : 'fewer than ten blocks of this frame can be mined safely';
}

/** Takes the ten when it is time for it. Whatever comes of it, the job that was asked for goes on. */
export async function frameFirst(bot, take = takeFrame) {
    // what is left of another frame, from before a death: a new portal stands here since
    const old = inNether(bot) && bot.way_on?.frame, gate = old && portalInSight(bot, NEAR_GATE);
    if (gate && !old.inside.some(p => p.equals(gate))) noteWay(bot, { frame: null }); // the new one may stand right beside it
    const why = frameLater(bot);
    if (why === '') return false;
    if (why) { log(bot, `The obsidian of this portal's frame was left for later: ${why}.`); return false; }
    const began = Date.now();
    bot.frame_tries = (bot.frame_tries ?? 0) + 1;
    const got = await take(bot);
    console.log(`frame ${bot.username}: ${count(bot, 'obsidian')} obsidian in ${Math.round((Date.now() - began) / 1000)} s, health ${Math.round(bot.health)}`);
    if (got) log(bot, 'With them you can build a portal wherever you stand: that is your way home from now on (nether job "portal" does it), and the way to the stronghold.');
    return got;
}

/** Home: by the portal that is known, or, when its frame is in the bag, by one built here. What is missing of a frame that was begun is taken first. */
export async function wayOut(bot, { build = buildNetherPortal, enter = enterNetherPortal, back = returnToPortal, take = takeFrame } = {}) {
    if (!inNether(bot) || portalInSight(bot, 128)) return await back(bot);
    if (bot.way_on?.frame && !cameByAnother(bot)) {
        // that portal is out, though it may still be known
        if (count(bot, 'obsidian') >= 10) noteWay(bot, { frame: null, gone: true });
        else if (begunFrame(bot)) {
            if (!obsidianPick(bot)) {
                log(bot, `NO WAY HOME yet: that portal is out, you carry ${count(bot, 'obsidian')} of 10 obsidian, and no diamond pickaxe for the rest of its frame, at ${at(bot.way_on.frame.inside[0])}. Three diamonds and two sticks make one, or look for another portal or for obsidian in chests.`);
                return false;
            }
            if (!await take(bot) || bot.interrupt_code) return false;
        }
    }
    if (bot.known_portals?.[bot.game.dimension] || count(bot, 'obsidian') < 10) return await back(bot);
    log(bot, 'No portal stands here any more, and its obsidian is in the bag: one is built on this spot. It leads to the land over this place, eight blocks there for one here.');
    return await build(bot) && !bot.interrupt_code && await enter(bot);
}

export async function strongholdThroughNether(bot, seconds=900) {
    /**
     * Get to the stronghold through the Nether once you have the rods and pearls: one block there is eight outside. From the Nether it goes home by your portal, throws eyes there to learn where the stronghold is, and stops, so that you can pack what is at home. Far from that portal, with 10 obsidian or more (12 are safer), it builds one where you stand instead, and goes straight on after the throws when all for the End is in your bag. Called again it goes back in, takes the 10 obsidian out of the frame of that portal, digs a closed tunnel to under the stronghold, builds the portal there and comes out beside it. Goes on where it was when called again. Checks first that all is there: flint and steel, a diamond pickaxe with 15 uses (or 10 obsidian), 128 blocks or more, 2 meals. Says when the way over land is the better one.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} seconds, the time limit. Defaults to 900.
     * @returns {Promise<boolean>} true if the bot came out by the new portal, or the first part, up to the throws, is done.
     * @example
     * await skills.strongholdThroughNether(bot, 900);
     **/
    const end = Date.now() + seconds * 1000, known = () => bot.stronghold ?? bot.way_on?.stronghold ?? null;
    if (String(bot.game.dimension).includes('end')) { log(bot, 'This is the End: the stronghold is behind you.'); return false; }

    for (let looks = 0; looks < LOOKS && !known(); looks++) {
        const got = await findIt(bot, end);
        if (got !== 'on') return got;
    }
    if (!known()) { log(bot, `${LOOKS} portals came out under water or rock. Go home by a portal you know, or up to the land by yourself, and throw the eyes there.`); return false; }
    return await throughNether(bot, known(), end);
}

/**
 * Up to the throw of the eyes. 'on' to go on with the way, true when the bot stays outside to pack, false when it did not work out.
 * With no sky over the exit of its own portal it goes back in, takes that portal along and builds it again further on: also 'on', with no place known.
 */
async function findIt(bot, end) {
    const known = () => bot.stronghold ?? bot.way_on?.stronghold ?? null;
    if (inNether(bot)) {
        const eyes = count(bot, 'ender_eye') + Math.min(count(bot, 'ender_pearl'), count(bot, 'blaze_powder') + 2 * count(bot, 'blaze_rod'));
        if (eyes < 12) { log(bot, `Not yet: what you carry makes ${eyes} eyes of ender, and the portal of a stronghold takes 12.`); return false; }
        if (bot.way_on?.sea) return await furtherOn(bot, end) ? 'on' : false;
        const far_one = bot.way_on?.home, home = portalInSight(bot, 128) ?? bot.known_portals?.[bot.game.dimension] ?? (far_one ? new Vec3(far_one.x, bot.entity.position.y, far_one.z) : null);
        const why = buildsHere(bot, home);
        if (!home && !why) return await blind(bot, end);
        const out = why && await outHere(bot, why);
        if (bot.interrupt_code || out === false) return false;
        if (!out) {
            log(bot, `Home first, by the portal at ${at(home)}: eyes only fly outside.`);
            if (!await inTheOpen(bot, () => returnToPortal(bot))) return false;
            await sleep(1500);
        }
    }
    // (r4) an exit that was found to have no way up is not tried once more: the way further on that was offered is gone now
    const offered = !inNether(bot) && !!bot.way_on?.sea && underRock(bot) && !noWayOn(bot);
    const place = offered ? 'sea' : await throwEyes(bot, Math.min(end, Date.now() + 300000));
    if (bot.interrupt_code || !place) return false;
    if (place !== 'sea') { noteWay(bot, { stronghold: known(), thrown: true, sea: false, sea_tries: 0 }); return 'on'; }
    // neither the stair to land nor the way up through the water did: back into the Nether, and out further on
    const tries = (bot.way_on?.sea_tries ?? 0) + (offered ? 0 : 1), why = noWayOn(bot);
    noteWay(bot, { sea_tries: tries });
    if (tries >= SEA_TRIES) { log(bot, `${tries} exits had no way up to the sky: this command looks for no other. Over land then: a closed stair with digStairs from a dry block toward land you know, or back through the Nether to the portal you first came in by.`); return false; }
    if (why) { log(bot, `No way up here, and none further on through the Nether either: ${why}. Get that, or dig a closed stair with digStairs from a dry block toward land you know.`); return false; }
    if (!bot.way_on?.here && !offered) {
        noteWay(bot, { sea: true });
        log(bot, `No way up to the sky at this exit. There is another way: back into the Nether by the portal here, its obsidian taken along, and out by a new portal some 200 blocks further on (nearer, and it would lead back to this one). Give this job again and it does that; it does not try this exit once more.`);
        return false;
    }
    noteWay(bot, { sea: true });
    if (!await inTheOpen(bot, () => returnToPortal(bot))) return false;
    await sleep(1500);
    return await furtherOn(bot, end) ? 'on' : false;
}

/** With no sky over the exit: that portal is taken along, toward the first one, which came out on land, and built again there. */
async function furtherOn(bot, end) {
    if (count(bot, 'obsidian') < 10 && !await takeFrame(bot)) return false;
    noteWay(bot, { sea: false });
    const me = cellOf(bot), to = bot.way_on.home ?? { x: 0, z: 0 }, far = Math.max(1, flat(me, to)), on = Math.min(NEXT_LOOK, far);
    await tunnelTo(bot, { x: Math.round(me.x + (to.x - me.x) * on / far), z: Math.round(me.z + (to.z - me.z) * on / far) }, end);
    return !bot.interrupt_code;
}

/** On foot to over the first staircase, in one go. What is missing for the End is said where it can be looked for. */
async function walkThere(bot, { x, z }, end) {
    const far = () => flat(bot.entity.position, { x, z }), began = Date.now(), from = Math.round(far());
    log(bot, `On foot from here, ${from} blocks.`);
    for (let stuck = 0; far() > 24 && stuck < 3 && !bot.interrupt_code && Date.now() < end - 5000;) {
        const before = far();
        if (bot.health < 12) await recover(bot, 16, Math.min(end, Date.now() + 45000));
        await walkWithin(bot, far, () => goToPosition(bot, x + 0.5, 72, z + 0.5, 20), { ms: Math.max(1000, end - Date.now()), stall: 60000 });
        if (far() > before - 16) stuck++; else stuck = 0;
    }
    if (bot.interrupt_code) return false;
    const there = far() <= 60, needs = lackingForEnd(bot);
    log(bot, there ? `At the stronghold after ${Math.round((Date.now() - began) / 1000)} s on foot.${atStronghold(bot, needs)}`
        : `Still ${Math.round(far())} blocks from the stronghold at x ${x}, z ${z}, of ${from}. Call this again to go on, or go round what is in the way.`);
    return there;
}

/** From where the bot is, with the stronghold's place known, to the new portal's far side. */
async function throughNether(bot, stronghold, end) {
    const known = () => stronghold;
    if (!inNether(bot)) {
        const first = !!bot.way_on?.thrown;
        noteWay(bot, { stronghold: known(), thrown: false });
        const far = flat(bot.entity.position, known()), gate = bot.known_portals?.[bot.game.dimension];
        const land = `Over land it is ${Math.round(far)} blocks, ${minutes(far)}.`;
        if (far < OVER_LAND) {
            if (bot.way_on?.here) return await walkThere(bot, known(), end);
            log(bot, `${land} That is quicker than the Nether: walk there with goTo.`);
            return first;
        }
        if (!gate && !portalInSight(bot, 48)) { log(bot, `No portal known here to go in by. ${land}`); return first; }
        const lack = lackingForWay(bot);
        // by a portal of its own it did not come home: with all in the bag there is nothing to stay for
        if (first && bot.way_on?.here) {
            const { go, say } = strongholdOutside(bot);
            log(bot, say);
            if (!go) return true;
        } else if (first) {
            const missing = endReadiness(bot, { spawn: false, health: 0 }).missing;
            log(bot, `Next: through the Nether to under it, ${Math.round(far / 8)} blocks. You pass here for the last time: pack now what is at home and call this again.`
                + `${lack ? ` For the way you lack: ${lack}.` : ' For the way you have all.'}${missing.length ? ` For the End: ${missing.join('; ')}.` : ''}`
                + `${blocksForWay(bot)}${picksForWay(bot, underSpot(known()), far)} Get your food here too, for the End as well: you have ${mealsOf(bot)} meals.`);
            return true;
        }
        if (lack) { log(bot, `Not into the Nether yet: ${lack}. Get that, or go over land. ${land}`); return false; }
        if (!await inTheOpen(bot, () => returnToPortal(bot))) return false;
        await sleep(1500);
    }
    if (bot.interrupt_code || !inNether(bot)) return false;

    const spot = underSpot(stronghold);
    const there = portalInSight(bot, 48);
    if (there && stepsTo(there, spot) < 40) { log(bot, `A portal stands near the place already, at ${at(there)}.`); return await comeOut(bot, stronghold, true); }
    if (count(bot, 'obsidian') < 10) {
        // with the first block out there is no way back: so all of it is looked at before. What was begun is only finished
        const lack = !bot.way_on?.frame && lackingForWay(bot);
        const foe = !bot.way_on?.frame && nearestFoe(bot, 12);
        if (lack || foe) { log(bot, `The portal is left as it is: ${lack || `a ${foe.name} is near, deal with it first`}. Then call this again, or go back out and over land.`); return false; }
        const have = Math.max(0, fillerCount(bot) - FRAME_BLOCKS);
        let no = null;
        if (!bot.way_on?.frame) {
            const way = await reckonTunnel(bot, spot.x, LEVEL, spot.z, have);
            if (bot.interrupt_code) return false;
            no = blocksShort(way, have);
            log(bot, `To (${spot.x}, ${LEVEL}, ${spot.z}), under the stronghold: ${way.steps} steps of tunnel looked at, they take ${way.placed} blocks and give ${way.back}${way.whole ? '' : `; ${way.unseen} steps or more are out of sight`}${way.guessed ? `; ${way.guessed} of them you have not seen, and they are taken for rock` : ''}. You have ${fillerCount(bot)}.`);
        }
        if (no) { log(bot, `The portal is left as it is: ${no}`); return false; }
        if (!await takeFrame(bot)) return false;
    }
    const off = await tunnelTo(bot, spot, end);
    if (bot.interrupt_code) return false;
    if (off > 6) {
        const still = `Still ${off} steps from (${spot.x}, ${LEVEL}, ${spot.z}), the place under the stronghold, with ${fillerCount(bot)} blocks.`;
        if (Date.now() > end - 5000) { log(bot, `${still} The time is up: call this again to go on.`); return false; }
        // the obsidian and the lighter are in hand: out here, and the rest over land, is always a way
        const old = oldOutside(bot), out = { x: bot.entity.position.x * 8, z: bot.entity.position.z * 8 };
        if (old && Math.max(Math.abs(out.x - old.x), Math.abs(out.z - old.z)) < 160) { log(bot, `${still} The tunnel does not get on, and here a portal would only lead to your old one: go round what is in the way (goTo with open=true) or dig more blocks, then call this again.`); return false; }
        log(bot, `${still} The tunnel does not get on from here, so the portal is built here: about ${Math.round(flat(out, stronghold))} blocks are left to walk outside.`);
    }
    return await comeOut(bot, stronghold);
}

const oldOutside = (bot) => bot.known_portals?.overworld ?? bot.known_portals?.['minecraft:overworld'];

/** Runs a walk that may leave the closed tunnel, as goTo does with open=true. */
async function inTheOpen(bot, walk) {
    const before = bot.goto_command;
    bot.goto_command = { open: true };
    try { return await walk(); } finally { bot.goto_command = before ?? null; }
}

/** Builds the portal where the bot is, goes through and says where that is. */
async function comeOut(bot, stronghold, stands = false) {
    const old = oldOutside(bot);
    // its place is outside the closed tunnel
    if ((!stands && !await inTheOpen(bot, () => buildNetherPortal(bot))) || bot.interrupt_code || !await inTheOpen(bot, () => enterNetherPortal(bot))) return false;
    noteWay(bot, { frame: null, here: null });
    await sleep(1500);
    const back = old && flat(old, bot.entity.position) < 128;
    log(bot, back && !stands ? `This is your old portal at ${at(old)}: the new one was too near to it.` : arrival(bot, stronghold));
    if (!stronghold) {
        // null is an object too: a throw that found nothing counted as found. And the place is kept, as after every other throw
        const place = await throwEyes(bot);
        if (!place || place === 'sea') return false;
        noteWay(bot, { stronghold: bot.stronghold ?? place });
        return true;
    }
    log(bot, flat(bot.entity.position, stronghold) <= 60 ? atStronghold(bot).trim() : `Walk to it with goTo. There:${atStronghold(bot)}`);
    return !back || stands;
}

/**
 * Out by a portal built where the bot stands. True when it is outside, false when it is to be called again, null when no portal can be
 * built here and the obsidian is still in the bag: then the old one it is.
 */
/** A short closed tunnel into the rock, away from what is near, and up to where a portal comes out on open land more often. The cheapest of eight. */
async function intoRock(bot) {
    const me = cellOf(bot), ways = [], y = Math.max(me.y, HIGH_ENOUGH), far = Math.max(12, y - me.y), have = fillerCount(bot);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const by of [1, 1.6]) {
        if (bot.interrupt_code) return;
        const to = { x: me.x + Math.round(dx * far * by), z: me.z + Math.round(dz * far * by) }, way = await reckonTunnel(bot, to.x, y, to.z, have);
        if (way.steps && !way.missing) ways.push({ to, costs: way.steps + 2 * way.placed + (way.whole ? 0 : 3 * way.unseen) });
    }
    const best = ways.sort((a, b) => a.costs - b.costs)[0];
    if (!best) return;
    log(bot, `First ${me.y < TOO_LOW ? `up from y ${me.y}, since portals so low come out in caves, and ` : ''}into the rock by a closed tunnel, the portal is built in there.`);
    await digTunnel(bot, best.to.x, y, best.to.z, true, 60);
}

async function outHere(bot, why) {
    if (!bot.portal_build && fillerCount(bot) < FOR_FOREST) await stockUp(bot, FOR_FOREST + 16 - fillerCount(bot), Date.now() + STOCK_MS);
    if (!bot.portal_build && (nearestFoe(bot, 12) || bot.entity.position.y < TOO_LOW)) await intoRock(bot);
    if (bot.interrupt_code) return false;
    const foe = nearestFoe(bot, 6);
    if (foe && !underRock(bot)) { log(bot, `A portal would be built here, since ${why}, but a ${foe.name} is near: deal with it first, then call this again.`); return false; }
    log(bot, `A portal is built here, since ${why}. The eyes are thrown outside, and from there it goes on foot when the stronghold is not too far.`);
    if (!await inTheOpen(bot, () => buildNetherPortal(bot))) {
        if (bot.interrupt_code) return false;
        if (!bot.portal_build && count(bot, 'obsidian') >= 10) return null;
        log(bot, 'The portal here is not finished: call this again to go on with it.');
        return false;
    }
    const first = bot.way_on?.here ? bot.way_on.home : bot.known_portals?.[bot.game.dimension];
    noteWay(bot, { here: true, home: first ? { x: first.x, z: first.z } : null });
    if (!await inTheOpen(bot, () => enterNetherPortal(bot))) { log(bot, 'Not through yet: call this again.'); return false; }
    await sleep(3000); // until it is known where this one comes out
    return true;
}

/** With no portal known to go home by, but ten obsidian: out in the ring the first strongholds are in, and the eyes thrown there. */
async function blind(bot, end) {
    const lack = lackingForWay(bot, false), have = count(bot, 'obsidian');
    if (have < 10 || lack) {
        log(bot, `No portal is known here to go home by. To build one you need: ${[have < 10 && `10 obsidian, you have ${have}`, lack].filter(Boolean).join('; ')}.`);
        return false;
    }
    const spot = ringSpot(bot.entity.position);
    log(bot, `No portal is known here, so out by a new one at (${spot.x}, ${spot.z}): on average strongholds are nearest from there, about 1100 blocks. The eyes are thrown outside.`);
    const off = await tunnelTo(bot, spot, end);
    if (bot.interrupt_code) return false;
    if (off > 6) { log(bot, `Still ${off} steps from it: call this again to go on.`); return false; }
    return await comeOut(bot, null);
}
