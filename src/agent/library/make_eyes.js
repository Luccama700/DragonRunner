// (r4) Eyes of ender, made without losing anything. One run stood before its portal with 3 eyes, 10 pearls and no powder: ten of its fourteen
// blaze powder were gone, and there is no way back for more. Tried on a server: with 33 to 36 of the 36 slots taken the usual craft threw
// 8 to 13 of them on the ground, whole stacks from the hand of the open pack, also with slots free. So eyes are made here by clicks of their own:
// after each one the server is asked what is where, and none of them throws out a rod, powder, a pearl or an eye. One rod is made to powder and that used up before
// the next one, all is counted after each craft, and what is missing is looked for at once.

import pf from 'mineflayer-pathfinder';
import { log, swimToShore, swimToSurface, syncInventory, throwAway } from './skills.js';
import { threats } from './escape.js';
import { afloat, headOut } from './afloat.js';

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const PARTS = ['blaze_rod', 'blaze_powder', 'ender_pearl', 'ender_eye'];
/** What makes room in a full pack, the least useful first. */
const JUNK = /_seeds$|_sapling$|^(warped|crimson)_(roots|fungus|nylium|wart_block)$|^(nether_sprouts|nether_wart_block|shroomlight|magma_block|soul_sand|soul_soil|nether_brick_fence|nether_bricks|nether_brick|quartz|glowstone_dust|gold_nugget|rotten_flesh|bone|leaf_litter|raw_copper|poisonous_potato|spider_eye|firefly_bush|ghast_tear|magma_cream)$/;
const SPARE = ['netherrack', 'dirt', 'gravel', 'granite', 'diorite', 'andesite', 'tuff', 'basalt', 'blackstone', 'sand', 'cobbled_deepslate', 'cobblestone'];
const BLOCKS = /^(netherrack|cobblestone|cobbled_deepslate|blackstone|basalt|nether_bricks|dirt|granite|diorite|andesite|tuff)$/, BLOCKS_KEPT = 64, PICK_STONE = /^(cobblestone|cobbled_deepslate|blackstone)$/; // (r4) what the End is built with
const ROOM = 3; // slots: for the powder, for the eyes, and one for what is picked up meanwhile

export const stockOf = (bot) => Object.fromEntries(PARTS.map(name => [name, bot.inventory.items().reduce((sum, item) => sum + (item.name === name ? item.count : 0), 0)]));
/** The powder there is, also that still in the rods and that already in the eyes, and the pearls: no craft of these changes the sums. */
const sumsOf = (s) => ({ powder: 2 * s.blaze_rod + s.blaze_powder + s.ender_eye, pearls: s.ender_pearl + s.ender_eye });
const missingOf = (was, now) => ({ powder: Math.max(0, was.powder - sumsOf(now).powder), pearls: Math.max(0, was.pearls - sumsOf(now).pearls) });

const FIRST = 9, LAST = 44; // the slots of the pack in the open inventory; 1 to 4 are the grid and 0 is what it makes
const TAKES = { blaze_powder: ['blaze_rod'], ender_eye: ['blaze_powder', 'ender_pearl'] };

/**
 * Does something with the pack, asks the server for the whole of it, and waits until nothing about it has come for `quiet` ms. The first answer
 * is not enough: it can be the one to the click before, and shows the pack as it was then.
 */
async function settled(bot, act = async () => {}, quiet = 60) {
    const news = ['window_items', 'set_slot', 'set_player_inventory'], start = Date.now();
    let last = start;
    const heard = () => { last = Date.now(); };
    for (const name of news) bot._client?.on(name, heard);
    try {
        await Promise.race([act().catch(() => {}), wait(1500)]);
        await Promise.race([Promise.resolve(bot._syncWindow?.(bot.inventory)).catch(() => {}), wait(1500)]);
        while (bot._client && Date.now() - last < quiet && Date.now() - start < 4000) await wait(10);
    } finally { for (const name of news) bot._client?.removeListener(name, heard); }
}
const click = (bot, slot, button = 0) => settled(bot, async () => { await bot.clickWindow(slot, button, 0); });

/** Whether so many of a thing go into the pack. */
const hasRoom = (bot, name, n) => bot.inventory.slots.some((item, i) => i >= FIRST && i <= LAST && (!item || (item.name === name && item.count + n <= item.stackSize)));

