// Getting out of harm with nobody to ask. The model takes 7 s for an answer and 28 s for a slow one, and in run 2 of
// 25 December 2026 three deaths came in that time: a witch's potions in a storm, the dragon's breath in a cell, the
// dragon in the open during a long command. What is here is the one way to break off, shared by the modes
// (modes.js), the reflexes (reflexes.js) and the long commands of the End (end.js), so that they do not undo each other.
//
// The order, whoever asks: out of lava and out of a cloud of breath first (the reflexes, on the tick), then closed in,
// then eating. A bot is never walked off a high place to get away: that was the fifth death of run 2.
import { Vec3 } from 'vec3';
import * as skills from './skills.js';
import * as mc from '../../utils/mcdata.js';
import { isKnown } from './sight.js';
import { digDanger } from './nether_safety.js';
import { pickStoneHeld } from './digging.js'; // digging.js imports skills.js as this file does: only used inside functions

/** Under this health, with harm about, whatever runs is broken off and the bot closes itself in. Measured on the scenes. */
export const BREAK_OFF_HEALTH = 10;
/** Under this it is done even inside a program of the model that paused the modes, and inside `stay` strict. */
export const CRITICAL_HEALTH = 6;

/**
 * (r4) With this health or less and damage still coming in, the last resort takes over whatever runs and whatever modes
 * are on. On normal the mobs of the Nether and the End hit for 5 to 7, and iron armour lets a good half of that through:
 * 8 is two such blows, and closing in takes about a second.
 */
export const LAST_RESORT_HEALTH = 8;
/** The same for a command that sees to the bot's health itself (a fight that was asked for, a flight, a meal): one blow left. */
export const LAST_RESORT_CARED = 4;
/** Hurt and with nothing running, the bot does something about it from here on: it has nothing to lose by it. */
const IDLE_HEALTH = 12;

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const solid = (bot, pos) => { const block = bot.blockAt(pos, false); return !!block && block.boundingBox === 'block'; };
const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
const CLOSE_WITH = /^(end_stone|cobblestone|cobbled_deepslate|stone|deepslate|netherrack|blackstone|basalt|dirt|andesite|diorite|granite|tuff|sandstone|obsidian|.*_planks)$/;
// what the dragon flies through nothing of (its other blocks it breaks), of what can be carried in numbers
const DRAGON_PROOF = /^(end_stone|obsidian|crying_obsidian|iron_bars|respawn_anchor)$/;
// a block that is worth more than a wall, or is needed later: only when nothing else is left. Never what blows up
const DEAR = /obsidian|diamond|emerald|gold_block|raw_gold|iron_block|raw_iron|lapis_block|netherite|ancient_debris|_ore$|shulker|beacon|enchanting|anvil|crafting_table|furnace|smoker|respawn_anchor|spawner|bookshelf|loom|smithing|stonecutter|cartography|barrel/;
const NEVER = /tnt|cactus|shulker_box/;
const PORTAL_STONE = /^(obsidian|crying_obsidian)$/; // (r4) no wall outside the End: see blocksToClose
const FALLS = /^(sand|red_sand|gravel|suspicious_.*|.*concrete_powder)$/;

// ---- clouds ----
// The dragon's breath, and what its fireball leaves, is an area_effect_cloud: a disc as wide as its radius and half a
// block high, lying where it was made, that hurts what stands in it by 6 a second through any armour. Blocks do not
// stop it. The way out is sideways out of its radius, or up: feet a block over the disc are out of it.

/** Its radius, which grows: a fireball's from 3 toward 7 in 30 s. */
export const cloudRadius = (cloud) => Number(cloud?.metadata?.[8] ?? 3);

/** The clouds about, the nearest first. */
export function clouds(bot, within = 16) {
    const me = bot.entity.position;
    return Object.values(bot.entities).filter(e => e.name === 'area_effect_cloud' && e.isValid !== false && e.position.distanceTo(me) < within + cloudRadius(e))
        .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
}

/** Whether a body standing with its feet at `feet` is in a cloud: a cloud's disc, given some margin for its growth. */
export function cloudOver(cloud, feet, margin = 0.4) {
    const p = cloud.position;
    return Math.hypot(p.x - feet.x, p.z - feet.z) < cloudRadius(cloud) + margin && p.y < feet.y + 1.8 && p.y + 0.5 > feet.y - 0.05;
}

/** The cloud the bot stands in, or would stand in at `feet`. Null when none. */
export function inCloud(bot, feet = bot.entity.position, margin = 0.4) {
    return clouds(bot).find(cloud => cloudOver(cloud, feet, margin)) ?? null;
}

// ---- the cell ----

/**
 * The open places round the bot's body: the four sides of its feet and of its head, and over its head. `sky` is true for
 * one that nothing covers for 24 blocks up, the way breath and the dragon come in.
 */
export function openings(bot) {
    const feet = bot.entity.position.offset(0, 0.01, 0).floored();
    const found = [];
    for (const side of SIDES) for (const dy of [0, 1]) {
        const pos = feet.plus(side).offset(0, dy, 0);
        if (!solid(bot, pos)) found.push({ pos, side: true, sky: openAbove(bot, pos) });
    }
    const top = feet.offset(0, 2, 0);
    if (!solid(bot, top)) found.push({ pos: top, side: false, sky: openAbove(bot, top) });
    return found;
}

function openAbove(bot, pos) {
    for (let dy = 1; dy <= 24; dy++) if (solid(bot, pos.offset(0, dy, 0))) return false;
    return true;
}

/** Closed on all four sides of feet and head, over the head and under the feet: what may be called "closed in". */
export const isClosed = (bot) => skills.isSheltered(bot);

/** Whether an item is a full solid block, by the game's own data; by name where there is none (a test's registry). */
function fullBlock(bot, name) {
    const block = bot.registry?.blocksByName?.[name];
    if (!block) return CLOSE_WITH.test(name);
    const shape = bot.registry.blockCollisionShapes?.blocks?.[name];
    return block.boundingBox === 'block' && (shape === undefined || shape === 1);
}

/**
 * (r4) The blocks the bot carries that it can close itself in with, the best first: ANY full solid block will do, since a
 * poor wall beats none. First what lasts (in the End what the dragon can not fly through), then by how many there are.
 * What falls, and what is dear, comes last.
 */
export function blocksToClose(bot) {
    const end = String(bot.game?.dimension).includes('end');
    const worth = ({ name }) => (end && /^(end_stone|obsidian)$/.test(name) ? 8 : 0) - (DEAR.test(name) && !(end && DRAGON_PROOF.test(name)) ? 4 : 0) - (FALLS.test(name) ? 2 : 0)
        + ((bot.registry?.blocksByName?.[name]?.resistance ?? 6) >= 1.5 ? 1 : 0);
    // (r4) the stone of a pickaxe that is short comes last of all, and is taken when there is nothing else: this list is for a fall and for closing
    // in from harm. Left out altogether (fa41e13) a bot with only that stone fell without catching itself, and had nothing to close in with
    const held = pickStoneHeld(bot);
    // (r4) obsidian goes into no wall outside the End, not even as the last block there is: it is the portal home, and without a diamond pickaxe
    // it is never got back. One shut itself in with 8 of its 10. In the End it stays the best there is: the dragon flies through nothing of it.
    // With nothing else left there is no wall, and the callers fight behind the shield or run, as with an empty bag
    return bot.inventory.items().filter(item => !NEVER.test(item.name) && (end || !PORTAL_STONE.test(item.name)) && fullBlock(bot, item.name)).sort((a, b) => (a.name === held) - (b.name === held) || worth(b) - worth(a) || b.count - a.count);
}

/** Whether there are blocks to close the bot in with. */
export const canClose = (bot) => blocksToClose(bot).reduce((sum, item) => sum + item.count, 0) >= Math.max(1, Math.min(4, openings(bot).length));

const REACH = 4.5; // blocks from the eyes: as far as a player clicks

/**
 * What to click to put a block into a place, as { block, face, delta }: a side of a solid block beside it that the bot sees
 * from its eyes, and when there is none in sight a hidden one, both within reach. Null when nothing is.
 */
