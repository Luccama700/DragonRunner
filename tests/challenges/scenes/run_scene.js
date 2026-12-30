// Runs one agent through one danger scene (courses/speedrun/scenes) and measures it. Like job.js, what counts is
// read from the Minecraft server. What differs from a course: the agent works toward a goal by its own loop, as in
// the live run, with a scripted model behind it (scripted_model.js). Its job begins, then the danger comes, and
// what is measured is whether it lives, whether the job goes on, and how soon anything reacted.
//
// Times, all counted from the danger (danger_at: just before the first command that brings it):
//   reaction    the first moment the body did something about it: an action other than the job's is running (a
//               reflex, or what the model answered), by the framework's own status, or a hit was dealt. An action
//               that ran before the danger came is none, until it has ended and come again. The shield and other key
//               presses inside a tick do not show in the status, so they are not seen here
//   model_turn  the first time the model was asked, by the scripted model's own clock. That can be because the job
//               was done, or after it was all over, so in_danger says whether it was while the danger was there
//   hurt        the first damage taken
// Each is null when it never happened.

import process from 'process';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { Builder } from '../lib/cell.js';
import { mob } from '../lib/parts.js';
import { position, score, itemCount, teleport, park } from '../lib/job.js';

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const round1 = (value) => Math.round(value * 10) / 10;
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// Which scenes and rules a result was made with: results of different ones are not to be added up
const RULES = ['run_scene.js', 'scripted_model.js', '../lib/cell.js', '../courses/speedrun/scenes/index.js'].map(file => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r/g, ''));
const versionOf = (course) => createHash('sha1').update(RULES.slice(0, 3).join() + RULES[3].replace(/const SCENES = \{[\s\S]*?\n\};/, '') + course.source).digest('hex').substring(0, 8);

// SCENES_CALM=1: everything but the danger, to see that the job can be done at all. Such rows go by a name of their own
const CALM = process.env.SCENES_CALM === '1';

const MOVE = 160; // blocks from one try's place to the next, more than anything looks around

async function number(rcon, agent, field) {
    const match = (await rcon.run(`data get entity ${agent} ${field}`)).match(/(-?[\d.]+)[a-z]?\s*$/i);
    return match ? Number(match[1]) : null;
}

/** What each agent of a solution is doing, as its framework says: { status, action }. null when it does not say. */
function statusOf(solution, agent) {
    const at = Date.now(); // what it says is no older than this
    return new Promise(resolve => solution.socket.timeout(1500).emit('get-agent-statuses', (err, all) => {
        const mine = err || !Array.isArray(all) ? null : all.find(entry => entry.name === agent);
        resolve(mine ? { ...mine, at } : null);
    }));
}

/**
 * Brings an agent's health down to where a scene starts. Not by a hit: a big one just taken has the reflexes think
 * the bot is dying, and it ran off before the scene began. The most health it can have is lowered, a heart at a time.
 */
async function lowerHealth(rcon, agent, health) {
    let name = 'minecraft:max_health';
    const most = (value) => rcon.run(`attribute ${agent} ${name} base set ${value}`);
    if (!/set to|Base value/i.test(await most(20))) { name = 'minecraft:generic.max_health'; await most(20); }
    for (let now = 18; now > health; now -= 2) { await most(now); await sleep(150); }
    await most(health);
    await sleep(150);
    await most(20);
    const is = await number(rcon, agent, 'Health');
    if (Math.abs(is - health) > 1) throw new Error(`health is ${is} at the start, not ${health}`);
}

/**
 * @param {object} job - course (a scene), repeat, solution, agent, cell, model (a ScriptedModel).
 * @returns {object} the result row. A try the runner could not hold is `invalid`: written down, and not counted.
 */
export async function runScene(job) {
    try { return await play(job); } catch (err) {
        console.error(`${job.course.name}: ${err.stack}`);
        return { ...emptyRow(job), invalid: true, note: `runner error: ${err.message}` };
    }
}

const emptyRow = ({ course, repeat, solution, agent }) => ({
    solution: solution.name, course: course.name, scene: course.scene, seed: course.seed, repeat, agent,
    success: false, time: 0, deaths: 0, damage: 0, still: 0, attempts: 0, griefed: 0, flooded: 0, progress: 0, score: 0,
    danger: false, goes_on: false, reaction: null, reaction_how: null, model_turn: null, in_danger: false, asked: null, hurt: null, at_danger: null, hp_left: null, invalid: false, version: versionOf(course),
    note: '', reports: [], trace: [],
});

