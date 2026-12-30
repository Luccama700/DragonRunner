import * as skills from './library/skills.js';
import * as world from './library/world.js';
import * as mc from '../utils/mcdata.js';
import { seesBot } from './reflexes.js';
import * as escape from './library/escape.js';
import { Vec3 } from 'vec3';
import { noMeleeHere, insteadOfMelee } from './library/lava_fight.js';
import { say, execute } from './modes.js'; // (modes.js imports this file too: neither uses the other until a mode updates)

/**
 * (r3) The arrows that the modes do not spend: the crystals of the End need a bow, and arrows are hard to come by. With
 * this many arrows or fewer, self_defense and aggression draw the bow only at a ghast or a blaze that has hurt the bot in
 * the last seconds, since a sword can not reach those. An archer or a walker is left to the sword, or the bot gets out of
 * its sight. Above the reserve they shoot as before. What the model itself asks for (a command, its code) is not held back.
 */
export const ARROW_RESERVE = 30;
const HURT_MS = 5000;

/** The arrows the bot carries, the off hand too. */
export function arrowsCarried(bot) {
    const off = bot.inventory?.slots?.[45];
    return (bot.inventory?.items() ?? []).filter(item => item.name.includes('arrow')).reduce((sum, item) => sum + item.count, 0) + (off?.name?.includes('arrow') ? off.count : 0);
}

/** Whether the modes may shoot at this mob, with the arrows the bot has: above the reserve anything, else only a ghast or a blaze that is hurting it. */
export function mayShootAt(bot, entity, now = Date.now()) {
    if (arrowsCarried(bot) > ARROW_RESERVE) return true;
    return (entity?.name === 'ghast' || entity?.name === 'blaze') && now - (bot.lastDamageTime ?? 0) < HURT_MS;
}