export function faceFor(bot, pos) {
    const eye = bot.entity.position.offset(0, 1.62, 0);
    let hidden = null;
    for (const to of [new Vec3(0, -1, 0), ...SIDES, new Vec3(0, 1, 0)]) {
        const at = pos.plus(to);
        if (!solid(bot, at)) continue;
        const face = to.scaled(-1), axis = ['x', 'y', 'z'].find(k => face[k]), [a, b] = ['x', 'y', 'z'].filter(k => k !== axis);
        for (const i of [0.5, 0.2, 0.8, 0.05, 0.95]) for (const j of [0.5, 0.2, 0.8, 0.05, 0.95]) {
            const delta = new Vec3(0, 0, 0);
            delta[axis] = face[axis] > 0 ? 1 : 0; delta[a] = i; delta[b] = j;
            const way = at.plus(delta).minus(eye);
            if (way.norm() > REACH) continue;
            if (way[axis] * face[axis] < -0.05 && clearWay((x, y, z) => solid(bot, new Vec3(x, y, z)), eye, at.plus(delta).plus(face.scaled(0.01)))) return { block: bot.blockAt(at), face, delta };
            hidden ??= { block: bot.blockAt(at), face, delta };
        }
    }
    return hidden;
}

/** In water with no footing or with the head under: no place for a cell, which would only keep it from the air. */
export function afloat(bot) {
    const wet = (dy) => skills.isWaterBlock(bot.blockAt(bot.entity.position.offset(0, dy, 0)));
    return wet(1.62) || (wet(0.1) && !bot.entity.onGround);
}

const place = (bot, { block, face, delta }) => bot._placeBlockWithOptions ? bot._placeBlockWithOptions(block, face, { delta, swingArm: 'right', forceLook: true }) : bot.placeBlock(block, face);

/**
 * Takes back the water that stands over the bot, when it all comes from one source in sight and in reach and the bot has a
 * bucket for it: its own, as a rule, poured for a fall or against endermen. The air comes to the bot, which stays in cover:
 * swimming up for it brought one out of its cell beside an enderman. True when the source is gone.
 */
export async function takeWater(bot) {
    const bucket = bot.inventory.items().find(item => item.name === 'bucket');
    if (!bucket) return false;
    const eye = bot.entity.position.offset(0, 1.62, 0), mid = eye.floored(), found = [];
    for (let dx = -5; dx <= 5; dx++) for (let dy = -5; dy <= 5; dy++) for (let dz = -5; dz <= 5; dz++) {
        const pos = mid.offset(dx, dy, dz), block = bot.blockAt(pos);
        if (block?.name !== 'water' || Number(block.getProperties?.().level ?? 0) !== 0) continue;
        found.push(pos);
        if (found.length > 1) return false; // a pool: more runs in at once
    }
    const at = found[0]?.offset(0.5, 0.5, 0.5);
    if (!at || at.distanceTo(eye) > REACH || !clearWay((x, y, z) => solid(bot, new Vec3(x, y, z)), eye, at)) return false;
    try {
        if (bot.heldItem?.type !== bucket.type) await bot.equip(bucket, 'hand');
        await Promise.race([bot.lookAt(at, true), wait(100)]);
        bot.activateItem();
    } catch (err) { return false; }
    for (let i = 0; i < 10 && bot.blockAt(found[0])?.name === 'water'; i++) await wait(50);
    return bot.blockAt(found[0])?.name !== 'water';
}

/** Only in the Overworld: the Nether has no water, and in the End the fight stays as it was played. */
const headUnder = (bot) => inOverworld(bot) && skills.isWaterBlock(bot.blockAt(bot.entity.position.offset(0, 1.62, 0)));

/**
 * The head out of the water again, for what runs as an action of self_preservation: that mode looks after the air only between its own
 * actions, and one that dug itself in under the water it had poured stood there until it had drowned. Its own water is taken back, else it swims.
 */
async function airAgain(bot) {
    if (await takeWater(bot)) for (let i = 0; i < 40 && headUnder(bot); i++) await wait(50); // it runs off
    if (!headUnder(bot)) return;
    await skills.swimToSurface(bot, 8);
    if (!bot.interrupt_code) await skills.swimToShore(bot); // not back down into the hole
}

/** Puts a block into each of these open places that has something beside it to hold it. Returns how many were closed. */
export async function closeUp(bot, places) {
    let closed = 0;
    for (const pos of places) {
        if (bot.interrupt_code && !bot.escaping) break;
        if (solid(bot, pos)) continue;
        const item = blocksToClose(bot)[0];
        if (!item) break;
        const click = faceFor(bot, pos);
        if (!click) continue;
        try {
            if (bot.heldItem?.type !== item.type) await bot.equip(item, 'hand');
            await place(bot, click);
            closed++;
        } catch (err) { /* refused: something stands there, or out of reach */ }
    }
    return closed;
}

// ---- behind the shield ----
// (r4) Three blocks down take two seconds with a wooden pickaxe, and whoever is struck off the ground digs five times slower. A mob's blows
// are one second apart. So a bot that dug itself in with an angry enderman beside it took every one of them with its shield down, from
// 20 health to its death in 5.5 s. While somebody is there who strikes, the shield is up: it takes a blow whole from in front once
// it has been up for a quarter second. What the hands do, they do in the gap after a blow. Not in the End, where the fights have their own rules.

const BLOW_MS = 1000; // between two blows of one mob
const RAISE_MS = 400; // the shield counts after 250 ms, and it has to get to the server
const PLUG_MS = 130; // one block put in a place
const inEnd = (bot) => String(bot.game?.dimension).includes('end');
const shieldUpOn = (bot) => /shield/.test(bot.inventory.slots?.[45]?.name ?? '') && !!bot.activateItem;

/** Who strikes the bot or is about to: at arm's length, near with a way to it, and an angry enderman within 12, which comes by teleport. None further than `within`. */
export function strikers(bot, only = null, within = 12) {
    if (inEnd(bot)) return [];
    const { reach, at_arm } = threats(bot, 12);
    return [...new Set([...at_arm, ...reach])].filter(mob => !/^(creeper|silverfish|warden)$/.test(mob.name) && (!only || only.test(mob.name)) && mob.position.distanceTo(bot.entity.position) <= within
        && (at_arm.includes(mob) || mob.name === 'enderman' || (!shoots(mob) && mob.position.distanceTo(bot.entity.position) < 4))
        && !throwsFromBelow(bot, mob));
}

/**
 * (r4) A drowned with a trident that is under the bot, in the water under ice or a shore: it throws, and is not to be struck back. Stood up to
 * behind the shield as one that strikes by hand, it killed a bot that had said it was shutting itself in: no wall was built on its side.
 */
const throwsFromBelow = (bot, mob) => mob.name === 'drowned' && shoots(mob) && mob.position.y < bot.entity.position.y - 0.9;

/** The shield from the pack onto an empty arm: the one that was there broke. */
async function spareShield(bot) {
    if (shieldUpOn(bot)) return true;
    const spare = bot.activateItem && !bot.inventory.slots?.[45] && bot.inventory.items().find(item => item.name === 'shield');
    if (!spare) return false;
    await Promise.race([Promise.resolve(bot.equip(spare, 'off-hand')).catch(() => {}), wait(300)]);
    return shieldUpOn(bot);
}

/**
 * Stands behind the shield as long as somebody strikes, and hits back in the gap after each blow. When the few places that are
 * open can all be filled before the next blow is due it closes itself in, and else it leaves digging and building alone.
 * @returns {Promise<'clear'|'closed'|'bare'|'time'>} nobody is there any more; closed in; no shield for it; called off or too long.
 */
