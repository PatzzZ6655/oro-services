import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { GET as stageGet, POST as stagePost } from "@/app/internal/api/platform/stage2cd/route";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { EMAIL_OUTBOX_REF_HEADER } from "@/lib/platform/outbox/types";
import { emailReconciliationRef } from "@/lib/platform/outbox/idempotency";
import {
  GMAIL_METADATA_SCOPE,
  reconcileGmailSentByOutboxRef,
  type GmailMetadataMessage,
  type GmailReconcileClient,
} from "@/lib/platform/outbox/gmail-reconcile";
import { invoiceFamilyKey } from "@/lib/platform/gmail-production/family-key";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { setGmailRouteTestHooks } from "@/lib/platform/gmail-production/route-test-hooks";
import { clearProductionGmailTokenCache } from "@/lib/platform/gmail-production/oauth";
import { computeMigrationChecksum } from "@/lib/platform/migrations/ledger";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";

const claimedAt = new Date().toISOString();
const target = {
  reconciliationRef: "oro-outbox:target",
  from: "Emoro Building <info.emoro@orosvc.com>",
  to: "zhuyubskl@gmail.com",
  subject: "Tax Invoice TEST_INV_R7224313181",
  claimedAt,
  mailbox: "pat.z@orosvc.com",
};

const OUTBOX_ID = "194f1db9-1402-4542-9061-d72a9362f573";
const SESSION_ID = "e3384257-44da-490e-9d3e-d9afb6d5ce7a";
const PROVIDER_ID = "1a2c16251162ad4a";
const JOB_ID = "stage2cd-b233d7fb138f1ed7-emoro";
const INVOICE_NUMBER = "TEST_INV_R7224313181";
const SUBJECT = `Tax Invoice ${INVOICE_NUMBER}`;
const REF = emailReconciliationRef(OUTBOX_ID);
const RFC_ID = "<recovered-emoro@mail.gmail.com>";

const CREDS = {
  INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED: "true",
  INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE: "gmail_metadata_bounded",
  INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE: "https://www.googleapis.com/auth/gmail.metadata",
  INVOICE_GMAIL_PRODUCTION_MAILBOX: "pat.z@orosvc.com",
  INVOICE_GMAIL_PRODUCTION_CLIENT_ID: "prod-client.apps.googleusercontent.com",
  INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET: "secret",
  INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN: "refresh",
};

function message(id: string, patch: Partial<GmailMetadataMessage> & { ref?: string; ageMs?: number } = {}): GmailMetadataMessage {
  return {
    id,
    labelIds: patch.labelIds ?? ["SENT"],
    internalDate: String(Date.now() - (patch.ageMs ?? 0)),
    payload: {
      headers: [
        { name: EMAIL_OUTBOX_REF_HEADER, value: patch.ref ?? (id === "target-id" ? target.reconciliationRef : `other-${id}`) },
        { name: "Message-ID", value: `<${id}@mail.gmail.com>` },
        { name: "From", value: target.from },
        { name: "To", value: target.to },
        { name: "Subject", value: target.subject },
      ],
    },
  };
}