// (z1) What to do about the enemies around the bot is one decision, and three modes act on it:
//   self_preservation  gets the bot away: when it is too hurt to fight on, has nothing to fight with, or is shot
//                      at by what it can not answer
//   self_defense       answers from where the bot stands: hits what is in reach, shoots what is in sight. (Its
//                      reflexes, in reflexes.js, raise the shield, bat a fireball back and hit a phantom.)
//   aggression         goes to an enemy that there is a walk to and fights it, or builds up out of a pack's reach
// It is worked out once for each round of the modes, by whichever of them asks first, and the one it falls to
// claims it (`actOnCombat`, below). With a mode off, its part is not done: the bot with aggression off stays
// where it is and hits what comes to it, the bot with self_preservation off fights on however hurt. With
// self_defense off, aggression does the shooting too. A fight that has paused the modes (the skills pause
// self_defense and aggression together) is left alone by all three.
export const combat = {
    cornered_until: 0,
    strike_at: 0,
    tower_at: 0,
    action: '', // the action that was running at the last round, and since when
    action_since: 0,
    seen_at: [], // where the bot was at the last few rounds, to tell whether it is getting anywhere
    round: -1,
    plan: null,
    rests: new Map(), // key of a plan -> {began, ended, wait}: see rested

    /** True when a plan may run: the bot was hurt since it last ran, or its rest is over. */
    rested(plan, bot) {
        const last = plan.key && this.rests.get(plan.key);
        return !last || (bot.lastDamageTime ?? 0) > last.began || Date.now() >= last.ended + last.wait;
    },
    /** After a plan has run: how long it rests. Hurt meanwhile, it does not rest at all. */
    rest(plan, bot, began) {
        if (!plan.key) return;
        const last = this.rests.get(plan.key), now = Date.now();
        const again = last && now - last.ended < 180000;
        if (this.rests.size > 200) this.rests.clear();
        if ((bot.lastDamageTime ?? 0) > began) this.rests.delete(plan.key);
        else this.rests.set(plan.key, { began, ended: now, wait: again ? Math.min(60000, last.wait * 2) : 5000 });
    },
    by: null, // the mode that claimed the last plan: while it is at it, nothing new is decided

    async decide(agent) {
        const round = agent.bot.modes.round;
        if (this.round !== round) {
            this.round = round;
            this.plan = null;
            if (!this.by?.active) this.plan = await this.work(agent);
            if (this.plan && !this.rested(this.plan, agent.bot)) this.plan = null;
        }
        return this.plan;
    },

    /**
     * For a mode's update: what was decided, if it is this mode's to do, as {message, run}, and null if not. The
     * mode that claims it is taken to be doing it from here on: nothing new is decided until it is done.
     */
    async claim(mode, agent) {
        const plan = await this.decide(agent);
        if (!plan || plan.owner !== mode.name) return null;
        this.plan = null;
        this.by = mode;
        return {
            message: plan.message,
            run: async () => {
                agent.bot.in_combat = true; // for the action manager: this is a fight, whichever mode it runs as
                const began = Date.now();
                try { await plan.run(); } finally { agent.bot.in_combat = false; this.rest(plan, agent.bot, began); }
            },
        };
    },

    async work(agent) {
        const modes = agent.bot.modes;
        if (modes.isPaused('self_defense') || modes.isPaused('aggression')) return null;
        const defends = modes.isOn('self_defense'), goes = modes.isOn('aggression'), flees = modes.isOn('self_preservation');
        if (!defends && !goes) return null;
        const shooter = defends ? 'self_defense' : 'aggression';
        const bot = agent.bot;
        const now = Date.now();
        combat.seen_at = combat.seen_at.filter(seen => now - seen.time < 1500);
        const covered = combat.seen_at.length > 0 ? combat.seen_at[0].pos.distanceTo(bot.entity.position) : 0;
        const moving = covered > 1.5;
        combat.seen_at.push({ time: now, pos: bot.entity.position.clone() });

        // (from m5c) an archer need not be near or have a way to the bot to hurt it. with a bow, and nothing in
        // its face, an idle bot answers every archer that has it in sight
        const spare = arrowsCarried(bot) > ARROW_RESERVE; // (r3) see ARROW_RESERVE
        if (agent.isIdle() && skills.canShoot(bot) && spare && !world.getNearestEntityWhere(bot, entity => mc.isHostile(entity), 5)
            && !world.getNearestEntityWhere(bot, entity => entity.name === 'creeper', 7)
            && skills.archersInSight(bot, 32).length > 0 && !skills.walkerArrives(bot) && !skills.creeperComing(bot)) { // (y2e) not with a walker about to arrive, and a creeper on its way is shot first
            return { owner: shooter, message: 'Archers! Shooting back.', run: async () => {
                await skills.fightArchers(agent.bot, !goes);
            } };
        }

        // a ghast or a blaze in sight is shot at: a sword does not reach it, and it needs no way to the bot.
        // an idle bot answers any within range, a busy one when it is hit or the thing is near
        // (y2e) and an idle bot with a bow does not wait for what walks at it to arrive: it shoots it on its way,
        // a creeper first, and has the sword out when it is a few steps off
        const flyers = skills.canShoot(bot) ? skills.flyersInSight(bot, 48).filter(entity => mayShootAt(bot, entity, now)) : [];
        const walkers = skills.canShoot(bot) && agent.isIdle() && spare ? skills.walkersToShoot(bot) : [];
        if ((walkers.length || (flyers.length && (agent.isIdle() || now - bot.lastDamageTime < 5000 || flyers[0].position.distanceTo(bot.entity.position) < 24)))
            && !world.getNearestEntityWhere(bot, entity => mc.isHostile(entity) && !skills.isFlyer(entity), 5)
            && !world.getNearestEntityWhere(bot, entity => entity.name === 'creeper', 7)
            && !(agent.isIdle() && skills.canShoot(bot) && skills.walkerArrives(bot))) {
            const idle = agent.isIdle() && spare; // (r3) shootFlyers shoots what walks too only when told to
            return { owner: shooter, message: walkers.length ? `A ${walkers[0].name} coming! Shooting it on its way.` : `A ${flyers[0].name}! Shooting it down.`, run: async () => {
                await skills.shootFlyers(agent.bot, skills.RETREAT_HEALTH, idle);
            } };
        }

        // a pack of walkers, more than the bot should take on where it stands: three blocks up none of them
        // reaches it, and it reaches them. A busy bot is taken off its work for this: two piglins take an
        // unarmoured bot from full health to dead in under a second, and it used to work on until it was hit
        if (goes && now - (combat.tower_at ?? 0) > 4000 && skills.shouldTower(bot)) {
            combat.tower_at = now;
            return { owner: 'aggression', message: 'Too many to fight down here. Building up out of reach.', run: async () => {
                bot.towering = true; // (y2a) see self_preservation
                let how = 'failed';
                try { how = await skills.towerFight(agent.bot); } finally { bot.towering = false; }
                if ((how === 'failed' || how === 'fell' || how === 'hurt') && !(runFoes(bot).length && await runOff(bot) === 'away') && !inNether(bot)) await skills.avoidEnemies(agent.bot, 24, 15); // (r4) see the retreat below
                combat.tower_at = Date.now();
            } };
        }

        // (y1a) phantoms about and no bow: the sword is the answer, in the hand before one swoops. The reflex
        // that hits a phantom in reach hits with whatever is held
        if (agent.isIdle() && !skills.canShoot(bot) && skills.hasMeleeWeapon(bot) && !/sword|_axe/.test(bot.heldItem?.name ?? '')
            && world.getNearestEntityWhere(bot, entity => entity.name === 'phantom', 48)) {
            const items = bot.inventory.items();
            const weapon = skills.bestWeapon(bot, false);
            if (weapon) try { await bot.equip(weapon, 'hand'); } catch (err) { /* next time */ }
        }

        // check any creeper within 6 blocks first (even if another mob is nearer), then nearest hostile, then an archer in sight
        // a slime or a magma cube that is not an enemy (skills.farCube: with aggression off, one that has not hurt
        // the bot) is swiped at in reach where the bot stands, whatever it is doing, and not gone after
        const cube = world.getNearestEntityWhere(bot, entity => (entity.name === 'slime' || entity.name === 'magma_cube') && skills.farCube(bot, entity), 3.2);
        if (cube && now - combat.strike_at >= 600 && !noMeleeHere(bot, cube)) { // (r4) not a magma cube in the Nether, nor beside lava
            combat.strike_at = now;
            await strike(bot, cube);
        }

        const near_creeper = world.getNearestEntityWhere(bot, entity => entity.name === 'creeper', 6);
        // a blaze shoots from far further than 16, from a platform there is no way to. An idle bot that has just
        // been hit looks that far for what did it, and gets out of its sight (with a bow it was shot at above)
        const near_archer = skills.archerInSight(bot, 16);
        const far_shooter = !near_archer && agent.isIdle() && now - bot.lastDamageTime < 5000 ? skills.archerInSight(bot, 40) : null;
        const archer_vis = near_archer ?? far_shooter;
        // (y1a) not a ghast or a phantom in the air: with no bow there is nothing to do about it but go on, and
        // "getting away" from a ghast that shoots 64 blocks took the bot off its bridge and back again each time
        // what is within 8 blocks is answered, and no further: going out to an enemy that is no danger where the
        // bot stands is a decision, and the model's. (y2e had an idle, armed bot go to what was within 24: it left
        // a house by its open door, and dug out of a shelter, to fight what could not reach it.)
        const seek = 8;
        const enemy = near_creeper ?? world.getNearestEntityWhere(bot, entity => mc.isHostile(entity) && !skills.aloft(bot, entity) && !skills.farCube(bot, entity) && entity.name !== 'phantom'
            && (entity.name !== 'creeper' || entity.position.distanceTo(bot.entity.position) < 8), seek) ?? archer_vis;
        if (!enemy) return null;
        // (from m5c) walled in, nothing reaches the bot. without a weapon, or hurt, it does not break out to fight
        // what stands outside (an enemy against the wall counts as a clear path, being within a block)
        const sheltered = skills.isSheltered(bot);
        if (sheltered && (!skills.hasMeleeWeapon(bot) || bot.health < 14)) return null;
        // walled in, it stays in whatever its health: it comes out when it is told to do something
        const come_out = false;
        if (agent.actions.currentActionLabel !== combat.action) {
            combat.action = agent.actions.currentActionLabel;
            combat.action_since = now;
        }
        const hurt = now - bot.lastDamageTime < 3000;
        const under_fire = hurt && !!archer_vis;
        // with no sword or axe, an archer or a creeper is not fought: the bot gets out of its sight or away
        // a busy bot is only taken off its work for that once it is hit or the enemy is close
        // (being cornered changes nothing here: fists do not get a bot out of that corner)
        const outmatched = skills.outmatched(bot, enemy) &&
            (agent.isIdle() || hurt || bot.entity.position.distanceTo(enemy.position) < 6);
        const bow_answer = !near_creeper && skills.canShoot(bot) && spare && skills.archersInSight(bot, 24).length > 0;
        // (y2a) not to a blaze that hangs over a drop: isClearPath calls a bridge built out to it a way, and the
        // bot left the bridge it was on to build one toward the blaze
        // (z1) and not by a way that is no walk: down a hole, down a ladder, over a gap, round by a long tunnel. The
        // pathfinder finds those, and a bot that took one to a pack was among them with no way back. What is at
        // the end of such a way comes to the bot or stays where it is (world.isEasyPath)
        const path_clear = outmatched ? true : enemy !== far_shooter && !skills.inMidAir(bot, enemy) && await world.isEasyPath(bot, enemy, enemy === archer_vis ? 3 : 1); // a far shooter is not walked to. (z1) an archer is dropped down to as before: it does not come to the bot
        const unreachable_archer = !outmatched && !bow_answer && !!archer_vis && enemy === archer_vis && !path_clear && (agent.isIdle() || hurt);
        const clear = outmatched || path_clear || (bow_answer && enemy === archer_vis) || unreachable_archer || come_out;
        // (y1a) A bot on its way somewhere goes on under fire, hitting what it passes, in two cases. At a run: it
        // is out of an archer's range in seconds and harder to hit than one that stops in the open to fight
        // three of them. And when there is no answer to the shooter (no bow, no way to it): "getting away"
        // then took the bot off its bridge and back on, again and again, in the shooter's sight all the while.
        // Not when it is badly hurt: then it gets away as before
        // (y2a) Badly hurt it goes on all the same when there is nowhere near to get out of their sight: the way
        // back is through the same fire, and a bot that turned round at 7 health died on it
        // (in an archer's sight, hit in the last seconds or not: the next arrow is on its way)
        // Going on is for a way that is a run. Where the next steps dig or build, the bot stands with its back
        // to an archer it could walk up to: that one is fought first, as base does. Hurt as well, with nowhere
        // to hide and no running on, the fight is all there is, as when cornered: going on, it died at the work
        const travelling = !!archer_vis && TRAVEL.includes(agent.actions.currentActionLabel);
        const slow_ahead = travelling && !unreachable_archer && !!bot.pathfinder.workAhead?.();
        const exposed = travelling && bot.health < skills.RETREAT_HEALTH && skills.nowhereToHide(bot);
        const stand = exposed && slow_ahead && !outmatched;
        if (stand) combat.cornered_until = Math.max(combat.cornered_until, now + 10000);
        const go_on = travelling && !slow_ahead && (bot.health >= skills.RETREAT_HEALTH ? under_fire && (covered > 3.5 || now - combat.action_since < 2500 || unreachable_archer) // (the walk may have only just begun)
            : exposed);
        // at the foot of its own shaft with a zombie on its head it can not get away: "getting away" from there took the
        // blows it needed to win from it, and it died one or two short of the zombie's end
        const boxed = !outmatched && enemy.name !== 'creeper' && skills.boxedIn(bot);
        const retreat = flees && clear && !boxed && (outmatched || (unreachable_archer && !go_on) || (bot.health < skills.RETREAT_HEALTH && now > combat.cornered_until && !go_on));
        // with a shield, a creeper is never passed by: a hit in passing only lights it, and walking on leaves the
        // blast at the bot's back. without a shield, a close or lit creeper is also stopped for so the bot backs off
        const off_hand = bot.inventory.slots[45];
        const has_shield = !!off_hand && off_hand.name.includes('shield');
        // (a bot at its work that does not go to its enemies leaves sooner, when the creeper has seen it: at 5 blocks
        // it is a second from lighting its fuse)
        const creeper = (!!near_creeper && (has_shield || bot.entity.position.distanceTo(near_creeper.position) < 5 || (near_creeper.metadata?.[16] ?? -1) > 0))
            || (enemy.name === 'creeper' && !goes && !has_shield && !moving && seesBot(bot, enemy));
        // a bot that is busy and getting somewhere keeps going for walkers, hitting in passing;
        // but under active arrow fire or near a creeper it responds immediately before dropping to critical health
        // (r4) a creeper within six blocks is the one enemy up there, behind rock too, and a zombie at arm's length was not hit once
        const at_hand = enemy.name !== 'creeper' ? enemy : fuseBurns(bot) ? null : atHand(bot)[0];
        if (!creeper && (!under_fire || go_on) && !retreat && !stand && !agent.isIdle() && (go_on || moving || !hurt || now - combat.action_since < 2000)) {
            if (at_hand && now - combat.strike_at >= 600 && bot.entity.position.distanceTo(at_hand.position) < 3.2 && !noMeleeHere(bot, at_hand)) {
                combat.strike_at = now;
                await strike(bot, at_hand);
            }
            return null;
        }
        if (retreat) {
            // fighting on at low health is how most deaths happen, so get away and recover instead
            // the reason said is the one it is: a healthy bot that could not get to a blaze said it was too hurt
            const why = outmatched ? `Nothing to fight a ${enemy.name} with, getting away!`
                : enemy === far_shooter ? `A ${enemy.name} is shooting at me from far off, getting out of its sight!`
                : bot.health < skills.RETREAT_HEALTH ? `Too hurt to fight, getting away from the ${enemy.name}!`
                : `No way to get to the ${enemy.name} that is shooting at me, getting out of its sight!`;
            return { owner: 'self_preservation', message: why, key: unreachable_archer || inNether(bot) ? `away from ${enemy.id}` : null, run: async () => {
                // (r4) from what walks, by the keys over seen solid ground first: avoidEnemies walks with plain pathfinding, beside lava too
                if (!arrowsNear(bot) && !String(bot.game?.dimension).includes('end') && runFoes(bot).length && await runOff(bot) === 'away') return;
                // and in the Nether that walk is not taken at all: with no safe way to run it stays and fights, or the last resort shuts it in
                if (inNether(bot)) { if (!outmatched) combat.cornered_until = Date.now() + 30000; return; }
                const escaped = await skills.avoidEnemies(agent.bot, enemy === far_shooter ? 44 : 24, outmatched && agent.isIdle() ? 30 : 15);
                // with nowhere to run, fighting is all that is left. not for a bot with nothing to fight with:
                // it goes on keeping out of sight and out of reach
                if (!escaped && !outmatched && !unreachable_archer) combat.cornered_until = Date.now() + 30000;
            } };
        }
        if (!goes || (enemy.name === 'creeper' && String(bot.game?.dimension).includes('overworld'))) {
            // (r4) nor does it go to a creeper with aggression on: it walked and dug to one with a zombie at its side
            // (z1) the bot does not go to its enemies. A creeper about to blow up is got away from, and whatever
            // else has come within reach is hit from where the bot stands
            // With a shield the bot stays, and the shield goes up to the blast (watchProjectiles in reflexes.js)
            // (r4) but not with somebody at arm's length while no fuse burns: running, it took his blows in the back
            // and from behind rock it lights no fuse: from there it is not run from, which ended the work for eight seconds in a shaft
            const unseen = String(bot.game?.dimension).includes('overworld') && near_creeper && !seesBot(bot, near_creeper);
            if (creeper && flees && !has_shield && !at_hand && !unseen)
                return { owner: 'self_preservation', message: 'A creeper! Getting away from it.', run: async () => {
                    await skills.avoidEnemies(agent.bot, 12, 8, wallOff(agent.bot));
                } };
            if (at_hand && bot.entity.position.distanceTo(at_hand.position) < 3.4 && now - combat.strike_at >= 600 && !noMeleeHere(bot, at_hand)) {
                combat.strike_at = now;
                await strike(bot, at_hand);
            }
            return null;
        }
        // (r4) not by hand beside lava or at an edge in the Nether (lava_fight.js): back to safe ground, or walled off, or round it
        const no_melee = noMeleeHere(bot, enemy);
        if (no_melee) {
            const close = bot.entity.position.distanceTo(enemy.position) < 5 || hurt;
            if (!close || !flees) return null; // it goes on with its work, and round
            return { owner: 'self_preservation', message: `No fight by hand with the ${enemy.name} here (${no_melee}): stepping back.`, key: `no melee ${enemy.id}`, run: async () => {
                const how = await insteadOfMelee({
                    stepBack: async () => runFoes(bot).length > 0 && await runOff(bot) === 'away',
                    canWall: () => escape.canClose(bot),
                    wallOff: async () => !!(await escape.breakOff(bot, { why: `a ${enemy.name} beside lava or a drop` }))?.closed,
                });
                agent.bot.modes.behavior_log += `Did not fight the ${enemy.name} by hand: ${no_melee}. ${how === 'back' ? 'Stepped back to safe ground' : how === 'walled' ? 'Walled it off' : 'No safe ground behind and nothing to wall with: go round it, or shoot it'}.\n`;
            } };
        }
        if (clear || creeper) {
            const cornered = Date.now() <= combat.cornered_until;
            return { owner: 'aggression', message: `Fighting ${enemy.name}!`, run: async () => {
                // (y2e) as far as the one there is a way to, and no further: the next is looked at when this is done
                await skills.defendSelf(agent.bot, Math.max(8, Math.min(seek, Math.ceil(bot.entity.position.distanceTo(enemy.position)) + 1)), cornered ? 0 : skills.RETREAT_HEALTH);
                combat.action = null; // whatever runs next is new, even the same action given again
            } };
        }
        return null;
    },
};

