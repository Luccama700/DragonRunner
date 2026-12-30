// No way is planned over a long drop into water. The pathfinder takes one cell of water for a place to land from any height
// (infiniteLiquidDropdownDistance): a path led a bot off an edge at a run, twenty blocks down to water one block deep and one or two
// wide, and it came down on the clay beside it. A drop into water is no deeper now than one onto ground, for every Movements there is:
// the collect plugin and the walks make their own, so it is the class that is changed, where all its drops look for their ground.
import pf from 'mineflayer-pathfinder';

/** The pathfinder's own, for the tests. */
export const anyDrop = pf.Movements.prototype.getLandingBlock;

/** Where a drop from node in a direction ends, or null when there is no landing, or it is too far down. */
export function shortDrop(node, dir) {
    const land = anyDrop.call(this, node, dir);
    return land?.liquid && node.y - land.position.y > this.maxDropDown ? null : land;
}

pf.Movements.prototype.getLandingBlock = shortDrop;
