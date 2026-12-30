// destroyCrystals without a server: the real skill and pathfinder of this worktree, the game's physics, an End read from
// region files, ten crystals that are shown from 64 blocks as Paper does, and arrows flown with the spread the bow adds.
// No dragon; with --fireballs 15 what it leaves behind, on normal, every 15 s. For the way round the island and the report, before a turn on a server is spent. Bars are
// the thin crosses they are in the game. What counts is end_fight.js.
//   node tests/agent/end_sim.js --region <folder with r.0.0.mca ...> [--from 60,0] [--arrows 30] [--seconds 300]

import { EventEmitter } from 'events';
import { createRequire } from 'module';
import { readFileSync } from 'fs';
import path from 'path';
import zlib from 'zlib';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { Vec3 } from 'vec3';

const argv = yargs(hideBin(process.argv)).option('region', { type: 'string' }).option('from', { type: 'string', default: '64,0' })
    .option('arrows', { type: 'number', default: 30 }).option('seconds', { type: 'number', default: 300 }).option('trace', { type: 'boolean', default: false }).option('fireballs', { type: 'number', default: 0, describe: 'one on the bot every so many seconds' })
    .option('reflexes', { type: 'boolean', default: false }).parse();
const require = createRequire(path.resolve('main.js'));
const registry = require('prismarine-registry')('1.21.6'), Block = require('prismarine-block')(registry), nbt = require('prismarine-nbt');
const { Physics, PlayerState } = require('prismarine-physics');
const { pathfinder } = require('mineflayer-pathfinder');

// ---- the land ----
const files = new Map(), columns = new Map(), states = new Map(), changed = new Map();
function stateOf(name, props) {
    const key = name + JSON.stringify(props ?? {});
    if (!states.has(key)) {
        const block = registry.blocksByName[name.replace('minecraft:', '')];
        let id = block?.defaultState ?? 0;
        if (block && props) id = Block.fromProperties(block.id, Object.fromEntries(Object.entries(props).map(([k, v]) => [k, v === 'true' ? true : v === 'false' ? false : /^\d+$/.test(v) ? Number(v) : v])), 0).stateId ?? id;
        states.set(key, id);
    }
    return states.get(key);
}
function column(cx, cz) {
    const key = `${cx},${cz}`;
    if (columns.has(key)) return columns.get(key);
    const name = `r.${cx >> 5}.${cz >> 5}.mca`;
    if (!files.has(name)) { try { files.set(name, readFileSync(path.join(argv.region, name))); } catch { files.set(name, null); } }
    const file = files.get(name), at = ((cx & 31) + (cz & 31) * 32) * 4;
    let made = null;
    if (file && file.readUInt32BE(at)) {
        const start = (file.readUInt32BE(at) >>> 8) * 4096, length = file.readUInt32BE(start);
        const root = nbt.simplify(nbt.parseUncompressed(zlib.inflateSync(file.subarray(start + 5, start + 4 + length))));
        made = new Map();
        for (const section of root.sections) {
            const { palette, data } = section.block_states ?? {};
            if (!palette) continue;
            const ids = palette.map(p => stateOf(p.Name, p.Properties)), cells = new Uint16Array(4096);
            if (!data) cells.fill(ids[0]);
            else {
                const bits = Math.max(4, Math.ceil(Math.log2(palette.length))), per = Math.floor(64 / bits), mask = (1n << BigInt(bits)) - 1n;
                const longs = data.map(l => typeof l === 'bigint' ? BigInt.asUintN(64, l) : (BigInt.asUintN(32, BigInt(l[0])) << 32n) | BigInt.asUintN(32, BigInt(l[1])));
                for (let i = 0; i < 4096; i++) cells[i] = ids[Number((longs[Math.floor(i / per)] >> BigInt((i % per) * bits)) & mask)];
            }
            made.set(section.Y, cells);
        }
    }
    columns.set(key, made);
    return made;
}
const stateAt = (x, y, z) => changed.get(`${x},${y},${z}`) ?? column(x >> 4, z >> 4)?.get(y >> 4)?.[((y & 15) << 8) | ((z & 15) << 4) | (x & 15)] ?? 0;
const typeAt = (x, y, z) => registry.blocksByStateId[stateAt(x, y, z)];