export async function holdOff(bot, { stopped = () => bot.interrupt_code, max_ms = 20000, only = null, within = 12 } = {}) {
    if (bot._fleeing) return 'time'; // (r4) a flight has the keys: nobody stands behind a shield while it runs
    if (!strikers(bot, only, within).length) return 'clear';
    if (!await spareShield(bot)) return 'bare';
    const start = Date.now(), due = new Map(); // when the next blow of each may come: now, until it has struck
    let raised = 0, struck = 0, looked = 0, foes = [], gone_since = null, quiet_since = start, prey = null, health = bot.health, through = 0;
    const onSwing = (mob) => { if (mob && mob !== bot.entity) { due.set(mob.id, Date.now() + BLOW_MS); quiet_since = Date.now(); } };
    const lower = () => { if (raised) { raised = 0; bot.deactivateItem(); } };
    // the server's word on it: whoever had the shield before and ends now lets it down, and the bot stood there without it. The bot's
    // own flag falls by itself, and then it is only said again, which the server passes over
    const isUp = () => ((bot.entity.metadata?.[8] ?? 0) & 1) === 1;
    const raise = () => {
        if (raised && (bot.usingHeldItem !== false || Date.now() - raised < 100)) return;
        if (!raised || !isUp()) raised = Date.now();
        bot.activateItem(true);
    };
    const face = async () => {
        // the middle of them, when the shield covers them all from there, and else the one whose blow comes first
        const me = bot.entity.position, ways = foes.map(mob => mob.position.minus(me)).map(d => { const n = Math.hypot(d.x, d.z) || 1; return [d.x / n, d.z / n]; });
        let x = ways.reduce((sum, w) => sum + w[0], 0), z = ways.reduce((sum, w) => sum + w[1], 0);
        const n = Math.hypot(x, z);
        if (n < 0.1 || ways.some(w => (w[0] * x + w[1] * z) / n < 0.15)) [x, z] = ways[0];
        await Promise.race([bot.look(Math.atan2(-x, -z), -0.15, true), wait(100)]); // never up at a face
    };
    bot.on?.('entitySwingArm', onSwing);
    try {
        while (!stopped() && !bot._fleeing && bot.health > 0 && Date.now() - start < max_ms) {
            const now = Date.now(), me = bot.entity.position;
            // (r4) blows that get through a shield that has been up for a while: it does not stand there for its 20 seconds. Twice, and the
            // caller has it again, to close in, fight or run
            if (bot.health < health - 0.4 && raised && isUp() && now - raised > 400 && ++through >= 2) return 'time';
            health = bot.health;
            if (!shieldUpOn(bot)) { raised = 0; if (!await spareShield(bot)) return 'bare'; }
            if (now - looked >= 150) { foes = strikers(bot, only, within); looked = now; }
            foes = foes.filter(mob => bot.entities[mob.id] === mob && mob.isValid !== false).sort((a, b) => (due.get(a.id) ?? 0) - (due.get(b.id) ?? 0));
            if (!foes.length) {
                gone_since ??= now;
                if (now - gone_since > 700) return 'clear';
                raise();
                await wait(50);
                continue;
            }
            gone_since = null;
            if (foes.some(mob => mob.position.distanceTo(me) < 5)) quiet_since = Math.max(quiet_since, now - 3000);
            if (now - quiet_since > 5000) return 'clear'; // angry, but it does not come
            // until the next blow may come: of those that are near. One further off kept the bot from ever hitting back
            const room = Math.min(now + BLOW_MS, ...foes.filter(mob => mob.position.distanceTo(me) < 4.5).map(mob => due.get(mob.id) ?? 0)) - now;
            const plan = room > RAISE_MS ? wallPlan(bot, foes) : [];
            if (room > RAISE_MS && !plan.length && isClosed(bot)) return 'closed';
            if (plan.length && plan.length * PLUG_MS + 100 < room && blocksToClose(bot).reduce((sum, item) => sum + item.count, 0) >= plan.length && plan.every(pos => cellFree(bot, pos))) {
                lower();
                for (const pos of plan) if (solid(bot, pos) || !await plug(bot, pos)) { if (!solid(bot, pos)) break; }
                if (isClosed(bot)) return 'closed';
                raise();
                continue;
            }
            const weapon = skills.bestWeapon(bot);
            if (weapon && bot.heldItem?.type !== weapon.type) await bot.equip(weapon, 'hand');
            // the one that was hit before, as long as it is there: blows spread over two kill neither
            const target = foes.map(mob => ({ mob, at: inSight(bot, mob) })).filter(t => t.at).sort((a, b) => (b.mob === prey) - (a.mob === prey))[0];
            // one that stands there and does not strike, as with a corner between, is not waited for
            const waits = raised && now - Math.max(raised, struck) > 1500;
            if (target && now - struck >= swingMs(weapon ?? bot.heldItem) && (room > RAISE_MS || waits)) {
                lower();
                await Promise.race([bot.lookAt(target.at, true), wait(100)]);
                bot.attack(target.mob);
                prey = target.mob;
                struck = Date.now();
                raise();
            } else { raise(); await face(); }
            await wait(50);
        }
        return 'time';
    } finally { bot.removeListener?.('entitySwingArm', onSwing); lower(); }
}

// ---- burrowing ----

const DIGGABLE_GROUND = /^(end_stone|netherrack|stone|deepslate|dirt|grass_block|coarse_dirt|podzol|sand|red_sand|gravel|andesite|diorite|granite|tuff|cobblestone|sandstone|soul_soil|soul_sand)$/;
const DIG_MS = 900; // a block of ground that takes longer than this is not quick to get into

/** Ground the bot gets into quickly with the best tool it carries: by the game's numbers, by name where there are none. */
function quickGround(bot, block) {
    if (!block || block.boundingBox !== 'block' || block.diggable === false || /infested/.test(block.name)) return false;
    if (!block.digTime || !bot.registry?.blocksByName?.[block.name]) return DIGGABLE_GROUND.test(block.name);
    const tool = bot.pathfinder?.bestHarvestTool?.(block);
    try { return block.digTime(tool?.type ?? null, false, false, !bot.entity.onGround, tool?.enchants ?? [], bot.entity.effects) <= DIG_MS; } catch (err) { return DIGGABLE_GROUND.test(block.name); }
}

/**
 * Whether the bot can burrow where it stands: three blocks of ground under the feet that a pickaxe or hand takes
 * quickly, solid ground two more under them and on the sides of the hole, and no void, lava, water or cave within
 * five below. Run 2 lived through death 6's place at 2 of 20 this way: dig down, one block over the head.
 */
export function canBurrow(bot, known = (pos) => isKnown(bot, pos)) {
    const feet = bot.entity.position.offset(0, 0.01, 0).floored();
    if (!bot.entity.onGround || !blocksToClose(bot).length) return false;
    // (r4) in the Nether no block of the hole is dug that has lava against it, or lava or a drop under it (nether_safety.js digDanger, as a
    // walk's digs are judged): the three blocks down were dug there with none of that asked
    if (String(bot.game?.dimension ?? '').includes('nether')) {
        const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false) ?? null;
        for (let dy = 1; dy <= 3; dy++) if (digDanger(at, feet.x, feet.y - dy, feet.z)) return false;
    }
    // (r4) not down through a hot floor, nor onto one that was seen under it: the hole ends on it
    for (let dy = 1; dy <= 4; dy++) { const pos = feet.offset(0, -dy, 0); if ((dy === 1 || known(pos)) && HOT_FLOOR.test(bot.blockAt(pos, false)?.name ?? '')) return false; }
    // (r4) on honest sight what is under the ground is not known before it is dug: a block that was never seen rules nothing out, and burrow finds
    // out as it goes down. Lava near enough to be heard is known. The block it stands on is seen
    const seen = known;
    for (let dy = 1; dy <= 3; dy++) { const pos = feet.offset(0, -dy, 0); if (seen(pos) && !quickGround(bot, bot.blockAt(pos))) return false; }
    for (let dy = 4; dy <= 5; dy++) { const pos = feet.offset(0, -dy, 0); if (seen(pos) && !solid(bot, pos)) return false; }
    for (let dy = 1; dy <= 3; dy++) for (const side of SIDES) {
        const pos = feet.offset(0, -dy, 0).plus(side);
        if (!seen(pos)) continue;
        const block = bot.blockAt(pos, false);
        if (!block || block.boundingBox !== 'block') return false;
    }
    return !waterNear(bot, feet);
}

/** (r4) Water that would run into a hole here: level with the feet or the head, three blocks round. Only in the Overworld, as above. */
function waterNear(bot, feet) {
    if (!inOverworld(bot)) return false;
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) for (const dy of [0, 1])
        if (skills.isWaterBlock(bot.blockAt(feet.offset(dx, dy, dz), false))) return true;
    return false;
}

/** Digs a block, but lets go of it when the head comes under water: a dig takes five times as long there. False then. */
async function digDry(bot, block) {
    let under = headUnder(bot);
    if (under) return false;
    const watch = setInterval(() => { if (headUnder(bot)) { under = true; bot.stopDigging?.(); } }, 50);
    try { await bot.dig(block, true); } catch (err) { if (!under) throw err; } finally { clearInterval(watch); }
    return !under;
}

/**
 * Digs three straight down and puts one block over the head, where canBurrow says it may. Returns whether closed in.
 * `within`: how near somebody who strikes has to be for the shield to come before the next block. A hunt has stood behind it
 * already when it digs: one that is angry further off and does not come took 5 s of the 8 that the hole may take.
 */
