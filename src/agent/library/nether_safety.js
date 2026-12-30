// Where a walk or a dig is safe in the Nether, for goTo and collectBlocks (skills.js, see careMovements there).
// What kills on a walk there is the way more often than a mob: a step off a ledge to a block worth collecting, or a
// path that leaves a closed tunnel for the open, with lava under the drop.
//
// The rules: no step to a place with lava, or a drop of more than DROP_LIMIT, beside it or under it; no dig that lets
// lava in or leaves a drop under the hole; and, when asked, no step out of a closed tunnel into the open.
//
// Every function takes blockAt(x, y, z), which gives { name, boundingBox } for the block there, or null where nothing
// is loaded, so that all of it can be tried on a made-up world. Nothing here looks at a bot.

/** A fall of more than this many blocks is a drop. Three blocks is a fall that does no harm. */
export const DROP_LIMIT = 3;
/** How far from where it stands a bot that is beside lava or a drop may walk through such places to get away. */
export const ESCAPE_REACH = 8;

/** What stepDanger says of a place that is dangerous only for its height. */
const DROPS = new Set(['a drop under it', 'a drop beside it']);

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const CORNERS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

/** What a block is for these rules: 'lava', 'solid' (a block to stand on or be walled in by), 'open', or 'unknown'. */
export function kindOf(block) {
    if (!block || !block.name) return 'unknown';
    if (block.name === 'lava') return 'lava';
    return block.boundingBox === 'block' ? 'solid' : 'open';
}

/**
 * How a body in the open cell at x, y, z comes down: `blocks`, the open cells under it before what stops it, and
 * `onto`: 'ground', 'lava', or 'void' when nothing stops it within DROP_LIMIT + 1 blocks or what is there is not loaded.
 */
export function fallUnder(blockAt, x, y, z) {
    for (let blocks = 0; blocks <= DROP_LIMIT; blocks++) {
        const kind = kindOf(blockAt(x, y - 1 - blocks, z));
        if (kind === 'solid') return { blocks, onto: 'ground' };
        if (kind === 'lava') return { blocks, onto: 'lava' };
        if (kind === 'unknown') return { blocks, onto: 'void' };
    }
    return { blocks: DROP_LIMIT + 1, onto: 'void' };
}

/** True when a body in the open cell at x, y, z would fall into lava or further than DROP_LIMIT. */
export function dropsAt(blockAt, x, y, z) {
    return fallUnder(blockAt, x, y, z).onto !== 'ground';
}

/**
 * What is wrong with standing with the feet at x, y, z, or null when nothing is. `deadly`: lava in the place itself,
 * or nothing under it to stand on within DROP_LIMIT. Otherwise lava or a drop is beside it, on any of the eight sides:
 * at the height of the feet, of the head, or of the floor (a lava pool beside the block stood on).
 * A floor over lava is not counted: a sealed tunnel crosses lava on one, and a dig of the floor is (digDanger).
 * The place itself may be solid now: a step the pathfinder digs out.
 * @returns {{deadly: boolean, why: string} | null}
 */
export function stepDanger(blockAt, x, y, z) {
    const feet = kindOf(blockAt(x, y, z)), head = kindOf(blockAt(x, y + 1, z));
    if (feet === 'lava' || head === 'lava') return { deadly: true, why: 'in lava' };
    if (feet === 'unknown' || head === 'unknown') return { deadly: true, why: 'not loaded' };
    const fall = fallUnder(blockAt, x, y, z);
    if (fall.onto === 'lava') return { deadly: true, why: 'lava under it' };
    if (fall.onto === 'void') return { deadly: true, why: 'a drop under it' };
    for (const [dx, dz] of [...SIDES, ...CORNERS]) {
        for (const dy of [-1, 0, 1]) {
            if (kindOf(blockAt(x + dx, y + dy, z + dz)) === 'lava') return { deadly: false, why: 'lava beside it' };
        }
    }
    for (const [dx, dz] of [...SIDES, ...CORNERS]) {
        // a body goes over the edge where there is room for it: feet and head open, and past a corner only between
        // two blocks that are not both solid
        if (!roomAt(blockAt, x + dx, y, z + dz)) continue;
        if (dx !== 0 && dz !== 0 && !roomAt(blockAt, x + dx, y, z) && !roomAt(blockAt, x, y, z + dz)) continue;
        if (dropsAt(blockAt, x + dx, y, z + dz)) return { deadly: false, why: 'a drop beside it' };
    }
    return null;
}

