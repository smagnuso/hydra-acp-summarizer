import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { sideOf, type DaemonConfig, type SummarizerConfig } from "./config.js";
import type { Daemon, ScheduleRow } from "./daemon.js";
import { summarizerArgs } from "./render.js";
import { logger } from "./util/log.js";

const log = logger("schedule");

export const DAILY_PROMPT = "/hydra summarizer daily";
const USAGE = "Usage: /hydra summarizer schedule [time], e.g. 11am, 11:30pm or 23:00";

export interface TimeOfDay {
  hour: number;
  minute: number;
}

const DEFAULT_TIME: TimeOfDay = { hour: 3, minute: 0 };

interface State {
  schedules: string[];
}

export function parseTime(text: string): TimeOfDay {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(text.trim());
  // A bare number is ambiguous, so it needs minutes or am/pm.
  if (!m || (m[2] === undefined && m[3] === undefined)) {
    throw new Error(USAGE);
  }
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  const half = m[3]?.toLowerCase();
  if (minute > 59 || (half ? hour < 1 || hour > 12 : hour > 23)) {
    throw new Error(USAGE);
  }
  if (half) {
    hour = (hour % 12) + (half === "pm" ? 12 : 0);
  }
  return { hour, minute };
}

// One log session per side. Each needs an agent on that side, because the
// session's agent is what decides which sessions its run covers.
export function sideAgents(
  config: SummarizerConfig,
  daemon: DaemonConfig,
): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>();
  out.set(sideOf(config, daemon.defaultAgent), undefined);
  for (const [agentId, side] of Object.entries(config.overrides)) {
    if (!out.has(side)) {
      out.set(side, agentId);
    }
  }
  return out;
}

// The daily schedules covering a side, ours first.
function dailySchedules(
  rows: ScheduleRow[],
  side: string,
  config: SummarizerConfig,
  daemon: DaemonConfig,
): ScheduleRow[] {
  const agentOf = (row: ScheduleRow): string =>
    row.target?.new?.agentId ?? row.sessions?.at(-1)?.spec?.agentId ?? daemon.defaultAgent;
  const ours = (row: ScheduleRow): number =>
    row.owner?.name?.endsWith("summarizer") ? 0 : 1;
  return rows
    .filter((r) => summarizerArgs(r.prompt) === "daily" && sideOf(config, agentOf(r)) === side)
    .sort((a, b) => ours(a) - ours(b));
}

function trigger(time: TimeOfDay): unknown {
  return {
    kind: "cron",
    expression: `${time.minute} ${time.hour} * * *`,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    misfire: "runOnce",
  };
}

function createBody(side: string, agentId: string | undefined, time: TimeOfDay): unknown {
  return {
    title: side === "default" ? "Daily summary" : `Daily summary (${side})`,
    prompt: DAILY_PROMPT,
    target: { new: agentId ? { agentId } : {}, reuse: true },
    triggers: [trigger(time)],
    ancillary: false,
  };
}

function readState(path: string): State {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as State;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
    return { schedules: [] };
  }
}

function markCreated(path: string, side: string): void {
  const state = readState(path);
  if (state.schedules.includes(side)) {
    return;
  }
  state.schedules.push(side);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(state)}\n`, { mode: 0o600 });
}

// Creates each side's schedule once. A schedule the user later edits, disables
// or deletes is left alone.
export async function ensureSchedules(
  daemon: Pick<Daemon, "schedules" | "createSchedule">,
  config: SummarizerConfig,
  daemonConfig: DaemonConfig,
  statePath: string,
): Promise<void> {
  const created = readState(statePath).schedules;
  for (const [side, agentId] of sideAgents(config, daemonConfig)) {
    if (created.includes(side)) {
      continue;
    }
    if (dailySchedules(await daemon.schedules(), side, config, daemonConfig).length === 0) {
      await daemon.createSchedule(createBody(side, agentId, DEFAULT_TIME));
      log.info(`created daily schedule for side ${side}`);
    }
    markCreated(statePath, side);
  }
}

function describe(row: ScheduleRow): string {
  const times = (row.triggers ?? []).map((t) => {
    const daily = /^(\d+) (\d+) \* \* \*$/.exec(t.expression ?? "");
    const at = daily
      ? `${daily[2]!.padStart(2, "0")}:${daily[1]!.padStart(2, "0")}`
      : (t.expression ?? t.time ?? "?");
    return t.timeZone ? `${at} (${t.timeZone})` : at;
  });
  const next = row.nextRunAt ? ` Next run: ${new Date(row.nextRunAt).toLocaleString()}.` : "";
  return `Daily summary scheduled at ${times.join(", ") || "no set time"}.${next}`;
}

// Creates the side's schedule if missing, enables it, and moves it when a time
// is given.
export async function scheduleDaily(
  daemon: Pick<Daemon, "schedules" | "createSchedule" | "updateSchedule">,
  config: SummarizerConfig,
  daemonConfig: DaemonConfig,
  statePath: string,
  side: string,
  args: string,
): Promise<string> {
  const time = args ? parseTime(args) : undefined;
  const existing = dailySchedules(await daemon.schedules(), side, config, daemonConfig)[0];
  if (!existing) {
    const agents = sideAgents(config, daemonConfig);
    if (!agents.has(side)) {
      throw new Error(`no agent is configured to run the schedule for side "${side}"`);
    }
    const row = await daemon.createSchedule(createBody(side, agents.get(side), time ?? DEFAULT_TIME));
    markCreated(statePath, side);
    return describe(row);
  }
  if (!time && existing.enabled) {
    return describe(existing);
  }
  return describe(
    await daemon.updateSchedule(existing.id, {
      enabled: true,
      ...(time ? { triggers: [trigger(time)] } : {}),
    }),
  );
}
