// Handed to an agent under test with NODE_OPTIONS=--import: writes into its log what hurt it, and where it was, with
// the dragon, the clouds and the endermen about. Nothing of the code under test knows of it.
import { createRequire } from 'module';
import path from 'path';
const require = createRequire(path.resolve('main.js'));
if (process.argv.some(a => /init_agent/.test(a))) {
    const mineflayer = require('mineflayer'), create = mineflayer.createBot;
    mineflayer.createBot = (...args) => {
        const bot = create(...args);
        const t0 = Date.now(), r = (n) => Math.round(n * 10) / 10, at = (p) => `${r(p.x)},${r(p.y)},${r(p.z)}`;
        const about = () => {
            const me = bot.entity.position, near = Object.values(bot.entities).filter(e => e !== bot.entity && e.position);
            const dragon = near.find(e => e.name === 'ender_dragon');
            const clouds = near.filter(e => e.name === 'area_effect_cloud' && e.position.distanceTo(me) < 15).map(e => `cloud ${r(e.position.distanceTo(me))} r${r(Number(e.metadata?.[8] ?? 0))}`);
            const others = near.filter(e => /enderman|fireball/.test(e.name) && e.position.distanceTo(me) < (e.name === 'enderman' ? 8 : 40)).map(e => `${e.name} ${r(e.position.distanceTo(me))}${e.metadata?.[17] ? ' ANGRY' : ''}${e.metadata?.[18] ? ' STARED' : ''}`);
            return `at ${at(me)} v ${at(bot.entity.velocity)} hp ${r(bot.health)} look ${Math.round(bot.entity.yaw * 57.3)}/${Math.round(bot.entity.pitch * 57.3)} held ${bot.heldItem?.name} keys ${Object.entries(bot.controlState ?? {}).filter(([, v]) => v).map(([k]) => k[0]).join('')} ${bot.pathfinder?.isMoving?.() ? 'pf' : ''} ${bot.escaping ? 'ESC' : ''} dragon ${dragon ? `${r(dragon.position.distanceTo(me))} ph${dragon.metadata?.[16]}` : '-'} ${clouds.join(' ')} ${others.join(' ')}`;
        };
        const say = (text) => console.log(`TRACE ${((Date.now() - t0) / 1000).toFixed(1)} ${text}`);
        bot._client.on('damage_event', (packet) => {
            if (packet.entityId !== bot.entity?.id) return;
            const by = bot.entities[packet.sourceCauseId - 1]?.name ?? '-', direct = bot.entities[packet.sourceDirectId - 1]?.name ?? '-';
            say(`HURT type ${packet.sourceTypeId} by ${by} / ${direct} ${about()}`);
        });
        // an enderman turns on somebody: who it was and where the bot looked at that moment
        const angry = new Set();
        bot.on('entityUpdate', (e) => {
            if (e.name !== 'enderman' || !e.metadata?.[17]) { if (e.name === 'enderman') angry.delete(e.id); return; }
            if (angry.has(e.id) || !bot.entity) return;
            angry.add(e.id);
            const eye = bot.entity.position.offset(0, 1.62, 0), to = e.position.offset(0, 2.55, 0).minus(eye), flat = Math.hypot(to.x, to.z);
            say(`TURNED enderman ${r(to.norm())} off, its eyes at ${Math.round(Math.atan2(-to.x, -to.z) * 57.3)}/${Math.round(Math.atan2(to.y, flat) * 57.3)}, stared ${!!e.metadata?.[18]} ${about()}`);
        });
        bot.once('spawn', () => setInterval(() => { try { if (String(bot.game.dimension).includes('end') && bot.game.gameMode === 'survival') say(about()); } catch { /* not in a world */ } }, 1000));
        return bot;
    };
}
