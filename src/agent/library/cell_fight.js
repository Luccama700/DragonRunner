// (r4) The attack command from a closed cell, or one with a side open, with two or more walkers about. It used to walk out to
// them, and was among all of them at once. Here the cell is closed first; then one block at head height is opened on the side
// where they stand, and they are fought through that. A wall's thickness keeps them off: who stands behind it is 1.2 blocks
// from the bot's body and reaches 0.83, while the bot's own reach is 3 from its eyes. Only what is small enough gets in.
import Vec3 from 'vec3';
import * as mc from '../../utils/mcdata.js';
import * as skills from './skills.js'; // imports this file: only read inside functions
import { openings, wallIn, closeUp, inSight, blocksToClose, isClosed, afloat } from './escape.js';
import { lyingInWait } from './progress.js';

const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
const SHOOTERS = /^(skeleton|stray|bogged|pillager|blaze|ghast|witch|drowned|breeze|shulker)$/; // a slit is a line for them too
const NEAR = 8;        // blocks: who is further off is no part of this fight
const GAPS = 3;        // so many places open round the body, and it still is a cell (as in escape.js)
const SHUT_AT = 10;    // health
const HEAL_TO = 16;
const QUIET = 12000;   // ms without anybody in reach
const LONGEST = 120000;

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const solid = (bot, pos) => bot.blockAt(pos, false)?.boundingBox === 'block';
const cellOf = (bot) => bot.entity.position.offset(0, 0.01, 0).floored();
const slitOn = (cell, side) => cell.plus(side).offset(0, 1, 0);
const living = (e) => e.isValid !== false && !e.died_at && !(typeof e.metadata?.[9] === 'number' && e.metadata[9] <= 0);

/** The hostile mobs near the bot and about at its height, the nearest first. */
function foesOf(bot) {
    const me = bot.entity.position;
    return Object.values(bot.entities ?? {}).filter(e => e !== bot.entity && e.position && living(e) && mc.isHostile(e) && !mc.isHarmless(e)
        && Math.abs(e.position.y - me.y) < 3 && e.position.distanceTo(me) <= NEAR)
        .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
}
const walkersOf = (foes) => foes.filter(e => !SHOOTERS.test(e.name) && e.name !== 'creeper');

/** Where a slit is of use: open beyond it, so that somebody can stand there, no lava at it, and dug in a moment. */
function slitSides(bot, cell) {
    return SIDES.filter(side => {
        const slit = slitOn(cell, side), block = bot.blockAt(slit, false);
        if (solid(bot, slit.plus(side)) || !solid(bot, cell.offset(0, -1, 0))) return false;
        if ([...SIDES, new Vec3(0, 1, 0), new Vec3(0, -1, 0)].some(d => bot.blockAt(slit.plus(d), false)?.name === 'lava')) return false;
        return !solid(bot, slit) || (block.diggable !== false && !/obsidian|chest|furnace|spawner|ancient_debris|reinforced/.test(block.name));
    });
}

/** Whether an attack on this mob is fought from the cell the bot is in. Never in the End: there it is to come out. */
export function fightsFromCell(bot, entity) {
    if (String(bot.game?.dimension).includes('end') || SHOOTERS.test(entity.name) || entity.name === 'creeper') return false;
    if (entity.position.distanceTo(bot.entity.position) > NEAR || !skills.hasMeleeWeapon(bot) || afloat(bot)) return false;
    const open = openings(bot).length;
    if (open > GAPS || blocksToClose(bot).reduce((sum, item) => sum + item.count, 0) < open + 1) return false;
    return walkersOf(foesOf(bot)).length >= 2 && slitSides(bot, cellOf(bot)).length > 0;
}

/** The point to strike a mob at through what is open now, or null. An enderman is not looked at above the chest. */
const aimAt = (bot, e) => inSight(bot, e.name === 'enderman' ? { name: e.name, position: e.position, width: e.width, height: 1.9 } : e);

/** The middle of the cell: beside a wall the bot is nearer to who stands behind it, and in the way of a block. */
async function toMiddle(bot, cell) {
    const off = () => Math.hypot(cell.x + 0.5 - bot.entity.position.x, cell.z + 0.5 - bot.entity.position.z);
    if (off() <= 0.2) return;
    bot.setControlState('sneak', true);
    try {
        for (let i = 0; i < 16 && off() > 0.12 && !bot.interrupt_code; i++) {
            await Promise.race([bot.lookAt(new Vec3(cell.x + 0.5, bot.entity.position.y + 1.62, cell.z + 0.5), true), wait(100)]);
            bot.setControlState('forward', true);
            await wait(50);
        }
    } finally { bot.setControlState('forward', false); bot.setControlState('sneak', false); }
}

/**
 * Closes the cell and fights through a slit in it. Says in the output what came of it.
 * @returns {Promise<string>} 'interrupted'; 'open', the cell could not be kept closed; 'few', at most one is left about;
 *   'held', nobody comes to the slit; 'hurt', too hurt to go on. After the last two the bot is closed in.
 */
