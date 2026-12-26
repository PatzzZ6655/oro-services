import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { classifySweepItems } from "@/lib/platform/sweep/classify";
import {
  assertNonDestructiveDestinationAdapter,
  createDryRunDestinationAdapter,
  joinDestinationPath,
} from "@/lib/platform/sweep/destinations";
import {
  createMemorySweepExecutionLedger,
  executeSweepBatch,
  executeSweepCopy,
} from "@/lib/platform/sweep/executor";
import { sha256Hex } from "@/lib/platform/quotes/online/hash";
import { sampleSweepBytesFor, sampleSweepItems } from "@/lib/platform/sweep/sample";
import type { SweepClassifiedItem } from "@/lib/platform/sweep/types";
import type { SweepDestinationAdapter } from "@/lib/platform/sweep/destinations";

function classifiedSample(): SweepClassifiedItem[] {
  return classifySweepItems(sampleSweepItems());
}

function itemNamed(filename: string, dedupe?: SweepClassifiedItem["dedupeStatus"]): SweepClassifiedItem {
  const item = classifiedSample().find((row) => row.filename === filename && (!dedupe || row.dedupeStatus === dedupe));
  assert.ok(item, `missing sample item ${filename}`);
  return item;
}

function sourceFor(item: SweepClassifiedItem) {
  return {
    filename: item.filename,
    sha256: item.contentSha256,
    bytes: sampleSweepBytesFor(item.sourceKey),
  };
}

test("happy path Copy → Verify SHA-256 → Register never deletes, moves, or overwrites", async () => {
  const item = itemNamed("Emoro-ASIC-company-registration.pdf");
  const adapter = createDryRunDestinationAdapter();
  const ledger = createMemorySweepExecutionLedger();
  const calls: string[] = [];
  const wrapped: SweepDestinationAdapter = {
    exists(path) {
      calls.push("exists");
      return adapter.exists(path);
    },
    copyFile(source, targetPath) {
      calls.push("copyFile");
      return adapter.copyFile(source, targetPath);
    },
    readSha256(targetPath) {
      calls.push("readSha256");
      return adapter.readSha256(targetPath);
    },
  };

  const result = await executeSweepCopy({
    item,
    source: sourceFor(item),
    approvedBy: "pat.z@orosvc.com",
    destinationAdapter: wrapped,
    ledger,
  });

  assert.equal(result.status, "registered");
  assert.equal(result.verifiedMatch, true);
  assert.equal(result.mode, "dry_run");
  assert.equal(result.copiedSha256, item.contentSha256);
  assert.equal(result.sourceSha256, item.contentSha256);
  assert.equal(result.resolvedFilename, item.filename);
  assert.equal("delete" in wrapped, false);
  assert.equal("move" in wrapped, false);
  assert.equal("overwrite" in wrapped, false);
  assert.deepEqual(calls.filter((name) => name === "copyFile"), ["copyFile"]);
  assert.equal(calls.includes("delete"), false);
  assert.equal(calls.includes("move"), false);
  assert.equal(calls.includes("overwrite"), false);
  assertNonDestructiveDestinationAdapter(adapter);
});

test("hash mismatch during verification fails closed and never registers", async () => {
  const item = itemNamed("Emporo-plumbing-licence.pdf");
  const inner = createDryRunDestinationAdapter();
  const adapter: SweepDestinationAdapter = {
    exists: (path) => inner.exists(path),
    copyFile: (source, targetPath) => inner.copyFile(source, targetPath),
    readSha256: () => "0".repeat(64),
  };
  const ledger = createMemorySweepExecutionLedger();
  const result = await executeSweepCopy({
    item,
    source: sourceFor(item),
    approvedBy: "pat.z@orosvc.com",
    destinationAdapter: adapter,
    ledger,
  });
  assert.equal(result.status, "failed");
  assert.equal(result.verifiedMatch, false);
  assert.notEqual(result.status, "registered");
  assert.match(result.errorMessage, /SHA-256 did not match/);
});

