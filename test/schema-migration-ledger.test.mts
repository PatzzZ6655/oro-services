import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import {
  assertCanRecordMigration,
  assertMigrationLedgerVerified,
  buildSchemaMigrationRegistration,
  computeMigrationChecksum,
  listMigrationSqlFilenames,
  MigrationLedgerError,
  planExecutedLedgerRegistrations,
  readMigrationSqlFiles,
  SCHEMA_MIGRATIONS_INSERT_SQL,
  verifyMigrationLedger,
} from "@/lib/platform/migrations/ledger";

const ledgerMigrationName = "063_schema_migration_ledger.sql";
const ledgerMigration = readFileSync(new URL(`../db/migrations/${ledgerMigrationName}`, import.meta.url), "utf8");
const migrateSource = readFileSync(new URL("../src/lib/platform/parallel/migrate.ts", import.meta.url), "utf8");

const sampleSql = "CREATE TABLE IF NOT EXISTS platform.example (id text);\n";
const sampleChecksum = computeMigrationChecksum(sampleSql);
const otherChecksum = computeMigrationChecksum(`${sampleSql}-- changed\n`);

test("computeMigrationChecksum is deterministic SHA-256 lowercase hex", () => {
  const first = computeMigrationChecksum(sampleSql);
  const second = computeMigrationChecksum(sampleSql);
  const fromBuffer = computeMigrationChecksum(Buffer.from(sampleSql, "utf8"));
  assert.equal(first, second);
  assert.equal(first, fromBuffer);
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(first, createHash("sha256").update(sampleSql, "utf8").digest("hex"));
  assert.equal(
    computeMigrationChecksum(""),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
  assert.notEqual(first, otherChecksum);
});

test("verifyMigrationLedger classifies unrecorded files as pending and never invents applied rows", () => {
  const result = verifyMigrationLedger(
    [
      { migrationId: "001_jobs.sql", content: "SELECT 1;" },
      { migrationId: "002_drawings.sql", checksum: sampleChecksum },
    ],
    [],
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.alreadyApplied, []);
  assert.deepEqual(
    result.pending.map((row) => row.migrationId),
    ["001_jobs.sql", "002_drawings.sql"],
  );
  assert.equal(result.pending[1]?.checksum, sampleChecksum);
  assert.deepEqual(result.conflicts, []);
});

test("verifyMigrationLedger treats same migration_id and checksum as already_applied", () => {
  const result = verifyMigrationLedger(
    [{ migrationId: "063_schema_migration_ledger.sql", content: ledgerMigration }],
    [{
      migrationId: "063_schema_migration_ledger.sql",
      checksum: computeMigrationChecksum(ledgerMigration),
    }],
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.pending, []);
  assert.equal(result.alreadyApplied.length, 1);
  assert.equal(result.alreadyApplied[0]?.migrationId, "063_schema_migration_ledger.sql");
});

test("verifyMigrationLedger fails closed on same migration_id with a different checksum", () => {
  const result = verifyMigrationLedger(
    [{ migrationId: "010_contacts_google_grant.sql", checksum: sampleChecksum }],
    [{ migrationId: "010_contacts_google_grant.sql", checksum: otherChecksum }],
  );
  assert.equal(result.ok, false);
  if (result.ok) throw new Error("expected checksum mismatch");
  assert.equal(result.reason, "checksum_mismatch");
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0]?.migrationId, "010_contacts_google_grant.sql");
  assert.equal(result.conflicts[0]?.recordedChecksum, otherChecksum);
  assert.equal(result.conflicts[0]?.fileChecksum, sampleChecksum);
  assert.throws(
    () => assertMigrationLedgerVerified(result),
    (error: unknown) => error instanceof MigrationLedgerError && error.code === "checksum_mismatch",
  );
});

