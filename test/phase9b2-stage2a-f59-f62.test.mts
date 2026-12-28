import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { handleInvoiceGmailRequest } from "@/lib/platform/gmail-production/invoice-gmail-handler";
import { publishAuthoritativeInvoicePdfs } from "@/lib/platform/gmail-production/source-record";
import { writeLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { buildStage2cFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { dispatchProductionGmailSend, enqueueProductionGmailSend } from "@/lib/platform/gmail-production/production-send";
import { createInvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { bodySha256 } from "@/lib/platform/gmail-production/mime";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { assertLocalDatabaseUrl } from "@/lib/platform/gmail-production/local-db-url";
import { revokeInvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";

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

async function seedFixture(db: Awaited<ReturnType<typeof openPg>>, invoiceNumber: "TEST_INV_S901" | "TEST_INV_S902") {
  const fixture = (await buildStage2cFixtures()).find((item) => item.invoiceNumber === invoiceNumber)!;
  await db.query(
    `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, inactive) VALUES ($1,$2,$3,'has_contact','Cancelled', true)`,
    [fixture.jobId, fixture.business, fixture.invoiceNumber],
  );
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
     VALUES ('invoice',$1,$2,true,false,$3,'',1,'issued','general',false,'f59',$3,'{}'::jsonb) RETURNING id::text AS id`,
    [fixture.business, fixture.jobId, fixture.invoiceNumber],
  );
  await db.query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive)
     VALUES ($1,$2,$3,$4,'Draft','general',100.00,'draft','not_sent', true)`,
    [fixture.notionId, fixture.business, fixture.invoiceNumber, fixture.jobId],
  );
  await db.query(`INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen) VALUES ($1,'auto_mapped',1,'Draft')`, [fixture.notionId]);
  const published = await publishAuthoritativeInvoicePdfs({
    query: db.query,
    business: fixture.business,
    invoiceId: inserted[0]!.id,
    invoiceNumber: fixture.invoiceNumber,
    liveVersion: "1",
    taxPdf: fixture.taxPdf,
    companionPdf: fixture.companionPdf,
  });
  assert.equal(published.ok, true);
  return { ...fixture, invoiceId: inserted[0]!.id };
}

async function seedLoose(db: Awaited<ReturnType<typeof openPg>>, invoiceNumber: string) {
  const jobId = `job-${invoiceNumber}`;
  await db.query(`INSERT INTO platform.jobs (notion_id, business, title, contact_state, status) VALUES ($1,'emoro',$2,'has_contact','In Progress')`, [jobId, invoiceNumber]);
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
     VALUES ('invoice','emoro',$1,true,false,$2,'',1,'issued','general',false,'f60',$2,'{}'::jsonb) RETURNING id::text AS id`,
    [jobId, invoiceNumber],
  );
  await db.query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive)
     VALUES ($1,'emoro',$2,$3,'Draft','general',100.00,'draft','not_sent', true)`,
    [`notion-${invoiceNumber}`, invoiceNumber, jobId],
  );
  await db.query(`INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen) VALUES ($1,'auto_mapped',1,'Draft')`, [`notion-${invoiceNumber}`]);
  return { jobId, invoiceNumber, invoiceId: inserted[0]!.id };
}

test("F59 concurrent handler approve keeps max 2 authorizations and never restores budget", async () => {
  const db = await openPg();
  const previous = process.env.INTERNAL_ALLOWED_EMAILS;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  try {
    const emoro = await seedFixture(db, "TEST_INV_S901");
    const emporo = await seedFixture(db, "TEST_INV_S902");
    const session = { email: "pat.z@orosvc.com", name: "Pat" };
    const same = await Promise.all([
      handleInvoiceGmailRequest({ session, query: db.query, env: ENABLED, body: { mode: "approve", jobId: emoro.jobId, invoiceNumber: emoro.invoiceNumber } }),
      handleInvoiceGmailRequest({ session, query: db.query, env: ENABLED, body: { mode: "approve", jobId: emoro.jobId, invoiceNumber: emoro.invoiceNumber } }),
    ]);
    const sameOk = same.filter((response) => response.status === 200);
    assert.equal(sameOk.length, 1);
    const dual = await handleInvoiceGmailRequest({
      session, query: db.query, env: ENABLED, body: { mode: "approve", jobId: emporo.jobId, invoiceNumber: emporo.invoiceNumber },
    });
    assert.equal(dual.status, 200);
    const rows = await db.query<{ invoice_number: string; id: string }>(
      `SELECT invoice_number, id::text AS id FROM platform.invoice_send_approval WHERE invoice_number IN ('TEST_INV_S901','TEST_INV_S902')`,
    );
    assert.equal(rows.length, 2);
    assert.equal(new Set(rows.map((row) => row.invoice_number)).size, 2);
    await revokeInvoiceSendApproval({ query: db.query, approvalId: rows[0]!.id });
    const again = await handleInvoiceGmailRequest({
      session, query: db.query, env: ENABLED, body: { mode: "approve", jobId: emoro.jobId, invoiceNumber: emoro.invoiceNumber },
    });
    assert.equal(again.status, 409);
    const after = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.invoice_send_approval`);
    assert.equal(after[0]?.n, "2");
  } finally {
    if (previous === undefined) delete process.env.INTERNAL_ALLOWED_EMAILS;
    else process.env.INTERNAL_ALLOWED_EMAILS = previous;
    await db.close();
  }
});

test("F60 handler rejects unpinned synthetic numbers and real transport blocks direct helper", async () => {
  const db = await openPg();
  const previous = process.env.INTERNAL_ALLOWED_EMAILS;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  try {
    const session = { email: "pat.z@orosvc.com", name: "Pat" };
    for (const number of ["TEST_INV_S777", "TEST_INV_S001", "TEST_INV_S1000"]) {
      const loose = await seedLoose(db, number);
      const denied = await handleInvoiceGmailRequest({
        session, query: db.query, env: ENABLED, body: { mode: "approve", jobId: loose.jobId, invoiceNumber: number },
      });
      assert.equal(denied.status, 409);
    }
    const pinned = await seedFixture(db, "TEST_INV_S901");
    await db.query(`UPDATE platform.invoices SET notion_id = 'wrong-notion' WHERE invoice_number = 'TEST_INV_S901'`);
    const wrong = await handleInvoiceGmailRequest({
      session, query: db.query, env: ENABLED, body: { mode: "approve", jobId: pinned.jobId, invoiceNumber: "TEST_INV_S901" },
    });
    assert.equal(wrong.status, 409);
    const blocked = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: "00000000-0000-4000-8000-000000000099",
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
    });
    assert.equal(blocked.ok, false);
  } finally {
    if (previous === undefined) delete process.env.INTERNAL_ALLOWED_EMAILS;
    else process.env.INTERNAL_ALLOWED_EMAILS = previous;
    await db.close();
  }
});

test("F61 gate enable requires explicit deadline and rejects reopen or extend", async () => {
  const db = await openPg();
  const previous = process.env.INTERNAL_ALLOWED_EMAILS;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  try {
    const pinned = await seedFixture(db, "TEST_INV_S901");
    const session = { email: "pat.z@orosvc.com", name: "Pat" };
    const missing = await handleInvoiceGmailRequest({
      session, query: db.query, env: ENABLED,
      body: { mode: "gate", org_id: "oro", business: "emoro", sendEnabled: true, jobId: pinned.jobId, invoiceNumber: pinned.invoiceNumber },
    });
    assert.equal(missing.status, 400);
    const deadline = new Date(Date.now() + 14 * 60 * 1000).toISOString();
    const opened = await handleInvoiceGmailRequest({
      session, query: db.query, env: ENABLED,
      body: { mode: "gate", org_id: "oro", business: "emoro", sendEnabled: true, jobId: pinned.jobId, invoiceNumber: pinned.invoiceNumber, sessionDeadline: deadline },
    });
    assert.equal(opened.status, 200);
    const duplicate = await handleInvoiceGmailRequest({
      session, query: db.query, env: ENABLED,
      body: { mode: "gate", org_id: "oro", business: "emoro", sendEnabled: true, jobId: pinned.jobId, invoiceNumber: pinned.invoiceNumber, sessionDeadline: new Date(Date.now() + 14 * 60 * 1000).toISOString() },
    });
    assert.equal(duplicate.status, 409);
    const closed = await handleInvoiceGmailRequest({
      session, query: db.query, env: {},
      body: { mode: "gate", org_id: "oro", business: "emoro", enabled: false },
    });
    assert.equal(closed.status, 200);
    const reopen = await writeLiveSendGate({
      query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com",
      sessionDeadline: new Date(Date.now() + 14 * 60 * 1000),
    });
    assert.equal(reopen.ok, false);
  } finally {
    if (previous === undefined) delete process.env.INTERNAL_ALLOWED_EMAILS;
    else process.env.INTERNAL_ALLOWED_EMAILS = previous;
    await db.close();
  }
});

test("F61 long lock wait crossing session deadline locks back before stamp", async () => {
  const db = await openPg();
  try {
    const pinned = await seedFixture(db, "TEST_INV_S901");
    await writeLiveSendGate({
      query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com",
      sessionDeadline: new Date(Date.now() + 14 * 60 * 1000),
    });
    const approval = await createInvoiceSendApproval({
      query: db.query,
      business: "emoro",
      invoiceId: pinned.invoiceId,
      invoiceNumber: pinned.invoiceNumber,
      invoiceVersion: "1",
      notionId: pinned.notionId,
      taxPdfSha256: pinned.taxSha256,
      companionPdfSha256: pinned.companionSha256,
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
    const queuedAt = new Date();
    const queued = await enqueueProductionGmailSend({
      query: db.query, approvalId: approval.approval.id, actorEmail: "pat.z@orosvc.com", jobId: pinned.jobId, env: ENABLED, now: queuedAt,
    });
    assert.equal(queued.ok, true, queued.reason);
    await db.query(
      `UPDATE platform.invoice_gmail_send_gate SET updated_by = $1 WHERE business = 'emoro'`,
      [`pat.z@orosvc.com|session_deadline=${new Date(Date.now() + 91_000).toISOString()}`],
    );
    const holder = await db.pool.connect();
    await holder.query("BEGIN");
    await holder.query(`SELECT business FROM platform.invoice_gmail_send_gate WHERE business = 'emoro' FOR UPDATE`);
    const pending = dispatchProductionGmailSend({
      query: db.query,
      outboxId: queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS + 1000),
      transport: {
        async send(_message, ctx) {
          const gate = await ctx.beforePost();
          if (!gate.ok) return { ok: false as const, timeout: false as const, error: gate.reason, preAcceptRejected: true };
          return { ok: true as const, providerMessageId: "should-not-send", threadId: "t", httpStatus: 200 };
        },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await holder.query("COMMIT");
    holder.release();
    const sent = await pending;
    assert.equal(sent.ok, false);
    assert.equal(sent.reason, "session_deadline_expired");
    const gate = await db.query<{ send_enabled: boolean; revoked: boolean }>(
      `SELECT send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE business = 'emoro'`,
    );
    assert.equal(gate[0]?.send_enabled, false);
    assert.equal(gate[0]?.revoked, true);
  } finally {
    await db.close();
  }
});

test("F62 local DB URL rejects query overrides and multi-host disguises", () => {
  assert.throws(() => assertLocalDatabaseUrl("postgres://oro_test:oro_test@127.0.0.1:5432/oro_a2_test?host=evil.example"));
  assert.throws(() => assertLocalDatabaseUrl("postgres://oro_test:oro_test@127.0.0.1:5432/oro_a2_test?hostaddr=8.8.8.8"));
  assert.throws(() => assertLocalDatabaseUrl("postgres://oro_test:oro_test@127.0.0.1,db.neon.tech:5432/oro_a2_test"));
  assert.throws(() => assertLocalDatabaseUrl("postgres://localhost.evil:5432/db"));
  assert.equal(assertLocalDatabaseUrl("postgres://oro_test:oro_test@127.0.0.1:5432/oro_a2_test").hostname, "127.0.0.1");
});
