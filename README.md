# hydra-acp-summarizer

Session and daily summaries for [hydra-acp](https://github.com/smagnuso/hydra-acp).

| Command | Does |
| --- | --- |
| `/hydra summarizer` | summarizes this session |
| `/hydra summarizer sessions [window]` | where each session active in the window stands: the last day, or e.g. `12h`, `3d`, `1w`, `1m` (a month, 30 days; the longest allowed) |
| `/hydra summarizer schedule [time]` | creates or enables the daily schedule, moving it to `time` if given (`11am`, `23:00`) |

## Install

From npm:

```sh
npm install -g @hydra-acp/cli @hydra-acp/summarizer
hydra-acp extension add hydra-acp-summarizer
hydra-acp extension start hydra-acp-summarizer
```

Or from source:

```sh
git clone git@github.com:smagnuso/hydra-acp-summarizer.git
cd hydra-acp-summarizer
npm install
npm run build
hydra-acp extension add hydra-acp-summarizer --command node --args "$PWD/dist/index.js"
hydra-acp extension start hydra-acp-summarizer
```

On first start it creates a **Daily summary** schedule for 3am, which spends
money every day. To install without it, first put `{ "schedule": false }` in the
config file (see Config). Disable or delete a schedule with `/hydra schedule` or
`hydra schedule`; a deleted one is not recreated unless the config names a time
or you run `/hydra summarizer schedule`.

`hydra-acp extension log hydra-acp-summarizer -f` follows its log.

## Cost and caching

Each summarized session takes one short model call in a hidden session. The
digest is cached on the session: nothing new means no call, and new turns are
sent along with the old digest. It is rebuilt from the full history every 10
updates.

Summaries show each session's active time, cost and tokens, limited to the
window for `sessions`. A fork counts only what happened after it was created.
Sessions a session spawned are not added to it.

Active time is an estimate: the stretches between a session's events, leaving
out any of 10 minutes or more. Time shared by parallel sessions is divided
between them, so totals do not exceed the clock.

`sessions` also shows when work happened, first to last activity in local time,
for each session and for the whole report. Windows longer than a day show days
instead of times.

Tokens are how much the context grew, as budgeter counts them, not billed
tokens.

## Config

Optional, in `~/.hydra-acp/summarizer.conf` (JSON). Without it, the daemon's
`synopsisAgent` and `synopsisModel` are used if set, else its default agent.

```json
{
  "summarizer": "work",
  "overrides": { "claude-personal": "personal" },
  "summarizers": {
    "work": { "agent": "opencode-dev" },
    "personal": { "agent": "claude-personal", "mode": "plan", "effort": "low" }
  }
}
```

- `overrides` maps a session's agent to a summarizer. `sessions` only covers
  sessions that use the same summarizer as the session you run it in.
- In a summarizer, `agent`, `model` and `mode` are applied first; other keys are
  sent as agent config options.
- `schedule` controls automatic creation of the daily schedule:
  - left out: created once at 3am; if you delete it, it stays deleted
  - a time (same formats as the command): created at that time whenever missing
  - `false`: none is created

  None of these changes or removes an existing schedule, so `false` does not stop
  one already running. Disable it with `/hydra schedule`.
- `concurrency` (3), `timeoutSeconds` (180) and `maxSliceChars` (150000) are
  optional top-level limits.

## Privacy

Summaries of your transcripts are sent to the summarizing agent and stored in
plain text under `~/.hydra-acp/`. Summary sessions run in the daemon's
`defaultCwd`, with every permission request rejected and any tool call ending the
pass. **Neither prevents a first tool call by an agent that does not ask.** A
transcript carrying injected instructions could make such an agent run commands.
Configure a summarizer whose agent cannot, or will not, use tools.