test("verifyMigrationLedger hard-errors on duplicate input IDs and empty or invalid inputs", () => {
  assert.throws(
    () => verifyMigrationLedger(
      [
        { migrationId: "001_jobs.sql", checksum: sampleChecksum },
        { migrationId: "001_jobs.sql", checksum: sampleChecksum },
      ],
      [],
    ),
    (error: unknown) => error instanceof MigrationLedgerError && error.code === "duplicate_migration_id",
  );
  assert.throws(
    () => verifyMigrationLedger([{ migrationId: "", checksum: sampleChecksum }], []),
    (error: unknown) => error instanceof MigrationLedgerError && error.code === "invalid_migration_id",
  );
  assert.throws(
    () => verifyMigrationLedger([{ migrationId: "../001_jobs.sql", checksum: sampleChecksum }], []),
    (error: unknown) => error instanceof MigrationLedgerError && error.code === "invalid_migration_id",
  );
  assert.throws(
    () => verifyMigrationLedger([{ migrationId: "001_jobs.sql", checksum: "ABC" }], []),
    (error: unknown) => error instanceof MigrationLedgerError && error.code === "malformed_checksum",
  );
  assert.throws(
    () => verifyMigrationLedger([{ migrationId: "001_jobs.sql", checksum: sampleChecksum.toUpperCase() }], []),
    (error: unknown) => error instanceof MigrationLedgerError && error.code === "malformed_checksum",
  );
  assert.throws(
    () => verifyMigrationLedger([{ migrationId: "001_jobs.sql" }], []),
    (error: unknown) => error instanceof MigrationLedgerError && error.code === "malformed_checksum",
  );
  assert.throws(
    () => verifyMigrationLedger(
      [{ migrationId: "001_jobs.sql", content: sampleSql, checksum: otherChecksum }],
      [],
    ),
    (error: unknown) => error instanceof MigrationLedgerError && error.code === "malformed_checksum",
  );
  assert.throws(
    () => verifyMigrationLedger([], [{ migrationId: "001_jobs.sql", checksum: "not-a-checksum" }]),
    (error: unknown) => error instanceof MigrationLedgerError && error.code === "malformed_checksum",
  );

  const empty = verifyMigrationLedger([], []);
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.pending, []);
  assert.deepEqual(empty.alreadyApplied, []);
});

test("ledger registration is idempotent, refuses checksum changes, and does not fabricate unexecuted rows", () => {
  assert.match(SCHEMA_MIGRATIONS_INSERT_SQL, /platform\.register_schema_migration/);
  assert.throws(
    () => buildSchemaMigrationRegistration({
      migrationId: "001_jobs.sql",
      checksum: sampleChecksum,
      appliedBy: "a2-pr-1-unit-test",
    }),
    (error: unknown) => error instanceof MigrationLedgerError && error.code === "unexecuted_registration",
  );

  const insert = buildSchemaMigrationRegistration({
    migrationId: "001_jobs.sql",
    checksum: sampleChecksum,
    appliedBy: "a2-pr-1-unit-test",
    notes: "executed in unit test",
    recorded: [],
    executed: true,
  });
  assert.ok(insert);
  assert.deepEqual(insert.params, ["001_jobs.sql", sampleChecksum, "a2-pr-1-unit-test", "executed in unit test"]);

  const skipped = buildSchemaMigrationRegistration({
    migrationId: "001_jobs.sql",
    checksum: sampleChecksum,
    appliedBy: "a2-pr-1-unit-test",
    recorded: [{ migrationId: "001_jobs.sql", checksum: sampleChecksum }],
    executed: true,
  });
  assert.equal(skipped, null);
  assert.equal(
    assertCanRecordMigration("001_jobs.sql", sampleChecksum, [{ migrationId: "001_jobs.sql", checksum: sampleChecksum }]),
    "skip",
  );
  assert.throws(
    () => assertCanRecordMigration("001_jobs.sql", sampleChecksum, [{ migrationId: "001_jobs.sql", checksum: otherChecksum }]),
    (error: unknown) => error instanceof MigrationLedgerError && error.code === "checksum_mismatch",
  );
  assert.throws(
    () => buildSchemaMigrationRegistration({
      migrationId: "001_jobs.sql",
      checksum: sampleChecksum,
      appliedBy: "postgres://user:secret@host/db",
      executed: true,
    }),
    (error: unknown) => error instanceof MigrationLedgerError && error.code === "invalid_applied_by",
  );
  assert.throws(
    () => buildSchemaMigrationRegistration({
      migrationId: "002_drawings.sql",
      checksum: sampleChecksum,
      appliedBy: "a2-pr-1-unit-test",
      executed: false,
    }),
    (error: unknown) => error instanceof MigrationLedgerError && error.code === "unexecuted_registration",
  );

  const plan = planExecutedLedgerRegistrations({
    files: [
      { migrationId: "001_jobs.sql", checksum: sampleChecksum },
      { migrationId: "002_drawings.sql", checksum: otherChecksum },
    ],
    recorded: [],
    executedMigrationIds: ["001_jobs.sql"],
    appliedBy: "batch-063-ledger",
  });
  assert.deepEqual(plan.inserts.map((row) => row.migrationId), ["001_jobs.sql"]);
  assert.equal(plan.inserts.some((row) => row.migrationId === "002_drawings.sql"), false);
  assert.deepEqual(plan.skippedAlreadyApplied, []);
});

