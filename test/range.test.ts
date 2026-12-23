import { strict as assert } from "node:assert";
import { test } from "node:test";
import { boundsOf, formatRange } from "../src/range.js";

const DAY = 24 * 60 * 60 * 1000;
// December 2026: the 22nd is a Tuesday.
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

test("bounds cover every span", () => {
  assert.deepEqual(boundsOf([[5, 9], [1, 3], [4, 6]]), [1, 9]);
  assert.equal(boundsOf([]), undefined);
});

test("a day window shows times, with weekdays when days differ", () => {
  assert.equal(formatRange(at(22, 9, 5), at(22, 15), DAY, false), "9:05am-3pm");
  assert.equal(formatRange(at(22, 0), at(22, 12), DAY, false), "12am-12pm");
  assert.equal(formatRange(at(22, 9), at(22, 9), DAY, false), "9am");
  assert.equal(formatRange(at(22, 16), at(22, 18), DAY, true), "Tue 4pm-6pm");
  assert.equal(formatRange(at(22, 16), at(23, 11), DAY, true), "Tue 4pm - Wed 11am");
});

test("longer windows show days, then dates", () => {
  assert.equal(formatRange(at(21, 9), at(24, 15), 7 * DAY, true), "Mon - Thu");
  assert.equal(formatRange(at(3, 9), at(24, 15), 30 * DAY, true), "Dec 3 - Dec 24");
});
