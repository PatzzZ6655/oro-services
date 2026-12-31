import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { withExclusiveAction } from "@/lib/jobs-app/action-gate";

test("immediate synchronous lock rejects duplicate clicks and releases after success or failure", async () => {
  const lock = { current: false };
  let calls = 0;
  let release!: () => void;
  const first = withExclusiveAction(lock, async () => {
    calls++;
    await new Promise<void>((resolve) => { release = resolve; });
  });
  assert.equal(lock.current, true);
  assert.equal(await withExclusiveAction(lock, async () => { calls++; }), false);
  assert.equal(calls, 1);
  release();
  assert.equal(await first, true);
  assert.equal(lock.current, false);
  await assert.rejects(withExclusiveAction(lock, async () => { throw new Error("fixture error"); }), /fixture error/);
  assert.equal(lock.current, false);
  assert.equal(await withExclusiveAction(lock, async () => { calls++; }), true);
  assert.equal(calls, 2);
});

test("status and quote mutation UI use the lock, release in finally, and surface send uncertainty", () => {
  const status = readFileSync(new URL("../src/components/jobs/status-catch-up.tsx", import.meta.url), "utf8");
  assert.match(status, /withExclusiveAction\(actionLock/);
  assert.match(status, /finally\s*\{\s*setBusy\(false\)/);
  assert.match(status, /perform\(\(\) => apply\(backwardTo, \[\], "redo"\)\)/);
  assert.match(status, /perform\(\(\) => apply\(backwardTo, \[\], "keep"\)\)/);
  assert.match(status, /completedMessageIds\.current\.has\(message\.id\)/);
  assert.match(status, /Send outcome uncertain\. Check Sent mail before retrying\./);
  const record = readFileSync(new URL("../src/components/jobs/job-record-screen.tsx", import.meta.url), "utf8");
  assert.match(record, /withExclusiveAction\(quoteActionLock/);
  assert.match(record, /finally\s*\{\s*setQuoteBusy\(""\)/);
  for (const mode of ["quoteDecision", "quoteAccept", "quoteMarkSent"]) {
    assert.match(record, new RegExp('updateQuote\\(quote, \\{ mode: "' + mode + '"'));
  }
});
