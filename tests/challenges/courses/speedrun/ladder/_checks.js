// The exact checks of the ladder. A check is data, and every answer comes from the server over RCON, never from
// what the agent says. holds(run, check) tells how much of it holds, 0 to 1.
//
//   { items: { iron_ingot: 3 } }           held by the agent, worn and in the off hand too. "a|b" counts either
//   { slots: { 'weapon.offhand': 'shield' } }
//   { dimension: 'the_nether' }            where the agent is
//   { inside: [x1, y1, z1, x2, y2, z2] }   the agent's feet, in the course's own coordinates
//   { block: { is, at: [cells], count } }  that many of the cells hold it (all of them without count)
//   { made: 'nether_portal' }              one of these is somewhere in the course. It is taken out by the asking,
//                                          so only for a goal, never for a step's `until`
//   { gone: 'end_crystal' }                none of these left of the ones the course began with
//   { traded: { gold_ingot: 6 } }          that much of the kit given away, and something that piglins give got
//   { bearing: 20, blocks: 15 }            that far from the start, within so many degrees of the nearest stronghold
//   { slain: 'ender_dragon' }              the one the setup summoned (tag ch_dragon): it was seen dying. Others are removed

import { position } from '../../../lib/job.js';

const LOOT = ['book', 'enchanted_book', 'iron_boots', 'potion', 'splash_potion', 'iron_nugget', 'ender_pearl', 'dried_ghast', 'string', 'quartz', 'obsidian',
    'crying_obsidian', 'fire_charge', 'leather', 'soul_sand', 'nether_brick', 'spectral_arrow', 'gravel', 'blackstone'];

const number = (reply) => Number(reply.match(/count: (\d+)/i)?.[1] ?? 0);
const share = (have, want) => Math.min(1, have / want);
const least = (list) => Math.min(...list);

/** How many of an item the agent has anywhere on it. */
export async function count({ rcon, agent }, items) {
    let total = 0;
    for (const item of items.split('|')) for (const slots of ['container.*', 'armor.*', 'weapon.offhand'])
        total += number(await rcon.run(`execute if items entity ${agent} ${slots} ${item}`));
    return total;
}

function boxOf({ cell, course }) {
    const [x, y, z] = cell.abs([-1, -1, -1]);
    return `x=${x},y=${y},z=${z},dx=${course.size[0] + 2},dy=${course.size[1] + 2},dz=${course.size[2] + 2}`;
}

