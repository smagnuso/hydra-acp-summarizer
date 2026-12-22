import { strict as assert } from "node:assert";
import { test } from "node:test";
import { capped, dailyReplies, realTurns, renderSession, summarizerArgs } from "../src/render.js";
import { History } from "./helpers.js";

test("summarizerArgs recognizes every way of typing the command", () => {
  assert.equal(summarizerArgs("/hydra summarizer"), "");
  assert.equal(summarizerArgs("/hydra hydra-acp-summarizer sessions"), "sessions");
  assert.equal(summarizerArgs("/summarizer sessions"), "sessions");
  assert.equal(summarizerArgs("/hydra summarizers"), undefined);
  assert.equal(summarizerArgs("please run /hydra summarizer"), undefined);
});

test("render keeps the final answer and tool stubs, not narration or command turns", () => {
  const h = new History()
    .prompt("fix the bug")
    .say("Let me look.")
    .add({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "secret thought" } })
    .add({ sessionUpdate: "tool_call", toolCallId: "a", title: "Terminal" })
    .add({ sessionUpdate: "tool_call_update", toolCallId: "a", title: "ls", status: "failed" })
    .add({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" })
    .say("Fixed it.")
    .done()
    .prompt("/hydra summarizer")
    .say("**Goal:** x", undefined, true)
    .done();
  const out = renderSession(realTurns(h.entries), 10_000);
  assert.equal(out, "## User\nfix the bug\n- tool: ls (failed)\n## Agent\nFixed it.");
});

test("a session holding only summarizer commands has no real turns", () => {
  const h = new History().prompt("/hydra summarizer").say("reply", undefined, true).done();
  assert.deepEqual(realTurns(h.entries), []);
});

test("capped keeps the head and the most recent blocks within the limit", () => {
  const out = capped("head", ["a".repeat(50), "b".repeat(50), "c".repeat(50)], 120);
  assert.match(out, /^head\n\n\(earlier turns omitted\)/);
  assert.ok(!out.includes("aaa"));
  assert.ok(out.endsWith("c".repeat(50)));
});

test("dailyReplies returns only one-day sessions replies", () => {
  const h = new History()
    .prompt("/hydra summarizer sessions")
    .say("\nDaily summary, last 24h (1 session)\n", undefined, true)
    .done()
    .prompt("/hydra summarizer sessions 7d")
    .say("Session summary, last 7d", undefined, true)
    .done()
    .prompt("/hydra summarizer")
    .say("rollup text", undefined, true)
    .done();
  assert.deepEqual(dailyReplies(h.entries), ["Daily summary, last 24h (1 session)"]);
});
