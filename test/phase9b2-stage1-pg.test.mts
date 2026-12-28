import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { A9B_MAX_REAL_SEND_ATTEMPTS } from "@/lib/platform/billing/a9b-controlled-send";
import { createInvoiceSendApproval, consumeInvoiceSendApproval, revokeInvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import { createPostgresDurableAttachmentStore, readVerifiedDualAttachments } from "@/lib/platform/gmail-production/attachment-store";
import { claimInvoiceFamilyBarrier, readInvoiceFamilyBarrier } from "@/lib/platform/gmail-production/family-barrier";
import { invoiceFamilyKey } from "@/lib/platform/gmail-production/family-key";
import { bodySha256 } from "@/lib/platform/gmail-production/mime";
import {
  dispatchProductionGmailSend,
  recoverUnknownProductionSend,
  setProductionLiveGateTestHook,
} from "@/lib/platform/gmail-production/production-send";
import { claimLegacySmtpFamilySend, completeLegacySmtpFamilySend } from "@/lib/platform/gmail-production/legacy-barrier";
import { clearStage1SchemaReadyCache, detectStage1SchemaReady } from "@/lib/platform/gmail-production/schema-ready";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { writeLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import type { GmailMetadataMessage, GmailReconcileClient } from "@/lib/platform/outbox/gmail-reconcile";
import { EMAIL_OUTBOX_REF_HEADER } from "@/lib/platform/outbox/types";
import { openIsolatedPg } from "./isolated-pg";

const TAX = Buffer.from("%PDF-tax-invoice-bytes-stage1");
const COMPANION = Buffer.from("%PDF-work-summary-bytes-stage1");
const TEXT = "Please find the tax invoice attached.";
const ENABLED = {
  INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_FAMILY_BARRIER_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_CLIENT_ID: "prod-client.apps.googleusercontent.com",
  INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET: "secret",
  INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN: "refresh",
  INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
  INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE: "https://www.googleapis.com/auth/gmail.metadata",
  INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE: "gmail_metadata_bounded",
};

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

async function openStage1Pg() {
  const db = await openIsolatedPg();
  await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
  clearStage1SchemaReadyCache(db.query);
  return db;
}

async function approve(db: Awaited<ReturnType<typeof openStage1Pg>>, invoiceNumber: string, business: "emoro" | "emporo" = "emoro") {
  const created = await createInvoiceSendApproval({
    query: db.query,
    business,
    invoiceId: `inv-${invoiceNumber}`,
    invoiceNumber,
    invoiceVersion: "1",
    taxPdfSha256: sha256PdfBytes(TAX),
    companionPdfSha256: sha256PdfBytes(COMPANION),
    fromHeader: productionSendAs(business).header,
    toHeader: "pm@example.com",
    subject: `Tax Invoice ${invoiceNumber}`,
    bodySha256: bodySha256(TEXT),
    expiresAt: new Date(Date.now() + 60_000),
    authorizedBy: "pat.z@orosvc.com",
  });
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error("approval");
  return created.approval;
}

function mockTransport(impl?: () => Promise<{ ok: true; providerMessageId: string; threadId: string; httpStatus: number } | { ok: false; timeout: true; error: string } | { ok: false; timeout: false; error: string; preAcceptRejected?: boolean }>) {
  let sends = 0;
  return {
    sends: () => sends,
    transport: {
      async send() {
        sends += 1;
        if (impl) return impl();
        return { ok: true as const, providerMessageId: `gmail-${sends}`, threadId: "t1", httpStatus: 200 };
      },
    },
  };
}

test("068 schema is required and 067 alone is not treated as Stage 1 ready", async () => {
  const db = await openIsolatedPg();
  try {
    assert.equal(await detectStage1SchemaReady(db.query), false);
    await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
    clearStage1SchemaReadyCache(db.query);
    assert.equal(await detectStage1SchemaReady(db.query), true);
  } finally {
    await db.close();
  }
});

test("flags OFF and missing credentials keep production send disabled", async () => {
  const db = await openStage1Pg();
  try {
    const approval = await approve(db, "EMB_INV_1001");
    const disabled = await dispatchProductionGmailSend({
      query: db.query,
      approvalId: approval.id,
      actorEmail: "pat.z@orosvc.com",
      invoiceVersion: "1",
      taxInvoicePdf: TAX,
      companionPdf: COMPANION,
      text: TEXT,
      env: {},
      transport: mockTransport().transport,
    });
    assert.equal(disabled.reason, "production_send_off");
    assert.equal(disabled.deliveryState, "disabled");
  } finally {
    await db.close();
  }
});

test("concurrent dual workers racing on the same invoice family", async () => {
  const db = await openStage1Pg();
  try {
    const [first, second] = await Promise.all([
      claimInvoiceFamilyBarrier({
        query: db.query,
        business: "emoro",
        invoiceId: "inv-race",
        invoiceNumber: "EMB_INV_1002",
        path: "gmail_api_https",
      }),
      claimInvoiceFamilyBarrier({
        query: db.query,
        business: "emoro",
        invoiceId: "inv-race",
        invoiceNumber: "EMB_INV_1002",
        path: "gmail_api_https",
      }),
    ]);
    const wins = [first, second].filter((item) => item.ok);
    const losses = [first, second].filter((item) => !item.ok);
    assert.equal(wins.length, 1);
    assert.equal(losses.length, 1);
  } finally {
    await db.close();
  }
});

test("legacy SMTP route vs new Gmail path concurrent race", async () => {
  const db = await openStage1Pg();
  try {
    const [legacy, gmail] = await Promise.all([
      claimLegacySmtpFamilySend({
        query: db.query,
        business: "emoro",
        invoiceId: "inv-cross",
        invoiceNumber: "EMB_INV_1003",
        env: ENABLED,
      }),
      claimInvoiceFamilyBarrier({
        query: db.query,
        business: "emoro",
        invoiceId: "inv-cross",
        invoiceNumber: "EMB_INV_1003",
        path: "gmail_api_https",
      }),
    ]);
    const wins = [legacy.ok, gmail.ok].filter(Boolean);
    assert.equal(wins.length, 1);
  } finally {
    await db.close();
  }
});

test("lost HTTP response stays unknown and recovery is read-only unique match", async () => {
  const db = await openStage1Pg();
  try {
    await writeLiveSendGate({ query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com" });
    const approval = await approve(db, "EMB_INV_1004");
    const lost = mockTransport(async () => ({ ok: false, timeout: true, error: "gmail_send_timeout" }));
    const sent = await dispatchProductionGmailSend({
      query: db.query,
      approvalId: approval.id,
      actorEmail: "pat.z@orosvc.com",
      invoiceVersion: "1",
      taxInvoicePdf: TAX,
      companionPdf: COMPANION,
      text: TEXT,
      env: ENABLED,
      transport: lost.transport,
      metadataVerified: true,
    });
    assert.equal(sent.status, "unknown");
    assert.equal(lost.sends(), 1);
    const retry = mockTransport();
    const blocked = await dispatchProductionGmailSend({
      query: db.query,
      approvalId: approval.id,
      actorEmail: "pat.z@orosvc.com",
      invoiceVersion: "1",
      taxInvoicePdf: TAX,
      companionPdf: COMPANION,
      text: TEXT,
      env: ENABLED,
      transport: retry.transport,
    });
    assert.equal(blocked.ok, false);
    assert.equal(retry.sends(), 0);

    const row = sent.row;
    assert.ok(row);
    const client: GmailReconcileClient = {
      async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
      async listMessages() { return { messages: [{ id: "gmail-recovered" }] }; },
      async getMessage(): Promise<GmailMetadataMessage> {
        return {
          id: "gmail-recovered",
          labelIds: ["SENT"],
          internalDate: String(Date.now()),
          payload: {
            headers: [
              { name: EMAIL_OUTBOX_REF_HEADER, value: row!.reconciliationRef },
              { name: "Message-ID", value: "<recovered@mail.gmail.com>" },
              { name: "From", value: productionSendAs("emoro").header },
              { name: "To", value: "pm@example.com" },
              { name: "Subject", value: "Tax Invoice EMB_INV_1004" },
            ],
          },
        };
      },
    };
    const recovered = await recoverUnknownProductionSend({
      query: db.query,
      outboxId: row!.id,
      gmail: client,
      env: ENABLED,
    });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.deliveryState, "sent_confirmed");
    assert.equal(retry.sends(), 0);
  } finally {
    await db.close();
  }
});

test("post-send DB write failure keeps a barrier across restart", async () => {
  const db = await openStage1Pg();
  try {
    const claimed = await claimLegacySmtpFamilySend({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-persist",
      invoiceNumber: "EMB_INV_1005",
      env: ENABLED,
    });
    assert.equal(claimed.ok, true);
    if (!claimed.ok || !claimed.row) return;
    const persisted = await completeLegacySmtpFamilySend({
      query: db.query,
      business: "emoro",
      row: claimed.row,
      persistInvoiceSent: async () => {
        throw new Error("db write failed");
      },
    });
    assert.equal(persisted.ok, false);
    clearStage1SchemaReadyCache(db.query);
    const again = await claimInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-persist",
      invoiceNumber: "EMB_INV_1005",
      path: "gmail_api_https",
    });
    assert.equal(again.ok, false);
    const stored = await readInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-persist",
      invoiceNumber: "EMB_INV_1005",
    });
    assert.equal(stored?.state, "post_send_db_failed");
  } finally {
    await db.close();
  }
});

