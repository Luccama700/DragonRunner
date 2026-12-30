// What the bot does by reflex, on the physics tick, whatever else is moving it: it is not carried into lava, it
// does not let go of an edge over a drop, it bats a ghast's fireball back, it hits a phantom that swoops at it, and
// it does not stand by a creeper with a lit fuse. They run from the one tick loop
// (src/utils/tick.js), which says how cheap anything here has to be.
import { Vec3 } from 'vec3';
import { onTick } from '../utils/tick.js';
import { walkEyesDown } from './library/end.js';
import { watchFalls } from './falls.js';
import { inCloud, clouds, cloudOver, cloudRadius, closeUp } from './library/escape.js';

/** Starts the reflexes for a bot. Called once, right after initBot. */
export function installReflexes(bot) {
    watchBreath(bot);
    watchFireballs(bot);
    watchSwoopers(bot);
    watchProjectiles(bot);
    watchCreepers(bot);
    watchHazards(bot);
    watchHollows(bot);
    walkEyesDown(bot);
    watchFalls(bot, () => reflexOn(bot, 'self_preservation'));
}

// (z1) A reflex belongs to a mode, and is off when the mode is: the ones that answer an enemy (a fireball batted
// back, a phantom hit, the shield raised) to self_defense, the ones that keep the bot out of harm's way (lava, an
// edge, a hollow block) to self_preservation. A mode that is only paused still has its reflexes: a fight pauses
// the modes to keep them from cutting in on it, not to drop its guard. Before the modes exist they are on.
function reflexOn(bot, mode) {
    return bot.modes ? bot.modes.isOn(mode) : true;
}

