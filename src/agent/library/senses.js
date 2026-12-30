// What the body feels, in words for the model: which way it faces, where a thing is from there, air, armour, what
// hurt it and when it died. The queries (commands/queries.js) put these lines in every prompt, so a line is only
// written when it says something: a full breath, unworn armour or no hits cost nothing.
import { isHostile, isNeutral } from './mobs.js';
import { isWaterBlock } from './skills.js';

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const degrees = (radians) => radians * 180 / Math.PI;
const inTurn = (deg) => ((deg % 360) + 360) % 360;

/** The compass name of a heading in degrees, 0 for north and 90 for east. */
export function compassName(heading) {
    return COMPASS[Math.round(inTurn(heading) / 45) % 8];
}

/** The side of the body something is on, from how far the body would have to turn to face it, right being positive. */
export function sideName(turn) {
    turn = inTurn(turn + 180) - 180;
    const away = Math.abs(turn);
    if (away <= 22.5) return 'ahead';
    if (away >= 157.5) return 'behind';
    const side = turn > 0 ? 'right' : 'left';
    return away < 67.5 ? `ahead-${side}` : away <= 112.5 ? side : `behind-${side}`;
}

// mineflayer's yaw 0 looks north, toward -z, and it turns to the left
const heading = (bot) => inTurn(-degrees(bot.entity.yaw));

/** Which way the bot faces: "west", or "west, looking 40 degrees down". */
export function facing(bot) {
    const pitch = Math.round(degrees(bot.entity.pitch ?? 0));
    return compassName(heading(bot)) + (Math.abs(pitch) > 15 ? `, looking ${Math.abs(pitch)} degrees ${pitch > 0 ? 'up' : 'down'}` : '');
}

/**
 * Where a position is from the bot's body: "behind-left (south), 3 up", "straight below, 4 down", or "here".
 * @param {Bot} bot
 * @param {Vec3} position - in the world. For a block, the middle of its floor.
 */
export function direction(bot, position) {
    const dx = position.x - bot.entity.position.x, dz = position.z - bot.entity.position.z;
    const up = Math.round(position.y - bot.entity.position.y);
    const height = up ? `, ${Math.abs(up)} ${up > 0 ? 'up' : 'down'}` : '';
    if (Math.hypot(dx, dz) < 0.8) return up ? `straight ${up > 0 ? 'above' : 'below'}${height}` : 'here';
    const bearing = degrees(Math.atan2(dx, -dz));
    return `${sideName(bearing - heading(bot))} (${compassName(bearing)})${height}`;
}

/** Whether blocks stand between the bot's eyes and an entity's, so that neither can see or shoot the other. */
export function isBehindBlocks(bot, entity) {
    const eyes = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    const way = entity.position.offset(0, (entity.height ?? 1.8) * 0.85, 0).minus(eyes);
    const length = way.norm();
    return length > 0.5 && !!bot.world.raycast?.(eyes, way.scaled(1 / length), length);
}

/** What a mob means for the bot, to stand after its name: ", HOSTILE", ", neutral until provoked", or nothing. */
export function threat(bot, mob) {
    if (isHostile(mob) || mob.name === 'ender_dragon') { // the dragon is none for the reflexes only (mobs.js)
        const swelling = bot.registry?.entitiesByName?.creeper?.metadataKeys?.indexOf('swell_dir') ?? -1;
        return mob.name === 'creeper' && swelling >= 0 && mob.metadata?.[swelling] === 1 ? ', HOSTILE, ABOUT TO EXPLODE' : ', HOSTILE';
    }
    if (mob.name === 'area_effect_cloud' && bot.game.dimension === 'the_end') return ", DANGER, the dragon's breath";
    return isNeutral(mob) ? ', neutral until provoked' : '';
}

// what the server calls the dragon's phases, by number
const DRAGON_PHASES = ['flying', 'shooting', 'coming to land', 'landing', 'taking off', 'PERCHED', 'PERCHED', 'PERCHED', 'CHARGING', 'dying', 'hovering'];

/** The dragon's health, and whether it flies or sits: ", 142 / 200 health, PERCHED". */
export function dragonState(bot, dragon) {
    const keys = bot.registry?.entitiesByName?.ender_dragon?.metadataKeys ?? [];
    const health = dragon.metadata?.[keys.indexOf('health')], phase = DRAGON_PHASES[dragon.metadata?.[keys.indexOf('phase')]];
    return (typeof health === 'number' ? `, ${Math.round(health)} / 200 health` : '') + (phase ? `, ${phase}` : '');
}

