import assert from "node:assert/strict";
import test from "node:test";
import {
  createDriveSweepAdapter,
  createGmailSweepAdapter,
  createSampleSweepAdapter,
  readSweepAdapter,
} from "@/lib/platform/sweep/adapters";
import { runSweepScan, resetSweepSnapshot } from "@/lib/platform/sweep/handle";

test("sweep adapters stay read-only and fall back to sample items without credentials", async () => {
  const emptyEnv = {} as NodeJS.ProcessEnv;
  const gmail = createGmailSweepAdapter({ account: "work", env: emptyEnv });
  const drive = createDriveSweepAdapter({ env: emptyEnv });
  assert.equal(gmail.configured, false);
  assert.equal(drive.configured, false);
  assert.equal("upload" in gmail, false);
  assert.equal("move" in drive, false);
  assert.equal("delete" in drive, false);

  const sample = await readSweepAdapter(gmail, createSampleSweepAdapter("gmail_work"));
  assert.equal(sample.status, "sample");
  assert.equal(sample.writesExternal, false);
  assert.equal(sample.items.every((item) => item.sourceType === "gmail_attachment"), true);
});

test("read-only scan classifies sample preview items without writing", async () => {
  resetSweepSnapshot();
  const snapshot = await runSweepScan({});
  assert.equal(snapshot.readOnly, true);
  assert.equal(snapshot.writesExternal, false);
  assert.equal(snapshot.writesDatabase, false);
  assert.equal(snapshot.movesFiles, false);
  assert.equal(snapshot.uploadsFiles, false);
  assert.equal(snapshot.deletesFiles, false);
  assert.equal(snapshot.banner, "Read-Only Sweep (Suggestions Only — Zero Moves / Uploads)");
  assert.equal(snapshot.items.length > 0, true);
  assert.equal(snapshot.items.some((item) => item.suggestedDestination === "box_personal"), true);
  assert.equal(snapshot.items.some((item) => item.dedupeStatus === "exact_duplicate"), true);
  assert.equal(snapshot.items.some((item) => item.dedupeStatus === "candidate_new_version"), true);
});