function roomAt(blockAt, x, y, z) {
    return kindOf(blockAt(x, y, z)) === 'open' && kindOf(blockAt(x, y + 1, z)) === 'open';
}

/**
 * What is wrong with digging out the block at x, y, z, or null: lava against any of its six faces, which runs into the
 * hole, or lava or a drop of more than DROP_LIMIT under it, which the hole then opens onto.
 * @returns {string | null}
 */
export function digDanger(blockAt, x, y, z) {
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]) {
        if (kindOf(blockAt(x + dx, y + dy, z + dz)) === 'lava') return 'lava against it';
    }
    const fall = fallUnder(blockAt, x, y, z);
    if (fall.onto === 'lava') return 'lava under it';
    if (fall.onto === 'void') return 'a drop under it';
    return null;
}

/**
 * The places a block is dug from, by hand: beside it with the feet a block lower, level or a block higher, or under it.
 * Only those that are there now: open for feet and head, with something to stand on.
 */
export function digSpots(blockAt, x, y, z) {
    const spots = [];
    const standable = (sx, sy, sz) => roomAt(blockAt, sx, sy, sz) && kindOf(blockAt(sx, sy - 1, sz)) === 'solid';
    for (const [dx, dz] of SIDES)
        for (const dy of [-1, 0, 1])
            if (standable(x + dx, y + dy, z + dz)) spots.push([x + dx, y + dy, z + dz]);
    if (standable(x, y - 2, z)) spots.push([x, y - 2, z]);
    return spots;
}

/**
 * What is wrong with collecting the block at x, y, z in the Nether, or null. Its dig (digDanger), and where it would
 * be dug from: when there are places to stand at it and every one has lava or a drop beside or under it, it is not
 * taken. A block with no such place is reached by digging, and each step of that is looked at by the pathfinder.
 * @returns {string | null}
 */
export function collectDanger(blockAt, x, y, z) {
    const dig = digDanger(blockAt, x, y, z);
    if (dig) return dig;
    const spots = digSpots(blockAt, x, y, z);
    if (spots.length > 0 && spots.every(([sx, sy, sz]) => stepDanger(blockAt, sx, sy, sz)))
        return 'lava or a drop beside every place to dig it from';
    return null;
}

/**
 * True when the place with the feet at x, y, z is inside a closed tunnel: a roof at most three blocks over the head, and
 * a wall at the height of the head within three blocks on at least two of the four sides. A tunnel one or two wide,
 * its stairs and a small room count; a ledge, a cliff path or the floor of a cavern do not. The place may be solid now,
 * as a step dug through rock is, but not where digging it out opens a window onto the open beside it: the last block
 * of a wall between a tunnel and a cavern is out of the tunnel.
 */
export function enclosed(blockAt, x, y, z) {
    if (!closedRound(blockAt, x, y, z)) return false;
    if (kindOf(blockAt(x, y, z)) !== 'solid' && kindOf(blockAt(x, y + 1, z)) !== 'solid') return true;
    // dug out of rock: beside it at the feet or the head, an open place that is out of any tunnel is a window
    for (const [dx, dz] of SIDES)
        for (const dy of [0, 1])
            if (kindOf(blockAt(x + dx, y + dy, z + dz)) === 'open' && !closedRound(blockAt, x + dx, y + dy, z + dz)) return false;
    return true;
}

/** True when digging out the block at x, y, z opens onto a place out of any tunnel: against one of its six faces. */
export function opensOut(blockAt, x, y, z) {
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]])
        if (kindOf(blockAt(x + dx, y + dy, z + dz)) === 'open' && !closedRound(blockAt, x + dx, y + dy, z + dz)) return true;
    return false;
}

