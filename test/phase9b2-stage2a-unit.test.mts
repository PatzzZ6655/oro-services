import assert from "node:assert/strict";
import test from "node:test";
import {
  invoiceGmailProductionSendEnabled,
  invoiceGmailProductionStage2bProbeOnly,
  isPatPrivateTestInbox,
} from "@/lib/platform/gmail-production/flags";
import {
  EXACT_PRODUCTION_GMAIL_SCOPES,
  PRODUCTION_GMAIL_METADATA_SCOPE,
  PRODUCTION_GMAIL_SEND_SCOPE,
  clearProductionGmailTokenCache,
  refreshProductionGmailAccessToken,
  scopesSatisfied,
} from "@/lib/platform/gmail-production/oauth";
import {
  isStage2cSyntheticNumber,
  isUnifiedSyntheticRecord,
  SQL_INVOICE_PRODUCTION_VISIBLE,
} from "@/lib/platform/invoices/synthetic-isolation";
import { handleInvoiceGmailRequest } from "@/lib/platform/gmail-production/invoice-gmail-handler";
import type { Query } from "@/lib/jobs/queries";

const EXACT = `${PRODUCTION_GMAIL_SEND_SCOPE} ${PRODUCTION_GMAIL_METADATA_SCOPE}`;
const CREDS = {
  INVOICE_GMAIL_PRODUCTION_CLIENT_ID: "prod-client.apps.googleusercontent.com",
  INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET: "secret",
  INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN: "refresh",
  INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
  INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE: PRODUCTION_GMAIL_METADATA_SCOPE,
};

test("F45 exact least-privilege scopes reject empty, broad, and unknown grants", () => {
  assert.equal(scopesSatisfied(""), false);
  assert.equal(scopesSatisfied("   "), false);
  assert.equal(scopesSatisfied(EXACT), true);
  assert.equal(scopesSatisfied(`${PRODUCTION_GMAIL_METADATA_SCOPE} ${PRODUCTION_GMAIL_SEND_SCOPE}`), true);
  assert.equal(scopesSatisfied("https://mail.google.com/"), false);
  assert.equal(scopesSatisfied(`${EXACT} https://mail.google.com/`), false);
  assert.equal(scopesSatisfied("https://www.googleapis.com/auth/gmail.readonly"), false);
  assert.equal(scopesSatisfied("https://www.googleapis.com/auth/gmail.modify"), false);
  assert.equal(scopesSatisfied("https://www.googleapis.com/auth/gmail.settings.basic"), false);
  assert.equal(scopesSatisfied("https://www.googleapis.com/auth/gmail.settings.sharing"), false);
  assert.equal(scopesSatisfied(PRODUCTION_GMAIL_SEND_SCOPE), false);
  assert.deepEqual([...EXACT_PRODUCTION_GMAIL_SCOPES], [PRODUCTION_GMAIL_SEND_SCOPE, PRODUCTION_GMAIL_METADATA_SCOPE]);
});

test("F45 omitted refresh scope requires tokeninfo and fails closed without it", async () => {
  clearProductionGmailTokenCache();
  const omitted = await refreshProductionGmailAccessToken({
    env: CREDS,
    fetchImpl: async (url) => {
      if (String(url).includes("/tokeninfo")) {
        return new Response(JSON.stringify({ scope: EXACT }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ access_token: "tok", token_type: "Bearer", expires_in: 3600 }), { status: 200 });
    },
  });
  assert.equal(omitted.ok, true);

  clearProductionGmailTokenCache();
  const missing = await refreshProductionGmailAccessToken({
    env: CREDS,
    fetchImpl: async (url) => {
      if (String(url).includes("/tokeninfo")) return new Response("nope", { status: 400 });
      return new Response(JSON.stringify({ access_token: "tok", token_type: "Bearer", expires_in: 3600 }), { status: 200 });
    },
  });
  assert.equal(missing.ok, false);

  clearProductionGmailTokenCache();
  const broad = await refreshProductionGmailAccessToken({
    env: CREDS,
    fetchImpl: async () => new Response(JSON.stringify({
      access_token: "tok",
      token_type: "Bearer",
      expires_in: 3600,
      scope: "https://mail.google.com/",
    }), { status: 200 }),
  });
  assert.equal(broad.ok, false);
  if (!broad.ok) assert.equal(broad.reason, "token_scope_mismatch");
});

test("F45 token cache is credential-scoped and rechecks stored exact scopes", async () => {
  clearProductionGmailTokenCache();
  let refreshes = 0;
  const fetchImpl: typeof fetch = async () => {
    refreshes += 1;
    return new Response(JSON.stringify({
      access_token: `tok-${refreshes}`,
      token_type: "Bearer",
      expires_in: 3600,
      scope: EXACT,
    }), { status: 200 });
  };
  const first = await refreshProductionGmailAccessToken({ env: CREDS, fetchImpl });
  const cached = await refreshProductionGmailAccessToken({ env: CREDS, fetchImpl });
  assert.equal(first.ok, true);
  assert.equal(cached.ok, true);
  assert.equal(refreshes, 1);
});