/**
 * What the hand of the open pack holds goes into the pack: onto a stack of its kind, else into a free slot. When things picked up meanwhile
 * have taken the last one, it changes places with something for which `spare` is true, and that is thrown out: closing the pack with rods in
 * the hand would throw those. False when there is no such thing either: then it stays in the hand.
 */
async function stow(bot, spare, prefer = null) {
    for (let i = 0; i < 6 && bot.inventory.selectedItem; i++) {
        const { slots, selectedItem: hand } = bot.inventory;
        let to = prefer !== null && !slots[prefer] ? prefer : null;
        for (let n = FIRST; n <= LAST && to === null; n++) if (slots[n]?.name === hand.name && slots[n].count + hand.count <= slots[n].stackSize) to = n;
        for (let n = FIRST; n <= LAST && to === null; n++) if (!slots[n]) to = n;
        if (to === null && !PARTS.includes(hand.name) && spare(hand.name)) to = -999;
        for (let n = FIRST; n <= LAST && to === null; n++) if (!PARTS.includes(slots[n].name) && spare(slots[n].name)) to = n;
        if (to === null) return false;
        await click(bot, to);
    }
    return !bot.inventory.selectedItem;
}

/** Makes one powder pair or one eye. Whatever happens, hand and grid are emptied into the pack at the end. True when it was made. */
async function craftOne(bot, what, spare) {
    const inv = bot.inventory, before = stockOf(bot)[what];
    try {
        if (!await stow(bot, spare)) return false;
        for (const [i, name] of TAKES[what].entries()) {
            const from = inv.slots.findIndex((item, n) => n >= FIRST && n <= LAST && item?.name === name);
            if (from < 0) return false;
            await click(bot, from);
            if (inv.selectedItem?.name !== name) return false;
            await click(bot, i + 1, 1);
            if (!await stow(bot, spare, from)) return false;
        }
        if (inv.slots[0]?.name !== what || !hasRoom(bot, what, inv.slots[0].count)) return false;
        await click(bot, 0);
    } finally {
        await stow(bot, spare);
        for (let n = 1; n <= 4; n++) if (inv.slots[n]) { await click(bot, n); await stow(bot, spare); }
    }
    return stockOf(bot)[what] > before;
}

const wet = (bot) => !!bot.entity.isInWater || !!bot.entity.isInLava;
const calm = (bot) => { try { const { reach, at_arm } = threats(bot, 8); return !reach.length && !at_arm.length; } catch (err) { return true; } };
/** On the ground, dry, and with nobody there who strikes. */
export const canMakeEyes = (bot) => !!bot.entity.onGround && !wet(bot) && calm(bot);
/** Out at sea there is no dry ground to wait for: at the top of the water it goes as well. */
const floats = (bot) => !!bot.entity.isInWater && !bot.entity.isInLava && headOut(bot) && calm(bot);

const ready = (bot, patience) => canMakeEyes(bot) || (patience > 0 && floats(bot));

/**
 * Waits until it can be done here, at most `ms`: for the fight to be over, or for a head that bobs under to come up again. That takes a moment,
 * so in the water it goes on as soon as the head is out (it once waited 20 s for dry ground there, three times over). False when the time is up.
 */
async function settle(bot, ms) {
    for (const start = Date.now(); !ready(bot, ms);) {
        if (Date.now() - start >= ms || bot.interrupt_code) return false;
        if (Date.now() - start > 2000 && bot.entity.isInWater && !headOut(bot)) await swimToSurface(bot, 8); // it does not come up by itself
        await wait(50);
    }
    return true;
}

/**
 * (r4) What to throw for room, in order: every heap of true junk first, then gravel and sand, and only then blocks to build with, the smallest
 * heap first and never below 64 of them in all (BLOCKS_KEPT): with a full pack it threw every block away before the stronghold and the End.
 * Of the stone a pickaxe is made of the last heap stays as before. `heaps`: [{ name, count }], one for each slot.
 */
