// The clock of the run, and the times to beat. Whoever decides is to know at every decision how late it is,
// and what is due next. The clock is the time the bot has been in this world since it first came into it: a stop of the
// program does not count, as nothing goes on in the world for it then. The facts keep it (memory_bank.js).

const MIN = 60000;

/** The fastest run of an AI that is known, on a world it did not know: from the first spawn to the dead dragon. */
export const RECORD_MS = (1 * 60 + 55) * MIN + 28000; // our own, 29 Dec 2026 (Opus 5.6, 4.8.1). Before it: 2:42:58, Voxelborne

/**
 * What is due by when, in the order it is done. Each is due before the record run had it.
 * (r4, 27 Dec) The Nether by minute 30 at the latest, not 40, and what comes before it in proportion: they were 8, 17 and 30. The best starts so far
 * had the iron pickaxe at 7.6, the buckets at 12.6, water at 18.9 and the Nether at 25.9 minutes.
 * record: when the record run was there, by this same clock (facts.json of that run), in seconds. Every goal is due before that.
 */
export const GOALS = [
    { key: 'iron', what: 'an iron pickaxe', by: 7, record: 1670 },
    { key: 'kit', what: 'two buckets, flint and steel and water', by: 15, record: 1678 },
    { key: 'nether', what: 'through the lit portal into the Nether', by: 25, latest: 40, record: 2085 },
    { key: 'rods', what: '7 blaze rods', by: 47, record: 2950 },
    { key: 'pearls', what: '14 ender pearls', by: 69, record: 4302 },
    { key: 'stronghold', what: 'into the stronghold', by: 95, record: 6014 },
    { key: 'end', what: 'into the End', by: 102, record: 6489 },
    { key: 'dragon', what: 'the dragon dead', by: 110, record: 6928 },
];
// who has done one of these has done with all that comes before it: no going back for a rod from the stronghold
const GATES = ['nether', 'stronghold', 'end', 'dragon'];
// the game's own words to everybody on the server
const ADVANCEMENTS = { "Isn't It Iron Pick": 'iron', 'We Need to Go Deeper': 'nether', 'Eye Spy': 'stronghold', 'The End?': 'end', 'Free the End': 'dragon' };
const FRAMES = 12, EYES = 14; // the End portal takes an eye in each of 12 frames, and two may break on the way

/** 34:10, or 2:42:58 from an hour on. */
export function clockText(ms) {
    const s = Math.max(0, Math.floor(ms / 1000)), two = (n) => String(n).padStart(2, '0');
    return s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

/** (r4/start) Whether the run is known to be past a minute. Without a clock that is not known. */
export const isPast = (bot, minutes) => (bot.runMs?.() ?? -1) > minutes * MIN;

/** A clock that has not begun, as the facts keep it: ms in the world, when each goal was reached, and which things were had. */
export const newClock = () => ({ ms: 0, reached: {}, had: {} });

/**
 * Notes a goal as reached, and those it leaves behind. What is reached stays so, whatever is lost later.
 * @returns {boolean} true if that is new.
 */
export function reach(clock, key) {
    const at = GOALS.findIndex(goal => goal.key === key);
    if (at < 0 || clock.reached[key] !== undefined) return false;
    for (const goal of GATES.includes(key) ? GOALS.slice(0, at + 1) : [GOALS[at]]) clock.reached[goal.key] ??= clock.ms;
    return true;
}

/** Notes what the game says of an advancement of this player. */
export function heard(clock, name, message) {
    const title = message.startsWith(`${name} has `) && message.match(/ \[(.+)\]$/)?.[1];
    return !!title && Object.hasOwn(ADVANCEMENTS, title) && reach(clock, ADVANCEMENTS[title]);
}

/**
 * Notes what can be seen of the bot itself.
 * @param {Object} clock
 * @param {{items: Object<string, number>, dimension: string, enough?: {rods: boolean, pearls: boolean}, frames?: boolean}} now -
 *     enough: what belongings.js has counted, chests too. frames: whether the frames of the End portal have been seen.
 * @returns {boolean} true if there is something new to keep.
 */
export function seen(clock, { items, dimension, enough = {}, frames = false }) {
    const n = (...names) => names.reduce((sum, name) => sum + (items[name] ?? 0), 0), { had } = clock;
    const before = JSON.stringify([clock.reached, had]);
    if (n('iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe')) reach(clock, 'iron');
    // one after the other is as good as all at once: the water may have been poured out, and a bucket hold lava
    if (n('bucket', 'water_bucket', 'lava_bucket') >= 2) had.buckets = true;
    if (n('flint_and_steel')) had.lighter = true;
    if (n('water_bucket')) had.water = true;
    if (had.buckets && had.lighter && had.water) reach(clock, 'kit');
    if (dimension === 'the_nether') reach(clock, 'nether');
    const eyes = n('ender_eye'), of_rods = 2 * n('blaze_rod') + n('blaze_powder') + eyes, of_pearls = n('ender_pearl') + eyes;
    if (enough.rods || of_rods >= EYES) reach(clock, 'rods');
    if (enough.pearls || of_pearls >= EYES) reach(clock, 'pearls');
    // out of the Nether with enough for the portal itself: the two spare ones are not worth the way back
    if (dimension === 'overworld' && Math.min(of_rods, of_pearls) >= FRAMES) { reach(clock, 'rods'); reach(clock, 'pearls'); }
    if (frames) reach(clock, 'stronghold');
    if (dimension === 'the_end') reach(clock, 'end');
    return JSON.stringify([clock.reached, had]) !== before;
}

/** The clock in words, for the model: how late it is, what is to beat, and what is due next. */
export function clockLine({ ms, reached }) {
    const dead = reached.dragon;
    if (dead !== undefined) return `Run clock ${clockText(ms)}. The dragon was dead at ${clockText(dead)}, the record was ${clockText(RECORD_MS)}.`;
    const next = GOALS.find(goal => reached[goal.key] === undefined), left = next.by * MIN - ms;
    const record = `Run clock ${clockText(ms)}. Our own record, to beat: ${clockText(RECORD_MS)} (dragon dead)${ms > RECORD_MS ? ', which has passed: now every minute less counts' : ''}.`;
    const then = ` The record run had that at ${clockText(next.record * 1000)}.`;
    const latest = next.latest && ms < next.latest * MIN ? ` (${clockText(next.latest * MIN)} at the very latest)` : '';
    if (left >= 0) return `${record} Next goal: ${next.what} by ${clockText(next.by * MIN)}${latest}, ${clockText(left)} left.${then}`;
    return `${record} Next goal: ${next.what}, due at ${clockText(next.by * MIN)}${latest}. You are ${clockText(-left)} late.${then} Leave out what the next step does not need, but never health, shield, food or blocks.`;
}