function client(messages: GmailMetadataMessage[], gets: string[]): GmailReconcileClient {
  return {
    async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
    async listMessages() { return { messages: messages.map((item) => ({ id: item.id })), nextPageToken: null }; },
    async getMessage(request) {
      gets.push(request.id);
      const found = messages.find((item) => item.id === request.id);
      if (!found) throw new Error("404 not found");
      return found;
    },
  };
}

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function request(path: string, cookie: string, body?: Record<string, unknown>): Request {
  return new Request(`http://localhost${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      cookie: `${SESSION_COOKIE}=${cookie}`,
      origin: "http://localhost",
      host: "www.orosvc.com",
      "content-type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

type FakeMessage = {
  id: string;
  from?: string;
  to?: string;
  subject?: string;
  ref?: string | null;
  rfc?: string;
  internalDate?: string;
  labelIds?: string[];
};

type FakeHttp = {
  fetchImpl: typeof fetch;
  tokenCalls: number;
  sendCalls: number;
  getCalls: string[];
};

function createFakeGmailHttp(options: {
  mailbox?: string;
  messages?: FakeMessage[];
  getStatus?: number;
  listStatus?: number;
  hangFetch?: boolean;
  hangBody?: boolean;
  truncate?: boolean;
  omitTokenScope?: boolean;
  delayMs?: number;
} = {}): FakeHttp {
  const state: FakeHttp = {
    tokenCalls: 0,
    sendCalls: 0,
    getCalls: [],
    fetchImpl: async () => new Response("unused"),
  };
  const messages = options.messages ?? [{
    id: PROVIDER_ID,
    from: productionSendAs("emoro").header,
    to: "zhuyubskl@gmail.com",
    subject: SUBJECT,
    ref: REF,
    rfc: RFC_ID,
    internalDate: String(Date.now()),
    labelIds: ["SENT"],
  }];
  state.fetchImpl = (async (url, init) => {
    const href = String(url);
    const method = (init?.method ?? "GET").toUpperCase();
    if (href.includes("gmail.googleapis.com") && (method === "POST" || href.includes("/send"))) {
      state.sendCalls += 1;
      throw new Error("send_forbidden");
    }
    if (options.delayMs && href.includes("gmail.googleapis.com")) {
      await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    }
    if (options.hangFetch && href.includes("gmail.googleapis.com")) {
      return new Promise(() => undefined);
    }
    if (href.includes("oauth2.googleapis.com/tokeninfo")) {
      return jsonResponse({ scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.metadata" });
    }
    if (href.includes("oauth2.googleapis.com/token")) {
      state.tokenCalls += 1;
      return jsonResponse({
        access_token: "token-1",
        token_type: "Bearer",
        expires_in: 3600,
        ...(options.omitTokenScope ? {} : { scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.metadata" }),
      });
    }
    if (options.hangBody && href.includes("gmail.googleapis.com")) {
      return {
        status: 200,
        ok: true,
        headers: { get: () => "application/json" },
        text: () => new Promise(() => undefined),
      } as unknown as Response;
    }
    if (href.includes("/profile")) {
      return jsonResponse({ emailAddress: options.mailbox ?? "pat.z@orosvc.com" });
    }
    if (options.listStatus && href.includes("/messages?")) {
      return jsonResponse({ error: "denied" }, options.listStatus);
    }
    if (href.includes("/messages?")) {
      if (options.truncate) {
        const page = new URL(href).searchParams.get("pageToken") ?? "0";
        const next = String(Number(page) + 1);
        return jsonResponse({
          messages: [
            ...(page === "0" ? [{ id: PROVIDER_ID }] : []),
            ...Array.from({ length: 49 }, (_, index) => ({ id: `win-${page}-${index}` })),
          ],
          nextPageToken: next,
          resultSizeEstimate: 777,
        });
      }
      return jsonResponse({
        messages: messages.map((item) => ({ id: item.id })),
        nextPageToken: null,
        resultSizeEstimate: messages.length,
      });
    }
    const idMatch = href.match(/\/messages\/([^/?]+)/);
    if (idMatch) {
      const id = decodeURIComponent(idMatch[1] ?? "");
      state.getCalls.push(id);
      if (options.getStatus) return jsonResponse({ error: "missing" }, options.getStatus);
      const found = messages.find((item) => item.id === id) ?? (id.startsWith("win-")
        ? { id, from: productionSendAs("emoro").header, to: "zhuyubskl@gmail.com", subject: SUBJECT, ref: `other-${id}`, rfc: `<${id}@mail.gmail.com>`, internalDate: String(Date.now()), labelIds: ["SENT"] }
        : null);
      if (!found) return jsonResponse({ error: "not found" }, 404);
      const headers = [
        ...(found.ref ? [{ name: EMAIL_OUTBOX_REF_HEADER, value: found.ref }] : []),
        { name: "Message-ID", value: found.rfc ?? `<${found.id}@mail.gmail.com>` },
        { name: "From", value: found.from ?? productionSendAs("emoro").header },
        { name: "To", value: found.to ?? "zhuyubskl@gmail.com" },
        { name: "Subject", value: found.subject ?? SUBJECT },
      ];
      return jsonResponse({
        id: found.id,
        labelIds: found.labelIds ?? ["SENT"],
        internalDate: found.internalDate ?? String(Date.now()),
        payload: { headers },
      });
    }
    return jsonResponse({ error: "unexpected" }, 500);
  }) as typeof fetch;
  return state;
}

async function openPg() {
  const db = await openIsolatedPg();
  await applyA8MockOutboxFixture(db);
  await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
  await db.query(migrationSql("069_phase9b2_stage2cd_session_recovery.sql"));
  await db.query(migrationSql("070_phase9b2_stage2cd_production_admission.sql"));
  await db.query(
    `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
     VALUES ($1, $2, 'isolated-test', '069'), ($3, $4, 'isolated-test', '070')
     ON CONFLICT (migration_id) DO NOTHING`,
    [
      "069_phase9b2_stage2cd_session_recovery.sql",
      computeMigrationChecksum(readFileSync(new URL("../db/migrations/069_phase9b2_stage2cd_session_recovery.sql", import.meta.url))),
      "070_phase9b2_stage2cd_production_admission.sql",
      computeMigrationChecksum(readFileSync(new URL("../db/migrations/070_phase9b2_stage2cd_production_admission.sql", import.meta.url))),
    ],
  );
  await db.query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`);
  return db;
}