// (x1b) Out of a hollow block. A composter, a cauldron and a hopper are open boxes: a bot that walks or falls on
// to one is inside it, on a floor a little above its bottom, with walls it can not walk through. The pathfinder
// does not plan a step on to one any more, but a bot can still be knocked or dropped into one, or start in one.
// Whenever its feet are in one it jumps and walks out over the side that is open, whatever else is steering it.
// Nearly always this returns at its first test: one block type looked up a tick.
const HOLLOW = ['composter', 'cauldron', 'water_cauldron', 'lava_cauldron', 'powder_snow_cauldron', 'hopper'];
function watchHollows(bot) {
    let hollow_ids = null;
    let way_out = null; // { x, z } the cell it is leaving by, while it is getting out
    const cell = new Vec3(0, 0, 0);
    const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    onTick(bot, 'hollow blocks', () => {
        if (!reflexOn(bot, 'self_preservation')) return;
        const entity = bot.entity;
        if (!entity || !bot.registry) return;
        hollow_ids ??= new Set(HOLLOW.map(name => bot.registry.blocksByName[name]?.id).filter(id => id !== undefined));
        const pos = entity.position;
        cell.set(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
        if (!hollow_ids.has(bot.world.getBlockType(cell))) {
            if (way_out) { way_out = null; bot.setControlState('jump', false); bot.setControlState('forward', false); }
            return;
        }
        if (bot.game?.gameMode === 'creative' || bot.game?.gameMode === 'spectator') return;
        if (!way_out) {
            // a side with room over it for the bot, and nothing bad to come down in
            const free = (x, y, z) => { const block = bot.blockAt(new Vec3(x, y, z), false); return !block || block.boundingBox !== 'block'; };
            const bad = (x, y, z) => { const name = bot.blockAt(new Vec3(x, y, z), false)?.name; return name === 'lava' || name === 'fire' || HOLLOW.includes(name); };
            const side = SIDES.find(([dx, dz]) => free(cell.x + dx, cell.y + 1, cell.z + dz) && free(cell.x + dx, cell.y + 2, cell.z + dz) && free(cell.x, cell.y + 2, cell.z) &&
                !bad(cell.x + dx, cell.y, cell.z + dz) && !bad(cell.x + dx, cell.y - 1, cell.z + dz));
            if (!side) return;
            way_out = { x: cell.x + side[0] + 0.5, z: cell.z + side[1] + 0.5 };
        }
        // the yaw that faces the way out: mineflayer's 0 looks toward -z, and it turns to the left
        bot.look(Math.atan2(pos.x - way_out.x, pos.z - way_out.z), 0, true);
        bot.setControlState('sneak', false);
        bot.setControlState('sprint', false);
        bot.setControlState('back', false);
        bot.setControlState('jump', true);
        bot.setControlState('forward', true);
    });
}

// A ghast's fireball that is hit flies off the way the one who hit it is looking: a player bats it back at the
// ghast. The bot does the same, whatever else it is doing.
//
// (y1a) What was wrong with this before, from the log of bots killed on a bridge (results/y1a_dbg1):
//   - The server sends where a fireball is about twice a second, and mineflayer does not move it in between. The
//     bot saw one stand 12 blocks off for half a second, then 6 blocks off, then it blew up in its face: "within
//     reach" was seen for one fireball in three. So where the fireball is now is worked out here, every tick, from
//     how a fireball flies (it gains 0.1 a tick and keeps 0.95 of its speed), and put right at each word from the server.
//   - It ran before the pathfinder, which set the walking keys and its own look again in the same tick. It now runs
//     after, and the pathfinder is told to hold for as long as a fireball is being dealt with.
//   - It looked at the fireball, which comes at the bot's middle, so from the eyes the look was down, and a
//     fireball that was hit went into the ground at the bot's feet. It now looks at the ghast, which is where
//     the fireball should go, and looks a tick before it swings: the server takes the look it was last sent.
//   - A swing the server finds out of reach costs nothing, so the bot swings on every tick from a little before
//     the fireball can be in reach until it is gone. Being a tick or two wrong about where it is does not matter.
function watchFireballs(bot) {
    const balls = new Map(); // entity id -> what is known of it
    const REACT = 9.5; // blocks from the eyes, as worked out, at which the bot stops and turns to the ghast
    const SWING = 8.5; // and from which it swings
    bot.on('entitySpawn', (entity) => {
        if (entity?.name !== 'fireball' || !bot.entity) return;
        const from = entity.position.clone();
        // who shot it: the ghast nearest to where it appeared
        let shooter = null, nearest = 10;
        for (const other of Object.values(bot.entities)) {
            if (other.name !== 'ghast') continue;
            const distance = other.position.offset(0, 2, 0).distanceTo(from);
            if (distance < nearest) { shooter = other; nearest = distance; }
        }
        balls.set(entity.id, { entity, from, seen: from.clone(), at: from.clone(), dir: null, speed: 0.1, shooter, looked: 0, swung: false, server: Infinity, done: false, began: 0 });
    });
    bot.on('entityGone', (entity) => { if (entity) balls.delete(entity.id); });
    onTick(bot, 'fireballs', () => {
        if (balls.size === 0 || !bot.entity || bot.health <= 0 || !reflexOn(bot, 'self_defense')) return;
        const eye = bot.entity.position.offset(0, 1.62, 0);
        const middle = bot.entity.position.offset(0, 0.9, 0);
        let coming = null, coming_distance = REACT;
        for (const [id, ball] of balls) {
            const entity = ball.entity;
            if (entity.isValid === false || !bot.entities[id]) { balls.delete(id); continue; }
            ball.speed = Math.min(1.9, (ball.speed + 0.1) * 0.95);
            const pos = entity.position;
            if (pos.x !== ball.seen.x || pos.y !== ball.seen.y || pos.z !== ball.seen.z) {
                // word from the server: where it is, and from the last two places which way it is going
                const step = pos.minus(ball.seen);
                const length = step.norm();
                if (length > 0.3) ball.dir = step.scaled(1 / length);
                const server = pos.distanceTo(eye);
                if (ball.swung && server > ball.server + 0.5) ball.done = true; // it was hit and is on its way back
                ball.server = server;
                ball.seen = pos.clone();
                ball.at = pos.clone();
            } else {
                // until the first word of its direction it is taken to be coming at the bot, as a ghast aims
                let dir = ball.dir;
                if (!dir) {
                    const to = middle.minus(ball.at);
                    const length = to.norm();
                    dir = length > 0.01 ? to.scaled(1 / length) : null;
                }
                if (dir) ball.at = ball.at.plus(dir.scaled(ball.speed));
            }
            if (ball.done) continue;
            const to_bot = middle.minus(ball.at);
            if (ball.dir) {
                // not for the bot: it passes more than three blocks off, or it is past and going away
                const along = to_bot.dot(ball.dir);
                const miss = to_bot.minus(ball.dir.scaled(along)).norm();
                if (miss > 3.5 || (along < -1 && !ball.began)) continue;
            }
            const distance = ball.at.distanceTo(eye);
            if (ball.began && Date.now() - ball.began > 2500) { ball.done = true; continue; } // never let one hold the bot for long
            if (distance < coming_distance) { coming = ball; coming_distance = distance; }
        }
        if (!coming) return;
        // (r4) not in the middle of a hop over a gap (bot._jumping, set from take-off to landing by who hops): without its keys it
        // falls short. The ball is hit back after the landing
        if (bot._jumping) return;
        if (!coming.began) coming.began = Date.now();
        // stand still, and keep whoever is walking the bot from walking it on. Sneak is left as it is: at the end
        // of a bridge it is what holds the bot on
        if (bot.pathfinder) bot.pathfinder.holdUntil = performance.now() + 200;
        for (const key of ['forward', 'back', 'left', 'right', 'sprint', 'jump']) bot.setControlState(key, false);
        if (bot.entity.onGround) { bot.entity.velocity.x = 0; bot.entity.velocity.z = 0; }
        const shooter = coming.shooter;
        const back_to = shooter && shooter.isValid !== false && bot.entities[shooter.id] === shooter ? shooter.position.offset(0, (shooter.height ?? 4) / 2, 0) : coming.from;
        bot.lookAt(back_to, true).catch(() => {});
        if (coming.looked >= 1 && coming_distance < SWING) {
            try { bot.attack(coming.entity); coming.swung = true; } catch (err) { /* gone already */ }
        }
        coming.looked++;
    });
}

// (y1a) A phantom circles high over the bot and swoops at it. It does its harm by touching the bot, and a phantom
// that is hurt on its way in breaks off and goes back up: so whatever the bot is doing and whatever it holds, it
// hits a phantom that comes within reach. With a sword in hand that is also how one is killed without a bow.
// The server does not ask where the bot is looking for a hit, so nothing is turned and nothing is stopped.
function watchSwoopers(bot) {
    let last_hit = 0;
    let count = 0, about = false;
    onTick(bot, 'phantoms', () => {
        if (!bot.entity || bot.health <= 0 || !reflexOn(bot, 'self_defense')) return;
        // whether there is any phantom about is looked up twice a second, the rest only while there is
        if (count++ % 10 === 0) {
            about = false;
            for (const id in bot.entities) if (bot.entities[id].name === 'phantom') { about = true; break; }
        }
        if (!about) return;
        const now = Date.now();
        if (now - last_hit < 250) return;
        const eye = bot.entity.position.offset(0, 1.62, 0);
        let nearest = null, nearest_distance = 3.4;
        for (const id in bot.entities) {
            const entity = bot.entities[id];
            if (entity.name !== 'phantom' || entity.isValid === false) continue;
            const distance = entity.position.offset(0, 0.25, 0).distanceTo(eye);
            if (distance < nearest_distance) { nearest = entity; nearest_distance = distance; }
        }
        // a weapon hits at its full strength only when it has recovered. Nearer than two blocks the hit is made
        // anyway: weak or not, it turns the phantom away
        if (!nearest || (nearest_distance > 2.2 && now - Math.max(last_hit, bot._last_swing ?? 0) < 650)) return;
        try { bot.attack(nearest); last_hit = bot._last_swing = now; } catch (err) { /* gone already */ }
    });
}

// (z1) The shield. Whatever is thrown or shot at the bot (an arrow, a trident, a blaze's fireball, a shulker's
// bullet) is stopped whole by a shield that is up and turned to it, and nothing else the bot can do about a
// projectile comes close. Two things are slow about a shield: it stops nothing for its first five ticks, and it
// only stops what comes from the half-circle in front of the bot. So:
//   - while a mob that shoots is taking aim within range and in sight (the draw shows on it), the shield is up.
//     That costs nothing: the bot goes on with what it was doing. A bot that is standing still also turns to it.
//   - while something is in the air and coming at the bot, the bot is turned to it, whatever it was doing, and
//     whoever was walking it is held for those ticks. Then it is let go.
// The shield has to be in the off hand already: putting it there is not a thing to do on a tick. The hand is only
// taken when nothing else is using an item (a bow being drawn, a meal), and anything that wants the main hand
// while this has the shield up gets it: see the wrap of activateItem below. A fight that has raised the shield
// itself keeps it; this only turns the bot for what is in the air.
const THROWN = new Set(['arrow', 'spectral_arrow', 'trident', 'small_fireball', 'shulker_bullet', 'wither_skull', 'llama_spit']);
const AIMERS = new Set(['skeleton', 'stray', 'bogged', 'pillager', 'piglin', 'drowned', 'illusioner']);
function watchProjectiles(bot) {
    const flying = new Map(); // entity id -> entity
    let mine = false;       // the shield is up and it was this that raised it
    let off_hand = false;   // the item in use is the one in the off hand
    let quiet = 0;          // ticks since there was anything to hold it up for
    let count = 0;
    let aimer = null;       // the mob taking aim at the bot, looked for five times a second

    // What the server has in use is kept here and not read from bot.usingHeldItem: mineflayer drops that flag at
    // any entity's status packet and when the item in the main hand changes, while the server keeps the shield up.
    // A meal or a bow started then is ignored by the server, with nothing ever lowering the shield again.
    let meal = false;       // a meal is being eaten
    let main_at = 0;        // when the main hand's item was last put to use
    // (r4) The server ends the use of an item, also of the shield in the other hand, with every block that is placed or clicked, and
    // no flag here falls with it: whoever had the shield up stood behind nothing from the first block on, for as long as he held it.
    // So as long as it is meant to be up the server's own word counts, which it sends with the bot's metadata, and where that says
    // it is down it is raised again. Asked for once more while it is up, the server passes over it. Not in the End, where the fight
    // stays as it is, and not once nothing has been near or in the air for three seconds: then somebody has forgotten to let it down.
    let sent_at = 0, seen_up = false, send = null, danger_at = 0, looks = 0;
    const keepUp = () => {
        if (!off_hand || !send || String(bot.game?.dimension).includes('the_end')) return;
        if (looks++ % 4 === 0 && (flying.size || Object.values(bot.entities).some(e => e.kind === 'Hostile mobs' && e.isValid !== false
            && e.position.distanceTo(bot.entity.position) < (/blaze|ghast/.test(e.name) ? 48 : 24)))) danger_at = Date.now();
        if (Date.now() - danger_at > 3000 || !bot.inventory.slots[45]?.name.includes('shield')) return;
        const up = ((bot.entity.metadata?.[8] ?? 0) & 1) === 1;
        if (up) seen_up = true;
        else if (seen_up || Date.now() - sent_at > 250) { sent_at = Date.now(); seen_up = false; send(true); }
    };
    const wrapItemUse = () => {
        const activate = bot.activateItem, deactivate = bot.deactivateItem;
        bot.activateItem = (offHand = false) => {
            // a bow while the shield is up: the server would ignore it, so the shield comes down first
            if (!offHand && off_hand) deactivate();
            off_hand = !!offHand;
            if (!offHand) { mine = false; main_at = Date.now(); }
            else { sent_at = danger_at = Date.now(); seen_up = false; send = activate; }
            return activate(offHand);
        };
        bot.deactivateItem = () => { mine = false; off_hand = false; main_at = 0; return deactivate(); };
        // mineflayer's consume starts the meal itself, not through bot.activateItem
        const consume = bot.consume;
        bot.consume = async () => {
            if (off_hand) deactivate();
            off_hand = false; mine = false; meal = true;
            try { return await consume(); } finally { meal = false; }
        };
    };
    // mineflayer's plugins come in after this runs, and put their own functions over whatever is there: wrapped before
    // that, none of this was ever called, and the shield in the off hand was taken for a busy main hand
    if (bot.activateItem) wrapItemUse();
    else bot.once('inject_allowed', wrapItemUse);

    // The server sends a projectile's place only now and then (an arrow's once a second, a fireball's twice) and
    // mineflayer does not move it in between, so where it is has to be worked out: from the speed it was thrown
    // with, or for a fireball, which gathers speed, as the fireball reflex does it
    const GATHERS = new Set(['small_fireball', 'wither_skull']);
    bot.on('entitySpawn', (entity) => {
        if (!entity || !THROWN.has(entity.name)) return;
        flying.set(entity.id, { entity, seen: entity.position.clone(), at: entity.position.clone(), dir: null, speed: 0, age: 0, quiet: 0 });
    });
    bot.on('entityGone', (entity) => { if (entity) flying.delete(entity.id); });

    const inSight = (from, to) => {
        const way = to.minus(from);
        const length = way.norm();
        if (length < 0.5) return true;
        return !bot.world.raycast(from, way.scaled(1 / length), length);
    };
    const findAimer = () => {
        const eye = bot.entity.position.offset(0, 1.62, 0);
        let found = null, found_distance = 24;
        for (const id in bot.entities) {
            const entity = bot.entities[id];
            if (entity === bot.entity || entity.isValid === false) continue;
            let aiming;
            if (entity.name === 'blaze') aiming = !!((entity.metadata?.[16] ?? 0) & 1); // alight: about to shoot
            else if (AIMERS.has(entity.name)) aiming = !!((entity.metadata?.[8] ?? 0) & 1); // its hand is in use
            else continue;
            if (!aiming) continue;
            const distance = entity.position.distanceTo(bot.entity.position);
            if (distance >= found_distance) continue;
            if (!inSight(eye, entity.position.offset(0, (entity.height ?? 1.8) * 0.85, 0))) continue;
            found = entity; found_distance = distance;
        }
        return found;
    };

    onTick(bot, 'projectiles', () => {
        if (!bot.entity) return;
        if (bot.health <= 0) { mine = false; off_hand = false; return; } // who comes back to life has nothing raised
        keepUp();
        if (mine && !bot.usingHeldItem) bot.usingHeldItem = true; // mineflayer's flag fell, the shield did not
        const lower = () => { if (mine) { mine = false; try { bot.deactivateItem(); } catch (err) { /* nothing held */ } } };
        const shield = bot.inventory.slots[45];
        if (!reflexOn(bot, 'self_defense') || !shield || !shield.name.includes('shield')) { lower(); return; }
        // the bow duel has its own shield and its own facing, between all the archers at once: left to it
        // (but not to a creeper with its fuse lit, which it does not look for)
        if (bot.in_duel && !litCreeper(bot)) { if (mine) lower(); return; }
        if (count++ % 4 === 0) aimer = findAimer() ?? creeperClose(bot);
        else if (aimer && (aimer.isValid === false || bot.entities[aimer.id] !== aimer)) aimer = null;

        // what is in the air and will be at the bot within three quarters of a second
        const middle = bot.entity.position.offset(0, 0.9, 0);
        let coming = null, coming_in = 15;
        for (const [id, shot] of flying) {
            const entity = shot.entity;
            if (entity.isValid === false || bot.entities[id] !== entity) { flying.delete(id); continue; }
            const gathers = GATHERS.has(entity.name);
            const pos = entity.position;
            shot.age++;
            if (pos.x !== shot.seen.x || pos.y !== shot.seen.y || pos.z !== shot.seen.z) {
                // word from the server: where it is, and from the last two places which way it goes and how fast
                const step = pos.minus(shot.seen);
                const length = step.norm();
                if (length > 0.3) {
                    shot.dir = step.scaled(1 / length);
                    if (!gathers) shot.speed = Math.min(4, length / Math.max(1, shot.quiet));
                }
                shot.seen = pos.clone();
                shot.at = pos.clone();
                shot.quiet = 0;
            } else {
                // an arrow that has had no word for two seconds is lying in the ground
                if (++shot.quiet > 40) { flying.delete(id); continue; }
                if (!shot.dir) {
                    // the speed it was thrown with, or with no word of that, as if it were aimed at the bot
                    const velocity = entity.velocity;
                    const speed = velocity ? Math.sqrt(velocity.x * velocity.x + velocity.y * velocity.y + velocity.z * velocity.z) : 0;
                    if (speed > 0.1) { shot.dir = velocity.scaled(1 / speed); if (!gathers) shot.speed = speed; }
                    else if (shot.age > 2) {
                        const to = middle.minus(shot.at);
                        const length = to.norm();
                        if (length > 0.01) shot.dir = to.scaled(1 / length);
                        if (!gathers && !shot.speed) shot.speed = 1.5;
                    }
                }
                if (shot.dir) shot.at = shot.at.plus(shot.dir.scaled(shot.speed));
            }
            if (gathers) shot.speed = Math.min(1.9, (shot.speed + 0.1) * 0.95);
            if (!shot.dir || shot.speed < 0.1) continue;
            const to_bot = middle.minus(shot.at);
            const distance = to_bot.norm();
            const along = to_bot.dot(shot.dir);
            if (along < -1) continue; // past the bot, or the bot's own
            const miss = Math.sqrt(Math.max(0, distance * distance - along * along));
            if (miss > 2.5 + along * 0.12) continue; // not for the bot (an arrow drops on its way, so not exact)
            const ticks = along / shot.speed;
            if (ticks < coming_in) { coming = shot; coming_in = ticks; }
        }

        // a creeper with its fuse lit comes before all of that: the shield is turned to it until it has blown up
        const creeper = litCreeper(bot);
        if (creeper) coming = { at: creeper.position };

        // a bow being drawn, a meal: left alone. A bow is taken to be drawn for a second and a half when the flag falls
        const busy_hand = meal || (!off_hand && (bot.usingHeldItem || Date.now() - main_at < 1500));
        if (!coming && !aimer) {
            if (mine && ++quiet > 8) lower();
            return;
        }
        quiet = 0;
        if (busy_hand && !creeper) return;
        if (busy_hand) { try { bot.deactivateItem(); } catch (err) { /* nothing held */ } bot.usingHeldItem = false; meal = false; }
        if (!bot.usingHeldItem) {
            try { bot.activateItem(true); mine = true; } catch (err) { return; }
        }
        const still = !bot.pathfinder?.isMoving?.() && !bot.targetDigBlock && !bot.getControlState('forward') && !bot.getControlState('back');
        const face = coming ? { position: coming.at } : (still ? aimer : null);
        if (!face) return;
        if (coming && bot.pathfinder) bot.pathfinder.holdUntil = performance.now() + 150;
        if (coming && !still) for (const key of ['forward', 'back', 'left', 'right', 'sprint']) bot.setControlState(key, false);
        const dx = face.position.x - bot.entity.position.x, dz = face.position.z - bot.entity.position.z;
        // (a blast is blocked by the level direction alone, however short: a creeper on the edge over the bot has one too)
        // (r4) but one that dropped right on top of the bot may as well be a hair behind it, and then the shield takes nothing: a
        // step back, away from where the shield is held, and it is in front. The keys are let go of on the next tick, above
        if (creeper && dx * dx + dz * dz < 0.0025) bot.setControlState('back', true);
        else if (dx * dx + dz * dz > (creeper ? 1e-4 : 0.04)) bot.look(Math.atan2(-dx, -dz), mine ? 0 : bot.entity.pitch, true).catch(() => {});
    });
}

// Creepers. One that is within 3 blocks and sees the bot lights its fuse, which burns for a second and a half and
// goes out again when it loses sight of the bot or the bot is 7 blocks off. The modes look every 300 ms, and not at
// all while an action is about to take over, and then the action has to end first: the live run's second death was a
// creeper at a bot that was digging ore, with a shield in its off hand and nothing done about it (with aggression
// off no mode was answering a creeper when there was a shield). So a lit fuse is answered here, on the tick, by
// what the entity says of itself: the dark and a dig make no difference to that.
//   - with a shield in the off hand it is raised and turned to the creeper (watchProjectiles, which has the shield):
//     it takes the whole blast, and what the bot was doing goes on
//   - without one the bot runs, the way that gets it furthest off
//   - with nowhere to run, down in the hole it is digging, it puts a block between its eyes and the creeper's: the
//     fuse goes out. A creeper standing where the block has to go is hit first, which knocks it back
// A fight that is dealing with the creeper itself (attackEntity) is left alone.
// (r4) Two more ways to die of one, both in the overworld at full health: with the shield still in the pack, and under a creeper that
// came down the shaft. A fall burns its fuse down with it, to a quarter second, and a shield needs that long to be up. So with a
// creeper near the shield goes into an empty off hand, and it is up before the fuse is lit.
const FUSE_RANGE = 7;
const PACK_RANGE = 10;

const inOverworld = (bot) => String(bot.game?.dimension).includes('overworld');

/** A creeper within four blocks that sees the bot, or right over it: one that may light its fuse at any moment. Overworld only. */
export function creeperClose(bot) {
    if (!inOverworld(bot) || Date.now() - (bot.creeper_fought ?? 0) < 400) return null;
    const me = bot.entity.position;
    for (const id in bot.entities) {
        const entity = bot.entities[id];
        if (entity.name !== 'creeper' || entity.isValid === false) continue;
        const p = entity.position, level = Math.hypot(p.x - me.x, p.z - me.z), over = p.y - me.y;
        if ((p.distanceTo(me) < 4 || (level < 1.5 && over > 0 && over < 24)) && seesBot(bot, entity)) return entity;
    }
    return null;
}

/** With a creeper near and nothing in the off hand, the shield out of the pack goes there. Not while a window is open. */
function takeShield(bot) {
    if (!inOverworld(bot) || bot.inventory.slots[45] || bot.currentWindow || Date.now() - (bot.shield_taken ?? 0) < 1000) return;
    const shield = bot.inventory.items().find(item => item.name === 'shield');
    if (!shield) return;
    const me = bot.entity.position;
    const near = Object.values(bot.entities).some(({ name, isValid, position: p }) => name === 'creeper' && isValid !== false
        && (p.distanceTo(me) < PACK_RANGE || (Math.hypot(p.x - me.x, p.z - me.z) < 1.5 && p.y > me.y && p.y - me.y < 24)));
    if (!near) return;
    bot.shield_taken = Date.now();
    Promise.resolve(bot.equip(shield, 'off-hand')).catch(() => {}); // refused: again in a second
}

const lit = (entity) => entity.name === 'creeper' && entity.isValid !== false && (entity.metadata?.[16] ?? -1) > 0;

function litCreeper(bot) {
    if (Date.now() - (bot.creeper_fought ?? 0) < 400) return null;
    // out of lava, or up to air, comes first: these reflexes take the keys, and without them the bot stays in it
    if (bot.entity.isInLava || bot.surfacing) return null;
    let nearest = null, nearest_distance = FUSE_RANGE;
    for (const id in bot.entities) {
        const entity = bot.entities[id];
        if (!lit(entity)) continue;
        const distance = entity.position.distanceTo(bot.entity.position);
        if (distance < nearest_distance) { nearest = entity; nearest_distance = distance; }
    }
    return nearest;
}

/** Whether nothing solid is between the eyes of a mob and the bot's. */
export function seesBot(bot, entity) {
    const eye = bot.entity.position.offset(0, 1.62, 0);
    const way = entity.position.offset(0, (entity.height ?? 1.7) * 0.85, 0).minus(eye);
    const length = way.norm();
    return length < 0.5 || !bot.world.raycast(eye, way.scaled(1 / length), length);
}

/**
 * The way to run from something: of sixteen, the one that ends furthest from it within a few blocks, over ground
 * that can be run on (a step up, a drop of three at most, nothing that burns or hurts).
 * @param {(position: Vec3) => object} blockAt
 * @param {Vec3} pos - the bot.
 * @param {Vec3} from - what to get away from.
 * @param {(at: Vec3) => boolean} [out] - with it, the shortest way to a place where this is true instead, within `blocks`.
 * @returns {{yaw: number, gained: number}|null} null when no way gains a block and a half.
 */
export function wayOff(blockAt, pos, from, blocks = 6, out = null) {
    const solid = (x, y, z) => { const block = blockAt(new Vec3(Math.floor(x), y, Math.floor(z))); return !block || block.boundingBox === 'block'; };
    const hurts = (x, y, z) => /lava|fire|magma|cactus|berry|wither_rose|powder_snow|cobweb/.test(blockAt(new Vec3(Math.floor(x), y, Math.floor(z)))?.name ?? '');
    const water = (x, y, z) => blockAt(new Vec3(Math.floor(x), y, Math.floor(z)))?.name === 'water'; // carries it
    const now = pos.distanceTo(from);
    let best = null;
    for (let i = 0; i < 16; i++) {
        const angle = i * Math.PI / 8;
        const dx = Math.cos(angle), dz = Math.sin(angle);
        let y = Math.floor(pos.y + 0.01), end = pos;
        for (let step = 0.5; step <= blocks; step += 0.5) {
            const x = pos.x + dx * step, z = pos.z + dz * step;
            // both shoulders have to get by
            const shut = (dy) => [-0.3, 0.3].some(side => solid(x - dz * side, y + dy, z + dx * side));
            if (shut(0)) {
                if (shut(1) || shut(2) || solid(end.x, y + 2, end.z)) break;
                y++;
            } else if (shut(1)) break;
            let drop = 0;
            while (drop < 4 && !solid(x, y - 1 - drop, z) && !water(x, y - 1 - drop, z)) drop++;
            if (drop > 3) break;
            y -= drop;
            if (hurts(x, y, z) || hurts(x, y + 1, z) || hurts(x, y - 1, z)) break;
            const next = new Vec3(x, y, z);
            if (out) {
                if (!out(next)) { end = next; continue; }
                if (!best || step < best.step) best = { yaw: Math.atan2(-dx, -dz), step };
                break;
            }
            if (next.distanceTo(from) < Math.min(now, end.distanceTo(from)) - 0.3) break; // not past it
            end = next;
        }
        if (out) continue;
        const gained = end.distanceTo(from) - now;
        if (gained >= 1.5 && (!best || gained > best.gained + 0.01)) best = { yaw: Math.atan2(-dx, -dz), gained };
    }
    return best;
}

const COVER = ['cobblestone', 'cobbled_deepslate', 'dirt', 'netherrack', 'stone', 'deepslate', 'andesite', 'diorite', 'granite', 'tuff', 'oak_planks'];

/** Puts a block between the bot's eyes and an entity's, in the first free cell on the line that has something to hold it. False if there is none. */
async function coverFrom(bot, entity) {
    const item = bot.inventory.items().find(stack => COVER.includes(stack.name));
    if (!item) return false;
    const eye = bot.entity.position.offset(0, 1.62, 0);
    const way = entity.position.offset(0, (entity.height ?? 1.7) * 0.85, 0).minus(eye);
    const length = way.norm();
    const feet = bot.entity.position.floored();
    for (let along = 0.3; along < Math.min(3.5, length - 0.5); along += 0.2) {
        const cell = eye.plus(way.scaled(along / length)).floored();
        if (cell.x === feet.x && cell.z === feet.z && (cell.y === feet.y || cell.y === feet.y + 1)) continue;
        const block = bot.blockAt(cell);
        if (!block || block.boundingBox === 'block') continue;
        const off = entity.position.minus(cell);
        if (off.x > -0.3 && off.x < 1.3 && off.z > -0.3 && off.z < 1.3 && off.y > -1.7 && off.y < 1) continue; // it stands there
        const side = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]].map(([x, y, z]) => new Vec3(x, y, z))
            .find(offset => bot.blockAt(cell.plus(offset))?.boundingBox === 'block');
        if (!side) continue;
        if (bot.heldItem?.type !== item.type) await bot.equip(item, 'hand');
        await bot.placeBlock(bot.blockAt(cell.plus(side)), side.scaled(-1));
        return true;
    }
    return false;
}

