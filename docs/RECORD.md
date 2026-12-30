# DragonRunner: the record run, and what speaks against it

Claude Opus 5.6, medium effort, version 4.8.1 (tag `v4.8.1`), 29 December 2026. Dragon dead at 1:55:28 from the join. Out through the exit portal at 1:56:33. No deaths.

The times below come from the server's log and from our own logs of the run. The video shows the same run.

| Step | From the join | Source |
|---|---|---|
| Join | 0:00:00 | server log, "joined the game" (1 join, 1 leave) |
| Nether | 0:34:50 | position track; advancement We Need to Go Deeper |
| Fortress found | 0:36:10 | bot log; advancement A Terrible Fortress |
| 7 rods | about 0:49:41 | status samples, every 30 s |
| 14 pearls | about 1:12:11 | status samples, every 30 s |
| End portal open | 1:41:39 | bot log; advancement Eye Spy |
| In the End | 1:48:12 | position track; advancement The End? |
| Dragon dead | 1:55:28 | server log, advancement Free the End |
| Out of the End | 1:56:33 | position track |

Some times differ by a few seconds from the timestamps of the video, which were read off the picture.

## What we checked

- **Deaths:** no death message for the bot in the server log.
- **Easy:** at the start and at the end of the run. No difficulty change in the log.
- **keepInventory:** off at the start and at the end.
- **Commands:** one in the server log, `/skin clear` on join, which is cosmetic. No teleport, give, gamemode, op or effect.
- **Clock:** the largest gap in the position track is 3.1 s. No "Can't keep up" line. TPS was 20 throughout.
- **Model:** 99 calls, all Claude Opus 5.6 at medium effort.
- **Outside knowledge:** the seed is in no prompt, profile, settings file or call. They hold no coordinates. The first call carries one message and no notes or memory. The stronghold came from the bot's own eye throws.

## What speaks against us, or needs saying

- **The world was chosen.** It is the world of Voxelborne's run, known to be winnable. We measured it beforehand. Those measurements were never given to the bot.
- **Earlier tries.** This was the fifth try started in this world that night (source: our run log, the saved runs and their server logs). Four came before it, in two lanes side by side: three with Claude Fable 5.2 (one died at minute 23, one was stopped at minute 25, one was still playing and later died in the End) and one with Opus (died at minute 70). For Opus it was the second try. Every try started with empty memory. But version 4.8.1 was written after a death in this world: it keeps off cobwebs and off spawners that are not for blazes. The fix holds for every world.
- **Easy, not Normal.** Voxelborne's runs were on Easy too, by their repo.
- **Game versions differ:** ours 1.21.6, theirs 1.21.11.
- **The exit portal.** `!enterEndPortal` twice said there was no open exit portal after the dragon's death. Code the model wrote itself then walked in.
- **The clock** starts at the join, not at the making of the world, about 20 s earlier. Voxelborne's repo does not say where its 2:42:58 starts and stops. We are under it at both of our times.
- **Console commands** are not written to the server log. Our harness sent only reads to the console after the join (position, health, dragon health, crystals), and the end state of the world agrees. The server log alone cannot prove it.
- **Spectators.** Two spectator accounts followed the bot to film it. They keep the same chunks loaded as the bot does, and gave it nothing.
- **Movement is not blind.** The path search and the tunnel code know of blocks the bot has not seen. Only block searches and lists are limited to what it saw.
- **One run.** 4.8.1 also won in a second world (2:18:36, no deaths, a practice run). Most tries in any world die.
