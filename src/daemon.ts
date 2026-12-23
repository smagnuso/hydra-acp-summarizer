import type { DaemonConfig } from "./config.js";

export interface SessionRow {
  sessionId: string;
  agentId?: string;
  cwd: string;
  title?: string;
  updatedAt: string;
  createdAt?: string;
  forkedFromSessionId?: string;
  awaitingInput?: boolean;
  workspace?: { sourceCwd?: string };
  remote?: unknown;
  _meta?: Record<string, unknown>;
}

export interface HistoryEntry {
  method: string;
  params?: { update?: Record<string, unknown> };
  recordedAt: number;
  seq?: number;
}

export interface AttentionFlag {
  source: string;
  reason: string;
}

export interface ScheduleRow {
  id: string;
  prompt: string;
  enabled?: boolean;
  nextRunAt?: string;
  owner?: { kind: string; name?: string };
  target?: { new?: { agentId?: string } };
  triggers?: Array<{ expression?: string; time?: string; timeZone?: string }>;
  sessions?: Array<{ sessionId: string; spec?: { agentId?: string } }>;
}

export class Daemon {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
  ) {}

  private async call(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
    });
    if (!res.ok) {
      throw new Error(`${init.method ?? "GET"} ${path}: ${res.status} ${await res.text()}`);
    }
    return res;
  }

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    return (await (await this.call(path, init)).json()) as T;
  }

  async sessions(): Promise<SessionRow[]> {
    return (await this.json<{ sessions: SessionRow[] }>("/v1/sessions")).sessions;
  }

  session(id: string): Promise<SessionRow> {
    return this.json(`/v1/sessions/${encodeURIComponent(id)}`);
  }

  async history(id: string): Promise<HistoryEntry[]> {
    const res = await this.call(`/v1/sessions/${encodeURIComponent(id)}/history`);
    return parseNdjson(await res.text());
  }

  async attention(id: string): Promise<AttentionFlag[]> {
    const path = `/v1/sessions/${encodeURIComponent(id)}/attention`;
    return (await this.json<{ flags: AttentionFlag[] }>(path)).flags;
  }

  config(): Promise<DaemonConfig> {
    return this.json("/v1/config");
  }

  async schedules(): Promise<ScheduleRow[]> {
    return (await this.json<{ schedules: ScheduleRow[] }>("/v1/schedules")).schedules;
  }

  createSchedule(body: unknown): Promise<ScheduleRow> {
    return this.json("/v1/schedules", { method: "POST", body: JSON.stringify(body) });
  }

  updateSchedule(id: string, patch: unknown): Promise<ScheduleRow> {
    return this.json(`/v1/schedules/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
  }
}

export function parseNdjson(text: string): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    try {
      out.push(JSON.parse(line) as HistoryEntry);
    } catch {
      continue;
    }
  }
  return out;
}
