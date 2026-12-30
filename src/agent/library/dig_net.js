// (key dig_net) A net under every dig, after A10's death (30 December: a shaft dug under its own feet through magma into lava).
// Every dig of the skills, the reflexes and the pathfinder goes through bot.dig. In the Nether it refuses the block under the
// bot's own feet when that block or one of the four below it is lava or magma, and says once a second who asked.
import settings from '../../../settings.js';

export const DIG_NET_DEFAULT = 'on'; // 4.9: on unless box_settings.json says "off"
const HOT = /^(lava|flowing_lava|magma_block)$/;
export const digNetOn = () => String(settings.dig_net ?? DIG_NET_DEFAULT) === 'on';

/**
 * Whether the net refuses this dig. block: the cell {x, y, z} to dig; feet: the cell the bot's feet are in;
 * column: the names of that block and the four under it, from the top.
 */
export function digNetRefuses({ dimension, block, feet, column }) {
    if (!/nether/.test(String(dimension)) || block.x !== feet.x || block.z !== feet.z || block.y !== feet.y - 1) return false;
    return column.slice(0, 5).some(name => HOT.test(name ?? ''));
}

/** Puts the net under bot.dig. Called once, by initBot. */
export function installDigNet(bot) {
    const dig = bot.dig;
    if (bot.dig_net) return;
    // bot.dig is there once the game's own plugins are in, which with an unknown version is after the connect: then, and not later than the spawn
    if (typeof dig !== 'function') { if (!bot.dig_net_waits && bot.once) { bot.dig_net_waits = true; for (const event of ['inject_allowed', 'login', 'spawn']) bot.once(event, () => installDigNet(bot)); } return; }
    bot.dig_net = { refused: 0, said: 0 };
    bot.dig = function (block, ...rest) {
        const p = block?.position, me = bot.entity?.position;
        if (digNetOn() && p && me && digNetRefuses({ dimension: bot.game?.dimension, block: p, feet: me.offset(0, 0.01, 0).floored(), column: [0, 1, 2, 3, 4].map(d => bot.blockAt(p.offset(0, -d, 0), false)?.name) })) {
            const who = (new Error().stack ?? '').split('\n').slice(2, 5).map(line => line.trim().replace(/^at /, '').replace(/\(.*[\\/]/, '(')).join(' < ');
            bot.dig_net.refused++;
            if (Date.now() - bot.dig_net.said > 1000) { bot.dig_net.said = Date.now(); console.log(`DIG NET: refused ${block.name} under the feet at (${p.x}, ${p.y}, ${p.z}), lava or magma within 4 below. Asked by: ${who}`); }
            return Promise.reject(new Error(`dig net: ${block.name} under the feet at (${p.x}, ${p.y}, ${p.z}) is not dug, lava or magma is within 4 below`));
        }
        return dig.call(bot, block, ...rest);
    };
}
