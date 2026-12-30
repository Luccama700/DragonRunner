# Nether jobs

The two jobs of the Nether that cost the second live run (25 December 2026) most of its time, rebuilt as places that come
again, to measure how fast the `nether` command gets what it is for and what that costs in health. A try is a danger scene
(`scenes/run_scene.js` runs it): what lives in the place is summoned when the model is first asked, the job is the command,
and the scripted model gives it again whenever it ends. The try ends when the job has gained enough, or after its time.

| scene | the place | job | ends at |
| --- | --- | --- | --- |
| `blaze_spawner` | a fortress bridge 10 blocks over a lava lake, a corridor at one end, and on the bridge a blaze spawner on its dais, the dais wider than the bridge and open on the sides, fences on none to three of its edges. A live spawner as fortresses have them (every 10 to 40 s, up to six about, while a player is within 16), three blazes about it and two wither skeletons coming along the bridge | `nether job=blazes num=8 seconds=240` | 7 rods, or 300 s (the job is given 240) |
| `blaze_spawner_bare` | the same place from the same seed, with no shield: a control for what the shield does. Run only by its name or `control` | the same | the same |
| `blaze_spawner_long` | the same place from the same seed, for 500 s: room for a way that builds before it fights. Run only by its name or `long` | `nether job=blazes num=8 seconds=460` | 7 rods, or 500 s |
| `blaze_nest` | a spawner's platform as the game builds it (`_fortress_probe.js` prints one: five wide, three steps up from the bridge, wall and fence round three sides, solid brick under it to the ground), ten blazes crowded about it and two wither skeletons on the bridge, so that no blaze is ever alone. Tag `run4` | `nether job=blazes num=7 seconds=470` | 7 rods, or 510 s |
| `warped_slope` | a warped forest on a slope under a ledge on which the bot starts, three lava pools, five endermen together and eight alone. One that teleports out of the scene is set back in it, and the forest fills up again to ten. Tag `run4` | `nether job=endermen num=9 seconds=470` | 8 pearls, or 510 s |
| `warped_endermen` | a warped forest on hills of netherrack under warped nylium, hardly two steps of level ground together, twelve huge fungi and a lava pool, ten endermen wandering it | `nether job=endermen num=8 seconds=240` | 6 pearls, or 300 s (the job is given 240) |

The kit is what the live run had: iron armour, a shield in the off hand, a diamond sword, three stone pickaxes, 128
netherrack and 64 cobblestone, 12 cooked porkchops. Easy, midnight, sight as the run (`xray`). A seed turns the place and
moves the spawner, the dais's width and fences, the hills, the trees, the pool and the endermen. Nothing in it is a
coordinate of the live run's world. Blazes drop a rod and endermen a pearl about half the time, as in the game.

## Running

From the root of a worktree, on a server turn (see `../scenes/README.md`):

```
node tests/challenges/scenes/snapshot.js next mine=.
node tests/challenges/courses/run.js --suite speedrun/nether --server {server} --mind {mind} --bots 6 --solutions next,mine --tags nether_jobs --lineups 3 --repeats 1 --name nj1
node tests/challenges/courses/speedrun/nether/_report.js nj1 nj2
```

Always give `--tags` (`nether_jobs`, `run4`, a scene's name, or `control`). What decides is measured with `--difficulty normal`. Rods and pearls of the `run4` scenes are counted as they are picked up, so those put in a chest count too. Six bots, three tries of each of two solutions at once,
fit in the ten minutes of a turn. `_report.js` writes what was gained a minute (gained / seconds of the try), how often the
goal was reached, the health lost (the server's count of damage taken) and the deaths.