/** For the update of a mode that has a part in combat: does what was decided if it is this mode's to do. True when it was. */
export async function actOnCombat(mode, agent) {
    const plan = await combat.claim(mode, agent);
    if (!plan) return false;
    if (plan.message) say(agent, plan.message);
    execute(mode, agent, plan.run);
    return true;
}

// ---- (r4) who stands at arm's length is fought before the work goes on ----
// Two bots died digging with a zombie beside them and a sword in the pack: hit in passing it is with the pickaxe, or not at
// all, and walls do not go where it stands. Only in the overworld: in the End and the Nether the fights have their own rules.

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const LEFT = /^(creeper|silverfish|warden)$/; // a creeper has its own answer, silverfish are openEndPortal's

/** The mobs at arm's length that a sword settles, the nearest first. None without a sword or an axe, and none outside the overworld. */
export function atHand(bot) {
    if (!String(bot.game?.dimension).includes('overworld') || !skills.hasMeleeWeapon(bot)) return [];
    return escape.threats(bot, 6).at_arm.filter(mob => !LEFT.test(mob.name));
}

/** Whether a creeper near enough to matter is about to blow up: that has the shield, the eyes and the legs. */
const fuseBurns = (bot) => Object.values(bot.entities ?? {}).some(e => e.name === 'creeper' && e.isValid !== false && (e.metadata?.[16] ?? -1) > 0
    && e.position.distanceTo(bot.entity.position) < 7);

