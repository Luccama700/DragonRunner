import * as skills from './library/skills.js';
import * as world from './library/world.js';
import * as mc from '../utils/mcdata.js';
import settings from './settings.js'
import { actOnCombat, fightsAtLast, guardDigs, standOff, TRAVEL, runReason, runFoes, runWay, runOff, arrowsNear } from './combat.js';
import { seesBot } from './reflexes.js';
import { secondsToAir } from './library/rescue.js';
import * as escape from './library/escape.js';
import { watchMagma } from './library/closed.js';
import { hotNear, burntByLava } from './library/lava_fight.js';
import * as keepOff from './library/keep_off.js';
import pf from 'mineflayer-pathfinder';

const hasEffect = (bot, name) => Object.values(bot.entity.effects ?? {}).some(({ id }) => bot.registry?.effects?.[id]?.name === name);
const burning = (bot) => ((bot.entity.metadata?.[0] ?? 0) & 1) === 1;
const inEnd = (bot) => String(bot.game?.dimension).includes('end');

const AFTER_DRAGON_MS = 20000; // its last breath lies for 10 s; the cloud of a fireball for up to 30 s, and nothing waits for that
/**
 * (r4) Whether the dragon has just died and a cloud of its breath still lies about. The fight is over then and the bot is
 * idle, in a pit where the breath does not reach it: the picking up of an item led it out and through, 12 health for one.
 * Near is as far as items are gone for, 8 blocks, and one more: then no way to one leads through a cloud either.
 * While the dragon lives, and where none was seen to die, this is false. `memory` is the caller's own object.
 */
export function lastBreathLies(bot, memory, now = Date.now()) {
    const dragon = inEnd(bot) ? Object.values(bot.entities ?? {}).find(e => e.name === 'ender_dragon' && e.isValid !== false) : null;
    // killed while it sits it keeps its phase and has 0 health, killed in flight it is in phase 9 until it is gone
    if (dragon) memory.dragon_died = dragon.metadata?.[16] === 9 || dragon.metadata?.[9] <= 0 ? memory.dragon_died ?? now : null;
    else if (!inEnd(bot)) memory.dragon_died = null;
    if (!memory.dragon_died || now - memory.dragon_died > AFTER_DRAGON_MS) return false;
    return escape.clouds(bot, 9).length > 0;
}

/**
 * (r3) Whether to break off whatever runs and close in (escape.breakOff), and why, or null. Low health with harm about,
 * at BREAK_OFF_HEALTH, or CRITICAL_HEALTH inside a program that paused the mode. Poisoned in a fight at 12. And hit
 * high up in the End with an open side: that is where the dragon throws the bot off (run 2, death 5), so it closes in
 * there at any health. Not while something else that saves the bot has the keys.
 */
const meleeNear = (bot, within = 5) => Object.values(bot.entities ?? {}).some(e => e !== bot.entity && e.name !== 'ender_dragon' && (mc.isHostile(e) || e.name === 'enderman') && e.position.distanceTo(bot.entity.position) < within);
const enderNear = (bot, within) => Object.values(bot.entities ?? {}).some(e => e.name === 'enderman' && e.position.distanceTo(bot.entity.position) < within);

export function breakOffReason(agent, mode) {
    const bot = agent.bot, now = Date.now();
    if (bot.breaking_off || bot.escaping || bot._fleeing || bot.in_duel || bot.towering || bot.shielding_creeper || bot.surfacing) return null;
    if (now - (mode.broke_off_at ?? 0) < 12000) return null;
    const hurt = now - (bot.lastDamageTime ?? 0) < 3000;
    // run 2, death 5: holding still on top of its own wall high over the island, the first blow threw it off
    if (!hurt && agent.actions.currentActionLabel === 'action:stay' && now - (mode.close_failed_at ?? 0) > 60000 && inEnd(bot) && bot.entity.onGround
        && escape.highUp(bot) && !escape.isClosed(bot) && escape.canClose(bot) && !meleeNear(bot)) return 'standing high up in the open in the End';
    if (!hurt) return null;
    // a command a player gave is theirs to end (wake.js): it is cut only when the bot is about to die
    const players = agent.actions.executing && agent.actions.currentActionLabel.startsWith('action:') && agent.wake && !agent.wake.handling();
    const limit = mode.vital_only || players ? escape.CRITICAL_HEALTH : escape.BREAK_OFF_HEALTH;
    const fighting = bot.in_combat || agent.actions.currentActionLabel === 'action:attack';
    // a fight that was asked for breaks off and walls in by itself when badly hurt (attackEntity): only poison is news to it
    const own_care = ['action:attack', 'action:fightDragon', 'action:destroyCrystals'].includes(agent.actions.currentActionLabel);
    let why = null;
    // after one that could not close the bot in, the old flight has the next half minute
    const failed_lately = now - (mode.close_failed_at ?? 0) < 30000;
    // a mob at arm's length is fought, not built against: with a zombie on it the bot could not close in, and the model's
    // attack waited for the break-off (zombie_furnace: 1 of 8 against 9 of 10). Under CRITICAL_HEALTH it breaks off all the same
    const melee = (meleeNear(bot, 4) || enderNear(bot, 12)) && bot.health > escape.CRITICAL_HEALTH; // endermen come and go by teleport
    // (r4) one hit with nobody about (a fall, a fire, a scene's own damage) walls nothing in: run46 shut itself in before any mob was there,
    // and could not run when they came. Somebody near, or the second hit within 8 s (an arrow from out of sight), as before
    const harm = escape.mobAbout(bot) || (escape.hitsIn(bot, 8000) ?? 2) >= 2;
    if (bot.health <= limit && harm && !own_care && !failed_lately && !melee) why = `health ${Math.round(bot.health)}`;
    else if (!mode.vital_only && fighting && bot.health <= 12 && hasEffect(bot, 'Poison')) why = 'poisoned in a fight';
    // the dragon, a fireball, its breath. Not an enderman or another mob at arm's length: that is a fight (self_defense), and
    // one that stood still to build on a bridge over the void was thrown off it by the blows (end_arrival)
    else if (inEnd(bot) && escape.highUp(bot) && !escape.isClosed(bot) && !meleeNear(bot)) why = 'hit high up in the End';
    if (!why) return null;
    if (escape.isClosed(bot) && bot.food >= 18 && !escape.threats(bot).at_arm.length) return null; // closed in already with nothing in there, and health comes back by itself
    // with nothing to close in with, on low ground, the old flight ("I'm dying") is left to do it
    if (!escape.isClosed(bot) && !escape.canClose(bot) && !escape.highUp(bot)) return null;
    return why;
}

// what see to the bot's health themselves, or are the answer to low health: the last resort leaves them their last blow
const CARED = ['action:attack', 'action:fightDragon', 'action:bombDragon', 'action:destroyCrystals', 'action:nether', 'action:moveAway', 'action:consume'];

/**
 * (r4) The part of self_preservation that nothing switches off: not setMode, not a pause, not a program. In run 3 the
 * model turned the mode off to be left alone in a fight, its program ended, and the bot stood at 8 health beside a mob and
 * was killed while the model thought. True when it has taken over. See escape.lastResortReason for when that is.
 */
