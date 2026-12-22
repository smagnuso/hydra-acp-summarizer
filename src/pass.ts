import type { AcpClient, Rpc } from "./acp/client.js";
import type { SummarizerSpec } from "./config.js";
import { logger } from "./util/log.js";

const log = logger("pass");

export type PassRpc = Rpc & Pick<AcpClient, "onNotification">;

export interface PassRequest {
  spec: SummarizerSpec;
  cwd: string;
  prompt: string;
  timeoutMs: number;
  signal: AbortSignal;
}

interface SessionUpdate {
  sessionId?: string;
  update?: { sessionUpdate?: string; content?: { text?: string } };
}

// Runs one prompt in a fresh hidden session and returns the agent's reply.
// Detaching is what reaps the session; it is never deleted, which would erase
// its spend.
export async function runPass(rpc: PassRpc, req: PassRequest): Promise<string> {
  req.signal.throwIfAborted();
  const { agent, model, mode, ...options } = req.spec;
  const { sessionId } = await rpc.request<{ sessionId: string }>("session/new", {
    cwd: req.cwd,
    mcpServers: [],
    _meta: {
      "hydra-acp": {
        interactive: false,
        elicitationForms: false,
        title: "summarizer pass",
        ...(agent ? { agentId: agent } : {}),
      },
    },
  });
  let reply = "";
  let toolError: Error | undefined;
  let usedTool = (): void => {};
  const toolUse = new Promise<never>((_, reject) => {
    usedTool = () => {
      toolError = new Error("the summarizing agent tried to use a tool");
      rpc.notify("session/cancel", { sessionId });
      reject(toolError);
    };
  });
  toolUse.catch(() => {});
  const unsubscribe = rpc.onNotification("session/update", (params) => {
    const p = params as SessionUpdate;
    if (p.sessionId !== sessionId) {
      return;
    }
    // Not every agent asks before running a tool, so seeing one at all ends the
    // pass. The first call may already have run.
    if (p.update?.sessionUpdate === "tool_call") {
      usedTool();
      return;
    }
    if (p.update?.sessionUpdate === "agent_message_chunk") {
      reply += p.update.content?.text ?? "";
    }
  });
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  try {
    if (model) {
      await rpc.request("session/set_model", { sessionId, modelId: model });
    }
    if (mode) {
      await rpc.request("session/set_mode", { sessionId, modeId: mode });
    }
    for (const [configId, value] of Object.entries(options)) {
      await rpc.request("session/set_config_option", { sessionId, configId, value });
    }
    req.signal.throwIfAborted();
    const interrupted = new Promise<never>((_, reject) => {
      const stop = (why: string): void => {
        rpc.notify("session/cancel", { sessionId });
        reject(new Error(why));
      };
      timer = setTimeout(() => stop("timed out"), req.timeoutMs);
      onAbort = () => stop("cancelled");
      req.signal.addEventListener("abort", onAbort, { once: true });
    });
    const result = await Promise.race([
      rpc.request<{ stopReason?: string }>("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: req.prompt }],
        _meta: { "hydra-acp": { ancillary: true } },
      }),
      interrupted,
      toolUse,
    ]);
    // The turn can finish in the same tick as the tool call and win the race.
    if (toolError) {
      throw toolError;
    }
    if (result?.stopReason !== "end_turn") {
      throw new Error(`turn ended with ${result?.stopReason ?? "no stop reason"}`);
    }
    return reply.trim();
  } finally {
    clearTimeout(timer);
    if (onAbort) {
      req.signal.removeEventListener("abort", onAbort);
    }
    unsubscribe();
    await rpc.request("session/detach", { sessionId }).catch((err: Error) => {
      log.warn(`detach ${sessionId} failed: ${err.message}`);
    });
  }
}

export function rejectPermission(params: unknown): unknown {
  const options =
    (params as { options?: Array<{ optionId: string; kind?: string }> }).options ?? [];
  const reject =
    options.find((o) => o.kind === "reject_once") ?? options.find((o) => o.kind === "reject_always");
  return {
    outcome: reject
      ? { outcome: "selected", optionId: reject.optionId }
      : { outcome: "cancelled" },
  };
}