/** Whether the last resort is better a fight than walls: one or two at arm's length. More than that are not fought, badly hurt. */
export function fightsAtLast(bot) {
    const mobs = atHand(bot);
    return mobs.length > 0 && mobs.length <= 2 && !fuseBurns(bot);
}

/**
 * Fights what is at arm's length from where the bot stands: a blow whenever the weapon is ready, the shield up in between. A
 * mob that was knocked back is waited for. True when nobody is left within a few blocks, false when it was called off or took too long.
 * @param {object} bot
 * @param {{stopped?: () => boolean, max_ms?: number}} options
 */
export async function standOff(bot, { stopped = () => bot.interrupt_code, max_ms = 10000 } = {}) {
    const start = Date.now();
    let up = false, near_since = start;
    const lower = () => { if (up) { up = false; bot.deactivateItem(); } };
    try {
        while (!stopped() && bot.health > 0 && Date.now() - start < max_ms && !fuseBurns(bot)) {
            const now = Date.now(), [mob] = atHand(bot);
            if (mob) near_since = now;
            const facing = mob ?? escape.threats(bot, 4).reach.find(e => !LEFT.test(e.name));
            if (!facing) return true;
            if (now - near_since > 2000) return false; // it stands there and does not come
            const weapon = skills.bestWeapon(bot, false);
            const ready = now - combat.strike_at >= (/sword/.test(weapon.name) ? 640 : 1150);
            if (mob && ready) {
                lower();
                if (bot.heldItem?.type !== weapon.type) await bot.equip(weapon, 'hand');
            }
            const aim = (mob && escape.inSight(bot, mob)) || facing.position.offset(0, 1, 0);
            await Promise.race([bot.lookAt(aim, true), wait(100)]);
            if (mob && ready && !stopped()) {
                combat.strike_at = Date.now();
                bot.attack(mob);
            }
            if (!up && /shield/.test(bot.inventory.slots?.[45]?.name ?? '')) { up = true; bot.activateItem(true); }
            await wait(50);
        }
        return false;
    } catch (err) {
        return false; // it died, or the hand was busy
    } finally { lower(); }
}

