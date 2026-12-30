// A long fall that ends in water costs nothing. A bot with a water bucket looks down as it falls, pours the water out
// where it is about to land, and takes it up again. Written after the dragon threw a bot twenty blocks up while it
// shot at the crystals, which was its death.
//
// (r4) A body is 0.6 wide, and what stops it is the highest thing under any part of it: the edge of a pillar its middle
// is already past, or a bar two pixels thick beside its middle. The reflex looked straight down from the middle, poured
// for the ground far below or beside the bar, and the bot died with a full bucket. And a bucket used on bars, a fence, a
// slab or leaves fills that block itself, and a body on top of it never touches the water: the bot steers to the nearest
// full block beside it that it can still get over. With no bucket, or where water dries up, a block put under the feet
// against a wall it falls along ends the fall early. All of it is what a player's own client can do: the keys, 4.5 blocks of
// reach, a look at the face first, one thing used in a tick.
import { Vec3 } from 'vec3';
import { onTick } from '../utils/tick.js';
import { blocksToClose } from './library/escape.js';

/** From how many blocks of fall on it is worth the water: a fall costs its blocks less three. */
const WORTH = 7;
/** How far over the ground the feet may be to pour: the hand reaches 4.5 from the eyes, which are 1.62 up. */
const REACH = 2.8;
/** Blocks a tick. A climb down goes at 0.15, a fall is at this after two blocks. */
const FALLING = -0.45;
const FAR = 80; // no ground looked for further down than this
const HALF = 0.3; // half the width of the body
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/**
 * What stops a body that falls from a place: { top, block, x, y, z, full }, the height it comes to stand at, the block that
 * does it and its cell, and whether water poured on it lies on top of it. Null for a void, lava, still water or a chunk
 * that is not loaded. Running water does not count: it may be gone by the time the bot is there.
 */
export function landing(blockAt, pos) {
    const columns = [];
    for (let x = Math.floor(pos.x - HALF + 0.001); x <= Math.floor(pos.x + HALF - 0.001); x++)
        for (let z = Math.floor(pos.z - HALF + 0.001); z <= Math.floor(pos.z + HALF - 0.001); z++) columns.push([x, z]);
    const middle = ([x, z]) => x === Math.floor(pos.x) && z === Math.floor(pos.z);
    columns.sort((a, b) => middle(b) - middle(a));
    for (let y = Math.floor(pos.y - 0.01); y > pos.y - FAR; y--) {
        let best = null, wet = false;
        for (const [x, z] of columns) {
            const block = blockAt(new Vec3(x, y, z));
            if (!block) { if (middle([x, z])) return null; continue; }
            if (block.name === 'lava' || (block.name === 'water' && !(Number(block.getProperties?.().level) > 0))) { wet = true; continue; }
            if (block.boundingBox !== 'block') continue;
            for (const [x1, , z1, x2, high, z2] of block.shapes ?? [[0, 0, 0, 1, 1, 1]]) {
                if (x + x1 >= pos.x + HALF || x + x2 <= pos.x - HALF || z + z1 >= pos.z + HALF || z + z2 <= pos.z - HALF || y + high > pos.y + 0.01) continue;
                if (!best || y + high > best.top) best = { top: y + high, block, x, y, z };
            }
        }
        if (best) {
            const shapes = best.block.shapes;
            const whole = !shapes || (shapes.length === 1 && shapes[0].every((v, i) => v === (i < 3 ? 0 : 1)));
            let holds = false;
            try { holds = best.block.getProperties?.().waterlogged !== undefined; } catch (err) { /* no properties */ }
            // a bar in the cell over it takes the water as well, and the body beside it is soon on it
            const over = blockAt(new Vec3(best.x, best.y + 1, best.z));
            return { ...best, full: whole && !holds && over?.boundingBox !== 'block' };
        }
        if (wet) return null;
    }
    return null;
}

/** How far a body gets to the side in so many ticks of a fall by the forward key: 0.02 a tick, and 0.91 of the speed kept. */
export function driftIn(ticks) {
    let speed = 0, way = 0;
    for (let i = 0; i < ticks; i++) { speed = speed * 0.91 + 0.02; way += speed; }
    return way;
}

/** Ticks until a body that falls at a speed (blocks a tick, down is less than 0) is so many blocks further down. */
export function ticksDown(blocks, speed) {
    let ticks = 0;
    for (let y = 0; y < blocks && ticks < 200; ticks++) { speed = (speed - 0.08) * 0.98; y -= speed; }
    return ticks;
}

/** The nearest place to land, as landing gives it, where water lies on top of what stops the body, and that it gets over in time. */
export function betterLanding(blockAt, pos, speed) {
    const cells = [];
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) {
        const x = Math.floor(pos.x) + dx, z = Math.floor(pos.z) + dz;
        cells.push({ x, z, off: Math.hypot(Math.max(0, Math.abs(x + 0.5 - pos.x) - 0.2), Math.max(0, Math.abs(z + 0.5 - pos.z) - 0.2)) });
    }
    for (const { x, z, off } of cells.sort((a, b) => a.off - b.off)) {
        const under = landing(blockAt, { x: x + 0.5, y: pos.y, z: z + 0.5 });
        // with two ticks to spare
        if (under?.full && off < driftIn(ticksDown(pos.y - under.top, speed) - 2)) return under;
    }
    return null;
}