/** A roof at most three blocks over the head, and a wall at the height of the head within three on two sides. */
function closedRound(blockAt, x, y, z) {
    let roof = false;
    for (let dy = 2; dy <= 4 && !roof; dy++) roof = kindOf(blockAt(x, y + dy, z)) === 'solid';
    if (!roof) return false;
    let walls = 0;
    for (const [dx, dz] of SIDES) {
        for (let d = 1; d <= 3; d++) {
            const kind = kindOf(blockAt(x + dx * d, y + 1, z + dz * d));
            if (kind === 'solid') { walls++; break; }
            if (kind !== 'open') break;
        }
    }
    return walls >= 2;
}

/**
 * Puts these rules on a mineflayer-pathfinder Movements, and returns it. A step is a move of the search: it is left
 * out when its place has lava or a drop beside or under it (stepDanger) or, with `tunnel`, is not enclosed. A dig that
 * digDanger forbids costs 100, which the pathfinder takes for "can not be dug": that holds for the collect plugin's own
 * digs too, which ask the same movements. No jumps across gaps.
 * With `escape`, for a bot that is itself beside lava or a drop: from there a way on through such places is let
 * through, but no deadly one, for up to ESCAPE_REACH steps, to be searched with safeGround as the goal. Only a search
 * that succeeds is to be walked: the best path of one that does not can end anywhere along such a way. Without
 * `escape`, a search from such a place has only its safe steps.
 * With `ledges`, for a walk that has no safe way (a fortress is bridges, and a bridge has a drop on both sides): drops
 * are left to the pathfinder, which falls no more than 3 blocks and lays blocks to cross a gap. Lava stays forbidden.
 * The judgements are kept for a slice of the search, as the pathfinder keeps its blocks (startBlockCache).
 * @param {object} movements - a Movements of mineflayer-pathfinder.
 * @param {function} blockAt - (x, y, z) => block; its reset(), if it has one, is called with each slice.
 */
export function guardMovements(movements, blockAt, { tunnel = false, escape = false, ledges = false } = {}) {
    let judged = new Map();
    // 0 safe, 1 lava or a drop beside, 2 deadly; and 4 more when it is out of the tunnel that is kept to
    const verdict = (x, y, z) => {
        const key = `${x},${y},${z}`;
        let v = judged.get(key);
        if (v === undefined) {
            const danger = stepDanger(blockAt, x, y, z);
            const counts = danger && !(ledges && DROPS.has(danger.why));
            v = (counts ? danger.deadly ? 2 : 1 : 0) + (tunnel && !enclosed(blockAt, x, y, z) ? 4 : 0);
            judged.set(key, v);
        }
        return v;
    };
    // a drop down is already at most 3: the pathfinder's maxDropDown of 4 counts to the block landed on
    movements.allowParkour = false;
    movements.exclusionAreasBreak.push(block => block.position && digDanger(blockAt, block.position.x, block.position.y, block.position.z) ? 100 : 0);
    // kept to the tunnel, no dig opens it: a step down digs the block over the head too, which can be the cavern's floor
    if (tunnel) movements.exclusionAreasBreak.push(block => block.position && opensOut(blockAt, block.position.x, block.position.y, block.position.z) ? 100 : 0);
    const neighbors = movements.getNeighbors.bind(movements);
    movements.getNeighbors = (node) => {
        // the steps taken so far on a way out, 0 at a start beside lava or a drop, null on a safe way
        const steps = !escape ? null : node.escaping ?? (verdict(node.x, node.y, node.z) === 1 ? 0 : null);
        return neighbors(node).filter(move => {
            const v = verdict(move.x, move.y, move.z);
            if (v === 0) return true;
            if (v !== 1 || steps === null || steps >= ESCAPE_REACH) return false;
            move.escaping = steps + 1;
            return true;
        });
    };
    const startCache = movements.startBlockCache?.bind(movements);
    movements.startBlockCache = () => { judged = new Map(); blockAt.reset?.(); startCache?.(); };
    return movements;
}