export async function burrow(bot, { within = 5 } = {}) {
    const feet = bot.entity.position.offset(0, 0.01, 0).floored();
    bot.pathfinder?.setGoal?.(null);
    bot.clearControlStates?.();
    for (let dy = 1; dy <= 3 && !bot.interrupt_code; dy++) {
        const block = bot.blockAt(feet.offset(0, -dy, 0));
        if (!block || block.boundingBox !== 'block') continue;
        // (r4) not a block with somebody at it and the shield down
        const held = await holdOff(bot, { within });
        if (held === 'closed') return true;
        if (held === 'time') return false;
        await blastFirst(bot, () => bot.interrupt_code);
        try {
            const tool = bot.pathfinder?.bestHarvestTool?.(block);
            if (tool && bot.heldItem?.type !== tool.type) await bot.equip(tool, 'hand');
            if (!await digDry(bot, block)) { await airAgain(bot); return false; }
        } catch (err) { return false; }
        for (let i = 0; i < 20 && bot.entity.position.y > feet.y - dy + 0.1; i++) await wait(50);
        // (r4) what it has come down onto is seen now: on a hot floor no lid is put over it. It crouches, steps off where it can, and this was no hole
        if (hotFloor(bot)) { await offHotFloor(bot); return false; }
    }
    if (headUnder(bot)) { await airAgain(bot); return false; } // it ran in: no lid over that
    if (bot.entity.position.y > feet.y - 2.9) return false;
    await closeUp(bot, [feet.offset(0, -1, 0)]); // the first block dug, over the head now: the ground beside holds it
    return isClosed(bot);
}

// ---- who can get at the bot ----
// (r4) "Near" says little: a crowd behind a wall is no danger, and one mob in the bot's own cell is. In run 3 the alarm
// stopped the bot's fights from a closed cell because a group was near, so it turned the modes off, and then died of a
// mob that was shut in with it, in a cell that was closed.

const SHOOTERS = new Set(['skeleton', 'stray', 'bogged', 'pillager', 'blaze', 'ghast', 'witch', 'illusioner', 'breeze', 'shulker', 'wither']);
const ARM = 0.83; // how far a mob's blow reaches out from its own box, on the level (the game's own number)
const FLOOD = 1500; // cells looked at from the bot outward: about ten blocks every way in the open
const ROOM = 40; // a space of fewer cells than this with no way out is a cell of the bot's, and not a cave
const NO_BODY = /^(area_effect_cloud|item|arrow|experience_orb)$/;

const shoots = (mob) => SHOOTERS.has(mob.name) || (/crossbow|trident/.test(mob.heldItem?.name ?? '') && /piglin|drowned/.test(mob.name));
/** How big a mob is: young ones are half, and slimes and magma cubes as big as they say. */
function sizeOf(mob) {
    const size = mob.metadata?.[16];
    if (/^(slime|magma_cube)$/.test(mob.name) && typeof size === 'number') return { height: 0.52 * size, width: 0.52 * size };
    const half = size === true ? 0.5 : 1;
    return { height: (mob.height ?? 1.8) * half, width: (mob.width ?? 0.6) * half };
}

/** A block that a body can not pass. A door, gate or trapdoor that stands open is none. */
function barrier(bot, x, y, z) {
    const block = bot.blockAt(new Vec3(x, y, z));
    if (!block || block.boundingBox !== 'block') return false;
    if (/_door$|_gate$|trapdoor$/.test(block.name)) { try { return !block.getProperties().open; } catch (err) { return true; } }
    return true;
}

/**
 * Which of the hostile mobs within `range` can get at the bot as things stand:
 *   reach   the ones that can get in to it or right beside it: on ways as high as they are, not through walls. An enderman gets
 *           wherever there is room for it, by teleport
 *   shoot   the others that can hurt it as it stands: that shoot and have a line to it, through a slit too, or can come to a
 *           corner outside from where a blow goes through the gap
 *   inside  the ones in `reach` when the bot is in a closed cell: shut in with it
 *   closed  the bot is in a small space that nothing of its own height gets into or out of
 *   at_arm  the ones whose blows reach it now, the nearest first
 * It is worked out from the bot outward, so in a closed cell, where it is asked most, it costs next to nothing.
 */
export function threats(bot, range = 16) {
    const me = bot.entity.position;
    const mobs = Object.values(bot.entities ?? {}).filter(e => e !== bot.entity && e.position && e.isValid !== false && mc.isHostile(e)
        && !(typeof e.metadata?.[9] === 'number' && e.metadata[9] <= 0) && e.position.distanceTo(me) <= (e.name === 'ghast' ? 48 : range));
    if (!mobs.length) return { reach: [], shoot: [], inside: [], at_arm: [], closed: false };
    const known = new Map();
    const walled = (x, y, z) => {
        const key = `${x},${y},${z}`;
        if (!known.has(key)) known.set(key, barrier(bot, x, y, z));
        return known.get(key);
    };
    const fits = (x, y, z, tall) => { for (let dy = 0; dy < tall; dy++) if (walled(x, y + dy, z)) return false; return true; };
    /** From these cells on through every cell a body so tall passes: the cells, and whether there was no more to find. */
    const flood = (starts, tall, limit, found) => {
        const seen = new Set(starts.map(String)), queue = [...starts];
        for (let i = 0; i < queue.length; i++) {
            if (queue.length > limit) return { seen, ended: false };
            const [x, y, z] = queue[i];
            if (i % 100 === 99 && found?.(seen)) return { seen, ended: true };
            for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]) {
                const next = [x + dx, y + dy, z + dz], key = String(next);
                if (seen.has(key) || !fits(...next, tall)) continue;
                seen.add(key); queue.push(next);
            }
        }
        return { seen, ended: true };
    };
    const line = (from) => [1.5, 0.9, 0.3].some(up => clearWay(walled, from, me.offset(0, up, 0)));
    const feet = me.offset(0, 0.01, 0).floored();
    const reach = [], poke = [];
    const by_size = new Map();
    for (const mob of mobs) {
        const { height, width } = sizeOf(mob), tall = Math.max(1, Math.ceil(height - 0.05));
        const key = `${tall},${Math.round(width * 10)}`;
        if (!by_size.has(key)) by_size.set(key, { tall, height, width, mobs: [] });
        by_size.get(key).mobs.push(mob);
    }
    for (const { tall, height, width, mobs: these } of by_size.values()) {
        // where such a mob would stand to strike the bot: as near as its cell lets it, with its eyes on the bot
        const most = width / 2 + ARM + 0.3, side = Math.min(0.5, width / 2);
        const starts = [], beside = [];
        for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = -tall; dy <= 2; dy++) {
            const [x, y, z] = [feet.x + dx, feet.y + dy, feet.z + dz];
            const px = Math.min(x + 1 - side, Math.max(x + side, me.x)), pz = Math.min(z + 1 - side, Math.max(z + side, me.z));
            if (Math.abs(px - me.x) > most || Math.abs(pz - me.z) > most || y >= me.y + 1.8 || y + height <= me.y || !fits(x, y, z, tall)) continue;
            if (line(new Vec3(px, y + height * 0.85, pz))) (Math.abs(dx) + Math.abs(dz) <= 1 ? beside : starts).push([x, y, z]);
        }
        const cellsOf = (mob) => {
            const p = mob.position, w = width / 2 - 0.05, y = Math.floor(p.y + 0.01);
            return [[0, 0], [w, w], [w, -w], [-w, w], [-w, -w]].map(([dx, dz]) => String([Math.floor(p.x + dx), y, Math.floor(p.z + dz)]));
        };
        // first who gets in, then who only gets to a gap
        let left = new Set(these);
        for (const [from, list] of [[beside, reach], [starts, poke]]) {
            if (!from.length || !left.size) continue;
            const there = (seen) => { for (const mob of left) if (mob.name === 'enderman' || mob.name === 'vex' || cellsOf(mob).some(cell => seen.has(cell))) { left.delete(mob); list.push(mob); } return !left.size; };
            const { seen, ended } = flood(from, tall, FLOOD, there);
            // out of what was looked at, in the open: taken to have a way
            if (!there(seen) && !ended) { list.push(...left); left = new Set(); }
        }
    }
    const nearest = (a, b) => a.position.distanceTo(me) - b.position.distanceTo(me);
    const shoot = mobs.filter(mob => poke.includes(mob) || (shoots(mob) && line(mob.position.offset(0, sizeOf(mob).height * 0.85, 0)))).sort(nearest);
    reach.sort(nearest);
    const closed = flood([[feet.x, feet.y, feet.z]], 2, ROOM).ended;
    const at_arm = [...new Set([...reach, ...poke])].sort(nearest).filter(mob => {
        const { height, width } = sizeOf(mob), p = mob.position, most = width / 2 + ARM + 0.45;
        // and with nothing between: a player hits nobody through a wall either
        return Math.abs(p.x - me.x) < most && Math.abs(p.z - me.z) < most && p.y < me.y + 2 && p.y + height > me.y - 0.2
            && !!inSight(bot, mob);
    });
    return { reach, shoot, inside: closed ? reach : [], at_arm, closed };
}

