# The ladder: 25 rungs from bare hands to the dead dragon

It shows which abilities a version of the framework has at all, one at a time. Each rung is a small arena with a
fixed kit, a time limit and a check that the server answers. No model takes part: the runner sends the commands.
So a pass means "there is a command that does this, from here, with this kit", and not that a model would find it.

```
node tests/challenges/courses/run.js --suite speedrun/ladder --server <name> --mind <port> --bots 3 --tags wood,iron
```

On a shared machine, a turn at a time from the root of the worktree (keep one under 3 minutes: about 8 rungs with 3 bots):

```
node tests/challenges/courses/run.js --suite speedrun/ladder --server {server} --mind {mind} --bots 3 --repeats 1 --name l1 --tags wood,stone_tools,food
```

- `--solutions base,smelt=C:/work/smelt`: any folder with a framework in it can be a solution, by `name=folder`. Agents
  write into its `bots/`, so give a copy and not a folder somebody works in. It has to lie under a folder with
  `node_modules`: `git archive up/smelt | tar -x -C tests/challenges/solutions/smelt` makes one (then: `--solutions smelt`).
- `--seed p1,p2,p3`: the practice layouts. Any word makes a layout. `--set heldout` runs the unseen ones (`u1` to `u3`):
  once, when a version is done, and never to tune it.
- `idle=folder`: a solution by the name `idle` is the control. It is told to stay where it is, with its reflexes on, whatever
  the plans say. What it passes, the rung does not test. `--solutions base,idle=.` runs it beside the repository's own code.
  It always takes a rung's whole time, so give it fewer rungs a turn: 8 with 6 bots took 185 s beside the base.
- `--tags`: a rung's name, its number (`rung7`), or a phase: `overworld`, `portal`, `nether`, `end`.
- Results: `results.jsonl` in the run's folder, one line a try, beside the usual `results.json` and `traces/` (what
  each command reported). `void` in a line says the runner or the server failed, so it does not count.

## Commands for a rung

`plans.json` holds them, as data. A plan is a list of steps:

```json
{ "plan": "v0.2.0", "steps": [
  { "name": "collectBlocks", "params": { "type": "$log", "num": 5 }, "until": { "items": { "$log": 5 } }, "tries": 4 } ] }
```

- A step with `until` is given again until that holds (asked of the server), at most `tries` times (4), and passed
  over when it holds already. One without is given once. A step with `when` is passed over while that does not hold. After the last step the list starts over until the time is up.
- `$log` is a word of the layout, `@pool` a place in it, `@pool+0,1,0` a place beside it, `@pool.x` one number.
- `needs` names commands that must exist beside the ones in the steps.

**To score a branch with a better command**, put a plan for that rung first in its own `speedrun/ladder-plans.json`
(same form: `{ "portal_cast": [ { "plan": "castPortal", "steps": [...] } ] }`). It is read from the solution's folder
and comes before the ones here. A plan is only used when the framework has every command in it, so the old framework
falls back to the old plan, and a rung nobody has a command for fails at once with "no command for it". The `plan` in
each result line says which was used.

- `read` takes something out of what the command reported, by a pattern: `"read": { "eye": "at \\((-?\\d+), ..." }`, and a
  later step can go `"~eye,18"`: 18 blocks from the start toward it.

## Checks

They are in `_checks.js` and ask the server. What the agent reports never counts. Dying fails the rung, also when it happens in
the same moment as the goal.

What would make one try depend on the one before:

- Every try is built in a place of its own. The framework remembers for minutes where it died and which blocks it could not
  get, and leaves them alone.
- `dragon` is on the one real island. Before a try everything there but players is removed, with the cobblestone and water
  that agents left, and only the dragon summoned for this try counts (it gets a tag of its own, and any other is removed). Before that was so, a dragon already
  dying was given its health back and died anyway within 3 seconds, so the next try had none to fight. Holes dug in the
  island stay.

What seconds hold beside the framework's own time: the runner looks once a second or so whether a rung is passed, and takes about
a second between two commands. So a plan of eight steps has some eight seconds of the runner in it, and one command for the same
thing looks faster by that much.