// ---- the body ----
const [fx, fz] = argv.from.split(',').map(Number);
let top = 120;
while (top > 20 && typeAt(fx, top, fz).boundingBox !== 'block') top--;
const bot = new EventEmitter();
bot.setMaxListeners(200);
const bag = { bow: 1, arrow: argv.arrows, diamond_sword: 1, iron_pickaxe: 2, cobblestone: 128, cooked_beef: 20 };
const itemOf = (name) => ({ name, type: registry.itemsByName[name].id, count: bag[name], maxDurability: 384, durabilityUsed: 0, enchants: [], nbt: null });
let drawn = 0;
Object.assign(bot, {
    username: 'sim', registry, version: '1.21.6', majorVersion: '1.21', supportFeature: f => registry.supportFeature(f), interrupt_code: false,
    game: { minY: 0, height: 256, gameMode: 'survival', dimension: 'the_end' }, food: 20, health: 20, oxygenLevel: 20, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
    entity: { id: 0, position: new Vec3(fx + 0.5, top + 1, fz + 0.5), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false,
        isCollidedVertically: false, yaw: 0, pitch: 0, effects: {}, attributes: {}, height: 1.8, width: 0.6, eyeHeight: 1.62 },
    controlState: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false },
    modes: { isOn: (mode) => argv.reflexes && mode === 'self_preservation', pause() {}, unpause() {}, isPaused: () => false },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); if (!column(x >> 4, z >> 4)) return null; const b = Block.fromStateId(stateAt(x, y, z), 0); b.position = new Vec3(x, y, z); return b; },
    getEquipmentDestSlot: () => 0, nearestEntity: () => null, stopDigging() {}, _client: { write() {} }, waitForTicks: (n) => new Promise(resolve => setTimeout(resolve, n * 50)),
    look: async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; },
    lookAt: async (p) => { const e = bot.entity.position.offset(0, 1.62, 0), d = p.minus(e); bot.entity.yaw = Math.atan2(-d.x, -d.z); bot.entity.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z)); },
    setControlState: (k, v) => { bot.controlState[k] = v; }, getControlState: k => bot.controlState[k], clearControlStates: () => { for (const k in bot.controlState) bot.controlState[k] = false; },
    equip: async (item) => { bot.heldItem = typeof item === 'number' ? itemOf(registry.items[item].name) : item; },
    tool: { equipForBlock: async () => { bot.heldItem = itemOf('iron_pickaxe'); } }, digTime: () => 400,
    dig: async (block) => { await new Promise(resolve => setTimeout(resolve, 400)); changed.set(`${block.position.x},${block.position.y},${block.position.z}`, 0); },
    placeBlock: async (against, face) => { const p = against.position.plus(face); await new Promise(resolve => setTimeout(resolve, 100)); changed.set(`${p.x},${p.y},${p.z}`, registry.blocksByName.cobblestone.defaultState); bag.cobblestone--; },
    activateItem: () => { drawn = Date.now(); }, deactivateItem: () => { if (bot.heldItem?.name === 'bow' && Date.now() - drawn > 950 && bag.arrow > 0) { bag.arrow--; loose(); } drawn = 0; },
});
let output = '';
Object.defineProperty(bot, 'output', { get: () => output, set: (text) => { if (argv.trace && text.length > output.length) process.stdout.write(`${secs()} s ${bot.entity.position.floored()}: ${text.slice(output.length)}`); output = text; } });
bot.inventory = { items: () => Object.keys(bag).filter(name => bag[name] > 0).map(itemOf), slots: [], count: (id) => bag[registry.items[id].name] ?? 0 };
bot.world = { getBlock: bot.blockAt, getBlockType: (p) => typeAt(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)).id, getColumnAt: () => ({}) };
bot.physics = Physics(registry, bot.world);
pathfinder(bot);

// ---- the crystals and the arrows ----
const { PILLARS } = await import('../../src/agent/library/end_math.js');
const standing = [];
PILLARS.forEach(({ x, z }, i) => { for (let y = 112; y > 60; y--) if (typeAt(x, y, z).name === 'bedrock') { standing.push({ id: 100 + i, name: 'end_crystal', isValid: true, metadata: [], position: new Vec3(x + 0.5, y + 1, z + 0.5), caged: typeAt(x + 2, y + 1, z).name === 'iron_bars' }); break; } });
const arrows = [];
const spread = () => 0.0172275 * (Math.random() - Math.random());
function loose() {
    const { yaw, pitch } = bot.entity, e = bot.entity.position;
    arrows.push({ p: e.offset(0, 1.52, 0), v: new Vec3(-Math.sin(yaw) * Math.cos(pitch) + spread(), Math.sin(pitch) + spread(), -Math.cos(yaw) * Math.cos(pitch) + spread()).scaled(3), age: 0 });
}
function stops(x, y, z) {
    const block = typeAt(Math.floor(x), Math.floor(y), Math.floor(z));
    if (block.name === 'iron_bars') return Math.abs(x - Math.floor(x) - 0.5) < 1 / 16 || Math.abs(z - Math.floor(z) - 0.5) < 1 / 16;
    return block.boundingBox === 'block';
}
function fly() {
    for (const arrow of [...arrows]) {
        for (let i = 1; i <= 40; i++) {
            const at = arrow.p.plus(arrow.v.scaled(i / 40));
            const hit = standing.find(c => Math.abs(at.x - c.position.x) < 1.3 && Math.abs(at.z - c.position.z) < 1.3 && at.y > c.position.y - 0.3 && at.y < c.position.y + 2.3);
            if (hit) { standing.splice(standing.indexOf(hit), 1); arrow.done = true; break; }
            if (stops(at.x, at.y, at.z)) { arrow.done = true; break; }
        }
        arrow.p = arrow.p.plus(arrow.v);
        arrow.v = new Vec3(arrow.v.x * 0.99, arrow.v.y * 0.99 - 0.05, arrow.v.z * 0.99);
        if (arrow.done || ++arrow.age > 200) arrows.splice(arrows.indexOf(arrow), 1);
    }
    const me = bot.entity.position;
    bot.entities = { 0: bot.entity };
    for (const c of clouds) bot.entities[c.id] = c;
    for (const c of standing) if (Math.hypot(c.position.x - me.x, c.position.z - me.z) <= 64) bot.entities[c.id] = c;
}

