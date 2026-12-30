// (r4) Long ways over land. A search only knows the chunks that are loaded, so a goal further off has no path: goTo then
// went by its last resort, straight on at the pathfinder's own low price for digging, slow and hard on the pickaxes. Here the way is walked in legs that end inside the
// loaded land, each planned from the end of the last one while the bot is still walking it (following() below, and
// planLegAhead in the pathfinder's patch), over open ground, with nothing dug as long as there is any other way.

import pf from 'mineflayer-pathfinder';
import Vec3 from 'vec3';
import { craftRecipe, log, pfProfile, pfSnapshot } from './skills.js';
import { findSeenBlocks, isHonest, isKnown } from './sight.js';
import { boatOf, crossByBoat, launchCell, waterTop, waterWay } from './boat.js';

export const FAR = 64; // from this far off a goTo over land walks in legs
const LEG = 40; // blocks nearer the goal that a leg ends. View 8 loads 128 blocks ahead, and two legs lie on the path at once
const DIG_LEG = 16; // and one that may dig, which only has to get past what is in the way
const ROOF = 24; // how far up rock counts as a roof: a cave, not the open
// what a block up and a block down cost more than one on the level, in steps. Tried over three lands: at 1.3 and 1.5 it goes
// round more and comes no nearer for it, since a sprint with jumps takes most single steps in its stride
const UP_COST = 0.5, DOWN_COST = 0.4, DROP_COST = 0.5; // (a drop: each block after the first)
const JUMP_COST = 2; // across a gap: it lands standing
// over water every step costs more than twice one on land, so a search that hopes for land looks at the whole lake
const PULL = 1.3, PULL_WATER = 2.5;
const ROOF_COST = 4, DIG_COST = 10; // what a step under a roof costs more, in steps, and the price of digging
// off: on a server the bot could not get into its boat, and lost a minute over it. Water is swum
const BOATS = false;
const BY_BOAT = 40, MAKE_BOAT = 80; // blocks nearer over water that a boat is put down for, or made for
const BOAT_SPEED = 7, BOAT_S = 5, LAND_SPEED = 3.5; // blocks a second, and the seconds for putting it down and taking it up
const WOOD_FOR = 100, WOOD_NEAR = 20; // blocks of water that two logs are cut for, and how far off a tree may be for it
const KEEP_USES = 60; // of all pickaxes together: with fewer left nothing is dug on the way

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const NOT_A_ROOF = /leaves|_log$|_wood$|_stem$|hyphae|mushroom_block|bamboo|snow$/;

/** Goes toward x, z until it is `ring` blocks away, at whatever height the land has. */
export class LegGoal extends pf.goals.Goal {
    /**
     * next(ring): the goal of the leg after this one, or null when there is none, or not yet. pull: what a block still to
     * go counts. A little more than one: on open land the search then looks at a third of the cells, for a way 2 % longer.
     */
    constructor(x, z, ring, next = null, pull = PULL) {
        super();
        this.x = x; this.z = z; this.ring = ring; this.pull = pull;
        if (next) this.following = () => next(this.ring);
    }
    distance(node) { return Math.hypot(this.x - node.x, this.z - node.z); }
    heuristic(node) { return this.pull * Math.max(0, this.distance(node) - this.ring); }
    isEnd(node) { return this.distance(node) <= this.ring; }
}

