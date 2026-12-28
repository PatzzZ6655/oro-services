import assert from "node:assert/strict";
import test from "node:test";
import { A9B_MAX_REAL_SEND_ATTEMPTS, invoiceA9BControlledSendEnabled } from "@/lib/platform/billing/a9b-controlled-send";
import { invoiceA8OutboxEnabled } from "@/lib/platform/billing/invoice-outbox";
import { bindOwnerActor, bindServerActor } from "@/lib/platform/gmail-production/auth";
import { invoiceBaseFamilyKey } from "@/lib/platform/gmail-production/family-key";
import { haltProductionGmailAuth, productionCredentialFingerprint } from "@/lib/platform/gmail-production/oauth";
import { verifyProductionGmailProfile } from "@/lib/platform/gmail-production/transport";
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
import { STAGE2_PASSED_PROBES, stage2RfcMessageIdsAreDistinct, verifyStage2ProbeMetadata } from "@/lib/platform/gmail-production/stage2-probes";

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
  assert.equal(productionGmailCredentialsPresent({
    INVOICE_GMAIL_PRODUCTION_CLIENT_ID: "drive-client",
    INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET: "secret",
    INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN: "refresh",
    INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
    GOOGLE_CLIENT_ID: "drive-client",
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
  assert.equal(bindServerActor({ session, business: "emoro", invoiceNumber: "EMB_INV_0017", clientApproved: true }).ok, false);
  assert.equal(bindServerActor({ session: null, business: "emoro", invoiceNumber: "EMB_INV_0017" }).ok, false);
  const staff = bindOwnerActor({
    session: { email: "staff@orosvc.com", name: "Staff" },
    record: { orgId: "oro", business: "emoro", invoiceId: "1", invoiceNumber: "EMB_INV_0017", notionId: "n", rootInvoiceId: "1", liveVersion: "1" },
    allowlistRaw: "pat.z@orosvc.com,staff@orosvc.com",
  });
  assert.equal(staff.ok, false);
  if (!staff.ok) assert.equal(staff.status, 403);
  const cross = bindOwnerActor({
    session,
    record: { orgId: "oro", business: "emoro", invoiceId: "1", invoiceNumber: "EMB_INV_0017", notionId: "n", rootInvoiceId: "1", liveVersion: "1" },
    clientBusiness: "emporo",
  });
  assert.equal(cross.ok, false);
  assert.equal(
    invoiceBaseFamilyKey({ business: "emoro", invoiceId: "root", invoiceNumber: "EMB_INV_100" }),
    invoiceBaseFamilyKey({ business: "emoro", invoiceId: "rev", invoiceNumber: "EMB_INV_100-R1", rootInvoiceId: "root" }),
  );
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
    beforePost: async () => ({ ok: true }),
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
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (String(url).includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "token", token_type: "Bearer", expires_in: 3600, scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.metadata" }), { status: 200, headers: { "content-type": "application/json" } });
      }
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
    env: {
      INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: "true",
      INVOICE_GMAIL_PRODUCTION_CLIENT_ID: "prod-client.apps.googleusercontent.com",
      INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET: "secret",
      INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN: "refresh",
      INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
    },
    fetchImpl: async (url) => {
      if (String(url).includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "token", token_type: "Bearer", expires_in: 3600, scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.metadata" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("   ", { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  await assert.rejects(() => invalid.listMessages({ userId: "me", maxResults: 50 }), ProductionGmailResponseError);
});

test("F33 OAuth cache is credential-scoped and profile mismatch aborts", async () => {
  clearProductionGmailTokenCache();
  const envA = {
    INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
    INVOICE_GMAIL_PRODUCTION_CLIENT_ID: "prod-a.apps.googleusercontent.com",
    INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET: "secret",
    INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN: "refresh-a",
    INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
  };
  const envB = { ...envA, INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN: "refresh-b" };
  assert.notEqual(productionCredentialFingerprint(envA), productionCredentialFingerprint(envB));
  let refreshes = 0;
  const fetchImpl: typeof fetch = async (url) => {
    if (String(url).includes("oauth2.googleapis.com/token")) {
      refreshes += 1;
      return new Response(JSON.stringify({ access_token: `tok-${refreshes}`, token_type: "Bearer", expires_in: 3600, scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.metadata" }), { status: 200 });
    }
    return new Response(JSON.stringify({ emailAddress: "other@orosvc.com" }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const first = await refreshProductionGmailAccessToken({ env: envA, fetchImpl });
  assert.equal(first.ok, true);
  const cached = await refreshProductionGmailAccessToken({ env: envA, fetchImpl });
  assert.equal(cached.ok, true);
  assert.equal(refreshes, 1);
  const swapped = await refreshProductionGmailAccessToken({ env: envB, fetchImpl });
  assert.equal(swapped.ok, true);
  assert.equal(refreshes, 2);
  const mismatch = await verifyProductionGmailProfile({ env: envA, fetchImpl, accessToken: "tok-1" });
  assert.equal(mismatch.ok, false);
  const unauthorized = await refreshProductionGmailAccessToken({
    env: { ...envA, INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN: "refresh-c" },
    fetchImpl: async () => new Response("nope", { status: 401 }),
  });
  assert.equal(unauthorized.ok, false);
  haltProductionGmailAuth(envA);
  const scope = await refreshProductionGmailAccessToken({
    env: envA,
    fetchImpl: async () => new Response(JSON.stringify({
      access_token: "tok",
      token_type: "Bearer",
      expires_in: 3600,
      scope: "https://www.googleapis.com/auth/gmail.readonly",
    }), { status: 200 }),
  });
  assert.equal(scope.ok, false);
  if (!scope.ok) assert.equal(scope.reason, "token_scope_mismatch");
});

function probeMessage(probe: (typeof STAGE2_PASSED_PROBES)[number], patch: { subject?: string; rfc?: string } = {}) {
  return {
    id: probe.id,
    labelIds: ["SENT"],
    payload: {
      headers: [
        { name: "X-ORO-Outbox-Ref", value: probe.expectedRef },
        { name: "Message-ID", value: patch.rfc ?? probe.expectedRfcMessageId },
        { name: "From", value: probe.expectedFrom },
        { name: "To", value: probe.expectedTo },
        { name: "Subject", value: patch.subject ?? probe.expectedSubject },
      ],
    },
  };
}

test("F41 Stage 2 rejects wrong RFC Message-ID, duplicate RFC IDs, and altered Subject", () => {
  const primary = STAGE2_PASSED_PROBES[0]!;
  const valid = verifyStage2ProbeMetadata({
    probeId: primary.id,
    mailbox: "pat.z@orosvc.com",
    message: probeMessage(primary),
  });
  assert.equal(valid.ok, true);
  const wrongRfc = verifyStage2ProbeMetadata({
    probeId: primary.id,
    mailbox: "pat.z@orosvc.com",
    message: probeMessage(primary, { rfc: "<wrong-but-valid@mail.gmail.com>" }),
  });
  assert.equal(wrongRfc.ok, false);
  if (!wrongRfc.ok) assert.equal(wrongRfc.reason, "probe_rfc_message_id_mismatch");
  const altered = verifyStage2ProbeMetadata({
    probeId: primary.id,
    mailbox: "pat.z@orosvc.com",
    message: probeMessage(primary, { subject: "[ORO-9B2-HEADER-PROBE] Altered Subject" }),
  });
  assert.equal(altered.ok, false);
  if (!altered.ok) assert.equal(altered.reason, "probe_subject_mismatch");
  assert.equal(stage2RfcMessageIdsAreDistinct([
    primary.expectedRfcMessageId,
    STAGE2_PASSED_PROBES[1]!.expectedRfcMessageId,
    STAGE2_PASSED_PROBES[2]!.expectedRfcMessageId,
  ]), true);
  assert.equal(stage2RfcMessageIdsAreDistinct([
    primary.expectedRfcMessageId,
    primary.expectedRfcMessageId,
    STAGE2_PASSED_PROBES[2]!.expectedRfcMessageId,
  ]), false);
});
