import type { HistoryEntry } from "../src/daemon.js";

export class History {
  readonly entries: HistoryEntry[] = [];
  private seq = 0;

  add(update: Record<string, unknown>, at = 1000): this {
    this.seq += 1;
    this.entries.push({
      method: "session/update",
      params: { update },
      recordedAt: at + this.seq,
      seq: this.seq,
    });
    return this;
  }

  prompt(text: string, at?: number): this {
    return this.add({ sessionUpdate: "prompt_received", prompt: [{ type: "text", text }] }, at);
  }

  say(text: string, at?: number, synthetic = false): this {
    return this.add(
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
        ...(synthetic ? { _meta: { "hydra-acp": { synthetic: true } } } : {}),
      },
      at,
    );
  }

  done(at?: number): this {
    return this.add({ sessionUpdate: "turn_complete", stopReason: "end_turn" }, at);
  }
}