export async function fightFromCell(bot) {
    const cell = cellOf(bot), struck = new Set();
    let killed = 0;
    const onDead = (e) => { if (struck.delete(e?.id)) killed++; };
    bot.on('entityDead', onDead);
    bot.modes?.pause('unstuck');
    bot.pathfinder?.setGoal(null);
    bot.clearControlStates?.();
    let outcome = 'open';
    try {
        outcome = await lyingInWait(bot, 'them to come to the slit', LONGEST, () => fight(bot, cell, struck));
    } finally { bot.removeListener('entityDead', onDead); }
    if (outcome === 'interrupted') return outcome;
    const left = foesOf(bot), names = [...new Set(left.map(e => e.name))].join(', ');
    skills.log(bot, `Fought from the closed cell, through a slit at head height: ${killed} killed, ${left.length ? `${left.length} still within ${NEAR} blocks (${names})` : 'nobody left near'}. `
        + (outcome === 'held' ? `None of them comes to where the sword reaches. ${isClosed(bot) ? 'Closed in' : 'NOT closed in'}.`
            : outcome === 'hurt' ? `Broke off at ${Math.round(bot.health)} health, too hurt to go on. ${isClosed(bot) ? 'Closed in' : 'NOT closed in'}.`
                : outcome === 'open' ? 'The cell could not be kept closed.' : ''));
    return outcome;
}

async function fight(bot, cell, struck) {
    const start = Date.now();
    // one that is there already, with all the rest closed, is used
    const open = openings(bot);
    let slit = open.length === 1 && open[0].side && open[0].pos.y === cell.y + 1 ? open[0].pos : null;
    let reached_at = Date.now(), turned = 0, failed = 0;
    const shut = async () => {
        if (slit && !solid(bot, slit)) await Promise.race([closeUp(bot, [slit]), wait(700)]);
        if (slit && !solid(bot, slit)) return false;
        slit = null;
        return true;
    };
    const cut = async (side) => {
        const block = bot.blockAt(slitOn(cell, side));
        if (block?.boundingBox === 'block') {
            try { await bot.tool?.equipForBlock(block); } catch (err) { /* with what is in the hand */ }
            if ((bot.digTime?.(block) ?? 0) > 4000) return false;
            try { await bot.dig(block, true); } catch (err) { return false; }
        }
        slit = slitOn(cell, side);
        return true;
    };
    while (Date.now() - start < LONGEST) {
        if (bot.interrupt_code) return 'interrupted';
        if (!(bot.health > 0) || !cellOf(bot).equals(cell)) return 'open';
        if (openings(bot).some(({ pos }) => !slit?.equals(pos))) {
            // a side has gone: all of it is closed again before anything else, whoever stands in it is hit and held off
            const closed = await wallIn(bot, { max_ms: 5000 });
            if (bot.interrupt_code) return 'interrupted';
            if (!closed && ++failed > 1) return 'open';
            slit = null;
            continue;
        }
        await toMiddle(bot, cell);
        const foes = foesOf(bot), walkers = walkersOf(foes);
        if (bot.health < SHUT_AT) {
            if (!await shut()) await wallIn(bot, { max_ms: 3000 });
            const until = Date.now() + 25000;
            while (bot.health < HEAL_TO && Date.now() < until && !bot.interrupt_code && isClosed(bot)) {
                if (bot.food < 18 && !await skills.eatToHeal(bot)) break;
                await wait(300);
            }
            if (bot.interrupt_code) return 'interrupted';
            if (bot.health < SHUT_AT) return 'hurt';
            reached_at = Date.now();
            continue;
        }
        // a creeper that has no sight of the bot does not light its fuse
        if (foes.some(e => e.name === 'creeper' && e.position.distanceTo(bot.entity.position) < 5)) {
            await shut();
            if (Date.now() - reached_at > QUIET) return 'held';
            await wait(200);
            continue;
        }
        const me = bot.entity.position.offset(0, 1.62, 0);
        const [target] = foes.map(e => ({ e, at: aimAt(bot, e) })).filter(o => o.at).sort((a, b) => a.at.distanceTo(me) - b.at.distanceTo(me));
        if (target) {
            reached_at = Date.now();
            const weapon = skills.bestWeapon(bot);
            if (weapon && bot.heldItem?.type !== weapon.type) {
                await bot.equip(weapon, 'hand');
                bot._last_swing = Date.now() - 200; // just taken in the hand, it has to recover as after a blow
            }
            await Promise.race([bot.lookAt(target.at, true), wait(100)]);
            const pause = /sword/.test(bot.heldItem?.name ?? '') ? 650 : /_axe/.test(bot.heldItem?.name ?? '') ? 1150 : 850;
            if (Date.now() - (bot._last_swing ?? 0) >= pause && aimAt(bot, target.e)) {
                struck.add(target.e.id);
                bot.attack(target.e);
                bot._last_swing = Date.now();
            }
            await wait(50);
            continue;
        }
        const quiet = Date.now() - reached_at;
        if (walkers.length < 2 && quiet > 2500) return 'few';
        if (quiet > QUIET) { await shut(); return 'held'; }
        // toward the nearest that walks. Not turned at once: one that was struck is thrown back and comes again
        if (walkers.length && (!slit || (quiet > 2000 && Date.now() - turned > 3000))) {
            const d = walkers[0].position.minus(bot.entity.position);
            const [side] = slitSides(bot, cell).sort((a, b) => (d.x * b.x + d.z * b.z) - (d.x * a.x + d.z * a.z));
            if (!side) return 'open';
            if (!slit || !slitOn(cell, side).equals(slit)) {
                if (!await shut()) await wait(100);
                else if (!await cut(side) && !bot.interrupt_code && ++failed > 2) return 'held';
            }
            turned = Date.now();
        }
        await wait(60);
    }
    await shut();
    return 'held';
}