function watchCreepers(bot) {
    let way = null, count = 0, running = false, covering = false, hit_at = 0, looks = 0;
    onTick(bot, 'creepers', () => {
        if (!bot.entity) return;
        const off = bot.health <= 0 || !reflexOn(bot, 'self_preservation') || bot.game?.gameMode === 'creative';
        if (!off && looks++ % 3 === 0 && reflexOn(bot, 'self_defense')) takeShield(bot);
        const creeper = off ? null : litCreeper(bot);
        const shield = bot.inventory.slots[45]?.name.includes('shield') && reflexOn(bot, 'self_defense');
        if (!creeper || shield) {
            if (running) { running = false; for (const key of ['forward', 'sprint', 'jump']) bot.setControlState(key, false); }
            way = null; count = 0;
            return;
        }
        if (bot.pathfinder) bot.pathfinder.holdUntil = performance.now() + 200;
        if (covering) return;
        if (count++ % 4 === 0) way = wayOff(position => bot.blockAt(position, false), bot.entity.position, creeper.position);
        if (!running) {
            running = true;
            if (bot.targetDigBlock) bot.stopDigging();
            for (const key of ['forward', 'back', 'left', 'right', 'sprint', 'jump', 'sneak']) bot.setControlState(key, false);
        }
        if (!way) {
            bot.setControlState('forward', false);
            if (!seesBot(bot, creeper)) return;
            covering = true;
            Promise.race([coverFrom(bot, creeper), new Promise(resolve => setTimeout(resolve, 600))]).then(covered => {
                if (covered !== false || Date.now() - hit_at < 500 || !lit(creeper) || creeper.position.distanceTo(bot.entity.position) > 3.2) return;
                hit_at = Date.now();
                bot.attack(creeper);
            }).catch(() => {}).finally(() => { covering = false; });
            return;
        }
        bot.look(way.yaw, 0, true).catch(() => {});
        bot.setControlState('forward', true);
        bot.setControlState('sprint', true);
        bot.setControlState('jump', !!bot.entity.isInWater || (!!bot.entity.isCollidedHorizontally && bot.entity.onGround));
    });
}