/** The nearest column to fall down in that has a wall beside it, for a block to be put against, and that it gets over in so many ticks. */
export function wallBeside(blockAt, pos, ticks) {
    const y = Math.floor(pos.y), wall = (x, z) => [4, 8].every(down => blockAt(new Vec3(x, y - down, z))?.boundingBox === 'block');
    const columns = [];
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
        const x = Math.floor(pos.x) + dx, z = Math.floor(pos.z) + dz;
        const off = Math.hypot(Math.max(0, Math.abs(x + 0.5 - pos.x) - 0.2), Math.max(0, Math.abs(z + 0.5 - pos.z) - 0.2));
        if (off < driftIn(ticks - 2)) columns.push({ x, z, off });
    }
    return columns.sort((a, b) => a.off - b.off).find(({ x, z }) => !wall(x, z) && SIDES.some(([dx, dz]) => wall(x + dx, z + dz))) ?? null;
}

/** The height a body that falls from a place comes to stand at, or null: see landing. */
export const landingUnder = (blockAt, pos) => landing(blockAt, pos)?.top ?? null;

/** Starts the reflex. It runs on every tick, and does nothing on the ground. */
export function watchFalls(bot) {
    let top = null;    // the highest the feet were since they left the ground
    let last = null;   // where the server has the bot: it hears of a tick only after the tick
    let last_at = 0, last_speed = null; // since when, and how fast it was going there
    let poured = null; // { at: the cell with the water in it, ticks } from the pouring until the bucket is full again
    let fetching = false, caught_at = 0, steering = false, better = null, looked = 0;
    const isBucket = (item) => item?.name === 'water_bucket';

    /** An item into the hand now, when it is in the hotbar, else on its way there. True when it is held. */
    const hold = (item) => {
        // whoever else is moving the hands takes it out of them again: put back on every tick
        const slot = item.slot - bot.inventory.hotbarStart;
        if (slot >= 0 && slot < 9) { if (bot.quickBarSlot !== slot) bot.setQuickBarSlot(slot); return true; }
        if (!fetching) { fetching = true; bot.equip(item, 'hand').catch(() => {}).finally(() => { fetching = false; }); }
        return false;
    };
    const inHotbar = (item) => item.slot >= bot.inventory.hotbarStart && item.slot < bot.inventory.hotbarStart + 9;
    /** A block against a face of another in this very tick, and into the bot's own world, so that it stands on it. */
    const put = (item, against, face) => {
        if (!hold(item) || !bot._genericPlace) return false;
        const at = against.plus(face);
        lookAt(bot.entity.position.offset(0, 1.62, 0), at.offset(0.5 - face.x * 0.5, 0.5 - face.y * 0.5, 0.5 - face.z * 0.5));
        bot._genericPlace(bot.blockAt(against), face, { swingArm: 'right', forceLook: 'ignore' }).catch(() => {});
        const state = bot.registry?.blocksByName?.[item.name]?.defaultState;
        if (state) bot.world?.setBlockStateId?.(at, state);
        return true;
    };
    const lookAt = (from, to) => bot.look(Math.hypot(from.x - to.x, from.z - to.z) < 0.01 ? bot.entity.yaw : Math.atan2(from.x - to.x, from.z - to.z),
        -Math.atan2(from.y - to.y, Math.hypot(from.x - to.x, from.z - to.z)), true);
    /**
     * Brings the middle of the body over the block that will stop it, by the keys, as a player does in the air: with the middle
     * beside it the landing in the water did not count in 4 falls of 6 on a server, over it always did. What it
     * drifts on by itself in the ticks that are left is taken off. Gives the way to look.
     */
    const steer = (from, under) => {
        const inside = (at, low) => Math.min(low + 0.7, Math.max(low + 0.3, at));
        const { velocity } = bot.entity, on = (1 - 0.91 ** ticksDown(from.y - under.top, last_speed.y)) / 0.09;
        const dx = inside(from.x, under.x) - from.x - velocity.x * on, dz = inside(from.z, under.z) - from.z - velocity.z * on;
        const go = Math.hypot(dx, dz) > 0.08;
        if (!go && !steering) return bot.entity.yaw;
        if (!steering && bot.setControlState) for (const key of ['back', 'left', 'right', 'sneak', 'jump']) bot.setControlState(key, false);
        steering = true;
        if (bot.pathfinder) bot.pathfinder.holdUntil = performance.now() + 200;
        bot.setControlState?.('forward', go);
        return go ? Math.atan2(-dx, -dz) : bot.entity.yaw;
    };
    const letGo = () => { if (steering) { steering = false; bot.setControlState?.('forward', false); } };
    /** With no water to land in: a block under the feet against a wall beside them, as soon as there is one. */
    const catchFall = (from, ground) => {
        const cost = top - from.y - 3; // what the fall costs when it ends about here
        if (performance.now() - caught_at < 150 || cost >= bot.health - 1 || (ground !== null && top - ground - 3 < Math.min(bot.health - 2, WORTH))) return;
        const block = blocksToClose(bot).find(inHotbar) ?? blocksToClose(bot)[0];
        if (!block) return;
        if (!inHotbar(block)) { hold(block); return; }
        const x = Math.floor(from.x), z = Math.floor(from.z);
        // under where it is one tick from now, or it would be in the way of the block
        for (const y of [Math.floor(from.y + last_speed.y) - 1, Math.floor(from.y + last_speed.y) - 2]) {
            if (from.y + 1.62 - y > 4.4 || bot.blockAt(new Vec3(x, y, z), false)?.boundingBox === 'block') continue;
            const side = SIDES.find(([dx, dz]) => bot.blockAt(new Vec3(x + dx, y, z + dz), false)?.boundingBox === 'block');
            if (side && put(block, new Vec3(x + side[0], y, z + side[1]), new Vec3(-side[0], 0, -side[1]))) { caught_at = performance.now(); return; }
        }
        // none beside it: over to one, while the fall can still be ended alive. Thrown off a pillar it comes down a block out from it
        const end = top - 1 - bot.health;
        if (!better && looked++ % 5 === 0) better = wallBeside((at) => bot.blockAt(at, false), from, ticksDown(from.y - end, last_speed.y));
        if (better) bot.look(steer(from, { ...better, top: end }), bot.entity.pitch, true);
    };

    const pickUp = () => {
        if (++poured.ticks > 60) { poured = null; return; }
        if (poured.ticks % 8 || !bot.entity.onGround && !bot.entity.isInWater) return;
        // whatever else runs takes the bucket out of the hand: left lying, the water stands over the bot and takes its air
        const empty = bot.inventory.items().find(item => item.name === 'bucket');
        if (!empty || bot.blockAt(poured.at)?.name !== 'water') { if (poured.ticks > 16) poured = null; return; }
        if (!hold(empty)) return;
        const eye = bot.entity.position.offset(0, 1.62, 0), to = poured.at.offset(0.5, 0.4, 0.5);
        bot.look(Math.atan2(eye.x - to.x, eye.z - to.z), Math.atan2(to.y - eye.y, Math.hypot(to.x - eye.x, to.z - eye.z)), true);
        bot.activateItem();
    };

    onTick(bot, 'falls', () => {
        const entity = bot.entity;
        if (!entity) return;
        if (poured) { letGo(); better = null; looked = 0; pickUp(); top = last = null; return; }
        const pos = entity.position;
        // moved further than a fall goes in a tick: a teleport or a portal, and a fall starts anew from there
        const before = last && last.distanceTo(pos) < 5 ? last : null;
        if (top === null || !before || entity.isInWater || pos.y > top) top = pos.y;
        // (a climb down a ladder or vines is slower than any fall is by then)
        if (before && top - before.y > 1 && last_speed.y < FALLING && bot.health > 0 && bot.game?.gameMode === 'survival') {
            const blockAt = (at) => bot.blockAt(at, false);
            const under = landing(blockAt, before);
            const ground = under?.top ?? null;
            const dry = String(bot.game.dimension).includes('nether'); // where water dries up at once
            const item = !dry && ground !== null && top - ground >= WORTH ? bot.inventory.items().find(isBucket) : null;
            if (item) {
                bot.falling_to_water = true;
                hold(item);
                // many blocks to look at: every fifth tick until there is one, and then it stays with that
                if (under.full) better = null;
                else if (!better && looked++ % 5 === 0) better = betterLanding(blockAt, before, last_speed.y);
                bot.look(steer(before, better ?? under), -Math.PI / 2, true);
                // the client makes up for lost time with ticks in one go. For a pour in the same go as the tick before, the
                // server still has the bot further up and out of reach (4 of 19 falls, and more under load). That made-up
                // tick is taken back: the bot is where it was, and the next one comes in its own time
                if (before.y - ground <= REACH && performance.now() - last_at < 40) {
                    entity.position.set(before.x, before.y, before.z);
                    entity.velocity.set(last_speed.x, last_speed.y, last_speed.z);
                    entity.onGround = false;
                    return;
                }
                if (before.y - ground <= REACH && isBucket(bot.heldItem)) {
                    lookAt(before.offset(0, 1.62, 0), new Vec3(Math.min(under.x + 0.9, Math.max(under.x + 0.1, before.x)), ground, Math.min(under.z + 0.9, Math.max(under.z + 0.1, before.z))));
                    bot.activateItem();
                    poured = { at: new Vec3(under.x, Math.floor(ground + 0.01), under.z), ticks: 0 };
                }
            }
            else catchFall(before, ground);
        }
        if (entity.onGround || entity.isInWater) { letGo(); better = null; looked = 0; }
        if (entity.onGround || entity.isInWater) { top = pos.y; bot.falling_to_water = false; }
        last = pos.clone();
        last_speed = entity.velocity.clone();
        last_at = performance.now();
    }, { quiet: true });
}
