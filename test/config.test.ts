import { strict as assert } from "node:assert";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSummarizerConfig, specFor } from "../src/config.js";
import { parseDigest } from "../src/digest.js";
import { rejectPermission } from "../src/pass.js";
import { readWindow } from "../src/time.js";
import type { ScheduleRow } from "../src/daemon.js";
import { ensureSchedules, parseTime, scheduleDaily } from "../src/schedule.js";

const daemon = { defaultAgent: "d", defaultCwd: "~" };

test("with no config the daemon's synopsis settings apply, else its defaults", () => {
  const config = parseSummarizerConfig(undefined);
  assert.deepEqual(specFor(config, "default", daemon), {});
  assert.deepEqual(specFor(config, "default", { ...daemon, synopsisAgent: "s" }), { agent: "s" });
});

test("an override naming an unknown summarizer is an error", () => {
  assert.throws(() => parseSummarizerConfig('{"overrides":{"claude-personal":"nope"}}'), /unknown summarizer/);
});

test("parseDigest reads fenced JSON and never leaves open work marked done", () => {
  const d = parseDigest('```json\n{"goal":"g","outcome":"done","open_threads":["x"]}\n```');
  assert.equal(d.outcome, "in_progress");
  assert.throws(() => parseDigest("sorry, I cannot"), /no JSON/);
});

test("permission requests are rejected", () => {
  const options = [
    { optionId: "yes", kind: "allow_once" },
    { optionId: "no", kind: "reject_once" },
  ];
  assert.deepEqual(rejectPermission({ options }), { outcome: { outcome: "selected", optionId: "no" } });
  assert.deepEqual(rejectPermission({ options: [options[0]] }), { outcome: { outcome: "cancelled" } });
});

test("each side's schedule is created once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "summarizer-"));
  const created: Array<{ target: { new: object } }> = [];
  const fake = {
    schedules: async (): Promise<ScheduleRow[]> => [],
    createSchedule: async (body: unknown) => {
      created.push(body as (typeof created)[number]);
      return { id: "n", prompt: "" };
    },
  };
  const config = parseSummarizerConfig(
    '{"summarizer":"work","overrides":{"claude-personal":"personal"},"summarizers":{"work":{},"personal":{}}}',
  );
  await ensureSchedules(fake, config, daemon, join(dir, "state.json"));
  await ensureSchedules(fake, config, daemon, join(dir, "state.json"));
  assert.deepEqual(
    created.map((c) => c.target.new),
    [{}, { agentId: "claude-personal" }],
  );
  rmSync(dir, { recursive: true, force: true });
});

test("parseTime reads 12 and 24 hour times and rejects ambiguous ones", () => {
  assert.deepEqual(parseTime("11am"), { hour: 11, minute: 0 });
  assert.deepEqual(parseTime("12am"), { hour: 0, minute: 0 });
  assert.deepEqual(parseTime("11:30 PM"), { hour: 23, minute: 30 });
  assert.deepEqual(parseTime("23:00"), { hour: 23, minute: 0 });
  for (const bad of ["11", "25:00", "13pm", "9:75", "noon"]) {
    assert.throws(() => parseTime(bad), /Usage/, bad);
  }
});

test("schedule creates, enables and moves the daily", async () => {
  const dir = mkdtempSync(join(tmpdir(), "summarizer-"));
  const statePath = join(dir, "state.json");
  const rows: ScheduleRow[] = [];
  const patches: unknown[] = [];
  const fake = {
    schedules: async () => rows,
    createSchedule: async (body: unknown) => {
      const row = { id: "n", enabled: true, ...(body as { prompt: string }) };
      rows.push(row);
      return row;
    },
    updateSchedule: async (_id: string, patch: unknown) => {
      patches.push(patch);
      return Object.assign(rows[0]!, patch);
    },
  };
  const config = parseSummarizerConfig(undefined);
  const run = (args: string) => scheduleDaily(fake, config, daemon, statePath, "default", args);

  assert.match(await run(""), /03:00/);
  await run("");
  assert.equal(patches.length, 0);
  rows[0]!.enabled = false;
  await run("");
  assert.deepEqual(patches, [{ enabled: true }]);
  assert.match(await run("11am"), /11:00/);
  assert.equal(rows.length, 1);

  rows.length = 0;
  await ensureSchedules(fake, config, daemon, statePath);
  assert.equal(rows.length, 0, "a deleted schedule stays deleted on launch");
  rmSync(dir, { recursive: true, force: true });
});

test("the config sets when a new schedule runs, or that none is created", async () => {
  const dir = mkdtempSync(join(tmpdir(), "summarizer-"));
  const statePath = join(dir, "state.json");
  const created: Array<{ triggers: Array<{ expression: string }> }> = [];
  const fake = {
    schedules: async (): Promise<ScheduleRow[]> => [],
    createSchedule: async (body: unknown) => {
      created.push(body as (typeof created)[number]);
      return { id: "n", prompt: "" };
    },
  };
  await ensureSchedules(fake, parseSummarizerConfig('{"schedule":false}'), daemon, statePath);
  assert.equal(created.length, 0);
  await ensureSchedules(fake, parseSummarizerConfig('{"schedule":"12am"}'), daemon, statePath);
  assert.equal(created[0]!.triggers[0]!.expression, "0 0 * * *");
  await ensureSchedules(fake, parseSummarizerConfig('{"schedule":"12am"}'), daemon, statePath);
  assert.equal(created.length, 2, "a named time recreates a missing schedule");
  await ensureSchedules(fake, parseSummarizerConfig(undefined), daemon, statePath);
  assert.equal(created.length, 2);
  assert.throws(() => parseSummarizerConfig('{"schedule":"noon"}'), /"schedule" must be/);
  rmSync(dir, { recursive: true, force: true });
});

test("readWindow takes hours, days, weeks and a month, up to 30 days", () => {
  const days = (text: string) => (readWindow(text)?.ms ?? 0) / (24 * 60 * 60 * 1000);
  assert.deepEqual(["", "12h", "3d", "1w", "4W", "1m"].map(days), [1, 0.5, 3, 7, 28, 30]);
  assert.equal(readWindow("24h")?.label, "24h");
  for (const bad of ["0d", "31d", "5w", "2m", "1y", "3"]) {
    assert.equal(readWindow(bad), undefined, bad);
  }
});