/** For a flight in the overworld that finds nowhere to run: walls round the bot, with a blow for who stands in the way. Null elsewhere, or with no blocks. */
const wallOff = (bot) => String(bot.game?.dimension).includes('overworld') && escape.canClose(bot) ? () => escape.wallIn(bot, { max_ms: 4000 }) : null;

/** Whether a dig waits: somebody at arm's length has just hurt the bot, and nobody else sees to it. */
function digWaits(bot) {
    if (!(bot.health > 0) || Date.now() - (bot.lastDamageTime ?? 0) > 3000 || bot.interrupt_code) return false;
    if (!bot.modes?.isOn('self_defense') || bot.modes.isPaused('self_defense')) return false;
    if (bot.in_combat || bot.in_duel || bot.breaking_off || bot.escaping || bot.towering || bot.shielding_creeper || bot.surfacing || bot.falling_to_water) return false;
    if (escape.afloat(bot)) return false;
    return atHand(bot).length > 0 && !fuseBurns(bot);
}

const BLAST = 4; // blocks: nearer than this a creeper with its fuse lit has the hands and the eyes of the bot to itself

/** A creeper with its fuse lit within a few blocks that sees the bot, in the overworld. */
export const blastNear = (bot) => String(bot.game?.dimension).includes('overworld') ? Object.values(bot.entities ?? {}).find(e => e.name === 'creeper' && e.isValid !== false
    && (e.metadata?.[16] ?? -1) > 0 && e.position.distanceTo(bot.entity.position) < BLAST && seesBot(bot, e)) ?? null : null;

