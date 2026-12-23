import { strict as assert } from "node:assert";
import { test } from "node:test";
import { activeSpans, duration, formatDuration, shareTime } from "../src/activity.js";
import { History } from "./helpers.js";

const MIN = 60_000;

test("active time skips breaks and summarizer commands", () => {
  const history = new History()
    .prompt("work", 0)
    .done(5 * MIN)
    .prompt("more", 8 * MIN)
    .done(9 * MIN)
    .prompt("after lunch", 60 * MIN)
    .done(62 * MIN)
    .prompt("/hydra summarizer", 63 * MIN)
    .done(68 * MIN);
  assert.equal(formatDuration(duration(activeSpans(history.entries))), "~11m");
  assert.equal(formatDuration(duration(activeSpans(history.entries, 30 * MIN))), "~2m");
});

test("overlapping time is divided between sessions", () => {
  assert.deepEqual(shareTime([[[0, 10]], [[5, 15]], []]), [7.5, 7.5, 0]);
});

test("durations read as hours and minutes", () => {
  assert.equal(formatDuration(0), "");
  assert.equal(formatDuration(1000), "<1m");
  assert.equal(formatDuration(65 * MIN), "~1h 5m");
  assert.equal(formatDuration(120 * MIN), "~2h");
});
