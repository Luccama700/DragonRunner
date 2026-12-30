// Copies a branch, a commit or a folder of the framework into solutions/, so that any version can be judged beside
// any other without being touched: a run writes logs and bot folders into the copy it runs.
//
//   node tests/challenges/scenes/snapshot.js next up/rescue mine=C:/some/folder old=a678dd2
//
// name=source, or the source alone, named by its last part. A source that is a folder is copied as it stands,
// uncommitted changes and all; anything else is read from git. A snapshot is made anew each time.

import process from 'process';
import { execFileSync } from 'child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import path from 'path';
import { repo_root, solutions_dir } from '../lib/solution.js';

const PARTS = ['main.js', 'settings.js', 'package.json', 'src', 'profiles', 'patches', 'bots/execTemplate.js', 'bots/lintTemplate.js'];
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 2 ** 28 }).trim();

for (const arg of process.argv.slice(2)) {
    const [, given, source] = arg.match(/^(?:([A-Za-z0-9_-]+)=)?(.+)$/);
    const name = given ?? path.basename(source).replace(/[^A-Za-z0-9_-]/g, '');
    if (!name || name === 'base') throw new Error(`${arg}: "base" is the repository itself. Give another name: name=${source}`);
    const target = path.join(solutions_dir, name);
    // only a folder this script made is replaced: a solution somebody works in has no snapshot.json
    if (existsSync(target)) {
        if (!existsSync(path.join(target, 'snapshot.json'))) throw new Error(`${target} is not a snapshot. Pick another name.`);
        rmSync(target, { recursive: true });
    }
    mkdirSync(path.join(target, 'bots'), { recursive: true });
    const folder = existsSync(path.join(source, 'main.js'));
    let commit = null, dirty = [];
    if (folder) {
        for (const part of PARTS) if (existsSync(path.join(source, part))) cpSync(path.join(source, part), path.join(target, part), { recursive: true });
        try { commit = git(source, 'rev-parse', 'HEAD'); dirty = git(source, 'status', '--porcelain', '--', 'src', 'patches').split('\n').filter(Boolean); } catch { /* not in git */ }
    } else {
        commit = git(repo_root, 'rev-parse', '--verify', `${source}^{commit}`);
        const has = PARTS.filter(part => git(repo_root, 'ls-tree', '--name-only', commit, part));
        const tar = path.join(target, 'snapshot.tar');
        git(repo_root, 'archive', '-o', tar, commit, ...has);
        execFileSync('tar', ['-xf', 'snapshot.tar'], { cwd: target });
        rmSync(tar);
    }
    // the packages are the shared ones: patches that differ from this repository's are not in force in a snapshot
    const list = (dir) => existsSync(dir) ? readdirSync(dir).sort().map(file => `${file}\n${readFileSync(path.join(dir, file), 'utf8').replace(/\r/g, '')}`).join('\n') : '';
    if (list(path.join(target, 'patches')) !== list(path.join(repo_root, 'patches'))) console.log(`${name}: its patches/ differ from this repository's, and the shared node_modules do not have them.`);
    writeFileSync(path.join(target, 'snapshot.json'), JSON.stringify({ name, source, commit, dirty, made: new Date().toISOString() }, null, 2) + '\n');
    console.log(`${name}: ${source} at ${commit?.slice(0, 7) ?? 'no commit'}${dirty.length ? `, ${dirty.length} files changed since` : ''}`);
}