function lastResort(mode, agent) {
    const { bot, actions } = agent, now = Date.now();
    if (!agent.isIdle()) mode.idle_since = null;
    else mode.idle_since ??= now;
    if (now < (mode.resort_again ?? 0)) return false;
    const label = actions.currentActionLabel;
    const why = escape.lastResortReason(bot, {
        cared: CARED.includes(label) || label.startsWith('mode:') || !!bot.in_combat,
        idle_ms: mode.idle_since ? now - mode.idle_since + 1 : 0,
        defended: mode.on && modes_map.self_defense.on,
    });
    if (!why) return false;
    // (r4) running comes before walls and before the last blows: shut in it is only where there is no way to run
    if (runAway(mode, agent, why, true)) return true;
    // (r4) no wall goes where a zombie stands: with one or two at arm's length and a sword it kills those first, and shuts itself
    // in after that if it is still being hurt. Once it took too long the walls are tried
    if (now >= (mode.walls_until ?? 0) && fightsAtLast(bot)) {
        say(agent, `Last resort (${why}): hitting back at what is at arm's length.`).catch(() => {});
        bot.pathfinder?.setGoal(null);
        if (bot.targetDigBlock) bot.stopDigging();
        let ours = false, over = false;
        const fight = standOff(bot, { stopped: () => over || (ours && bot.interrupt_code) });
        execute(mode, agent, async () => { ours = true; if (!await fight) mode.walls_until = Date.now() + 10000; })
            .catch(() => {}).finally(() => { over = true; });
        return true;
    }
    say(agent, `Last resort (${why}): shutting myself in.`).catch(() => {});
    // it builds from this moment on. What ran before may take seconds to end, and digging and walking wait for that
    let ready = false, called_off = false;
    const work = escape.lastResort(bot, { why, ready: () => ready, stopped: () => called_off || (ready && bot.interrupt_code) })
        .catch(err => { console.error('Last resort:', err); return { closed: false }; });
    execute(mode, agent, async () => { ready = true; const { closed } = await work; mode.resort_again = Date.now() + (closed ? 1000 : 2000); })
        .catch(() => {}).finally(() => { called_off = true; });
    return true;
}

/**
 * (r4) moveAway for a reflex. What cuts a job also ends the job's care for lava and drops (withCare, skills.js), and the walk
 * of a reflex then went by the pathfinder's own rules. In the Nether it is kept off lava here (keep_off_lava, goToGoal).
 */
async function awayWithCare(bot, distance) {
    const nether = String(bot.game?.dimension).includes('nether'), kept = bot.keep_off_lava;
    if (nether) bot.keep_off_lava = true;
    try { return await skills.moveAway(bot, distance); } finally { if (nether) bot.keep_off_lava = kept; }
}

const FIGHT_ASKED = ['action:attack', 'action:fightDragon', 'action:destroyCrystals'];
/**
 * (r4) Sprints off from what walks and strikes (combat.js, runReason and runWay), and eats once it is away. True when it has
 * begun. False with no reason, and with no way to run over seen solid ground: then the stand-off, the fight and the walls
 * are what is left, as before. `why`: the last resort's reason, which is one whatever runReason says.
 * canRun is the asking alone: the reason it would run for, or null.
 */
export function canRun(bot, { why = null, fight_asked = false, sees = seesBot } = {}) {
    if (bot.falling_to_water || bot.breaking_off || bot.escaping || bot.in_duel || bot.towering || bot.shielding_creeper || bot.surfacing) return null;
    if (inEnd(bot) || bot.entity.isInLava || bot.entity.isInWater) return null;
    why ??= runReason(bot, { fight_asked, sees });
    if (!why) return null;
    if (escape.isClosed(bot) || skills.isSheltered(bot)) return null; // shut in already: nothing reaches it
    if (arrowsNear(bot, 24, sees)) return null; // not across the open under arrows: out of its sight or behind walls, as before
    const foes = runFoes(bot);
    if (!foes.length || !runWay(position => bot.blockAt(position, false), bot.entity.position, foes.map(e => e.position))) return null;
    return why;
}

/** (r4) Whether one of those it would run from has the bot in sight: then the run comes before the cell. Out of their sight it may sit and eat. */
export const foeSees = (bot, sees = seesBot) => runFoes(bot).some(e => sees(bot, e));

/**
 * `before_walls`: asked by what would shut the bot in. Then the second between two runs does not count, only the four after
 * "no way": in that second the walls went up with a way open.
 */
function runAway(mode, agent, why = null, before_walls = false) {
    const bot = agent.bot, now = Date.now();
    if (bot.running_off || bot._fleeing || now < ((before_walls ? mode.no_way_until : mode.run_again) ?? 0)) return false;
    why = canRun(bot, { why, fight_asked: FIGHT_ASKED.includes(agent.actions.currentActionLabel) });
    if (!why) return false;
    say(agent, `Running away (${why}).`).catch(() => {});
    execute(mode, agent, async () => {
        const from = bot.entity.position.clone();
        const how = await runOff(bot);
        // for the job that was cut and for the model: where it is now, so that nothing goes on from where it was
        const at = bot.entity.position.floored();
        skills.log(bot, `Ran away (${why}): ${how === 'away' ? 'out of their reach' : how === 'no way' ? 'no safe way on from here' : 'not away yet'}, now at (${at.x}, ${at.y}, ${at.z}), ${Math.round(bot.entity.position.distanceTo(from))} blocks from where you were. Plan the way anew from here.`);
        // cornered on the way, the walls and the fight get their turn at once; away, it may run again as soon as they come
        mode.run_again = Date.now() + (how === 'no way' ? 4000 : 1000);
        if (how === 'no way') mode.no_way_until = mode.run_again;
        if (how === 'away' && bot.health < 20 && !bot.interrupt_code) await skills.eatToHeal(bot);
    }).catch(() => {});
    return true;
}

const GO_FOR_MS = 8000;
/**
 * (r4) Goes for a mob, and lets go of it when that has cost too much or takes too long: while a mode acts nobody else looks
 * after the bot, and one ran after a witch for 20 s, from 19 health to 3.
 */
async function goFor(bot, mob) {
    const began = Date.now();
    let enough = false;
    const watch = setInterval(() => {
        if (enough || bot.interrupt_code || (bot.health > escape.BREAK_OFF_HEALTH && Date.now() - began < GO_FOR_MS)) return;
        enough = bot.interrupt_code = true;
    }, 100);
    try { await skills.attackEntity(bot, mob); } finally { clearInterval(watch); }
    if (!enough) return;
    bot.interrupt_code = false;
    await escape.breakOff(bot, { why: `going for the ${mob.name} ${bot.health > escape.BREAK_OFF_HEALTH ? 'took too long' : 'cost too much'}` });
}

const WATER_AIR = 14; // of 20: what is left lasts ten seconds, and water that is taken away runs off in two or three
/**
 * (r4) Under the bot's own water the water goes, and not the bot, whatever runs and whatever mode is off. Ends nothing. With
 * mobs about it does not wait for the air to run low: it floated up out of its cover to them long before that.
 */
function ownWater(mode, bot) {
    if (!(bot.health > 0) || mode.taking_water || Date.now() < (mode.water_again ?? 0)) return;
    if (!(bot.oxygenLevel < WATER_AIR) && !escape.harmAbout(bot)) return;
    if (!skills.isWaterBlock(bot.blockAt(bot.entity.position.offset(0, 1.62, 0)))) return;
    mode.taking_water = true;
    escape.takeWater(bot).then(async (taken) => {
        if (!taken) return;
        bot.setControlState('jump', false);
        await new Promise(resolve => setTimeout(resolve, 1500)); // it runs off, and the bot sinks with it
    }).catch(() => {}).finally(() => { mode.taking_water = false; mode.water_again = Date.now() + 1000; });
}

/**
 * The way to air, and staying above water. (r4) Neither setMode nor a pause nor a program turns it off: with the mode off
 * nothing swam for the bot. A command that has the mode paused keeps the keys as long as the air lasts, since it may mean
 * to be down there. True when it has taken over, or when what runs is seeing to the air itself.
 */