async function seedUnknownEmoro(db: Awaited<ReturnType<typeof openPg>>, patch: { ledgerCount?: number } = {}) {
  await db.query(
    `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, inactive) VALUES ($1,'emoro',$2,'has_contact','Cancelled', true)`,
    [JOB_ID, INVOICE_NUMBER],
  );
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO platform.billing_docs (kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type, make_hook_used, created_by, note, sections)
     VALUES ('invoice','emoro',$1,true,false,$2,'',1,'issued','general',false,'recovery',$2,'{}'::jsonb) RETURNING id::text AS id`,
    [JOB_ID, INVOICE_NUMBER],
  );
  const invoiceId = inserted[0]!.id;
  await db.query(
    `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive)
     VALUES ($1,'emoro',$2,$3,'Draft','general',100.00,'draft','not_sent', true)`,
    [`notion-${INVOICE_NUMBER}`, INVOICE_NUMBER, JOB_ID],
  );
  const familyKey = invoiceFamilyKey({
    orgId: "oro",
    business: "emoro",
    invoiceId,
    invoiceNumber: INVOICE_NUMBER,
    rootInvoiceId: invoiceId,
  });
  await db.query(
    `INSERT INTO platform.email_outbox (
       id, org_id, business, job_id, invoice_id, channel, idempotency_key, status, scheduled_send_at,
       claimed_at, claim_token, attempt_count, payload, transport, reconciliation_ref, provider_message_id
     ) VALUES ($1::uuid, 'oro', 'emoro', $2, $3, 'tax_invoice', $4, 'unknown', clock_timestamp(),
       clock_timestamp(), 'claim-unknown-emoro', 1, $5::jsonb, 'gmail_api_https', $6, $7)`,
    [
      OUTBOX_ID,
      JOB_ID,
      invoiceId,
      `oro:emoro:gmail-prod:${invoiceId}:${INVOICE_NUMBER}::recovery`,
      JSON.stringify({
        productionGmail: true,
        invoiceNumber: INVOICE_NUMBER,
        rootInvoiceId: invoiceId,
        from: productionSendAs("emoro").header,
        to: "zhuyubskl@gmail.com",
        subject: SUBJECT,
      }),
      REF,
      PROVIDER_ID,
    ],
  );
  await db.query(
    `INSERT INTO platform.invoice_send_family_barrier (
       org_id, business, family_key, base_family_key, invoice_id, invoice_number, root_invoice_id, revision_key,
       state, path, claim_token, claimed_at, outbox_id, last_error
     ) VALUES ('oro', 'emoro', $1, $1, $2, $3, $2, '', 'accepted_unverified', 'gmail_api_https', $4, clock_timestamp(), $5::uuid, '')`,
    [familyKey, invoiceId, INVOICE_NUMBER, "claim-unknown-emoro", OUTBOX_ID],
  );
  const ledgerCount = patch.ledgerCount ?? 1;
  for (let index = 0; index < ledgerCount; index += 1) {
    await db.query(
      `INSERT INTO platform.invoice_gmail_send_attempt_ledger (org_id, business, family_key, outbox_id, claim_token, attempt_no, path)
       VALUES ('oro', 'emoro', $1, $2::uuid, $3, 1, 'gmail_api_https')`,
      [familyKey, OUTBOX_ID, index === 0 ? "claim-unknown-emoro" : `claim-unknown-emoro-${index}`],
    );
  }
  await db.query(
    `INSERT INTO platform.invoice_gmail_controlled_session (
       session_id, run_id, org_id, status, approval_sha256, created_by, closed_at, lockback_reason
     ) VALUES ($1::uuid, 'R20261229A9V3', 'oro', 'revoked', $2, 'pat.z@orosvc.com', clock_timestamp(), 'watchdog')`,
    [SESSION_ID, "ab".repeat(32)],
  );
  await db.query(
    `INSERT INTO platform.invoice_gmail_session_fixture (
       session_id, invoice_number, business, job_id, notion_id, tax_pdf_sha256, companion_pdf_sha256
     ) VALUES ($1::uuid, $2, 'emoro', $3, $4, $5, $6)`,
    [SESSION_ID, INVOICE_NUMBER, JOB_ID, `notion-${INVOICE_NUMBER}`, "11".repeat(32), "22".repeat(32)],
  );
  return { invoiceId, familyKey };
}

async function withHandler(
  fake: FakeHttp,
  run: (ctx: { db: Awaited<ReturnType<typeof openPg>>; cookie: string }) => Promise<void>,
  extraEnv: Record<string, string> = {},
) {
  const db = await openPg();
  await seedUnknownEmoro(db);
  const previous = { ...process.env };
  process.env.STAGE2CD_ROUTE_TEST_HOOKS = "1";
  process.env.PLATFORM_DATABASE_URL = db.url;
  process.env.INTERNAL_SESSION_SECRET = "stage2cd-route-test-secret";
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  process.env.GOOGLE_CLIENT_ID = "stage2cd-route-test-client";
  process.env.GOOGLE_CLIENT_SECRET = "stage2cd-route-test-google";
  Object.assign(process.env, CREDS, extraEnv);
  delete process.env.INVOICE_GMAIL_PRODUCTION_SEND_ENABLED;
  delete process.env.INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED;
  clearProductionGmailTokenCache();
  setGmailRouteTestHooks({
    query: db.query,
    fetchImpl: fake.fetchImpl,
    reconcileBudgetMs: extraEnv.RECONCILE_BUDGET_MS ? Number(extraEnv.RECONCILE_BUDGET_MS) : undefined,
  });
  try {
    const cookie = await signSession("pat.z@orosvc.com", "Pat");
    await run({ db, cookie });
    assert.equal(fake.sendCalls, 0);
  } finally {
    setGmailRouteTestHooks(null);
    clearProductionGmailTokenCache();
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
    await db.close();
  }
}

async function recover(cookie: string) {
  return stagePost(request("/internal/api/platform/stage2cd", cookie, {
    mode: "reconcile_unknown",
    outboxId: OUTBOX_ID,
  }));
}

async function readOutbox(db: Awaited<ReturnType<typeof openPg>>) {
  const rows = await db.query<{ status: string; provider_message_id: string; delivered_rfc_message_id: string }>(
    `SELECT status, provider_message_id, delivered_rfc_message_id FROM platform.email_outbox WHERE id = $1::uuid`,
    [OUTBOX_ID],
  );
  return rows[0]!;
}

async function readSession(db: Awaited<ReturnType<typeof openPg>>) {
  const rows = await db.query<{ status: string }>(
    `SELECT status FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`,
    [SESSION_ID],
  );
  return rows[0]!.status;
}

test("stored provider id confirms with one target GET across 768 older messages", async () => {
  const older = Array.from({ length: 768 }, (_, index) => message(`old-${index}`, { ageMs: 60 * 60 * 1000 }));
  const gets: string[] = [];
  const result = await reconcileGmailSentByOutboxRef({
    client: client([message("target-id"), ...older], gets),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(result.ok, true);
  assert.equal(gets.filter((id) => id === "target-id").length, 1);
});

test("direct reconcile stays unknown for duplicate, wrong mailbox fields, missing ref, and timeout", async () => {
  const duplicateGets: string[] = [];
  const duplicate = await reconcileGmailSentByOutboxRef({
    client: client([message("target-id"), message("other", { ref: target.reconciliationRef })], duplicateGets),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(duplicate.ok, false);

  const missing = await reconcileGmailSentByOutboxRef({
    client: client([message("target-id", { ref: "" })], []),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(missing.ok, false);

  const forbidden = await reconcileGmailSentByOutboxRef({
    client: {
      async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
      async listMessages() { return { messages: [] }; },
      async getMessage() { throw new Error("permission denied 403"); },
    },
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(forbidden.ok, false);
  if (!forbidden.ok) assert.equal(forbidden.detail, "gmail_permission_error");

  const wrongTime = await reconcileGmailSentByOutboxRef({
    client: client([message("target-id", { ageMs: 60 * 60 * 1000 })], []),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(wrongTime.ok, false);

  const timeout = await reconcileGmailSentByOutboxRef({
    client: {
      async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
      async listMessages() { return { messages: [] }; },
      async getMessage() { throw new Error("gmail_timeout"); },
    },
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(timeout.ok, false);
  if (!timeout.ok) assert.equal(timeout.detail, "gmail_timeout");
});

test("handler recovery refreshes the Gmail token once per reconcile", async () => {
  const fake = createFakeGmailHttp();
  await withHandler(fake, async ({ db, cookie }) => {
    const response = await recover(cookie);
    const body = await response.json() as { ok?: boolean; deliveryState?: string };
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.ok, true);
    assert.equal(body.deliveryState, "sent_confirmed");
    assert.equal(fake.tokenCalls, 1);
    const row = await readOutbox(db);
    assert.equal(row.status, "sent");
    assert.equal(row.provider_message_id, PROVIDER_ID);
    assert.equal(row.delivered_rfc_message_id, RFC_ID);
  });
});

test("handler recovery ends a hung Gmail fetch within the shared budget", async () => {
  const fake = createFakeGmailHttp({ hangFetch: true });
  await withHandler(fake, async ({ db, cookie }) => {
    const started = Date.now();
    const response = await recover(cookie);
    const elapsed = Date.now() - started;
    assert.equal(response.status, 409);
    assert.ok(elapsed < 3_000, `hung fetch took ${elapsed}ms`);
    assert.equal((await readOutbox(db)).status, "unknown");
  }, { RECONCILE_BUDGET_MS: "400" });
});

test("handler recovery ends a hung Gmail body read within the shared budget", async () => {
  const fake = createFakeGmailHttp({ hangBody: true });
  await withHandler(fake, async ({ db, cookie }) => {
    const started = Date.now();
    const response = await recover(cookie);
    const elapsed = Date.now() - started;
    assert.equal(response.status, 409);
    assert.ok(elapsed < 3_000, `hung body took ${elapsed}ms`);
    assert.equal((await readOutbox(db)).status, "unknown");
  }, { RECONCILE_BUDGET_MS: "400" });
});

test("handler recovery stays unknown on Gmail 403", async () => {
  const fake = createFakeGmailHttp({ getStatus: 403 });
  await withHandler(fake, async ({ db, cookie }) => {
    const response = await recover(cookie);
    assert.equal(response.status, 409);
    assert.equal((await readOutbox(db)).status, "unknown");
  });
});

test("handler recovery stays unknown on Gmail 404", async () => {
  const fake = createFakeGmailHttp({ getStatus: 404 });
  await withHandler(fake, async ({ db, cookie }) => {
    const response = await recover(cookie);
    assert.equal(response.status, 409);
    assert.equal((await readOutbox(db)).status, "unknown");
  });
});

test("handler recovery stays unknown for the wrong mailbox", async () => {
  const fake = createFakeGmailHttp({ mailbox: "other@orosvc.com" });
  await withHandler(fake, async ({ db, cookie }) => {
    const response = await recover(cookie);
    assert.equal(response.status, 409);
    assert.equal((await readOutbox(db)).status, "unknown");
  });
});

test("handler recovery stays unknown for the wrong brand From header", async () => {
  const fake = createFakeGmailHttp({
    messages: [{
      id: PROVIDER_ID,
      from: productionSendAs("emporo").header,
      to: "zhuyubskl@gmail.com",
      subject: SUBJECT,
      ref: REF,
      rfc: RFC_ID,
    }],
  });
  await withHandler(fake, async ({ db, cookie }) => {
    const response = await recover(cookie);
    assert.equal(response.status, 409);
    assert.equal((await readOutbox(db)).status, "unknown");
  });
});

test("handler recovery stays unknown when the stored provider id does not match", async () => {
  const fake = createFakeGmailHttp({
    messages: [{
      id: "different-id",
      from: productionSendAs("emoro").header,
      to: "zhuyubskl@gmail.com",
      subject: SUBJECT,
      ref: REF,
      rfc: RFC_ID,
    }],
  });
  await withHandler(fake, async ({ db, cookie }) => {
    const original = fake.fetchImpl;
    fake.fetchImpl = (async (url, init) => {
      const href = String(url);
      if (href.includes(`/messages/${PROVIDER_ID}`)) {
        return jsonResponse({
          id: "different-id",
          labelIds: ["SENT"],
          internalDate: String(Date.now()),
          payload: {
            headers: [
              { name: EMAIL_OUTBOX_REF_HEADER, value: REF },
              { name: "Message-ID", value: RFC_ID },
              { name: "From", value: productionSendAs("emoro").header },
              { name: "To", value: "zhuyubskl@gmail.com" },
              { name: "Subject", value: SUBJECT },
            ],
          },
        });
      }
      return original(url, init);
    }) as typeof fetch;
    setGmailRouteTestHooks({
      query: (await import("@/lib/platform/gmail-production/route-test-hooks")).readGmailRouteTestHooks()?.query,
      fetchImpl: fake.fetchImpl,
    });
    const response = await recover(cookie);
    assert.equal(response.status, 409);
    assert.equal((await readOutbox(db)).status, "unknown");
  });
});

test("handler recovery stays unknown when the message time is outside the claim window", async () => {
  const fake = createFakeGmailHttp({
    messages: [{
      id: PROVIDER_ID,
      from: productionSendAs("emoro").header,
      to: "zhuyubskl@gmail.com",
      subject: SUBJECT,
      ref: REF,
      rfc: RFC_ID,
      internalDate: String(Date.now() - 60 * 60 * 1000),
    }],
  });
  await withHandler(fake, async ({ db, cookie }) => {
    const response = await recover(cookie);
    assert.equal(response.status, 409);
    assert.equal((await readOutbox(db)).status, "unknown");
  });
});

test("handler recovery stays unknown when the correlation ref is missing", async () => {
  const fake = createFakeGmailHttp({
    messages: [{
      id: PROVIDER_ID,
      from: productionSendAs("emoro").header,
      to: "zhuyubskl@gmail.com",
      subject: SUBJECT,
      ref: null,
      rfc: RFC_ID,
    }],
  });
  await withHandler(fake, async ({ db, cookie }) => {
    const response = await recover(cookie);
    assert.equal(response.status, 409);
    assert.equal((await readOutbox(db)).status, "unknown");
  });
});

test("pinned Emoro recovery uses independent duplicate evidence and still requires the direct GET", async () => {
  const fake = createFakeGmailHttp({ truncate: true });
  await withHandler(fake, async ({ db, cookie }) => {
    const response = await recover(cookie);
    assert.equal(response.status, 200);
    assert.equal((await readOutbox(db)).status, "sent");
    assert.equal(fake.getCalls.includes(PROVIDER_ID), true);
  });
});

test("concurrent handler recovery uses CAS and leaves one sent row", async () => {
  const fake = createFakeGmailHttp({ delayMs: 40 });
  await withHandler(fake, async ({ db, cookie }) => {
    const [first, second] = await Promise.all([recover(cookie), recover(cookie)]);
    const statuses = [first.status, second.status].sort();
    assert.ok(statuses[0] === 200 || statuses[1] === 200);
    const row = await readOutbox(db);
    assert.equal(row.status, "sent");
    assert.equal(row.provider_message_id, PROVIDER_ID);
    const ledger = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM platform.invoice_gmail_send_attempt_ledger WHERE outbox_id = $1::uuid`,
      [OUTBOX_ID],
    );
    assert.equal(ledger[0]?.n, 1);
  });
});