// what a fireball leaves: a disc 3 wide that grows to 7 in half a minute and takes 6 a second on normal, after a second
const clouds = [];
// a fireball is a block wide: over a hole of one block it bursts on the rim
const burst = (pos) => { const p = pos.clone(); while ([[1, 0], [-1, 0], [0, 1], [0, -1]].every(([a, b]) => bot.blockAt(p.offset(a, 0.1, b))?.boundingBox === 'block')) p.y = Math.floor(p.y + 0.01) + 1; return p; };
let hurt_at = -100, low = 20, in_cloud = 0;
function burn() {
    const me = bot.entity.position;
    if (argv.fireballs && ticks % (argv.fireballs * 20) === argv.fireballs * 20 - 1) clouds.push({ id: 900 + ticks, name: 'area_effect_cloud', isValid: true, position: burst(me), metadata: { 8: 3 }, born: ticks });
    for (const c of [...clouds]) {
        const age = ticks - c.born;
        c.metadata[8] = 3 + 4 * age / 600;
        if (age > 600) { clouds.splice(clouds.indexOf(c), 1); continue; }
        if (age < 20 || Math.hypot(me.x - c.position.x, me.z - c.position.z) > c.metadata[8] || me.y > c.position.y + 0.5 || me.y + 1.8 < c.position.y) continue;
        in_cloud++;
        if (ticks - hurt_at >= 20) { hurt_at = ticks; bot.health = Math.max(0.5, bot.health - 6); bot.lastDamageTime = Date.now(); low = Math.min(low, bot.health); bot.emit('health'); if (argv.trace) console.log(`${secs()} s hurt in a cloud at ${me.floored()}: ${bot.health}, cloud ${(c.position.y - me.y).toFixed(1)} over the feet and ${Math.hypot(me.x - c.position.x, me.z - c.position.z).toFixed(1)} beside, age ${(age / 20).toFixed(0)} s, reflex ${!!bot.escaping}, digs ${!!bot.targetDigBlock}, keys ${Object.entries(bot.controlState ?? {}).filter(([, v]) => v).map(([k]) => k[0]).join('')}`); }
    }
    if (ticks % 40 === 0 && bot.health < 20) { bot.health = Math.min(20, bot.health + 1); bot.emit('health'); }
}

const began = Date.now(), secs = () => ((Date.now() - began) / 1000).toFixed(0);
let ticks = 0, slow = 0;
fly();
setInterval(() => {
    const t = performance.now();
    for (let due = Math.floor((Date.now() - began) / 50), n = 0; ticks < due && n < 4; ticks++, n++) {
        const state = new PlayerState(bot, bot.controlState);
        bot.physics.simulatePlayer(state, bot.world);
        state.apply(bot);
        burn();
        fly();
        bot.emit('physicsTick');
    }
    slow = Math.max(slow, performance.now() - t);
}, 10);
const { destroyCrystals } = await import('../../src/agent/library/end.js');
const { initRegistry } = await import('../../src/utils/mcdata.js').catch(() => ({}));
initRegistry?.(registry);
console.log(`${standing.length} crystals, ${standing.filter(c => c.caged).length} in cages`);
if (argv.reflexes) {
    const { startTickPhase } = await import('../../src/utils/tick.js');
    startTickPhase(bot, 'early'); startTickPhase(bot, 'late');
    (await import('../../src/agent/reflexes.js')).installReflexes(bot);
}
setTimeout(() => { bot.interrupt_code = true; bot.pathfinder.stop(); }, argv.seconds * 1000);
const done = await destroyCrystals(bot).catch(err => err.stack);
console.log(`${done} after ${secs()} s, ${standing.length} really standing, ${argv.arrows - bag.arrow} arrows shot, lowest health ${low}, ${(in_cloud / 20).toFixed(1)} s in clouds, longest tick ${Math.round(slow)} ms\n${output.split('\n').filter(l => !/^Found|^$/.test(l)).slice(-6).join('\n')}`);
process.exit(0);
