import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Query } from "@/lib/jobs/queries";
import { createInvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import { claimInvoiceFamilyBarrier } from "@/lib/platform/gmail-production/family-barrier";
import { claimLegacySmtpFamilySend } from "@/lib/platform/gmail-production/legacy-barrier";
import { enqueueProductionGmailSend } from "@/lib/platform/gmail-production/production-send";
import {
  detectStage1SchemaReady,
  detectStage1SchemaStatus,
} from "@/lib/platform/gmail-production/schema-ready";
import { readLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { invoiceGmailProductionSendEnabled } from "@/lib/platform/gmail-production/flags";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";

const ENABLED = {
  INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
};

function sql(kind: "migrations" | "rollbacks", name: string): string {
  return readFileSync(new URL(`../db/${kind}/${name}`, import.meta.url), "utf8");
}

function wrapQuery(query: Query, impl: (text: string, params: unknown[] | undefined, next: Query) => Promise<unknown>): Query {
  return (async (text: string, params?: unknown[]) => impl(text, params, query)) as Query;
}

async function openColdQuery(db: Awaited<ReturnType<typeof openIsolatedPg>>): Promise<Query> {
  return (async (text, params = []) => {
    const result = await db.pool.query(text, params);
    return result.rows as never[];
  }) as Query;
}

test("persistent warm Query instance tracks absent → ready → absent → ready with zero stale cache", async () => {
  const db = await openIsolatedPg();
  try {
    const warm = db.query;
    assert.equal(await detectStage1SchemaStatus(warm), "absent");
    assert.equal(await detectStage1SchemaReady(warm), false);

    await db.query(sql("migrations", "068_phase9b2_stage1_production_gmail.sql"));
    assert.equal(await detectStage1SchemaStatus(warm), "ready");
    assert.equal(await detectStage1SchemaReady(warm), true);

    await db.query(sql("rollbacks", "068_phase9b2_stage1_production_gmail.sql"));
    assert.equal(await detectStage1SchemaStatus(warm), "absent");
    assert.equal(await detectStage1SchemaReady(warm), false);

    await db.query(sql("migrations", "068_phase9b2_stage1_production_gmail.sql"));
    assert.equal(await detectStage1SchemaStatus(warm), "ready");
    assert.equal(await detectStage1SchemaReady(warm), true);
  } finally {
    await db.close();
  }
});

test("warm and cold Query instances stay consistent after 068 apply, rollback, and reapply", async () => {
  const db = await openIsolatedPg();
  try {
    const warm = db.query;
    assert.equal(await detectStage1SchemaStatus(warm), "absent");

    await db.query(sql("migrations", "068_phase9b2_stage1_production_gmail.sql"));
    const coldAfterApply = await openColdQuery(db);
    assert.equal(await detectStage1SchemaStatus(warm), "ready");
    assert.equal(await detectStage1SchemaStatus(coldAfterApply), "ready");
    assert.equal(await detectStage1SchemaReady(warm), await detectStage1SchemaReady(coldAfterApply));

    await db.query(sql("rollbacks", "068_phase9b2_stage1_production_gmail.sql"));
    const coldAfterRollback = await openColdQuery(db);
    assert.equal(await detectStage1SchemaStatus(warm), "absent");
    assert.equal(await detectStage1SchemaStatus(coldAfterRollback), "absent");
    assert.equal(await detectStage1SchemaReady(warm), false);
    assert.equal(await detectStage1SchemaReady(coldAfterRollback), false);

    await db.query(sql("migrations", "068_phase9b2_stage1_production_gmail.sql"));
    const coldAfterReapply = await openColdQuery(db);
    assert.equal(await detectStage1SchemaStatus(warm), "ready");
    assert.equal(await detectStage1SchemaStatus(coldAfterReapply), "ready");
    assert.equal(await detectStage1SchemaReady(warm), true);
    assert.equal(await detectStage1SchemaReady(coldAfterReapply), true);
  } finally {
    await db.close();
  }
});

test("missing invoice_send_family_barrier with other 068 tables present is partial and blocks SMTP and Gmail", async () => {
  const db = await openIsolatedPg();
  try {
    await applyA8MockOutboxFixture(db);
    await db.query(sql("migrations", "068_phase9b2_stage1_production_gmail.sql"));
    assert.equal(await detectStage1SchemaStatus(db.query), "ready");

    await db.query(`DROP TABLE IF EXISTS platform.invoice_send_family_barrier CASCADE`);
    const remaining = await db.query<{ present: string | number }>(
      `SELECT count(*) AS present
         FROM unnest($1::text[]) AS expected(name)
        WHERE to_regclass('platform.' || expected.name) IS NOT NULL`,
      [[
        "invoice_send_family_barrier",
        "invoice_gmail_send_attempt_ledger",
        "invoice_send_approval",
        "invoice_send_attachment",
        "invoice_gmail_send_gate",
        "invoice_published_pdf",
      ]],
    );
    assert.equal(Number(remaining[0]?.present), 5);
    assert.equal(await detectStage1SchemaStatus(db.query), "partial");
    assert.equal(await detectStage1SchemaReady(db.query), false);

    const smtp = await claimLegacySmtpFamilySend({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-partial",
      invoiceNumber: "EMB_INV_PARTIAL",
      rootInvoiceId: "inv-partial",
      env: {},
    });
    assert.equal(smtp.ok, false);
    if (!smtp.ok) assert.equal(smtp.reason, "schema_068_partial");

    const gmail = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: "00000000-0000-4000-8000-000000000099",
      actorEmail: "pat.z@orosvc.com",
      jobId: "job-partial",
      env: ENABLED,
      allowStage1MockSynthetic: true,
});
    assert.equal(gmail.ok, false);
    assert.equal(gmail.sent, false);
    assert.equal(gmail.reason, "schema_068_required");

    const family = await claimInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-partial",
      invoiceNumber: "EMB_INV_PARTIAL",
      path: "legacy_smtp",
    });
    assert.equal(family.ok, false);

    const approval = await createInvoiceSendApproval({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-partial",
      invoiceNumber: "EMB_INV_PARTIAL",
      invoiceVersion: "1",
      taxPdfSha256: "a".repeat(64),
      companionPdfSha256: "b".repeat(64),
      fromHeader: "Emoro Building <info.emoro@orosvc.com>",
      toHeader: "zhuyubskl@gmail.com",
      subject: "Tax Invoice",
      bodySha256: "c".repeat(64),
      expiresAt: new Date(Date.now() + 60_000),
      authorizedBy: "pat.z@orosvc.com",
    });
    assert.equal(approval.ok, false);

    const gate = await readLiveSendGate({ query: db.query, business: "emoro" });
    assert.equal(gate.sendEnabled, false);
    assert.equal(gate.revoked, true);
  } finally {
    await db.close();
  }
});

