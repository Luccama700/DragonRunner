// Steps that are checked in the world, and waits with an end, for generated code. A live run's programs each wrote
// their own time limits and checks, and what they forgot to limit is what they hung on (see progress.js).

import { log } from './skills.js';
import { declareWait } from './progress.js';

const MAX_WAIT_SECONDS = 300;
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/** Asks a check of the program's. One that throws has not come true, and says why. Nor has one that takes too long. */
async function ask(check, ms = 5000) {
    const late = sleep(Math.min(Math.max(ms, 1000), 5000)).then(() => { throw new Error('it gave no answer in time'); });
    late.catch(() => {});
    try { return { yes: !!(await Promise.race([check(), late])), why: '' }; }
    catch (err) { return { yes: false, why: ` The check itself failed: ${err?.message ?? err}` }; }
}

export async function waitUntil(bot, what, check, seconds=30) {
    /**
     * Stands and waits until something is true, on purpose. A program that stands still for 20 seconds without this is stopped.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} what, what it waits for, for the log.
     * @param {function} check, a function that returns true once it is so. It is asked ten times a second.
     * @param {number} seconds, how long to wait at most. Defaults to 30, the most is 300.
     * @returns {Promise<boolean>} true if it came true, false if the time was over first.
     * @example
     * const near = () => { const b = world.getNearestEntityWhere(bot, e => e.name === 'blaze', 16); return b && b.position.distanceTo(bot.entity.position) < 3; };
     * if (await skills.waitUntil(bot, 'a blaze within reach', near, 60)) await skills.attackNearest(bot, 'blaze', false);
     **/
    const ms = Math.min(seconds, MAX_WAIT_SECONDS) * 1000;
    const began = Date.now();
    const done = declareWait(bot, what, ms);
    try {
        let answer = await ask(check, ms);
        while (!answer.yes && Date.now() - began < ms && !bot.interrupt_code) {
            await sleep(100);
            answer = await ask(check, ms - (Date.now() - began));
        }
        const took = Math.round((Date.now() - began) / 1000);
        if (answer.yes) log(bot, `Waited ${took} s for ${what}: it is so.`);
        else if (!bot.interrupt_code) log(bot, `Waited ${took} s for ${what}: it did not happen.${answer.why}`);
        return answer.yes;
    } finally { done(); }
}

export async function within(bot, seconds, what, action) {
    /**
     * Runs one action with a time limit. When the time is over the action is stopped, and the program goes on.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} seconds, how long it may take.
     * @param {string} what, what the action is, for the log.
     * @param {function} action, a function that does it, best a single call.
     * @returns {Promise<any>} what the action returned, true if it returned nothing, or false if it threw or took too long. The log says which.
     * @example
     * const there = await skills.within(bot, 45, 'walk to the pool', () => skills.goToPosition(bot, 100, 64, 100, 2));
     **/
    let result = false, error = null, over = false;
    const running = (async () => action())().then(value => { result = value ?? true; }, err => { error = err; }).then(() => { over = true; });
    const end = Date.now() + seconds * 1000;
    const done = declareWait(bot, what, Math.min(seconds, 120) * 1000 + 3000); // the limit is this one's to keep, not the stall watch's
    try {
    while (!over && Date.now() < end && !bot.interrupt_code) await Promise.race([running, sleep(100)]);
    if (!over && !bot.interrupt_code) {
        // the skills look at the interrupt, so for a moment there is one. A real one is set again and again until it is heeded
        bot.interrupt_code = true;
        for (const stop of [() => bot.stopDigging(), () => bot.pathfinder.setGoal(null), () => bot.clearControlStates()])
            try { stop(); } catch (err) { /* nothing to stop */ }
        await Promise.race([running, sleep(2000)]);
        bot.interrupt_code = false;
        log(bot, `Stopped after ${seconds} s: ${what} took too long.`);
        return false;
    }
    if (error) log(bot, `Failed: ${what}: ${error.message ?? error}`);
    return error || !over ? false : result;
    } finally { done(); }
}

export async function checkedStep(bot, what, action, check, seconds=20, tries=2) {
    /**
     * Does one step of a plan and makes sure in the world that it really happened. Tries again if it did not.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} what, what the step is, for the log.
     * @param {function} action, a function that does it.
     * @param {function} check, a function that returns true when the world is as the step should leave it. If it is so already, nothing is done.
     * @param {number} seconds, how long one try may take. Defaults to 20.
     * @param {number} tries, how often it is tried. Defaults to 2.
     * @returns {Promise<boolean>} true if the check is true in the end. Stop the plan if it is false.
     * @example
     * const dug = await skills.checkedStep(bot, 'dig the obsidian', () => bot.dig(bot.blockAt(pos)), () => bot.blockAt(pos)?.name !== 'obsidian', 60);
     * if (!dug) return;
     **/
    let answer = await ask(check);
    if (answer.yes) {
        log(bot, `Step already done: ${what}.`);
        return true;
    }
    for (let i = 1; i <= tries && !bot.interrupt_code; i++) {
        await within(bot, seconds, what, action);
        // the server's word on it can be a few ticks behind
        for (const end = Date.now() + 1500; Date.now() < end && !bot.interrupt_code;) {
            answer = await ask(check);
            if (answer.yes) {
                log(bot, `Step done: ${what}.`);
                return true;
            }
            await sleep(100);
        }
    }
    if (!bot.interrupt_code) log(bot, `STEP FAILED: ${what}, not so after ${tries} tries.${answer.why}`);
    return false;
}
