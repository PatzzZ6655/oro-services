import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  FORBIDDEN_NEON_BRANCH_ID,
  parseProductionSafeEntryApproval,
  receiptContainsSecrets,
  sha256Hex,
  verifyApprovalManifestBytes,
} from "@/lib/platform/gmail-production/production-safe-entry";
import {
  authorizeWatchdogCaller,
  gateRequiresLockback,
  handleInvoiceGmailWatchdogRequest,
  invoiceGmailProductionWatchdogEnabled,
} from "@/lib/platform/gmail-production/watchdog";
import { invoiceGmailProductionWatchdogEnabled as flagFromFlags } from "@/lib/platform/gmail-production/flags";
import { encodeGateUpdatedBy } from "@/lib/platform/gmail-production/send-gate";
import type { Query } from "@/lib/jobs/queries";

function sampleApproval(overrides: Record<string, unknown> = {}) {
  return {
    kind: "stage2c-production-safe-entry-approval",
    window_start: "2026-12-28T00:00:00.000Z",
    window_end: "2026-12-28T01:00:00.000Z",
    org_id: "oro",
    target: {
      project: "isolated-pg18",
      branch: "isolated-rehearsal",
      endpoint: "127.0.0.1",
      database: "a2_test",
      role: "oro_test",
    },
    fixtures: [
      {
        invoice_number: "TEST_INV_S901",
        business: "emoro",
        job_id: "stage2c-synthetic-emoro",
        notion_id: "stage2c-notion-s901",
        org_id: "oro",
        tax_sha256: "a".repeat(64),
        companion_sha256: "b".repeat(64),
      },
      {
        invoice_number: "TEST_INV_S902",
        business: "emporo",
        job_id: "stage2c-synthetic-emporo",
        notion_id: "stage2c-notion-s902",
        org_id: "oro",
        tax_sha256: "c".repeat(64),
        companion_sha256: "d".repeat(64),
      },
    ],
    ...overrides,
  };
}

test("watchdog flag stays default-OFF unless the exact string true", () => {
  assert.equal(invoiceGmailProductionWatchdogEnabled({}), false);
  assert.equal(flagFromFlags({ INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED: "TRUE" }), false);
  assert.equal(flagFromFlags({ INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED: "true" }), true);
});

test("approval SHA-256 mismatch is rejected before parse writes", () => {
  const bytes = Buffer.from(JSON.stringify(sampleApproval()), "utf8");
  const verified = verifyApprovalManifestBytes({ bytes, expectedSha256: "0".repeat(64) });
  assert.equal(verified.ok, false);
  if (!verified.ok) assert.equal(verified.reason, "approval_sha256_mismatch");
});

test("approval manifest parser rejects forbidden branch and incomplete identity", () => {
  const forbidden = sampleApproval({
    target: {
      project: "p",
      branch: FORBIDDEN_NEON_BRANCH_ID,
      endpoint: "e",
      database: "d",
      role: "r",
    },
  });
  const parsed = parseProductionSafeEntryApproval(forbidden);
  assert.equal(parsed.ok, false);
  if (!parsed.ok) assert.equal(parsed.reason, "forbidden_branch_rejected");
  const missing = parseProductionSafeEntryApproval(sampleApproval({ target: { project: "p" } }));
  assert.equal(missing.ok, false);
});

test("watchdog lockback is fail-closed for missing, expired, remaining, and ceiling deadlines", () => {
  const now = new Date("2026-12-28T00:10:00.000Z");
  assert.equal(gateRequiresLockback({ sendEnabled: true, revoked: false, updatedBy: "pat", now }), true);
  assert.equal(gateRequiresLockback({
    sendEnabled: true,
    revoked: false,
    updatedBy: encodeGateUpdatedBy("pat", new Date("2026-12-28T00:09:00.000Z")),
    now,
  }), true);
  assert.equal(gateRequiresLockback({
    sendEnabled: true,
    revoked: false,
    updatedBy: encodeGateUpdatedBy("pat", new Date("2026-12-28T00:11:00.000Z")),
    now,
  }), true);
  assert.equal(gateRequiresLockback({
    sendEnabled: true,
    revoked: false,
    updatedBy: encodeGateUpdatedBy("pat", new Date("2026-12-28T00:30:00.000Z")),
    now,
  }), true);
  assert.equal(gateRequiresLockback({
    sendEnabled: true,
    revoked: false,
    updatedBy: encodeGateUpdatedBy("pat", new Date("2026-12-28T00:20:00.000Z")),
    now,
  }), false);
  assert.equal(gateRequiresLockback({ sendEnabled: false, revoked: true, updatedBy: "pat", now }), false);
});

test("watchdog handler rejects default-OFF and auth failure without writes", async () => {
  const writes: string[] = [];
  const query = (async (sql: string) => {
    if (/^\s*(INSERT|UPDATE|DELETE|TRUNCATE)/i.test(sql)) writes.push(sql);
    return [];
  }) as Query;
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com,staff@orosvc.com";
  const disabled = await handleInvoiceGmailWatchdogRequest({
    session: { email: "pat.z@orosvc.com", name: "Pat" },
    query,
    env: {},
  });
  assert.equal(disabled.status, 403);
  const disabledBody = await disabled.json() as { reason?: string };
  assert.equal(disabledBody.reason, "disabled");

  const unauth = await handleInvoiceGmailWatchdogRequest({
    session: null,
    query,
    env: { INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED: "true" },
  });
  assert.equal(unauth.status, 401);

  const staff = await handleInvoiceGmailWatchdogRequest({
    session: { email: "staff@orosvc.com", name: "Staff" },
    query,
    env: { INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED: "true" },
  });
  assert.equal(staff.status, 403);
  assert.equal(writes.length, 0);
});

test("internal cron auth requires an exact bearer secret", () => {
  const denied = authorizeWatchdogCaller({
    session: null,
    authorizationHeader: "Bearer wrong-secret-value",
    cronSecret: "internal-cron-secret",
  });
  assert.equal(denied.ok, false);
  const allowed = authorizeWatchdogCaller({
    session: null,
    authorizationHeader: "Bearer internal-cron-secret",
    cronSecret: "internal-cron-secret",
  });
  assert.equal(allowed.ok, true);
});

test("receipt secret scanner flags connection strings", () => {
  assert.equal(receiptContainsSecrets({ ok: true, note: "clean" }), false);
  assert.equal(receiptContainsSecrets({ url: "postgres://oro_test:oro_test@127.0.0.1:5432/db" }), true);
  assert.equal(sha256Hex("abc").length, 64);
});

test("local seeder guard and vercel cron stay unchanged", () => {
  const local = readFileSync(new URL("../scripts/seed-stage2c-synthetic-fixtures.mts", import.meta.url), "utf8");
  assert.match(local, /--isolated-local/);
  assert.match(local, /assertLocalDatabaseUrl/);
  const watchdog = readFileSync(new URL("../scripts/stage2-gate-watchdog.mts", import.meta.url), "utf8");
  assert.match(watchdog, /assertLocalDatabaseUrl/);
  assert.match(watchdog, /default_off/);
  const vercel = readFileSync(new URL("../vercel.json", import.meta.url), "utf8");
  assert.equal(vercel.includes("invoice-gmail/watchdog"), false);
  const migration = readFileSync(new URL("../db/migrations/068_phase9b2_stage1_production_gmail.sql", import.meta.url), "utf8");
  assert.match(migration, /invoice_gmail_send_gate/);
});