/** Until no fuse burns beside the bot: it has blown up, or gone out. The reflex turns the shield to it meanwhile. */
async function blastOver(bot, stopped, max_ms = 4000) {
    for (const start = Date.now(); Date.now() - start < max_ms && blastNear(bot) && !stopped() && bot.health > 0;) await wait(50);
}

/**
 * Before a dig begins, of a command or of the pathfinder, it stands off who is hurting it. The command is not ended. Called
 * once for a bot. bot.standOff is the same by itself, for a skill that times its digs.
 * And no dig begins or goes on beside a creeper with its fuse lit: a dig takes the shield down and turns the bot away from it.
 * Two bots died so with the shield going up and down between the blocks. A dig that was under way ends as an aborted one.
 */
/**
 * (r4) A dig that ends. mineflayer's waits for the block to be told of as air, and when the server takes the bot to
 * another world in the middle of one (it stood in a portal) it stops listening for that and waits for ever: the dig can
 * not even be stopped then, since it counts as over. collectSmelted hung so for five minutes, digging up its furnace
 * beside the portal. Here a dig ends as an aborted one when the world changes, or when it has taken ten seconds more
 * than the block does.
 */
function endedDig(bot, dig_block, block, how) {
    return new Promise((resolve, reject) => {
        let over = false, time = 0;
        try { time = bot.digTime(block); } catch (err) { /* the dig says so itself */ }
        const end = (settle, value) => {
            if (over) return;
            over = true;
            clearTimeout(limit);
            bot.removeListener?.('respawn', gone);
            settle(value);
        };
        const giveUp = () => {
            if (over) return;
            end(reject, new Error('Digging aborted'));
            try { bot.stopDigging(); } catch (err) { /* it had ended */ }
        };
        const gone = () => giveUp();
        const limit = setTimeout(giveUp, (Number.isFinite(time) ? time : 0) + DIG_GRACE);
        bot.on?.('respawn', gone); // a change of dimension is one too
        dig_block(block, ...how).then(value => end(resolve, value), err => end(reject, err));
    });
}
const DIG_GRACE = 13000; // ms: three for the turn of the head, and ten for a server that is slow

export function guardDigs(bot) {
    const dig_block = bot.dig;
    const dig = async (block, ...how) => {
        let blast = false;
        const watch = setInterval(() => { if (!blast && bot.targetDigBlock && blastNear(bot)) { blast = true; try { bot.stopDigging(); } catch (err) { /* it had ended */ } } }, 50);
        try { return await endedDig(bot, dig_block, block, how); } finally { clearInterval(watch); }
    };
    bot.standOff = async (stopped = () => bot.interrupt_code) => { await blastOver(bot, stopped); if (digWaits(bot)) await standOff(bot, { stopped }); };
    bot.dig = async (block, ...how) => {
        if (digWaits(bot) || blastNear(bot)) {
            const held = bot.heldItem, stop = bot.stopDigging;
            let called_off = false;
            const callOff = () => { called_off = true; };
            bot.stopDigging = callOff; // whoever ends the dig meanwhile ends this
            const stopped = () => called_off || bot.interrupt_code;
            try { await blastOver(bot, stopped); if (digWaits(bot)) await standOff(bot, { stopped }); }
            finally { if (bot.stopDigging === callOff) bot.stopDigging = stop; }
            if (called_off || bot.interrupt_code || !(bot.health > 0)) throw new Error('Digging aborted');
            const tool = held && bot.heldItem?.type !== held.type && bot.inventory.items().find(item => item.type === held.type);
            if (tool) await bot.equip(tool, 'hand');
        }
        return await dig(block, ...how);
    };
}

// (y1a) the actions that are a walk to somewhere
export const TRAVEL = ['action:goTo', 'action:moveAway', 'action:goToSurface'];

