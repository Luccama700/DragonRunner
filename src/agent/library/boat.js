// (r4) Over water by boat: 8 blocks a second, where a swimming bot makes 2. The way is searched over the surface alone, with
// room for the boat, as far as the water is loaded, and searched on while the boat runs. The player in it moves the boat, so
// its place is worked out here with the game's own numbers (0.04 a tick on, a tenth lost) and told to the server.

import Vec3 from 'vec3';
import { isWaterBlock, log } from './skills.js';

const BOAT = /^\w+_(boat|raft)$/, NOT_THIS_BOAT = /chest/;
const PUSH = 0.04, KEPT = 0.9, TURN = 8 * Math.PI / 180; // a tick: speed gained, the part of it kept, and the turn
const STEP = 50;
const MOST_CELLS = 40000;
const REACH = 3; // blocks from the eyes to a boat's side, for getting in and for hitting it, as for any player


const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
export const boatOf = (bot) => bot.inventory.items().find(item => BOAT.test(item.name) && !NOT_THIS_BOAT.test(item.name)) ?? null;

/**
 * Whether a boat can be in the middle of the cell x, z on water whose top block is at y: water there, and nothing in the way
 * of boat and rider in it or the eight round it (a boat is 1.4 wide). Null where nothing is loaded.
 */
function floats(bot, x, y, z) {
    const at = (dx, dy, dz) => bot.blockAt(new Vec3(x + dx, y + dy, z + dz), false);
    const middle = at(0, 0, 0);
    if (!middle) return null;
    if (!isWaterBlock(middle) || middle.boundingBox === 'block') return false;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let dy = 0; dy <= 2; dy++) {
        const block = at(dx, dy, dz);
        if (!block) return null;
        if (block.boundingBox === 'block' || block.name === 'lily_pad' || block.name === 'bubble_column' || block.name === 'lava' || (dy > 0 && isWaterBlock(block))) return false;
    }
    return true;
}

/** The top block of the open water in a column near the height y, or null. */
export function waterTop(bot, x, y, z) {
    for (let up = 2; up >= -3; up--) {
        const block = bot.blockAt(new Vec3(x, y + up, z), false), over = bot.blockAt(new Vec3(x, y + up + 1, z), false);
        if (isWaterBlock(block) && over && !isWaterBlock(over) && over.boundingBox !== 'block') return y + up;
    }
    return null;
}

/**
 * The way over the water from a cell toward x, z: to the cell nearest to it that is found, or to the edge of what is loaded.
 * @returns {Promise<{path: Vec3[], won: number, edge: boolean}>} won: blocks nearer. edge: more water may come behind it.
 */
