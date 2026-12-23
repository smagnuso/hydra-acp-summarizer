import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import { activeSpans } from "./activity.js";
import { MAX_UPDATES, readCache, stillValid, writeCache } from "./cache.js";
import {
  sideOf,
  specFor,
  type DaemonConfig,
  type SummarizerConfig,
} from "./config.js";
import type { Daemon, HistoryEntry, SessionRow } from "./daemon.js";
import { digestPrompt, parseDigest, rollupPrompt, updatePrompt, type Digest } from "./digest.js";
import { runPass, type PassRpc } from "./pass.js";
import {
  capped,
  dailyReplies,
  realTurns,
  renderSession,
  renderTurn,
  isSessionsCommand,
  type Turn,
} from "./render.js";
import { formatSession, formatSessions, type Entry } from "./report.js";
import { scheduleDaily } from "./schedule.js";
import { spendOf } from "./spend.js";
import { readWindow, type Window } from "./time.js";
import { logger } from "./util/log.js";

const log = logger("commands");

export interface Deps {
  daemon: Pick<
    Daemon,
    | "sessions"
    | "session"
    | "history"
    | "attention"
    | "config"
    | "schedules"
    | "createSchedule"
    | "updateSchedule"
  >;
  statePath: string;
  rpc: PassRpc;
  loadConfig: () => SummarizerConfig;
  now: () => number;
}

interface Context {
  config: SummarizerConfig;
  daemonConfig: DaemonConfig;
  signal: AbortSignal;
}

function expandHome(dir: string): string {
  const expanded = dir.replace(/^(~|\$HOME)(?=$|[\\/])/, () => homedir());
  return expanded === "" ? homedir() : expanded;
}

async function pass(deps: Deps, ctx: Context, side: string, prompt: string): Promise<string> {
  const cwd = expandHome(ctx.daemonConfig.defaultCwd);
  mkdirSync(cwd, { recursive: true });
  return runPass(deps.rpc, {
    spec: specFor(ctx.config, side, ctx.daemonConfig),
    cwd,
    prompt,
    timeoutMs: ctx.config.timeoutSeconds * 1000,
    signal: ctx.signal,
  });
}

// The cached digest, brought up to the last turn.
async function digestFor(
  deps: Deps,
  ctx: Context,
  row: SessionRow,
  title: string,
  entries: HistoryEntry[],
  turns: Turn[],
): Promise<Digest> {
  const side = sideOf(ctx.config, row.agentId);
  const max = ctx.config.maxSliceChars;
  const last = turns.reduce((a, b) => (b.seq > a.seq ? b : a));
  let cached = await readCache(deps.rpc, row.sessionId);
  if (cached && !stillValid(cached, side, entries)) {
    cached = undefined;
  }
  if (cached && cached.throughSeq >= last.seq) {
    return cached.digest;
  }
  const update = cached && cached.updates < MAX_UPDATES ? cached : undefined;
  let prompt: string;
  if (update) {
    const fresh = realTurns(entries.filter((e) => (e.seq ?? 0) > update.throughSeq));
    prompt = updatePrompt(title, update.digest, capped("", fresh.map(renderTurn), max));
  } else {
    prompt = digestPrompt(title, renderSession(turns, max));
  }
  const digest = parseDigest(await pass(deps, ctx, side, prompt));
  await writeCache(deps.rpc, row.sessionId, {
    digest,
    throughSeq: last.seq,
    throughAt: last.at,
    side,
    updates: update ? update.updates + 1 : 0,
  }).catch((err: Error) => log.warn(`could not cache ${row.sessionId}: ${err.message}`));
  return digest;
}