/** One hit on a mob within reach, with the best weapon carried, without turning or stopping what the bot is doing. */
async function strike(bot, entity) {
    try {
        // the hand is left alone while the pathfinder digs or builds with it
        if (!bot.targetDigBlock && !bot.pathfinder.isBuilding()) {
            const items = bot.inventory.items();
            const weapon = skills.bestWeapon(bot, false);
            if (weapon && bot.heldItem?.type !== weapon.type) await bot.equip(weapon, 'hand');
        }
        bot.attack(entity);
    } catch (err) { /* the mob died or the hand was busy: there will be another chance */ }
}

// ---- (r4) running away ----
// Run 4.5: one bot stood at the end of its bridge while a piglin hit it into the lava, another was walled in with its
// obsidian. Under 12 health with a mob that sees it near, with a piglin near and no gold on, or with two or more near, the
// bot sprints off: by the keys, over ground it has seen and that is solid, never beside lava or a drop, until 16 blocks
// lie between them or none of them sees it. Sprint is 5.6 blocks a second, a wither skeleton walks 4.0. Shutting itself
// in is for where there is no such way. Not in the End: those fights and that edge have their own rules.

export const RUN_HEALTH = 12, RUN_NEAR = 8, RUN_CLEAR = 16;
const RUN_BAD = /lava|fire|magma|cactus|berry|wither_rose|powder_snow|cobweb/;
const wearsGold = (bot) => [5, 6, 7, 8].some(slot => /^golden_/.test(bot.inventory?.slots?.[slot]?.name ?? ''));

// not run from: archers and a witch (16 blocks in the open is no safety from those: out of their sight, or the walls, as before),
// a creeper (its own answer), silverfish (openEndPortal's)
const NOT_RUN_FROM = /^(skeleton|stray|bogged|pillager|witch|creeper|silverfish|warden)$/;
/** What walks and strikes within so many blocks, the nearest first. Not what flies: nobody outruns a ghast, and a fireball is hit back. */
export function runFoes(bot, within = RUN_CLEAR) {
    const pos = bot.entity.position;
    return Object.values(bot.entities ?? {}).filter(e => e && e !== bot.entity && e.isValid !== false && e.position && !skills.isFlyer(e) && e.name !== 'phantom' && !NOT_RUN_FROM.test(e.name)
        && mc.isHostile(e) && e.position.distanceTo(pos) < within).sort((a, b) => a.position.distanceTo(pos) - b.position.distanceTo(pos));
}

/**
 * Whether the bot runs, and why, or null.
 * @param {object} bot
 * @param {{fight_asked?: boolean, sees?: (bot: object, entity: object) => boolean}} [how] - fight_asked: the model asked for
 *   this fight, and two of them are no reason to leave it.
 */
export function runReason(bot, { fight_asked = false, sees = seesBot } = {}) {
    if (!(bot.health > 0) || ['creative', 'spectator'].includes(bot.game?.gameMode) || String(bot.game?.dimension).includes('end')) return null;
    const near = runFoes(bot, RUN_NEAR).filter(e => sees(bot, e));
    if (!near.length) return null;
    const piglin = near.find(e => e.name === 'piglin_brute' || (e.name === 'piglin' && !wearsGold(bot)));
    if (piglin) return piglin.name === 'piglin' ? 'a piglin near and no gold worn' : 'a piglin brute near';
    if (bot.health < RUN_HEALTH) return `health ${Math.round(bot.health)} and a ${near[0].name} near`;
    if (near.length >= 2 && !fight_asked) return `${near.length} mobs near, the nearest a ${near[0].name}`;
    return null;
}

/**
 * The way to run from them: of sixteen, the one that ends furthest from the nearest of them, over cells that are seen
 * (loaded), on solid ground, a step up or one down at most, with no lava and no drop of more than three in the cell or the
 * four beside it. So never along a one block bridge and never to an edge.
 * @param {(position: Vec3) => object|null} blockAt
 * @param {Vec3} pos - the bot.
 * @param {Vec3[]} foes
 * @returns {{yaw: number, gained: number, up: boolean}|null} null when no way gains two blocks. up: the next block is a step up.
 */