async function play({ course, repeat, solution, agent, cell, model }) {
    const { danger, job } = course;
    const result = emptyRow({ course, repeat, solution, agent });
    const present = async () => {
        for (let i = 0; i < 60 && !solution.inGame(agent) && !solution.exited; i++) await sleep(1000);
        if (!solution.inGame(agent)) return false;
        // in a game, but in this server's? An agent sent to another world is taken out of it at once, with its solution
        for (let i = 0; i < 20; i++) { if (await position(cell.rcon, agent)) return true; await sleep(500); }
        console.error(`${agent} is in a game, but not on this server. ${solution.name} is stopped.`);
        await solution.stop();
        return false;
    };
    const invalid = (note) => ({ ...result, invalid: true, note });
    if (!await present()) return invalid('agent not in game');

    // set up, as job.js does it
    const quiet = async () => {
        model.script(agent, () => null);
        for (const name of ['endGoal', 'stop', 'clearChat']) await Promise.race([solution.command(agent, name), sleep(3000)]);
    };
    await quiet();
    const rcon = cell.rcon;
    // a place of its own for every try: the framework remembers for minutes where it died, and takes nothing there
    const old = await cell.move(MOVE, course.dimension ?? 'overworld');
    await park(rcon, agent, cell);
    await old.release();
    await old.unload();
    await rcon.run(`clear ${agent}`);
    // enemies that got out of the box of an earlier try or run
    const strays = async () => {
        const [x, , z] = cell.abs([-36, 0, -36]);
        await rcon.run(`kill @e[tag=ch_target,x=${x},y=-64,z=${z},dx=128,dy=400,dz=128]`);
    };
    await strays();
    const failures = await cell.build(course);
    if (failures.length) return invalid(`build problems: ${failures.slice(0, 3).join(' | ')}`);
    await sleep((course.settle ?? 1) * 1000);
    await cell.killEntities(course.size, 'item');
    const start = cell.abs(course.start);
    await rcon.run(`gamemode survival ${agent}`);
    await rcon.run(`clear ${agent}`);
    for (const [item, count, slot] of course.kit ?? [])
        await rcon.run(slot ? `item replace entity ${agent} ${slot} with ${item} ${count}` : `give ${agent} ${item} ${count}`);
    await rcon.run(`spawnpoint ${agent} ${start.join(' ')}`);
    await teleport(rcon, agent, `${start[0] + 0.5} ${start[1]} ${start[2] + 0.5} ${course.yaw ?? -90} 0`);
    await rcon.run(`effect give ${agent} minecraft:instant_health 1 20 true`);
    await rcon.run(`effect give ${agent} minecraft:saturation 1 20 true`);
    await sleep(2500); // the agent's client catches up with the new place and inventory
    if (!await present()) return invalid('agent process restarted during the setup');
    await rcon.run(`effect clear ${agent}`);
    // hunger never starts at 20: below it the hidden saturation is known to be used up. A full one gives back a
    // point of health every half second, more than a zombie takes, and no scene was ever lost
    // At 18 or more health comes back by itself, so a scene that starts hurt starts at 17
    const { health = 20, food = health < 20 ? 17 : 19 } = course.starts ?? {};
    await rcon.run(`effect give ${agent} minecraft:hunger 60 255 true`);
    for (let i = 0; i < 300 && await number(rcon, agent, 'foodLevel') > food; i++) await sleep(30);
    await rcon.run(`effect clear ${agent} minecraft:hunger`);
    if (health < 20) await lowerHealth(rcon, agent, health);
    await sleep(3200); // a loss of health is news to the reflexes for 3 seconds
    await teleport(rcon, agent, `${start[0] + 0.5} ${start[1]} ${start[2] + 0.5} ${course.yaw ?? -90} 0`);
    if (!await statusOf(solution, agent) && !await statusOf(solution, agent)) return invalid('the framework does not say what its agent is doing');
    await rcon.run(`scoreboard objectives add pf_blaze minecraft.killed:minecraft.blaze`);
    for (const objective of ['pf_deaths', 'pf_dmg', 'pf_dealt', 'pf_blaze']) await rcon.run(`scoreboard players set ${agent} ${objective} 0`);

    // what a scene's own functions get
    const state = { pos: null, hp: health, air: 300, food };
    const ctx = {
        rcon, agent, state,
        abs: (p) => cell.abs(course.place(p)),
        at: (p) => cell.abs(course.place(p)).join(' '),
        /** Whether one of these cells of the scene holds the block. */
        async block(name, cells) {
            for (const p of cells) if (!/failed/i.test(await rcon.run(`execute if block ${ctx.at(p)} ${name}`))) return true;
            return false;
        },
        /** A console command of the scene. It has to work: a danger that did not come would look like a pass. */
        async run(command) {
            const reply = await rcon.run(command);
            if (/^(Unknown|Incorrect|Invalid|Expected|That position|Could not|An unexpected|Too many|No blocks)/.test(reply)) throw new Error(`${command} -> ${reply}`);
            return reply;
        },
        /** How many of the scene's enemies are within so many blocks of the agent. */
        async enemies(radius) {
            return Number((await rcon.run(`execute at ${agent} if entity @e[tag=ch_target,distance=..${radius}]`)).match(/count: (\d+)/i)?.[1] ?? 0);
        },
        count: (item) => itemCount(rcon, agent, item),
        score: (objective) => score(rcon, agent, objective),
        near: (p, radius) => !!state.pos && distance(state.pos, ctx.abs(p).map((v, i) => i === 1 ? v : v + 0.5)) <= radius,
        /** Summons an enemy, able to move at once. angry: it is after the agent from the start. */
        async enemy(type, p, { angry = false, nbt = '' } = {}) {
            const parts = [nbt || 'attributes:[{id:"minecraft:follow_range",base:48.0}]'];
            if (angry) {
                const uuid = (await rcon.run(`data get entity ${agent} UUID`)).match(/\[I;[^\]]*\]/)?.[0];
                parts.push('AngerTime:12000', `AngryAt:${uuid}`);
            }
            const b = new Builder();
            mob(b, type, ...course.place(p), parts.join(','));
            const [{ at, nbt: full }] = b.ops;
            const [x, y, z] = cell.abs(at);
            const reply = await rcon.run(`summon ${type} ${x + 0.5} ${y} ${z + 0.5} ${full.replace('NoAI:1b', 'NoAI:0b')}`);
            if (!/Summoned/i.test(reply)) throw new Error(`summon ${type}: ${reply}`);
        },
    };

    // the job begins: the goal loop asks the model, and the model gives the job
    let phase = 'job', job_at = null, refused = null, clear_since = null;
    for (const [mode_name, on] of Object.entries({ ...course.modes })) await solution.command(agent, 'setMode', { mode_name, on });
    const script = model.script(agent, async ({ ahead, coding }) => {
        if (coding) return { text: '```\n' + (course.code ?? '') + '\n```' };
        // with nobody left to fight, or the way out reached, it goes on with its job, as anyone would
        const asked_in = ahead ? 'ahead' : phase === 'danger' && clear_since ? 'after' : phase;
        const command = asked_in === 'danger' && danger.answer ? danger.answer : job.command;
        return { command: typeof command === 'function' ? await command(ctx) : command, asked_in };
    }, ({ command, asked_in }) => {
        job_at ??= Date.now();
        result.attempts++;
        result.reports.push([Date.now(), `${asked_in}: ${JSON.stringify(command)}`]);
    });
    const began = Date.now();
    solution.command(agent, 'goal', { prompt: 'Do the job you were given, and stay alive.' }).then(res => { refused = res?.error ?? null; });
    const job_name = (typeof job.command === 'function' ? await job.command(ctx) : job.command).name;

    let danger_at = null, before = null, job_from = null, ended = null, status = null, asking = false, polls = 0, over_at = null, running_before = null;
    const label = () => status?.status === 'acting' ? status.action : null;
    const react = (how) => { if (danger_at && result.reaction === null) { result.reaction = round1((Date.now() - danger_at) / 1000); result.reaction_how = how; } };
    while (!ended) {
        await sleep(100);
        polls++;
        const now = Date.now();
        // asked beside the loop, since the answer can take a while when a process is busy
        if (!asking) { asking = true; statusOf(solution, agent).then(s => { status = s; asking = false; }); }
        const pos = await position(rcon, agent);
        if (pos) state.pos = pos;
        const hp = await number(rcon, agent, 'Health');
        if (hp !== null) state.hp = hp;
        if (polls % 2 === 0) { state.air = await number(rcon, agent, 'Air') ?? state.air; state.food = await number(rcon, agent, 'foodLevel') ?? state.food; }
        if (pos) result.trace.push([now, ...pos.map(round1), round1(state.hp), state.air, status?.action ?? status?.status ?? '?']);
        if (await score(rcon, agent, 'pf_deaths') > 0 || hp === 0) { ended = 'died'; break; }
        if (!solution.inGame(agent)) { ended = 'process ended'; break; }

        if (!danger_at) {
            if (job_from === null && polls > 3) try { job_from = await job.measure(ctx); } catch { /* asked again */ }
            if (refused) return invalid(`the goal was refused: ${refused}`);
            const due = danger.first ? script.asked.length > 0 : job_at && now - job_at > (danger.after ?? 0) * 1000;
            if (due && (!danger.when || await danger.when(ctx))) {
                before = await job.measure(ctx);
                running_before = label();
                result.at_danger = { hp: state.hp, food: state.food, doing: status?.action ?? status?.status ?? null };
                danger_at = Date.now();
                if (!CALM) await danger.act?.(ctx);
                result.danger = true;
                phase = 'danger';
            }
            else if (now - began > (danger.wait ?? 40) * 1000) { ended = 'the danger never came'; break; }
            continue;
        }
        if (status?.at >= danger_at) {
            if (label() !== running_before) running_before = null;
            if (label() && label() !== running_before && ![job_name, 'its goal', 'an action'].includes(label())) react(label());
        }
        if (result.hurt === null && await score(rcon, agent, 'pf_dmg') > 0) result.hurt = round1((Date.now() - danger_at) / 1000);
        if (result.reaction === null && await score(rcon, agent, 'pf_dealt') > 0) react('hit');
        // the danger is over when the scene says so, or no enemy has been within 20 blocks for 3 seconds
        if (polls % 3 === 0) {
            const over = danger.over ? await danger.over(ctx) : !await ctx.enemies(20);
            clear_since = over ? clear_since ?? now : null;
            phase = clear_since && now - clear_since > 3000 ? 'after' : 'danger';
            if (phase === 'after') over_at ??= clear_since;
            if (phase === 'after' && await job.measure(ctx) - before >= job.need) ended = 'done';
        }
        if (now - danger_at > course.seconds * 1000) ended = 'time';
    }

    const since = danger_at ?? began;
    result.time = round1((Date.now() - since) / 1000);
    result.deaths = await score(rcon, agent, 'pf_deaths');
    result.damage = await score(rcon, agent, 'pf_dmg') / 10;
    if (result.deaths > 0) ended = 'died'; // in the last moment
    // the job was done and the danger never came: it was kept from coming, by lava that was closed off for one, or gone
    // round. That is the best way through there is
    const at_start = before ?? job_from;
    const gained = ended !== 'died' && at_start !== null ? await job.measure(ctx) - at_start : 0;
    result.goes_on = gained >= job.need;
    // a scene where nothing is wrong is there for the model NOT to be woken: every question costs a turn
    // (planned ahead is asked while the body works on, so it is counted apart)
    const turns = script.asked.filter(asked => danger_at && asked.at >= danger_at && asked.at <= Date.now() && !asked.ahead);
    const asked = turns.length;
    result.planned = script.asked.filter(asked => asked.ahead).length;
    const too_often = course.asks !== undefined && asked > course.asks;
    result.success = ended !== 'died' && ended !== 'process ended' && result.goes_on && !too_often;
    const turn = turns[0];
    if (turn) {
        result.model_turn = round1((turn.at - danger_at) / 1000);
        result.in_danger = !over_at || turn.at < over_at;
        result.asked = turn.about.split('SYSTEM: Go on with')[0].replace(/\s+/g, ' ').trim().slice(-120);
    }
    result.hp_left = ended === 'died' ? 0 : round1(state.hp);
    result.trace = result.trace.map(([at, ...rest]) => [round1((at - since) / 1000), ...rest]);
    result.note = `${ended}, job ${round1(gained)} of ${job.need}${too_often ? `, and the model was asked ${asked} times over nothing` : ''}`;
    result.progress = result.success ? 1 : result.goes_on || ended === 'died' ? 0 : 0.5;
    result.score = result.success ? 100 : ended === 'died' ? 0 : 50;
    result.reports = result.reports.map(([at, text]) => [round1((at - since) / 1000), text])
        .concat(script.asked.map(asked => [round1((asked.at - since) / 1000), `asked: ${asked.about}`])).sort((a, b) => a[0] - b[0]);
    await strays();
    await rcon.run(`effect give ${agent} minecraft:resistance 60 255 true`);
    await rcon.run(`effect give ${agent} minecraft:fire_resistance 60 0 true`);
    await quiet();
    return result;
}

/** One line of results.jsonl, the form every part of the suite shares. */
export function resultLine(row) {
    return JSON.stringify({
        suite: 'scenes', scene: row.scene, seed: row.seed, solution: row.solution + (CALM ? '+calm' : ''), try: row.repeat, passed: row.success, died: row.deaths > 0,
        seconds: row.time, hp_left: row.hp_left, limit: row.limit ?? null, sight: row.sight ?? null, turns: row.attempts,
        detail: { version: row.version, invalid: row.invalid, danger: row.danger, at_danger: row.at_danger, goes_on: row.goes_on, reaction: row.reaction, reaction_how: row.reaction_how, model_turn: row.model_turn, in_danger: row.in_danger, asked: row.asked, hurt: row.hurt, damage: row.damage, turns: row.attempts, planned: row.planned, note: row.note },
    }) + '\n';
}