// ---- what happened to the body ----
// Kept here and not on the bot, which code written by the model can reach.
const lives = new WeakMap(); // bot -> { hits, dead, died, moved }
const HIT_MEMORY = 60000; // for how long a hit is told
const DAMAGE_WORDS = {
    drown: 'drowning', fall: 'a fall', starve: 'hunger', lava: 'lava', in_fire: 'fire', on_fire: 'burning', campfire: 'a campfire',
    hot_floor: 'a magma block', in_wall: 'being stuck in a block', cramming: 'crowding', cactus: 'a cactus', sweet_berry_bush: 'a berry bush',
    out_of_world: 'the void', freeze: 'the cold', magic: 'poison or magic', wither: 'withering', dragon_breath: "the dragon's breath",
    explosion: 'an explosion', player_explosion: 'an explosion', bad_respawn_point: 'an exploding bed or anchor', lightning_bolt: 'lightning',
    fly_into_wall: 'flying into a wall', stalagmite: 'a stalagmite', falling_block: 'a falling block', ender_pearl: 'an ender pearl',
};

/** For the log only: what hurts the bot and where, once when it begins and every five seconds while it goes on. */
function tellHurt(bot, life, by) {
    if (life.told?.by === by && Date.now() - life.told.at < 5000) return;
    life.told = { by, at: Date.now() };
    const p = bot.entity?.position?.floored?.();
    const under = p && bot.blockAt?.(p.offset(0, -1, 0), false)?.name;
    console.log(`hurt ${bot.username}: by ${by}, ${Math.round(bot.health * 10) / 10} health, at ${p ?? '?'} in ${bot.game?.dimension}, on ${under ?? '?'}`);
}

/**
 * Starts keeping what hurts the bot and when it dies. Called once, right after initBot, before the server has said
 * which number stands for which kind of damage.
 */
export function installSenses(bot) {
    const life = { hits: [], dead: false, died: null, moved: true };
    lives.set(bot, life);
    let kinds = []; // the server's kinds of damage, by number
    let last = null; // the last word of what hurt the bot
    let health = null;

    bot._client?.on('registry_data', (packet) => {
        if (/(^|:)damage_type$/.test(packet.id ?? '')) kinds = (packet.entries ?? []).map(entry => entry.key.replace('minecraft:', ''));
    });
    bot._client?.on('damage_event', (packet) => {
        if (packet.entityId !== bot.entity?.id) return;
        const mob = bot.entities[packet.sourceCauseId - 1];
        last = { at: Date.now(), kind: kinds[packet.sourceTypeId] ?? null, mob: mob && mob !== bot.entity ? mob : null };
    });
    bot.on('health', () => {
        if (health !== null && bot.health < health) {
            const cause = last && Date.now() - last.at < 1000 ? last : { kind: null, mob: null };
            const by = cause.mob ? cause.mob.username ?? cause.mob.name : DAMAGE_WORDS[cause.kind] ?? (cause.kind ? cause.kind.replaceAll('_', ' ') : 'something unknown');
            life.hits.push({ at: Date.now(), lost: health - Math.max(0, bot.health), by, mob: cause.mob });
            if (life.hits.length > 40) life.hits.shift();
            tellHurt(bot, life, by);
        }
        health = bot.health;
    });

    // The server says that the bot died before it says that its health is 0. Until the health is back, and the new
    // body has been put in its place, everything the client knows is still about the dead one
    const die = () => {
        if (life.dead) return;
        const { x, y, z } = bot.entity.position.floored();
        Object.assign(life, { dead: true, moved: false, hits: [], died: { at: Date.now(), place: `(${x}, ${y}, ${z}) in the ${bot.game.dimension.replace(/^the_/, '')}` } });
    };
    bot._client?.on('death_combat_event', die);
    bot.on('death', die);
    let respawned = false;
    const rise = () => {
        if (!life.dead || !life.moved || bot.health <= 0) return;
        life.dead = respawned = false;
        life.hits = []; // what hurt the old body
    };
    // the server itself sends the new body's full air, and the end of the old one's effects
    bot.on('respawn', () => { respawned = life.dead; }); // a change of dimension is one too
    bot.on('forcedMove', () => { if (respawned) life.moved = true; rise(); });
    bot.on('health', rise); // whichever of the two comes last
}

/** True from the moment the bot dies until its new body stands in the world. */
export function isDead(bot) {
    return lives.get(bot)?.dead ?? false;
}

/**
 * Waits for the new body after a death, so that a prompt does not describe the old one: its place, its pack and
 * its health of 0. Returns at once for a bot that is alive.
 * @param {Bot} bot
 * @param {number} longest - in ms. A server that keeps the bot dead does not keep the model waiting for ever.
 */
export async function untilAlive(bot, longest = 8000) {
    const start = Date.now();
    if (!isDead(bot)) return;
    while (isDead(bot) && Date.now() - start < longest)
        await new Promise(resolve => setTimeout(resolve, 50));
    // the blocks around the new place, and the emptied pack, come right behind it
    while (!bot.blockAt(bot.entity.position) && Date.now() - start < longest)
        await new Promise(resolve => setTimeout(resolve, 50));
    await new Promise(resolve => setTimeout(resolve, 200));
}