// (r3) Out of the dragon's breath, at once, whatever runs and whether or not the model is thinking. The breath and
// what a dragon fireball leaves are clouds that take 6 health a second through any armour; in run 2 the bot stood in one
// in its cell for the 20 s the model took to answer, and died. A cloud is a disc half a block high: out of its radius is
// out of it. So the bot runs by the keys the way that gets it furthest from the middle of the cloud, holding whoever
// walks it, and with no way to run (shut in) digs one out sideways, away from the middle. Once out, a slit or shaft
// open to the sky within reach, which the breath came in by, is closed, when the bot is under a roof itself.
// It comes before the creeper and the lava guards in nothing: they do not take the keys while the bot is in a cloud.
/** With other clouds near, the shortest way out of all of them: away from the middle of one led into the next, and back. */
function wayOffClouds(blockAt, pos, cloud, near) {
    const others = near.filter(other => Math.abs(other.position.y - pos.y) < 4);
    return (others.length > 1 && wayOff(blockAt, pos, cloud.position, 14, (at) => !others.some(other => cloudOver(other, at, 0.8))))
        || wayOff(blockAt, pos, cloud.position, Math.min(10, cloudRadius(cloud) + 3));
}

/**
 * Has the pathfinder go round the clouds about, and through one only where there is no other way: it did not know them. The
 * reflex ran out of a cloud, let go, and the walk went straight back in (scenes cloud_walk_one and cloud_walk_two, courses/speedrun/reflex).
 */
