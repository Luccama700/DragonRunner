// The net under every dig (dig_net.js), after A10's shaft through magma into lava.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import settings from '../../settings.js';
import { digNetRefuses, installDigNet, digNetOn, DIG_NET_DEFAULT } from '../../src/agent/library/dig_net.js';

test('in the Nether the block under the own feet is not dug with lava or magma within 4 below; anything else is', () => {
    const feet = { x: -404, y: 37, z: 98 }, under = { x: -404, y: 36, z: 98 }, rock = 'netherrack';
    const nether = (column, block = under) => digNetRefuses({ dimension: 'the_nether', block, feet, column });
    assert.equal(nether(['magma_block', rock, rock, rock, rock]), true, 'A10: standing on magma');
    assert.equal(nether([rock, rock, rock, 'magma_block', rock]), true);
    assert.equal(nether([rock, rock, rock, rock, 'lava']), true, 'four below');
    assert.equal(nether([rock, rock, rock, rock, rock, 'lava']), false, 'five below');
    assert.equal(nether([rock, rock, rock, rock, rock]), false);
    assert.equal(nether(['magma_block'], { x: -403, y: 36, z: 98 }), false, 'not under the feet: beside');
    assert.equal(nether(['magma_block'], { x: -404, y: 38, z: 98 }), false, 'not under the feet: the head');
    assert.equal(digNetRefuses({ dimension: 'overworld', block: under, feet, column: ['magma_block'] }), false, 'only in the Nether');
});

test('the net sits under bot.dig: a refused dig rejects and says who asked, another goes through, and the key turns it off', async () => {
    const names = { '0,63,0': 'netherrack', '0,62,0': 'magma_block', '0,61,0': 'lava' }, dug = [];
    const bot = { game: { dimension: 'the_nether' }, entity: { position: new Vec3(0.5, 64, 0.5) }, blockAt: (p) => ({ name: names[`${p.x},${p.y},${p.z}`] ?? 'netherrack', position: p }), dig: async (block) => { dug.push(block.position.toString()); return 'dug'; } };
    const said = [], log = console.log, was = settings.dig_net;
    console.log = (line) => said.push(String(line));
    try {
        settings.dig_net = 'on';
        installDigNet(bot);
        installDigNet(bot); // once only
        await assert.rejects(function shaftDigger() { return bot.dig(bot.blockAt(new Vec3(0, 63, 0))); }, /dig net: netherrack under the feet/);
        assert.deepEqual(dug, []);
        assert.equal(said.length, 1);
        assert.match(said[0], /^DIG NET: refused netherrack under the feet at \(0, 63, 0\).*Asked by: .*shaftDigger/);
        assert.equal(await bot.dig(bot.blockAt(new Vec3(1, 64, 0))), 'dug', 'a wall beside it');
        settings.dig_net = 'off';
        assert.equal(await bot.dig(bot.blockAt(new Vec3(0, 63, 0))), 'dug', 'off: as it was');
        assert.equal(bot.dig_net.refused, 1);
    } finally { console.log = log; if (was === undefined) delete settings.dig_net; else settings.dig_net = was; }
    assert.equal(digNetOn(), DIG_NET_DEFAULT === 'on');
});

test('where bot.dig is not there yet the net goes in when the plugins are', async () => {
    const { EventEmitter } = await import('node:events');
    const bot = new EventEmitter();
    installDigNet(bot);
    assert.equal(bot.dig_net, undefined);
    bot.dig = async () => 'dug';
    bot.emit('inject_allowed');
    assert.ok(bot.dig_net, 'in at inject_allowed');
    const wrapped = bot.dig;
    bot.emit('spawn');
    assert.equal(bot.dig, wrapped, 'and only once');
});
