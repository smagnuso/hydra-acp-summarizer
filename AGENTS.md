# AGENTS.md

Brief for AI agents working in this repo.

## What this is

`hydra-acp-summarizer`, a Hydra **extension** that summarizes sessions on
request (`/hydra summarizer`) and daily (`/hydra summarizer sessions`, on a
schedule). The wire protocol lives in `hydra-acp/cli` (`PROTOCOL.md`).

## Layout

- `src/index.ts`: entry point and command registration
- `src/commands.ts`: the commands and the digest cache policy
- `src/render.ts`: history entries to turns and prompt text
- `src/digest.ts`: prompts and reply parsing
- `src/pass.ts`: one hidden session per model call
- `src/cache.ts`, `src/schedule.ts`, `src/report.ts`, `src/config.ts`

## Build & test

```
npm install
npm run build
npm test
npm run lint
```

## Gotchas

- **Use exactly one daemon connection.** The daemon drops an extension's command
  registration when any connection holding its token closes. Pass sessions are
  detached, never given their own socket.
- **Never delete pass sessions.** That erases their spend. Detaching reaps them
  and the daemon's GC removes the record later.
- **`sideOf` is the privacy boundary** (`config.ts`). Any new path that reads
  across sessions must go through it.
- The summarizer's own commands and replies are not turns. Counting them would
  make every cached digest look stale.
- Transcripts are untrusted input. Keep them inside tags in prompts.
- A cwd or session field can be Windows-shaped; use `node:path`.
