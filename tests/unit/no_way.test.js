// (r4, 29 Dec) A collect that finds no path to one block after another ends and says so. The rule alone, and that the collect loop asks it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { noWayFromHere, noWayLine, NO_WAY_MOST, NO_WAY_ROUND } from '../../src/agent/library/no_way.js';

const at = (x, y, z) => ({ x, y, z });

test('the third block in a row with no path ends a collect: nothing is reached from here', () => {
    assert.deepEqual([NO_WAY_MOST, NO_WAY_ROUND], [3, 32]);
    const memo = {};
    assert.equal(noWayFromHere(memo, at(0.5, 75, 0.5), 0), false);
    // (it walked to the other end of its bridge between two of them, 24 blocks: still the same place)
    assert.equal(noWayFromHere(memo, at(0.5, 75, 24.5), 0), false);
    assert.equal(noWayFromHere(memo, at(0.5, 75, 0.5), 0), true);
    assert.match(noWayLine('blackstone', memo, at(0.5, 75, 0.5)), /^Nothing can be reached from here: 3 blackstone in a row had no path from about \(0, 75, 0\), and none was got\. Not walking on between far ones\. Go on, or go back to solid ground, and collect there: not from a bridge or a ledge\.$/);
});

test('a block that was got, or a new place, begins the count again', () => {
    const got = {};
    noWayFromHere(got, at(0, 64, 0), 0); noWayFromHere(got, at(0, 64, 0), 0);
    assert.equal(noWayFromHere(got, at(0, 64, 0), 1), false, 'one was got in between');
    assert.equal(got.count, 1);
    const moved = {};
    noWayFromHere(moved, at(0, 64, 0), 0); noWayFromHere(moved, at(0, 64, 0), 0);
    assert.equal(noWayFromHere(moved, at(40, 64, 0), 0), false, 'the bot is 40 blocks on');
    assert.equal(noWayFromHere(moved, at(40, 64, 0), 0), false);
    assert.equal(noWayFromHere(moved, at(41, 64, 0), 0), true);
});

test('the collect loop asks it for every block with no path, before it walks on toward the next, and ends there', () => {
    const src = readFileSync(new URL('../../src/agent/library/skills.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const asked = src.indexOf("if (err.name === 'NoPath' && noWayFromHere(care.no_way ??= {}, bot.entity.position, gained())) {");
    const down = src.indexOf('await digDownToward(bot, block.position.x, block.position.y, block.position.z);', asked);
    assert.ok(asked > 0 && down > asked && down - asked < 900, 'the count comes before the way down toward the block');
    assert.match(src.slice(asked, asked + 400), /log\(bot, noWayLine\(blockType, care\.no_way, bot\.entity\.position\)\);\s+care\.broke_off \?\?= 'nothing could be reached from where you stand';\s+break;/);
});