test("handler recovery with send flags off confirms sent and leaves the session revoked", async () => {
  const fake = createFakeGmailHttp();
  await withHandler(fake, async ({ db, cookie }) => {
    const preflight = await stageGet(request("/internal/api/platform/stage2cd", cookie));
    const preflightBody = await preflight.json() as { flags?: { send?: boolean }; unknownRecovery?: { outboxId?: string } };
    assert.equal(preflightBody.flags?.send, false);
    assert.equal(preflightBody.unknownRecovery?.outboxId, OUTBOX_ID);
    const response = await recover(cookie);
    assert.equal(response.status, 200);
    assert.equal((await readOutbox(db)).status, "sent");
    assert.equal(await readSession(db), "revoked");
  });
});

test("handler recovery retry after success is idempotent and still makes no send call", async () => {
  const fake = createFakeGmailHttp();
  await withHandler(fake, async ({ db, cookie }) => {
    const first = await recover(cookie);
    assert.equal(first.status, 200);
    const second = await recover(cookie);
    const body = await second.json() as { ok?: boolean; status?: string };
    assert.equal(second.status, 200, JSON.stringify(body));
    assert.equal(body.ok, true);
    assert.equal((await readOutbox(db)).status, "sent");
    assert.equal(await readSession(db), "revoked");
  });
});

