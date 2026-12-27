import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import test from "node:test";
import {
  dispatchIsolatedA8InvoiceAtTestClock,
  enqueueIsolatedA8InvoiceSend,
} from "@/lib/platform/invoices/a8-isolated-send";
import { isolatedPgUrl, openIsolatedPg } from "./isolated-pg";
import { A8_LIFECYCLE_MIGRATIONS, applyA8MockOutboxFixture } from "./a8-pg-fixture";
import { a8TestEnv, a8TestGate, a8TrustedExportContext } from "./a8-exported-pdf";

const PRODUCTION_CREDENTIAL_KEYS = [
  "DATABASE_URL",
  "NEON_DATABASE_URL",
  "NEON_PROJECT_ID",
  "POSTGRES_URL",
  "POSTGRES_URL_NON_POOLING",
  "POSTGRES_PRISMA_URL",
  "GMAIL_CLIENT_ID",
  "GMAIL_CLIENT_SECRET",
  "GMAIL_REFRESH_TOKEN",
  "GMAIL_APP_PASSWORD",
  "GMAIL_USER",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REFRESH_TOKEN",
  "GOOGLE_DRIVE_REFRESH_TOKEN",
  "GOOGLE_SERVICE_ACCOUNT_JSON",
  "NOTION_TOKEN",
  "NOTION_API_KEY",
  "SMTP_PASS",
  "SMTP_PASSWORD",
  "SMTP_URL",
] as const;

const LOCAL_DATABASE_KEYS = new Set([
  "DATABASE_URL",
  "NEON_DATABASE_URL",
  "POSTGRES_URL",
  "POSTGRES_URL_NON_POOLING",
  "POSTGRES_PRISMA_URL",
]);

function localDatabaseUrl(url: string): boolean {
  return /^(postgres|postgresql):\/\/[^@]+@(127\.0\.0\.1|localhost)(:\d+)?\//.test(url);
}

function credentialPresent(key: string): boolean {
  return Boolean(process.env[key]?.trim());
}

function localHost(host: string | undefined): boolean {
  const value = (host ?? "").trim().toLowerCase();
  return value === "127.0.0.1" || value === "localhost" || value === "::1";
}

test("A8 isolated tests run with zero production credentials and a disposable local database URL", () => {
  for (const key of PRODUCTION_CREDENTIAL_KEYS) {
    if (!credentialPresent(key)) continue;
    if (LOCAL_DATABASE_KEYS.has(key)) {
      assert.equal(localDatabaseUrl(process.env[key]!.trim()), true, `${key} must point only to disposable local PostgreSQL`);
      continue;
    }
    assert.equal(credentialPresent(key), false, `${key} must be unset for A8 isolated tests`);
  }
  const isolated = isolatedPgUrl();
  assert.equal(localDatabaseUrl(isolated), true, "A8 SQL tests must use disposable local PostgreSQL");
  if (credentialPresent("A2_TEST_DATABASE_URL")) {
    assert.equal(localDatabaseUrl(process.env.A2_TEST_DATABASE_URL!.trim()), true);
  }
});

test("A8 enabled mock positive path on local PG makes zero external network calls", async () => {
  const originalFetch = globalThis.fetch;
  const originalHttp = http.request;
  const originalHttps = https.request;
  const originalConnect = net.connect;
  const blocked: string[] = [];
  const deny = (target: string) => {
    blocked.push(target);
    throw new Error("A8 isolated tests must not make external network calls");
  };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    deny(String(input));
    return new Response();
  }) as typeof fetch;
  http.request = ((...args: unknown[]) => {
    deny("http");
    return originalHttp.apply(http, args as never);
  }) as typeof http.request;
  https.request = ((...args: unknown[]) => {
    deny("https");
    return originalHttps.apply(https, args as never);
  }) as typeof https.request;
  net.connect = ((...args: unknown[]) => {
    const first = args[0];
    const host = typeof first === "object" && first && "host" in first
      ? String((first as { host?: string }).host ?? "")
      : typeof args[1] === "string"
        ? args[1]
        : "127.0.0.1";
    if (!localHost(host)) deny(host || "net");
    return originalConnect.apply(net, args as never);
  }) as typeof net.connect;

  const db = await openIsolatedPg({ migrations: [...A8_LIFECYCLE_MIGRATIONS] });
  try {
    await applyA8MockOutboxFixture(db);
    await db.query(
      `INSERT INTO platform.invoices (notion_id, business, invoice_number, status, amount_ex_gst)
       VALUES ('iso-net-pos', 'emoro', 'TEST_INV_S801', 'Draft', '123.45')`,
    );
    await db.query(
      `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version)
       VALUES ('iso-net-pos', 'auto_mapped', 1)`,
    );
    const trusted = await a8TrustedExportContext({ invoiceNumber: "TEST_INV_S801" });
    const queuedAt = new Date("2026-12-27T05:00:00.000Z");
    const queued = await enqueueIsolatedA8InvoiceSend({
      query: db.query,
      env: a8TestEnv(),
      gate: a8TestGate("emoro", "general"),
      notionId: "iso-net-pos",
      recipient: "test@example.invalid",
      liveRevisionId: trusted.artifact.revisionId,
      artifact: trusted.artifact,
      registry: trusted.registry,
      liveReader: trusted.liveReader,
      now: queuedAt,
    });
    assert.equal(queued.ok, true);
    assert.equal(queued.status, "queued");
    const dispatched = await dispatchIsolatedA8InvoiceAtTestClock({
      query: db.query,
      notionId: "iso-net-pos",
      business: "emoro",
      queuedAt,
      liveRevisionId: trusted.artifact.revisionId,
      registry: trusted.registry,
      liveReader: trusted.liveReader,
      taxInvoiceSha256: trusted.artifact.taxInvoiceSha256,
      companionSha256: trusted.artifact.companionSha256,
      transport: { kind: "mock", async send() { return { ok: true, mocked: true }; } },
    });
    assert.equal(dispatched.ok, true);
    assert.equal(dispatched.status, "mock_delivered");
    assert.deepEqual(blocked, []);
  } finally {
    globalThis.fetch = originalFetch;
    http.request = originalHttp;
    https.request = originalHttps;
    net.connect = originalConnect;
    await db.close();
  }
});

test("production migration 067 is absent and Vercel Preview is build-only evidence", () => {
  assert.equal(existsSync(new URL("../db/migrations/067_a8_mock_outbox_terminal.sql", import.meta.url)), false);
  const fixture = readFileSync(new URL("./a8-pg-fixture.ts", import.meta.url), "utf8");
  assert.match(fixture, /Never a production migration/);
  assert.match(fixture, /mock_delivered/);
  const isolatedSend = readFileSync(new URL("../src/lib/platform/invoices/a8-isolated-send.ts", import.meta.url), "utf8");
  const staging = readFileSync(new URL("../src/lib/platform/invoices/editor/staging.ts", import.meta.url), "utf8");
  assert.equal(isolatedSend.includes("renderNativeV4InvoicePdf"), false);
  assert.equal(staging.includes("renderNativeV4InvoicePdf"), false);
  // Existing shared-credential Vercel Preview is build-only evidence.
  // It is not runtime, send, or data isolation for A8.
  assert.equal(process.env.VERCEL_ENV === "production", false);
});
