import type { HistoryEntry } from "./daemon.js";
import { summarizerArgs, textOf } from "./render.js";

export type Span = [from: number, to: number];

export const IDLE_MS = 10 * 60 * 1000;

const KINDS = new Set([
  "prompt_received",
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
  "turn_complete",
]);

// The stretches between a session's events that are too short to be a break.
// Summarizer command turns are not work.
export function activeSpans(entries: HistoryEntry[], fromMs = 0): Span[] {
  const spans: Span[] = [];
  let previous: number | undefined;
  let command = false;
  for (const entry of entries) {
    const update = entry.params?.update;
    const kind = update?.sessionUpdate as string;
    if (!KINDS.has(kind)) {
      continue;
    }
    if (kind === "prompt_received") {
      command = summarizerArgs(textOf(update!.prompt).trim()) !== undefined;
    }
    if (command) {
      continue;
    }
    const at = entry.recordedAt;
    if (previous !== undefined && at > fromMs && at - previous < IDLE_MS) {
      const from = Math.max(previous, fromMs);
      const last = spans.at(-1);
      if (last && from <= last[1]) {
        last[1] = Math.max(last[1], at);
      } else {
        spans.push([from, at]);
      }
    }
    previous = at;
  }
  return spans;
}

export function duration(spans: Span[]): number {
  return spans.reduce((sum, [from, to]) => sum + to - from, 0);
}

// Each session's time, with overlapping time divided between those active, so
// the results add up to real elapsed time.
export function shareTime(sessions: Span[][]): number[] {
  const edges = sessions.flatMap((spans, i) =>
    spans.flatMap(([from, to]) => [
      { at: from, i, start: true },
      { at: to, i, start: false },
    ]),
  );
  edges.sort((a, b) => a.at - b.at);
  const out = sessions.map(() => 0);
  const open = new Set<number>();
  let previous = 0;
  for (const edge of edges) {
    for (const i of open) {
      out[i]! += (edge.at - previous) / open.size;
    }
    previous = edge.at;
    if (edge.start) {
      open.add(edge.i);
    } else {
      open.delete(edge.i);
    }
  }
  return out;
}

// Empty when there was no measurable time.
export function formatDuration(ms: number): string {
  if (ms <= 0) {
    return "";
  }
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) {
    return "<1m";
  }
  if (minutes < 60) {
    return `~${minutes}m`;
  }
  const rest = minutes % 60;
  return `~${Math.floor(minutes / 60)}h${rest ? ` ${rest}m` : ""}`;
}