test("handler recovery refuses a non-unique attempt ledger", async () => {
  const fake = createFakeGmailHttp();
  const db = await openPg();
  await seedUnknownEmoro(db, { ledgerCount: 2 });
  const previous = { ...process.env };
  process.env.STAGE2CD_ROUTE_TEST_HOOKS = "1";
  process.env.PLATFORM_DATABASE_URL = db.url;
  process.env.INTERNAL_SESSION_SECRET = "stage2cd-route-test-secret";
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  process.env.GOOGLE_CLIENT_ID = "stage2cd-route-test-client";
  process.env.GOOGLE_CLIENT_SECRET = "stage2cd-route-test-google";
  Object.assign(process.env, CREDS);
  delete process.env.INVOICE_GMAIL_PRODUCTION_SEND_ENABLED;
  clearProductionGmailTokenCache();
  setGmailRouteTestHooks({ query: db.query, fetchImpl: fake.fetchImpl });
  try {
    const cookie = await signSession("pat.z@orosvc.com", "Pat");
    const response = await recover(cookie);
    const body = await response.json() as { reason?: string };
    assert.equal(response.status, 409);
    assert.equal(body.reason, "attempt_ledger_not_unique");
    assert.equal((await readOutbox(db)).status, "unknown");
    assert.equal(fake.sendCalls, 0);
    assert.equal(fake.tokenCalls, 0);
  } finally {
    setGmailRouteTestHooks(null);
    clearProductionGmailTokenCache();
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
    await db.close();
  }
});