export function roundClouds(bot) {
    let about = [], known = new Set();
    const cost = ({ position: p }) => about.some(cloud => Math.hypot(p.x + 0.5 - cloud.position.x, p.z + 0.5 - cloud.position.z) < cloudRadius(cloud) + 1
        && p.y < cloud.position.y + 0.5 && p.y > cloud.position.y - 1.9) ? 30 : 0;
    /** Called while the bot is looked after anyway. again: the way in hand was made before this and is made anew. */
    return (again = false) => {
        about = clouds(bot, 32);
        const movements = bot.pathfinder?.movements;
        if (!about.length || !movements?.exclusionAreasStep) { known.clear(); return; }
        if (movements.exclusionAreasStep.some(area => area !== cost)) return; // a walk with its own costs for the ground: walkClear (end.js) goes round clouds itself
        const added = !movements.exclusionAreasStep.includes(cost), fresh = about.some(cloud => !known.has(cloud.id));
        if (added) movements.exclusionAreasStep.push(cost);
        known = new Set(about.map(cloud => cloud.id));
        if ((added || fresh || again) && bot.pathfinder.goal) bot.pathfinder.setMovements(movements);
    };
}

function watchBreath(bot) {
    const round = roundClouds(bot);
    let count = 0, escaping = false, way = null, digging = false, out_ticks = 0, last = null, closing = false;
    const blockAt = (position) => bot.blockAt(position, false);
    const solid = (pos) => { const block = blockAt(pos); return !!block && block.boundingBox === 'block'; };
    const release = () => { for (const key of ['forward', 'sprint', 'jump']) bot.setControlState(key, false); };
    onTick(bot, 'breath', () => {
        if (!bot.entity || bot.health <= 0 || !reflexOn(bot, 'self_preservation') || bot.game?.gameMode === 'creative' || bot.game?.gameMode === 'spectator') return;
        if (bot.rising && Date.now() - bot.rising < 2500) return; // (end.js) going up over it, on a block under its feet
        count++;
        if (!escaping && count % 2) return; // twice a second is enough to notice: a cloud waits half a second before it hurts
        const cloud = inCloud(bot, bot.entity.position, 0.6);
        if (!escaping && count % 4 === 0) round();
        if (!cloud) {
            if (escaping && ++out_ticks > 2) {
                round(true);
                escaping = false; bot.escaping = null; way = null; release();
                if (last && !closing) { closing = true; closeSlits(bot, last).catch(() => {}).finally(() => { closing = false; }); }
            }
            return;
        }
        out_ticks = 0; last = cloud.position.clone();
        if (!escaping) {
            escaping = true;
            bot.escaping = { why: 'breath', since: Date.now() };
            if (bot.targetDigBlock && !digging) bot.stopDigging();
            for (const key of ['back', 'left', 'right', 'sneak']) bot.setControlState(key, false);
        }
        if (bot.pathfinder) bot.pathfinder.holdUntil = performance.now() + 250;
        if (digging) return;
        if (!way || count % 4 === 0) way = wayOffClouds(blockAt, bot.entity.position, cloud, clouds(bot));
        if (way) {
            bot.look(way.yaw, 0, true).catch(() => {});
            bot.setControlState('forward', true);
            bot.setControlState('sprint', true);
            bot.setControlState('jump', !!bot.entity.isCollidedHorizontally && bot.entity.onGround);
            return;
        }
        // shut in: a way out is dug, feet and head, on the side away from the middle of the cloud
        release();
        digging = true;
        digAway(bot, cloud, solid).catch(() => {}).finally(() => { digging = false; way = null; });
    });
}