/**
 * (r4) Whether a reflex gives way to the command it would cut: it cut the same one three times within six blocks of here in the last five
 * minutes, and no health was lost in between. Not with the air nearly gone (under 3), and not for anything but a command of the model.
 * Each call that says no counts as one cut, those within three seconds as the same one. Health lost, another place or a long while begin the count anew.
 */
export function yieldsTo(cuts, { label, at, health, air = 20, now = Date.now() }) {
    if (!String(label ?? '').startsWith('action:') || air < 3) return false;
    const old = cuts.get(label);
    if (!old || now - old.since > 300000 || Math.hypot(at.x - old.at.x, at.y - old.at.y, at.z - old.at.z) > 6 || health < old.health - 0.5) {
        cuts.set(label, { at: { x: at.x, y: at.y, z: at.z }, health, count: 1, since: now, last: now });
        return false;
    }
    if (now - old.last < 3000) return false; // the same cut, still on its way
    old.last = now;
    if (old.count < 3) { old.count++; return false; }
    return true;
}

function breathe(mode, agent, whole = true) {
    const { bot } = agent, idle = agent.isIdle(), air = bot.oxygenLevel;
    const wet = (dy) => skills.isWaterBlock(bot.blockAt(bot.entity.position.offset(0, dy, 0)));
    const head_wet = wet(1.62), above_wet = head_wet || wet(1);
    // with the mode off nobody else lets go of the key it is held up by
    if (mode.holds_up && (!above_wet || !idle)) { mode.holds_up = false; bot.setControlState('jump', false); }
    // how little air is too little depends on the way to the next. under a roof, a bot that swam twelve blocks in
    // on 13 of its 20 has 5 left for the twelve blocks out (seen: drowned four blocks short of the air it
    // was making for). so the air must cover the quickest way there is to any (rescue.js), with 3 seconds
    // over. at least 8 as before, at most 16. Where the head was last out is no measure: it may have flooded
    let low = 8;
    if (above_wet && air !== undefined && air < 16 && !skills.waterOpensAbove(bot)) {
        const seconds = secondsToAir(bot);
        low = seconds === null ? 12 : Math.min(16, Math.max(8, Math.ceil((seconds + 3) / 0.75)));
    }
    // (z1) and under open water it depends on how deep the bot is. A bot hunting fish twenty blocks down, with
    // the surface straight above it, was pulled out at 8 as if it were one block under: it drowned on the
    // way up. The air must cover the climb, at 1.8 blocks a second with 2 seconds over
    if (above_wet && air !== undefined && air < 16 && low === 8) {
        const depth = skills.waterDepthAbove(bot);
        if (depth > 5) low = Math.min(16, Math.max(8, Math.ceil((depth / 1.8 + 2) / 0.75)));
    }
    const short_of_air = air !== undefined && (air < low || (idle && head_wet && air < 14));
    if (above_wet && !short_of_air && !mode.taking_water && (whole || idle) && !bot.pathfinder.goal && !bot.targetDigBlock && !bot._miningBlock && agent.actions.currentActionLabel !== 'action:attack') {
        // floats, and goes on to the rest: this ended the round here, and a bot hit by a drowned neither fled, ate nor fought
        // does not call execute so does not interrupt other actions
        // not during a dig or landing: it would lift the bot off the bottom, and off the ground a dig takes five times as long
        // (z1) nor during an attack: it is under water because what it is after is, and it has the keys itself
        bot.setControlState('jump', true);
        if (!whole) mode.holds_up = true;
    }
    if (above_wet && air !== undefined && air < low && bot.surfacing && Date.now() - bot.surfacing < 6000) {
        // the action is swimming to air itself. cutting in would only end it, and whoever gave the command
        // gives it again, which ends this mode's swim in turn: the two took turns and the bot drowned
        return true;
    }
    if (above_wet && air !== undefined && air >= 5 && bot.targetDigBlock && bot._digEndTime && bot._digEndTime - Date.now() <= 2000) {
        // a dig within 2s of finishing: let it finish before pulling out to breathe, as long as air >= 5
        return true;
    }
    if (above_wet && short_of_air) {
        // whatever the current action is doing under water, it is about to drown the bot.
        // with no action running there is nothing to lose by going sooner: floating up has not got the head
        // out in five seconds, so there is a roof over it and the air has to be looked for
        // (r4) the same command cut three times at the same place with no health lost: the fourth time it is let go on, down to the last
        // of the air. goToSurface was cut 43 times of 43 in a flooded cave, ten seconds in, at 20 health, and the bot never left it
        if (!idle && yieldsTo(agent.air_cuts ??= new Map(), { label: agent.actions.currentActionLabel, at: bot.entity.position, health: bot.health, air })) {
            if (Date.now() - (mode.yield_told ?? 0) > 10000) { mode.yield_told = Date.now(); console.log(`self_preservation ${agent.name}: out of air at ${bot.entity.position.floored()} for the fourth time in ${agent.actions.currentActionLabel} with no health lost: it is let go on (air ${air})`); }
            return true;
        }
        say(agent, 'I\'m running out of air!');
        if (!idle && air < low) skills.nearlyDrowned(bot);
        execute(mode, agent, async () => {
            const surfaced = await skills.swimToSurface(bot);
            // nothing else to do: get out of the water, so the next thing does not start from in it
            if (surfaced && idle && bot.entity.isInWater && !bot.interrupt_code) await skills.swimToShore(bot);
        });
        return true;
    }
    return false;
}

/** What setMode adds for the two modes that keep the bot alive: what is gone with it off, and what stays. */
function whatStays(mode_name, on) {
    if (mode_name === 'self_defense' && !on) return ' Off with it: hitting back, the shield and batting fireballs back. The rest of self_preservation is not touched.';
    if (mode_name !== 'self_preservation' || on) return '';
    return ` Off with it: the alarm that stops a command of yours for a danger, eating and flight when hurt, and the reflexes at lava, edges and creepers.`
        + ` It STAYS ON whatever you set: a long fall is caught with a water bucket or a block, and with ${escape.LAST_RESORT_HEALTH} health or less (${escape.LAST_RESORT_CARED} in a fight you asked for), or losing it fast, and still being hurt, your body ends what runs, shuts itself in with any block it carries (in the overworld, with a sword or an axe, it first kills one or two mobs at arm's length), kills what is shut in with it, eats and heals. When nothing runs it does so sooner, also for a mob in your closed cell. In water it brings you up when your air runs low, and holds you up while nothing runs; walls it builds only out of the water.`
        + ' You need not switch it off to fight from a closed cell or through a slit: the alarm leaves that alone while nothing gets at you.';
}

export async function say(agent, message) {
    agent.bot.modes.behavior_log += message + '\n';
    agent.bot._last_say = message; // for the record of what came before a death
    if (agent.shut_up || !settings.narrate_behavior) return;
    agent.openChat(message);
}

// a mode is a function that is called every tick to respond immediately to the world
// it has the following fields:
// on: whether 'update' is called every tick
// active: whether an action has been triggered by the mode and hasn't yet finished
// paused: whether the mode is paused by another action that overrides the behavior (eg followplayer implements its own self defense)
// update: the function that is called every tick (if on is true)
// when a mode is active, it will trigger an action to be performed but won't wait for it to return output