test("DB errors including 42P01 and malformed live results fail closed as error", async () => {
  const db = await openIsolatedPg();
  try {
    const undefinedTable = wrapQuery(db.query, async () => {
      throw Object.assign(new Error('relation "platform.invoice_send_family_barrier" does not exist'), { code: "42P01" });
    });
    assert.equal(await detectStage1SchemaStatus(undefinedTable), "error");
    assert.equal(await detectStage1SchemaReady(undefinedTable), false);
    const smtp42 = await claimLegacySmtpFamilySend({
      query: undefinedTable,
      business: "emoro",
      invoiceId: "inv-42p01",
      invoiceNumber: "EMB_INV_42P01",
      rootInvoiceId: "inv-42p01",
      env: {},
    });
    assert.equal(smtp42.ok, false);
    if (!smtp42.ok) assert.equal(smtp42.reason, "schema_068_error");

    const malformedCases: unknown[] = [
      [{ present: "" }],
      [{ present: null }],
      [{ present: undefined }],
      [],
      [{ present: 0 }, { present: 0 }],
      [{ present: -1 }],
      [{ present: 1.5 }],
      [{ present: 7 }],
    ];
    for (const rows of malformedCases) {
      const query = wrapQuery(db.query, async () => rows);
      const status = await detectStage1SchemaStatus(query);
      assert.equal(status, "error");
      assert.notEqual(status, "absent");
      const blocked = await claimLegacySmtpFamilySend({
        query,
        business: "emoro",
        invoiceId: "inv-malformed",
        invoiceNumber: "EMB_INV_MALFORMED",
        rootInvoiceId: "inv-malformed",
        env: {},
      });
      assert.equal(blocked.ok, false);
      if (!blocked.ok) assert.equal(blocked.reason, "schema_068_error");
    }
  } finally {
    await db.close();
  }
});

