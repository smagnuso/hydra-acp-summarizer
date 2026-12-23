import { strict as assert } from "node:assert";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { MAX_UPDATES } from "../src/cache.js";
import { runCommand, type Deps } from "../src/commands.js";
import { parseSummarizerConfig, type SummarizerConfig } from "../src/config.js";
import type { HistoryEntry, SessionRow } from "../src/daemon.js";
import { History } from "./helpers.js";

const NOW = 100 * 24 * 60 * 60 * 1000;
const RECENT = NOW - 1000;

function fake(
  sessions: Record<string, { agentId?: string; history: History; forkedAt?: number }>,
  config?: SummarizerConfig,
  before?: Record<string, unknown>,
) {
  const cache = new Map<string, unknown>();
  const prompts: string[] = [];
  const detached: string[] = [];
  const age = new Map<string, number>();
  const listeners = new Set<(params: unknown) => void>();
  let passes = 0;
  const row = (id: string): SessionRow => ({
    sessionId: id,
    agentId: sessions[id]?.agentId ?? "work-agent",
    cwd: "/work/repo",
    title: id,
    updatedAt: new Date(age.get(id) ?? RECENT).toISOString(),
    ...(sessions[id]?.forkedAt !== undefined
      ? { forkedFromSessionId: "parent", createdAt: new Date(sessions[id].forkedAt).toISOString() }
      : {}),
  });
  const deps: Deps = {
    now: () => NOW,
    statePath: `${tmpdir()}/unused-summarizer-state.json`,
    loadConfig: () => config ?? parseSummarizerConfig(undefined),
    daemon: {
      sessions: async () => Object.keys(sessions).map(row),
      session: async (id: string) => row(id),
      history: async (id: string): Promise<HistoryEntry[]> => sessions[id]!.history.entries,
      attention: async () => [],
      config: async () => ({ defaultAgent: "work-agent", defaultCwd: tmpdir() }),
      createSchedule: async () => ({ id: "n", prompt: "" }),
      updateSchedule: async () => ({ id: "s", prompt: "" }),
      schedules: async () => [{ id: "s", prompt: "/hydra summarizer sessions", sessions: [{ sessionId: "log" }] }],
    },
    rpc: {
      request: async <R>(method: string, params?: unknown): Promise<R> => {
        const p = params as { sessionId: string; value?: unknown; prompt?: Array<{ text: string }> };
        if (method === "hydra-acp/session/extension_state/get") {
          return { value: cache.get(p.sessionId) ?? null } as R;
        }
        if (method === "hydra-acp/session/extension_state/set") {
          cache.set(p.sessionId, p.value);
        }
        if (method === "session/new") {
          return { sessionId: `pass${++passes}` } as R;
        }
        if (method === "session/detach") {
          detached.push(p.sessionId);
        }
        if (method === "session/prompt") {
          prompts.push(p.prompt![0]!.text);
          const text = JSON.stringify({ goal: "g", progress: `v${prompts.length}`, outcome: "done" });
          for (const listener of listeners) {
            if (before) {
              listener({ sessionId: p.sessionId, update: before });
            }
            listener({ sessionId: p.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { text } } });
          }
          return { stopReason: "end_turn" } as R;
        }
        return {} as R;
      },
      notify: () => {},
      onNotification: (_method, handler) => {
        listeners.add(handler);
        return () => listeners.delete(handler);
      },
    },
  };
  const run = (id: string, verb = "", args = "") =>
    runCommand(deps, id, verb, args, new AbortController().signal);
  return { run, prompts, detached, cache, age };
}

const turn = (text: string) => new History().prompt(text, RECENT).say("ok", RECENT).done(RECENT);

test("an unchanged session is not summarized twice", async () => {
  const history = turn("first task");
  const f = fake({ a: { history } });
  assert.match(await f.run("a"), /v1/);
  history.prompt("/hydra summarizer", RECENT).say("reply", RECENT, true).done(RECENT);
  assert.match(await f.run("a"), /v1/);
  assert.equal(f.prompts.length, 1);
  assert.deepEqual(f.detached, ["pass1"]);
});

test("new turns update the previous digest with only what is new", async () => {
  const history = turn("first task");
  const f = fake({ a: { history } });
  await f.run("a");
  history.prompt("second task", RECENT).say("done too", RECENT).done(RECENT);
  assert.match(await f.run("a"), /v2/);
  assert.match(f.prompts[1]!, /<previous_digest>\n.*"v1"/);
  assert.match(f.prompts[1]!, /second task/);
  assert.ok(!f.prompts[1]!.includes("first task"));
});

test("a digest is rebuilt from full history after enough updates", async () => {
  const history = turn("first task");
  const f = fake({ a: { history } });
  await f.run("a");
  for (let i = 0; i <= MAX_UPDATES; i++) {
    history.prompt(`task ${i}`, RECENT).done(RECENT);
    await f.run("a");
  }
  const last = f.prompts.at(-1)!;
  assert.ok(!last.includes("<previous_digest>"));
  assert.match(last, /first task/);
});