const HIT = 3; // blocks from the eyes to a mob's box: as far as a player hits

/** A point of a mob's box that the bot sees from its eyes and that a blow reaches, or null. */
export function inSight(bot, mob) {
    const eye = bot.entity.position.offset(0, 1.62, 0), { height, width } = sizeOf(mob), p = mob.position, w = width / 2 - 0.02;
    const near = (from, low, high) => Math.max(low, Math.min(high, from));
    // the nearest point of the box, then up its middle
    const points = [new Vec3(near(eye.x, p.x - w, p.x + w), near(eye.y, p.y + 0.02, p.y + height - 0.02), near(eye.z, p.z - w, p.z + w)),
        ...[0.85, 0.5, 0.15].map(up => p.offset(0, height * up, 0))];
    return points.find(at => at.distanceTo(eye) <= HIT && clearWay((x, y, z) => barrier(bot, x, y, z), eye, at, true)) ?? null;
}

/** Whether nothing walled is on the line. to_the_end: nor a corner between two walls on its last piece, where a mob stands close behind it. */
function clearWay(walled, from, to, to_the_end = false) {
    const way = to.minus(from), steps = Math.ceil(way.norm() / 0.2);
    let last = null;
    for (let i = 0; i < steps + (to_the_end ? 1 : 0); i++) {
        const at = [from.x + way.x * i / steps, from.y + way.y * i / steps, from.z + way.z * i / steps].map(Math.floor);
        if (i < steps && walled(...at)) return false;
        // over the corner between two walls that touch there is no way
        if (last && last[0] !== at[0] && last[2] !== at[2] && walled(at[0], at[1], last[2]) && walled(last[0], at[1], at[2])) return false;
        last = at;
    }
    return true;
}

// ---- the last resort ----

const died = new WeakMap(), bot_deaths = new WeakMap(); // how often it died, and how often it had when it last broke off
const deathsOf = (bot) => died.get(bot) ?? 0;
const losses = new WeakMap(); // bot -> [{at, loss}]: kept here, where a program of the model does not reach it

/** Keeps what the bot loses in health, for lastResortReason. Called once for a bot. */
export function watchLosses(bot) {
    if (losses.has(bot) || !bot.on) return;
    const list = [];
    losses.set(bot, list);
    let health = bot.health;
    bot.on('health', () => {
        if (bot.health < health) list.push({ at: Date.now(), loss: health - bot.health });
        while (list.length && Date.now() - list[0].at > 10000) list.shift();
        health = bot.health;
    });
    bot.on('death', () => { list.length = 0; died.set(bot, deathsOf(bot) + 1); });
}

/** (r4) How often it lost health in the last so many ms, or null where nobody keeps count for this bot (watchLosses). */
export const hitsIn = (bot, ms, now = Date.now()) => losses.has(bot) ? losses.get(bot).filter(hit => now - hit.at < ms).length : null;

/** Health lost in the last so many ms. */
export const lostIn = (bot, ms, now = Date.now()) => (losses.get(bot) ?? []).filter(hit => now - hit.at < ms).reduce((sum, hit) => sum + hit.loss, 0);

const says = (mobs) => { const names = {}; for (const { name } of mobs) names[name] = (names[name] ?? 0) + 1; return Object.entries(names).map(([name, n]) => `${n} ${name}`).join(', '); };

/**
 * Whether the last resort has to take over, and why, or null. It looks at the damage that comes in and not at who
 * asked for what: no mode, pause or program turns it off.
 * @param {object} bot
 * @param {{cared?: boolean, idle_ms?: number, defended?: boolean}} now - cared: what runs sees to the bot's health itself.
 *   idle_ms: for how long nothing has run (0: something runs). defended: self_defense is on.
 */
export function lastResortReason(bot, { cared = false, idle_ms = 0, defended = true } = {}) {
    if (!(bot.health > 0) || ['creative', 'spectator'].includes(bot.game?.gameMode)) return null;
    if (bot.falling_to_water || bot.breaking_off || bot.escaping || bot.in_duel || bot.towering || bot.shielding_creeper || (bot.surfacing && Date.now() - bot.surfacing < 6000)) return null;
    if (afloat(bot)) return null; // up and out first: a cell in the water drowns it
    const lost = lostIn(bot, 3000), hurt = lostIn(bot, 2000) > 0;
    const idle = idle_ms > 0;
    // (r4) for a command that sees to its health itself 4 is one blow left, but not an enderman's: it strikes for 6 through an iron
    // chestplate, and a hunt went from 8 to 3 with nobody answering
    const heavy = cared && !inEnd(bot) && Object.values(bot.entities ?? {}).some(e => e.name === 'enderman' && e.isValid !== false && mc.isHostile(e) && e.position.distanceTo(bot.entity.position) < 4);
    const low = hurt && bot.health <= (cared && !heavy ? LAST_RESORT_CARED : LAST_RESORT_HEALTH);
    // at this pace it is dead in under five seconds, and closing in takes one or two of them, more with a crowd in the gap
    const falling = hurt && !cared && bot.health <= 1.6 * lost;
    const slow = idle && hurt && (bot.health <= IDLE_HEALTH || bot.health - 2 * lost <= 2);
    // (r4) arrows go on coming while the walls go up: against archers it begins sooner, when there is something to build with
    const shot = hurt && !cared && bot.health <= BREAK_OFF_HEALTH && inOverworld(bot) && canClose(bot);
    if (!idle && !low && !falling && !shot) return null;
    const { reach, shoot, inside } = threats(bot);
    const inLava = !!bot.entity.isInLava;
    if (!reach.length && !shoot.length && !inLava && !dragonOver(bot)) return null; // a fall, hunger: nothing to get away from
    const who = says([...new Set([...reach, ...shoot])]) || (inLava ? 'lava' : 'the dragon');
    if (low) return `health ${Math.round(bot.health)} and still losing it to ${who}`;
    if (falling) return `${Math.round(lost)} health lost in 3 s to ${who}, ${Math.round(bot.health)} left`;
    if (shot && shoot.some(shoots)) return `health ${Math.round(bot.health)} and shot at by ${says(shoot.filter(shoots))}`;
    if (idle_ms < 400) return null; // between two commands of one answer
    if (inside.length) return `${says(inside)} shut in with you while nothing runs`;
    if (slow) return `hurt by ${who} while nothing runs`;
    const close = reach.filter(mob => mob.position.distanceTo(bot.entity.position) < 8);
    if (close.length >= 3 && (!defended || bot.health <= 14)) return `${says(close)} coming while nothing runs`;
    return null;
}

const dragonOver = (bot) => Object.values(bot.entities ?? {}).some(e => e.name === 'ender_dragon' && e.position.distanceTo(bot.entity.position) < 96) && !isClosed(bot);

const cellFree = (bot, pos) => !Object.values(bot.entities ?? {}).some(e => {
    if (e === bot.entity || !e.position || e.isValid === false || NO_BODY.test(e.name ?? '')) return false;
    const { height, width } = sizeOf(e), w = width / 2 + 0.5;
    return Math.abs(e.position.x - pos.x - 0.5) < w && Math.abs(e.position.z - pos.z - 0.5) < w && e.position.y < pos.y + 1 && e.position.y + height > pos.y;
});

/** One block into one place, waiting for the server for a quarter second and not for the five that a refusal takes. */
async function plug(bot, pos) {
    const item = blocksToClose(bot)[0];
    if (!item) return false;
    const click = faceFor(bot, pos);
    if (!click) return false;
    try {
        if (bot.heldItem?.type !== item.type) await bot.equip(item, 'hand');
        await Promise.race([place(bot, click).catch(() => {}), wait(250)]);
    } catch (err) { /* no hand free, or the block is gone */ }
    return solid(bot, pos);
}