async function digAway(bot, cloud, solid) {
    const feet = bot.entity.position.offset(0, 0.01, 0).floored();
    const off = bot.entity.position.minus(cloud.position);
    const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]].sort(([ax, az], [bx, bz]) => (bx * off.x + bz * off.z) - (ax * off.x + az * off.z));
    for (const [dx, dz] of sides) {
        const cells = [feet.offset(dx, 1, dz), feet.offset(dx, 0, dz)];
        const blocks = cells.map(pos => bot.blockAt(pos));
        if (blocks.some(block => !block || /lava|water|bedrock|obsidian/.test(block.name) || (block.boundingBox === 'block' && !block.diggable))) continue;
        if (/lava/.test(bot.blockAt(feet.offset(dx, -1, dz))?.name ?? '') || !solid(feet.offset(dx, -1, dz))) continue; // nothing to stand on, or lava
        for (const block of blocks) if (block.boundingBox === 'block') {
            try { await bot.tool?.equipForBlock?.(block); await bot.dig(block, true); } catch (err) { return; }
        }
        // in by the keys
        bot.look(Math.atan2(-dx, -dz), 0, true).catch(() => {});
        bot.setControlState('forward', true);
        for (let i = 0; i < 8; i++) await bot.waitForTicks(1);
        bot.setControlState('forward', false);
        return;
    }
}

