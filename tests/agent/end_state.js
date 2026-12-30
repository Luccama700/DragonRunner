import { execFileSync } from 'child_process';

const git = (...args) => { try { return execFileSync('git', args, { encoding: 'utf8' }).trim(); } catch (err) { return `no git: ${err.message.slice(0, 80)}`; } };
/** Which code runs: the commit of the folder, whose folder that is, and what differs from the commit. For the row of a try, at its start and at its end. */
export const codeState = () => ({ head: git('rev-parse', 'HEAD'), folder: git('rev-parse', '--show-toplevel').split('/').pop(), status: git('status', '--short') });