function pagedClient(pages: GmailMetadataMessage[][]): GmailReconcileClient {
  const byId = new Map(pages.flat().map((item) => [String(item.id), item]));
  return {
    async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
    async listMessages(request) {
      const index = request.pageToken ? Number(request.pageToken) : 0;
      const page = pages[index] ?? [];
      return {
        messages: page.map((item) => ({ id: item.id })),
        nextPageToken: index + 1 < pages.length ? String(index + 1) : null,
      };
    },
    async getMessage(request) {
      const found = byId.get(request.id);
      if (!found) throw new Error("404 not found");
      return found;
    },
  };
}

test("production scan finds a same-page duplicate after an out-of-window message", async () => {
  const result = await reconcileGmailSentByOutboxRef({
    client: pagedClient([[
      message("target-id"),
      message("old-id", { ageMs: 60 * 60 * 1000 }),
      message("dup-id", { ref: target.reconciliationRef }),
    ]]),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.detail, "duplicate_correlation_ref");
});

test("production scan finds a cross-page duplicate after older messages", async () => {
  const result = await reconcileGmailSentByOutboxRef({
    client: pagedClient([
      [message("target-id"), message("old-id", { ageMs: 60 * 60 * 1000 })],
      [message("dup-id", { ref: target.reconciliationRef })],
    ]),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.detail, "duplicate_correlation_ref");
});

test("production scan stays unknown when SENT pagination never ends", async () => {
  const result = await reconcileGmailSentByOutboxRef({
    client: {
      async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
      async listMessages(request) {
        const page = request.pageToken ? Number(request.pageToken) : 0;
        return { messages: [{ id: page === 0 ? "target-id" : `loop-${page}` }], nextPageToken: String(page + 1) };
      },
      async getMessage(request) { return message(request.id, { ref: request.id === "target-id" ? target.reconciliationRef : `other-${request.id}` }); },
    },
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.detail, "pagination_truncated");
});

test("production scan exhausts 768 older messages without assuming SENT order", async () => {
  const older = Array.from({ length: 768 }, (_, index) => message(`old-${index}`, { ageMs: 60 * 60 * 1000, ref: `other-${index}` }));
  const pages = [older.slice(0, 400), [...older.slice(400), message("target-id")]];
  const result = await reconcileGmailSentByOutboxRef({
    client: pagedClient(pages),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(result.ok, true);
});

function baselineOf(ids: string[], patch: Partial<{ reconciliationRef: string; mailbox: string }> = {}) {
  return {
    outboxId: "outbox",
    reconciliationRef: patch.reconciliationRef ?? target.reconciliationRef,
    mailbox: patch.mailbox ?? "pat.z@orosvc.com",
    capturedAt: new Date().toISOString(),
    ids,
  };
}

test("baseline reconcile fails when the stored provider id is already in the baseline", async () => {
  const result = await reconcileGmailSentByOutboxRef({
    client: client([message("target-id")], []),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
    baseline: baselineOf(["target-id"]),
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.detail, "provider_id_in_baseline");
});

test("baseline reconcile fails closed above the new-id cap", async () => {
  const extras = Array.from({ length: 21 }, (_, index) => message(`new-${index}`));
  const result = await reconcileGmailSentByOutboxRef({
    client: client(extras, []),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    baseline: baselineOf(["old-id"]),
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.detail, "baseline_new_id_cap");
});

test("baseline reconcile fails closed on a mailbox or ref mismatch", async () => {
  const result = await reconcileGmailSentByOutboxRef({
    client: client([message("target-id")], []),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
    baseline: baselineOf(["old-id"], { mailbox: "other@orosvc.com" }),
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.detail, "baseline_mismatch");
});

test("baseline reconcile finds a cross-page duplicate without fetching baseline ids", async () => {
  const gets: string[] = [];
  const baselineIds = Array.from({ length: 800 }, (_, index) => `base-${index}`);
  const pages = [
    baselineIds.slice(0, 500).map((id) => message(id, { ref: `other-${id}` })),
    [...baselineIds.slice(500).map((id) => message(id, { ref: `other-${id}` })), message("target-id"), message("dup-id", { ref: target.reconciliationRef })],
  ];
  const paged = pagedClient(pages);
  const result = await reconcileGmailSentByOutboxRef({
    client: {
      ...paged,
      async getMessage(request) {
        gets.push(request.id);
        return paged.getMessage(request);
      },
    },
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
    baseline: baselineOf(baselineIds),
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.detail, "duplicate_correlation_ref");
  assert.equal(gets.some((id) => id.startsWith("base-")), false);
});

test("baseline reconcile fails a duplicate that appears only on the re-list", async () => {
  let lists = 0;
  const gets: string[] = [];
  const clientRelist: GmailReconcileClient = {
    async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
    async listMessages() {
      lists += 1;
      const ids = lists === 1 ? ["old-id", "target-id"] : ["old-id", "target-id", "late-dup"];
      return { messages: ids.map((id) => ({ id })), nextPageToken: null };
    },
    async getMessage(request) {
      gets.push(request.id);
      if (request.id === "late-dup") return message("late-dup", { ref: target.reconciliationRef });
      return message(request.id, { ref: request.id === "target-id" ? target.reconciliationRef : `other-${request.id}` });
    },
  };
  const result = await reconcileGmailSentByOutboxRef({
    client: clientRelist,
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
    baseline: baselineOf(["old-id"]),
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.detail, "duplicate_correlation_ref");
  assert.equal(gets.includes("old-id"), false);
});

test("429 and 403 rateLimitExceeded map to gmail_rate_limited only on non-2xx responses", async () => {
  const { createProductionGmailReconcileClient } = await import("@/lib/platform/gmail-production/reconcile-client");
  const previous = { ...process.env };
  Object.assign(process.env, CREDS);
  clearProductionGmailTokenCache();
  try {
    for (const status of [429, 403]) {
      const clientHttp = createProductionGmailReconcileClient({
        env: CREDS,
        fetchImpl: async (url) => {
          if (String(url).includes("oauth2.googleapis.com/token")) {
            return jsonResponse({
              access_token: "tok",
              token_type: "Bearer",
              expires_in: 3600,
              scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.metadata",
            });
          }
          return jsonResponse({ error: { message: "rateLimitExceeded" } }, status);
        },
      });
      const limited = await reconcileGmailSentByOutboxRef({
        client: clientHttp,
        target,
        mode: "gmail_metadata_bounded",
        scope: GMAIL_METADATA_SCOPE,
        storedProviderMessageId: "target-id",
      });
      assert.equal(limited.ok, false);
      if (!limited.ok) assert.equal(limited.detail, "gmail_rate_limited");
    }
    const okClient = createProductionGmailReconcileClient({
      env: CREDS,
      fetchImpl: async (url) => {
        if (String(url).includes("oauth2.googleapis.com/token")) {
          return jsonResponse({
            access_token: "tok",
            token_type: "Bearer",
            expires_in: 3600,
            scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.metadata",
          });
        }
        if (String(url).includes("/profile")) return jsonResponse({ emailAddress: "pat.z@orosvc.com", note: "rateLimitExceeded" });
        if (String(url).includes("/messages?")) {
          return jsonResponse({ messages: [{ id: "target-id" }], resultSizeEstimate: 1 });
        }
        return jsonResponse({
          id: "target-id",
          labelIds: ["SENT"],
          internalDate: String(Date.now()),
          payload: {
            headers: [
              { name: EMAIL_OUTBOX_REF_HEADER, value: target.reconciliationRef },
              { name: "Message-ID", value: "<target@mail.gmail.com>" },
              { name: "From", value: target.from },
              { name: "To", value: target.to },
              { name: "Subject", value: target.subject },
            ],
          },
        });
      },
    });
    const ok = await reconcileGmailSentByOutboxRef({
      client: okClient,
      target,
      mode: "gmail_metadata_bounded",
      scope: GMAIL_METADATA_SCOPE,
      storedProviderMessageId: "target-id",
    });
    assert.equal(ok.ok, true);
  } finally {
    clearProductionGmailTokenCache();
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
  }
});

test("baseline reconcile GETs only new ids and fails an out-of-order duplicate", async () => {
  const baselineIds = Array.from({ length: 800 }, (_, index) => `base-${index}`);
  const gets: string[] = [];
  const client: GmailReconcileClient = {
    async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
    async listMessages() {
      return { messages: [...baselineIds, "target-id", "dup-id"].map((id) => ({ id })), nextPageToken: null };
    },
    async getMessage(request) {
      gets.push(request.id);
      if (request.id === "dup-id") return message("dup-id", { ref: target.reconciliationRef });
      return message(request.id === "target-id" ? "target-id" : request.id, { ref: request.id === "target-id" ? target.reconciliationRef : `other-${request.id}` });
    },
  };
  const result = await reconcileGmailSentByOutboxRef({
    client,
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
    baseline: {
      outboxId: "outbox",
      reconciliationRef: target.reconciliationRef,
      mailbox: "pat.z@orosvc.com",
      capturedAt: new Date().toISOString(),
      ids: baselineIds,
    },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.detail, "duplicate_correlation_ref");
  assert.equal(gets.some((id) => id.startsWith("base-")), false);
});

test("pinned duplicate evidence hash matches the repo file and is not reusable", async () => {
  const { readFileSync } = await import("node:fs");
  const { createHash } = await import("node:crypto");
  const {
    UNKNOWN_EMORO_EVIDENCE_SHA256,
    pinnedUnknownEmoroDuplicateProof,
    readPinnedUnknownEmoroEvidence,
  } = await import("@/lib/platform/gmail-production/unknown-emoro-evidence");
  const file = readFileSync(new URL("../docs/stage2-offline-pack/unknown-emoro-duplicate-evidence.json", import.meta.url));
  assert.equal(createHash("sha256").update(file).digest("hex"), UNKNOWN_EMORO_EVIDENCE_SHA256);
  assert.equal(readPinnedUnknownEmoroEvidence().ok, true);
  assert.equal(pinnedUnknownEmoroDuplicateProof({
    outboxId: OUTBOX_ID,
    providerMessageId: PROVIDER_ID,
    sessionId: SESSION_ID,
    attemptNo: 1,
  }), true);
  assert.equal(pinnedUnknownEmoroDuplicateProof({
    outboxId: "00000000-0000-4000-8000-000000000000",
    providerMessageId: PROVIDER_ID,
    sessionId: SESSION_ID,
    attemptNo: 1,
  }), false);
});