export function roomPlan(heaps, need) {
    const out = [], small = (a, b) => a.count - b.count;
    const take = (heap) => { if (out.length < need) out.push(heap); };
    for (const heap of heaps.filter(h => JUNK.test(h.name) && !BLOCKS.test(h.name)).sort(small)) take(heap);
    for (const heap of heaps.filter(h => SPARE.includes(h.name) && !BLOCKS.test(h.name)).sort(small)) take(heap);
    let blocks = heaps.reduce((sum, h) => sum + (BLOCKS.test(h.name) ? h.count : 0), 0);
    const left = (name) => heaps.filter(h => h.name === name && !out.includes(h)).length;
    for (const heap of heaps.filter(h => BLOCKS.test(h.name) && (JUNK.test(h.name) || SPARE.includes(h.name))).sort(small)) {
        if (out.length >= need) break;
        if (blocks - heap.count < BLOCKS_KEPT || (PICK_STONE.test(heap.name) && left(heap.name) < 2)) continue;
        blocks -= heap.count;
        take(heap);
    }
    return out;
}

async function makeRoom(bot) {
    const free = () => bot.inventory.emptySlotCount();
    // one heap at a time and looked at again: what is thrown may come out of another heap of the same kind
    for (let i = 0; i < 12 && free() < ROOM && !bot.interrupt_code; i++) {
        const [heap] = roomPlan(bot.inventory.items(), 1);
        if (!heap) break;
        await throwAway(bot, { [heap.name]: heap.count });
    }
}

/** What fell out lies about: goes there, on foot and with nothing dug. */
async function pickUp(bot) {
    for (const end = Date.now() + 12000; Date.now() < end && !bot.interrupt_code;) {
        const me = bot.entity.position, lies = Object.values(bot.entities).filter(e => e.name === 'item' && e.isValid !== false && PARTS.includes(droppedName(e)) && e.position.distanceTo(me) < 12)
            .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
        if (!lies) return;
        const feet = new pf.Movements(bot), { x, y, z } = lies.position;
        Object.assign(feet, { canDig: false, allow1by1towers: false, scafoldingBlocks: [] });
        bot.pathfinder.setMovements(feet);
        await Promise.race([bot.pathfinder.goto(new pf.goals.GoalNear(x, y, z, 0.6)).catch(() => {}), wait(4000)]);
        bot.pathfinder.setGoal(null);
        // what was thrown out can be taken up again after two seconds
        for (let i = 0; i < 25 && bot.entities[lies.id] === lies && !bot.interrupt_code; i++) await wait(100);
    }
}
const droppedName = (e) => { try { return e.getDroppedItem?.()?.name ?? null; } catch (err) { return null; } };

/**
 * Makes eyes out of the pearls, blaze powder and blaze rods carried, up to `wanted` in all, and tells what was made and what is missing.
 * Between two crafts all is in the pack, so one that was broken off is gone on with by the next call.
 * @param {number} patience - ms to wait for a place and a moment where it can be done. 0: only when it can be done now.
 * @returns {Promise<{eyes: number, powder: number, pearls: number}>} the eyes carried, and what could not be found again.
 */