// the order of this list matters! first modes will be prioritized
// while update functions are async, they should *not* be awaited longer than ~100ms as it will block the update loop
// to perform longer actions, use the execute function which won't block the update loop
// one leg of the way out of a spawner's zone: on foot and digging nothing, for 12 seconds at most
async function leaveWalk(bot, cell) {
    const moves = new pf.Movements(bot);
    moves.canDig = false;
    bot.pathfinder.setMovements(moves);
    let timer;
    try {
        await Promise.race([bot.pathfinder.goto(new pf.goals.GoalNear(cell.x, cell.y, cell.z, 1)), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('too long')), 12000); })]);
    } finally {
        clearTimeout(timer);
        bot.pathfinder.setGoal(null);
    }
}

const modes_list = [
    {
        name: 'self_preservation',
        description: 'Respond to drowning, burning, and damage at low health, and get away from enemies the bot should not fight. Interrupts all actions. Off, this stays: coming up for air, catching a fall, and badly hurt and still being hit the bot shuts itself in.',
        interrupts: ['all'],
        on: true,
        active: false,
        fall_blocks: ['sand', 'gravel', 'concrete_powder'], // includes matching substrings like 'sandstone' and 'red_sand'
        update: async function (agent) {
            const bot = agent.bot;
            // (r4) on magma it crouches at once, whatever else has the bot, in the overworld and the Nether (closed.js): begun here for every bot,
            // it was only on during getReadyForNether. It runs by itself, before any of the reflexes below
            watchMagma(bot);
            skills.ownAir(bot);
            skills.rememberDeaths(bot);
            keepOff.keepOffTick(bot);
            ownWater(this, bot);
            let block = bot.blockAt(bot.entity.position);
            let blockAbove = bot.blockAt(bot.entity.position.offset(0, 1, 0));
            if (!block) block = {name: 'air'}; // hacky fix when blocks are not loaded
            if (!blockAbove) blockAbove = {name: 'air'};
            // water is also every waterlogged block: a flooded cave is full of glow lichen, and a bot with its head in
            // one was taken to be in the air, by this mode and by swimToSurface, and drowned with nothing done about it
            const head_wet = skills.isWaterBlock(bot.blockAt(bot.entity.position.offset(0, 1.62, 0)));
            const above_wet = head_wet || skills.isWaterBlock(blockAbove);
            const air = bot.oxygenLevel;
            const idle = agent.isIdle();
            let break_why = null;
            let witch = null;
            // its edge in a stream beside it counts for the server, whatever the block under its middle is
            const lava_at = skills.touchesLava(bot);
            const in_water_or_fire = lava_at || (above_wet && air !== undefined && air < 8) || /lava|fire/.test(block.name) || /lava|fire/.test(blockAbove.name);
            if (!in_water_or_fire && !escape.inCloud(bot) && lastResort(this, agent)) return;
            // (r4) and before it is that far: a piglin with no gold on, two that strike, or under 12 health with one near
            if (!in_water_or_fire && !escape.inCloud(bot) && !this.vital_only && runAway(this, agent)) return;
            // (4.8.1) inside the zone of a spawner that is not for blazes it first goes back the way it came, before it eats or fights there.
            // Not while it is being hit: then the fight is on, and it is the reflexes'
            if (!in_water_or_fire && !above_wet && !this.vital_only && keepOff.shouldLeave(bot)) {
                execute(this, agent, async () => {
                    await keepOff.leaveZone(bot, (cell) => leaveWalk(bot, cell));
                });
                return;
            }
            break_why = breakOffReason(agent, this);
            if (process.env.WATER_DEBUG && (above_wet || air < 20) && Date.now() - (this.dbg || 0) > 1000) {
                this.dbg = Date.now();
                const p = bot.entity.position;
                const eye = bot.blockAt(p.offset(0, 1.62, 0));
                const cs = ['forward', 'back', 'left', 'right', 'jump', 'sneak', 'sprint'].filter(c => bot.getControlState(c)).join('+');
                console.log(`[water ${agent.name}] ${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)} air ${air} hp ${bot.health?.toFixed(0)} feet ${block.name} above ${blockAbove.name} eye ${eye?.name} head_wet ${head_wet} up2 ${bot.blockAt(p.offset(0, 2, 0))?.name} action ${agent.actions.currentActionLabel || '-'} idle ${idle} goal ${!!bot.pathfinder.goal} dig ${!!bot.targetDigBlock} surfacing ${bot.surfacing ? Date.now() - bot.surfacing : 0} keys ${cs} ground ${bot.entity.onGround}`);
            }
            if (breathe(this, agent)) {
                // the way to air comes before everything after it
            }
            else if (!this.vital_only && this.fall_blocks.some(name => blockAbove.name.includes(name))) {
                execute(this, agent, async () => {
                    // (r4) a step aside by the keys first, where there is room beside it: the walk away dug at a column of sand from below
                    if (!await escape.stepFromUnder(bot)) await awayWithCare(bot, 2);
                });
            }
            else if (lava_at || block.name === 'lava' || block.name === 'fire' ||
                blockAbove.name === 'lava' || blockAbove.name === 'fire') {
                say(agent, 'I\'m on fire!');
                // if you have a water bucket, use it
                const wet = !String(bot.game.dimension).includes('nether');
                let waterBucket = wet && bot.inventory.findInventoryItem('water_bucket');
                if (waterBucket && !lava_at && block.name !== 'lava' && blockAbove.name !== 'lava') {
                    execute(this, agent, async () => {
                        let success = await skills.placeBlock(bot, 'water_bucket', block.position.x, block.position.y, block.position.z);
                        if (success) say(agent, 'Placed some water, ahhhh that\'s better!');
                    });
                }
                else {
                    // the command that is cut short ends at once: a path that is only told to stop goes on to its next safe place,
                    // and in lava it did not get there for five seconds, in which nothing else could begin
                    bot.pathfinder.setGoal(null);
                    execute(this, agent, async () => {
                        // out of the lava first, by the controls: a path to water twenty blocks off takes longer
                        // to find than lava leaves, and the nearest water may be lying on the lava
                        if (lava_at || block.name === 'lava' || blockAbove.name === 'lava') await skills.escapeLava(bot);
                        let waterBucket = wet && bot.inventory.findInventoryItem('water_bucket');
                        if (waterBucket) {
                            // where it stands now: "block" is where it was in the lava, and going back there it burned on
                            const here = bot.entity.position.floored();
                            let success = await skills.placeBlock(bot, 'water_bucket', here.x, here.y, here.z);
                            if (success) {
                                say(agent, 'Placed some water, ahhhh that\'s better!');
                                return;
                            }
                        }
                        // water to put the fire out in, but not water that lies on lava or beside it: a pool where
                        // the two meet is where the bot caught fire, and going back into it killed it
                        const lavaNear = (position) => {
                            for (let dx = -2; dx <= 2; dx++) for (let dy = -3; dy <= 1; dy++) for (let dz = -2; dz <= 2; dz++)
                                if (bot.blockAt(position.offset(dx, dy, dz))?.name === 'lava') return true;
                            return false;
                        };
                        let nearestWater = world.getNearestBlocks(bot, ['water'], 20, 400).find(water => !lavaNear(water.position));
                        if (nearestWater) {
                            const pos = nearestWater.position;
                            let success = await skills.goToPosition(bot, pos.x, pos.y, pos.z, 0.2);
                            if (success) say(agent, 'Found some water, ahhhh that\'s better!');
                            return;
                        }
                        await awayWithCare(bot, 5);
                    });
                }
            }
            else if (escape.inCloud(bot)) {
                // (r3) the breath reflex has the keys (reflexes.js): nothing else until the bot is out of it
            }
            else if (burning(bot) && !bot.entity.isInLava && !String(bot.game.dimension).includes('nether') && bot.inventory.findInventoryItem('water_bucket')
                && bot.blockAt(bot.entity.position) // (r4) not before the world is there, right after a portal: it is looked at again
                && Date.now() - (this.doused_at ?? 0) > 3000 && !bot.breaking_off) {
                // (r3) alight with no fire under the feet (out of lava, a blaze, a fire arrow): water puts it out. The branch above
                // only looks at the blocks, and a bot that had left the lava burned on for seconds
                this.doused_at = Date.now();
                say(agent, 'Burning! Water.').catch(() => {});
                const here = bot.entity.position.floored();
                execute(this, agent, async () => { await skills.placeBlock(bot, 'water_bucket', here.x, here.y, here.z); }).catch(() => {});
            }
            else if (burning(bot) && !bot.entity.isInLava && String(bot.game.dimension).includes('nether') && !bot.breaking_off && !bot._fleeing
                && Date.now() - (this.burnt_at ?? 0) > 8000 && bot.blockAt(bot.entity.position) && hotNear(bot, bot.entity.position)) {
                // (r4) alight beside lava in the Nether, where no water puts it out: away from the lava first, then closed in and the meal.
                // One ate where it stood, beside what had set it alight, and burned from 18 to nothing
                this.burnt_at = Date.now();
                say(agent, 'Burning beside lava! Away from it first.').catch(() => {});
                execute(this, agent, async () => {
                    await burntByLava({
                        away: () => awayWithCare(bot, 6).catch(() => {}),
                        canClose: () => !bot.interrupt_code && skills.shouldEatToHeal(bot) && escape.canClose(bot),
                        closeIn: () => escape.breakOff(bot, { why: 'burnt beside lava' }),
                        eat: async () => { if (!bot.interrupt_code && skills.shouldEatToHeal(bot)) await skills.eatToHeal(bot); },
                    });
                }).catch(() => {});
            }
            else if (break_why && !inEnd(bot) && foeSees(bot) && runAway(this, agent, break_why, true)) {
                // (r4) hurt, and one of them has it in sight, and there is a way: it runs, also inside a program. The cell is for where
                // there is no way, and for eating out of their sight
            }
            else if (break_why) {
                // (r3) see breakOffReason. Also inside a program that paused this mode: then only at CRITICAL_HEALTH or high
                // up in the End, where nothing else would save it before the model answers
                this.broke_off_at = Date.now();
                const why = break_why;
                say(agent, `Breaking off (${why}): closing in.`).catch(() => {});
                const mode = this;
                execute(this, agent, async () => { const r = await escape.breakOff(bot, { why }); if (!r.closed) mode.close_failed_at = Date.now(); }).catch(() => {});
            }
            else if (this.vital_only) {
                // a program has paused it, for more than its life: see pauseFromCode
            }
            else if (Date.now() - (this.witch_at ?? 0) > 5000 && !bot.breaking_off && !bot._fleeing && !skills.isSheltered(bot)
                && (witch = world.getNearestEntityWhere(bot, entity => entity.name === 'witch' && seesBot(bot, entity), 12))) {
                // (r3) a witch throws poison, slowness and then harm, and armour does nothing against them: run 2 died of one
                // in 16 s while the model thought. It is killed at once while there is health for it (its potions only
                // reach 10 blocks, and running slowed takes long), else the bot closes in and eats. attackEntity breaks
                // off by itself when badly hurt
                this.witch_at = Date.now();
                // (r4) not through a crowd: the way to it goes past everybody's blows, and out of its sight it throws nothing
                const crowd = Object.values(bot.entities).filter(e => e !== witch && e.isValid !== false && mc.isHostile(e) && e.position.distanceTo(bot.entity.position) < 8).length >= 2;
                if (bot.health > escape.BREAK_OFF_HEALTH + 1 && skills.hasMeleeWeapon(bot) && !(crowd && escape.canClose(bot))) {
                    say(agent, 'A witch! Going for it before its next potion.').catch(() => {});
                    execute(this, agent, async () => { await goFor(bot, witch); }).catch(() => {});
                } else {
                    say(agent, `A witch, and ${crowd ? 'a crowd with it' : 'too hurt to fight it'}: closing in.`).catch(() => {});
                    execute(this, agent, async () => { await escape.breakOff(bot, { why: 'a witch' }); }).catch(() => {});
                }
            }
            else if (Date.now() - bot.lastDamageTime < 3000 && (bot.health < 5 || bot.lastDamageTaken >= bot.health) && !bot.in_duel && !bot._fleeing && !bot.shielding_creeper && !skills.isSheltered(bot) && !bot.towering && !(skills.boxedIn(bot) && skills.hasMeleeWeapon(bot)) && !(bot.no_break && skills.archerInSight(bot, 8))
                && !(TRAVEL.includes(agent.actions.currentActionLabel) && skills.nowhereToHide(bot))) { // (y2a) nor off a pillar it is building to get out of reach: a bot hit on its last jump up walked off the top into the pack. Nor out of a rush at an archer that attackEntity has chosen to see through. Nor off its way somewhere when it is shot at and there is nowhere to hide: it stood on its bridge and burned
                // (from m5c) not out of a fight with archers behind a shield, mid-creeper-block, or already walled in
                say(agent, 'I\'m dying!');
                execute(this, agent, async () => {
                    // (r4) from what walks, by the keys over seen solid ground first (runOff). The old walk to anywhere 20 blocks
                    // off is plain pathfinding: in the Nether it is kept off lava at least (keep_off_lava, goToGoal)
                    if (!inEnd(bot) && runFoes(bot).length && await runOff(bot) === 'away') return;
                    const nether = String(bot.game?.dimension).includes('nether');
                    // with an enemy within 12 that walk is avoidEnemies, which knows nothing of lava or drops: in the Nether the
                    // bot closes in instead, or stands and hits back
                    if (nether && world.getNearestEntityWhere(bot, entity => mc.isHostile(entity), 12)) {
                        if (escape.canClose(bot)) await escape.breakOff(bot, { why: 'dying, and no safe way to run' });
                        else await standOff(bot, { max_ms: 4000 });
                        return;
                    }
                    bot._fleeing = true;
                    try { await awayWithCare(bot, 20); } finally { bot._fleeing = false; }
                });
            }
            else if (skills.shouldEatToHeal(bot) && !bot.towering && !bot.breaking_off && !bot._fleeing && Date.now() - (this.ate_at ?? 0) > 6000 && !world.getNearestEntityWhere(bot, entity => mc.isHostile(entity), 3.5)
                && !(skills.archerInSight(bot, 24) && !(agent.actions.currentActionLabel === 'action:attack' && bot.health < 6))) { // (y1a) not in an archer's sight: a meal is 1.6 s standing still, and bots died at it three blocks from where they were going. (y2a) but in an attack under 6 health it eats all the same: a bot fought on at 2 health for ten seconds and died with bread in its pack
                // hurt, and not full enough for health to come back: eat at once, whatever is wasted. The
                // auto-eat waits for hunger to fall to where no food is lost, which is too late in a fight
                this.ate_at = Date.now();
                say(agent, 'Hurt. Eating to heal.');
                execute(this, agent, async () => {
                    await skills.eatToHeal(bot);
                });
            }
            else if (await actOnCombat(this, agent)) {
                // (z1) getting away from an enemy: see combat.js
            }
            else if (agent.isIdle() && !above_wet) {
                bot.clearControlStates(); // clear jump if not in danger or doing anything else
            }
        },
        /** What is left of it when it is off or paused. */
        always: function (agent) { ownWater(this, agent.bot); if (!breathe(this, agent, false)) lastResort(this, agent); }
    },
    {
        name: 'unstuck',
        description: 'Attempt to get unstuck when in the same place for a while. Interrupts some actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        prev_location: null,
        distance: 2,
        stuck_time: 0,
        last_time: Date.now(),
        max_stuck_time: 20,
        wait_time: 0, // the part of the time in one place that a command had said it would stand still for (declareWait)
        max_wait_time: 90, // with that, so long in all: a wait can be a mistake as well, and a bot that is stuck in one has to get out some time
        prev_dig_block: null,
        dig_time: 0, // seconds the dig in progress was going to take, at its slowest
        update: async function (agent) {
            // (y2a) nor when walled in with mobs about: after 20 s in its shelter the bot dug itself out into the arrows
            if (agent.isIdle() || (skills.isSheltered(agent.bot) && world.getNearestEntityWhere(agent.bot, entity => mc.isHostile(entity), 16))) { 
                this.prev_location = null;
                this.stuck_time = this.wait_time = 0;
                this.last_time = Date.now();
                return; // don't get stuck when idle
            }
            const bot = agent.bot;
            const cur_dig_block = bot.targetDigBlock;
            if (cur_dig_block && !this.prev_dig_block) {
                this.prev_dig_block = cur_dig_block;
            }
            if (this.prev_location && this.prev_location.distanceTo(bot.entity.position) < this.distance && cur_dig_block == this.prev_dig_block) {
                // a second at the most: while another mode acts or an action waits this does not look, and is no witness
                // (r4) a wait that was announced is not being stuck: it ended goToBed 19 s into its wait for the night
                const waits = Date.now() < (bot.declared_wait?.until ?? 0);
                this[waits ? 'wait_time' : 'stuck_time'] += Math.min(Date.now() - this.last_time, 1000) / 1000;
            }
            else {
                this.prev_location = bot.entity.position.clone();
                this.stuck_time = this.wait_time = 0;
                this.prev_dig_block = null;
            }
            // standing still to mine is not being stuck, for as long as the block takes. that time is fixed when the
            // dig starts, so what counts is the longest digTime gave while it lasted, not what it says now
            let max_stuck_time = this.max_stuck_time;
            if (!cur_dig_block || this.stuck_time === 0) this.dig_time = 0;
            if (cur_dig_block) {
                try {
                    this.dig_time = Math.max(this.dig_time, bot.digTime(cur_dig_block) / 1000);
                    max_stuck_time = Math.max(max_stuck_time, Math.min(this.dig_time * 1.5 + 5, 120));
                } catch (err) { /* keep the usual time */ }
            }
            if (this.stuck_time > max_stuck_time || this.stuck_time + this.wait_time > Math.max(this.max_wait_time, max_stuck_time)) {
                say(agent, 'I\'m stuck!');
                this.stuck_time = this.wait_time = 0;
                this.prev_location = null;
                this.last_time = Date.now();
                execute(this, agent, async () => {
                    // the kill is for a moveAway that does not end. one that throws, interrupted or with no path, has ended
                    const crashTimeout = setTimeout(() => { agent.cleanKill("Got stuck and couldn't get unstuck") }, 10000);
                    try {
                        await awayWithCare(bot, 5);
                    } finally {
                        clearTimeout(crashTimeout);
                    }
                    say(agent, 'I\'m free.');
                });
            }
            this.last_time = Date.now();
        },
        unpause: function () {
            this.prev_location = null;
            this.stuck_time = this.wait_time = 0;
            this.prev_dig_block = null;
            this.last_time = Date.now();
        }
    },
    {
        name: 'cowardice',
        description: 'Run away from enemies. Interrupts all actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        update: async function (agent) {
            const enemy = world.getNearestEntityWhere(agent.bot, entity => mc.isHostile(entity), 16);
            // (r4) not in the Nether: avoidEnemies walks with no care for lava or drops. Running away there is self_preservation's
            if (enemy && !String(agent.bot.game?.dimension).includes('nether') && (agent.bot.entity.position.distanceTo(enemy.position) < 6 || Date.now() - agent.bot.lastDamageTime < 3000 || await world.isClearPath(agent.bot, enemy))) { // close or just hurt counts without a clear way: an archer behind a low wall, a spider coming over one
                say(agent, `Aaa! A ${enemy.name.replace("_", " ")}!`);
                execute(this, agent, async () => {
                    await skills.avoidEnemies(agent.bot, 24);
                });
            }
        }
    },
    {
        // (z1) the defence that does not move the bot. See combat.js, and reflexes.js
        name: 'self_defense',
        description: 'Defend against enemies from where the bot stands: hit what comes within reach, shoot what is in sight, block with a shield. Does not go after them. Interrupts all actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        update: async function (agent) {
            await actOnCombat(this, agent);
        }
    },
    {
        name: 'aggression',
        description: 'Go after nearby enemies and attack them. Interrupts all actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        update: async function (agent) {
            await actOnCombat(this, agent);
        }
    },
    {
        name: 'hunting',
        description: 'Hunt nearby animals when idle.',
        interrupts: [],
        on: true,
        active: false,
        update: async function (agent) {
            const huntable = world.getNearestEntityWhere(agent.bot, entity => mc.isHuntable(entity), 8);
            if (huntable && await world.isClearPath(agent.bot, huntable)) {
                execute(this, agent, async () => {
                    say(agent, `Hunting ${huntable.name}!`);
                    await skills.attackEntity(agent.bot, huntable);
                });
            }
        }
    },
    {
        name: 'item_collecting',
        description: 'Collect nearby items when idle.',
        interrupts: [],
        on: true,
        active: false,

        wait: 2, // number of seconds to wait after noticing an item to pick it up
        update: async function (agent) {
            if (lastBreathLies(agent.bot, this)) { this.noticed_at = -1; return; }
            // the rule is skills.itemToCollect, which following uses too
            if (await skills.itemToCollect(agent.bot, this, this.wait)) {
                say(agent, `Picking up item!`);
                execute(this, agent, async () => {
                    await skills.pickupNearbyItems(agent.bot);
                });
            }
        }
    },
    {
        name: 'torch_placing',
        description: 'Place torches when idle and there are no torches nearby.',
        interrupts: [],
        on: true,
        active: false,
        cooldown: 5,
        last_place: Date.now(),
        update: function (agent) {
            if (world.shouldPlaceTorch(agent.bot)) {
                if (Date.now() - this.last_place < this.cooldown * 1000) return;
                execute(this, agent, async () => {
                    await skills.placeTorchHere(agent.bot);
                });
                this.last_place = Date.now();
            }
        }
    },
    {
        name: 'elbow_room',
        description: 'Move away from nearby players when idle.',
        interrupts: [],
        on: true,
        active: false,
        distance: 0.5,
        tries: 0,        // moves made since the bot last had room
        rests: 0,        // times it has given up in a row
        rest_until: 0,
        clear_since: 0,
        update: async function (agent) {
            const bot = agent.bot, now = Date.now();
            const player = world.getNearestEntityWhere(bot, entity => entity.type === 'player', this.distance);
            if (!player) {
                // room for five seconds: the moves worked
                if (!this.clear_since) this.clear_since = now;
                else if (now - this.clear_since > 5000) { this.tries = 0; this.rests = 0; }
                return;
            }
            this.clear_since = 0;
            if (now < this.rest_until) return;
            if (this.tries >= 3) {
                // three moves and still no room: something keeps putting them back together, running water or a
                // hole with no way out. It stays as it is for a while, longer each time, and other modes get a turn
                this.tries = 0;
                this.rest_until = now + Math.min(300000, 30000 * 2 ** this.rests++);
                return;
            }
            this.tries++;
            execute(this, agent, async () => {
                // wait a random amount of time to avoid identical movements with other bots. Of two, the one
                // whose name comes later waits a second more, so that one of them has moved before the other looks
                const wait_time = Math.random() * 1000 + (agent.name > (player.username ?? '') ? 1000 : 0);
                await new Promise(resolve => setTimeout(resolve, wait_time));
                if (player.position.distanceTo(bot.entity.position) < this.distance) {
                    // away from everyone close by, not into the next one
                    const crowd = Object.values(bot.entities).filter(entity => entity.type === 'player' && entity !== bot.entity
                        && entity !== player && entity.position.distanceTo(bot.entity.position) < 2);
                    await skills.moveAwayFromEntity(bot, player, this.distance, crowd);
                }
            });
        }
    },
    {
        name: 'door_closing',
        description: 'Shut doors, gates and trapdoors behind you after going through them, and go shut ones left open within 10 blocks when idle.',
        interrupts: ['all'], // it interrupts nothing: a door is shut in passing, with one packet, while the action goes on
        on: true,
        active: false,
        last: 0,
        last_look: 0,
        tried: new Map(),
        update: function (agent) {
            const bot = agent.bot;
            if (!skills.watchDoors(bot)) return;
            const now = Date.now();
            if (now - this.last < 200) return;
            this.last = now;
            const me = bot.entity.position;
            // how far something is from the middle of a doorway, on the level, and whether it is at its height
            const flat = (position, door) => Math.hypot(position.x - door.x - 0.5, position.z - door.z - 0.5);
            const level = (position, door) => Math.abs(position.y - door.y) < 2;
            const inCell = (position, door) => position.y < door.y + 0.9 && position.y + 1.8 > door.y + 0.1;
            const occupied = (door) => Object.values(bot.entities).some(entity => entity !== bot.entity && entity.position
                && ['player', 'mob', 'hostile', 'animal', 'passive'].includes(entity.type) && flat(entity.position, door) < 0.9 && level(entity.position, door));
            // what the bot opened is put back as it was, once the bot is through it
            for (const [key, door] of bot.doors_used) {
                const block = bot.blockAt(door.position);
                const open = block && skills.closable(block) ? block.getProperties().open : undefined;
                // as it was again, and done with: but not before it has been seen changed, since the server's word
                // that it opened comes a moment after the bot's use of it
                if (open !== undefined && open !== door.open) door.changed = true;
                const restored = open === door.open && (door.changed || now - door.at > 2000);
                if (open === undefined || restored || now - door.at > 60000 || door.tries >= 3) { bot.doors_used.delete(key); continue; }
                if (open === door.open) continue;
                // through it: seen in the doorway, or now on the other side of it from where it was opened. A bot at
                // a sprint is in a doorway for less time than passes between two looks
                // a trapdoor is gone through up or down: in it is the bot's body across its cell
                const trap = skills.isTrapdoor(block);
                const here = flat(me, door.position) < 0.8 && (trap ? inCell(me, door.position) : level(me, door.position));
                const side = trap ? (me.y + 0.9 - door.position.y - 0.5) * door.from.y
                    : (me.x - door.position.x - 0.5) * door.from.x + (me.z - door.position.z - 0.5) * door.from.z;
                // a bot on the ladder under a trapdoor has its head in the trapdoor's cell long before it is through
                if ((here && !trap) || side < 0) door.entered = true;
                if (here) continue;
                // not gone through yet: it is left open for the walk that opened it, for a while
                if (!door.entered && now - door.at < 8000) continue;
                if ((!trap && flat(me, door.position) < 1.1) || me.distanceTo(door.position.offset(0.5, 0.5, 0.5)) > 4.5 || now - door.sent < 600) continue;
                if (occupied(door.position)) continue;
                door.sent = now;
                door.tries++;
                bot._activateBlock(block).catch(() => {});
            }
            // and, with nothing else to do, a door, gate or trapdoor someone left standing open within reach is shut
            if (!agent.isIdle() || now - this.last_look < 2000) return;
            this.last_look = now;
            const doors = bot.findBlocks({ matching: skills.closable, maxDistance: 10, count: 32 });
            for (const position of doors) {
                const block = bot.blockAt(position);
                const key = position.toString();
                if (!block || bot.doors_used.has(key) || now - (this.tried.get(key) ?? 0) < 10000) continue;
                const properties = block.getProperties(), trap = skills.isTrapdoor(block), door = block.name.endsWith('_door');
                if (door && properties.half !== 'lower') continue;
                // a door's frame says whether it stands open (see skills.standsOpen): a gate's or a trapdoor's own word is taken
                if (door ? !skills.standsOpen(bot, block) : properties.open !== true) continue;
                if (trap ? flat(me, position) < 0.8 && inCell(me, position) : flat(me, position) < 1.1) continue;
                if (occupied(position)) continue;
                // within reach it is shut from where the bot stands: further off, the bot walks over to it first
                if (me.distanceTo(position.offset(0.5, 0.5, 0.5)) <= 4) {
                    this.tried.set(key, now);
                    bot._activateBlock(block).catch(() => {});
                    return;
                }
                this.tried.set(key, now + 50000); // a walk that fails is not tried again for a minute
                execute(this, agent, async () => {
                    await skills.goToPosition(bot, position.x, position.y, position.z, 3);
                    const there = bot.blockAt(position);
                    if (bot.interrupt_code || !there || !skills.closable(there) || there.getProperties().open !== true) return;
                    if (bot.entity.position.distanceTo(position.offset(0.5, 0.5, 0.5)) > 4.5 || occupied(position)) return;
                    await bot._activateBlock(there).catch(() => {});
                });
                return;
            }
        }
    },
    {
        name: 'idle_staring',
        description: 'Animation to look around at entities when idle, besides endermen.',
        interrupts: [],
        on: true,
        active: false,

        staring: false,
        last_entity: null,
        next_change: 0,
        update: function (agent) {
            const entity = agent.bot.nearestEntity();
            let entity_in_view = entity && entity.position.distanceTo(agent.bot.entity.position) < 10 && entity.name !== 'enderman';
            if (entity_in_view && entity !== this.last_entity) {
                this.staring = true;
                this.last_entity = entity;
                this.next_change = Date.now() + Math.random() * 1000 + 4000;
            }
            if (entity_in_view && this.staring) {
                let isbaby = entity.type !== 'player' && entity.metadata[16];
                let height = isbaby ? entity.height/2 : entity.height;
                agent.bot.lookAt(entity.position.offset(0, height, 0));
            }
            if (!entity_in_view)
                this.last_entity = null;
            if (Date.now() > this.next_change) {
                // look in random direction
                this.staring = Math.random() < 0.3;
                if (!this.staring) {
                    const yaw = Math.random() * Math.PI * 2;
                    const pitch = (Math.random() * Math.PI/2) - Math.PI/4;
                    agent.bot.look(yaw, pitch, false);
                }
                this.next_change = Date.now() + Math.random() * 10000 + 2000;
            }
        }
    },
    {
        name: 'cheat',
        description: 'Use cheats to instantly place blocks and teleport.',
        interrupts: [],
        on: false,
        active: false,
        update: function (agent) { /* do nothing */ }
    }
];