test("candidate new version gets a deterministic suffix instead of overwriting", async () => {
  const item = itemNamed("victorian-driver-licence.pdf", "candidate_new_version");
  const existingPath = joinDestinationPath(item.suggestedFolderPath, item.filename);
  const adapter = createDryRunDestinationAdapter([
    { path: existingPath, sha256: sha256Hex("driver-licence-v1") },
  ]);
  const ledger = createMemorySweepExecutionLedger();
  const result = await executeSweepCopy({
    item,
    source: sourceFor(item),
    approvedBy: "pat.z@orosvc.com",
    explicitSensitiveApproval: true,
    destinationAdapter: adapter,
    ledger,
  });
  assert.equal(result.status, "registered");
  assert.equal(result.verifiedMatch, true);
  assert.notEqual(result.resolvedFilename, item.filename);
  assert.match(result.resolvedFilename, /_v2_[a-f0-9]{8}\.pdf$/);
  assert.equal(await adapter.exists(existingPath), true);
  assert.equal(await adapter.readSha256(existingPath), sha256Hex("driver-licence-v1"));
});

test("exact duplicates and repeated idempotency keys are blocked", async () => {
  const duplicate = classifiedSample().find((row) => row.dedupeStatus === "exact_duplicate");
  assert.ok(duplicate);
  const adapter = createDryRunDestinationAdapter();
  const ledger = createMemorySweepExecutionLedger();
  const blockedDuplicate = await executeSweepCopy({
    item: duplicate,
    source: sourceFor(duplicate),
    approvedBy: "pat.z@orosvc.com",
    explicitSensitiveApproval: true,
    destinationAdapter: adapter,
    ledger,
  });
  assert.equal(blockedDuplicate.status, "blocked");
  assert.match(blockedDuplicate.blockReason, /duplicate/i);
  assert.equal(adapter.listPaths().length, 0);

  const item = itemNamed("Emoro-ASIC-company-registration.pdf");
  const first = await executeSweepCopy({
    item,
    source: sourceFor(item),
    approvedBy: "pat.z@orosvc.com",
    idempotencyKey: "sweep-once",
    destinationAdapter: adapter,
    ledger,
  });
  assert.equal(first.status, "registered");
  const second = await executeSweepCopy({
    item,
    source: sourceFor(item),
    approvedBy: "pat.z@orosvc.com",
    idempotencyKey: "sweep-once",
    destinationAdapter: adapter,
    ledger,
  });
  assert.equal(second.status, "blocked");
  assert.match(second.blockReason, /idempotency key/i);
  assert.equal(adapter.listPaths().length, 1);
});

test("sensitive documents stay blocked without explicit per-item confirmation", async () => {
  const passport = itemNamed("expired-chinese-passport.pdf", "new");
  assert.equal(passport.sensitiveRequiresManual, true);
  const adapter = createDryRunDestinationAdapter();
  const ledger = createMemorySweepExecutionLedger();
  const blocked = await executeSweepCopy({
    item: passport,
    source: sourceFor(passport),
    approvedBy: "pat.z@orosvc.com",
    destinationAdapter: adapter,
    ledger,
  });
  assert.equal(blocked.status, "blocked");
  assert.match(blocked.blockReason, /Sensitive documents require explicit per-item confirmation/);

  const batch = await executeSweepBatch([
    {
      item: passport,
      source: sourceFor(passport),
      approvedBy: "pat.z@orosvc.com",
      destinationAdapter: adapter,
      ledger: createMemorySweepExecutionLedger(),
    },
    {
      item: itemNamed("Emoro-ASIC-company-registration.pdf"),
      source: sourceFor(itemNamed("Emoro-ASIC-company-registration.pdf")),
      approvedBy: "pat.z@orosvc.com",
      destinationAdapter: adapter,
      ledger: createMemorySweepExecutionLedger(),
    },
  ]);
  assert.equal(batch[0]?.status, "blocked");
  assert.equal(batch[1]?.status, "registered");

  const retryLedger = createMemorySweepExecutionLedger();
  const blockedThenOpen = await executeSweepCopy({
    item: passport,
    source: sourceFor(passport),
    approvedBy: "pat.z@orosvc.com",
    destinationAdapter: adapter,
    ledger: retryLedger,
  });
  assert.equal(blockedThenOpen.status, "blocked");
  const confirmed = await executeSweepCopy({
    item: passport,
    source: sourceFor(passport),
    approvedBy: "pat.z@orosvc.com",
    explicitSensitiveApproval: true,
    destinationAdapter: adapter,
    ledger: retryLedger,
  });
  assert.equal(confirmed.status, "registered");
  assert.equal(confirmed.verifiedMatch, true);
});