## What it does not show

- **Finding things.** An arena is at most 54 blocks long. `fortress` is getting to one in sight, not searching for one.
- **Losing things.** Dying ends the rung. Getting items back is for the death scenes.
- **The dragon with its crystals up.** `dragon` begins with them gone. It has half its health, so that a try fits a turn. It is the real island, so its runs wait for
  each other, one at a time a server.
- **The luck of a drop.** An enderman gives a pearl, and a blaze a rod, in about half the kills. Here each gives one, or the rung
  would be about luck: one agent killed all eight endermen and held one pearl.
- **Which way the stronghold is, layout by layout.** The world has one, so its direction follows from where the arena stands.
  The check does not ask that an eye was thrown.
- `pearls` is held in the End, over nothing, so that an enderman that teleports has nowhere outside the arena to go.

## Baseline: branch `next` (5f1db35), 25 December 2026

Three practice layouts, easy, noon, 3 to 6 bots of it at a time: **103 of 115 tries passed, 2 deaths.** `idle` is the control: 0 of 27.

- The three "tries" of `portal_cast` were none: v0.2.0 has no command for it. So 112 were made, 103 of them passed.
- **43 of them were made after the suite's faults were put right, on every rung but `portal_cast`: 40 passed.** Those that did not are
  `enter_end` (one) and `dragon` (two). The others were made with earlier versions. `iron`, `diamonds`, `crystals`, `pearls`
  and `blaze_rods` were changed on the way, and only their tries after that count. Of the other tries, the first 57 were made while the tries of a
  turn still followed each other in one place, three of the five on the dragon before its setup was put right,
  and three of the six of `barter` when its check still took any new item for a trade.
- p1 has more tries than p2 and p3 on many rungs.
- Four tries that all passed say only that the true rate is above about 47%, and four that all failed that it is under about
  53% (95%, one-sided). For three it is 37% and 63%.
- `idle` was not run on `portal_cast`, which no reflex can pass. With the first forms of `blaze_rods` its reflexes did half the work:
  it got four rods in 78 s once. So six are asked for now, in 110 s. In 2 of its 3 tries it died. The
  price: the rung rewards a fast open fight, and a slower and safer way may run out of time.

| # | rung | passed | seconds of the passes | limit | deaths | least health left | `idle` passed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `wood` | 4 of 4 | 18 to 21 | 45 | 0 | 20 | 0 of 1 |
| 2 | `stone_tools` | 4 of 4 | 30 to 33 | 75 | 0 | 20 | 0 of 1 |
| 3 | `food` | 6 of 6 | 43 to 47 | 100 | 0 | 20 | 0 of 1 |
| 4 | `iron` | 4 of 4 | 45 to 59 | 100 | 0 | 20 | 0 of 1 |
| 5 | `bucket` | 4 of 4 | 10 to 11 | 45 | 0 | 20 | 0 of 1 |
| 6 | `shield` | 4 of 4 | 7 to 8 | 30 | 0 | 20 | 0 of 1 |
| 7 | `armour` | 4 of 4 | 28 to 31 | 60 | 0 | 20 | 0 of 1 |
| 8 | `diamonds` | 4 of 4 | 71 to 90 | 120 | 0 | 1.2 | 0 of 1 |
| 9 | `obsidian_make` | 4 of 4 | 8 to 9 | 45 | 0 | 20 | 0 of 1 |
| 10 | `obsidian_mine` | 4 of 4 | 31 to 43 | 90 | 0 | 20 | 0 of 1 |
| 11 | `flint` | 4 of 4 | 6 to 14 | 75 | 0 | 20 | 0 of 1 |
| 12 | `portal_frame` | 4 of 4 | 11 to 14 | 90 | 0 | 20 | 0 of 1 |
| 13 | `portal_cast` | 0 of 3 | - | 150 | 0 | 20 | not run |
| 14 | `enter_nether` | 6 of 6 | 7 to 15 | 45 | 0 | 20 | 0 of 1 |
| 15 | `fortress` | 6 of 6 | 17 to 18 | 75 | 0 | 20 | 0 of 1 |
| 16 | `blaze_rods` | 3 of 3 | 28 to 55 | 110 | 0 | 10.3 | 0 of 3 |
| 17 | `barter` | 6 of 6 | 16 to 24 | 90 | 0 | 20 | 0 of 1 |
| 18 | `pearls` | 3 of 3 | 38 to 55 | 110 | 0 | 9.7 | 0 of 2 |
| 19 | `eyes` | 4 of 4 | 2 to 4 | 30 | 0 | 20 | 0 of 1 |
| 20 | `stronghold` | 6 of 6 | 5 to 7 | 60 | 0 | 20 | 0 of 1 |
| 21 | `end_frame` | 4 of 4 | 6 to 9 | 75 | 0 | 20 | 0 of 1 |
| 22 | `enter_end` | 0 of 4 | - | 45 | 0 | 20 | 0 of 1 |
| 23 | `crystals` | 6 of 6 | 6 to 8 | 90 | 0 | 20 | 0 of 1 |
| 24 | `caged_crystal` | 9 of 9 | 13 to 19 | 110 | 0 | 13.8 | 0 of 1 |
| 25 | `dragon` | 0 of 5 | - | 150 | 2 | 0 | 0 of 1 |