const LOOK_MS = 5000; // how long the round waits for one mode's look, while that mode does not act

export async function execute(mode, agent, func, timeout=-1) {
    // an idle mode that takes no action away does not end the goal loop: the model's answer used to be dropped
    // nor does a mode that cuts in while the model hears of a danger or answers to it (wake.js): it keeps its turn
    // nor one that cuts another mode, like the picking up of an item, which the model's answer has nothing to do with
    if (agent.self_prompter.isActive() && agent.actions.executing && agent.actions.currentActionLabel.startsWith('action:') && !agent.wake?.handling())
        agent.self_prompter.stopLoop();
    if (mode.interrupts?.includes('all')) agent.reflex_at = Date.now(); // not the picking up of an item, or a hunt
    let interrupted_action = agent.actions.currentActionLabel;
    const model_told = agent.wake?.listening > 0; // in the result of the command that is cut short
    mode.active = true;
    let code_return = await agent.actions.runAction(`mode:${mode.name}`, async () => {
        await func();
    }, { timeout });
    mode.active = false;
    console.log(`Mode ${mode.name} finished executing, code_return: ${code_return.message}`);

    let should_reprompt = 
        interrupted_action && // it interrupted a previous action
        !model_told &&
        !agent.actions.resume_func && // there is no resume function
        !agent.self_prompter.isActive() && // self prompting is not on
        !code_return.interrupted; // this mode action was not interrupted by something else

    if (should_reprompt) {
        // auto prompt to respond to the interruption
        let logs = agent.bot.modes.flushBehaviorLog();
        agent.handleMessage('system', `(AUTO MESSAGE)Your previous action '${interrupted_action}' was interrupted by ${mode.name}.
        Your behavior log: ${logs}\nRespond accordingly.`);
    }
}

