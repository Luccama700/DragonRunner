# Notes shared between agents

What earlier rounds learned, for whoever comes next. Compacted on 2026-12-14. It stands on its own: nothing here
needs a solution folder, a results folder or a scratch file from the machine it was written on (those are not in
git, and a fresh clone has none). Where a name of a past candidate appears it is only a label for a date.

How to run things is in the READMEs, not here. Add new notes at the end, under a heading with the date and who
you are, and fold them into the sections above when they have settled.

## Handoff: where things stand (14 Dec 2026)

- **The repository's own code (`base`) is the best there is.** Every round's winner has been merged into it, up
  to the round of 4 Dec (the three combat modes, the shield reflex, not going to a fight) and fixes from play
  since. There is no better candidate lying somewhere to look for.
- **Marks to hold a new candidate against**, all on hard where the suite allows, from the last full evaluation
  (5 Dec). Run base beside your candidate again: these are for scale, not for comparing.

  | measure | base |
  | --- | --- |
  | combat, 10 runs a course | about 93 to 94, 60 of 60, no deaths |
  | pathfinder, 3 runs a course | about 95, 102 of 105 |
  | forest world, 20 bots a run | 72 to 75 (single runs 68 to 78), about 5 deaths |
  | nether world, 18 bots a run | about 79 (single runs 76 to 82), about 5 deaths; 13 deaths before 4 Dec |
  | arena, 20 `dev` lineups | about 95, three quarters of the hostiles killed |

  For scale: the first bot scored 23.5 on the courses and 45.7 in the forest.
- **Still failing on base**: `mine_flooded` (a drop lost into lava), `give_lava_gap` (cannot be passed as built),
  arena `dev_04` and `dev_14`. `climb` fails now and then under load.
- **Not measured since they changed** (do this before building on them): with aggression on, a slime or magma
  cube within 8 blocks is fought like any mob; `elbow_room` gives up after three tries and rests; the shield
  reflex keeps its own record of what the server has in use; `bot_view_distance` is a setting, and a solution
  forked before 8 Dec does not know it. The courses and worlds were not rerun after these.
- **The lab courses are not in git.** About ninety were written in `courses/lab/experimental/` on one machine,
  and `courses/lab/saved/` holds only the template, so a fresh clone has none. What they showed is written into
  the sections below. If you need one again, write it: a course is small.
- Unit tests: 89 pass. In-world tests: one known failure as of 5 Dec, "collects blocks and crafts in survival":
  a wrong report from `collectBlock` when fetching logs left lying (it says they are lost and has them a moment
  later).

## What to work on

Set aside or never reached, roughly by how much they cost in the worlds:

1. **The nether**, where the bot is weakest. Lava and falls are about two thirds of its deaths (falls from
   height into the lava sea), piglins and hoglins most of the rest. Zombified piglins are neutral and the bot
   sets them off. Glowstone hangs from ceilings over drops and most bots bring little back. An arrow or a
   fireball beside the bot knocks it off a bridge.
2. **Flooded caves under stone**, the forest's first cause of death: caves full of water with no air. Not tried:
   knowing before a dig or a dive that there is no air on the other side; swimming at a sprint.
3. **Falls**: off the end of a bridge with sneak held; off a step at a sprint with the next block still to
   place; the block under the bot dug; a path reset in the air by somebody else's block or by flowing lava.
4. **Surrounded by shooters** (seen in play): blazes and skeletons on several sides pull the bot back and forth.
   No course for it yet. The human asked for one: shooters all around at different angles, the bot with a bow
   and a shield.
5. **A bot with a tool and no weapon stood off by one skeleton**: it gets out of sight, is sent back, and repeats
   for as long as it lives. A model would move on; the worlds' driver does not.
6. Smaller: wasteful with arrows (quick low-draw shots after the fight is over); a pillager's crossbow in a
   fight's shield timing (only skeletons are read); nothing puts a shield in the off hand; the follower lags 8
   blocks behind a walking leader; digging while walking a tunnel (55 s where 40 is possible); `discard` in a
   room too small; a way to catch a drop over lava.
7. Read in the packages and never tried: sneak not let go while hanging over an edge with a key down; dig time
   counted tick by tick; sneak sinking in water.
8. Never tried for removal: corner-cutting checks, `nearAvoidedWhileSwimming`, `maxLiquidSpread`, the
   falling-block rules, the four parts of the placing pace one by one.

Not to be worked on unless asked: stranded bots, a fishing skill, death as a reset.

## From the human

- **Fighting is the model's decision.** The modes answer what is on the bot; going out to an enemy that is no
  danger where the bot stands is for the model. Courses scored by kills with no command stand in for the model
  with a nudge (the attack command after 5 s idle).