/** How to walk over land: under the open sky where it can, and with `dig` through what has no other way past it. */
function landMovements(bot, dig) {
    const movements = new pf.Movements(bot);
    movements.canDig = dig;
    movements.digCost = DIG_COST;
    movements.placeCost = 3;
    movements.liquidCost = 1.2;
    movements.trampleCost = 10;
    if (dig) {
        // only what a tool that is carried gets out: the bot would stand in front of the rest
        const held = bot.inventory.items().map(item => item.type), safeToBreak = movements.safeToBreak.bind(movements);
        movements.safeToBreak = (block, ...rest) => safeToBreak(block, ...rest) && (!block.harvestTools || held.some(type => block.harvestTools[type]));
    }
    const at = new Vec3(0, 0, 0), roofs = new Map();
    const roofed = (x, y, z) => {
        const key = `${x},${y >> 2},${z}`;
        let roof = roofs.get(key);
        if (roof !== undefined) return roof;
        roof = false;
        at.x = x; at.z = z;
        for (let up = 3; up <= ROOF && !roof; up++) {
            at.y = y + up;
            const id = bot.world.getBlockType(at);
            if (id && solidRoof(bot, id) && isKnown(bot, at)) roof = true; // (r4) a roof that was seen
        }
        roofs.set(key, roof);
        return roof;
    };
    const neighbors = movements.getNeighbors.bind(movements);
    movements.getNeighbors = (node) => {
        const moves = neighbors(node);
        for (const move of moves) {
            if (roofed(move.x, move.y, move.z)) move.cost += ROOF_COST;
            if (move.parkour) move.cost += JUMP_COST;
            if (move.y > node.y) move.cost += UP_COST * (move.y - node.y);
            else if (move.y < node.y) move.cost += DOWN_COST + DROP_COST * (node.y - move.y - 1);
        }
        return moves;
    };
    return movements;
}

async function makeBoat(bot, { boat, planks, times }) {
    bot.pathfinder.setGoal(null);
    if (planks && !await craftRecipe(bot, planks, times)) return false;
    return !!await craftRecipe(bot, boat, 1) && !!boatOf(bot);
}

const roof_kinds = new Map();
function solidRoof(bot, id) {
    let solid = roof_kinds.get(id);
    if (solid === undefined) {
        const block = bot.registry.blocks[id];
        roof_kinds.set(id, solid = block?.boundingBox === 'block' && !NOT_A_ROOF.test(block.name));
    }
    return solid;
}

/** Whether the bot is under the ground: four blocks of rock or more over it. The roof of a house is less. */
export function buried(bot, known = (p) => isKnown(bot, p)) {
    const feet = bot.entity.position.floored();
    let rock = 0;
    for (let up = 2; up <= ROOF && rock < 4; up++) {
        const at = feet.offset(0, up, 0);
        if (!known(at)) continue; // (r4) rock that was never seen is not known to be there
        const block = bot.blockAt(at, false);
        if (block && solidRoof(bot, block.type)) rock++;
    }
    // on honest sight one seen block of it is the roof, how thick it is nobody sees: under y 60, or with rock seen over five of the nine cells
    // round the bot. An overhang on the land is no ground to be buried in
    if (rock >= 4 || !rock || !isHonest()) return rock >= 4;
    if (feet.y < 60) return true;
    let over = 0;
    for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) for (let up = 2; up <= ROOF; up++) {
        const at = feet.offset(x, up, z);
        if (!known(at)) continue;
        const block = bot.blockAt(at, false);
        if (block && solidRoof(bot, block.type)) { over++; break; }
    }
    return over >= 5;
}

const BOAT_WOODS = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak'];

/** The boat this bot could make out of the wood it carries, or null: five planks of one kind, or two logs, and a table. */
function boatToMake(bot) {
    const items = bot.inventory.items(), count = (name) => items.reduce((sum, item) => sum + (item.name === name ? item.count : 0), 0);
    if (!count('crafting_table')) return null;
    for (const wood of BOAT_WOODS) {
        const planks = count(`${wood}_planks`), logs = count(`${wood}_log`);
        if (planks + 4 * logs >= 5) return { boat: `${wood}_boat`, planks: planks >= 5 ? null : `${wood}_planks`, times: Math.ceil((5 - planks) / 4) };
    }
    return null;
}

/**
 * The way by boat from where the bot stands, when it brings it BY_BOAT blocks nearer: { cell, way }, or null.
 */