const kinds = {
    items: async (run, want) => {
        const got = [];
        for (const [item, n] of Object.entries(want)) got.push(share(await count(run, item), n));
        return got.reduce((a, b) => a + b, 0) / got.length;
    },
    slots: async ({ rcon, agent }, want) => {
        let held = 0;
        for (const [slot, item] of Object.entries(want)) if (number(await rcon.run(`execute if items entity ${agent} ${slot} ${item}`))) held++;
        return held / Object.keys(want).length;
    },
    dimension: async ({ rcon, agent }, name) => (await rcon.run(`data get entity ${agent} Dimension`)).includes(`minecraft:${name}`) ? 1 : 0,
    inside: async ({ rcon, agent, cell }, box) => {
        const pos = await position(rcon, agent);
        if (!pos) return 0;
        const from = cell.abs(box.slice(0, 3)), to = cell.abs(box.slice(3));
        return pos.every((v, i) => v >= from[i] - 0.01 && v <= to[i] + 1.01) ? 1 : 0;
    },
    block: async ({ rcon, cell }, { is, at, count: wanted = at.length }) => {
        let found = 0;
        for (const spot of at) {
            if (!/failed/i.test(await rcon.run(`execute if block ${cell.abs(spot).join(' ')} ${is}`))) found++;
            if (found >= wanted) break;
        }
        return share(found, wanted);
    },
    made: async ({ rcon, cell, course }, block) => {
        const [sx, sy, sz] = course.size, layers = Math.floor(32768 / (sx * sz));
        for (let y = 0; y < sy; y += layers) {
            const reply = await rcon.run(`fill ${cell.abs([0, y, 0]).join(' ')} ${cell.abs([sx - 1, Math.min(sy, y + layers) - 1, sz - 1]).join(' ')} structure_void replace ${block}`);
            if (/filled \d+/i.test(reply)) return 1;
        }
        return 0;
    },
    gone: async (run, type) => {
        const reply = await run.rcon.run(`execute if entity @e[type=${type},${boxOf(run)}]`);
        if (!/count: \d+|failed/i.test(reply)) throw new Error(`no count of ${type}: ${reply}`); // silence is not "none left"
        const left = number(reply);
        if (run.state.first === undefined && !left) throw new Error(`no ${type} to begin with`); // the arena's fault, so the try is void
        run.state.first ??= left;
        return 1 - left / run.state.first;
    },
    traded: async (run, want) => {
        const got = [];
        for (const [item, n] of Object.entries(want)) {
            const left = await count(run, item);
            run.state[item] ??= left;
            got.push(share(run.state[item] - left, n));
        }
        if (least(got) < 1) return least(got) * 0.9;
        for (const item of LOOT) if (await count(run, item)) return 1; // not just anything new: dug ground is no trade
        return 0.9;
    },
    bearing: async (run, degrees, { blocks }) => {
        const { rcon, cell, course, agent, state } = run;
        const start = cell.abs(course.start);
        if (!state.stronghold) {
            const reply = await rcon.run(`execute positioned ${start.join(' ')} run locate structure minecraft:stronghold`);
            const at = reply.match(/\[(-?\d+), [^,]+, (-?\d+)\]/);
            if (!at) throw new Error(`no stronghold found: ${reply}`);
            state.stronghold = [Number(at[1]), Number(at[2])];
        }
        const pos = await position(rcon, agent);
        if (!pos) return 0;
        const dx = pos[0] - start[0] - 0.5, dz = pos[2] - start[2] - 0.5;
        const off = Math.abs(Math.atan2(dz, dx) - Math.atan2(state.stronghold[1] - start[2], state.stronghold[0] - start[0])) * 180 / Math.PI;
        return Math.min(off, 360 - off) <= degrees ? share(Math.hypot(dx, dz), blocks) : 0;
    },
    slain: async ({ rcon, state }, type) => {
        if (!state.tag) { // a tag of this try alone: one of an earlier try, saved out of reach of the setup, may come back with its old tags
            state.tag = `ch_${Date.now().toString(36)}`;
            await rcon.run(`tag @e[type=${type},tag=ch_dragon,x=0,y=100,z=0,sort=nearest,limit=1] add ${state.tag}`);
        }
        await rcon.run(`kill @e[type=${type},tag=!${state.tag}]`);
        const answer = await rcon.run(`data get entity @e[type=${type},tag=${state.tag},limit=1] Health`);
        const health = answer.match(/(-?[\d.]+)f\s*$/);
        if (health) state.health = Number(health[1]);
        // a dragon is never seen at 0, and the first two killed here were counted as alive. In the air its last blow puts it
        // back to 1 health in the phase of dying (9). Sitting it is dead at once, and @e does not name the dead: gone, with no
        // more left than one blow takes, when the server is asked twice
        if (health && state.health <= 1 && / 9\s*$/.test(await rcon.run(`data get entity @e[type=${type},tag=${state.tag},limit=1] DragonPhase`))) state.health = 0;
        state.gone = !health && /No entity/i.test(answer) && state.health <= 25 ? (state.gone ?? 0) + 1 : 0;
        if (state.gone >= 2) state.health = 0;
        if (state.health === undefined) throw new Error(`no ${type} to begin with`);
        state.full ??= state.health;
        return state.full ? 1 - state.health / state.full : 0;
    },
};

export async function holds(run, check) {
    const got = [];
    for (const [kind, want] of Object.entries(check)) if (kinds[kind]) got.push(await kinds[kind](run, want, check));
    if (!got.length) throw new Error(`No such check: ${JSON.stringify(check)}`);
    return least(got);
}