const inOverworld = (bot) => String(bot.game?.dimension).includes('overworld');
/** (r4) In the overworld: the mobs that have a line to the bot and shoot, when nobody stands at arm's length. */
const archersOnly = (bot, { at_arm, shoot, reach = [] } = threats(bot)) => inOverworld(bot) && !at_arm.some(mob => !throwsFromBelow(bot, mob)) ? [...new Set([...shoot, ...at_arm, ...reach.filter(mob => throwsFromBelow(bot, mob))])].filter(shoots) : [];

/** The places to fill to close the bot in where it stands, the ones that keep most out first: feet, heads, roof. */
function wallPlan(bot, mobs = []) {
    const feet = bot.entity.position.offset(0, 0.01, 0).floored();
    const toward = (side) => Math.max(0, ...mobs.map(mob => { const d = mob.position.minus(bot.entity.position); return (d.x * side.x + d.z * side.z) / (d.norm() ** 2 + 0.5); }));
    const sides = [...SIDES].sort((a, b) => toward(b) - toward(a));
    const plan = [];
    if (!solid(bot, feet.offset(0, -1, 0))) plan.push(feet.offset(0, -1, 0));
    for (const dy of [0, 1]) for (const side of sides) {
        const pos = feet.plus(side).offset(0, dy, 0);
        if (solid(bot, pos)) continue;
        // over a drop there is nothing to put it against: one under it first, against the block the bot stands on
        if (dy === 0 && ![new Vec3(0, -1, 0), ...SIDES].some(offset => solid(bot, pos.plus(offset)))) plan.push(pos.offset(0, -1, 0));
        plan.push(pos);
    }
    const top = feet.offset(0, 2, 0);
    if (!solid(bot, top)) {
        if (![...SIDES, new Vec3(0, 1, 0)].some(offset => solid(bot, top.plus(offset)))) plan.push(top.plus(sides[3]));
        plan.push(top);
    }
    return plan;
}

const GAPS = 3; // so many places open, of the nine round a body, and it still is a cell with a gap in it

/** Whether the bot is in a cell with a gap or two left open, and somebody is there to use them. */
export function gapOpen(bot) {
    const open = openings(bot).length;
    if (!open || open > GAPS || !blocksToClose(bot).length || !bot.entity.onGround) return false;
    const { reach, shoot } = threats(bot);
    return reach.length + shoot.length > 0;
}

/**
 * With a mob in the gap no block goes there, and hits alone do not drive a crowd out of it before it has killed the bot. A
 * raised shield takes every blow from in front and pushes the one who struck back: it is held toward the gap until that is
 * free, or until one of them has struck: its next blow is a second off, time to hit back. Not with somebody at its back.
 */
async function behindShield(bot, mobs, plan, stopped, cooled, max_ms = 1200) {
    if (!/shield/.test(bot.inventory.slots?.[45]?.name ?? '') || !bot.activateItem) return;
    const me = bot.entity.position;
    const facing = mobs.map(mob => mob.position.minus(me)).map(d => { const n = Math.hypot(d.x, d.z) || 1; return [d.x / n, d.z / n]; });
    const x = facing.reduce((sum, f) => sum + f[0], 0), z = facing.reduce((sum, f) => sum + f[1], 0), n = Math.hypot(x, z);
    if (n < 0.1 || facing.some(f => (f[0] * x + f[1] * z) / n < 0.2)) return;
    const start = Date.now(), ids = new Set(mobs.map(mob => mob.id));
    let struck = false;
    const swing = (mob) => { if (ids.has(mob?.id)) struck = true; };
    bot.on?.('entitySwingArm', swing);
    try {
        await Promise.race([bot.look(Math.atan2(-x, -z), 0, true), wait(100)]);
        bot.activateItem(true);
        while (Date.now() - start < max_ms && !stopped() && !(struck && cooled()) && !plan.some(pos => !solid(bot, pos) && cellFree(bot, pos))) await wait(50);
    } finally { bot.removeListener?.('entitySwingArm', swing); bot.deactivateItem(); }
}

/**
 * While a creeper's fuse burns beside a bot with a shield, the shield reflex (reflexes.js) needs its hands and its eyes: it
 * takes the whole blast. Building or hitting in that second and a half turned it away, and the blast killed. Waits for the end of it.
 * (r4) In the overworld for a creeper right beside it too, lit or not: one that fell down the shaft needs a quarter second.
 */
async function blastFirst(bot, stopped) {
    const fuse = () => /shield/.test(bot.inventory.slots?.[45]?.name ?? '') && Object.values(bot.entities ?? {}).some(e => e.name === 'creeper'
        && e.isValid !== false && e.position.distanceTo(bot.entity.position) < ((e.metadata?.[16] ?? -1) > 0 ? 7 : inOverworld(bot) ? 2.5 : 0));
    for (let i = 0; i < 60 && fuse() && !stopped() && bot.health > 0; i++) await wait(50);
}

const swingMs = (item) => /sword/.test(item?.name ?? '') ? 650 : /pickaxe/.test(item?.name ?? '') ? 850 : /axe/.test(item?.name ?? '') ? 1150 : 300;

/**
 * Closes the bot in where it stands with whatever block it carries, and hits what is in the way of a wall or shut in with
 * it: the server puts no block where a mob stands. Ends when nothing reaches the bot and nothing is open.
 * @returns {Promise<boolean>} whether it is closed in with nothing in there.
 */
export async function wallIn(bot, { stopped = () => bot.interrupt_code, max_ms = 8000 } = {}) {
    const start = Date.now();
    if (afloat(bot)) return false;
    let swung = 0;
    const strike = async (mobs) => {
        const weapon = skills.bestWeapon(bot);
        if (!mobs.length || Date.now() - swung < swingMs(weapon ?? bot.heldItem)) return false;
        const mob = mobs[0];
        if (weapon && bot.heldItem?.type !== weapon.type) await bot.equip(weapon, 'hand');
        const at = inSight(bot, mob);
        if (!at) return false;
        await Promise.race([bot.lookAt(at, true), wait(100)]);
        bot.attack(mob);
        swung = Date.now();
        return true;
    };
    while (Date.now() - start < max_ms && !stopped() && bot.health > 0) {
        await blastFirst(bot, stopped);
        const about = threats(bot), { reach, at_arm } = about, archers = archersOnly(bot, about);
        const plan = wallPlan(bot, archers.length ? archers : reach);
        if (!plan.length && !at_arm.length) return true;
        // the side the arrows come from first, feet and head: that alone stops them
        if (archers.length) {
            const me = bot.entity.position, d = archers[0].position.minus(me), n = Math.hypot(d.x, d.z) || 1;
            const between = (pos) => pos.y < me.y + 1.9 && ((pos.x + 0.5 - me.x) * d.x + (pos.z + 0.5 - me.z) * d.z) / n > 0.6;
            plan.sort((a, b) => between(b) - between(a));
        }
        let put = 0;
        for (const pos of plan) {
            if (stopped() || Date.now() - start > max_ms) break;
            await blastFirst(bot, stopped);
            if (solid(bot, pos) || !cellFree(bot, pos)) continue;
            if (await plug(bot, pos)) put++;
        }
        await blastFirst(bot, stopped);
        // a wall first, since each one takes the blows of a side away; then whoever stands in the way of the next
        const arm = threats(bot).at_arm;
        try { await strike(arm); } catch (err) { /* it died, or the hand was busy */ }
        if (!put && arm.length && !stopped()) await behindShield(bot, arm, plan, stopped, () => Date.now() - swung >= swingMs(skills.bestWeapon(bot) ?? bot.heldItem));
        if (!put) {
            if (!blocksToClose(bot).length && plan.length) return false; // nothing to build with: the caller fights or runs
            await wait(50);
        }
    }
    return !wallPlan(bot).length && !threats(bot).at_arm.length;
}

/**
 * The last resort: closed in with any block, or down into the ground, or away; what is shut in with the bot is killed;
 * then it eats and heals. It begins while what ran before is still ending, since a program can take seconds for that, and
 * then only builds and hits: digging and walking are cut off by the stop until `ready` says that the bot is its own.
 * @param {object} bot
 * @param {{why: string, ready?: () => boolean, stopped?: () => boolean, heal_to?: number, max_ms?: number}} options
 */
