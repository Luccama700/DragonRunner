// Are eyes of ender made without losing anything? Seven rods and fourteen pearls, and something that gets in the way: a full pack, things
// picked up meanwhile, a hand that is changed by a reflex, or the crafting broken off at one click after another. Counted by the server.
// sea: at the top of deep water with no shore within reach. wet: it begins in the water. dive: it is thrown into the water in the middle of it and told to stop, and then asked again.
//   node tests/agent/craft_eyes.js --server slot1 --port 55931 --how old,new --cases plain,s36,s35,s34,s33,pickup,hand,cut   (s36: so many of the 36 slots are taken at the start, the rods and the pearls among them)
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { serverNamed } from '../challenges/lib/servers.js';
import { rconOf } from './end_world.js';
import { connect, sleep } from './site.js';
import * as skills from '../../src/agent/library/skills.js';
import { craftEyes } from '../../src/agent/library/make_eyes.js';

const argv = yargs(hideBin(process.argv)).option('server', { type: 'string' }).option('port', { type: 'number' }).option('how', { type: 'string', default: 'old,new' })
    .option('cases', { type: 'string', default: 'plain,s36,s35,s34,s33,pickup,hand,cut' }).option('cuts', { type: 'string', default: '2,4,21,44,45,46,47,48,49' }).argv;