/** The narrow places open to the sky within reach, over the bot's level, closed one block each: the way breath comes in. */
async function closeSlits(bot, from) {
    const feet = bot.entity.position.offset(0, 0.01, 0).floored();
    const solid = (pos) => { const block = bot.blockAt(pos, false); return !!block && block.boundingBox === 'block'; };
    const covered = (pos) => { for (let dy = 1; dy <= 24; dy++) if (solid(pos.offset(0, dy, 0))) return true; return false; };
    if (!covered(feet.offset(0, 1, 0))) return; // out in the open: there is nothing to close
    const eye = bot.entity.position.offset(0, 1.62, 0);
    const found = [];
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) {
        // the lowest cell of the column that is open to the sky, with an open way under it down to the bot's level
        for (let dy = 2; dy <= 4; dy++) {
            const pos = feet.offset(dx, dy, dz);
            if (solid(pos)) break;
            if (covered(pos)) continue;
            const walls = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([x, z]) => solid(pos.offset(x, 0, z))).length;
            if (walls >= 2 && !solid(pos.offset(0, -1, 0)) && pos.offset(0.5, 0.5, 0.5).distanceTo(eye) <= 4.6) found.push(pos);
            break;
        }
    }
    found.sort((a, b) => a.distanceTo(from) - b.distanceTo(from));
    if (found.length) await closeUp(bot, found.slice(0, 3));
}