async function byWater(bot, x, z, may_cut) {
    if (!BOATS) return null;
    const has = !!boatOf(bot), make = has ? null : boatToMake(bot);
    const cut = !has && !make && may_cut && bot.inventory.items().some(item => item.name === 'crafting_table');
    if ((!has && !make && !cut) || bot.vehicle) return null;
    const cell = launchCell(bot);
    if (!cell) return null;
    const way = await waterWay(bot, cell, x, z);
    const quicker = way.path.length / BOAT_SPEED + BOAT_S < way.won / LAND_SPEED; // not up a winding river
    if (!way.path.length || !quicker || way.won < (has ? BY_BOAT : make ? MAKE_BOAT : WOOD_FOR)) return null;
    if (!cut) return { cell, way, make };
    const logs = BOAT_WOODS.map(wood => bot.registry.blocksByName[`${wood}_log`]?.id).filter(id => id !== undefined);
    const [tree] = findSeenBlocks(bot, { matching: logs, maxDistance: WOOD_NEAR, count: 1 });
    return tree ? { cell, way, make: null, wood: bot.blockAt(tree).name } : null;
}

/**
 * Walks toward x, z over land until it is `stop_within` away. Nothing is dug where any way leads round.
 * @returns {Promise<boolean>} true when it is that near. false when it can not get on this way: the caller has others.
 *   Throws when the walk was stopped (an interrupt, or `stopped()` gives an error to throw).
 * cutWood(name): cuts two logs of that kind, for a boat at a wide water. Without it none is cut.
 */