export function runWay(blockAt, pos, foes, blocks = 8) {
    if (!foes.length) return null;
    const at = (x, y, z) => blockAt(new Vec3(Math.floor(x), y, Math.floor(z)));
    const firm = (x, y, z) => { const block = at(x, y, z); return !!block && block.boundingBox === 'block' && !RUN_BAD.test(block.name); };
    const free = (x, y, z) => { const block = at(x, y, z); return !!block && block.boundingBox !== 'block' && !RUN_BAD.test(block.name) && !/water/.test(block.name); };
    const bad = (x, y, z) => { const block = at(x, y, z); return !block || RUN_BAD.test(block.name); };
    // a cell beside the way: a wall, or ground within three under it, and nothing that burns on the way down
    const beside = (x, y, z) => {
        if (bad(x, y, z)) return false;
        if (at(x, y, z).boundingBox === 'block') return true;
        for (let down = 1; down <= 3; down++) {
            if (bad(x, y - down, z)) return false;
            if (at(x, y - down, z).boundingBox === 'block') return true;
        }
        return false;
    };
    const nearest = (p) => Math.min(...foes.map(foe => foe.distanceTo(p)));
    const now = nearest(pos);
    let best = null;
    for (let i = 0; i < 16; i++) {
        const angle = i * Math.PI / 8;
        const dx = Math.cos(angle), dz = Math.sin(angle);
        let y = Math.floor(pos.y + 0.01), end = pos, up = false;
        for (let step = 0.5; step <= blocks; step += 0.5) {
            const x = pos.x + dx * step, z = pos.z + dz * step;
            const open = (dy) => [-0.3, 0.3].every(side => free(x - dz * side, y + dy, z + dx * side)); // both shoulders
            let ny = y;
            if (!open(0)) {
                if (!firm(x, y, z) || !open(1) || !open(2) || !free(end.x, y + 2, end.z)) break;
                ny = y + 1;
            } else if (!open(1)) break;
            else if (!firm(x, y - 1, z)) {
                if (!free(x, y - 1, z) || !firm(x, y - 2, z)) break;
                ny = y - 1;
            }
            // (not asked of the cell it stands in: from a rim it may run back onto firm ground)
            const own = Math.floor(x) === Math.floor(pos.x) && Math.floor(z) === Math.floor(pos.z);
            if (!own && ![[1, 0], [-1, 0], [0, 1], [0, -1]].every(([sx, sz]) => beside(x + sx, ny, z + sz))) break;
            const next = new Vec3(x, ny, z);
            if (nearest(next) < Math.min(now, nearest(end)) - 0.3) break; // not past one of them
            if (step <= 1 && ny > y) up = true;
            end = next;
            y = ny;
        }
        const gained = nearest(end) - now;
        if (gained >= 2 && (!best || gained > best.gained + 0.01)) best = { yaw: Math.atan2(-dx, -dz), gained, up };
    }
    return best;
}

/** Whether somebody with arrows has the bot in sight within so many blocks: across the open is no way from those. Not a blaze: in a fortress it runs all the same. */
export const arrowsNear = (bot, within = 24, sees = seesBot) => Object.values(bot.entities ?? {}).some(e => e && /^(skeleton|stray|bogged|pillager)$/.test(e.name) && e.isValid !== false
    && e.position.distanceTo(bot.entity.position) < within && sees(bot, e));
const inNether = (bot) => String(bot.game?.dimension).includes('nether');

/** A ghast's fireball near enough for the reflex that hits it back (reflexes.js): the keys are its own then. */
const ballNear = (bot) => Object.values(bot.entities ?? {}).some(e => e?.name === 'fireball' && e.isValid !== false && e.position && e.position.distanceTo(bot.entity.position) < 12);

/**
 * Sprints off by the keys, the way looked for anew every 50 ms. 'away': 16 blocks off, or out of their sight and 6 off.
 * 'no way': nowhere to run from here. 'stopped', 'time' otherwise.
 * @param {object} bot
 * @param {{stopped?: () => boolean, max_ms?: number}} options
 */
export async function runOff(bot, { stopped = () => bot.interrupt_code, max_ms = 15000 } = {}) {
    const start = Date.now();
    const release = () => { for (const key of ['forward', 'sprint', 'jump']) bot.setControlState(key, false); };
    bot.running_off = start;
    bot._fleeing = true; // one owner for a flight: "I'm dying", the meal, the witch and the stand-off at a bridge look at it
    let unseen_since = null, going = false, aloft = 0;
    try {
        bot.pathfinder?.setGoal(null);
        if (bot.targetDigBlock) bot.stopDigging();
        while (!stopped() && bot.health > 0 && Date.now() - start < max_ms) {
            const pos = bot.entity.position, now = Date.now();
            const foes = runFoes(bot, RUN_CLEAR);
            if (!foes.length) return 'away';
            if (!foes.some(e => seesBot(bot, e)) && foes[0].position.distanceTo(pos) >= 6) {
                unseen_since ??= now;
                if (now - unseen_since >= 500) return 'away';
            } else unseen_since = null;
            if (ballNear(bot)) { release(); await wait(100); continue; } // hitting it back comes first
            const way = runWay(position => bot.blockAt(position, false), pos, foes.map(e => e.position));
            if (!way) {
                // (r4) in the air too the speed goes: knocked up with no way on, it carried on toward whatever was there. And "no way" is
                // said on the ground only, or after half a second: one look from the top of a hop is not the end of the run
                release();
                bot.entity.velocity.x = 0; bot.entity.velocity.z = 0;
                if (bot.entity.onGround || ++aloft > 10) return 'no way';
                await wait(50);
                continue;
            }
            aloft = 0;
            // only now, with a way: crouched at the end of a bridge it stays crouched when there is none
            if (!going) { going = true; for (const key of ['back', 'left', 'right', 'sneak']) bot.setControlState(key, false); }
            bot.look(way.yaw, 0, true).catch(() => {});
            bot.setControlState('forward', true);
            bot.setControlState('sprint', true);
            bot.setControlState('jump', way.up || (!!bot.entity.isCollidedHorizontally && bot.entity.onGround));
            await wait(50);
        }
        return stopped() ? 'stopped' : 'time';
    } catch (err) {
        return 'stopped'; // it died
    } finally { release(); bot.running_off = 0; bot._fleeing = false; }
}
