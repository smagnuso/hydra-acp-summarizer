import { strict as assert } from "node:assert";
import { test } from "node:test";
import { formatSpend, spendOf } from "../src/spend.js";
import { History } from "./helpers.js";

const usage = (used: number, amount: number) => ({
  sessionUpdate: "usage_update",
  used,
  cost: { amount, currency: "USD" },
});

test("spend counts cost deltas and context growth, ignoring compaction", () => {
  const history = new History()
    .add(usage(10_000, 1))
    .add(usage(50_000, 3))
    .add(usage(5_000, 3.5))
    .add(usage(8_000, 4));
  assert.equal(formatSpend(spendOf(history.entries)), "$4.00, 43k tokens");
  assert.equal(formatSpend(spendOf(history.entries, (e) => e.seq! > 2)), "$1.00, 3k tokens");
});

test("spend is empty without usage reports", () => {
  assert.equal(formatSpend(spendOf(new History().prompt("hi").done().entries)), "");
});