/**
 * A goal for mineflayer-pathfinder's search, as a plain object: the nearest place with no lava or drop beside or under
 * it (and, with `tunnel`, enclosed). For the way off from where the bot stands, with guardMovements' `escape`.
 */
export function safeGround(blockAt, { tunnel = false } = {}) {
    return {
        heuristic: () => 0,
        isEnd: (node) => !stepDanger(blockAt, node.x, node.y, node.z) && (!tunnel || enclosed(blockAt, node.x, node.y, node.z)),
    };
}

/** The cell the feet are in for a body standing at x, y, z: on a block lower than a full one (soul sand) it is the one above. */
export function feetCell(blockAt, x, y, z) {
    const cell = [Math.floor(x), Math.floor(y + 0.01), Math.floor(z)];
    if (kindOf(blockAt(...cell)) === 'solid') cell[1]++;
    return cell;
}

/** What a step with the lava right under the block stood on costs more: it goes a block higher where that is cheap. */
export const LOW_BRIDGE_COST = 2;

/**
 * How near lava is to a body with the feet at x, y, z: 'in' when it is in the place itself or where its floor is to be, 'beside' on any
 * of the eight sides at the height of the floor, the feet or the head, 'under' right below the floor, or null.
 */
export function lavaBy(blockAt, x, y, z) {
    const lava = (dx, dy, dz) => kindOf(blockAt(x + dx, y + dy, z + dz)) === 'lava';
    if ([-1, 0, 1].some(dy => lava(0, dy, 0))) return 'in';
    if ([...SIDES, ...CORNERS].some(([dx, dz]) => [-1, 0, 1].some(dy => lava(dx, dy, dz)))) return 'beside';
    return lava(0, -2, 0) ? 'under' : null;
}

/**
 * For a walk that goes far with none of the other rules (the search for a fortress): no step to a place with lava in it or beside it. A bridge
 * over a sea of it stands at least one block above. From a start beside lava it may go on beside it for ESCAPE_REACH steps, to get away.
 */
export function keepOffLava(movements, blockAt) {
    let judged = new Map();
    const by = (x, y, z) => {
        const key = `${x},${y},${z}`;
        if (!judged.has(key)) judged.set(key, lavaBy(blockAt, x, y, z));
        return judged.get(key);
    };
    const neighbors = movements.getNeighbors.bind(movements);
    movements.getNeighbors = (node) => {
        const steps = node.off_lava ?? (['in', 'beside'].includes(by(node.x, node.y, node.z)) ? 0 : null);
        return neighbors(node).filter(move => {
            const near = by(move.x, move.y, move.z);
            if (near === 'in') return false;
            if (near === 'beside') {
                if (steps === null || steps >= ESCAPE_REACH) return false;
                move.off_lava = steps + 1;
            } else if (near === 'under') move.cost += LOW_BRIDGE_COST;
            return true;
        });
    };
    const startCache = movements.startBlockCache?.bind(movements);
    movements.startBlockCache = () => { judged = new Map(); blockAt.reset?.(); startCache?.(); };
    return movements;
}

// ---- a bridge and a mob (r4) ----
// One bridged a block wide over the lava sea, a piglin struck it at the bridge's end, it stood there and the second blow knocked it off:
// 43 blocks down into the lava, with all it had.

/** A mob that strikes within this many blocks stops a bridge, and a walk at an edge. */
export const BRIDGE_FOE = 8;
/** How far down lava is looked for under a bridge: the lava sea lies tens of blocks under the ways over it. */
export const LAVA_DEPTH = 64;

/** True for a place to stand that is firm ground: room for a body, a block under it, and that block not over lava or a drop (a bridge's block is). */
export function firmAt(blockAt, x, y, z) {
    return roomAt(blockAt, x, y, z) && kindOf(blockAt(x, y - 1, z)) === 'solid' && !dropsAt(blockAt, x, y - 1, z);
}

