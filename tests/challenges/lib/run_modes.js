// The modes the player of a real run has, for every test that is to say how the run will go. A test that brings its own list, or
// takes base_profile "survival", fights another way: there aggression is on, and the bot walks to its enemies.
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * All modes with on or off, from profiles/dragon.json of that version, as the box of the run makes its profile from it. Give
 * them in the profile as `modes`, where they replace those of the base profile. A version without that profile gets this one's.
 * @param {string} [dir] - the folder of the version that plays
 * @returns {Record<string, boolean>}
 */
export function runModes(dir = ROOT) {
    const of = (root) => path.join(root, 'profiles', 'dragon.json');
    const file = [path.resolve(dir), ROOT].map(of).find(f => existsSync(f));
    const { modes } = JSON.parse(readFileSync(file, 'utf8'));
    if (!modes || typeof modes.aggression !== 'boolean') throw new Error(`No modes in ${file}`);
    return { ...modes, elbow_room: false, idle_staring: false };
}
