// (r4, 29 Dec) When a collect finds no path to one block after another, it ends and says so.
// One stood on its own bridge high over a valley and was given 40 blackstone: every block had no path, the way down toward each was tried
// from two ends of the bridge 24 blocks apart, and it walked to and fro between them for 65 s, until its time was up, with nothing.

/** How many blocks in a row may have no path before the collect ends, and how far the bot may have gone between them for it to count as one place. */
export const NO_WAY_MOST = 3, NO_WAY_ROUND = 32;

/**
 * Counts a block that no path was found to. In a row means: nothing was gained in between, and the bot is still within NO_WAY_ROUND blocks
 * of where the first of them failed.
 * @param {{count?: number, at?: {x: number, y: number, z: number}, gained?: number}} memo - kept by the caller for one collect.
 * @returns {boolean} true when it was the NO_WAY_MOST-th in a row: nothing can be reached from here.
 */
export function noWayFromHere(memo, me, gained) {
    const far = memo.at ? Math.hypot(me.x - memo.at.x, me.y - memo.at.y, me.z - memo.at.z) : Infinity;
    if (!memo.count || gained > memo.gained || far > NO_WAY_ROUND) Object.assign(memo, { count: 0, at: { x: me.x, y: me.y, z: me.z }, gained });
    return ++memo.count >= NO_WAY_MOST;
}

/** What is said then: plainly, with what to do instead. */
export function noWayLine(type, memo, me) {
    return `Nothing can be reached from here: ${memo.count} ${type} in a row had no path from about (${Math.floor(me.x)}, ${Math.floor(me.y)}, ${Math.floor(me.z)}), and none was got. Not walking on between far ones. Go on, or go back to solid ground, and collect there: not from a bridge or a ledge.`;
}
