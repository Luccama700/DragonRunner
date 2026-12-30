# DragonRunner 4.8.1: the version of the record run

This tag holds the code that Claude Opus 5.6 beat Minecraft with in 1:55:28, without dying, on 29 December 2026. It is the fastest AI run we know of, not an official world record.

DragonRunner is a fork of [Mindcraft](https://github.com/mindcraft-bots/mindcraft). The full README, with the conditions of the run, the features and a quick start, is on the `main` branch.

To run this version: `npm ci`, put your `ANTHROPIC_API_KEY` in `keys.json`, start a vanilla Minecraft Java 1.21.6 server (Easy, survival, `online-mode=false`) and run `node run.js 4.8.1`.

Mindcraft's own README is kept as [docs/MINDCRAFT.md](docs/MINDCRAFT.md). MIT, see [LICENSE](LICENSE).
