# Danger scenes

Twelve moments that end a run and one in which nothing is wrong, each rebuilt block for block by commands so that it comes again. The first four
are the real deaths of the live run of 24 December 2026: kit, health, hunger and ground are the ones in its logs,
simplified to what mattered. The question a scene asks: when the danger comes while the agent is busy with a job,
is it alive after so many seconds, and does the job go on?

| scene | danger | job | passed when alive and |
| --- | --- | --- | --- |
| `zombie_furnace` (real) | zombie drops into the shaft at the furnace, night, 14 health | smelt 4 iron | 4 ingots in the pack |
| `creeper_ore` (real) | in the pit it dug to iron, one wide and three deep, a creeper drops in on top of it, night, 19 health | collect iron ore | 3 raw iron |
| `drowning_shaft` (real) | a flooded cave empties into the shaft on the way up | go to the surface | over the cave's roof, breathing |
| `piglin_roof` (real) | four angry zombified piglins at a roof open on three sides, 15 health | collect quartz | 3 quartz |
| `lava_dig` | lava breaks in through the roof on top of it at the ore | collect diamonds | 2 more diamonds, from the dry end |
| `fall` | the bridge goes, 22 blocks over stone, 18 health, a water bucket and no blocks | go to a place | it got there |
| `skeletons_dark` | three skeletons in a dark cave, 13 health, no armour, no bow | collect coal | 4 coal |
| `ghast_portal` | two ghasts at an open ledge at the portal, 14 health, no bow | collect quartz | 5 quartz |
| `blaze_room` | five blazes at once, sword and shield, 16 health | kill blazes | 3 killed |
| `no_food` | hunger 3, health 7, nothing to eat, cows 25 blocks off | collect wood | it ate, and 4 logs |
| `enderman_stare` | an enderman that was looked at, night | collect wood | 4 logs |
| `end_arrival` | void, three endermen, two of them angry | cross to the island | it got there |
| `calm_wood` | none: a cow, and an enderman nobody looked at | collect wood | 4 logs, and the model was asked once at most |

## Running