- **After the join (7b3b56f) all 25 rungs passed, in one pass of one try each.** The dragon was killed in 4 of 6 tries that day, in 67
  to 118 s; the other two waited 150 s for enough landings. The first two kills were counted as alive, see `slain` in `_checks.js`.
  The rest of this section is about `next` before it.
- **Never passed: `portal_cast`, `enter_end`, `dragon`.** v0.2.0 has no command that casts a portal, so that rung is
  counted as failed without a try. Its `goTo` finds no way into an end portal. Against the
  dragon it took 15%, 19%, 20%, 27% and 41% of the 100 health, and died twice. That is with the plans here: other old commands
  might get into the end portal by luck. `attack` also reported the dragon killed when it
  had only flown off, which is why reports never count here.
- **The other 22 always passed.** They can show something breaking, or getting faster or safer. They can not show a
  new ability, so do not read a rise in the share of rungs passed as better play.
- `caged_crystal` passes by a side effect. `attack` gets no shot and marks the crystal as an enemy for a minute, `goTo` then
  builds up the pillar and digs into the cage, and the self defence hits the crystal in passing. Bedrock and bars take the
  blast. A better way that avoids the cage can lose this rung.
- Somebody can pass two of the three. One try each on layout p1, copies of the branches as they were that night:
  `portal_cast` in 48 s by up/skills-obsidian (9d37116), `enter_end` in 4 s by up/end (180681b). Nobody has been seen
  to pass `dragon` yet: up/end's `fightDragon` had not hurt it after 150 s. It waits for landings, so the limit may be too
  short for it. A longer one does not fit a turn of 3 minutes.
- Two new commands failed their rung in the one try they had, where the old plan passes: `nether` with "blazes" (1b20ba7, "no
  closed way to under the blaze" in 150 s, floor 10 deep; the limit is 110 s now) and `destroyCrystals` on the cage (180681b, "no arrow hit it").
  They are not in `plans.json`, so those branches are scored with the old plan there. Their authors can put them in their own
  `speedrun/ladder-plans.json`.
- up/nether (72aeffc) passed `pearls` 3 of 3 in 32 to 44 s and `barter` 3 of 3 in 16 to 19 s with its own command, in the forms the
  rungs have now. The old commands take 38 to 55 s and 16 to 24 s: too few tries to call either faster. But on
  `pearls` it was not hurt once, where the old ones took 4, 18 and 31 points of damage.
- The unseen layouts have not been run.
- `diamonds` took 28 s in an earlier turn on layout p1 and 72 s in two others: the old way to buried ore waits for searches
  to run out, so its seconds jump. Compare it over many tries only. On p3 the agent passed after 34 points of damage.
- `iron` was first built in a small hill and failed 5 of 5, with "no path" in its reports. That was the arena's fault, not the
  framework's (the comment in `_rungs.js` says why). Those tries are not in the table. If a rung with something buried
  fails that way, make the rock bigger before believing it.
