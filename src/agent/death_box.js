// What a line of the death box (agent.js) says of the shield and of creepers. For the log only: the player is never told of it, since
// a creeper it can not know of is named here too.

/** The off hand, whether the shield is up (as the bot has it, and as the server does), and the nearest creeper with its fuse. Never throws. */
export function guardLine(bot) {
    try {
        const off = bot.inventory?.slots?.[45]?.name, me = bot.entity.position;
        const up = off === 'shield' ? `:${bot.usingHeldItem ? 'up' : 'down'}${(bot.entity.metadata?.[8] ?? 0) & 1 ? '+server' : ''}` : '';
        let near = null, far = 24;
        for (const e of Object.values(bot.entities ?? {})) {
            if (e?.name !== 'creeper' || e.isValid === false || !e.position) continue;
            const d = e.position.distanceTo(me);
            if (d < far) { near = e; far = d; }
        }
        // its fuse burns from 0 on, and is out at -1
        const creeper = near ? ` creeper:${far.toFixed(1)}${(near.metadata?.[16] ?? -1) > -1 ? ':LIT' : ''}` : '';
        return ` off:${off ?? '-'}${up}${creeper}`;
    } catch { return ' off:?'; }
}
