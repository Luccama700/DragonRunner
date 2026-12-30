// A stop in the air, before a rim. A walk that is stopped or begun again in the middle of a jump lets go of the keys, and the bot
// flies on with the speed it has: three blocks past the step it was jumping to, off a rim in the Nether and into the lava. With no
// key held, nothing to land on where it is flying to, and ground right under it, it comes down there: the speed is taken away, as the
// pathfinder itself does over a floor and the lava guard at an edge (holding against it by the keys saved two falls in five, this eight
// in ten). Over a gap it is left alone, and so is who holds a key or lands well. Not in the End: there nothing is changed.
// It undoes the bot's own cut-off jump and nothing else. Who was pushed by the server flies as far as the push takes him, as any player.
import { Vec3 } from 'vec3';

const DRAG = 0.91, DEEP = 4, SLOW = 0.03, HALF = 0.299, SLIDE = 1.5, KEYS = ['forward', 'back', 'left', 'right'];

/** Whether a body that flies on with no key held comes down on ground, no more than DEEP blocks below where it is, and not in lava or fire. */
function landsWell(bot) {
    const at = bot.entity.position.clone(), v = bot.entity.velocity.clone(), low = at.y - DEEP - 0.5;
    const cell = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false);
    // the four corners of the feet, a hair inside, since a block the body only touches holds nothing: one of them on a block holds the body, and it slides on for a bit more than a tick's way
    const under = (y, half = HALF, on = 0) => [[-half, -half], [-half, half], [half, -half], [half, half]].map(([dx, dz]) => cell(at.x + v.x * on + dx, y, at.z + v.z * on + dz));
    for (let tick = 0; tick < 60 && at.y > low; tick++) {
        // into the side of a block: along it no further
        for (const axis of ['x', 'z']) {
            at[axis] += v[axis];
            if (under(at.y + 0.01).some(block => block?.boundingBox === 'block')) { at[axis] -= v[axis]; v[axis] = 0; }
        }
        const y = at.y + v.y, blocks = under(y);
        if (blocks.some(block => !block)) return true; // not loaded: nothing is known, nothing is done
        if (v.y <= 0 && blocks.some(block => block.boundingBox === 'block')) return under(y, 0.15, SLIDE).some(block => block?.boundingBox === 'block');
        if (blocks.some(block => /lava|fire/.test(block.name))) return false;
        if (/water/.test(cell(at.x, y, at.z).name)) return true;
        at.y = y;
        v.x *= DRAG; v.z *= DRAG; v.y = (v.y - 0.08) * 0.98;
    }
    return false;
}

/** Whether there is ground to stand on right under a body in the air, no more than DEEP blocks down, and no lava or fire before it. */
function groundUnder(bot) {
    const p = bot.entity.position;
    for (let y = Math.floor(p.y + 0.01); y >= p.y - DEEP - 1; y--) {
        const blocks = [[-0.15, -0.15], [-0.15, 0.15], [0.15, -0.15], [0.15, 0.15]].map(([dx, dz]) => bot.blockAt(new Vec3(p.x + dx, y, p.z + dz), false));
        if (blocks.some(block => !block || /lava|fire/.test(block.name))) return false;
        if (blocks.some(block => block.boundingBox === 'block')) return true;
    }
    return false;
}

/** Whether a bot in the air is to be stopped where it is. */
export function overTheRim(bot) {
    const { velocity: v } = bot.entity;
    return Math.hypot(v.x, v.z) > SLOW && !KEYS.some(key => bot.controlState?.[key]) && groundUnder(bot) && !landsWell(bot);
}

/**
 * Notes when the server pushes the bot: a blow, an explosion, any speed or place it is given. A push counts for a second, and for
 * the whole flight it falls in or begins, however long: it is over only once the bot is on the ground and the second has passed.
 */
function watchPushes(bot, guard) {
    const pushed = () => { guard.pushed = true; guard.pushed_at = Date.now(); guard.ticks = 0; };
    const mine = (packet) => { if (packet.entityId === bot.entity?.id) pushed(); };
    for (const name of ['entity_velocity', 'damage_event', 'sync_entity_position']) bot._client?.on(name, mine);
    bot._client?.on('explosion', (packet) => { if (packet.playerKnockback || packet.playerMotionX || packet.playerMotionY || packet.playerMotionZ) pushed(); });
    bot._client?.on('position', pushed);
}

/** Whether the ground ends a quarter block behind the bot, with a fall of more than DEEP blocks or lava there. */
function edgeBehind(bot) {
    const p = bot.entity.position, x = p.x + 0.25 * Math.sin(bot.entity.yaw), z = p.z + 0.25 * Math.cos(bot.entity.yaw);
    for (let y = Math.floor(p.y + 0.01) - 1; y >= p.y - DEEP - 1; y--) {
        const block = bot.blockAt(new Vec3(x, y, z), false);
        if (!block || block.boundingBox === 'block') return false;
        if (/lava|fire/.test(block.name)) return true;
    }
    return true;
}

/**
 * A walk that builds a bridge backs up to the edge, and crouches for the last bit. Planned anew just then, with something to dig
 * first, it touches the keys no more: the bot backed off the edge upright, and went on backing all the way down. So who backs up
 * on a walk crouches at an edge, whoever holds the key, and in the air the key is let go.
 */
function backsUp(bot, guard) {
    const back = !!bot.controlState?.back && !!bot.pathfinder?.isMoving?.(), e = bot.entity;
    if (back && !e.onGround && !e.isInWater) bot.setControlState('back', false);
    else if (back && e.onGround && !bot.controlState.sneak && edgeBehind(bot)) { guard.crouched = true; bot.setControlState('sneak', true); }
    else if (!back && guard.crouched) { guard.crouched = false; if (bot.controlState?.sneak && !edgeBehind(bot)) bot.setControlState('sneak', false); }
}

/** Watches the bot from now on. Called at the start of every walk, and does it once for a bot. */
export function guardRims(bot) {
    if (bot.rim_guard || !bot.on) return;
    // hurt just before the first walk: that may have been a blow
    const guard = bot.rim_guard = { times: 0, pushed: Date.now() - (bot.lastDamageTime || 0) < 1000, pushed_at: bot.lastDamageTime || 0, ticks: 0 };
    watchPushes(bot, guard);
    bot.on('physicsTick', () => {
        const e = bot.entity;
        // a second by the clock and by the game, which differ when either lags
        if (++guard.ticks > 20 && e?.onGround && Date.now() - guard.pushed_at > 1000) guard.pushed = false;
        if (e && bot.game?.gameMode !== 'creative' && !/end/.test(bot.game?.dimension ?? '')) backsUp(bot, guard);
        if (guard.pushed || !e?.velocity || e.onGround || e.isInWater || e.isInLava || e.isInWeb || e.elytraFlying || bot.game?.gameMode === 'creative' || /end/.test(bot.game?.dimension ?? '')) return;
        if (!overTheRim(bot)) return;
        e.velocity.x = 0; e.velocity.z = 0;
        guard.times++;
        console.log(`[rim] stopped in the air at ${e.position.toString()}`);
    });
}