function watchHazards(bot) {
    // The lava guard. Whoever moves the bot (a skill by the controls, a current in shallow water, a mob's
    // blow, a path that drifted), it is not carried into a cell that is lava or has lava under it with
    // nothing solid between. Every tick, when the bot's side is within 0.2 of such a cell beside it, its
    // speed toward that cell is turned into a small speed away — only when pushing away does not send the bot
    // into another hazard block or off a narrow bridge/cliff. Left alone: a bot already in lava (it has to
    // get out, any way); on dry ground while pathfinding, lava pits below (fy-1/fy-2) are trusted to the
    // pathfinder (which may jump or bridge over them), while feet/head-level lava (fy/fy+1) is still guarded.
    const HAZARD_NAMES = new Set(['lava', 'fire', 'soul_fire', 'cactus', 'magma_block', 'campfire', 'soul_campfire', 'sweet_berry_bush', 'wither_rose', 'powder_snow']);
    const lavaGuard = () => {
        const entity = bot.entity;
        if (!entity || entity.isInLava || bot.game?.gameMode === 'creative') return;
        const hasGoal = !!(bot.pathfinder?.goal || bot.pathfinder?.isMoving?.());
        const dryPathing = !entity.isInWater && hasGoal;
        const pos = entity.position;
        const fx = Math.floor(pos.x), fy = Math.floor(pos.y + 0.5), fz = Math.floor(pos.z);
        const typeAt = (x, y, z) => bot.world.getBlockType(new Vec3(x, y, z));
        const lava = bot.registry.blocksByName.lava.id;
        const open = (x, y, z) => { const block = bot.blockAt(new Vec3(x, y, z), false); return !block || block.boundingBox !== 'block'; };
        const deadly = (x, z) => {
            if (typeAt(x, fy, z) === lava || typeAt(x, fy + 1, z) === lava) return true;
            if (dryPathing) return false;
            if (!open(x, fy, z)) return false; // a wall
            if (typeAt(x, fy - 1, z) === lava) return true;
            return open(x, fy - 1, z) && typeAt(x, fy - 2, z) === lava;
        };
        const safePushTo = (tx, tz) => {
            for (const dy of [-1, 0, 1]) {
                const b = bot.blockAt(new Vec3(tx, fy + dy, tz), false);
                if (b && HAZARD_NAMES.has(b.name)) return false;
            }
            if (!entity.isInWater) {
                // never shove a bot off a narrow bridge or cliff
                const floor1 = bot.blockAt(new Vec3(tx, fy - 1, tz), false);
                const floor2 = bot.blockAt(new Vec3(tx, fy - 2, tz), false);
                if (floor1?.boundingBox !== 'block' && floor2?.boundingBox !== 'block') return false;
            }
            return true;
        };
        const reach = 0.5; // from the bot's middle: its half width and 0.2
        const off_x = pos.x - fx, off_z = pos.z - fz;
        const push = 0.08;
        let guarded = false;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
            const near_x = dx === 0 || (dx > 0 ? 1 - off_x : off_x) < reach;
            const near_z = dz === 0 || (dz > 0 ? 1 - off_z : off_z) < reach;
            if (!near_x || !near_z) continue;
            if (dx !== 0 && dz !== 0 && !open(fx + dx, fy, fz) && !open(fx, fy, fz + dz)) continue;
            if (!deadly(fx + dx, fz + dz)) continue;
            if (!safePushTo(fx - dx, fz - dz)) {
                // still damp velocity toward the lava without pushing off the opposite edge
                if (dx !== 0 && entity.velocity.x * dx > 0) entity.velocity.x = 0;
                if (dz !== 0 && entity.velocity.z * dz > 0) entity.velocity.z = 0;
                guarded = true;
                continue;
            }
            if (dx !== 0 && entity.velocity.x * dx > -push) entity.velocity.x = -dx * push;
            if (dz !== 0 && entity.velocity.z * dz > -push) entity.velocity.z = -dz * push;
            guarded = true;
        }
        if (guarded) bot.lava_guarded = Date.now();
    };
    // Edge-sneak guard: when bridging, pathfinder sneaks 0.3 blocks past the block edge over empty air.
    // If a path reset, place_error, or partial-search switch clears sneak before a block is placed beneath
    // the bot, gravity immediately drops the bot into the void/lava. Keep sneak held until solid ground is
    // back under the bot's center.
    let wasSneaking = false;
    const edgeSneakGuard = () => {
        const entity = bot.entity;
        if (!entity || bot.game?.gameMode === 'creative') { wasSneaking = false; return; }
        const sneakingNow = bot.getControlState('sneak');
        if (wasSneaking && !sneakingNow && entity.onGround && !entity.isInWater && !entity.isInLava && !bot.getControlState('jump')) {
            const pos = entity.position;
            const underCenter = bot.blockAt(pos.offset(0, -0.1, 0), false);
            if (!underCenter || underCenter.boundingBox !== 'block') {
                // Check whether there is a dangerous drop (>=3 blocks) or lava under the bot's center
                const fx = Math.floor(pos.x), fy = Math.floor(pos.y), fz = Math.floor(pos.z);
                let dangerous = true;
                for (let dy = 1; dy <= 3; dy++) {
                    const b = bot.blockAt(new Vec3(fx, fy - dy, fz), false);
                    if (b?.name === 'lava' || b?.name === 'fire') { dangerous = true; break; }
                    if (b && b.boundingBox === 'block') { dangerous = false; break; }
                }
                if (dangerous) {
                    bot.setControlState('sneak', true);
                    wasSneaking = true;
                    return;
                }
            }
        }
        wasSneaking = bot.getControlState('sneak');
    };
    // one handler for the two, so that the second does not run in a tick where the first threw, as it always was
    onTick(bot, 'hazard guards', () => {
        if (!reflexOn(bot, 'self_preservation')) return;
        lavaGuard();
        edgeSneakGuard();
    }, { quiet: true }); // a chunk not loaded: nothing to guard against
}
