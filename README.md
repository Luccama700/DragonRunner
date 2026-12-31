# DragonRunner

> **This branch is 4.9, a pre-release.** So far it has done worse than 4.8.1: 14 tries with 4.9 and its follow-up 4.9.1 have ended, 5 of them reached the Nether and none got 14 pearls. In the same world, on the same difficulty, 10 tries with 4.8.1 had ended by 30 December 2026: 7 reached the Nether, 4 reached the End, and 1 killed the dragon (the record run). The stable version is 4.8.1, on the `main` branch.

DragonRunner is a Minecraft bot that lets a language model beat the game alone, from empty hands to the dead Ender Dragon. The model makes every decision. Our code does the walking, the digging and the reflexes.

It is a fork of [Mindcraft](https://github.com/mindcraft-bots/mindcraft).

## The record (WR?)

**Claude Opus 5.6 killed the Ender Dragon in 1:55:28, without dying once.** 29 December 2026, version 4.8.1 (tag `v4.8.1`).

It is the fastest AI run we know of. It is not an official world record: nobody keeps one. The best run we knew before was [Voxelborne](https://github.com/mentifaber29/voxelborne) with 2:42:58. If you know a faster one, please open an issue.

**Video of the full run, first person:** https://youtu.be/34HOk6ouRxU

The original stream, with sound: [Twitch, from 1:15:43](https://www.twitch.tv/videos/2972776878?t=1h15m43s). Opus is on the right.

### The conditions

- Minecraft Java 1.21.6, survival, Easy. Items drop on death.
- We chose the world. It is the world of Voxelborne's run (theirs was on 1.21.11). See [The world](#the-world).
- It was the fifth try started in that world that night. Four came before it, in two lanes side by side: three with another model, one with Opus. Two of them had died, one was stopped, and one was still playing.
- One small fix to our code came from a death in that world: 4.8.1 keeps off cobwebs and off spawners that are not for blazes. The fix holds for every world.
- The model starts every try with an empty memory. It is never told the seed, a place or a distance.
- No x-ray for ores and structures: the bot is told only of blocks it can see or has seen.
- This does not hold for movement. The path search and the tunnel code know of blocks the bot has not seen.
- Nobody helped during the run. No commands.
- 4.8.1 also won in a second world: 2:18:36, no deaths. That was a practice run.

More, with all that speaks against us: [docs/RECORD.md](docs/RECORD.md).

### The category: LLM BSG (Blind Seed Glitchless)

- The world is fixed. The player is never told the seed and gets no hints about it.
- The player starts every try with an empty memory.
- A language model makes all the decisions. Code may handle movement and reflexes.
- One player. No help during the run. No commands.
- The time runs from joining the world until the dragon is dead.
- The team may know the seed, but has to say so. We did: we picked this world and watched earlier tries in it.

### Splits

| Step | Time |
|---|---|
| Start | 0:00 |
| Iron pickaxe | 27:50 |
| Into the Nether | 34:45 |
| Finds the fortress | 36:10 |
| First blaze rod | 46:00 |
| 7 blaze rods | 49:10 |
| First ender pearl | 58:10 |
| 14 ender pearls | 1:11:42 |
| Eyes of ender | 1:24:10 |
| Stronghold | 1:40:14 |
| End portal open | 1:41:39 |
| Into the End | 1:48:09 |
| All 10 crystals gone | 1:49:42 |
| **Dragon dead** | **1:55:28** |
| Out of the End | 1:56:33 |

### The world

Seed: `-5682643354787210032`. The bot never sees it. For a try in our category, do not give it to the model in any form.

## What the bot can do (version 4.9)

Each line is a command the model can give, or something the body does by itself.

**Getting ready**
- `!getReadyForNether`: the whole start in one command, from wood to a lit Nether portal cast from a lava pool with two buckets.
- It gets 20 meals on the surface before it goes under the ground.
- It smelts in several furnaces and does other work meanwhile (`!startSmelting`, `!collectSmelted`).
- It makes shield, iron armour, buckets, flint and steel, shears, a bed, and six stone pickaxes for the Nether.
- Diamond ore it sees is taken on the way. It does not search for diamonds.
- `!buildNetherPortal`, `!collectObsidian`, `!enterNetherPortal`: the portal by itself, where the start command is not used.
- Over water it takes a boat. Over land far away it walks in legs.

**Digging**
- `!digTunnel` and `!digStairs`: tunnels and stairs that go around lava, water and gravel, or close them off.
- Under the ground it keeps itself shut in: a lid over the shaft, sealed tunnels, walls where it works.
- Ore and lava are searched for by walking and looking, not by reading the chunk.
- `!gatherLeaves`, `!getFlint`: cheap blocks and flint.

**Nether**
- `!nether` runs one big job: `find_fortress`, `find_warped_forest`, `find_crimson_forest`, `blazes`, `endermen`, `hoglins`, `stronghold`.
- Walks and digs keep away from lava and drops. No fight by hand beside lava.
- It wears gold boots so piglins stay calm.
- It remembers where it came out of each portal, for the way back.

**Fortress and blazes**
- `blazes`: a closed tunnel to the spawner, then a closed cell that opens one block only while a blaze is in reach.
- It stops at 7 rods. That is enough for 14 eyes.
- New in 4.9: with no spawner in sight it walks the floors of the fortress until it sees one.

**Pearls**
- `endermen`: hunts endermen in a warped forest with shield and sword, and stops at 14 pearls.
- `hoglins`: food in the Nether when meals run out.
- Eyes of ender are made without wasting pearls or powder.

**Stronghold and End**
- `stronghold` job: from the last pearl to the stronghold through the Nether, instead of over land.
- `!locateStronghold`: one or two eye throws, then the place is worked out.
- `!openEndPortal`: digs down to the portal room, breaks the silverfish spawner, fills the frames.
- `!setSpawnNearPortal` and `!readyForEnd`: a bed in a closed cell by the portal, and a list of what is still missing.
- `!enterEndPortal`: into the End and from the platform to the island. After the fight: into the exit portal.
- `!destroyCrystals`: all ten crystals with the bow from the ground, the caged ones too.
- `!fightDragon`: waits in a pit by the exit portal and hits the dragon when it lands.

**Fighting and reflexes**
- Reflexes run on the physics tick, without the model: out of lava, off an edge, a ghast's fireball batted back, the shield raised, away from a lit creeper.
- A long fall ends in water from its own bucket.
- Under water it finds air before it drowns.
- It gets out of the dragon's breath at once.
- When the body is in danger during a long command, the command is stopped and the model is told why.
- No blow through a wall. From a closed cell it fights through one open side.
- It keeps off cobwebs and off spawners that are not for blazes.

**Sight**
- Setting `sight`: `"honest"` or `"xray"`. On `"honest"`, block searches and lists name only what the bot can see or has seen.
- The ready run profiles use `"honest"`. The code's own default is `"xray"`, as in Mindcraft.
- The path search and the tunnel code still know of unseen blocks (see the conditions above).

**Memory and run clock**
- Facts the program keeps for the model: places, portals, chests and what is in them, the bed, deaths.
- `!writeNote`, `!rememberPlace`, `!goToPlace`, `!recall`, `!belongings`.
- `!recoverItems` after a death, `!bankItems` before a risk.
- The run clock: at every decision the model sees the time played, the time to beat and what is due next.
- Several commands from one answer run in a row, and the next answer is asked for while a long command still runs.
- Once a minute the model may look at its long command without stopping it (`check_every`).

**Safety nets**
- Code the model writes runs in a sandbox with limits on memory and time. A program that gets nowhere is stopped.
- A walk that gets nowhere ends and says so.
- New in 4.9, `cut_net`: a reflex waits at most half a second for the action it cut.
- New in 4.9, `dig_net`: in the Nether no dig under its own feet when lava or magma is below.

### New in 4.9, against 4.8.1

**Not yet proven.** No run with 4.9 has killed the dragon so far. Its parts passed unit tests only. The record is 4.8.1's.

Each part has a key in the settings file and can be turned `"off"` alone:

| Key | What it does |
|---|---|
| `cut_net` | A reflex no longer waits long for an action that does not let go. |
| `dig_net` | In the Nether: no dig under its own feet into lava or magma. |
| `diamond_pick_first` | The first three diamonds make a pickaxe, never a sword. |
| `arrows_early` | Before the first way down it takes gravel it sees for flint, and makes arrows and the bow of what is there. Two minutes at most. |
| `fortress_tour` | A walk through the fortress when no spawner is in sight. |
| `snowballs` | Snowballs are kept for the crystals. The bot's own code does not throw them yet. |

The run clock of 4.9 also names 1:55:28 as the time to beat. In 4.8.1 it named 2:42:58.

## Quick start

You need:
- Node.js. We ran on Node 24.14. `package-lock.json` holds the package versions we ran with, so use `npm ci`. Mindcraft recommends Node 18 or 20, because some native packages can fail to build on newer ones.
- Java 21 and the vanilla Minecraft Java server 1.21.6, from minecraft.net. This repo holds no Minecraft files.
- An Anthropic API key.

```
git clone https://github.com/Luccama700/DragonRunner
cd DragonRunner
npm ci
cp keys.example.json keys.json      # then put your ANTHROPIC_API_KEY in keys.json
```

The server, in its own folder. In `server.properties` set:

```
online-mode=false
difficulty=easy
gamemode=survival
server-port=25565
```

`online-mode=false` lets the bot join without a Microsoft account, so keep the server on your own machine. `keepInventory` stays off, which is the default. Use a fresh world for every try.

Then, with the server up:

```
node run.js 4.9
```

The bot joins as `Opus` and starts by itself.

For the setup of the record run, check out the tag first: `git checkout v4.8.1`, `npm ci`, `node run.js 4.8.1`. On `main` that command runs the record's profile with 4.9's code.

**Before every new try:** delete the folder `bots/Opus` and make a new world. Otherwise the bot starts with the memory of the last try.

What we tested of this path, on 30 December 2026: a fresh clone, `npm ci`, a vanilla 1.21.6 server on 127.0.0.1 set up as above, and `node run.js 4.9`. A small local program stood in for the model, so no key was used. The bot joined, asked the model, ran `!getReadyForNether` and worked for two and a half minutes without an error. Not tested from this repo: a whole run with a real key. Our own runs used our own launcher. If a step fails, please open an issue.

### What a run costs

The record run made 99 model calls: about 2.2 million input tokens and 49,000 output tokens (from its call log). At Anthropic's list prices for Claude Opus 5.6 on 30 December 2026 (4 USD per million input tokens, 20 USD per million output tokens, [pricing page](https://platform.claude.com/docs/en/about-claude/pricing)) that is about 10 USD without prompt caching. The tokens were counted on our own setup, at medium effort, which is the API's default. Most tries end earlier and cost less, but you will need several.

## Settings

The run files are in `runs/`:

- `runs/run-4.9.json`, `runs/run-4.8.1.json`: the profile. Model, goal text and prompts.
- `runs/run-4.9.settings.json`, `runs/run-4.8.1.settings.json`: the settings, given to the bot as `SETTINGS_JSON`.

They are the files of our own runs. Two things were taken out: the address of a local model endpoint, and a marker that only our own launcher read. The goal text is the same.

| Setting | Value | Why |
|---|---|---|
| `sight` | `"honest"` | No x-ray for blocks. |
| `load_memory` | `true` | The bot survives a restart inside a try. Delete `bots/Opus` between tries. |
| `allow_insecure_coding` | `true` | The model writes code for what the commands cannot do. It runs on your machine, in a sandbox. Know the risk. |
| `port` | `25565` | The server's port. |
| `blocked_actions` | a list | Commands a lone run has no use for. |

To use another model, change `model` in the profile. Any provider of Mindcraft works. We have only run Claude models.

## How a run is judged

Read the server's log. It is the referee.

- **Start:** the line `Opus joined the game`.
- **End:** the advancement line `Opus has made the advancement [Free the End]`. That is the dragon's death.
- **Deaths:** any death message for `Opus`. Report the count.
- **Commands:** any `issued server command` line. There must be none that helps.
- **Lag:** a `Can't keep up!` line means the server was slow. Say so.

Also say: game version, difficulty, how the world was chosen, which try it was, the model and its effort, and the commit.

## Tests

```
npm test
```

runs the unit tests in `tests/unit` (95 files in 4.9). They need no server and no key.

Last checked on 30 December 2026, from a fresh clone with `npm ci`, Node 24.14 on Windows 11:

- 4.9 (95 files, 1377 tests): 1375 passed, 2 skipped, none failed.
- 4.8.1 (87 files, 1334 tests): 1329 passed, 2 skipped, 3 failed, in `tempo.test.js` and `after_dragon.test.js`. A server and a bot were running next to it at that moment. Both files passed when run again alone.

Some tests measure time and are not steady. The clearest one is "the body works on while it is asked" in `checks.test.js`: run alone on a quiet machine it still failed 2 of 5 times on 4.9 and 3 of 5 times on 4.8.1. As far as we can see the test races its own last check against the end of its job. It says nothing about the bot.

`npm ci` prints one warning: the patch for `minecraft-data` was written for 3.97.0 and the lockfile holds 3.120.0, as our own runs did. The patch applies without error.

`tests/agent` and `tests/challenges` hold scenes that need a Minecraft server. Some of them expect our own test servers and will not run as they are.

## Known problems

- 4.9 has not finished a run yet.
- The start is slow: the iron pickaxe came at 27:50 in the record run.
- `!enterEndPortal` twice saw no exit portal after the dragon's death in the record run. The model's own code walked in.
- The search for the portal room can dig into the stronghold's lava.
- With no arrows the crystals are a problem. Snowballs work, but only the model's own code throws them.
- The bot can walk into the End without food.
- The path search knows of unseen blocks, so "honest" sight is not honest movement.
- A player named `Camera` is ignored by the bot. It was our spectator.
- Vision is switched off in the code (`allow_vision` and the bot view do nothing). The run profiles do not use it.
- Some unit tests measure time and are not steady, see Tests.
- Runs differ a lot. Most tries die.

## Contributing

Issues and pull requests are welcome. Please:

- Say which version and which model you ran, and attach the server log.
- Add a unit test with every fix. A fix that came from a death should say which death.
- Keep to the category: nothing that tells the model a seed, a place or a distance.
- For things that are not about speedruns, the right place is [Mindcraft](https://github.com/mindcraft-bots/mindcraft).

## Licence and credits

MIT, see [LICENSE](LICENSE). The history of this repo holds Mindcraft's own commits, then ours.

- **[Mindcraft](https://github.com/mindcraft-bots/mindcraft)** by Kolby Nottingham, Max Robinson, Isadora White and its contributors. DragonRunner is built on it. Its own README, with its paper to cite, is kept as [docs/MINDCRAFT.md](docs/MINDCRAFT.md).
- **Emergent Garden**, whose Mindcraft videos started this.
- **[Mineflayer](https://github.com/PrismarineJS/mineflayer)** and **[mineflayer-pathfinder](https://github.com/PrismarineJS/mineflayer-pathfinder)** by PrismarineJS. We patch the pathfinder, see `patches/`.
- **[Voxelborne](https://github.com/mentifaber29/voxelborne)** by mentifaber29, for the time to beat and for the rule of the fortress walk. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.
