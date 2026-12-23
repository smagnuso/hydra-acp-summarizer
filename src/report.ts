import { homedir } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
import { duration, formatDuration, shareTime, type Span } from "./activity.js";
import { boundsOf, formatRange, sameDay } from "./range.js";
import type { Digest } from "./digest.js";
import { addSpend, formatSpend, type Spend } from "./spend.js";
import { DAY_WINDOW, type Window } from "./time.js";

export interface Entry {
  sessionId: string;
  title: string;
  dir: string;
  awaitingInput: boolean;
  flags: string[];
  digest?: Digest;
  error?: string;
  spend?: Spend;
  spans?: Span[];
  // Only set when turns ran after an earlier summary.
  sinceLast?: Spend;
  spansSinceLast?: Span[];
}

function figures(ms: number, spend: Spend | undefined, range = ""): string {
  return [formatDuration(ms), range, spend ? formatSpend(spend) : ""].filter(Boolean).join(", ");
}

const PREFIX = "hydra_session_";

// The TUI and browser both open a hydra://sessions link in place.
function sessionLink(id: string): string {
  const label = id.startsWith(PREFIX) ? id.slice(PREFIX.length) : id;
  return `[${label}](hydra://sessions/${encodeURIComponent(id)})`;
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

function spendLine(entry: Entry): string {
  const total = figures(duration(entry.spans ?? []), entry.spend);
  if (!total) {
    return "";
  }
  const recent = figures(duration(entry.spansSinceLast ?? []), entry.sinceLast);
  return `\n\n**Spend:** ${total}${recent ? ` (since last summary: ${recent})` : ""}`;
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
    (d.next_step ? `\n\n**Next:** ${d.next_step}` : "") +
    spendLine(entry)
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
  const shared = shareTime(entries.map((e) => e.spans ?? []));
  const times = new Map(entries.map((e, i) => [e, shared[i]!]));
  const timeOf = (list: Entry[]): number => list.reduce((sum, e) => sum + times.get(e)!, 0);
  const overall = boundsOf(entries.flatMap((e) => e.spans ?? []));
  // Times of day need a weekday once the report covers more than one.
  const labelled = overall !== undefined && !sameDay(...overall);
  const rangeOf = (list: Entry[]): string => {
    const bounds = boundsOf(list.flatMap((e) => e.spans ?? []));
    return bounds ? formatRange(...bounds, window.ms, labelled) : "";
  };
  const total = figures(
    timeOf(entries),
    entries.reduce<Spend>((sum, e) => (e.spend ? addSpend(sum, e.spend) : sum), { tokens: 0 }),
    rangeOf(entries),
  );
  const counted = `${entries.length} session${entries.length === 1 ? "" : "s"}`;
  const out = [`${name}, last ${window.label} (${counted}${total ? `, ${total}` : ""})`];
  const needy = entries.filter((e) => needs(e).length > 0);
  if (needy.length > 0) {
    out.push(
      `\n**Needs you**\n${needy.map((e) => `- ${sessionLink(e.sessionId)} ${e.title}: ${needs(e).join("; ")}`).join("\n")}`,
    );
  }
  for (const dir of [...new Set(entries.map((e) => e.dir))].sort()) {
    const inDir = entries.filter((e) => e.dir === dir);
    const dirTime = formatDuration(timeOf(inDir));
    const lines = inDir
      .map((e) => {
        const d = e.digest;
        const head = `- ${sessionLink(e.sessionId)} ${e.title}`;
        const spent = figures(times.get(e)!, e.spend, rangeOf([e]));
        if (!d) {
          return `${head}${spent ? ` (${spent})` : ""}: summary unavailable (${e.error ?? "unknown error"})`;
        }
        const detail = `${d.progress || d.goal}${d.next_step ? ` Next: ${d.next_step}` : ""}`;
        return `${[head, `(${[status(d), spent].filter(Boolean).join(", ")})`].join(" ")}: ${detail}`;
      });
    out.push(`\n**${shortDir(dir)}**${dirTime ? ` (${dirTime})` : ""}\n${lines.join("\n")}`);
  }
  return out.join("\n");
}