/**
 * Why a walk stops where it is with a mob `foe_blocks` away, or null: it stands at an edge (lava or a drop beside or under it), or its next
 * step lays a block where there is none over lava or a drop: a bridge is neither begun nor gone on with.
 * @param {number[]} feet - the cell of the feet, [x, y, z].
 * @param {{x: number, y: number, z: number, place: boolean} | null} next - the walk's next step, and whether a block is laid for it.
 * @param {number | null} foe_blocks - how far the nearest mob that strikes is, or null with none.
 * @returns {string | null}
 */
export function bridgeStop(blockAt, feet, next, foe_blocks) {
    if (foe_blocks === null || foe_blocks === undefined || foe_blocks > BRIDGE_FOE) return null;
    if (next?.place && (dropsAt(blockAt, next.x, next.y, next.z) || kindOf(blockAt(next.x, next.y - 1, next.z)) === 'lava')) return 'the end of a bridge';
    const danger = stepDanger(blockAt, feet[0], feet[1], feet[2]);
    if (!danger || danger.why === 'not loaded') return null;
    return danger.why === 'in lava' ? null : danger.why; // in lava it does not stand still for anybody
}

/**
 * True for a body at x, y, z that is on a bridge over lava: lava straight under its floor within LAVA_DEPTH, with nothing between (or under
 * its feet, where it has no floor). There it goes crouched. Not on a shore: lava beside firm ground is the walk's own rule (keepOffLava).
 */
export function overLava(blockAt, x, y, z, depth = LAVA_DEPTH) {
    return CROUCH_OVER_LAVA && lavaUnder(blockAt, x, y, z, depth);
}
/**
 * (r4, 29 Dec 13:40) OFF: in a dry run the walk stood still at a lava gap with nobody near, three goTo in a row, and the crouch that is said
 * again each tick over lava (skills.js goToGoal) is the one thing there that is new and holds the keys against the pathfinder's own at an
 * edge. Not proven to be the cause. Until it is tried on a server the walk over lava goes as the pathfinder steers it.
 */
export const CROUCH_OVER_LAVA = false;
/** The rule itself: lava straight under the floor within `depth`, with nothing between, or under the feet where there is no floor. */
export function lavaUnder(blockAt, x, y, z, depth = LAVA_DEPTH) {
    const column = (cx, cz, from) => {
        for (let dy = from; dy <= depth; dy++) {
            const kind = kindOf(blockAt(cx, y - dy, cz));
            if (kind === 'lava') return true;
            if (kind !== 'open') return false;
        }
        return false;
    };
    // under the block stood on, or under the feet where there is none
    return column(x, z, kindOf(blockAt(x, y - 1, z)) === 'solid' ? 2 : 1);
}

// ---- a closed tunnel through the open (r4) ----
// Twelve closed tunnels in 27 minutes laid about 1,090 blocks, six or seven a step through open air, and wore out the diamond pickaxe.

/** From this share of open cells on, and this many of them, a closed tunnel a player asks for is a walk instead. */
export const OPEN_SHARE = 0.6, OPEN_LEAST = 6;

/**
 * How open the straight line from one cell to another is, over its first `most` cells: `cells` looked at, and `open` of them with room for a
 * body (feet and head) that `known(x, y, z)` says the bot has seen. The height goes evenly from the one to the other.
 */
export function openOnWay(blockAt, from, to, { most = 48, known = () => true } = {}) {
    const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2], steps = Math.max(Math.abs(dx), Math.abs(dz));
    let cells = 0, open = 0;
    for (let i = 1; i <= Math.min(steps, most); i++) {
        const x = Math.round(from[0] + dx * i / steps), y = Math.round(from[1] + dy * i / steps), z = Math.round(from[2] + dz * i / steps);
        cells++;
        if (roomAt(blockAt, x, y, z) && known(x, y, z) && known(x, y + 1, z)) open++;
    }
    return { cells, open };
}

/** Whether a closed tunnel along that way is refused as a walk: mostly through cells seen to be open. */
export const mostlyOpen = ({ cells, open }) => open >= OPEN_LEAST && open >= OPEN_SHARE * cells;
