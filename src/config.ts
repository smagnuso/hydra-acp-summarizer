import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readTime, type TimeOfDay } from "./time.js";

export interface Env {
  daemonUrl: string;
  wsUrl: string;
  token: string;
  configPath: string;
  statePath: string;
  debug: boolean;
}

export interface SummarizerSpec {
  agent?: string;
  model?: string;
  mode?: string;
  [configId: string]: string | undefined;
}

export interface SummarizerConfig {
  summarizer: string;
  overrides: Record<string, string>;
  summarizers: Record<string, SummarizerSpec>;
  concurrency: number;
  timeoutSeconds: number;
  maxSliceChars: number;
  // When a new daily schedule runs. False creates none on its own.
  schedule: TimeOfDay | false;
  // A time written in the config asks for the schedule, so it is recreated if
  // missing.
  scheduleRequested: boolean;
}

// The parts of GET /v1/config this extension reads.
export interface DaemonConfig {
  defaultAgent: string;
  defaultCwd: string;
  synopsisAgent?: string;
  synopsisModel?: string;
}

const DEFAULT_SIDE = "default";
export const DEFAULT_TIME: TimeOfDay = { hour: 3, minute: 0 };

export function loadEnv(env: NodeJS.ProcessEnv = process.env): Env {
  const daemonUrl = (env.HYDRA_ACP_DAEMON_URL ?? "http://127.0.0.1:8765").replace(/\/$/, "");
  const token = env.HYDRA_ACP_TOKEN ?? "";
  if (!token) {
    throw new Error(
      "Missing HYDRA_ACP_TOKEN env var. When run as a hydra extension, hydra injects this automatically.",
    );
  }
  const root = join(homedir(), ".hydra-acp");
  return {
    daemonUrl,
    wsUrl: env.HYDRA_ACP_WS_URL ?? `${daemonUrl.replace(/^http/, "ws")}/acp`,
    token,
    configPath: env.HYDRA_ACP_SUMMARIZER_CONFIG ?? join(root, "summarizer.conf"),
    statePath: join(root, "summarizer-state.json"),
    debug: ["1", "true", "yes", "on"].includes((env.DEBUG ?? "").toLowerCase()),
  };
}

function positive(value: unknown, fallback: number): number {
  return typeof value === "number" && value > 0 ? value : fallback;
}

function scheduleTime(value: unknown): TimeOfDay | false {
  if (value === undefined) {
    return DEFAULT_TIME;
  }
  if (value === false) {
    return false;
  }
  const time = typeof value === "string" ? readTime(value) : undefined;
  if (!time) {
    throw new Error(`"schedule" must be false or a time such as "3am" or "23:00"`);
  }
  return time;
}

export function parseSummarizerConfig(text: string | undefined): SummarizerConfig {
  const raw = (text === undefined ? {} : JSON.parse(text)) as Partial<
    Omit<SummarizerConfig, "schedule" | "scheduleRequested"> & { schedule: unknown }
  >;
  const summarizers = raw.summarizers ?? {};
  const overrides = raw.overrides ?? {};
  const summarizer = raw.summarizer ?? DEFAULT_SIDE;
  if (raw.summarizer !== undefined && !summarizers[summarizer]) {
    throw new Error(`summarizer "${summarizer}" is not defined under "summarizers"`);
  }
  // An override naming nothing would silently fall back to the default agent,
  // sending content where it was meant not to go.
  for (const [agentId, name] of Object.entries(overrides)) {
    if (!summarizers[name]) {
      throw new Error(`override for "${agentId}" names unknown summarizer "${name}"`);
    }
  }
  return {
    summarizer,
    overrides,
    summarizers,
    concurrency: positive(raw.concurrency, 3),
    timeoutSeconds: positive(raw.timeoutSeconds, 180),
    maxSliceChars: positive(raw.maxSliceChars, 150_000),
    schedule: scheduleTime(raw.schedule),
    scheduleRequested: typeof raw.schedule === "string",
  };
}

export function loadSummarizerConfig(path: string): SummarizerConfig {
  let text: string | undefined;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
  }
  return parseSummarizerConfig(text);
}

// The one place that decides which summarizer may see a session. A digest run
// only covers sessions on the same side as the session asking for it.
export function sideOf(config: SummarizerConfig, agentId: string | undefined): string {
  return (agentId !== undefined ? config.overrides[agentId] : undefined) ?? config.summarizer;
}

export function specFor(
  config: SummarizerConfig,
  side: string,
  daemon: DaemonConfig,
): SummarizerSpec {
  const configured = config.summarizers[side];
  if (configured) {
    return configured;
  }
  return {
    ...(daemon.synopsisAgent ? { agent: daemon.synopsisAgent } : {}),
    ...(daemon.synopsisModel ? { model: daemon.synopsisModel } : {}),
  };
}
