import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { enqueueIsolatedA8InvoiceSend } from "@/lib/platform/invoices/a8-isolated-send";
import { isolatedPgUrl } from "./isolated-pg";
import { exportedPdfFixture } from "./a8-exported-pdf";

const PRODUCTION_CREDENTIAL_KEYS = [
  "DATABASE_URL",
  "NEON_DATABASE_URL",
  "POSTGRES_URL",
  "GMAIL_CLIENT_ID",
  "GMAIL_CLIENT_SECRET",
  "GMAIL_REFRESH_TOKEN",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REFRESH_TOKEN",
  "GOOGLE_SERVICE_ACCOUNT_JSON",
  "NOTION_TOKEN",
  "NOTION_API_KEY",
  "SMTP_PASS",
  "SMTP_PASSWORD",
  "SMTP_URL",
] as const;

function localDatabaseUrl(url: string): boolean {
  return /^(postgres|postgresql):\/\/[^@]+@(127\.0\.0\.1|localhost)(:\d+)?\//.test(url);
}

test("A8 isolated tests run with zero production credentials and a disposable local database URL", () => {
  for (const key of PRODUCTION_CREDENTIAL_KEYS) {
    const value = process.env[key]?.trim() ?? "";
    if (!value) continue;
    if (key === "DATABASE_URL" || key === "NEON_DATABASE_URL" || key === "POSTGRES_URL") {
      assert.equal(localDatabaseUrl(value), true, `${key} must point only to disposable local PostgreSQL`);
      continue;
    }
    assert.equal(value, "", `${key} must be unset for A8 isolated tests`);
  }
  const isolated = isolatedPgUrl();
  assert.equal(localDatabaseUrl(isolated), true, "A8 SQL tests must use disposable local PostgreSQL");
  if (process.env.A2_TEST_DATABASE_URL) {
    assert.equal(localDatabaseUrl(process.env.A2_TEST_DATABASE_URL), true);
  }
});

test("A8 isolated enqueue makes zero external network calls", async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    throw new Error(`A8 isolated tests must not make external network calls: ${String(input)}`);
  }) as typeof fetch;
  try {
    const artifact = await exportedPdfFixture({ invoiceNumber: "TEST_INV_S801" });
    const result = await enqueueIsolatedA8InvoiceSend({
      query: null,
      env: {},
      notionId: "iso-net",
      recipient: "test@example.invalid",
      liveRevisionId: artifact.revisionId,
      artifact,
    });
    assert.equal(result.reason, "isolated_mode_off");
    assert.deepEqual(calls, []);
  } finally {
    globalThis.fetch = originalFetch;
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