export async function lastResort(bot, { why, ready = () => true, stopped = () => bot.interrupt_code, heal_to = 14, max_ms = 25000 } = {}) {
    const start = Date.now();
    bot.breaking_off = true;
    bot_deaths.set(bot, deathsOf(bot));
    try {
        bot.pathfinder?.setGoal(null);
        bot.clearControlStates?.();
        const own = async () => { for (let i = 0; i < 200 && !ready() && !stopped(); i++) await wait(50); };
        if (bot.entity.isInLava) { await own(); await skills.escapeLava(bot); }
        for (let i = 0; i < 40 && (bot.escaping || inCloud(bot)) && !stopped(); i++) await wait(50);
        await landed(bot);
        if (hotFloor(bot)) await offHotFloor(bot); // (r4) before any wall or hole: off the floor that burns
        let closed = false, how = '';
        while (Date.now() - start < max_ms && !stopped() && bot.health > 0 && deathsOf(bot) === bot_deaths.get(bot)) {
            // with somebody in the gap no wall goes there, and behind the shield a blow in three seconds still gets through:
            // where the ground is soft it goes down after a second. Two blocks down nobody at the rim reaches it
            // (r4) with only archers about no gap is taken, and nine blocks take longer than a second: cut off then, it dug itself
            // down through stone in their sight, one block short of a cell
            // (r4) an enderman strikes for 6 through an iron chestplate, and nine blocks take longer than its next blow: the shield first
            closed = await holdOff(bot, { stopped, only: /^enderman$/, max_ms: Math.max(0, max_ms - (Date.now() - start)) }) === 'closed'
                || await wallIn(bot, { stopped, max_ms: canBurrow(bot) && !archersOnly(bot).length ? 1200 : 5000 });
            if (!closed) {
                if (afloat(bot)) { how = 'in the water, where it swims'; bot.setControlState('jump', true); break; }
                await own();
                if (stopped()) break;
                const { at_arm, reach, shoot } = threats(bot);
                if (canBurrow(bot)) closed = await burrow(bot, { within: 12 }).catch(() => false);
                how = closed ? '' : stillOpen(bot);
                const bare = !blocksToClose(bot).length;
                // one mob is fought, with a weapon; more are run from, unless there is a drop beside it
                if (!closed && bare && (reach.length || shoot.length) && !(at_arm.length === 1 && reach.length === 1 && skills.hasMeleeWeapon(bot)) && !highUp(bot)) {
                    await skills.avoidEnemies(bot, 20, 10);
                    how += ', ran from them';
                    break;
                }
                if (!closed) { if (!reach.length && !shoot.length) break; continue; }
            }
            if (bot.health >= heal_to) break;
            await own();
            if (stopped()) break;
            const apple = bot.health <= 8 ? healingItem(bot) : null;
            if (apple) { try { await skills.consume(bot, apple.name); } catch (err) { /* next round */ } }
            else if (bot.food < 18) { if (!await skills.eatToHeal(bot) || bot.food < 18) break; }
            else await wait(400);
        }
        return done(bot, closed, why, true, closed ? '' : how);
    } finally {
        bot.breaking_off = false;
    }
}

/**
 * (r4) Out from under sand or gravel that has come down on the head: by the keys, into the nearest place beside the bot that has room for a body
 * and nothing over it that falls. No path is looked for. With the body in the sand there is no way that breaks nothing, and the way that digs
 * dug the column from below, one block for each that came down: a bot stood there and suffocated. Only in the Overworld.
 * @returns {Promise<boolean>} whether it stands in such a place now. False also when there is none: then it is as it was.
 */
export async function stepFromUnder(bot, ms = 1500) {
    if (!String(bot.game?.dimension).includes('overworld')) return false;
    const feet = bot.entity.position.offset(0, 0.01, 0).floored(), me = bot.entity.position;
    const falls = (pos) => /(^|_)sand$|gravel|concrete_powder/.test(bot.blockAt(pos, false)?.name ?? '') && bot.blockAt(pos, false).name !== 'soul_sand';
    const open = (pos) => { const block = bot.blockAt(pos, false); return !!block && block.boundingBox === 'empty' && !/lava|fire|water/.test(block.name); };
    const off = (cell) => Math.hypot(cell.x + 0.5 - me.x, cell.z + 0.5 - me.z);
    const to = SIDES.map(side => feet.plus(side)).filter(cell => open(cell) && open(cell.offset(0, 1, 0)) && solid(bot, cell.offset(0, -1, 0)) && !falls(cell.offset(0, 2, 0)))
        .sort((a, b) => off(a) - off(b))[0];
    if (!to) return false;
    bot.pathfinder?.setGoal?.(null);
    bot.clearControlStates?.();
    await Promise.race([Promise.resolve(bot.lookAt(to.offset(0.5, 1.6, 0.5), true)).catch(() => {}), wait(150)]);
    bot.setControlState('forward', true);
    try { for (const end = Date.now() + ms; Date.now() < end && bot.health > 0 && off(to) > 0.25;) await wait(50); } finally { bot.setControlState('forward', false); }
    return off(to) <= 0.6;
}

// ---- a hot floor ----

const HOT_FLOOR = /^(magma_block|campfire|soul_campfire)$/;
/** (r4) The hot block the bot stands on: magma or a campfire. Null on any other floor, and in the End, where nothing of this is changed. */
export function hotFloor(bot) {
    if (inEnd(bot) || !bot.entity?.position) return null;
    const under = bot.blockAt(bot.entity.position.offset(0, -0.3, 0), false);
    return under && HOT_FLOOR.test(under.name) ? under : null;
}

/**
 * (r4) Off a hot floor before anything else is done there: it sneaks at once, which stops what magma does, and steps by the keys onto the nearest
 * floor beside it that is not hot. No cell is built, no hole dug and nothing waited for on such a floor: one closed itself in on magma at 7
 * health and was dead six seconds later. Returns whether it stands on a floor that is not hot. Where there is none beside it it stays
 * crouched, and the watch of closed.js (watchMagma) keeps it so.
 */
export async function offHotFloor(bot, ms = 1500) {
    if (!hotFloor(bot)) return true;
    bot.setControlState?.('sneak', true);
    const feet = bot.entity.position.offset(0, 0.01, 0).floored(), me = bot.entity.position;
    const open = (pos) => { const block = bot.blockAt(pos, false); return !!block && block.boundingBox === 'empty' && !/lava|fire|water/.test(block.name); };
    const off = (cell) => Math.hypot(cell.x + 0.5 - me.x, cell.z + 0.5 - me.z);
    const to = [...SIDES, new Vec3(1, 0, 1), new Vec3(1, 0, -1), new Vec3(-1, 0, 1), new Vec3(-1, 0, -1)].map(side => feet.plus(side))
        .filter(cell => open(cell) && open(cell.offset(0, 1, 0)) && solid(bot, cell.offset(0, -1, 0)) && !HOT_FLOOR.test(bot.blockAt(cell.offset(0, -1, 0), false).name))
        .sort((a, b) => off(a) - off(b))[0];
    if (!to) return false;
    bot.pathfinder?.setGoal?.(null);
    await Promise.race([Promise.resolve(bot.lookAt?.(to.offset(0.5, 1.6, 0.5), true)).catch(() => {}), wait(150)]);
    bot.setControlState?.('forward', true);
    try { for (const end = Date.now() + ms; Date.now() < end && bot.health > 0 && hotFloor(bot);) await wait(50); } finally { bot.setControlState?.('forward', false); }
    for (let i = 0; i < 6 && off(to) > 0.3 && !hotFloor(bot) && bot.health > 0; i++) await wait(50); // onto the middle of it, still crouched
    if (!hotFloor(bot)) bot.setControlState?.('sneak', false);
    return !hotFloor(bot);
}

// ---- breaking off ----

/** True while there is harm about that closing in helps against: a hostile mob near, a dragon, a cloud, or a hit just now. */
export function harmAbout(bot, range = 16) {
    if (Date.now() - (bot.lastDamageTime ?? 0) < 4000) return true;
    return mobAbout(bot, range);
}