- The three modes: `self_defense` does not move the bot (swipe when close, block with the shield, shoot what is
  in range and in sight); `aggression` goes to enemies; running away and digging in at low health are
  `self_preservation`, for both. Reflexes depend on their mode being on.
- Never weaken the auto-kill of a stuck action (`cleanKill`): fix the action. Never start a screen recording.
- Handling every projectile is a high priority: "simply blocking with a shield would work wonders".
- The courses invite overfitting, which is why the world suite exists. The nether world varies a great deal.
- Mining near water is dangerous and tedious: flows are opened all the time and never plugged.
- Loops the bot does not notice: start mining, cancel mining, for minutes; in and out of water.


## How far a number can be trusted

- **One evaluation is one sample.** Two pairs of world runs of the same code differ by about 3 points and by
  half their deaths: lava deaths of the same code have been 7 and 17. Six points on the arenas is inside the
  noise.
- What spawns differs from run to run (ghasts over the start in one, none in the next). Single bots swing
  widely. Compare totals over many bots and several runs.
- In small course runs, put the reference beside yours in the same run. The same code gave `monster_fight`
  means of 79 and 89.6 minutes apart. Three runs of a course are a sign, not a measure: three "regressions" at
  three runs were noise at ten.
- On hard at midnight, ten runs of `monster_fight_hard` or `survival_hard` swing by three either way, and base
  itself dies there. The give courses are noisy too.
- `mine_session` sits on its 300 s limit. `survival_hard` loses runs in the first batch, when every bot starts
  at once.
- Try a removal on every course, not only on those the mechanism was written for.
- A course that passes on the code with the problem is not a course.
- Arena numbers from before 2 Dec do not compare (phantoms were added to the lineups, and the nudge).
- Two steps were ever clearly outside the noise: leaving neutral mobs alone with ghasts and blazes shot and
  eating when hurt; and letting the pathfinder's keys go at edges (lava deaths 54 to 7). Five rounds of guards
  against falls after that showed nothing.

## Running: what cost somebody time

- **One run at a time**, about 40 bots at most, a quarter of a minute between runs. A second `run.js` in a slot
  whose first is still running does not refuse: its MindServers die with `EADDRINUSE` and every row reads
  "agent not in game". Runs side by side need their own `--slot`, world runs their own `--instance`.
- **A run sets the difficulty and game rules of its server and does not put them back.** Never run on a server
  somebody plays on.
- **World runs with `--parallel` use copies of the world server on the next ports up.** If anything else listens
  there, give `--instance` a number past it.
- `results.json` is written while a run goes: read early, it is a table with fewer rows and no warning.
- An action ended by a mode shows as an empty report. The agents' log has no agent name on most lines.
- The first in-world test run after a server starts can fail for no reason; run it again.
- The framework ends itself when one agent runs out of memory, which takes every agent down.
- A death is remembered at its place for two minutes, doubling: right in a world, wrong between two courses in
  the same cell.
- `bot.setControlState(name, 0)` throws. A debug line that starts with `(` after a line with no semicolon is a
  call: every command then fails and the log shows nothing.
- Line ends are mixed in the working tree. `git merge-file` against the common parent merges two solutions'
  files well.
- `PF_PROF=1` prints where a walk's ticks went, `COLLECT_PROF=1` where a collect's seconds went.

The server (Paper):

- Game rules are kept for each dimension apart, and are snake_case on new versions.
- A mob summoned by command has nothing in its hands: give a skeleton its bow (`mob()` in `lib/parts.js` does).
- A second `/damage` within half a second of the first does nothing. With a full stomach a bot gets a point of
  health back every half second.
- Phantoms attack only "insomniacs" by Paper's default (`phantoms-only-attack-insomniacs` in the world config):
  set it to false on a course server or the phantom lineups do nothing. A phantom summoned near a wall or under
  a low roof sticks to it.
- Entity metadata indexes move between versions (`bot.registry.entitiesByName[name].metadataKeys` has the names).

## What a course can say (`lib/job.js`)

- `goal`: `{ item, count, command }`, `{ kill: true, range }` (the runner gives attack), `{ kill: true,
  unprompted: true }`, `{ survive: seconds }`, `block` (any block with `state`, `every: true` for all cells),
  `entities: { type, count }`, `command` as a function of the cell (`cell.abs`), `nudge: seconds`.
- `course.end`: checks at the end that fail the run whatever the goal: `{ block, at }`, `{ none: box }` (no
  enemy in it), `{ stay: box }`. `course.starts`: `{ food, health }`. `course.modes`: merged over the runner's
  `MODES`. `fatal: true`: a death fails it.
- Missing: an item in a container, worn armour, "holds no more than", a player asleep, items lying in a course
  at the start, a partner that walks a route, a villager by type (trading has no course). A course can ask the
  server itself over RCON for such a thing.
- A `protect` box with a block state in its name matches nothing, silently.
- Aggression is off where living is all that is asked, on where kills count or where not going is the test.

