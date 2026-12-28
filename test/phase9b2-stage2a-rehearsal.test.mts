import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import test from "node:test";
import { createInvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import { bodySha256 } from "@/lib/platform/gmail-production/mime";
import { dispatchProductionGmailSend, enqueueProductionGmailSend, probeProductionGmailReadiness } from "@/lib/platform/gmail-production/production-send";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { writeLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { publishAuthoritativeInvoicePdfs } from "@/lib/platform/gmail-production/source-record";
import { handleInvoiceGmailRequest } from "@/lib/platform/gmail-production/invoice-gmail-handler";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { STAGE2_PASSED_PROBES } from "@/lib/platform/gmail-production/stage2-probes";
import { refreshProductionGmailAccessToken, clearProductionGmailTokenCache } from "@/lib/platform/gmail-production/oauth";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";

const TAX = Buffer.from("%PDF-rehearsal-tax");
const COMPANION = Buffer.from("%PDF-rehearsal-companion");
const TEXT = "offline rehearsal";
const ENABLED = {
  INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED: "true",
};

type Step = { name: string; ok: boolean; detail: string };

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

test("isolated mock rehearsal covers Stage 2B/2C/2D positive and negative flows", async () => {
  const steps: Step[] = [];
  const db = await openIsolatedPg();
  try {
    await applyA8MockOutboxFixture(db);
    await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));

    const probe = await probeProductionGmailReadiness({
      query: db.query,
      env: { INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED: "true", INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com" },
      gmail: {
        async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
        async listMessages() { return { messages: [], nextPageToken: null, resultSizeEstimate: 0 }; },
        async getMessage(request: { id: string }) {
          const item = STAGE2_PASSED_PROBES.find((probeItem) => probeItem.id === request.id)!;
          return {
            id: item.id,
            labelIds: ["SENT"],
            payload: { headers: [
              { name: "X-ORO-Outbox-Ref", value: item.expectedRef },
              { name: "Message-ID", value: item.expectedRfcMessageId },
              { name: "From", value: item.expectedFrom },
              { name: "To", value: item.expectedTo },
              { name: "Subject", value: item.expectedSubject },
            ] },
          };
        },
      },
    });
    steps.push({ name: "2B read-only probe", ok: probe.overallOk === true && probe.writes === 0, detail: probe.reason || "overallOk" });

    clearProductionGmailTokenCache();
    const scoped = await refreshProductionGmailAccessToken({
      env: {
        INVOICE_GMAIL_PRODUCTION_CLIENT_ID: "prod-client.apps.googleusercontent.com",
        INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET: "secret",
        INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN: "refresh",
        INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
      },
      fetchImpl: async () => new Response(JSON.stringify({
        access_token: "tok",
        token_type: "Bearer",
        expires_in: 3600,
        scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.metadata",
      }), { status: 200 }),
    });
    steps.push({ name: "2B mock OAuth exact scopes", ok: scoped.ok === true, detail: scoped.ok ? "exact" : scoped.reason });

    const denied = await handleInvoiceGmailRequest({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      body: { mode: "dispatch", jobId: "x", invoiceNumber: "TEST_INV_S901" },
      query: db.query,
      env: { INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED: "true" },
    });
    steps.push({ name: "2B dispatch fail-closed", ok: denied.status === 403, detail: String(denied.status) });

    async function seed(number: string, business: "emoro" | "emporo") {
      const jobId = `job-${number}`;
      const notionId = `notion-${number}`;
      await db.query(
        `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status) VALUES ($1, $2, $3, 'has_contact', 'In Progress')`,
        [jobId, business, number],
      );
      const inserted = await db.query<{ id: string }>(
        `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
         VALUES ('invoice', $1, $2, true, false, $3, '', 1, 'issued', 'general', false, 'rehearsal', $3, '{}'::jsonb) RETURNING id::text AS id`,
        [business, jobId, number],
      );
      await db.query(
        `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive)
         VALUES ($1,$2,$3,$4,'Draft','general',100.00,'draft','not_sent', true)`,
        [notionId, business, number, jobId],
      );
      await db.query(`INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen) VALUES ($1,'auto_mapped',1,'Draft')`, [notionId]);
      await publishAuthoritativeInvoicePdfs({ query: db.query, business, invoiceId: inserted[0]!.id, invoiceNumber: number, liveVersion: "1", taxPdf: TAX, companionPdf: COMPANION });
      return { invoiceId: inserted[0]!.id, jobId, notionId, number, business };
    }

    const emoro = await seed("TEST_INV_S901", "emoro");
    await writeLiveSendGate({ query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "rehearsal" });
    const approval = await createInvoiceSendApproval({
      query: db.query,
      business: "emoro",
      invoiceId: emoro.invoiceId,
      invoiceNumber: emoro.number,
      invoiceVersion: "1",
      rootInvoiceId: emoro.invoiceId,
      notionId: emoro.notionId,
      taxPdfSha256: sha256PdfBytes(TAX),
      companionPdfSha256: sha256PdfBytes(COMPANION),
      fromHeader: productionSendAs("emoro").header,
      toHeader: "zhuyubskl@gmail.com",
      subject: "Tax Invoice TEST_INV_S901",
      bodySha256: bodySha256(TEXT),
      bodyText: TEXT,
      sendMode: "synthetic_probe",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      authorizedBy: "pat.z@orosvc.com",
    });
    assert.equal(approval.ok, true);
    if (!approval.ok) throw new Error("approval");
    const queued = await enqueueProductionGmailSend({
      query: db.query,
      approvalId: approval.approval.id,
      actorEmail: "pat.z@orosvc.com",
      jobId: emoro.jobId,
      env: ENABLED,
    });
    steps.push({ name: "2C enqueue synthetic", ok: queued.ok === true, detail: queued.reason || "queued" });
    if (!queued.ok || !queued.row) {
      throw new Error(`enqueue failed: ${queued.reason}`);
    }

    let sends = 0;
    const sent = await dispatchProductionGmailSend({
      query: db.query,
      outboxId: queued.row!.id,
      actorEmail: "pat.z@orosvc.com",
      env: ENABLED,
      now: new Date(Date.now() + UNDO_SEND_WINDOW_MS + 1000),
      transport: {
        async send(_message, ctx) {
          const gate = await ctx.beforePost();
          if (!gate.ok) return { ok: false as const, timeout: false as const, error: gate.reason, preAcceptRejected: true };
          sends += 1;
          return { ok: true as const, providerMessageId: "mock-1", threadId: "t", httpStatus: 200 };
        },
      },
    });
    steps.push({ name: "2C mock dual-PDF send", ok: sends === 1 && sent.reason === "accepted_but_unverified", detail: sent.reason });

    const closed = await handleInvoiceGmailRequest({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      body: { mode: "gate", org_id: "oro", business: "emoro", enabled: false },
      query: db.query,
      env: {},
    });
    const gate = await db.query<{ send_enabled: boolean }>(`SELECT send_enabled FROM platform.invoice_gmail_send_gate WHERE business = 'emoro'`);
    steps.push({ name: "2D close-only kill-switch", ok: closed.status === 200 && gate[0]?.send_enabled === false, detail: "send_enabled=false" });

    const failed = steps.filter((step) => !step.ok);
    const report = [
      "# Stage 2 offline rehearsal report",
      "",
      "UNAPPROVED — offline ready only. Mock OAuth, mock Gmail, isolated PostgreSQL. No live Neon, Vercel, or email.",
      "",
      `| Step | Result | Detail |`,
      `| --- | --- | --- |`,
      ...steps.map((step) => `| ${step.name} | ${step.ok ? "PASS" : "FAIL"} | ${step.detail} |`),
      "",
      `Passed: ${steps.filter((step) => step.ok).length}/${steps.length}`,
      "",
    ].join("\n");
    mkdirSync(new URL("../docs/stage2-offline-pack/", import.meta.url), { recursive: true });
    writeFileSync(new URL("../docs/stage2-offline-pack/offline-rehearsal-report.md", import.meta.url), report);
    assert.equal(failed.length, 0, JSON.stringify(failed));
  } finally {
    await db.close();
  }
});