/** (r4) The half of harmAbout that is somebody: a hostile mob near, or a dragon. Not a hit alone, which may be a fall or a fire. */
export function mobAbout(bot, range = 16) {
    const me = bot.entity.position;
    return Object.values(bot.entities).some(e => e !== bot.entity && e.isValid !== false && e.position.distanceTo(me) < (e.name === 'ender_dragon' ? 96 : range)
        && (e.name === 'ender_dragon' || e.type === 'hostile' || /witch|zombie|skeleton|creeper|spider|blaze|ghast|magma_cube|piglin|hoglin|enderman|phantom|pillager|vindicator|drowned|husk|stray|bogged|slime|wither/.test(e.name ?? '')));
}

/** A drop of more than four blocks beside the bot: a place it must not be walked off. */
export function highUp(bot) {
    const feet = bot.entity.position.offset(0, 0.01, 0).floored();
    return SIDES.some(side => {
        const beside = feet.plus(side);
        if (solid(bot, beside)) return false;
        for (let dy = 1; dy <= 5; dy++) if (solid(bot, beside.offset(0, -dy, 0))) return false;
        return true;
    });
}

/**
 * The most closed-in place to stand beside the feet, at their level or up to three down: feet and head free, a floor, and walls on
 * at least three of the four sides. A bot on top of a wall is beside a hole it can drop into, and its walls are there
 * already, where nothing could be built on the side over the drop. Null when there is none better than where it is.
 */
export function nookNear(bot) {
    const feet = bot.entity.position.offset(0, 0.01, 0).floored();
    const walls = (pos) => SIDES.filter(side => solid(bot, pos.plus(side)) && solid(bot, pos.plus(side).offset(0, 1, 0))).length;
    let best = null, best_score = walls(feet) + 0.5;
    // only the four cells beside the feet, at their level or as far as three down: a step or a drop, never a walk over a gap
    for (const side of SIDES) for (let dy = 0; dy >= -3; dy--) {
        const pos = feet.plus(side).offset(0, dy, 0);
        if (dy < 0 && solid(bot, pos.offset(0, 1, 0))) break; // the way down is shut
        if (solid(bot, pos) || solid(bot, pos.offset(0, 1, 0)) || !solid(bot, pos.offset(0, -1, 0))) continue;
        if (/lava|fire/.test(bot.blockAt(pos)?.name ?? '')) continue;
        const score = walls(pos) + dy * 0.1;
        if (walls(pos) >= 3 && score > best_score) { best = pos; best_score = score; }
    }
    return best;
}

/** Into a nook: by the keys to over it, and down. A walk of the pathfinder takes longer to plan than the dragon gives. */
async function intoNook(bot, nook) {
    for (let i = 0; i < 30 && !bot.interrupt_code; i++) {
        const p = bot.entity.position;
        if (Math.hypot(p.x - nook.x - 0.5, p.z - nook.z - 0.5) < 0.25) break;
        await bot.look(Math.atan2(p.x - nook.x - 0.5, p.z - nook.z - 0.5), 0, true);
        bot.setControlState('forward', true);
        await wait(50);
    }
    bot.setControlState('forward', false);
    for (let i = 0; i < 30 && bot.entity.position.y > nook.y + 0.1; i++) await wait(50);
}

const healingItem = (bot) => bot.inventory.items().find(item => item.name === 'golden_apple' || item.name === 'enchanted_golden_apple');

/**
 * Breaks off whatever the bot was doing and closes it in where it stands, then eats until it is whole again or the time
 * is over. Nothing here walks the bot anywhere: out of a cloud and out of lava is the reflexes' part, and this waits for
 * them. With no blocks to close in with it only eats.
 * @param {object} bot
 * @param {{why?: string, heal_to?: number, max_ms?: number, tell?: boolean}} options - why: said in the log.
 * @returns {Promise<{closed: boolean, health: number, text: string}>}
 */
export async function breakOff(bot, { why = 'low health', heal_to = 16, max_ms = 30000, tell = true } = {}) {
    const start = Date.now();
    bot.breaking_off = true;
    bot_deaths.set(bot, deathsOf(bot));
    try {
        bot.pathfinder?.setGoal(null);
        bot.clearControlStates?.();
        // the reflexes first: a cloud or lava is got out of before anything is put round the bot
        for (let i = 0; i < 60 && (bot.escaping || inCloud(bot) || bot.entity.isInLava || !bot.entity.onGround); i++) await wait(50);
        await landed(bot);
        if (!(bot.health > 0)) return done(bot, false, why, tell);
        if (hotFloor(bot)) await offHotFloor(bot); // (r4) before any wall or hole: off the floor that burns
        if (inCloud(bot) || bot.entity.isInLava) return done(bot, false, why, tell, 'still in harm, left it to the reflexes');
        let closed = isClosed(bot), how = '';
        const nook = !closed && highUp(bot) ? nookNear(bot) : null;
        if (nook) {
            await intoNook(bot, nook);
            const p = bot.entity.position;
            if (Math.abs(p.y - nook.y) > 0.6 || Math.hypot(p.x - nook.x - 0.5, p.z - nook.z - 0.5) > 0.8) how = 'did not get into the hole beside it';
        }
        if (!closed) closed = await holdOff(bot, { only: /^enderman$/ }) === 'closed'; // (r4) the shield before any block
        // on solid ground: down and one block over the head, fewer blocks and less time than walls round it
        if (!closed && !nook && canBurrow(bot)) {
            try { closed = await burrow(bot, { within: 12 }); } catch (err) { closed = isClosed(bot); }
            if (!closed && !how) how = 'the burrow did not close';
        }
        if (!closed && blocksToClose(bot).length) {
            // (r4) not skills.digIn: with a weapon in the pack that takes only what is soft, and refuses cobblestone
            try { closed = await wallIn(bot); if (!closed && !how) how = stillOpen(bot); }
            catch (err) { closed = isClosed(bot); if (!closed) how = `${err.message}`; }
        } else if (!closed) how = 'no blocks to close in with';
        // eat: food when the stomach has room, a golden apple when it is bad. On a full stomach health comes back by itself
        while (bot.health < heal_to && Date.now() - start < max_ms && !bot.interrupt_code && deathsOf(bot) === bot_deaths.get(bot)) {
            if (inCloud(bot)) break; // the reflex takes it from here
            if (headUnder(bot)) {
                await airAgain(bot);
                closed = isClosed(bot);
                if (headUnder(bot)) { how = 'under water'; break; } // the mode swims, once this is over
            }
            // open, and something hurting it about: standing still to eat is how it died (zombies, endermen). The flight of
            // self_preservation and self_defense take it from here
            if (!closed && harmAbout(bot)) break;
            const apple = bot.health <= 8 ? healingItem(bot) : null;
            if (apple) { try { await skills.consume(bot, apple.name); } catch (err) { /* next round */ } continue; }
            if (bot.food < 18) {
                if (await skills.eatToHeal(bot) && bot.food >= 18) continue;
                break; // nothing to eat, and nothing comes back on this stomach
            }
            await wait(400);
        }
        return done(bot, closed, why, tell, closed ? '' : how);
    } finally {
        bot.breaking_off = false;
    }
}

/** Why it is not closed in, as far as can be seen: what is open, and whether somebody stands there. */
function stillOpen(bot) {
    const open = openings(bot).map(({ pos }) => pos), taken = open.filter(pos => !cellFree(bot, pos)).length;
    return `${open.length ? `still open at ${open.map(p => `(${p.x}, ${p.y}, ${p.z})`).join(' ')}` : 'somebody is in there with it'}${taken ? `, somebody stands in ${taken} of them` : ''}${blocksToClose(bot).length ? '' : ', no blocks left'}`;
}

/** In a fall the hands are the water bucket's (falls.js): nothing is put or eaten before the bot is down. */
async function landed(bot) {
    for (let i = 0; i < 120 && bot.falling_to_water && bot.health > 0; i++) await wait(50);
}

function done(bot, closed, why, tell, extra = '') {
    // (r4) looked at after a death it told of the health and the pack of the body that came after
    if (!(bot.health > 0) || deathsOf(bot) > (bot_deaths.get(bot) ?? 0)) { const text = `Broke off (${why}), and died of it before it was safe.`; if (tell) skills.log(bot, text); return { closed: false, health: 0, text }; }
    const text = `Broke off (${why}): ${closed ? 'closed in' : 'could not close in'}, health now ${Math.round(bot.health)} of 20${extra ? `, ${extra}` : ''}.`;
    if (tell) skills.log(bot, text);
    return { closed, health: bot.health, text };
}
