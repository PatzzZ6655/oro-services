import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import test from "node:test";
import { handleInvoiceGmailRequest } from "@/lib/platform/gmail-production/invoice-gmail-handler";
import { publishAuthoritativeInvoicePdfs } from "@/lib/platform/gmail-production/source-record";
import { writeLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { STAGE2_PASSED_PROBES } from "@/lib/platform/gmail-production/stage2-probes";
import { refreshProductionGmailAccessToken, clearProductionGmailTokenCache } from "@/lib/platform/gmail-production/oauth";
import { buildStage2cFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { runStage2GateWatchdog } from "@/lib/platform/gmail-production/send-window";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { EMAIL_OUTBOX_REF_HEADER } from "@/lib/platform/outbox/types";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";
import type { GmailMetadataMessage, GmailReconcileClient } from "@/lib/platform/outbox/gmail-reconcile";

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
    await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);

    const probe = await handleInvoiceGmailRequest({
      session: { email: "pat.z@orosvc.com", name: "Pat" },
      body: { mode: "probe" },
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
    const probeBody = await probe.json() as { overallOk?: boolean; writes?: number };
    steps.push({ name: "2B read-only probe", ok: probe.status === 200 && probeBody.overallOk === true && probeBody.writes === 0, detail: String(probe.status) });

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
      env: { INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED: "true", INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true" },
    });
    steps.push({ name: "2B dispatch fail-closed", ok: denied.status === 403, detail: String(denied.status) });

    const fixtures = await buildStage2cFixtures();
    const hashes = fixtures.flatMap((fixture) => [fixture.taxSha256, fixture.companionSha256]);
    steps.push({ name: "2C four distinct PDF hashes", ok: new Set(hashes).size === 4, detail: hashes.join(",") });

    const sendEnv = {
      INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
      INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED: "true",
      INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED: "true",
      INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: "true",
      INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
      INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE: "https://www.googleapis.com/auth/gmail.metadata",
      INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE: "gmail_metadata_bounded",
    };

    for (const fixture of fixtures) {
      await db.query(
        `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, inactive) VALUES ($1,$2,$3,'has_contact','Cancelled', true)`,
        [fixture.jobId, fixture.business, fixture.invoiceNumber],
      );
      const inserted = await db.query<{ id: string }>(
        `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
         VALUES ('invoice', $1, $2, true, false, $3, '', 1, 'issued', 'general', false, 'rehearsal', $3, '{}'::jsonb) RETURNING id::text AS id`,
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
      if (published.ok) {
        assert.equal(published.taxSha256, fixture.taxSha256);
        assert.equal(published.companionSha256, fixture.companionSha256);
        assert.equal(sha256PdfBytes(fixture.taxPdf), fixture.taxSha256);
      }
      await writeLiveSendGate({ query: db.query, business: fixture.business, sendEnabled: true, revoked: false, updatedBy: "rehearsal", sessionDeadline: new Date(Date.now() + 14 * 60 * 1000) });
      const approved = await handleInvoiceGmailRequest({
        session: { email: "pat.z@orosvc.com", name: "Pat" },
        body: { mode: "approve", jobId: fixture.jobId, invoiceNumber: fixture.invoiceNumber },
        query: db.query,
        env: sendEnv,
      });
      const approvedBody = await approved.json() as { ok?: boolean; approvalId?: string; reason?: string };
      steps.push({ name: `2C approve ${fixture.invoiceNumber}`, ok: approved.status === 200 && Boolean(approvedBody.approvalId), detail: approvedBody.reason || "approved" });
      const queuedAt = new Date();
      const queued = await handleInvoiceGmailRequest({
        session: { email: "pat.z@orosvc.com", name: "Pat" },
        body: { mode: "enqueue", jobId: fixture.jobId, invoiceNumber: fixture.invoiceNumber, approvalId: approvedBody.approvalId },
        query: db.query,
        env: sendEnv,
        now: queuedAt,
      });
      const queuedBody = await queued.json() as { ok?: boolean; row?: { id: string; reconciliationRef?: string }; reason?: string };
      steps.push({ name: `2C enqueue ${fixture.invoiceNumber}`, ok: queued.status === 200 && Boolean(queuedBody.row?.id), detail: queuedBody.reason || "queued" });
      const due = new Date(queuedAt.getTime() + UNDO_SEND_WINDOW_MS + 1000);
      let sends = 0;
      const dispatched = await handleInvoiceGmailRequest({
        session: { email: "pat.z@orosvc.com", name: "Pat" },
        body: { mode: "dispatch", jobId: fixture.jobId, invoiceNumber: fixture.invoiceNumber, outboxId: queuedBody.row?.id },
        query: db.query,
        env: sendEnv,
        now: due,
        transport: {
          async send(_message, ctx) {
            const gate = await ctx.beforePost();
            if (!gate.ok) return { ok: false as const, timeout: false as const, error: gate.reason, preAcceptRejected: true };
            sends += 1;
            return { ok: true as const, providerMessageId: `mock-${fixture.invoiceNumber}`, threadId: "t", httpStatus: 200 };
          },
        },
      });
      const dispatchedBody = await dispatched.json() as { reason?: string; row?: { id: string; reconciliationRef: string; payload?: { subject?: string } } };
      steps.push({ name: `2C mock send ${fixture.invoiceNumber}`, ok: sends === 1 && dispatchedBody.reason === "accepted_but_unverified", detail: dispatchedBody.reason || "" });
      const outbox = await db.query<{ id: string; reconciliation_ref: string; payload: { subject?: string } }>(
        `SELECT id::text AS id, reconciliation_ref, payload FROM platform.email_outbox WHERE id = $1::uuid`,
        [queuedBody.row?.id],
      );
      const client: GmailReconcileClient = {
        async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
        async listMessages() { return { messages: [{ id: `mock-${fixture.invoiceNumber}` }] }; },
        async getMessage(): Promise<GmailMetadataMessage> {
          return {
            id: `mock-${fixture.invoiceNumber}`,
            labelIds: ["SENT"],
            internalDate: String(Date.now()),
            payload: {
              headers: [
                { name: EMAIL_OUTBOX_REF_HEADER, value: outbox[0]!.reconciliation_ref },
                { name: "Message-ID", value: `<${fixture.invoiceNumber}@mail.gmail.com>` },
                { name: "From", value: productionSendAs(fixture.business).header },
                { name: "To", value: "zhuyubskl@gmail.com" },
                { name: "Subject", value: String(outbox[0]!.payload?.subject ?? "") },
              ],
            },
          };
        },
      };
      const reconciled = await handleInvoiceGmailRequest({
        session: { email: "pat.z@orosvc.com", name: "Pat" },
        body: { mode: "reconcile", jobId: fixture.jobId, invoiceNumber: fixture.invoiceNumber, outboxId: queuedBody.row?.id },
        query: db.query,
        env: sendEnv,
        gmail: client,
      });
      const reconciledBody = await reconciled.json() as { deliveryState?: string; ok?: boolean };
      steps.push({ name: `2C reconcile ${fixture.invoiceNumber}`, ok: reconciledBody.deliveryState === "sent_confirmed", detail: reconciledBody.deliveryState || "" });
    }

    for (const business of ["emoro", "emporo"] as const) {
      await db.query(
        `UPDATE platform.invoice_gmail_send_gate
            SET send_enabled = true, revoked = false, updated_by = $2
          WHERE business = $1`,
        [business, `rehearsal|session_deadline=${new Date(Date.now() - 1000).toISOString()}`],
      );
    }
    const watched = await runStage2GateWatchdog({ query: db.query, enabled: true });
    const gates = await db.query<{ business: string; send_enabled: boolean; revoked: boolean }>(
      `SELECT business, send_enabled, revoked FROM platform.invoice_gmail_send_gate`,
    );
    steps.push({
      name: "2D watchdog zero-request lock-back",
      ok: watched.ok === true && gates.every((row) => row.send_enabled === false && row.revoked === true),
      detail: `locked=${watched.ok ? watched.locked : 0}`,
    });

    for (const business of ["emoro", "emporo"] as const) {
      const closed = await handleInvoiceGmailRequest({
        session: { email: "pat.z@orosvc.com", name: "Pat" },
        body: { mode: "gate", org_id: "oro", business, enabled: false },
        query: db.query,
        env: {},
      });
      steps.push({ name: `2D close-only ${business}`, ok: closed.status === 200, detail: String(closed.status) });
    }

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