export async function walkFar(bot, x, z, { stop_within = 32, stopped = () => null, cutWood = null, errand = null } = {}) {
    const left = () => Math.hypot(x - bot.entity.position.x, z - bot.entity.position.z);
    const loaded = (ring) => {
        // the place where the way comes to the ring, if it goes straight on
        const { x: bx, z: bz } = bot.entity.position, share = ring / Math.max(left(), 1);
        return !!bot.world.getColumnAt(new Vec3(Math.floor(x + (bx - x) * share), 0, Math.floor(z + (bz - z) * share)));
    };
    // whether the straight way between two distances from the goal lies mostly over water
    const wet = (near, far) => {
        const { x: bx, y: by, z: bz } = bot.entity.position, all = Math.max(left(), 1);
        let water = 0;
        for (let i = 0; i < 8; i++) {
            const share = (near + (far - near) * (i + 0.5) / 8) / all;
            if (waterTop(bot, Math.floor(x + (bx - x) * share), Math.floor(by), Math.floor(z + (bz - z) * share)) !== null) water++;
        }
        return water >= 4;
    };
    const legTo = (ring, far, next, again = false) => new LegGoal(x, z, ring, next, again || wet(ring, far) ? PULL_WATER : PULL);
    const nextLeg = (ring) => {
        const next = Math.max(stop_within, ring - LEG);
        return ring > stop_within && loaded(next) ? legTo(next, ring, nextLeg) : null;
    };
    const land = landMovements(bot, false), through = landMovements(bot, true);
    const before = { think: bot.pathfinder.thinkTimeout, prof: pfSnapshot(bot), at: Date.now(), from: bot.entity.position.clone() };
    let best = left(), failed = 0, watching = null, no_boat_until = 0, no_wood_until = 0;
    bot.pathfinder.thinkTimeout = 2500;
    bot.pathfinder.hopOverLand = true;
    try {
        while (left() > stop_within) {
            for (let waited = 0; !loaded(Math.max(stop_within, left() - DIG_LEG)) && waited < 8000 && !bot.interrupt_code; waited += 100) await sleep(100);
            const picks = bot.inventory.items().filter(item => item.name.endsWith('_pickaxe')).reduce((sum, item) => sum + (item.maxDurability ?? 0) - (item.durabilityUsed ?? 0), 0);
            // over the land; then the same again from where that ended; then a short leg that may dig
            const dig = failed > 0 && failed % 2 === 0;
            if (dig && picks < KEEP_USES && picks > 0) log(bot, `Digging on the way is kept to a minimum: your pickaxes have ${picks} uses left.`);
            const from = left();
            let ring = Math.max(stop_within, from - (dig ? DIG_LEG : LEG));
            while (!dig && ring < from - DIG_LEG && !loaded(ring)) ring += 8;
            const goal = legTo(ring, from, dig ? null : nextLeg, failed > 0);
            // at the water, with a boat or the wood for one
            let water = null, looking = false;
            const lookForWater = async () => {
                if (looking || water || Date.now() < no_boat_until) return;
                looking = true;
                water = await byWater(bot, x, z, !!cutWood && Date.now() > no_wood_until).catch(() => null);
                looking = false;
            };
            await lookForWater();
            if (water?.wood) {
                no_wood_until = Date.now() + 180000;
                log(bot, 'A wide water lies ahead: cutting two logs for a boat.');
                await cutWood(water.wood);
                const stop = stopped();
                if (stop) throw stop;
                if (bot.interrupt_code) throw Object.assign(new Error('Path was stopped before it could be completed!'), { name: 'PathStopped' });
                continue;
            }
            if (water) {
                if (water.make && !await makeBoat(bot, water.make)) { no_boat_until = Date.now() + 120000; continue; }
                const won = await crossByBoat(bot, x, z, water.cell, water.way);
                if (won < BY_BOAT / 2) no_boat_until = Date.now() + 30000;
                if (left() < best - 8) { best = left(); failed = 0; }
                else if (++failed > 5) return false;
                if (bot.interrupt_code) throw Object.assign(new Error('Path was stopped before it could be completed!'), { name: 'PathStopped' });
                const stop = stopped();
                if (stop) throw stop;
                continue;
            }
            // something by the way that is worth a short stop (string.js), and then on from there
            if (errand?.due()) {
                bot.pathfinder.hopOverLand = false;
                try { await errand.run(); } finally { bot.pathfinder.hopOverLand = true; }
                const stop = stopped();
                if (stop) throw stop;
                if (bot.interrupt_code) throw Object.assign(new Error('Path was stopped before it could be completed!'), { name: 'PathStopped' });
                continue;
            }
            // a walk that gets no nearer for a while is ended here: the pathfinder would try for ever
            let nearest = from, since = Date.now(), gave_up = false, on_errand = false, landing = null;
            watching = setInterval(() => {
                if (left() < nearest - 3 || bot.pathfinder.isMining()) { nearest = Math.min(nearest, left()); since = Date.now(); }
                else if (Date.now() - since > 15000) { gave_up = true; bot.pathfinder.setGoal(null); }
                if (water && !gave_up) { gave_up = true; bot.pathfinder.setGoal(null); }
                else if (!gave_up && !landing && errand?.due()) {
                    // on the ground only: in the middle of a jump the keys are let go of, and it can come down beside the ledge. Over
                    // open land it is in the air nearly all the time, so it stops hopping and the next tick on the ground is taken
                    bot.pathfinder.hopOverLand = false;
                    landing = () => { if (!gave_up && bot.entity.onGround) { gave_up = on_errand = true; bot.pathfinder.setGoal(null); } };
                    bot.on('physicsTick', landing);
                }
                else lookForWater();
            }, 500);
            try {
                bot.pathfinder.setMovements(dig ? through : land);
                await bot.pathfinder.goto(goal);
            } catch (err) {
                bot.pathfinder.setGoal(null);
                const stop = stopped();
                if (stop) throw stop;
                if (bot.interrupt_code) throw err;
                if (!gave_up && !['NoPath', 'Timeout', 'GoalChanged', 'PathStopped'].includes(err.name)) throw err;
            } finally {
                clearInterval(watching);
                watching = null;
                if (landing) { bot.removeListener('physicsTick', landing); bot.pathfinder.hopOverLand = true; }
            }
            if (water || on_errand) continue; // the boat is next, or what lies by the way
            if (left() < best - 8) { best = left(); failed = 0; }
            else if (++failed > 5) return false;
        }
        return true;
    } finally {
        if (watching) clearInterval(watching);
        bot.pathfinder.thinkTimeout = before.think;
        bot.pathfinder.hopOverLand = false;
        pfProfile(bot, 'walkFar', before.at, before.at, before.from, before.prof);
    }
}