test("a rewind discards the cached digest", async () => {
  const history = turn("first task");
  const f = fake({ a: { history } });
  await f.run("a");
  history.entries.length = 0;
  history.prompt("another direction", RECENT).done(RECENT);
  await f.run("a");
  assert.ok(!f.prompts[1]!.includes("<previous_digest>"));
});

test("each listed session links to itself", async () => {
  const f = fake({ hydra_session_abc: { history: turn("work") } });
  assert.match(await f.run("hydra_session_abc", "sessions"), /- \[abc\]\(hydra:\/\/sessions\/hydra_session_abc\) /);
});

test("sessions takes a window", async () => {
  const old = NOW - 2 * 24 * 60 * 60 * 1000;
  const history = new History().prompt("older work", old).done(old);
  const f = fake({ a: { history } });
  f.age.set("a", old + 10);
  assert.equal(await f.run("a", "sessions"), "Daily summary: nothing in the last 24h.");
  assert.match(await f.run("a", "sessions", "3d"), /^Session summary, last 3d \(1 session, <1m, \w{3}\)/);
  assert.match(await f.run("a", "sessions", "soon"), /^Usage/);
});

test("sessions skips log sessions, idle sessions and federated sessions", async () => {
  const f = fake({
    a: { history: turn("active work") },
    log: { history: turn("log chatter") },
    "peer:b": { history: turn("remote work") },
    c: { history: new History().prompt("old work", 1000).done(1000) },
  });
  const out = await f.run("a", "sessions");
  assert.match(out, /^Daily summary, last 24h \(1 session, <1m, [\d:]+[ap]m\)/);
  assert.match(out, /\): v1/);
  assert.equal(f.prompts.length, 1);
});

test("sessions never crosses sides", async () => {
  const config = parseSummarizerConfig(
    JSON.stringify({
      summarizer: "work",
      overrides: { "claude-personal": "personal" },
      summarizers: { work: { agent: "w" }, personal: { agent: "p" } },
    }),
  );
  const sessions = {
    a: { history: turn("work thing") },
    b: { agentId: "claude-personal", history: turn("personal thing") },
  };
  const work = fake(sessions, config);
  await work.run("a", "sessions");
  assert.ok(work.prompts.join().includes("work thing"));
  assert.ok(!work.prompts.join().includes("personal thing"));
  const personal = fake(sessions, config);
  await personal.run("b", "sessions");
  assert.ok(!personal.prompts.join().includes("work thing"));
});

test("a pass that reaches for a tool is cancelled and discarded", async () => {
  const f = fake({ a: { history: turn("first task") } }, undefined, { sessionUpdate: "tool_call" });
  assert.match(await f.run("a"), /tried to use a tool/);
  assert.equal(f.cache.size, 0);
  assert.deepEqual(f.detached, ["pass1"]);
});

test("an empty day makes no model call", async () => {
  const f = fake({ a: { history: new History() } });
  assert.equal(await f.run("a", "sessions"), "Daily summary: nothing in the last 24h.");
  assert.equal(f.prompts.length, 0);
});

test("the bare command in a log session rolls up past dailies", async () => {
  const history = new History()
    .prompt("/hydra summarizer sessions", RECENT)
    .say("Daily summary, last 24h (1 session) MARKER", RECENT, true)
    .done(RECENT);
  const f = fake({ log: { history } });
  await f.run("log");
  assert.match(f.prompts[0]!, /<summaries>\n.*MARKER/);
});

test("a fork does not count the history copied from its parent", async () => {
  const usage = (used: number, amount: number) => ({ sessionUpdate: "usage_update", used, cost: { amount } });
  const history = new History().prompt("parent work", RECENT - 500).add(usage(9000, 8), RECENT - 500);
  const forked = RECENT - 100;
  history.prompt("fork work", forked).add(usage(1000, 1), forked).add(usage(3000, 2), forked).done(forked);
  const f = fake({ a: { history, forkedAt: forked } });
  assert.match(await f.run("a", "sessions"), /\(1 session, <1m, [\d:]+[ap]m, \$2\.00, 2k tokens\)/);
});

test("summaries report spend, with the part since the last one", async () => {
  const usage = (used: number, amount: number) => ({ sessionUpdate: "usage_update", used, cost: { amount } });
  const history = turn("first task").add(usage(1000, 1), RECENT).add(usage(3000, 2), RECENT);
  const f = fake({ a: { history } });
  assert.match(await f.run("a"), /\*\*Spend:\*\* <1m, \$2\.00, 2k tokens$/);
  history.prompt("more", RECENT).add(usage(7000, 5), RECENT).done(RECENT);
  assert.match(await f.run("a"), /<1m, \$5\.00, 6k tokens \(since last summary: <1m, \$3\.00, 4k tokens\)/);
  assert.match(await f.run("a", "sessions"), /\(1 session, <1m, [\d:]+[ap]m, \$5\.00, 6k tokens\)/);
});