let _agent = null;
const modes_map = {};
for (let mode of modes_list) {
    modes_map[mode.name] = mode;
}

class ModeController {
    /*
    SECURITY WARNING:
    ModesController must be reference isolated. Do not store references to external objects like `agent`.
    This object is accessible by LLM generated code, so any stored references are also accessible.
    This can be used to expose sensitive information by malicious prompters.
    */
    constructor() {
        this.behavior_log = '';
    }

    exists(mode_name) {
        return modes_map[mode_name] != null;
    }

    setOn(mode_name, on) {
        modes_map[mode_name].on = on;
    }

    isOn(mode_name) {
        return modes_map[mode_name].on;
    }

    /** What is gone and what stays when a mode is set so, for the model. '' when there is nothing to say. */
    whatStays(mode_name, on) {
        return whatStays(mode_name, on);
    }

    isPaused(mode_name) {
        return !!modes_map[mode_name].paused;
    }

    pause(mode_name) {
        modes_map[mode_name].paused = true;
    }

    /**
     * What a program of the model gets for pause (sandbox.js). It pauses self_preservation so that a blow or a meal does
     * not end its work, and most programs do; it still gets the bot to air, and out of lava and fire.
     */
    pauseFromCode(mode_name) {
        if (mode_name === 'self_preservation') modes_map[mode_name].vital_only = true;
        else this.pause(mode_name);
    }