export async function waterWay(bot, from, x, z, max_ms = 400) {
    const y = from.y, left = (cx, cz) => Math.hypot(x - cx - 0.5, z - cz - 0.5);
    const first = { x: from.x, z: from.z, g: 0, f: left(from.x, from.z), left: left(from.x, from.z), parent: null, edge: false };
    const best_g = new Map([[`${from.x},${from.z}`, 0]]), can = new Map(), buckets = [];
    const push = (node) => { (buckets[Math.max(0, Math.floor(node.f - first.f + 8))] ??= []).push(node); };
    const free = (cx, cz) => {
        const key = `${cx},${cz}`;
        if (!can.has(key)) can.set(key, floats(bot, cx, y, cz));
        return can.get(key);
    };
    // straight there, when nothing is in the way as far as can be seen
    const line = [], far = left(from.x, from.z);
    for (let went = 1; went <= far; went++) {
        const cx = Math.floor(from.x + 0.5 + (x - from.x - 0.5) * went / far), cz = Math.floor(from.z + 0.5 + (z - from.z - 0.5) * went / far), ok = free(cx, cz);
        if (ok === false) break;
        if (ok === null || went + 1 > far) return { path: line, won: went - 1, edge: ok === null };
        line.push(new Vec3(cx + 0.5, y, cz + 0.5));
    }
    push(first);
    let best = first, cells = 0, slice = performance.now();
    const until = slice + max_ms;
    for (let i = 0; i < buckets.length && cells < MOST_CELLS; i++) while (buckets[i]?.length && cells < MOST_CELLS) {
        const node = buckets[i].pop();
        if (best_g.get(`${node.x},${node.z}`) < node.g) continue;
        cells++;
        if (node.left < best.left) best = node;
        if (node.left < 3) { i = Infinity; break; }
        if (performance.now() - slice > 12) {
            await sleep(0);
            slice = performance.now();
            if (slice > until || bot.interrupt_code) { i = Infinity; break; }
        }
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
            if (!dx && !dz) continue;
            const cx = node.x + dx, cz = node.z + dz, ok = free(cx, cz);
            if (ok === null) node.edge = true;
            if (!ok) continue;
            const g = node.g + Math.hypot(dx, dz);
            if (g >= (best_g.get(`${cx},${cz}`) ?? Infinity)) continue;
            best_g.set(`${cx},${cz}`, g);
            const there = left(cx, cz);
            let bucket = { x: cx, z: cz, g, left: there, f: g + there * 1.05, parent: node, edge: false };
            // never put behind the bucket that is being looked at
            if (Math.floor(bucket.f - first.f + 8) < i) bucket = { ...bucket, f: i + first.f - 8 };
            push(bucket);
        }
    }
    const path = [];
    for (let node = best; node.parent; node = node.parent) path.unshift(new Vec3(node.x + 0.5, y, node.z + 0.5));
    return { path, won: first.left - best.left, edge: best.edge };
}

/** Only the corners of a way: a straight line between two of them keeps to the water. */
function corners(bot, path) {
    const y = path[0]?.y, clear = (a, b) => {
        const steps = Math.ceil(a.distanceTo(b) * 2);
        for (let i = 1; i < steps; i++) if (!floats(bot, Math.floor(a.x + (b.x - a.x) * i / steps), y, Math.floor(a.z + (b.z - a.z) * i / steps))) return false;
        return true;
    };
    const kept = [];
    for (let i = 0; i < path.length;) {
        kept.push(path[i]);
        let next = i + 1;
        for (let j = Math.min(path.length - 1, i + 128); j > i + 1; j -= Math.max(1, (j - i) >> 3)) if (clear(path[i], path[j])) { next = j; break; }
        i = next;
    }
    return kept;
}

/** The nearest cell to the bot where a boat can be put down, within reach of its hand. */
export function launchCell(bot) {
    const { x, y, z } = bot.entity.position.floored();
    const cells = [];
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
        const top = waterTop(bot, x + dx, y, z + dz);
        if (top !== null && floats(bot, x + dx, top, z + dz)) cells.push(new Vec3(x + dx, top, z + dz));
    }
    // near enough to get into the boat from here
    const eyes = bot.entity.position.offset(0, 1.62, 0);
    return cells.filter(c => eyes.distanceTo(c.offset(0.5, 0.9, 0.5)) < REACH + 0.6).sort((a, b) => a.offset(0.5, 0.9, 0.5).distanceTo(bot.entity.position) - b.offset(0.5, 0.9, 0.5).distanceTo(bot.entity.position))[0] ?? null;
}

/** From the eyes to the nearest point of a boat, which is 1.4 wide and 0.6 high. */
function reachTo(bot, boat) {
    const eyes = bot.entity.position.offset(0, 1.62, 0), { x, y, z } = boat.position, gap = (d, half) => Math.max(0, Math.abs(d) - half);
    return Math.hypot(gap(eyes.x - x, 0.7), gap(eyes.y - y - 0.3, 0.3), gap(eyes.z - z, 0.7));
}

async function until(check, ms) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(STEP)) if (check()) return true;
    return !!check();
}

