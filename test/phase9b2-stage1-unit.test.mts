import assert from "node:assert/strict";
import test from "node:test";
import { A9B_MAX_REAL_SEND_ATTEMPTS, invoiceA9BControlledSendEnabled } from "@/lib/platform/billing/a9b-controlled-send";
import { invoiceA8OutboxEnabled } from "@/lib/platform/billing/invoice-outbox";
import { bindServerActor } from "@/lib/platform/gmail-production/auth";
import {
  GMAIL_LIST_FIELDS,
  parseGmailListResponse,
  parseGmailSendResponse,
} from "@/lib/platform/gmail-production/f24-parse";
import {
  invoiceGmailFamilyBarrierEnabled,
  invoiceGmailProductionApprovalEnabled,
  invoiceGmailProductionReconcileEnabled,
  invoiceGmailProductionSendEnabled,
  productionGmailCredentialsPresent,
} from "@/lib/platform/gmail-production/flags";
import { bodySha256, buildProductionMime } from "@/lib/platform/gmail-production/mime";
import { refreshProductionGmailAccessToken, clearProductionGmailTokenCache } from "@/lib/platform/gmail-production/oauth";
import { createProductionGmailReconcileClient, ProductionGmailResponseError } from "@/lib/platform/gmail-production/reconcile-client";
import { assertProductionSendAs, productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { sendProductionGmailMessage } from "@/lib/platform/gmail-production/transport";
import { invoiceA9BGmailUnknownReconcileEnabled } from "@/lib/platform/outbox/gmail-reconcile";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";

const TAX = Buffer.from("%PDF-tax-invoice-bytes");
const COMPANION = Buffer.from("%PDF-work-summary-bytes");

test("production Gmail flags stay default OFF and do not reuse A9B gates", () => {
  assert.equal(invoiceGmailProductionSendEnabled({}), false);
  assert.equal(invoiceGmailProductionReconcileEnabled({}), false);
  assert.equal(invoiceGmailProductionApprovalEnabled({}), false);
  assert.equal(invoiceGmailFamilyBarrierEnabled({}), false);
  assert.equal(invoiceGmailProductionSendEnabled({ INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true" }), true);
  assert.equal(invoiceGmailFamilyBarrierEnabled({ INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true" }), true);
  assert.equal(invoiceA9BControlledSendEnabled({ INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true" }), false);
  assert.equal(invoiceA9BGmailUnknownReconcileEnabled({ INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: "true" }), false);
  assert.equal(invoiceA8OutboxEnabled({ INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true" }), false);
  assert.equal(A9B_MAX_REAL_SEND_ATTEMPTS, 4);
});

test("production credentials reject the isolated A9B test project and stay absent by default", () => {
  assert.equal(productionGmailCredentialsPresent({}), false);
  assert.equal(productionGmailCredentialsPresent({
    INVOICE_GMAIL_PRODUCTION_CLIENT_ID: "865378277531-abc.apps.googleusercontent.com",
    INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET: "secret",
    INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN: "refresh",
    INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
  }), false);
  assert.equal(productionGmailCredentialsPresent({
    GOOGLE_CLIENT_ID: "drive-client",
    GOOGLE_CLIENT_SECRET: "drive-secret",
    GOOGLE_DRIVE_REFRESH_TOKEN: "drive-refresh",
  }), false);
});

test("Send-As identities are brand-strict", () => {
  assert.equal(productionSendAs("emoro").header, "Emoro Building <info.emoro@orosvc.com>");
  assert.equal(productionSendAs("emporo").header, "Emporo Plumbing <info.emporo@orosvc.com>");
  assert.equal(assertProductionSendAs({ business: "emoro", fromHeader: productionSendAs("emoro").header }).ok, true);
  assert.equal(assertProductionSendAs({ business: "emoro", fromHeader: productionSendAs("emporo").header }).ok, false);
  assert.equal(assertProductionSendAs({ business: "emporo", fromHeader: "Emoro Building <info.emporo@orosvc.com>" }).ok, false);
});

test("server actor binding rejects client approval and brand mixing", () => {
  const session = { email: "pat.z@orosvc.com", name: "Pat" };
  assert.equal(bindServerActor({ session, business: "emoro", invoiceNumber: "EMB_INV_0017" }).ok, true);
  assert.equal(bindServerActor({ session, business: "emoro", invoiceNumber: "EMP_INV_0017" }).ok, false);
  assert.equal(bindServerActor({ session, business: "emoro", invoiceNumber: "EMB_INV_0017", clientApproved: true }).ok, false);
  assert.equal(bindServerActor({ session: null, business: "emoro", invoiceNumber: "EMB_INV_0017" }).ok, false);
});

test("MIME builder verifies PDF size and SHA-256 and injects X-ORO-Outbox-Ref", () => {
  const tax = {
    filename: "EMB_INV_0017_Tax-Invoice.pdf",
    contentType: "application/pdf" as const,
    content: TAX,
    sha256: sha256PdfBytes(TAX),
    byteSize: TAX.byteLength,
  };
  const companion = {
    filename: "EMB_INV_0017_Work-Summary.pdf",
    contentType: "application/pdf" as const,
    content: COMPANION,
    sha256: sha256PdfBytes(COMPANION),
    byteSize: COMPANION.byteLength,
  };
  const built = buildProductionMime({
    from: productionSendAs("emoro").header,
    to: "pm@example.com",
    cc: "office@example.com",
    subject: "Tax Invoice",
    text: "Please find the invoice attached.",
    rfcMessageId: "<prod-1@orosvc.com>",
    reconciliationRef: "oro-outbox:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    attachments: [tax, companion],
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  const rfc822 = built.rfc822.toString("utf8");
  assert.match(rfc822, /X-ORO-Outbox-Ref: oro-outbox:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/);
  assert.match(rfc822, /Cc: office@example.com/);
  assert.match(rfc822, /size=22/);
  const tampered = buildProductionMime({
    from: productionSendAs("emoro").header,
    to: "pm@example.com",
    subject: "Tax Invoice",
    text: "Please find the invoice attached.",
    rfcMessageId: "<prod-1@orosvc.com>",
    reconciliationRef: "oro-outbox:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    attachments: [{ ...tax, sha256: "0".repeat(64) }, companion],
  });
  assert.equal(tampered.ok, false);
  assert.equal(bodySha256("abc").length, 64);
});

test("F24 strict list parsing fail-closes invalid bodies and empty estimates", () => {
  const empty = parseGmailListResponse({ body: "", httpStatus: 200, contentType: "application/json" });
  assert.equal(empty.ok, false);
  if (!empty.ok) {
    assert.equal(empty.reason, "response_invalid");
    assert.equal(empty.diagnostics.kind, "empty_body");
    assert.equal(empty.diagnostics.requestedFields, GMAIL_LIST_FIELDS);
    assert.equal("body" in empty.diagnostics, false);
  }
  const whitespace = parseGmailListResponse({ body: "   \n", httpStatus: 200, contentType: "application/json" });
  assert.equal(whitespace.ok, false);
  const truncated = parseGmailListResponse({ body: "{\"messages\":[", httpStatus: 200, contentType: "application/json" });
  assert.equal(truncated.ok, false);
  if (!truncated.ok) assert.equal(truncated.diagnostics.kind, "truncated_json");
  const nonJson = parseGmailListResponse({ body: "<html>nope</html>", httpStatus: 200, contentType: "text/html" });
  assert.equal(nonJson.ok, false);
  const missingEstimate = parseGmailListResponse({ body: "{}", httpStatus: 200, contentType: "application/json" });
  assert.equal(missingEstimate.ok, false);
  const positiveEmpty = parseGmailListResponse({
    body: JSON.stringify({ resultSizeEstimate: 2 }),
    httpStatus: 200,
    contentType: "application/json",
  });
  assert.equal(positiveEmpty.ok, false);
  const validEmpty = parseGmailListResponse({
    body: JSON.stringify({ resultSizeEstimate: 0 }),
    httpStatus: 200,
    contentType: "application/json",
  });
  assert.equal(validEmpty.ok, true);
  const listed = parseGmailListResponse({
    body: JSON.stringify({ messages: [{ id: "abc" }], resultSizeEstimate: 1 }),
    httpStatus: 200,
    contentType: "application/json",
  });
  assert.equal(listed.ok, true);
  const sendMissing = parseGmailSendResponse({ body: "{}", httpStatus: 200, contentType: "application/json" });
  assert.equal(sendMissing.ok, false);
});

test("production transport and OAuth stay disabled without flags or credentials", async () => {
  clearProductionGmailTokenCache();
  const token = await refreshProductionGmailAccessToken({
    env: {},
    fetchImpl: async () => {
      throw new Error("live network forbidden");
    },
  });
  assert.equal(token.ok, false);
  const sent = await sendProductionGmailMessage({
    env: {},
    fetchImpl: async () => {
      throw new Error("live network forbidden");
    },
    message: {
      from: productionSendAs("emoro").header,
      to: "pm@example.com",
      subject: "Tax Invoice",
      text: "body",
      rfcMessageId: "<prod-1@orosvc.com>",
      reconciliationRef: "oro-outbox:1",
      attachments: [{
        filename: "a.pdf",
        contentType: "application/pdf",
        content: TAX,
        sha256: sha256PdfBytes(TAX),
        byteSize: TAX.byteLength,
      }],
    },
  });
  assert.equal(sent.ok, false);
});

test("F24 production reconcile client requests exact fields and metadata allowlist", async () => {
  const calls: string[] = [];
  const client = createProductionGmailReconcileClient({
    env: {
      INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: "true",
      INVOICE_GMAIL_PRODUCTION_CLIENT_ID: "prod-client.apps.googleusercontent.com",
      INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET: "secret",
      INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN: "refresh",
      INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
    },
    accessToken: "token",
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (String(url).includes("/profile")) {
        return new Response(JSON.stringify({ emailAddress: "pat.z@orosvc.com" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (String(url).includes("/messages?")) {
        return new Response(JSON.stringify({ resultSizeEstimate: 0 }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({
        id: "m1",
        labelIds: ["SENT"],
        internalDate: "1",
        payload: { headers: [{ name: "From", value: "Emoro Building <info.emoro@orosvc.com>" }] },
      }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  await client.getProfile();
  const listed = await client.listMessages({ userId: "me", labelIds: ["SENT"], maxResults: 50 });
  assert.equal((listed.messages ?? []).length, 0);
  await client.getMessage({
    userId: "me",
    id: "m1",
    format: "metadata",
    metadataHeaders: ["X-ORO-Outbox-Ref", "Message-ID", "From", "To", "Subject"],
  });
  assert.equal(calls.some((url) => url.includes("fields=messages%28id%29%2CnextPageToken%2CresultSizeEstimate") || url.includes("fields=messages(id),nextPageToken,resultSizeEstimate")), true);
  assert.equal(calls.some((url) => url.includes("format=metadata")), true);
  assert.equal(calls.some((url) => url.includes("metadataHeaders=X-ORO-Outbox-Ref")), true);

  const invalid = createProductionGmailReconcileClient({
    accessToken: "token",
    fetchImpl: async () => new Response("   ", { status: 200, headers: { "content-type": "application/json" } }),
  });
  await assert.rejects(() => invalid.listMessages({ userId: "me", maxResults: 50 }), ProductionGmailResponseError);
});