const ago = (at) => `${Math.round((Date.now() - at) / 1000)} s ago`;

/** What hurt the bot in the last minute, newest first, the hits of one enemy or one kind together. '' for nothing. */
export function recentHits(bot) {
    const groups = new Map();
    for (const hit of (lives.get(bot)?.hits ?? []).filter(hit => Date.now() - hit.at < HIT_MEMORY).reverse()) {
        const key = hit.mob?.id ?? hit.by;
        const group = groups.get(key) ?? { ...hit, lost: 0, count: 0 };
        group.lost += hit.lost;
        group.count++;
        groups.set(key, group);
    }
    return [...groups.values()].slice(0, 3).map(({ at, lost, by, mob, count }) => {
        let where = '';
        if (mob) where = bot.entities[mob.id] === mob ? `, now ${Math.round(mob.position.distanceTo(bot.entity.position))} away ${direction(bot, mob.position)}` : ', now gone';
        return `lost ${Math.round(lost * 10) / 10} health to ${by}${mob ? ` (id ${mob.id})` : ''}${count > 1 ? ` in ${count} hits, the last` : ''} ${ago(at)}${where}`;
    }).join('; ');
}

/** When and where the bot last died, for five minutes, for the MindServer page. The prompt has every death in its facts (memory_bank.js). '' for no death. */
export function lastDeath(bot) {
    const died = lives.get(bot)?.died;
    return died && Date.now() - died.at < 300000 ? `${ago(died.at)} at ${died.place}` : '';
}

/** The bot's air, when its head is under water or its breath is not full yet: how long it lasts and where the air is. */
export function breath(bot) {
    // in ticks, from the bot's own metadata: bot.oxygenLevel is any entity's until self_preservation has set it right
    const key = bot.registry?.entitiesByName?.player?.metadataKeys?.indexOf('air_supply') ?? 1;
    const ticks = bot.entity.metadata?.[key < 0 ? 1 : key] ?? 300;
    const head = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0).floored();
    const at_head = bot.blockAt(head);
    const under = isWaterBlock(at_head) && at_head.name !== 'bubble_column'; // a head in bubbles breathes
    if (!under && ticks >= 300) return '';
    const level = `${Math.max(0, Math.round(ticks / 15))} / 20`;
    if (!under) return `${level}, coming back`;
    if (Object.values(bot.entity.effects ?? {}).some(({ id }) => /^(WaterBreathing|ConduitPower)$/.test(bot.registry?.effects?.[id]?.name)))
        return `${level}, head under water, but an effect lets you breathe there`;
    let up = 1;
    while (up < 64 && isWaterBlock(bot.blockAt(head.offset(0, up, 0)))) up++;
    const over = bot.blockAt(head.offset(0, up, 0));
    const way = !over || up === 64 ? 'no air seen above' : over.boundingBox === 'block' || over.name === 'lava' ? `no air straight up, ${over.name} ${up} above your head` : `air ${up} above your head`;
    return `${level}, HEAD UNDER WATER, ${ticks > 0 ? `you drown in about ${Math.ceil((ticks + 20) / 20)} s` : 'DROWNING, 2 health a second'}, ${way}`;
}

const ARMOUR_SLOTS = { head: 5, torso: 6, legs: 7, feet: 8 };
const ARMOUR_POINTS = { // helmet, chestplate, leggings, boots
    leather: [1, 3, 2, 1], golden: [2, 5, 3, 1], chainmail: [2, 5, 4, 1], iron: [2, 6, 5, 2], diamond: [3, 8, 6, 3], netherite: [3, 8, 6, 3], turtle: [2, 0, 0, 0],
};

/** The armour points of what the bot wears, 0 to 20, as the bar over the health shows them. */
export function armourPoints(bot) {
    return Object.values(ARMOUR_SLOTS).reduce((sum, slot, i) => sum + (ARMOUR_POINTS[bot.inventory.slots[slot]?.name.split('_')[0]]?.[i] ?? 0), 0);
}

/** How many uses an item has left before it breaks, or null for one that does not wear. */
export function usesLeft(item) {
    return item?.maxDurability ? item.maxDurability - (item.durabilityUsed ?? 0) : null;
}

/** The effects on the bot, like "Poison 2, Slowness". '' for none. */
export function effects(bot) {
    return Object.values(bot.entity.effects ?? {}).map(({ id, amplifier }) =>
        (bot.registry?.effects?.[id]?.displayName ?? `effect ${id}`) + (amplifier ? ` ${amplifier + 1}` : '')).join(', ');
}

/** The body's state as data, for the MindServer page. */
export function bodyState(bot) {
    return {
        facing: facing(bot),
        breath: breath(bot),
        armour: armourPoints(bot),
        effects: effects(bot),
        hits: recentHits(bot),
        last_death: lastDeath(bot),
    };
}
