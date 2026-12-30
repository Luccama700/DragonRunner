// Whole Ends for the tests: each with its ten crystals, two cages and a dragon at full health, of a seed of its own.
// The server of a turn is started again with a small plugin (end_plugin/), which makes them beside the server's own End.
// Nothing of it stays: the plugin is not put into the server's folder, and the folders of the made worlds are moved to
// tmp/ when the server is down. The server's own End is not touched.

import { execFileSync, spawn } from 'child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { config, javaPath, serverJar, serverNamed, serverRunning, stopServer } from '../challenges/lib/servers.js';
import { Rcon } from '../challenges/lib/rcon.js';

const here = path.dirname(fileURLToPath(import.meta.url)), work = path.resolve('tmp', 'end');
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const tool = (name) => (/[\\/]/.test(javaPath()) ? path.join(path.dirname(javaPath()), name) : name);
export const rconOf = (server) => new Rcon(server.host, server.rcon_port, server.rcon_password).connect();

function buildPlugin(server) {
    const jar = path.join(work, 'ManyEnds.jar'), source = path.join(here, 'end_plugin', 'ManyEnds.java');
    if (existsSync(jar) && statSync(jar).mtimeMs > statSync(source).mtimeMs) return jar;
    const jars = [], walk = (dir) => { for (const entry of readdirSync(dir)) { const file = path.join(dir, entry); if (statSync(file).isDirectory()) walk(file); else if (file.endsWith('.jar')) jars.push(file); } };
    walk(path.join(server.dir, 'libraries'));
    const classes = path.join(work, 'classes');
    mkdirSync(classes, { recursive: true });
    const wanted = jars.filter(file => /paper-api|adventure|examination|guava|bungeecord-chat|jspecify|annotations|joml|brigadier/.test(path.basename(file)));
    execFileSync(tool('javac'), ['-nowarn', '-proc:none', '--release', '21', '-cp', wanted.join(path.delimiter), '-d', classes, source], { stdio: 'inherit' });
    copyFileSync(path.join(here, 'end_plugin', 'plugin.yml'), path.join(classes, 'plugin.yml'));
    execFileSync(tool('jar'), ['--create', '--file', jar, '-C', classes, '.'], { stdio: 'inherit' });
    return jar;
}

/** Starts the server of this turn again, with the plugin. `name`: as in config.local.json. */
export async function serverWithEnds(name) {
    const server = serverNamed(name), plugin = buildPlugin(server);
    await stopServer(server);
    await sleep(3000); // it holds its files a moment longer than its ports
    putAway(server);
    const memory = { min: '512M', max: '1536M', ...config().server_memory };
    const child = spawn(javaPath(), [`-Xms${memory.min}`, `-Xmx${memory.max}`, '-jar', serverJar(server.dir), '--nogui', `--add-plugin=${plugin}`], { cwd: server.dir, detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    for (let i = 0; i < 200; i++) {
        await sleep(500);
        if (!await serverRunning(server)) continue;
        try { const rcon = await rconOf(server); if (await rcon.run('list')) return { server, rcon }; } catch { /* not yet */ }
    }
    throw new Error('the server did not start again');
}

const MADE = /^the_end_[a-d]\d*$/;
/** The folders of worlds made in an earlier turn, out of the server's folder. */
function putAway(server) {
    for (const entry of readdirSync(server.dir)) if (MADE.test(entry)) {
        const to = path.join(work, 'worlds', `${entry}-${Date.now()}`);
        mkdirSync(path.dirname(to), { recursive: true });
        try { renameSync(path.join(server.dir, entry), to); } catch (err) { console.log(`left ${entry} in the server's folder: ${err.message}`); }
    }
}

/** Makes one End. `name` like the_end_a1: the bot tells the End by "end" in it. */
export async function makeEnd(rcon, name, seed) {
    if (!MADE.test(name)) throw new Error(`no name for a made End: ${name}`);
    const reply = await rcon.run(`manyends make ${name} ${seed}`);
    if (!/fight true/.test(reply)) throw new Error(`no End was made: ${reply}`);
    return name;
}
export const dropEnd = (rcon, name) => rcon.run(`manyends drop ${name}`);
