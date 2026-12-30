import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { planChamber } from '../../src/agent/library/nether_plan.js';

// the dais of the nether suite's blaze_spawner scene: a bridge at y 12 (z 17 to 21), the dais 7 by 2w+1 at y 12 and 13,
// the spawner on it at y 14, lava far below
const dais = (wide, sx = 20, sz = 19) => (p) => {
    const { x, y, z } = p;
    const name = x === sx && y === 14 && z === sz ? 'spawner'
        : (y === 12 && z >= 17 && z <= 21) || ((y === 12 || y === 13) && Math.abs(x - sx) <= 3 && Math.abs(z - sz) <= wide) ? 'nether_bricks'
            : y <= 2 ? 'lava' : 'air';
    return { name, position: p, boundingBox: /air|lava/.test(name) ? 'empty' : 'block' };
};

test('a chamber at the spawner leaves no room for a blaze but the cell, and the cell opens only to the post', () => {
    for (const wide of [3, 4]) {
        const at = dais(wide), S = new Vec3(20, 14, 19);
        const plan = planChamber(at, S, new Vec3(5, 13, 19));
        assert.ok(plan, 'a plan');
        assert.ok(plan.post.x < S.x, 'on the side the bot comes from');
        const filled = new Set(plan.fill.map(String));
        const solid = (p) => p.equals(S) || filled.has(String(p)) || at(p).boundingBox === 'block' && !plan.dig.some(q => q.equals(p));
        const cell = new Set(plan.cell.map(String));
        // every place the spawner could put a blaze (feet y-1..y+1, x and z within 4) is the cell or has no room
        for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) for (let y = -1; y <= 1; y++) {
            const feet = S.offset(x, y, z);
            const room = !solid(feet) && !solid(feet.offset(0, 1, 0));
            if (room) assert.ok(cell.has(String(feet)) || feet.equals(plan.post), `room for a blaze at ${feet.minus(S)}`);
        }
        // the cell's walls: closed but for the face to the post's head
        for (const c of plan.cell) for (const d of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]) {
            const n = c.offset(...d);
            if (cell.has(String(n)) || n.equals(plan.face)) continue;
            assert.ok(solid(n), `the cell is open at ${n.minus(S)}`);
        }
        const reach = plan.reach(plan.post.offset(0.5, 1.62, 0.5));
        console.log(`dais ${wide}: ${plan.fill.length} blocks to place, ${plan.dig.length} to dig, ${reach.length} of them in reach from the post`);
        assert.ok(plan.fill.length < 140);
    }
});
