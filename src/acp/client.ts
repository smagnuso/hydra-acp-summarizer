import { WebSocket } from "ws";
import { logger } from "../util/log.js";
import {
  ACP_PROTOCOL_VERSION,
  type JsonRpcId,
  type JsonRpcMessage,
} from "./protocol.js";

const log = logger("acp");

export type RequestHandler = (params: unknown) => Promise<unknown>;
export type NotificationHandler = (params: unknown) => void;

export interface Rpc {
  request<R = unknown>(method: string, params?: unknown): Promise<R>;
  notify(method: string, params?: unknown): void;
}

export interface AcpClientOptions {
  url: string;
  token: string;
  version: string;
  onOpen: () => void;
}

interface Pending {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
}

const MAX_BACKOFF_MS = 30_000;

// One connection for everything: the daemon drops an extension's command
// registration when any connection holding its token closes.
export class AcpClient implements Rpc {
  private ws: WebSocket | undefined;
  private nextId = 1;
  private backoffMs = 1000;
  private stopped = false;
  private readonly pending = new Map<JsonRpcId, Pending>();
  private readonly requestHandlers = new Map<string, RequestHandler>();
  private readonly notificationHandlers = new Map<string, Set<NotificationHandler>>();

  constructor(private readonly opts: AcpClientOptions) {}

  handleRequest(method: string, handler: RequestHandler): void {
    this.requestHandlers.set(method, handler);
  }

  onNotification(method: string, handler: NotificationHandler): () => void {
    const set = this.notificationHandlers.get(method) ?? new Set();
    set.add(handler);
    this.notificationHandlers.set(method, set);
    return () => {
      set.delete(handler);
    };
  }

  start(): void {
    const ws = new WebSocket(this.opts.url, [
      "acp.v1",
      `hydra-acp-token.${this.opts.token}`,
    ]);
    this.ws = ws;
    ws.on("open", () => {
      this.backoffMs = 1000;
      void this.handshake();
    });
    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        return;
      }
      try {
        this.onMessage(JSON.parse(data.toString("utf8")) as JsonRpcMessage);
      } catch (err) {
        log.warn(`bad message: ${(err as Error).message}`);
      }
    });
    ws.on("error", (err) => log.warn(`ws error: ${err.message}`));
    ws.on("close", () => {
      for (const p of this.pending.values()) {
        p.reject(new Error("ws closed"));
      }
      this.pending.clear();
      if (this.stopped) {
        return;
      }
      setTimeout(() => this.start(), this.backoffMs);
      this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
    });
  }

  stop(): void {
    this.stopped = true;
    this.ws?.close();
  }

  request<R = unknown>(method: string, params?: unknown): Promise<R> {
    const id = this.nextId++;
    return new Promise<R>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as Pending["resolve"], reject });
      if (!this.write({ jsonrpc: "2.0", id, method, params })) {
        this.pending.delete(id);
        reject(new Error("ws not open"));
      }
    });
  }

  notify(method: string, params?: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  private write(msg: JsonRpcMessage): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  private async handshake(): Promise<void> {
    try {
      await this.request("initialize", {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "hydra-acp-summarizer", version: this.opts.version },
      });
      this.opts.onOpen();
    } catch (err) {
      log.warn(`initialize failed: ${(err as Error).message}`);
      this.ws?.close();
    }
  }

  private onMessage(msg: JsonRpcMessage): void {
    if (msg.method === undefined) {
      this.onResponse(msg);
      return;
    }
    if (msg.id !== undefined) {
      void this.onRequest(msg.id, msg.method, msg.params);
      return;
    }
    for (const handler of this.notificationHandlers.get(msg.method) ?? []) {
      handler(msg.params);
    }
  }

  private onResponse(msg: JsonRpcMessage): void {
    const p = msg.id === undefined ? undefined : this.pending.get(msg.id);
    if (!p) {
      return;
    }
    this.pending.delete(msg.id!);
    if (msg.error) {
      p.reject(new Error(msg.error.message));
      return;
    }
    p.resolve(msg.result);
  }

  private async onRequest(id: JsonRpcId, method: string, params: unknown): Promise<void> {
    const handler = this.requestHandlers.get(method);
    if (!handler) {
      this.write({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
      return;
    }
    try {
      this.write({ jsonrpc: "2.0", id, result: await handler(params) });
    } catch (err) {
      this.write({ jsonrpc: "2.0", id, error: { code: -32603, message: (err as Error).message } });
    }
  }
}