test("manual override still cannot cross personal and company stores", async () => {
  const vehicle = itemNamed("2EX6YY-rego.pdf");
  const passport = itemNamed("expired-chinese-passport.pdf", "new");
  const adapter = createDryRunDestinationAdapter();

  const vehicleToBox = await executeSweepCopy({
    item: vehicle,
    source: sourceFor(vehicle),
    approvedBy: "pat.z@orosvc.com",
    approvedDestination: "box_personal",
    approvedFolderPath: "01_Identity_Visa_Citizenship",
    destinationAdapter: adapter,
    ledger: createMemorySweepExecutionLedger(),
  });
  assert.equal(vehicleToBox.status, "blocked");
  assert.match(vehicleToBox.blockReason, /Box personal/);

  const passportToDropbox = await executeSweepCopy({
    item: passport,
    source: sourceFor(passport),
    approvedBy: "pat.z@orosvc.com",
    approvedDestination: "dropbox_emoro",
    approvedFolderPath: "/Emoro Building/01_Company_Registration",
    explicitSensitiveApproval: true,
    destinationAdapter: adapter,
    ledger: createMemorySweepExecutionLedger(),
  });
  assert.equal(passportToDropbox.status, "blocked");
  assert.match(passportToDropbox.blockReason, /Dropbox company/);

  const otherVehicle = itemNamed("1FL4ID-rego.pdf");
  const emporoToBox = await executeSweepCopy({
    item: otherVehicle,
    source: sourceFor(otherVehicle),
    approvedBy: "pat.z@orosvc.com",
    approvedDestination: "box_personal",
    approvedFolderPath: "03_Tax_Super_SMSF",
    destinationAdapter: adapter,
    ledger: createMemorySweepExecutionLedger(),
  });
  assert.equal(emporoToBox.status, "blocked");
});

test("live mode fails closed without a server opt-in and live adapter", async () => {
  const item = itemNamed("BSBESB407-assessment.pdf");
  const result = await executeSweepCopy({
    item,
    source: sourceFor(item),
    approvedBy: "pat.z@orosvc.com",
    mode: "live",
    destinationAdapter: createDryRunDestinationAdapter(),
    ledger: createMemorySweepExecutionLedger(),
  });
  assert.equal(result.status, "blocked");
  assert.match(result.blockReason, /Live execution is blocked/);
});

test("destination adapters omit delete, move, and overwrite by design", () => {
  const adapter = createDryRunDestinationAdapter();
  const record = adapter as unknown as Record<string, unknown>;
  assert.equal(typeof record.delete, "undefined");
  assert.equal(typeof record.move, "undefined");
  assert.equal(typeof record.overwrite, "undefined");
  const source = readFileSync(new URL("../src/lib/platform/sweep/destinations.ts", import.meta.url), "utf8");
  assert.match(source, /exists\(path/);
  assert.match(source, /copyFile\(source, targetPath\)/);
  assert.match(source, /readSha256\(targetPath\)/);
  assert.equal(/\bdelete\(/.test(source), false);
  assert.equal(/\bmove\(/.test(source), false);
  assert.equal(/\boverwrite\(/.test(source), false);
});