/** Puts the boat down on a cell and gets in. { boat, inside }: boat null when none was put down. */
async function launch(bot, cell) {
    const before = new Set(Object.keys(bot.entities));
    await bot.equip(boatOf(bot), 'hand');
    // a look aside first: the first turn after a walk is often not taken by the server
    const aim = cell.offset(0.5, 0.85, 0.5);
    await bot.lookAt(aim.offset(0.1, 0, 0.1), true);
    await sleep(STEP * 2);
    await bot.lookAt(aim, true);
    await sleep(STEP);
    bot.activateItem();
    const mine = () => Object.values(bot.entities).find(e => BOAT.test(e.name ?? '') && !before.has(String(e.id)) && e.position.distanceTo(bot.entity.position) < 7);
    if (!await until(mine, 1500)) return { boat: null, inside: false };
    bot.deactivateItem?.();
    const boat = mine();
    for (let tries = 0; tries < 3 && bot.vehicle !== boat && reachTo(bot, boat) <= REACH; tries++) {
        await bot.lookAt(boat.position.offset(0, 0.3, 0), true);
        bot.mount(boat);
        await until(() => bot.vehicle === boat, 700);
    }
    return { boat, inside: bot.vehicle === boat };
}

/**
 * Keeps bot.vehicle true while a boat is used: when somebody leaves it the server names those who are left in it, and
 * mineflayer only looks at who is named, so the bot counted as sitting in it for good. Returns the end of the watch.
 */
export function watchSeat(bot, boat) {
    const onSeats = ({ entityId, passengers }) => {
        if (entityId !== boat.id || passengers.includes(bot.entity.id) || bot.vehicle !== boat) return;
        bot.vehicle = null;
        bot.entity.vehicle = null;
        if (boat.passengers) boat.passengers = boat.passengers.filter(who => who !== bot.entity);
        bot.emit('dismount', boat);
    };
    bot._client.on('set_passengers', onSeats);
    return () => bot._client.removeListener('set_passengers', onSeats);
}

async function getOut(bot) {
    const say = (shift) => bot._client.write('player_input', { inputs: { shift } });
    for (let tries = 0; tries < 3 && bot.vehicle; tries++) {
        say(true);
        await until(() => !bot.vehicle, 600);
        say(false);
    }
    return !bot.vehicle;
}

/** Breaks the boat and picks it up again. */
async function takeUp(bot, boat) {
    if (!bot.entities[boat.id]) return false;
    const had = () => bot.inventory.items().filter(item => BOAT.test(item.name)).reduce((sum, item) => sum + item.count, 0), before = had();
    const axe = bot.inventory.items().find(item => /_(axe|sword)$/.test(item.name));
    if (axe) await bot.equip(axe, 'hand').catch(() => {});
    for (let hits = 0; hits < 6 && bot.entities[boat.id] && !bot.interrupt_code; hits++) {
        if (reachTo(bot, boat) > REACH) break;
        await bot.lookAt(boat.position.offset(0, 0.3, 0), true);
        bot.attack(boat);
        await until(() => !bot.entities[boat.id], 550);
    }
    // it floats up where the boat was
    const drop = () => Object.values(bot.entities).find(e => e.name === 'item' && e.position.distanceTo(boat.position) < 4);
    await until(() => had() > before || drop(), 500);
    try {
        for (const end = Date.now() + 3000; had() <= before && drop() && Date.now() < end && !bot.interrupt_code; await sleep(STEP)) {
            await bot.lookAt(drop().position.offset(0, 1, 0), true);
            bot.setControlState('forward', true);
            bot.setControlState('jump', !!bot.entity.isInWater);
        }
    } finally {
        bot.setControlState('forward', false);
        bot.setControlState('jump', false);
    }
    return had() > before;
}

/**
 * Goes over the water toward x, z by the boat that is carried, as far as the water leads nearer, gets out on the shore
 * and takes the boat along again.
 * @returns {Promise<number>} how many blocks nearer it came.
 */
