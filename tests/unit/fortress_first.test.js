// (r4, 29 Dec) The fortress before food: one arrived in the Nether with 5 meals, was told "FOOD IS YOUR FIRST JOB ... the search for the
// fortress stops for them", searched 440 blocks for a crimson forest with a fortress 50 blocks from its portal, and died on that way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import Vec3 from 'vec3';
import { fortressBeforeFood, fortressNear, fortressFirst, foodFirst, mealsShort, FORTRESS_NEAR, FORTRESS_MEALS } from '../../src/agent/library/nether.js';
import { arrivalFood } from '../../src/agent/library/obsidian.js';

const registry = createRequire(import.meta.url)('minecraft-data')('1.21.6');
const item = (name, count = 1) => ({ name, count, type: registry.itemsByName[name].id });

/** At the portal's Nether end with so many meals, a fortress noted so far off (or none), and perhaps a hoglin in sight. */
function arrived({ meals = 5, fortress = null, hoglin = false, dimension = 'the_nether' } = {}) {
    const me = new Vec3(-8, 83, 47);
    const items = meals ? [item('cooked_beef', meals)] : [];
    return {
        registry, game: { dimension }, health: 20, food: 20, output: '', entity: { position: me, height: 1.8 },
        entities: hoglin ? { 3: { id: 3, name: 'hoglin', type: 'hostile', position: me.offset(20, 0, 0), isValid: true, metadata: [] } } : {},
        inventory: { items: () => items, slots: [] }, findBlocks: () => [],
        nether_search: fortress === null ? undefined : { seen: new Set(), failed: [], heading: null, places: { fortress: me.offset(fortress, 0, 0) } },
    };
}

test('the rule: a fortress within 150 blocks comes before food from 3 meals on', () => {
    assert.equal(fortressBeforeFood(5, 50), true);
    assert.equal(fortressBeforeFood(FORTRESS_MEALS, FORTRESS_NEAR), true);
    assert.equal(fortressBeforeFood(FORTRESS_MEALS - 1, 50), false);
    assert.equal(fortressBeforeFood(5, FORTRESS_NEAR + 1), false);
    assert.equal(fortressBeforeFood(5, null), false);
});

test('a fortress noted 54 blocks off and 5 meals: the fortress first is what is said on arrival, and a hoglin in sight does not stop the way to it', () => {
    const bot = arrived({ meals: 5, fortress: 54, hoglin: true });
    assert.ok(fortressNear(bot));
    assert.ok(fortressFirst(bot));
    assert.equal(foodFirst(bot), null);
    const said = arrivalFood(bot, mealsShort(bot));
    assert.match(said, /^THE FORTRESS FIRST, food after the rods: a fortress is known at \(46, 83, 47\), 54 blocks from here, and you have 5 meals/);
    assert.doesNotMatch(said, /FIRST JOB|find_crimson_forest|search for the fortress stops/);
});

test('with 2 meals, or the fortress 200 blocks off, food is said as before, as advice', () => {
    const hungry = arrived({ meals: 2, fortress: 54, hoglin: true });
    assert.equal(fortressFirst(hungry), null);
    // (r4, 4.8) a full bar: advice, not a break, and no way on foot known to the hoglin
    assert.match(arrivalFood(hungry, mealsShort(hungry)), /^FOOD, as advice for after this job: 2 meals[^]*A hoglin was seen, no way on foot known/);
    hungry.food = 10; hungry.hoglins_told = undefined;
    assert.match(arrivalFood(hungry, mealsShort(hungry), { hoglin: true }), /^FOOD, as advice/, 'two meals are not under 2');
    const far = arrived({ meals: 5, fortress: 200, hoglin: true });
    assert.equal(fortressFirst(far), null);
    assert.match(arrivalFood(far, mealsShort(far)), /^FOOD, as advice for after this job: 5 meals/);
    const none = arrived({ meals: 1 });
    assert.match(arrivalFood(none, mealsShort(none)), /^FOOD IS YOUR FIRST JOB: 1 meals[^]*find_crimson_forest/);
});

test('no fortress known and 5 meals: the rule is said, the fortress is looked for, and nothing stops the search for it', () => {
    const bot = arrived({ meals: 5 });
    const said = arrivalFood(bot, mealsShort(bot));
    assert.match(said, /^FOOD IS SHORT: 5 meals[^]*within about 150 blocks comes FIRST while you have 3 meals or more[^]*find_fortress/);
    assert.doesNotMatch(said, /FOOD IS YOUR FIRST JOB|search for the fortress stops/);
});

test('not in the overworld', () => {
    assert.equal(fortressNear(arrived({ fortress: 54, dimension: 'overworld' })), null);
});
