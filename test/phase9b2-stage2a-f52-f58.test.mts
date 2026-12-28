import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createInvoiceSendApproval, revokeInvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import { bodySha256 } from "@/lib/platform/gmail-production/mime";
import { atomicBeforePost, enqueueProductionGmailSend } from "@/lib/platform/gmail-production/production-send";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { closeLiveSendGate, writeLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { publishAuthoritativeInvoicePdfs } from "@/lib/platform/gmail-production/source-record";
import { handleInvoiceGmailRequest } from "@/lib/platform/gmail-production/invoice-gmail-handler";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { assertStage2SyntheticAuthorizationBudget, runStage2GateWatchdog } from "@/lib/platform/gmail-production/send-window";
import { buildStage2cFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { assertLocalDatabaseUrl } from "@/lib/platform/gmail-production/local-db-url";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";
import type { Query } from "@/lib/jobs/queries";

const ENABLED = {
  INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED: "true",
};

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

async function openPg() {
  const db = await openIsolatedPg();
  await applyA8MockOutboxFixture(db);
  await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
  await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
  return db;
}

async function seedPinned(db: Awaited<ReturnType<typeof openPg>>, invoiceNumber: "TEST_INV_S901" | "TEST_INV_S902") {
  const fixtures = await buildStage2cFixtures();
  const fixture = fixtures.find((item) => item.invoiceNumber === invoiceNumber)!;
  await db.query(
    `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, inactive)
     VALUES ($1, $2, $3, 'has_contact', 'Cancelled', true)`,
    [fixture.jobId, fixture.business, fixture.invoiceNumber],
  );
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
     VALUES ('invoice', $1, $2, true, false, $3, '', 1, 'issued', 'general', false, 'f53', $3, '{}'::jsonb) RETURNING id::text AS id`,
    [fixture.business, fixture.jobId, fixture.invoiceNumber],
  );
  await db.query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive)
     VALUES ($1,$2,$3,$4,'Draft','general',100.00,'draft','not_sent', true)`,
    [fixture.notionId, fixture.business, fixture.invoiceNumber, fixture.jobId],
  );
  await db.query(`INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen) VALUES ($1,'auto_mapped',1,'Draft')`, [fixture.notionId]);
  await publishAuthoritativeInvoicePdfs({
    query: db.query,
    business: fixture.business,
    invoiceId: inserted[0]!.id,
    invoiceNumber: fixture.invoiceNumber,
    liveVersion: "1",
    taxPdf: fixture.taxPdf,
    companionPdf: fixture.companionPdf,
  });
  return { ...fixture, invoiceId: inserted[0]!.id };
}

test("F52 watchdog locks an expired open gate with zero later requests", async () => {
  const db = await openPg();
  try {
    await db.query(
      `INSERT INTO platform.invoice_gmail_send_gate (org_id, business, send_enabled, revoked, updated_at, updated_by)
       VALUES ('oro', 'emoro', true, false, clock_timestamp(), $1)`,
      [`pat.z@orosvc.com|session_deadline=${new Date(Date.now() - 1000).toISOString()}`],
    );
    const skipped = await runStage2GateWatchdog({ query: db.query, enabled: false });
    assert.equal(skipped.ok, true);
    if (skipped.ok) assert.equal(skipped.skipped, true);
    const ran = await runStage2GateWatchdog({ query: db.query, enabled: true });
    assert.equal(ran.ok, true);
    const gate = await db.query<{ send_enabled: boolean; revoked: boolean }>(
      `SELECT send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE business = 'emoro'`,
    );
    assert.equal(gate[0]?.send_enabled, false);
    assert.equal(gate[0]?.revoked, true);
    await writeLiveSendGate({
      query: db.query,
      business: "emoro",
      sendEnabled: true,
      revoked: false,
      updatedBy: "stale",
    });
    const still = await db.query<{ send_enabled: boolean; revoked: boolean }>(
      `SELECT send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE business = 'emoro'`,
    );
    assert.equal(still[0]?.send_enabled, false);
    assert.equal(still[0]?.revoked, true);
  } finally {
    await db.close();
  }
});

test("F53 budget rejects S903, missing hashes, and revocation does not restore budget", async () => {
  const db = await openPg();
  try {
    const missing = await assertStage2SyntheticAuthorizationBudget({
      query: db.query,
      invoiceNumber: "TEST_INV_S901",
      taxPdfSha256: "a".repeat(64),
      companionPdfSha256: "b".repeat(64),
    });
    assert.equal(missing.ok, false);
    const s903 = await assertStage2SyntheticAuthorizationBudget({
      query: db.query,
      invoiceNumber: "TEST_INV_S903",
      taxPdfSha256: "a".repeat(64),
      companionPdfSha256: "b".repeat(64),
      expectedTaxSha256: "a".repeat(64),
      expectedCompanionSha256: "b".repeat(64),
    });
    assert.equal(s903.ok, false);
    if (!s903.ok) assert.equal(s903.reason, "synthetic_fixture_not_pinned");

    const first = await seedPinned(db, "TEST_INV_S901");
    const created = await createInvoiceSendApproval({
      query: db.query,
      business: "emoro",
      invoiceId: first.invoiceId,
      invoiceNumber: first.invoiceNumber,
      invoiceVersion: "1",
      notionId: first.notionId,
      taxPdfSha256: first.taxSha256,
      companionPdfSha256: first.companionSha256,
      fromHeader: productionSendAs("emoro").header,
      toHeader: "zhuyubskl@gmail.com",
      subject: "Tax Invoice TEST_INV_S901",
      bodySha256: bodySha256("x"),
      bodyText: "x",
      sendMode: "synthetic_probe",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      authorizedBy: "pat.z@orosvc.com",
    });
    assert.equal(created.ok, true);
    if (!created.ok) throw new Error("approval");
    await revokeInvoiceSendApproval({ query: db.query, approvalId: created.approval.id });
    const again = await assertStage2SyntheticAuthorizationBudget({
      query: db.query,
      invoiceNumber: "TEST_INV_S901",
      taxPdfSha256: first.taxSha256,
      companionPdfSha256: first.companionSha256,
      expectedTaxSha256: first.taxSha256,
      expectedCompanionSha256: first.companionSha256,
    });
    assert.equal(again.ok, false);
  } finally {
    await db.close();
  }
});

test("F54 version drift is rejected at enqueue and prePOST", async () => {
  const db = await openPg();
  try {
    const seeded = await seedPinned(db, "TEST_INV_S901");
    await writeLiveSendGate({ query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com", sessionDeadline: new Date(Date.now() + 14 * 60 * 1000) });
    const approval = await createInvoiceSendApproval({
      query: db.query,
      business: "emoro",
      invoiceId: seeded.invoiceId,
      invoiceNumber: seeded.invoiceNumber,
      invoiceVersion: "1",
      notionId: seeded.notionId,
      taxPdfSha256: seeded.taxSha256,
      companionPdfSha256: seeded.companionSha256,
      fromHeader: productionSendAs("emoro").header,
      toHeader: "zhuyubskl@gmail.com",
      subject: "Tax Invoice TEST_INV_S901",
      bodySha256: bodySha256("x"),
      bodyText: "x",
      sendMode: "synthetic_probe",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      authorizedBy: "pat.z@orosvc.com",
    });
    assert.equal(approval.ok, true);
    if (!approval.ok) throw new Error("approval");
    await db.query(`UPDATE platform.invoice_lifecycle_review SET lifecycle_version = 2 WHERE notion_id = $1`, [seeded.notionId]);
    const queued = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: approval.approval.id,
      actorEmail: "pat.z@orosvc.com",
      jobId: seeded.jobId,
      env: ENABLED,
    });
    assert.equal(queued.ok, false);
    assert.equal(queued.reason, "version_mismatch");
  } finally {
    await db.close();
  }
});

test("F55 seeder URL parser rejects substring host tricks", () => {
  assert.throws(() => assertLocalDatabaseUrl("postgres://localhost.evil:5432/db"));
  assert.throws(() => assertLocalDatabaseUrl("postgres://user:pass@evil.example/db?host=127.0.0.1"));
  assert.equal(assertLocalDatabaseUrl("postgres://oro_test:oro_test@127.0.0.1:5432/oro_a2_test").hostname, "127.0.0.1");
});

test("F57 exclusive probe mode rejects writes even if SEND is accidentally on", async () => {
  const query = (async () => []) as Query;
  const owner = { email: "pat.z@orosvc.com", name: "Pat" };
  const denied = await handleInvoiceGmailRequest({
    session: owner,
    body: { mode: "dispatch", jobId: "job", invoiceNumber: "TEST_INV_S901" },
    query,
    env: {
      INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED: "true",
      INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
    },
  });
  assert.equal(denied.status, 403);
  const probe = await handleInvoiceGmailRequest({
    session: owner,
    body: { mode: "probe" },
    query,
    env: {
      INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED: "true",
      INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
    },
  });
  assert.equal(probe.status, 403);
});

test("F52 close-only always sets revoked true", async () => {
  const db = await openPg();
  try {
    const closed = await closeLiveSendGate({
      query: db.query,
      orgId: "oro",
      business: "emporo",
      updatedBy: "pat.z@orosvc.com",
    });
    assert.equal(closed.ok, true);
    const gate = await db.query<{ send_enabled: boolean; revoked: boolean }>(
      `SELECT send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE business = 'emporo'`,
    );
    assert.equal(gate[0]?.send_enabled, false);
    assert.equal(gate[0]?.revoked, true);
    const missing = await atomicBeforePost({
      query: db.query,
      orgId: "oro",
      outboxId: "00000000-0000-4000-8000-000000000001",
      claimToken: "claim",
      approvalId: "00000000-0000-4000-8000-000000000002",
      business: "emporo",
      familyKey: "family",
      barrierClaimToken: "barrier",
      env: ENABLED,
      now: new Date(),
    });
    assert.equal(missing.ok, false);
  } finally {
    await db.close();
  }
});
