// Where the bot has come out of portals: the way back. (Skills that use it: src/agent/library/nether.js.)
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { Vec3 } from 'vec3';
import { findSeenBlocks } from './library/sight.js';

/**
 * Remembers where the bot comes out of a portal, for skills.returnToPortal. Called once, right after initBot.
 * @param {string|null} file - where that is kept over a restart, or null to keep it in memory only.
 * @param {boolean} load - go on with what the file says. Not for a new game: its portals are elsewhere.
 */
export function watchPortals(bot, file = null, load = false) {
    bot.known_portals = {};
    bot.way_on = {}; // stronghold_way.js: where the stronghold is, and what is left of a frame that is being mined
    bot.way_file = file;
    if (file && load && existsSync(file)) {
        try {
            const { way, ...portals } = JSON.parse(readFileSync(file, 'utf8'));
            for (const [dimension, { x, y, z }] of Object.entries(portals)) bot.known_portals[dimension] = new Vec3(x, y, z);
            bot.way_on = readWay(way);
        } catch (err) { console.error('Could not read the known portals:', err.message); }
    }
    bot.on('spawn', () => setTimeout(() => {
        const portal = bot.entity?.position && bot.registry && portalInSight(bot, 6);
        if (!portal) return;
        bot.known_portals[bot.game.dimension] = portal;
        save(bot);
    }, 2500));
}

function save(bot) {
    if (!bot.way_file) return;
    try { writeFileSync(bot.way_file, JSON.stringify({ ...bot.known_portals, way: bot.way_on })); } catch (err) { console.error('Could not save the known portals:', err.message); }
}

const vec = (p) => new Vec3(p.x, p.y, p.z);
function readWay(way) {
    const frame = way?.frame;
    return { ...way, frame: frame ? { inside: frame.inside.map(vec), faces: frame.faces.map(vec),
        pieces: frame.pieces.map(o => ({ ...o, p: vec(o.p), from: vec(o.from), ...(o.shut ? { shut: vec(o.shut) } : {}), ...(o.via ? { via: o.via.map(vec) } : {}) })) } : null };
}

/** Keeps what the way to the stronghold has come to, over a restart too. gone: the portal in this dimension stands no more. */
export function noteWay(bot, { gone = false, ...what }) {
    bot.way_on = { ...bot.way_on, ...what };
    if (gone && bot.known_portals) delete bot.known_portals[bot.game.dimension];
    save(bot);
}

/** The lowest block of the nearest lit Nether portal, to step into. null when none is in range. */
export function portalInSight(bot, range) {
    const id = bot.registry.blocksByName.nether_portal.id;
    const found = findSeenBlocks(bot, { matching: id, maxDistance: range, count: 8 });
    return found.filter(p => p.distanceTo(found[0]) < 5).sort((a, b) => a.y - b.y)[0] ?? null;
}
