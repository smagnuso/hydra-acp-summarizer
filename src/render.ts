import type { HistoryEntry } from "./daemon.js";

type Update = Record<string, unknown>;

export interface Turn {
  prompt?: string;
  lines: string[];
  finalText: string;
  command: boolean;
  // Position and time of the last entry that added to the turn.
  seq: number;
  at: number;
}

const COMMAND = /^\s*\/(?:hydra\s+)?(?:hydra-acp-|hydra-)?summarizer(?:\s+([\s\S]*))?$/;

export function summarizerArgs(prompt: string): string | undefined {
  const m = COMMAND.exec(prompt);
  return m ? (m[1] ?? "").trim() : undefined;
}

export function isSessionsCommand(prompt: string): boolean {
  return /^sessions(\s|$)/.test(summarizerArgs(prompt) ?? "");
}

export function textOf(content: unknown): string {
  if (Array.isArray(content)) {
    return content.map(textOf).join("");
  }
  const block = content as { type?: unknown; text?: unknown } | null | undefined;
  return block?.type === "text" && typeof block.text === "string" ? block.text : "";
}

function hydraMeta(update: Update): { synthetic?: boolean; compatFor?: string } {
  const meta = update._meta as { "hydra-acp"?: object } | undefined;
  return meta?.["hydra-acp"] ?? {};
}

function oneLine(value: unknown, max = 160): string {
  const s = String(value ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}...` : s;
}

// Splits history into turns. Command turns are marked so callers can drop or
// collect them; tool output, thoughts and diffs never make it in.
export function toTurns(entries: HistoryEntry[]): Turn[] {
  const turns: Turn[] = [];
  const tools = new Map<string, { turn: Turn; index: number; title: string; failed: boolean }>();
  let turn: Turn | undefined;
  let plan: number | undefined;

  const open = (entry: HistoryEntry, prompt?: string): Turn => {
    const next: Turn = {
      ...(prompt !== undefined ? { prompt } : {}),
      lines: [],
      finalText: "",
      command: prompt !== undefined && summarizerArgs(prompt) !== undefined,
      seq: entry.seq ?? 0,
      at: entry.recordedAt,
    };
    turns.push(next);
    plan = undefined;
    return next;
  };
  const touch = (target: Turn, entry: HistoryEntry): void => {
    target.seq = Math.max(target.seq, entry.seq ?? 0);
    target.at = Math.max(target.at, entry.recordedAt);
  };

  for (const entry of entries) {
    const update = entry.params?.update;
    if (entry.method !== "session/update" || !update) {
      continue;
    }
    switch (update.sessionUpdate) {
      case "prompt_received":
        turn = open(entry, textOf(update.prompt).trim());
        break;
      case "user_message_chunk":
        if (hydraMeta(update).compatFor !== "prompt_received") {
          turn = open(entry, textOf(update.content).trim());
        }
        break;
      case "_hydra_turn_started":
        turn = open(entry);
        break;
      case "agent_message_chunk":
        turn ??= open(entry);
        // A command's reply is synthetic, and is what the rollup reads back.
        if (turn.command || !hydraMeta(update).synthetic) {
          turn.finalText += textOf(update.content);
          touch(turn, entry);
        }
        break;
      case "tool_call":
      case "tool_call_update": {
        turn ??= open(entry);
        const id = String(update.toolCallId ?? "");
        let tool = tools.get(id);
        if (!tool) {
          // Text before a tool call is narration, not the turn's answer.
          turn.finalText = "";
          tool = { turn, index: turn.lines.length, title: "tool call", failed: false };
          tools.set(id, tool);
          turn.lines.push("");
        }
        tool.title = oneLine(update.title ?? update.name) || tool.title;
        tool.failed ||= update.status === "failed";
        tool.turn.lines[tool.index] = `- tool: ${tool.title}${tool.failed ? " (failed)" : ""}`;
        touch(tool.turn, entry);
        break;
      }
      case "plan": {
        turn ??= open(entry);
        const items = Array.isArray(update.entries) ? (update.entries as Update[]) : [];
        const line = `- plan: ${items.map((e) => `[${String(e.status ?? "?")}] ${oneLine(e.content, 80)}`).join("; ")}`;
        plan ??= turn.lines.length;
        turn.lines[plan] = line;
        touch(turn, entry);
        break;
      }
      case "permission_resolved": {
        if (turn) {
          const outcome = update.outcome as { kind?: string; optionId?: string } | undefined;
          turn.lines.push(`- permission request: ${outcome?.optionId ?? outcome?.kind ?? "resolved"}`);
          touch(turn, entry);
        }
        break;
      }
      case "turn_complete":
        if (turn && update.stopReason !== undefined && update.stopReason !== "end_turn") {
          turn.lines.push(`- turn ended: ${String(update.stopReason)} ${oneLine(update.errorMessage)}`.trimEnd());
          touch(turn, entry);
        }
        turn = undefined;
        break;
      case "_hydra_turn_ended":
        turn = undefined;
        break;
    }
  }
  return turns;
}

// The turns worth summarizing: not the summarizer's own, and not empty.
export function realTurns(entries: HistoryEntry[]): Turn[] {
  return toTurns(entries).filter(
    (t) => !t.command && (t.prompt || t.finalText.trim() || t.lines.length > 0),
  );
}

export function renderTurn(turn: Turn): string {
  const parts: string[] = [];
  if (turn.prompt) {
    parts.push(`## User\n${turn.prompt}`);
  }
  if (turn.lines.length > 0) {
    parts.push(turn.lines.join("\n"));
  }
  if (turn.finalText.trim()) {
    parts.push(`## Agent\n${turn.finalText.trim()}`);
  }
  return parts.join("\n");
}

export function renderSession(turns: Turn[], maxChars: number): string {
  const first = turns.find((t) => t.prompt)?.prompt;
  const head = first ? `## First prompt of the session\n${first}` : "";
  const body = turns.map(renderTurn);
  if (body.join("\n\n").length <= maxChars) {
    return body.join("\n\n");
  }
  return capped(head, body, maxChars);
}

// Keeps the head and as many of the most recent blocks as fit.
export function capped(head: string, blocks: string[], maxChars: number): string {
  const clippedHead = head.slice(0, Math.floor(maxChars / 4));
  let room = maxChars - clippedHead.length;
  const kept: string[] = [];
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]!;
    if (block.length > room) {
      if (kept.length === 0) {
        kept.unshift(block.slice(-room));
      }
      break;
    }
    kept.unshift(block);
    room -= block.length;
  }
  const omitted = kept.length < blocks.length ? "(earlier turns omitted)" : "";
  return [clippedHead, omitted, ...kept].filter(Boolean).join("\n\n");
}

// Past one-day replies recorded in a log session, oldest first. Other windows
// are left out so the rollup does not count work twice.
export function dailyReplies(entries: HistoryEntry[]): string[] {
  return toTurns(entries)
    .filter((t) => t.command && isSessionsCommand(t.prompt!))
    .map((t) => t.finalText.trim())
    .filter((text) => text.startsWith("Daily summary"));
}