const rcon = await rconOf(serverNamed(argv.server)), bot = await connect({ port: argv.port, name: 'skill_tester' }), me = bot.username, run = (c) => rcon.run(`execute in minecraft:overworld run ${c}`);
bot.modes.isPaused ??= () => false;
const X = 9000, Z = 9000;
await rcon.run('difficulty peaceful');
await run(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
await sleep(2000);
await run(`fill ${X - 9} 194 ${Z - 9} ${X + 9} 199 ${Z + 9} stone`);
await run(`fill ${X + 4} 196 ${Z - 2} ${X + 7} 199 ${Z + 2} water`);
await run(`fill ${X - 9} 200 ${Z - 9} ${X + 9} 204 ${Z + 9} air`);
await rcon.run(`gamemode survival ${me}`);
const FILL = ['cobblestone', 'dirt', 'netherrack', 'granite', 'diorite', 'andesite', 'tuff', 'gravel', 'sand', 'oak_log', 'oak_planks', 'stick', 'coal', 'iron_ingot', 'gold_ingot', 'flint', 'feather', 'string', 'bread', 'apple', 'obsidian', 'basalt', 'blackstone', 'nether_bricks', 'oak_sapling', 'leather', 'bone', 'wheat', 'clay', 'torch', 'ladder', 'chest', 'furnace'];
const held = async (item) => Number((await rcon.run(`clear ${me} ${item} 0`)).match(/Found (\d+)/)?.[1] ?? 0);
const lying = () => Object.values(bot.entities).filter(e => e.name === 'item').map(e => { const i = e.getDroppedItem?.(); return i ? `${i.count} ${i.name}` : '?'; });
const old = async () => {
    await skills.craftRecipe(bot, 'blaze_powder', 7);
    const eyes = Math.min(14, bot.inventory.items().filter(i => i.name === 'blaze_powder').reduce((n, i) => n + i.count, 0));
    if (eyes) await skills.craftRecipe(bot, 'ender_eye', eyes);
};
async function play(how, name, cut = 0) {
    bot.output = ''; bot.interrupt_code = false;
    await run(`kill @e[type=item,x=${X},y=200,z=${Z},distance=..40]`);
    await rcon.run(`clear ${me}`);
    if (name === 'sea') await run(`fill ${X - 8} 195 ${Z - 8} ${X + 8} 199 ${Z + 8} water`);
    await run(`tp ${me} ${X + (name === 'wet' ? 6 : 0.5)} ${name === 'wet' ? 196 : name === 'sea' ? 198 : 200} ${Z + 0.5}`);
    await rcon.run(`give ${me} iron_sword 1`);
    const taken = /^s\d+$/.test(name) ? Number(name.slice(1)) : name === 'pickup' ? 32 : 0;
    for (const item of FILL.slice(0, Math.max(0, taken - 3))) await rcon.run(`give ${me} ${item} ${/stone|dirt|rack|ite$/.test(item) ? 40 : 1}`);
    await rcon.run(`give ${me} blaze_rod 7`); await rcon.run(`give ${me} ender_pearl 14`);
    await sleep(700);
    const slots = 36 - bot.inventory.emptySlotCount();
    let clicks = 0, busy = true, others = [];
    const click = bot.clickWindow;
    bot.clickWindow = async (...args) => { clicks++; if (name === 'dive' && clicks === 26) { await run(`tp ${me} ${X + 6} 196 ${Z + 0.5}`); bot.interrupt_code = true; } if (cut && clicks === cut) throw new Error('broken off by the test'); return await click(...args); };
    if (name === 'pickup') others.push((async () => { for (let i = 0; busy; i++) { await rcon.run(`give ${me} ${['red_wool', 'blue_wool', 'white_wool', 'lime_wool', 'pink_wool'][i % 5]} 1`); await sleep(400); } })());
    if (name === 'hand') others.push((async () => { while (busy) { const s = bot.inventory.items().find(i => i.name === 'iron_sword'); if (s) await bot.equip(s, bot.heldItem?.name === 'iron_sword' ? 'off-hand' : 'hand').catch(() => {}); await sleep(230); } })());
    const began = Date.now(); let error = '';
    try { await (how === 'old' ? old() : craftEyes(bot, 14)); } catch (err) { error = ` ERROR ${err.message}`; }
    if (name === 'dive') { console.log(`EYES ${how} dive, broken off: SAID ${bot.output.trim().replaceAll('\n', ' | ').slice(-300)}`); await sleep(1000); bot.interrupt_code = false; try { await (how === 'old' ? old() : craftEyes(bot, 14)); } catch (err) { error += ` ERROR ${err.message}`; } }
    busy = false; await Promise.all(others);
    bot.clickWindow = click;
    const secs = ((Date.now() - began) / 1000).toFixed(1);
    await sleep(600);
    const at_once = [await held('blaze_rod'), await held('blaze_powder'), await held('ender_pearl'), await held('ender_eye')];
    // then what a bot does next: the eye into the hand
    const eye = bot.inventory.items().find(i => i.name === 'ender_eye'); if (eye) await bot.equip(eye, 'hand').catch(() => {});
    await sleep(400);
    const [rod, powder, pearl, eyes] = [await held('blaze_rod'), await held('blaze_powder'), await held('ender_pearl'), await held('ender_eye')], lost = 14 - (2 * rod + powder + eyes), gone = 14 - (pearl + eyes);
    console.log(`EYES ${how} ${name}${cut ? ` ${cut}` : ''} (${slots} slots taken): ${eyes} eyes, ${rod} rods, ${powder} powder, ${pearl} pearls (at once ${at_once.join('/')}). LOST ${lost} powder, ${gone} pearls. ${clicks} clicks, ${secs} s. On the ground: ${lying().join(', ') || 'nothing'}${error}${how === 'new' || lost || gone ? ` SAID ${bot.output.trim().replaceAll('\n', ' | ').slice(-300)}` : ''}`);
    if (name === 'sea') { await run(`fill ${X - 9} 194 ${Z - 9} ${X + 9} 199 ${Z + 9} stone`); await run(`fill ${X + 4} 196 ${Z - 2} ${X + 7} 199 ${Z + 2} water`); }
}
for (const how of argv.how.split(',')) for (const name of argv.cases.split(',')) for (const cut of name === 'cut' ? argv.cuts.split(',').map(Number) : [0]) await play(how, name, cut);
await run(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
bot.quit?.(); setTimeout(() => process.exit(0), 500);