    /**
     * For a skill that sees to the bot's health itself, like a flight: self_preservation keeps to air, lava and fire until
     * the function that this returns is called.
     */
    keepVital() {
        const mode = modes_map.self_preservation;
        const before = mode.vital_only;
        mode.vital_only = true;
        return () => { mode.vital_only = before; };
    }

    unpauseFromCode(mode_name) {
        modes_map[mode_name].vital_only = false;
        this.unpause(mode_name);
    }

    unpause(mode_name) {
        const mode = modes_map[mode_name];
        //if  unpause func is defined and mode is currently paused
        if (mode.unpause && mode.paused) {
            mode.unpause();
        }
        mode.paused = false;
    }

    unPauseAll() {
        for (let mode of modes_list) {
            if (mode.paused) console.log(`Unpausing mode ${mode.name}`);
            this.unpauseFromCode(mode.name);
        }
    }

    getMiniDocs() { // no descriptions
        let res = 'Agent Modes:';
        for (let mode of modes_list) {
            let on = mode.on ? 'ON' : 'OFF';
            res += `\n- ${mode.name}(${on})`;
        }
        return res;
    }

    // every mode as data, for the MindServer page
    getList() {
        return modes_list.map(mode => ({ name: mode.name, description: mode.description, on: !!mode.on }));
    }