test("read-only migration directory helper lists SQL files without executing them", () => {
  const names = listMigrationSqlFilenames();
  assert.equal(names.includes("062_document_sweep_executions.sql"), true);
  assert.equal(names.includes(ledgerMigrationName), true);
  const files = readMigrationSqlFiles();
  const ledger = files.find((file) => file.migrationId === ledgerMigrationName);
  assert.ok(ledger);
  assert.equal(ledger.checksum, computeMigrationChecksum(ledgerMigration));
  assert.equal(files.every((file) => /^[0-9a-f]{64}$/.test(file.checksum)), true);
});

test("063_schema_migration_ledger.sql is the next additive ledger migration", () => {
  const names = readdirSync(new URL("../db/migrations/", import.meta.url)).filter((name) => name.endsWith(".sql"));
  const numbered = names
    .map((name) => Number.parseInt(name.slice(0, 3), 10))
    .filter((value) => Number.isFinite(value));
  assert.equal(Math.max(...numbered.filter((value) => value < 63)), 62);
  assert.equal(names.includes(ledgerMigrationName), true);
  assert.equal(names.filter((name) => name.startsWith("063_")).length, 1);

  assert.match(ledgerMigration, /CREATE TABLE IF NOT EXISTS platform\.schema_migrations/);
  assert.match(ledgerMigration, /migration_id text PRIMARY KEY/);
  assert.match(ledgerMigration, /checksum text NOT NULL/);
  assert.match(ledgerMigration, /checksum ~ '\^\[0-9a-f\]\{64\}\$'/);
  assert.match(ledgerMigration, /applied_at timestamptz NOT NULL DEFAULT now\(\)/);
  assert.match(ledgerMigration, /applied_by text NOT NULL/);
  assert.match(ledgerMigration, /notes text/);
  assert.match(ledgerMigration, /CREATE OR REPLACE FUNCTION platform\.schema_migrations_reject_mutation/);
  assert.match(ledgerMigration, /schema_migrations_append_only/);
  assert.match(ledgerMigration, /BEFORE UPDATE OR DELETE ON platform\.schema_migrations/);
  assert.match(ledgerMigration, /pg_trigger/);
  assert.match(ledgerMigration, /append-only/);
  assert.match(ledgerMigration, /never production/);
  assert.match(ledgerMigration, /does not apply it to Neon/);
  assert.doesNotMatch(ledgerMigration, /\bDROP\b/i);
  assert.match(ledgerMigration, /register_schema_migration/);
  assert.doesNotMatch(ledgerMigration, /INSERT INTO platform\.schema_migrations \(\s*migration_id[\s\S]*VALUES\s*\(\s*'0/i);
});

test("auto-migration list still excludes 055-062 and the new 063 ledger file", async () => {
  const filesBlock = migrateSource.match(/const files = \[([\s\S]*?)\];/);
  assert.ok(filesBlock, "migrate.ts must keep an explicit auto-migration files list");
  const listed = [...filesBlock[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  const forbidden = [
    "055_service_catalogue.sql",
    "056_email_outbox_invoice_lifecycle.sql",
    "057_online_quotations.sql",
    "058_booking_cards.sql",
    "059_plumbing_reports.sql",
    "060_workbench_intelligence.sql",
    "061_document_sweep_register.sql",
    "062_document_sweep_executions.sql",
    "063_schema_migration_ledger.sql",
  ];
  for (const name of forbidden) {
    assert.equal(listed.includes(name), false, `${name} must not be auto-migrated`);
    assert.equal(migrateSource.includes(name), false, `${name} must not appear in migrate.ts`);
  }
  for (const name of listed) {
    const prefix = name.slice(0, 3);
    assert.equal(prefix >= "055" && prefix <= "063", false, `${name} is outside the allowed auto-migration set`);
  }

  const migrate = await import("@/lib/platform/parallel/migrate");
  assert.equal(typeof migrate.applyPlatformMigrations, "function");
});