export async function crossByBoat(bot, x, z, cell, way) {
    const left = () => Math.hypot(x - bot.entity.position.x, z - bot.entity.position.z), from = left();
    bot.pathfinder?.setGoal(null);
    bot.clearControlStates();
    const { boat, inside } = await launch(bot, cell);
    if (!inside) {
        const back = boat && await takeUp(bot, boat);
        log(bot, !boat ? 'The boat could not be put down here.' : `Could not get into the boat${back ? ', and took it up again' : '. It was left behind on the water'}.`);
        return 0;
    }
    const unwatch = watchSeat(bot, boat);
    let path = corners(bot, way.path), edge = way.edge, planning = null, moved_back = 0;
    const pos = boat.position.clone();
    let speed = 0, yaw = path[0] ? Math.atan2(-(path[0].x - pos.x), -(path[0].z - pos.z)) : bot.entity.yaw;
    // the server says where the boat is when it did not take a move
    const onServer = (packet) => { pos.x = packet.x; pos.y = packet.y; pos.z = packet.z; speed = 0; moved_back++; };
    bot._client.on('vehicle_move', onServer);
    const start = Date.now();
    let ticks = 0;
    try {
        while (path.length && bot.vehicle === boat && !bot.interrupt_code && moved_back < 12) {
            await sleep(10);
            for (const due = Math.floor((Date.now() - start) / STEP); ticks < due && path.length; ticks++) {
                const to = path[0], dx = to.x - pos.x, dz = to.z - pos.z, off = Math.hypot(dx, dz);
                if (off < 1.2) { path.shift(); continue; }
                const wanted = Math.atan2(-dx, -dz);
                let turn = (wanted - yaw) % (2 * Math.PI);
                if (turn > Math.PI) turn -= 2 * Math.PI; else if (turn < -Math.PI) turn += 2 * Math.PI;
                yaw += Math.max(-TURN, Math.min(TURN, turn));
                // no push while it still has to turn much, or it runs off its line and onto the shore
                speed = speed * KEPT + (Math.abs(turn) < 0.5 ? PUSH : 0);
                const nx = pos.x - Math.sin(yaw) * speed, nz = pos.z - Math.cos(yaw) * speed;
                if (floats(bot, Math.floor(nx), Math.floor(way.path[0].y), Math.floor(nz)) === false) { speed *= 0.5; pos.x += dx / off * 0.1; pos.z += dz / off * 0.1; }
                else { pos.x = nx; pos.z = nz; }
                boat.position.set(pos.x, pos.y, pos.z);
                const was = bot.entity.position.clone();
                bot.entity.position.set(pos.x, pos.y + 0.2, pos.z);
                bot.entity.yaw = yaw;
                bot._client.write('vehicle_move', { x: pos.x, y: pos.y, z: pos.z, yaw: 180 - yaw * 180 / Math.PI, pitch: 0, onGround: false });
                bot.emit('move', was);
            }
            // on from the end of this way, when more water has been loaded
            const to_go = path.length ? pos.distanceTo(path[path.length - 1]) : 0;
            if (edge && !planning && to_go < 60) {
                const last = (path[path.length - 1] ?? pos).floored();
                planning = waterWay(bot, new Vec3(last.x, way.path[0].y, last.z), x, z, 1500).then(more => {
                    if (more.won > 4) { path.push(...corners(bot, more.path)); edge = more.edge; }
                    else if (!more.edge) edge = false;
                    setTimeout(() => { planning = null; }, 400);
                }, () => { edge = false; });
            }
            if (!path.length && planning) { await planning; }
        }
    } finally {
        bot._client.removeListener?.('vehicle_move', onServer);
        await getOut(bot);
        unwatch();
    }
    await sleep(150);
    const won = from - left(), took = (Date.now() - start) / 1000;
    if (!bot.interrupt_code) await takeUp(bot, boat);
    log(bot, `Went ${Math.round(won)} blocks nearer over the water by boat in ${Math.round(took)} s${boatOf(bot) ? '' : '. The boat was left behind'}.`);
    return won;
}