test("F57 exclusive probe mode stays on when SEND is accidentally true", () => {
  assert.equal(invoiceGmailProductionStage2bProbeOnly({
    INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED: "true",
    INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
  }), true);
});

test("F48 Stage 2 recipient stays on the Gmail inbox only", () => {
  assert.equal(isPatPrivateTestInbox("zhuyubskl@gmail.com"), true);
  assert.equal(isPatPrivateTestInbox("zhuyubskl@hotmail.com"), false);
  assert.equal(invoiceGmailProductionSendEnabled({}), false);
  assert.equal(invoiceGmailProductionStage2bProbeOnly({
    INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED: "true",
  }), true);
});

test("F43 unified synthetic predicate requires is_test, inactive, and TEST_INV_S", () => {
  assert.equal(isUnifiedSyntheticRecord({ isTest: true, inactive: true, invoiceNumber: "TEST_INV_S901", jobId: "stage2c-synthetic-emoro", notionId: "stage2c-notion-s901", business: "emoro", orgId: "oro" }), true);
  assert.equal(isUnifiedSyntheticRecord({ isTest: true, inactive: true, invoiceNumber: "TEST_INV_S901", jobId: "stage2c-synthetic-emoro", notionId: "stage2c-notion-s901", business: "emoro" }), false);
  assert.equal(isUnifiedSyntheticRecord({ isTest: true, inactive: true, invoiceNumber: "TEST_INV_S901" }), false);
  assert.equal(isUnifiedSyntheticRecord({ isTest: true, inactive: true, invoiceNumber: "TEST_INV_S903", jobId: "stage2c-synthetic-emoro" }), false);
  assert.equal(isUnifiedSyntheticRecord({ isTest: true, inactive: false, invoiceNumber: "TEST_INV_S901", jobId: "stage2c-synthetic-emoro" }), false);
  assert.equal(isUnifiedSyntheticRecord({ isTest: false, inactive: true, invoiceNumber: "TEST_INV_S901", jobId: "stage2c-synthetic-emoro" }), false);
  assert.equal(isUnifiedSyntheticRecord({ isTest: true, inactive: true, invoiceNumber: "EMB_INV_0199" }), false);
  assert.equal(isStage2cSyntheticNumber("TEST_INV_S901"), true);
  assert.equal(isStage2cSyntheticNumber("TEST_INV_S902"), true);
  assert.equal(isStage2cSyntheticNumber("TEST_INV_S001"), false);
  assert.equal(isStage2cSyntheticNumber("TEST_INV_S903"), false);
  assert.match(SQL_INVOICE_PRODUCTION_VISIBLE, /inactive/);
  assert.match(SQL_INVOICE_PRODUCTION_VISIBLE, /\^TEST_INV_S\[0-9\]\+\$/);
});

test("F44/F46 Stage 2B handler modes fail closed except probe and close-only gate", async () => {
  const writes: string[] = [];
  const query = (async (sql: string) => {
    if (/^\s*(INSERT|UPDATE|DELETE|TRUNCATE)/i.test(sql)) writes.push(sql);
    if (sql.includes("to_regclass") || sql.includes("count(*)")) return [{ present: 6 }];
    if (sql.includes("invoice_gmail_send_gate") && sql.includes("SELECT")) return [{ send_enabled: false, revoked: true }];
    return [];
  }) as Query;
  const env = {
    INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED: "true",
  };
  const owner = { email: "pat.z@orosvc.com", name: "Pat" };
  const staff = { email: "staff@orosvc.com", name: "Staff" };
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com,staff@orosvc.com";

  const nonOwner = await handleInvoiceGmailRequest({
    session: staff,
    body: { mode: "probe" },
    query,
    env,
    gmail: {
      async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
      async listMessages() { return { messages: [], nextPageToken: null, resultSizeEstimate: 0 }; },
      async getMessage() { return { id: "", labelIds: [], payload: { headers: [] } }; },
    },
  });
  assert.equal(nonOwner.status, 403);

  for (const mode of ["approve", "enqueue", "dispatch", "send", "cancel", "reconcile"]) {
    const denied = await handleInvoiceGmailRequest({
      session: owner,
      body: { mode, jobId: "job", invoiceNumber: "TEST_INV_S901" },
      query,
      env,
    });
    assert.equal(denied.status, 403);
    const body = await denied.json() as { reason?: string };
    assert.equal(body.reason, "stage2b_probe_only");
  }

  const enable = await handleInvoiceGmailRequest({
    session: owner,
    body: { mode: "gate", org_id: "oro", business: "emoro", sendEnabled: true },
    query,
    env,
  });
  assert.equal(enable.status, 403);

  const missing = await handleInvoiceGmailRequest({
    session: owner,
    body: { mode: "gate", sendEnabled: false },
    query,
    env,
  });
  assert.equal(missing.status, 400);

  const closed = await handleInvoiceGmailRequest({
    session: owner,
    body: { mode: "gate", org_id: "oro", business: "emoro", enabled: false },
    query,
    env,
  });
  assert.equal(closed.status, 200);
  assert.equal(writes.some((sql) => sql.includes("invoice_gmail_send_gate")), true);
});