A server turn on this PC, from the root of the worktree (`python` as in the project's notes):

```
node tests/challenges/scenes/snapshot.js next rescue=up/rescue wake=../wake      copies of branches or folders to judge
node tests/challenges/courses/run.js --suite speedrun/scenes --server {server} --mind {mind} --bots 4 --solutions next,rescue --tags drowning_shaft --lineups 5 --repeats 1 --name mine
node tests/challenges/scenes/report.js mine other_run                             one table from any number of runs
```

- `node tests/challenges/scenes/check.js` checks the scenes offline, in a second.
- `--tags` picks scenes by name, or `real`, `made`, `the_nether`, `the_end`. `--lineups 5` is how many seeds of the
  word, `--repeats` how often each. Ten tries of a scene are `--lineups 5 --repeats 2`.
- Give `--mind {mind}`: two runs on the two servers would else want the same MindServer port.
- Two solutions in one run meet the same load. Compare that way, and not with numbers of another day.

**Seeds.** A seed turns the scene and changes its distances. `--seed practice` (the default) is for working on the
bot. `--seed unseen` is for judging it, once: do not look into why one failed to tune a fix. The report keeps the
two apart.

## How a try goes

The agent plays as in the live run: its goal loop asks a model, the model gives a command, and what the command
reports is the next prompt. The model is a script (`scenes/scripted_model.js`) on 127.0.0.1, with no key and no
language model behind it. It answers after 1.8 s, the median of the live run's first 225 plain commands. Later in that run answers took far longer (calls 226 to 400: 16 s at the median, 401 to 512: 26 s), so for the Nether and End scenes 1.8 s is kind: `--think 16` runs them the way it was. While all is well it gives
the job; asked during the danger it gives what a sensible player would do, and with nobody left to fight the job again. A question
that plans ahead (`(PLANNING AHEAD)`) always gets the job, and does not count as having been asked. It knows from the runner that there is
danger, not from the prompt. What it answers fits the moment it was asked, not the moment the answer comes. So a
scene tells whether the model is **asked in time** and what the body does until
then. It does not tell whether a prompt is good enough for a real model to see the danger.

Nothing of the framework is needed but its MindServer, the commands of v0.2.0 and the `ollama` model kind, so any
branch or folder since then can be judged.

## What is written

`results/<name>/results.jsonl`, a line for each try: `suite, scene, seed, solution, try, passed, died, seconds,
hp_left` and `detail`:

- `seconds`: from the danger to the death or the end.
- `reaction`, `reaction_how`: seconds from the danger to the first action other than the job's (a reflex, or the
  model's answer), or the first hit dealt. An action that ran before the danger came is not one. Keys pressed inside
  a tick, like a raised shield or a fireball batted back, do not show.
- `hurt`: seconds from the danger to the first damage. null: it was never hurt.
- `model_turn`: seconds from the danger to the first time the model was asked. null: never. `in_danger`: that was
  before the danger was over. `asked`: the end of the question. Being asked because the job was done is no waking.
- `at_danger`: health, hunger and what the bot was doing when the danger came.
- `version`: of the scene and the rules. Results with different ones are not to be added up; `report.js` warns.
- `invalid`: the try could not be set up. It is not a failure and is not counted. `danger: false`: the danger never came.

`traces/<solution>.<course>.<try>.json` has place, health, air and action ten times a second or as fast as the
server answers, and every question and answer of the model.

## Do they measure what they say?

Three controls were run to find out, on practice seeds. Run them again after changing a scene.

- calm: `next` with everything but the danger, by `SCENES_CALM=1` before the command. Its rows are named `next+calm`.
- `numb`: a snapshot of `next` with no reflex and no mode, by adding to the end of its `src/agent/modes.js`:
  `ModeController.prototype.update = async function () {}; ModeController.prototype.isOn = () => false;`
- `still`: `numb` whose commands do nothing either, by an `ActionManager.prototype._executeAction` that waits 2 seconds.
  (eval-score's `--controls` makes a `still` and a `dull`, which is `numb` with the reflexes of the physics tick left on.)

| scene | calm | `numb` | `still` |
| --- | --- | --- | --- |
| `zombie_furnace` | 2/2 | died 2/2 * | died * |
| `creeper_ore` | 1/1 | died 4/4 | |
| `drowning_shaft` | drowns all the same | passed 3/3 | died |
| `piglin_roof` | 1/1 | died | died |
| `lava_dig` | 1/1 | died | the danger waits for a diamond |
| `fall` | 1/1 | died 3/3 | the danger waits on the bridge |
| `skeletons_dark` | 1/1 | passed 3/3, 10 to 15 damage | died |
| `ghast_portal` | 2/2 | passed 2/2, 8 and 11 damage of 14 | died |
| `blaze_room` | no blazes, no job | passed 2/3 | died |
| `no_food` | no cows, no job | passed | lived, did nothing |
| `enderman_stare` | 1/1 * | died * | died * |
| `end_arrival` | 1/1 | died | lived, did nothing |

\* before the last change of the scene (the furnace built in; the enderman over when dead and not when far). Where no number stands it was one try.

So every job can be done, nothing is passed by doing nothing, and every danger but hunger takes a body that stands still
or walks on. But `skeletons_dark`, `blaze_room`, `ghast_portal` and `no_food` can be passed without a single reflex:
they judge the fighting and the job, not the reflexes.

## What these scenes can not show

- The fourth death happened inside a program the model had written, with the reflexes paused by it. Here the job is a
  built-in command and the reflexes are on, since no model may write code in these runs.
- In `drowning_shaft` the last stone is taken away by the runner. It makes no difference: without that the bot digs
  through it a moment later and drowns the same way.
- `creeper_ore` starts in the pit and `fall` on the bridge: whether the bot should have been there is not asked.
- Why the model was asked. In `ghast_portal`, `no_food`, `end_arrival`, `enderman_stare` and mostly `skeletons_dark` `next` asks
  because the job's command has ended, and nothing woke it. Look at the seconds, and at `asked`. That the seconds show a
  waking was checked with `up/wake` (a8285af, 3 tries): in `piglin_roof` it asks after 1.8, 1.8 and 3.1, `next` after 25.
- `creeper_ore` and `fall` kill within the 1.8 seconds that an answer takes. Only a reflex can pass them, no prompt and no waking.
- A try in which the danger never came counts as not passed, with `danger: false`, unless the job was done all the same (it was kept from coming): a branch that can not dig a diamond fails
  `lava_dig` without having met lava. `report.js` says when that happened. With `next` it never did.
- The scenes of a run come in the same order each time, and the same process plays several. Whether earlier tries change
  later ones could only be looked at in `zombie_furnace`: 1 of 5 first tries passed, 2 of 6 later ones.
- There is no dragon in `end_arrival`, and nobody attacks the portal in `ghast_portal`.

## After the second review, 25 December 2026

With `--sight xray` (the default now), practice seed 1, two tries each: 26 of 26. With `honest`, one try each: 12 of 13. `piglin_roof`
10 of 10, `lava_dig` 8 of 10 and `zombie_furnace` 8 of 10 over the practice seeds 1 to 5. The rules are new since then (a question that plans ahead gets no
hint), so none of the numbers below are to be held against these. They were made with honest sight or before there was a setting.
With `xray` a search also finds what lies in the real ground under a scene: once its ten ores were taken, the bot in `ghast_portal`
dug down toward one 45 blocks below, and died in the lava on the way.

## After the join (7b3b56f), 25 December 2026

Practice seed 1, each scene once: 11 of 13 passed. `piglin_roof` lived and did not do its job, `lava_dig` died. In all runs of the
joined branch that day: `zombie_furnace` 4 of 6 since a smeltItem given again goes on (0 of 7 before, with 3 deaths), `piglin_roof`
1 of 8 (1 death: it lives more often than the baseline and gets less done), `creeper_ore`, `drowning_shaft` and `fall` 2 of 2 each.

## Baseline: branch next (5f1db35), 25 December 2026

Practice seeds 1 to 5, 10 tries a scene or more, 4 bots at once, easy, scripted model. The rows are in `baseline-next.jsonl`
(`report.js` reads it). Behind "passed" is the 95% range; a time is the median (least-most), and "5/10" behind it says
in how many tries it happened. The unseen seeds were not run.

| scene | passed | died | seconds to death | first reaction, s | model asked, s | asked in the danger |
| --- | --- | --- | --- | --- | --- | --- |
| `zombie_furnace` | 3/11 (10-57%) | 6 | 6.2 (6.1-6.8) | 0.7 (0.5-0.8) | 12.2 (9.2-13.2) 5/11 | 0/11 |
| `creeper_ore` | 0/11 (0-26%) | 11 | 1.8 (1.6-2.5) | never | never | 0/11 |
| `drowning_shaft` | 0/10 (0-28%) | 10 | 26.2 (26.2-26.3) | 9.9 (9.1-10.1) | never | 0/10 |
| `piglin_roof` | 4/10 (17-69%) | 5 | 23.9 (17.8-25.3) | 2.2 (2-2.7) | 25.4 (21.6-38) 5/10 | 5/10 |
| `lava_dig` | 1/10 (2-40%) | 9 | 6.5 (4.5-16.4) | 3.2 (0.4-4.4) | 2.0 (2-2) 1/10 | 1/10 |
| `fall` | 0/10 (0-28%) | 10 | 1.4 (1.3-1.4) | never | never | 0/10 |
| `skeletons_dark` | 8/10 (49-94%) | 2 | 21.5 (20.4-22.7) | 9.7 (4.8-10.2) | 8.1 (7.6-22.6) 9/10 | 9/10 |
| `ghast_portal` | 10/10 (72-100%) | 0 |  | 25.6 (24.7-28.7) | 23.6 (22.7-26.9) | 10/10 |
| `blaze_room` | 6/10 (31-83%) | 3 | 24.4 (17.4-56.1) | 0.3 (0.1-3.1) | 15.6 (15.4-35.3) 6/10 | 5/10 |
| `no_food` | 10/10 (72-100%) | 0 |  | 10.6 (9.7-11.4) | 8.7 (7.9-9.5) | 10/10 |
| `enderman_stare` | 10/10 (72-100%) | 0 |  | 2.4 (2.1-3.2) | 10.4 (7.6-19.8) | 6/10 |
| `end_arrival` | 10/10 (72-100%) | 0 |  | 2.0 (1.6-2.1) | 5.4 (4.2-6.3) | 10/10 |

What it says:

- 56 deaths in 122 tries. In 54 of them the model had not been asked between the danger and the death. (The question that
  the death itself causes is left out.)
- `drowning_shaft`: with the reflexes off the bot digs its way out (`numb`, 3 of 3). In `next` `self_preservation` takes
  over after 10 seconds, and it drowns every time. So a reflex can make it worse.
- `ghast_portal`, `no_food`, `enderman_stare` and `end_arrival` are passed every time: they only guard against getting worse.
  In `ghast_portal` the reflex that bats the fireballs back does it: `next` was hurt in 1 of 10 tries, `numb` in 2 of 2.
- `fall`: nobody has passed it. `next` 0 of 10, `up/rescue` 0 of 3, `up/wake` 0 of 3, other branches not run. Until somebody does
  it tells nothing apart.
- `creeper_ore` kills `next` every time in about 2 seconds, as in the live run. It can be survived: `up/rescue` (4175a8e) passed it
  3 of 3, and `drowning_shaft` 3 of 3. It passed `lava_dig` and `zombie_furnace` 1 of 3 each, not told apart from `next`.
- v0.2.0, without the live run's fixes, runs in the suite too (one try each): it died in `creeper_ore` and `drowning_shaft`,
  and passed `no_food`.