## Shown to be needed: do not remove

Each was taken out and the suite got worse, beside the unchanged code in the same run.

| mechanism | where | without it |
| --- | --- | --- |
| failed-moves memory | pathfinder index.js, movements.js | door_gauntlet 0 of 4, a death on bridge_lava |
| walk, then sneak to the edge when bridging | index.js | bridge_lava 28 s for 17 s |
| the placing pace (hold the block before the jump, place at the top, the block put into the bot's world at once, the instant turn) | index.js | scraps_run +4 s, tower_up +8 s, climb 118 s for 37 s and one fail |
| `digSearchWait` 400 ms | index.js | at 0: tunnel_long 57 to 67 s for 48 s |
| `fewBlocksCost` / `blockCost` | movements.js | climb 1 of 2 |
| blocks left in the search state (`blocksStep` 4) | astar.js | climb fails; with a step of 1 searches are several times larger |
| the lava rule (`overHazard`) | physics.js | lava_field: 4 of 12 runs take damage |
| the run-up rule for long jumps | movements.js | climb 56 s for 37 s |
| hurt-block costs | movements.js | hazard_blocks: 9 to 11 damage every run |
| iron doors by pressure plate (`plateOpensDoor`) | movements.js | door_gauntlet 0 of 3 |
| fences, walls, bars and panes as footing | movements.js | thin 0 of 3 |
| the wall-off-or-plug branch of `collectBlock` | skills.js | collect_obsidian 0 of 2 |
| `landFirst`: land near, float up, sink in deep water | collect plugin | collect_pools 0 of 2, mine_session 0 of 2 |
| the path kept when the bot's own dig or placement changes a block, with the `inBlock` arrival rule | index.js | 6 deaths in 6 on a mixed dig-and-build route; a tunnel of 48 spends 60 of 82 s searching |
| the `arrivedThisTick`, `floorRightUnder` and `hopRun` rules | index.js | slower bridges and walks; not taken out one by one |

Relied on, not taken out: `startSearch` (a question asked with `getPathTo` does not replace the search of the
path being walked: the modes ask about mobs all the time), `bot.pathfinder.holdUntil` (a reflex holds the
executor for some ticks), and the auto-kill.

## Tried and failed: do not repeat as it was

Searching and collecting:

- A collect goal the search can reach (a node beside the block): the bot tunnels to each ore and opens water.
- A time limit on a walk to a block; dry blocks first; a weight on the heuristic; target by path cost: no gain.
- The lava rule on "any block away from lava seen": loses collect_obsidian.
- A wide `bot.findBlock` (48 blocks) before every walk in `goToGoal`: it holds the bot still, and it burns.
- A farmland cost on the first search of a walk: the search runs out of time and the next tier digs.
- Mining an ore over lava from right under it: kept the drop, killed a bot.
- Keeping the path through the bot's own changes without the `inBlock` arrival rule: bridges 16 s to 24 s.

Water:

- Sinking when the bottom is one block down and letting go of forward: two drownings.
- The surfacing flag held for the whole swim: a bot floats 130 s. Held 6 s it works.
- "A column to get under" as the goal of the way back to air; following the bot's own track back.

Edges and falls: four rounds of guards, taking speed away at a dropped placement, and vanilla's sneak clamp in
the physics. The cause was elsewhere each time.

Fights:

- **Standing still in the open under archers always loses**: holding ground with the shield toward a walker;
  the shield held up on the whole walk to an archer; waiting for a gap between arrows with five or more archers.
- A doorway two high to fight from a shelter (the window, the upper block only, works).
- Digging in with a walker within reach; cobblestone walls for an armed bot; wide dig-in rules when unarmed.
- A cover spot checked only from where the archers stand now. Forcing a wait on arrival at cover.
- Eating in every fight, or when idle in an archer's sight: the meal is 1.6 s standing still.
- Eating when walled in, started from a mode with `execute`: the action's end unpauses `unstuck`, which takes
  the bot out of its shelter.
- A slanted dodge for a cornered bot, a dead-end penalty in the flee score: no gain.
- Going on under fire regardless of the way ahead: where the next steps dig or build it is death with the back
  to the archers (`bot.pathfinder.workAhead`).
- **An idle armed bot going to hostiles within 24 blocks, and breaking out of a shelter to fight**: it won
  arenas, and it left houses and dug out of shelters to fight what could not reach it.
- **Going to any hostile that `isClearPath` found a way to**: the way could be a drop with no way back, a
  ladder, a jump or a long tunnel, and mobs take none of these. `world.isEasyPath` is the rule now: a short walk
  the bot could walk back.

## What was found, by area

### Searching and walking

- The collect plugin's `GoalLookAtBlock` needs a clear line to the block; for a block buried in rock the search
  never ends and the bot digs along guesses. Its reach is measured from the eyes as well as the feet.
- "Non-destructive" still dug at cost 10 a block: `goToGoal` tries a search with no digging first.
- **The way to a block far below**: the search gives up on 85 blocks of rock. `digDownToward` digs a checked
  shaft from dry ground and does not swim down into a flooded cave it meets.
- A `goto` right after an interrupt lost its goal; the pathfinder froze for good after a death during a dig
  (mineflayer strips the digging listeners on death). Both fixed in the pathfinder patch.
- The pathfinder built with the blocks the bot was sent to collect: `bot.reserved_blocks`.
- **Pace.** Placing and digging themselves are not slow (a bridge 2.6 blocks a second, a pillar 8 ticks a
  block). What was: every block the path dug or placed reset the path; toward a goal no search reaches, each
  placement waited up to half of `thinkTimeout`; a search that ran out of time was thrown away.
- Hollow blocks (composter, cauldron, hopper) are no floor to the pathfinder, and a reflex jumps the bot out of
  one. Farmland is not landed on when a way round exists.
- No way up from under sand or gravel without blocks: `drainFallingColumn`.
- Several bots that running water keeps pushing together never get apart: `elbow_room` gives up after three
  tries and rests, longer each time.

### Water and air

- **`bot.oxygenLevel` is not the bot's own air** (mineflayer sets it from any entity): `skills.ownAir`.
- **Waterlogged blocks are not named `water`**: `skills.isWaterBlock`.
- **The drowning loop**: the mode's swim ends the command with an empty report, the command is given again,
  which ends the mode. The surfacing flag (6 s), breathing inside `collectBlock`, and a command waiting up to
  12 s for `self_preservation` stop it.
- A dig of more than 12 s with the head under water is refused: bots dug obsidian under water at 47 s a block.
- `attackNearest` used to pause `self_preservation` for a drowned, a fish or a squid, so nothing watched the air
  in a water hunt. With the pause gone a fish hunt went from all dead to no damage.

### Digging and collecting

- **Ghost digs**: mineflayer works the dig time out once, when the dig starts. A bot that drifts or goes under
  takes longer on the server, which refuses, and the bot's world shows air. A dig in a current is held in place.
- "In water" for dig time is the eyes in water. Iron ore: 0.75 s on land, 3.75 s standing in water, 14 to 19 s
  afloat.
- Flows the bot opens by mining are never plugged. Least flooding came from mining a vein from one place.
- **Drops were the cost of collecting** (one walk and one wait a block): a block whose drop lies on dry ground
  is mined and left, and the drops fetched together.
- One drop the bot could not get used to stop all picking up: it is stood on, then skipped for two minutes.

### Lava and edges

- Running water carries a wading bot into lava beside it: the lava guard turns speed toward lava into speed
  away, and holds a bot that is not on a path half a block from any edge over lava.
- **A new path that began with a block to place or dig waited for its search with the keys still down.** Letting
  them go was the one change that cut lava deaths.
- The sneak clamp in prismarine-physics acts only when `onGround` is true.

### Fights

- **Survival is decided by the fleeing.** `avoidEnemies` scores standing spots against every hostile it knows
  of, with lava and fire, goes there without digging, hits what catches up and eats when nothing is near.
- The decision for all three modes is worked out once a round, in `src/agent/combat.js` (`actOnCombat`), and the
  mode it falls to takes it. `bot.in_combat` tells the action manager it is a fight.
- **Melee** swings only on a recovered weapon and holds the enemy at 2.4 to 2.9 blocks. It once gave the walk to
  the pathfinder and let the keys go every 50 ms: one block a second toward anything far.
- `defendSelf` takes a creeper first, then a heavy walker about to hit, then a walker within 5.5, then the
  nearest. So a witch is left until the walkers are dealt with, on purpose.
- **A skeleton's draw can be seen**: the "hand in use" flag in its metadata goes on when it starts to draw, and
  it shoots 20 ticks later. A shield raised less than about 350 ms before the arrow lets it through, and it
  covers a half turn. A drowned aiming a trident sets the same flag. A blaze about to shoot is alight.
- **A projectile's place is sent only now and then** (an arrow's once a second, a fireball's twice) and
  mineflayer does not move it in between. Carry it on tick by tick from its speed.
- **The shield by reflex** (`watchProjectiles`): up while a mob that shoots takes aim within 24 blocks in sight.
  The server ignores a meal or a bow while a shield is up, and mineflayer's `usingHeldItem` falls on any entity
  status packet while the server still has the shield raised: the reflex keeps its own record, or the bot
  announces meals it never eats. It stands down inside a bow duel, which faces between its archers itself.
- With no shield, rush the archer: sprint from up to 20 blocks, slanting, nearer first.
- **A creeper** lights its fuse only at a target it can see and inside 3 blocks. Creepers break blocks in the
  combat courses and arenas: a shelter of dirt does not hold. Commands wait for a fuse, or the shield comes down.
- **Neutral mobs** are left alone until they turn on the bot (`bot.on('entityHurt', (entity, source))` says who
  hurt it). A mob's target is never sent.
- **The bow**: skeletons, ghasts, blazes, phantoms; an idle bot shoots what walks at it, a creeper first.
- **Ghast fireballs** are hit back by a reflex from 8.5 blocks. A ghast aloft and a phantom are not walked at or
  run from. What fails in phantom lineups is what walks while the bot looks up.
- **A pack** of piglins takes an unarmoured bot from 20 to 2 in half a second: the bot pillars up three blocks.
- **Under fire on the way somewhere** a bot goes on when it is moving, has only just begun, or cannot answer the
  shooter. Where the way ahead digs or builds, it fights the archer first.
- **A far shooter**: an idle bot that has just been hit looks out to 40 blocks for what did it and gets out of
  its sight.
- A bridge built out to a hovering blaze was once "a clear way": `skills.inMidAir` rules that out.
- The first rotation-only packet after the bot has walked and come to rest is often not taken by the server: a
  toss, a bucket or a bow shot aimed with one look goes off level. Look a little beside the aim first.
- Auto-eat waits while a hostile is within 6 blocks or a fight is on.

### Commands, homes and doors

- **The wait for a window is how commands got the agent killed**: mineflayer waits 20 s for `windowOpen` and
  nothing ends that wait. It is 4 s now.
- Commands that failed silently each say what is wrong in a line now: crafting with no table, smelting with
  leftovers in the furnace, placing with no room to step back, a bed by day, eating at full food.
- **Giving**: the toss is simulated with the game's numbers, and the bot refuses and keeps the item when no sure
  toss exists. **Buckets**: the bot stands on a whole dry block with a clear line to the source.
- `!follow` asks for a new path when it ended short of a leader who stands still, and finds a leader who left
  sight and came back as a new entity.
- There is no command or skill for fishing with a rod, and none for trading that a course can give.
- The `door_closing` mode puts back every door or gate the bot toggled once it is through. Not iron doors, not
  trapdoors. Walled in, the bot stays in whatever its health, until it is told to do something.

### What a real playthrough showed (3 to 13 Dec)

Five model-driven bots and the human played a survival world through to the dragon. In a day they built a house,
a farm and a branch mine, got iron and diamonds, and lit a portal. The nether is where it came apart at first:
many deaths, items lost with each, bots stranded waiting for food from bots that died on the way. Most of what
it turned up is in the sections above. Left open by it: nothing in the defence is written for water, and bots
hunting in water with actions they wrote themselves swam too slowly.

## Danger scenes, 25 December 2026 (eval-scenes)

- A try has to be at a place the bot has not died near: `skills.nearRecentDeath` makes it leave blocks alone there for minutes,
  and a course repeated in one cell then fails for that. `Cell.move()` gives each scene try a new place. The older suites repeat in one cell.
- The reset of `job.js` leaves full saturation, which gives back a point of health every half second. Scenes drain it first.
- `execute at X if entity ...` answers nothing when it finds nothing: test for "passed", not for "failed".
- `tests/unit/sessions.test.js` used port 8141 and a world port of its own, whoever listened there. A run on that port had its
  agents sent into another world. It now takes a free port, on this branch; `mindserverPort()` in `lib/solution.js` still leaves
  8141 out, since other branches have the old test.
- Taking health down with `/damage` is a hit to the bot: one as big as the health that is left makes `self_preservation` run
  20 blocks before the course has begun (`course.starts.health` in `job.js` still does this). `run_scene.js` lowers the most health instead.
- With blocks in its pack a bot in a goTo can stop its own fall: the pathfinder sets a block in the middle of the air and the
  server takes it. The positions show it; which block it was set against was not looked at.
- A command option given twice to `run.js` becomes a list: `--repeats 1 --repeats 2` starts no agent, and says only FAILED TO START.
- Check a scene with the job alone and with a body without reflexes before believing it. Six of twelve needed changing.
## The ladder and its second look (25 Dec 2026, the agent that reviewed eval-ladder)

- A course can now have `goal.check` and `goal.plan` (functions of the run: ask the server, give the next command), a `place` in
  another dimension (`lib/place.js`), and `calm: true` (no fighting or picking up before the clock starts). A suite with
  `apart: true` builds every try in a new place: besides deaths, a bot also remembers for three minutes which blocks it could not
  get, by where they are. When merging `run.js`, keep `|| suite.settings.apart` beside `row.deaths`: without it nothing fails, but
  the tries of the ladder share a place again.
- Run a body that does nothing beside the real one (`--solutions base,idle=.` on the ladder). With its reflexes on it earned four
  blaze rods in 78 s, which nobody had expected from reading the course.
- A rung that needs a mob's drop measures luck: an agent killed eight endermen and got one pearl. An item in the mob's hand with
  `drop_chances:{mainhand:2.0f}` and `DeathLootTable:"minecraft:empty"` always drops, once.
- `/damage` does nothing to the ender dragon. To test one that is dying, merge `{Health:1f,DragonPhase:9}`. Health given back in that
  phase does not save it.
## A blaze spawner, measured with commands alone (25 Dec 2026, r3/chamber)

`courses/speedrun/nether/_blaze_probe.js`: a creative bot 10 blocks off, each variant built by RCON, every blaze noted from its
spawn packet. With a delay of one tick (how soon a free place is filled), 30 s each, blazes a minute: open dais 362 (all over
the 9x9x3), and in a full fill with only these open: 1x1x2 beside the spawner 12, on top of it 8, beside and one lower 12, 1x1x3
18, 1x2x2 26, 2x2x2 52, 3x3x2 138, four 1x1x2 round it 40, 1x1x1 0, 1x1x2 on a bottom slab 0. With a torch in the 1x1x2 cell, or
glowstone beside the 2x2x2, 0: light over about 11 stops it. With the real delay (200 to 800 ticks): the full fill with one
1x1x2 cell 2.0 a minute (9 in 270 s), all in the cell; the open dais 6 and then none, the cap of 6 held for good, since they
hover in its box. So the delay sets the rate: a spawner tries again every tick while it finds no room, and a small cell fills
about 5 s after the delay is over. Filling only what a post beside the spawner reaches (82 of 104 on the scene's dais) is not
enough: 16 blazes in 7 minutes, nearly all in the far rows left open, 1 rod.
Chamber built by commands (cell beside, post one out and one down, face at the blaze's feet): 2.1 blazes and 0.86 rods a
minute over 7 minutes, rods picked up from the post, never below 18 health (22.6 taken in all, not found from what).
Built by the bot (`BLAZE_WAY.spawner = 'chamber'`, not the default), scene `blaze_spawner_long` (500 s), practice 1 to 3, two
runs: chamber 6 tries, rods 0 4 5 7 1 2 (0.38 a minute), health lost 34 on average (max 51), 1 death; the default `lone` 6 tries,
rods 0 1 0 1 0 1 (0.06 a minute), 4.3 lost, no death. So six times the rods for eight times the damage. Where it goes wrong:
the tunnel along the open bridge to the post (once 20 to 5 health, once no closed way); filling takes 74 to 171 s, about a block a
second, and the bot is hurt meanwhile (8 to 13 health afterwards, from what was not found); the crawl to the far side
stalls half way (4 of 8 steps) and the bot cannot get back into its post. Open: the crawl, and an approach from below the bridge.
## getReadyForNether: where it stands (26 Dec 2026, r4/start)

From empty hands to a lit portal in one command: wood, stone, meat, iron, two pieces of iron armour, golden boots, and then down for
three diamonds, ten obsidian and the portal, built where the obsidian was made. Practice worlds, Normal, keepInventory off, view 8,
simulation 7, scripted bots: `start/run.js`. Logs in `results/start-<name>/` (not in git).

Seed 4711001 from the world spawn (name n, two bots, e2fc958 and then d9d4516; no deaths, no cut for air, no lag after the first 30 s):
| minute of | Ben | Ada |
| iron pickaxe and shield | 6.6 | 7.9 |
| three diamonds | 13.1 | 12.8 |
| ten obsidian | 17.2 (150 s at the pool) | none: no stick left for the pickaxe |
| in the Nether | 17.6 | 18.3, with a portal cast from lava (107 s) |

Seed 9101, from the world spawn in a wood and 2000 blocks away (name p, two bots, one turn on ba3f3bf; no deaths, no cut for air, no lag):
| minute of | Ada | Ben |
| iron pickaxe | 7.5 | 5.6 |
| three diamonds | 13.9 (44 s) | 14.5 (315 s) |
| ten obsidian | none: the table was lost | 20.2, two mobs came between |
| in the Nether | 16.3, cast from lava (66 s way, some 50 s casting) | 20.7 |
| meals, gold on, lowest health | 16, no, 20 | 1, no, 16 |

What was wrong, and why (each has a test):
- A crafting table that was taken up rolled away and was given up after 0.6 s: no golden boots, no bed, no diamond pickaxe. It is
  looked for until it lies still, and wood for another is always kept.
- A bucket that comes away empty at running water: the line to the source ran along the edge where two rocks meet. It was looked at
  every 0.08 blocks, which steps over such a corner; the game goes cell by cell and ends at the rock. `cellsOnLine` leaves none out,
  and where no line is free a block or two are broken. `start/bucket.js`: 0 of 12 before, 16 of 16 now, still water 8 of 8.
- Short air on the way to ore: ways through flooded caves. Every step but the one for water runs in `skills.byDryWays`. `start/dry.js`.
- A sealed tunnel that begins in a portal gave up after 11 s (5 of 16 in `start/exits.js`): the bot stands in one half, and the other
  takes no block. In digging.js by r4/travel.
- The furnaces burned the last wood, and three diamonds were no pickaxe for want of two sticks. What the tools still take is made into
  sticks first, and `bot.planks_kept` is left by `burnable`.
- In land without trees it looked for more with enough for the tools in hand, and said that nothing had gone wrong.

Where a deep portal comes out (`exits.js`, seed 9101, 8 places, lit at -50 and at the surface): height 60 in the middle (33 to 114)
against 85 (56 to 114), lava within 8 blocks at 6 of 8 against 2 of 8, nobody hurt in the first minute of sealed tunnel.

Open:
1. The first iron lies ready in the furnace while the other 29 are mined, about two minutes. To go back for it costs two walks; not measured
   which is quicker.
2. castNetherPortal: 1 of 4 in the bench, 2 of 2 in the turns above (a skeleton called one away, and the second go did it).
3. Old against new on six seeds was not done. `old_way.js` was never measured to its end; the old number is that of the real runs.
4. Food: where no animal is seen on two walks it goes on without, and says so.

## Blazes and endermen on Normal (26 Dec 2026, r4/nether)

Normal difficulty, no keepInventory, full iron and a shield. Few tries each: directions, not rates.
**Everything with a number in this section up to "With the gate" is from before the gate on blows (`blows.js`, 49bf4a5): part of
the kills may have gone over the corners of the cell, so it is no proof of how fast or how safe a cell or a stand is.**
- `blaze_nest` (a crowd of ten at a spawner's platform, 510 s, 7 rods wanted). One blaze at a time in the open, the default
  before: 0 rods ("no blaze alone"). A closed cell that goes to them (`fromCell`, the default now): 4 rods for 6.5 health, and
  after fixes 7 rods in 349 s for 26 health, no death. A player's own cell program: 5 rods for 41 health, and out of blocks.
  With a real model in a whole Nether, another seed: 7 rods in 17 minutes, no death.
- The way to the spawner is where a hunt dies: two wither skeletons killed a bot at the first step of its tunnel in 13 s. So
  the way stops, closed, when one that walks is near, and that one is killed through a hole of one block: they cannot reach
  through it, the sword can.
- `BLAZE_WAY.spawner = 'chamber'` goes to its post the same covered way now. It was not measured since. The ways `lone`, `post`,
  `cage` and `fill` are out of the code: they gave 0 to 1 rod in 500 s.
- Endermen in the open with the sword (`loneEndermen`): 1 try, dead after 307 s with 66 health lost. A blow takes about 4 through
  full iron on Normal. Part of it (about 25) came with a walk that was called off and went on: `goToPosition` takes a goal taken away
  for "no path" and digs down. `bot.walk_care.broke_off` ends it for good.
- A hunt that takes the next enderman in sight, wherever it is, leaves its forest: with a real model it went 110 blocks and
  50 up, one pearl in seven minutes. Prey is taken within 48 blocks of where the hunt began and 16 up or down (`nearHome`).
- A stand needs ground they can walk over to it (`groundRound`), not a view: on a shelf it sees many and gets none.
- From a shelf, first version with these two rules: 8 pearls in 98 s, no health lost. The same version from a wide ledge: 4 pearls in
  510 s with 17 endermen killed, hurt only (20 to 8 in four seconds) when it left its stand. One good scene is not a rate.

## Meals for the Nether (27 Dec 2026, r4/start)

Counted from the status lines (one in 30 s) of twelve stays of real players in the Nether, the ones with rests of an
hour and more left out. Meals eaten in ten minutes: normal 1.9 (until it had none left), 2.0, 2.8, 3.2, 4.1, 4.0, easy 2.8, 2.5, 2.8, 2.5, 1.0, 0.9. Seven rods took 4 and 5 meals,
14 pearls 13 in one try on normal. That is 3.0 on average on normal, ten in 35 minutes, and two are kept for the way on: 12 before the way down, 15 when animals are near.
- getReadyForNether looks for 12 for up to three minutes, also out of the first hole and with the first iron in the pack.
- At the lit portal: through with one meal or more, and never up to the land for food, only to animals within 40 blocks on its level. With none up for food by day, for three minutes counted from the land on (until 12 while it is there), and back by itself.
- In the Nether with fewer than 12 before the rods, or 8 before the pearls: the searches and the blaze hunt stop once for a hoglin within 40 blocks or a crimson forest in sight, and the end of the blaze hunt names food first.
Not played yet: the way up from the lit portal and back, and the stop for hoglins. Unit tests only.

## Diamonds in sight, caves, water and the ore log (27 Dec 2026, r4/start), four switches in the profile

- "diamonds_in_sight" (true): any diamond ore that comes into sight within 48 blocks is gone to by a closed way, from every step, out of tunnels and shafts too, until there are three (`diamondAside`, start.js;
  `bot.aside` in closed.js and search.js). Their pickaxe at once; the portal is cast from lava all the same, unless enough obsidian was seen near by.
- "caves": "closed", "look" (as long as nothing was counted), "walk" or "old" (`caveWay`, closed.js). From y 0 up a shield and 16 health do for a cave. Below: look puts the head out of each cave that a tunnel meets, walk goes
  through it with shield and chestplate. Never by sculk, a spawner or in the deep dark. Two enemies, a creeper or less than 16 health: shut in, eaten, another way.
- "water_first" (true): with a bucket, known water near by comes before more iron, and known water counts to 320 blocks.
- "ore_log" (true): "seen: diamond ore ..." and "passed by: ... ore ..., N blocks at the nearest: reason". Also "a cave at ..., looked out into it / open to walk in / no look out".
- To count, one hash: all four as they are against "caves": "old" and the first and third false (the log on in both, or there is nothing to count); and "look" against "walk". search_sim.js caves against tunnel first, with {"worth": 25}, what a leg of tunnel takes; it knows no look. Not played yet.

## Obsidian for a second portal, out of the frame on the other side (27 Dec 2026, r4/start)

The pool beside the first portal is no place to count on: in a turn with four bots three had three diamonds or more, and none had lava enough left that it knew of.
The end of the portal that the game builds in the Nether has fourteen obsidian: counted in eight saved worlds, 14 in each, and ten or more of them (14, once 10) can be mined
from inside with nothing dangerous beside them. So beside the lit portal only the diamonds are got, and the first nether job takes ten blocks out of that frame (`frameFirst`,
stronghold_way.js): 9.4 s each with a diamond pickaxe. With them a portal can be built anywhere, so nobody is cut off (`wayOut`, nether job "portal").
- Right after coming through, not later: on the way back from the blazes it is some 150 blocks there and back again, longer than the digging itself.
- Diamonds are not looked for blindly: a tunnel from the portal showed three within 150 s in 11 of 32 tries on saved worlds (y -53), 16 of 32 at y -58.
- The first block puts the portal out, so a frame that was begun is gone on with however often it was cut off, as long as some of it stands, and nether job "portal" takes the
  rest before it builds. Without a diamond pickaxe, or from further off, it is said that there is no way home yet, and where the rest stands.
- To be played: run.js --kit frame, and once more with --broken (a mob in the room and the job stopped in the middle, three times), and with --dies (killed with the frame half taken, then in again by a new portal).
- The place for the new portal is outside the closed room the frame was taken from, so the walk to it leaves that room (`goToCell` with open, obsidian.js). It was refused as leaving the tunnel.

## Obsidian from the lava pool (27 Dec 2026, r4/start), only with "carry_obsidian" in the profile

A portal cast again from a pool, or a way home to the first one, costs the way to the stronghold more than 10 obsidian in the pack do.
- The first portal is cast and lit as before. If that is before minute 33 (looked at once, when it is lit), with a diamond ore seen within 48 blocks (honest sight) and lava for 10 near: up to 150 s for three
  diamonds, those that were seen first, then up to 150 s of mining. All of it is broken off at minute 37. In "Missing" it never stands, and "Next" names it as no must.
- On the way down to the lava two or three diamonds within 5 blocks of the way are taken with the iron pickaxe, whose last 30 uses now do for diamond and gold ore too.
- For the counting: "portal lit. ..." with the reason when it is left out, "pool found, N diamond ores known", "diamonds, S s", "second portal, S s for diamonds, S s for obsidian" in the log.
At most it costs 5 minutes and the way back to the portal. Not played yet.

## Pickaxes for the Nether (27 Dec 2026, r4/start)

Counted from the uses left that the player is told with every message. In the Nether two runs on normal wore 260 to 375 uses in ten minutes, ten
older stays from 140 to 790, most of them 250 to 350: two to three stone pickaxes. From empty hands to the portal it is 1100 to 2300 uses, 1500 as a rule.
- For 35 minutes some 1150 uses. getReadyForNether makes six stone pickaxes (beside a furnace it waits for, else at the lit portal) and keeps 8 sticks for four more.
  The wood before the way down has two logs more for it.
- `freshPickaxe` (digging.js) is for the hunts and searches: a new one with 40 uses or fewer left, out of sticks or wood, three stones and the table, also from a closed cell.
- A run that stood there with none had sticks and a table and no stone: the hunts had built it into their walls. The last 15 are to be kept.
Not played yet.
