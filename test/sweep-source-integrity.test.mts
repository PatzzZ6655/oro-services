import assert from "node:assert/strict";
import test from "node:test";
import { readSweepAdapter } from "@/lib/platform/sweep/adapters";
import { classifySweepItems } from "@/lib/platform/sweep/classify";
import { createDryRunDestinationAdapter, sha256Bytes } from "@/lib/platform/sweep/destinations";
import { createMemorySweepExecutionLedger, executeSweepCopy, isolationBlockReason } from "@/lib/platform/sweep/executor";

const bytes = new TextEncoder().encode("synthetic archive fixture");
const sha = sha256Bytes(bytes);
const [item] = classifySweepItems([{
  sourceType: "google_drive_file", sourceAccount: "demo@example.test", externalId: "fixture-1",
  filename: "Emoro-company-registration.pdf", mimeType: "application/pdf", sizeBytes: bytes.length,
  contentSha256: sha,
}]);
const source = { filename: item.filename, sha256: sha, bytes };

test("configured source failures never fall back to demo documents or expose provider errors", async () => {
  let fallback = 0;
  const r = await readSweepAdapter({ source: "google_drive", configured: true, async listItems() { throw new Error("private error"); } }, {
    source: "google_drive", configured: true, async listItems() { fallback++; return []; },
  });
  assert.deepEqual(r.items, []);
  assert.equal(r.status, "error");
  assert.equal(fallback, 0);
  assert.doesNotMatch(r.error, /private error/);
});

test("missing, wrong, mismatched or wrong-size source bytes are blocked before copy", async () => {
  for (const candidate of [undefined, { ...source, bytes: undefined }, { ...source, bytes: new Uint8Array(bytes.length) }, { ...source, bytes: new Uint8Array() }, { ...source, sha256: "0".repeat(64) }, { ...source, filename: "other.pdf" }]) {
    const adapter = createDryRunDestinationAdapter();
    const record = await executeSweepCopy({ item, source: candidate, approvedBy: "demo@example.test", destinationAdapter: adapter, ledger: createMemorySweepExecutionLedger() });
    assert.equal(record.status, "blocked");
    assert.equal(record.verifiedMatch, false);
    assert.equal(adapter.listPaths().length, 0);
  }
});

test("an enabled flag or caller opt-in cannot activate legacy non-durable execution", async () => {
  const adapter = createDryRunDestinationAdapter();
  const record = await executeSweepCopy({ item, source, approvedBy: "demo@example.test", mode: "live", liveOptIn: true, liveAdapter: adapter, ledger: createMemorySweepExecutionLedger() });
  assert.equal(record.status, "blocked");
  assert.equal(adapter.listPaths().length, 0);
});

test("caller idempotency key variations cannot replay same preview", async () => {
  const adapter = createDryRunDestinationAdapter();
  const ledger = createMemorySweepExecutionLedger();
  const first = await executeSweepCopy({ item, source, approvedBy: "demo@example.test", idempotencyKey: "one", destinationAdapter: adapter, ledger });
  assert.equal(first.status, "registered");
  const second = await executeSweepCopy({ item, source, approvedBy: "demo@example.test", idempotencyKey: "two", destinationAdapter: adapter, ledger });
  assert.equal(second.status, "blocked");
  assert.equal(adapter.listPaths().length, 1);
});


test("unidentified vehicle classification cannot be manually redirected to personal Box",()=>{
 const [vehicle]=classifySweepItems([{sourceType:"google_drive_file",sourceAccount:"demo@example.test",externalId:"vehicle-fixture",filename:"1ZZ2ZZ.pdf",sizeBytes:bytes.length,mimeType:"application/pdf",contentSha256:sha}]);
 assert.equal(vehicle.suggestedDestination,"manual_review");assert.match(isolationBlockReason(vehicle,"box_personal"),/Box personal/);
});
