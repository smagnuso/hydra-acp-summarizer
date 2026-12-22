import { homedir } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
import type { Digest } from "./digest.js";
import { DAY_WINDOW, type Window } from "./time.js";

export interface Entry {
  sessionId: string;
  title: string;
  dir: string;
  awaitingInput: boolean;
  flags: string[];
  digest?: Digest;
  error?: string;
}

const PREFIX = "hydra_session_";

function shortId(id: string): string {
  return id.startsWith(PREFIX) ? id.slice(PREFIX.length) : id;
}

export function shortDir(dir: string, home: string = homedir()): string {
  const rel = relative(home, dir);
  if (rel === "") {
    return "~";
  }
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return dir;
  }
  return sep === "/" ? `~/${rel}` : dir;
}

function status(digest: Digest): string {
  return digest.outcome.replace("_", " ");
}

export function formatSession(entry: Entry): string {
  const d = entry.digest;
  if (!d) {
    return `Summary unavailable: ${entry.error ?? "unknown error"}`;
  }
  const section = (name: string, items: string[]): string =>
    items.length > 0 ? `\n\n**${name}**\n${items.map((i) => `- ${i}`).join("\n")}` : "";
  return (
    `**Goal:** ${d.goal}\n\n**Progress** (${status(d)}): ${d.progress}` +
    section("Decisions", d.decisions) +
    section("Open threads", d.open_threads) +
    section("Unresolved errors", d.unresolved_errors) +
    (d.next_step ? `\n\n**Next:** ${d.next_step}` : "")
  );
}

function needs(entry: Entry): string[] {
  return [
    ...(entry.awaitingInput ? ["waiting for input"] : []),
    ...entry.flags,
    ...(entry.digest?.unresolved_errors ?? []),
  ];
}

export function formatSessions(entries: Entry[], window: Window): string {
  // The rollup finds one-day replies by this prefix.
  const name = window.ms === DAY_WINDOW.ms ? "Daily summary" : "Session summary";
  if (entries.length === 0) {
    return `${name}: nothing in the last ${window.label}.`;
  }
  const out = [
    `${name}, last ${window.label} (${entries.length} session${entries.length === 1 ? "" : "s"})`,
  ];
  const needy = entries.filter((e) => needs(e).length > 0);
  if (needy.length > 0) {
    out.push(
      `\n**Needs you**\n${needy.map((e) => `- \`${shortId(e.sessionId)}\` ${e.title}: ${needs(e).join("; ")}`).join("\n")}`,
    );
  }
  for (const dir of [...new Set(entries.map((e) => e.dir))].sort()) {
    const lines = entries
      .filter((e) => e.dir === dir)
      .map((e) => {
        const d = e.digest;
        const head = `- \`${shortId(e.sessionId)}\` ${e.title}`;
        if (!d) {
          return `${head}: summary unavailable (${e.error ?? "unknown error"})`;
        }
        return `${head} (${status(d)}): ${d.progress || d.goal}${d.next_step ? ` Next: ${d.next_step}` : ""}`;
      });
    out.push(`\n**${shortDir(dir)}**\n${lines.join("\n")}`);
  }
  return out.join("\n");
}