export async function craftEyes(bot, wanted, { patience = 20000, powder = false, result = null } = {}) {
    await syncInventory(bot); // also puts back what a craft before left in the hand or the grid
    const before = stockOf(bot);
    let have = before, sums = sumsOf(before);
    const lost = { powder: 0, pearls: 0 }, goal = powder ? 'blaze_powder' : 'ender_eye';
    const can = () => have[goal] < wanted && (powder ? have.blaze_rod > 0 : have.ender_pearl > 0 && have.blaze_powder + have.blaze_rod > 0);
    if (!can()) return { eyes: have.ender_eye, ...lost };
    if (patience && bot.entity.isInWater) { // ashore when that is near, else it is done at the top of the water
        await swimToSurface(bot, 8);
        if (!bot.interrupt_code) await swimToShore(bot);
    }
    if (!ready(bot, patience) && !await afloat(bot, () => settle(bot, patience))) {
        if (patience) log(bot, `No ${powder ? 'blaze powder was' : 'eyes of ender were'} made: ${wet(bot) ? 'you are in the water' : 'somebody is at you'}. Get to dry ground without a mob near and give it again. All of it is still in your pack.`);
        return { eyes: have.ender_eye, ...lost };
    }
    if (bot.inventory.emptySlotCount() < ROOM) await makeRoom(bot);
    // nobody else has the hands meanwhile. Air, fire and lava still come first: that breaks it off between two crafts
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    const paused = ['self_defense', 'aggression', 'unstuck', 'hunting', 'item_collecting'].filter(mode => bot.modes?.isPaused && !bot.modes.isPaused(mode)), said = bot.output;
    const hold = () => { for (const mode of paused) bot.modes.pause(mode); }, release = () => { for (const mode of paused) bot.modes.unpause(mode); };
    hold();
    const had = new Set(bot.inventory.items().map(item => item.name)), spare = (name) => JUNK.test(name) || SPARE.includes(name) || !had.has(name);
    let failed = 0, waited = 0;
    const began = Date.now();
    // somebody came, or the head is under: whoever defends the bot gets its hands back until that is over
    const waitReady = async () => {
        const start = Date.now();
        release();
        try { return await settle(bot, patience); } finally { hold(); waited += Date.now() - start; }
    };
    try {
        await afloat(bot, async () => { while (can() && failed < 6 && !bot.interrupt_code && (ready(bot, patience) || await waitReady())) {
            const step = !powder && have.blaze_powder > 0 ? 'ender_eye' : 'blaze_powder', made = have[step];
            await craftOne(bot, step, spare).catch((err) => console.log(`craftEyes: ${step} failed: ${err.message}`));
            have = stockOf(bot);
            let gone = missingOf(sums, have);
            if (gone.powder || gone.pearls) { await settled(bot, undefined, 300); have = stockOf(bot); gone = missingOf(sums, have); }
            if (gone.powder || gone.pearls) {
                console.log(`craftEyes: ${gone.powder} powder and ${gone.pearls} pearls are not in the pack after ${step}, looking for them`);
                await syncInventory(bot);
                if (missingOf(sums, stockOf(bot)).powder || missingOf(sums, stockOf(bot)).pearls) await pickUp(bot);
                await syncInventory(bot);
                have = stockOf(bot);
                gone = missingOf(sums, have);
                lost.powder += gone.powder; lost.pearls += gone.pearls;
                sums = sumsOf(have);
            }
            if (have[step] <= made) failed++; else failed = 0;
        } });
    } finally { release(); }
    bot.output = said; // not a line for each craft
    console.log(`craftEyes: ${JSON.stringify(before)} to ${JSON.stringify(have)}, lost ${JSON.stringify(lost)}, ${bot.inventory.emptySlotCount()} slots free, ${((Date.now() - began) / 1000).toFixed(1)} s, ${(waited / 1000).toFixed(1)} of them waited`);
    const left = PARTS.slice(0, 3).filter(name => have[name] > 0).map(name => `${have[name]} ${name}`).join(', ');
    log(bot, `${result ? result(have[goal] - before[goal], have[goal]) : `Made ${Math.max(0, have.ender_eye - before.ender_eye)} eyes of ender, you now have ${have.ender_eye}.`}${left && (can() || !result) ? ` Left: ${left}.` : ''}`
        + (lost.powder || lost.pearls ? ` MISSING since: ${[lost.powder && `${lost.powder} blaze powder`, lost.pearls && `${lost.pearls} ender pearls`].filter(Boolean).join(' and ')}, not in the pack and not on the ground near you. Look around here at once: what lies on the ground is gone after five minutes.` : '')
        + (can() && bot.inventory.emptySlotCount() < 2 ? ' Your pack is full: discard something first, two free slots are needed.' : '')
        + (can() ? ` ${bot.interrupt_code ? 'It was broken off' : 'It did not get further'}: give it again, it goes on with what is left.` : ''));
    return { eyes: have.ender_eye, ...lost };
}

/**
 * Powder or eyes for the craft command, `num` times, with its words. Eyes make the powder they need from the rods. True when something was
 * made, null when there is nothing to make it from.
 */
export async function craftForEyes(bot, name, num = 1) {
    const had = stockOf(bot), powder = name === 'blaze_powder', each = powder ? 2 : 1;
    if (powder ? !had.blaze_rod : !had.ender_pearl || had.blaze_powder + had.blaze_rod < 1) return null;
    const short = powder ? had.blaze_rod < num && 'blaze_rod' : had.ender_pearl < num ? 'ender_pearl' : 2 * had.blaze_rod + had.blaze_powder < num && 'blaze_powder';
    const result = (made, now) => made <= 0 ? `Crafting ${name} gained nothing: you have ${now}.`
        : made >= num * each ? `Successfully crafted ${name}, you now have ${now} ${name}.`
            : `${short ? `Not enough ${short} to craft ${num}, crafted` : `Asked to craft ${num}, crafted only`} ${made / each}. You now have ${now} ${name}.`;
    await craftEyes(bot, had[name] + num * each, { powder, result });
    return stockOf(bot)[name] > had[name];
}