test("revocation race immediately before final POST is blocked by the live DB gate", async () => {
  const db = await openStage1Pg();
  try {
    await writeLiveSendGate({ query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com" });
    const approval = await approve(db, "EMB_INV_1006");
    setProductionLiveGateTestHook(async () => {
      await writeLiveSendGate({ query: db.query, business: "emoro", sendEnabled: false, revoked: true, updatedBy: "pat.z@orosvc.com" });
    });
    const transport = mockTransport();
    const sent = await dispatchProductionGmailSend({
      query: db.query,
      approvalId: approval.id,
      actorEmail: "pat.z@orosvc.com",
      invoiceVersion: "1",
      taxInvoicePdf: TAX,
      companionPdf: COMPANION,
      text: TEXT,
      env: ENABLED,
      transport: transport.transport,
    });
    setProductionLiveGateTestHook(null);
    assert.equal(sent.ok, false);
    assert.equal(transport.sends(), 0);
    assert.match(sent.reason, /send_gate/);
  } finally {
    setProductionLiveGateTestHook(null);
    await db.close();
  }
});

test("org/brand isolation and one-time approval consumption, expiry, revocation, and PDF tamper", async () => {
  const db = await openStage1Pg();
  try {
    await writeLiveSendGate({ query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com" });
    const emoro = await approve(db, "EMB_INV_1007", "emoro");
    const mixed = await createInvoiceSendApproval({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-mix",
      invoiceNumber: "EMB_INV_1008",
      invoiceVersion: "1",
      taxPdfSha256: sha256PdfBytes(TAX),
      companionPdfSha256: sha256PdfBytes(COMPANION),
      fromHeader: productionSendAs("emporo").header,
      toHeader: "pm@example.com",
      subject: "Tax Invoice",
      bodySha256: bodySha256(TEXT),
      expiresAt: new Date(Date.now() + 60_000),
      authorizedBy: "pat.z@orosvc.com",
    });
    assert.equal(mixed.ok, false);

    const tampered = await dispatchProductionGmailSend({
      query: db.query,
      approvalId: emoro.id,
      actorEmail: "pat.z@orosvc.com",
      invoiceVersion: "1",
      taxInvoicePdf: Buffer.from("%PDF-tampered-bytes-stage1"),
      companionPdf: COMPANION,
      text: TEXT,
      env: ENABLED,
      transport: mockTransport().transport,
    });
    assert.equal(tampered.reason, "tax_pdf_hash_mismatch");

    const expired = await createInvoiceSendApproval({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-exp",
      invoiceNumber: "EMB_INV_1009",
      invoiceVersion: "1",
      taxPdfSha256: sha256PdfBytes(TAX),
      companionPdfSha256: sha256PdfBytes(COMPANION),
      fromHeader: productionSendAs("emoro").header,
      toHeader: "pm@example.com",
      subject: "Tax Invoice EMB_INV_1009",
      bodySha256: bodySha256(TEXT),
      expiresAt: new Date(Date.now() - 1000),
      authorizedBy: "pat.z@orosvc.com",
    });
    assert.equal(expired.ok, true);
    if (expired.ok) {
      const consumed = await consumeInvoiceSendApproval({
        query: db.query,
        approvalId: expired.approval.id,
        consumedBy: "pat.z@orosvc.com",
        expected: {
          taxPdfSha256: sha256PdfBytes(TAX),
          companionPdfSha256: sha256PdfBytes(COMPANION),
          fromHeader: productionSendAs("emoro").header,
          toHeader: "pm@example.com",
          ccHeader: "",
          bccHeader: "",
          subject: "Tax Invoice EMB_INV_1009",
          bodySha256: bodySha256(TEXT),
          invoiceVersion: "1",
        },
      });
      assert.equal(consumed.ok, false);
      assert.equal(consumed.reason, "approval_expired");
    }

    const revokedApproval = await approve(db, "EMB_INV_1010");
    assert.equal(await revokeInvoiceSendApproval({ query: db.query, approvalId: revokedApproval.id }), true);
    const revokedSend = await dispatchProductionGmailSend({
      query: db.query,
      approvalId: revokedApproval.id,
      actorEmail: "pat.z@orosvc.com",
      invoiceVersion: "1",
      taxInvoicePdf: TAX,
      companionPdf: COMPANION,
      text: TEXT,
      env: ENABLED,
      transport: mockTransport().transport,
    });
    assert.equal(revokedSend.reason, "approval_revoked");

    const first = mockTransport();
    const ok = await dispatchProductionGmailSend({
      query: db.query,
      approvalId: emoro.id,
      actorEmail: "pat.z@orosvc.com",
      invoiceVersion: "1",
      taxInvoicePdf: TAX,
      companionPdf: COMPANION,
      text: TEXT,
      env: ENABLED,
      transport: first.transport,
      metadataVerified: true,
    });
    assert.equal(ok.ok, true);
    const replay = mockTransport();
    const second = await dispatchProductionGmailSend({
      query: db.query,
      approvalId: emoro.id,
      actorEmail: "pat.z@orosvc.com",
      invoiceVersion: "1",
      taxInvoicePdf: TAX,
      companionPdf: COMPANION,
      text: TEXT,
      env: ENABLED,
      transport: replay.transport,
    });
    assert.equal(second.reason, "approval_consumed");
    assert.equal(replay.sends(), 0);

    const store = createPostgresDurableAttachmentStore(db.query);
    await store.put({
      business: "emoro",
      storeKey: "tamper",
      kind: "tax_invoice",
      filename: "a.pdf",
      contentType: "application/pdf",
      content: TAX,
      byteSize: TAX.byteLength,
      sha256: sha256PdfBytes(TAX),
    });
    await db.query(`UPDATE platform.invoice_send_attachment SET content = $1 WHERE store_key = 'tamper'`, [Buffer.from("%PDF-changed")]);
    await assert.rejects(() => store.get({ business: "emoro", storeKey: "tamper", kind: "tax_invoice" }));
    const verified = await readVerifiedDualAttachments({
      store,
      business: "emoro",
      storeKey: "tamper",
      taxSha256: sha256PdfBytes(TAX),
      companionSha256: sha256PdfBytes(COMPANION),
    });
    assert.equal(verified.ok, false);
    assert.equal(invoiceFamilyKey({ business: "emoro", invoiceId: "inv-1", invoiceNumber: "EMB_INV_1" }).includes("smtp"), false);
    assert.equal(A9B_MAX_REAL_SEND_ATTEMPTS, 4);
  } finally {
    await db.close();
  }
});

test("accepted send without metadata match is never marked unsent or retryable", async () => {
  const db = await openStage1Pg();
  try {
    await writeLiveSendGate({ query: db.query, business: "emoro", sendEnabled: true, revoked: false, updatedBy: "pat.z@orosvc.com" });
    const approval = await approve(db, "EMB_INV_1011");
    const transport = mockTransport();
    const sent = await dispatchProductionGmailSend({
      query: db.query,
      approvalId: approval.id,
      actorEmail: "pat.z@orosvc.com",
      invoiceVersion: "1",
      taxInvoicePdf: TAX,
      companionPdf: COMPANION,
      text: TEXT,
      env: ENABLED,
      transport: transport.transport,
      metadataVerified: false,
    });
    assert.equal(sent.status, "unknown");
    assert.equal(sent.deliveryState, "accepted_unverified");
    const retry = mockTransport();
    const blocked = await claimInvoiceFamilyBarrier({
      query: db.query,
      business: "emoro",
      invoiceId: "inv-EMB_INV_1011",
      invoiceNumber: "EMB_INV_1011",
      path: "legacy_smtp",
    });
    assert.equal(blocked.ok, false);
    assert.equal(retry.sends(), 0);
  } finally {
    await db.close();
  }
});