    getDocs() {
        let res = 'Agent Modes:';
        for (let mode of modes_list) {
            let on = mode.on ? 'ON' : 'OFF';
            res += `\n- ${mode.name}(${on}): ${mode.description}`;
        }
        return res;
    }

    async update() {
        // an action is about to take over. a mode that started now would stand in line behind it and interrupt it
        // the moment it began, before it has a name, so the model would not be told. it can interrupt it once it runs
        if (_agent.actions.waiting) return;
        if (_agent.isIdle()) {
            this.unPauseAll();
        }
        this.round = (this.round ?? 0) + 1;
        for (let mode of modes_list) {
            let interruptible = mode.interrupts.some(i => i === 'all') || mode.interrupts.some(i => i === _agent.actions.currentActionLabel);
            const whole = mode.on && !mode.paused;
            // (r4) one whose last look has not come back is not begun again on top of it
            if ((whole || mode.always) && !mode.active && !mode.looking && (_agent.isIdle() || interruptible)) {
                // a mode that throws is passed over this time: the ones after it still run
                try {
                    await this._look(mode, whole ? mode.update(_agent) : mode.always(_agent));
                } catch (err) {
                    console.error(`Error in mode ${mode.name}:`, err);
                }
            }
            if (mode.active) break;
        }
    }

    /**
     * (r4) Waits for one mode's look, but not for ever: every mode, the wake and the goal come after this await, and one
     * that does not settle stopped them all. After LOOK_MS it is let go and the round goes on. It is not called off: when
     * it comes back the mode is looked at again. A mode that acts is waited for as before, since its action has the
     * net of every action (action_manager.js).
     */
    async _look(mode, work) {
        if (!work || typeof work.then !== 'function') return;
        let over = false, failed = null;
        const done = Promise.resolve(work).then(() => { over = true; }, (err) => { over = true; failed = err; });
        const limit = this.look_ms ?? LOOK_MS, began = Date.now();
        let waited = 0; // only the time it was not acting
        while (!over) {
            const before = Date.now();
            let timer;
            await Promise.race([done, new Promise(resolve => { timer = setTimeout(resolve, Math.min(250, limit)); })]);
            clearTimeout(timer);
            if (over) break;
            if (mode.active) waited = 0; else waited += Date.now() - before;
            if (waited >= limit) {
                console.warn(`LET GO: the mode ${mode.name} has not come back from its look in ${Math.round((Date.now() - began) / 1000)} s. The other modes go on without it.`);
                mode.looking = true;
                done.then(() => {
                    mode.looking = false;
                    console.warn(`The mode ${mode.name} came back from its look after ${Math.round((Date.now() - began) / 1000)} s${failed ? `, with an error: ${failed?.message ?? failed}` : ''}.`);
                });
                return;
            }
        }
        if (failed) throw failed;
    }

    flushBehaviorLog() {
        const log = this.behavior_log;
        this.behavior_log = '';
        return log;
    }

    getJson() {
        let res = {};
        for (let mode of modes_list) {
            res[mode.name] = mode.on;
        }
        return res;
    }

    loadJson(json) {
        for (let mode of modes_list) {
            if (json[mode.name] != undefined) {
                mode.on = json[mode.name];
            }
        }
    }
}

export function initModes(agent) {
    _agent = agent;
    // the mode controller is added to the bot object so it is accessible from anywhere the bot is used
    agent.bot.modes = new ModeController();
    escape.watchLosses(agent.bot);
    guardDigs(agent.bot);
    let modes_json = agent.prompter.getInitModes();
    if (modes_json) {
        agent.bot.modes.loadJson(modes_json);
    }
}