// Undefined when the session has nothing to report.
async function summarize(
  deps: Deps,
  ctx: Context,
  row: SessionRow,
  sinceMs?: number,
): Promise<Entry | undefined> {
  const entry: Entry = {
    sessionId: row.sessionId,
    title: row.title?.trim() || basename(row.cwd) || row.sessionId,
    dir: row.workspace?.sourceCwd ?? row.cwd,
    awaitingInput: row.awaitingInput === true,
    flags: [],
  };
  try {
    const entries = await deps.daemon.history(row.sessionId);
    const turns = realTurns(entries);
    // A fork starts with a copy of its parent's history, already counted there.
    const forkedAt = row.forkedFromSessionId && row.createdAt ? Date.parse(row.createdAt) : 0;
    const from = Math.max(forkedAt, sinceMs ?? 0);
    if (turns.length === 0 || (sinceMs !== undefined && !turns.some((t) => t.at >= from))) {
      return undefined;
    }
    const own = entries.filter((e) => e.recordedAt >= forkedAt);
    entry.spend = spendOf(own, (e) => e.recordedAt >= from);
    entry.spans = activeSpans(own, from);
    if (sinceMs === undefined) {
      const cached = await readCache(deps.rpc, row.sessionId);
      if (cached && stillValid(cached, sideOf(ctx.config, row.agentId), entries)) {
        if (turns.some((t) => t.seq > cached.throughSeq)) {
          // Usage reports can trail a turn, so count from the next prompt.
          const next = entries.find(
            (e) =>
              (e.seq ?? 0) > cached.throughSeq &&
              e.params?.update?.sessionUpdate === "prompt_received",
          );
          const first = next?.seq ?? cached.throughSeq + 1;
          entry.sinceLast = spendOf(own, (e) => (e.seq ?? 0) >= first);
          entry.spansSinceLast = activeSpans(own.filter((e) => (e.seq ?? 0) >= first));
        }
      }
    }
    entry.flags = (await deps.daemon.attention(row.sessionId)).map((f) => f.reason);
    entry.digest = await digestFor(deps, ctx, row, entry.title, entries, turns);
  } catch (err) {
    ctx.signal.throwIfAborted();
    entry.error = (err as Error).message;
  }
  return entry;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export async function logSessionIds(daemon: Deps["daemon"]): Promise<Set<string>> {
  const schedules = await daemon.schedules();
  return new Set(
    schedules
      .filter((s) => isSessionsCommand(s.prompt))
      .flatMap((s) => (s.sessions ?? []).map((x) => x.sessionId)),
  );
}

async function sessions(
  deps: Deps,
  ctx: Context,
  caller: SessionRow,
  window: Window,
): Promise<string> {
  const sinceMs = deps.now() - window.ms;
  const logs = await logSessionIds(deps.daemon);
  const side = sideOf(ctx.config, caller.agentId);
  // Federated ids are "peer:id".
  const rows = (await deps.daemon.sessions()).filter(
    (row) =>
      !row.sessionId.includes(":") &&
      !logs.has(row.sessionId) &&
      Date.parse(row.updatedAt) >= sinceMs &&
      sideOf(ctx.config, row.agentId) === side,
  );
  const entries = await mapLimit(rows, ctx.config.concurrency, (row) =>
    summarize(deps, ctx, row, sinceMs),
  );
  return formatSessions(
    entries.filter((e): e is Entry => e !== undefined),
    window,
  );
}

async function rollup(deps: Deps, ctx: Context, caller: SessionRow): Promise<string> {
  const replies = dailyReplies(await deps.daemon.history(caller.sessionId));
  if (replies.length === 0) {
    return "No past daily summaries to roll up.";
  }
  const side = sideOf(ctx.config, caller.agentId);
  return pass(deps, ctx, side, rollupPrompt(capped("", replies, ctx.config.maxSliceChars)));
}

export async function runCommand(
  deps: Deps,
  sessionId: string,
  verb: string,
  args: string,
  signal: AbortSignal,
): Promise<string> {
  const ctx: Context = {
    config: deps.loadConfig(),
    daemonConfig: await deps.daemon.config(),
    signal,
  };
  const caller = await deps.daemon.session(sessionId);
  if (verb === "schedule") {
    const side = sideOf(ctx.config, caller.agentId);
    return scheduleDaily(deps.daemon, ctx.config, ctx.daemonConfig, deps.statePath, side, args);
  }
  if (verb === "sessions") {
    const window = readWindow(args);
    if (!window) {
      return "Usage: /hydra summarizer sessions [window], e.g. 12h, 3d, 1w or 1m (at most 30d)";
    }
    return sessions(deps, ctx, caller, window);
  }
  if ((await logSessionIds(deps.daemon)).has(caller.sessionId)) {
    return rollup(deps, ctx, caller);
  }
  const entry = await summarize(deps, ctx, caller);
  return entry ? formatSession(entry) : "Nothing to summarize in this session yet.";
}