test("legacy SMTP barrier activates on ready, blocks on partial/error, and falls back only when all six tables are absent", async () => {
  const db = await openIsolatedPg();
  try {
    await applyA8MockOutboxFixture(db);
    assert.equal(invoiceGmailProductionSendEnabled({}), false);
    assert.equal(await detectStage1SchemaStatus(db.query), "absent");

    const skipped = await claimLegacySmtpFamilySend({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-cross",
      invoiceNumber: "EMB_INV_CROSS",
      rootInvoiceId: "inv-cross",
      env: {},
    });
    assert.equal(skipped.ok, true);
    if (skipped.ok) assert.equal(skipped.skipped, true);

    const gmailOffAbsent = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: "00000000-0000-4000-8000-000000000010",
      actorEmail: "pat.z@orosvc.com",
      jobId: "job-cross",
      env: {},
      allowStage1MockSynthetic: true,
});
    assert.equal(gmailOffAbsent.reason, "production_send_off");
    assert.equal(gmailOffAbsent.sent, false);

    await db.query(sql("migrations", "068_phase9b2_stage1_production_gmail.sql"));
    assert.equal(await detectStage1SchemaStatus(db.query), "ready");

    const claimed = await claimLegacySmtpFamilySend({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-cross",
      invoiceNumber: "EMB_INV_CROSS",
      rootInvoiceId: "inv-cross",
      env: {},
    });
    assert.equal(claimed.ok, true);
    if (claimed.ok) {
      assert.equal(claimed.skipped, false);
      assert.ok(claimed.row);
    }

    const gmailOffReady = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: "00000000-0000-4000-8000-000000000011",
      actorEmail: "pat.z@orosvc.com",
      jobId: "job-cross",
      env: {},
      allowStage1MockSynthetic: true,
});
    assert.equal(gmailOffReady.reason, "production_send_off");
    assert.equal(gmailOffReady.sent, false);

    await db.query(`DROP TABLE IF EXISTS platform.invoice_send_family_barrier CASCADE`);
    assert.equal(await detectStage1SchemaStatus(db.query), "partial");
    const partialSmtp = await claimLegacySmtpFamilySend({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-cross-partial",
      invoiceNumber: "EMB_INV_CROSS2",
      rootInvoiceId: "inv-cross-partial",
      env: {},
    });
    assert.equal(partialSmtp.ok, false);
    if (!partialSmtp.ok) assert.equal(partialSmtp.reason, "schema_068_partial");

    const gmailPartial = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: "00000000-0000-4000-8000-000000000012",
      actorEmail: "pat.z@orosvc.com",
      jobId: "job-cross",
      env: ENABLED,
      allowStage1MockSynthetic: true,
});
    assert.equal(gmailPartial.ok, false);
    assert.equal(gmailPartial.sent, false);
    assert.equal(gmailPartial.reason, "schema_068_required");

    const errorQuery = wrapQuery(db.query, async () => {
      throw Object.assign(new Error("connection lost"), { code: "57P01" });
    });
    assert.equal(await detectStage1SchemaStatus(errorQuery), "error");
    const errorSmtp = await claimLegacySmtpFamilySend({
      query: errorQuery,
      business: "emoro",
      invoiceId: "inv-cross-error",
      invoiceNumber: "EMB_INV_CROSS3",
      rootInvoiceId: "inv-cross-error",
      env: {},
    });
    assert.equal(errorSmtp.ok, false);
    if (!errorSmtp.ok) assert.equal(errorSmtp.reason, "schema_068_error");

    await db.query(sql("rollbacks", "068_phase9b2_stage1_production_gmail.sql"));
    assert.equal(await detectStage1SchemaStatus(db.query), "absent");
    const fallback = await claimLegacySmtpFamilySend({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-cross-absent",
      invoiceNumber: "EMB_INV_CROSS4",
      rootInvoiceId: "inv-cross-absent",
      env: {},
    });
    assert.equal(fallback.ok, true);
    if (fallback.ok) assert.equal(fallback.skipped, true);

    await db.query(sql("migrations", "068_phase9b2_stage1_production_gmail.sql"));
    assert.equal(await detectStage1SchemaStatus(db.query), "ready");
    const claimedAgain = await claimLegacySmtpFamilySend({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-cross-ready",
      invoiceNumber: "EMB_INV_CROSS5",
      rootInvoiceId: "inv-cross-ready",
      env: {},
    });
    assert.equal(claimedAgain.ok, true);
    if (claimedAgain.ok) assert.equal(claimedAgain.skipped, false);
  } finally {
    await db.close();
  }
});
