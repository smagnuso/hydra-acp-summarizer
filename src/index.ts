#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { AcpClient } from "./acp/client.js";
import { runCommand, type Deps } from "./commands.js";
import { loadEnv, loadSummarizerConfig } from "./config.js";
import { Daemon } from "./daemon.js";
import { rejectPermission } from "./pass.js";
import { ensureSchedules } from "./schedule.js";
import { logger, setDebug } from "./util/log.js";

const log = logger("main");

const COMMANDS = [
  { verb: "", description: "Summarize this session (in a daily log: roll up past days)" },
  {
    verb: "sessions",
    argsHint: "[window]",
    description: "Summarize sessions active in the last day, or e.g. 3d",
  },
  { verb: "schedule", argsHint: "[time]", description: "Schedule the daily summary, e.g. 11am" },
];

interface InvokeParams {
  sessionId: string;
  verb: string;
  args?: string;
  messageId?: string;
}

function readVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  return pkg.version;
}

function main(): void {
  const version = readVersion();
  if (process.argv.includes("--version") || process.argv.includes("-v")) {
    process.stdout.write(`hydra-acp-summarizer ${version}\n`);
    return;
  }

  const env = loadEnv();
  setDebug(env.debug);
  const daemon = new Daemon(env.daemonUrl, env.token);
  const loadConfig = () => loadSummarizerConfig(env.configPath);

  const client = new AcpClient({
    url: env.wsUrl,
    token: env.token,
    version,
    onOpen: () => {
      void (async () => {
        await client.request("hydra-acp/commands/register", { commands: COMMANDS });
        log.info("commands registered");
        await ensureSchedules(daemon, loadConfig(), await daemon.config(), env.statePath);
      })().catch((err: Error) => log.error(`startup failed: ${err.message}`));
    },
  });
  const deps: Deps = {
    daemon,
    rpc: client,
    loadConfig,
    now: Date.now,
    statePath: env.statePath,
  };

  const running = new Map<string, AbortController>();
  client.handleRequest("hydra-acp/commands/invoke", async (raw) => {
    const { sessionId, verb, args, messageId } = raw as InvokeParams;
    const abort = new AbortController();
    if (messageId) {
      running.set(messageId, abort);
    }
    try {
      return { text: await runCommand(deps, sessionId, verb, args ?? "", abort.signal) };
    } catch (err) {
      log.warn(`${verb || "summarize"} failed for ${sessionId}: ${(err as Error).message}`);
      return { text: `Summarizer failed: ${(err as Error).message}` };
    } finally {
      if (messageId) {
        running.delete(messageId);
      }
    }
  });
  client.onNotification("hydra-acp/commands/cancel", (raw) => {
    running.get((raw as { messageId: string }).messageId)?.abort();
  });
  // Only pass sessions are ever attached here, and they get no tools.
  client.handleRequest("session/request_permission", async (params) => rejectPermission(params));
  client.handleRequest("elicitation/create", async () => ({ action: "cancel" }));

  const shutdown = (): void => {
    for (const abort of running.values()) {
      abort.abort();
    }
    client.stop();
    setTimeout(() => process.exit(0), 200).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  client.start();
  log.info(`hydra-acp-summarizer up; daemon=${env.daemonUrl}`);
}

try {
  main();
} catch (err) {
  process.stderr.write(`hydra-acp-summarizer: ${(err as Error).message}\n`);
  process.exit(1);
}
