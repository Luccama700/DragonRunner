// The ladder on layouts nobody works on. Run them once a version is done, not while making it.
import { rungsOf, UNSEEN } from './index.js';
export const heldout = UNSEEN.flatMap(seed => rungsOf(seed, { set: 'unseen' }));
