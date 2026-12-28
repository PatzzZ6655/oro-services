import assert from "node:assert/strict";
import test from "node:test";
import {
  argvContainsSecret,
  extractApproveFields,
  extractEnqueueFields,
  isAcceptedUnverified409,
  readOwnerCookieFromEnv,
  remainingSafetyDeadlineMs,
  runDeterministicStage2cdSession,
  sendPayload,
  STAGE2CD_OWNER_SESSION_COOKIE_ENV,
} from "@/lib/platform/gmail-production/deterministic-runner";
import { neverAcceptedQueuedOutbox } from "@/lib/platform/gmail-production/legacy-queued-void";
import { isUnifiedSyntheticRecord } from "@/lib/platform/invoices/synthetic-isolation";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { REMAINING_WINDOW_SAFETY_MS } from "@/lib/platform/gmail-production/send-window";

const PLAN = {
  business: "emoro" as const,
  jobId: "stage2cd-session-emoro",
  invoiceNumber: "TEST_INV_S921",
  orgId: "oro",
  sessionId: "11111111-1111-4111-8111-111111111111",
  sessionDeadline: new Date(Date.now() + 14 * 60_000).toISOString(),
};

test("legacy void predicates fail closed on accepted or claimed rows", () => {
  assert.equal(neverAcceptedQueuedOutbox({
    status: "queued", attemptCount: 0, providerMessageId: "", sentAt: null, claimedAt: null,
  }).ok, true);
  assert.equal(neverAcceptedQueuedOutbox({
    status: "queued", attemptCount: 1, providerMessageId: "", sentAt: null, claimedAt: null,
  }).ok, false);
  assert.equal(neverAcceptedQueuedOutbox({
    status: "sending", attemptCount: 0, providerMessageId: "", sentAt: null, claimedAt: null,
  }).ok, false);
  assert.equal(neverAcceptedQueuedOutbox({
    status: "unknown", attemptCount: 0, providerMessageId: "abc", sentAt: null, claimedAt: null,
  }).ok, false);
  assert.equal(neverAcceptedQueuedOutbox({
    status: "sent", attemptCount: 1, providerMessageId: "abc", sentAt: new Date().toISOString(), claimedAt: new Date().toISOString(),
  }).ok, false);
  assert.equal(neverAcceptedQueuedOutbox({
    status: "queued", attemptCount: 0, providerMessageId: "", sentAt: null, claimedAt: new Date().toISOString(),
  }).ok, false);
});

test("session fixtures stay isolated from legacy S901/S902 pins and customer invoices", () => {
  assert.equal(isUnifiedSyntheticRecord({
    isTest: true, inactive: true, invoiceNumber: "TEST_INV_S921", jobId: "stage2cd-session-emoro",
    notionId: "stage2cd-notion-s921", business: "emoro", orgId: "oro",
  }), true);
  assert.equal(isUnifiedSyntheticRecord({
    isTest: true, inactive: true, invoiceNumber: "TEST_INV_S921", jobId: "stage2c-synthetic-emoro",
    notionId: "stage2c-notion-s901", business: "emoro", orgId: "oro",
  }), false);
  assert.equal(isUnifiedSyntheticRecord({
    isTest: false, inactive: false, invoiceNumber: "EMB_INV_0001", jobId: "job-real",
    notionId: "real-1", business: "emoro", orgId: "oro",
  }), false);
  assert.equal(UNDO_SEND_WINDOW_MS, 10 * 60 * 1000);
  assert.equal(REMAINING_WINDOW_SAFETY_MS, 90 * 1000);
});

test("runner rejects argv secrets and reads cookie only from env", () => {
  assert.equal(argvContainsSecret(["node", "runner", "--cookie", "abc"]), true);
  assert.equal(argvContainsSecret(["node", "runner", "--run"]), false);
  assert.equal(readOwnerCookieFromEnv({}).ok, false);
  const cookie = readOwnerCookieFromEnv({ [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: "owner-cookie-value" });
  assert.equal(cookie.ok, true);
});

test("runner extracts IDs from JSON and accepts only the exact 409 unverified shape", () => {
  const approve = extractApproveFields({
    approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    expiresAt: PLAN.sessionDeadline,
    business: "emoro",
    invoiceNumber: "TEST_INV_S921",
    jobId: PLAN.jobId,
    orgId: "oro",
  }, PLAN);
  assert.equal(approve.ok, true);
  const mismatch = extractApproveFields({
    approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    expiresAt: PLAN.sessionDeadline,
    business: "emporo",
  }, PLAN);
  assert.equal(mismatch.ok, false);
  const enqueue = extractEnqueueFields({
    row: {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      scheduledSendAt: new Date().toISOString(),
      business: "emoro",
      payload: { approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", invoiceNumber: "TEST_INV_S921" },
    },
  }, { ...PLAN, approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
  assert.equal(enqueue.ok, true);
  assert.equal(isAcceptedUnverified409({
    status: 409,
    body: {
      reason: "accepted_but_unverified",
      status: "unknown",
      deliveryState: "accepted_unverified",
      providerMessageId: "gmail-1",
      row: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", business: "emoro" },
    },
  }, { outboxId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", business: "emoro" }), true);
  assert.equal(isAcceptedUnverified409({
    status: 409,
    body: { reason: "unknown", status: "unknown", deliveryState: "unknown", providerMessageId: "gmail-1" },
  }, { outboxId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", business: "emoro" }), false);
});

test("deterministic runner 409 accepted_unverified reconciles immediately and never retries unknown", async () => {
  const calls: string[] = [];
  let now = Date.now();
  const scheduled = new Date(now + 1000).toISOString();
  const expiresAt = new Date(now + 14 * 60_000).toISOString();
  const deps = {
    now: () => now,
    sleep: async (ms: number) => { now += ms; },
    log: () => undefined,
    fetchJson: async ({ path, body }: { path: string; body?: Record<string, unknown> }) => {
      const mode = String(body?.mode ?? path);
      calls.push(`${path}:${mode}`);
      if (path.includes("backupCloseOnly=true")) return { status: 200, body: { ok: true } };
      if (path.includes("/watchdog")) return { status: 200, body: { ok: true, alertRequired: false, backupCloseOnlyRequired: false, fatalLockbackFailed: false } };
      if (body?.mode === "gate" && body.sendEnabled === true) {
        return { status: 200, body: { ok: true, sessionDeadline: PLAN.sessionDeadline, business: "emoro" } };
      }
      if (body?.mode === "approve") {
        return { status: 200, body: { ok: true, approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", expiresAt, business: "emoro", invoiceNumber: "TEST_INV_S921", jobId: PLAN.jobId, orgId: "oro" } };
      }
      if (body?.mode === "enqueue") {
        return {
          status: 200,
          body: {
            ok: true,
            row: {
              id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              scheduledSendAt: scheduled,
              business: "emoro",
              payload: { approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", invoiceNumber: "TEST_INV_S921" },
            },
          },
        };
      }
      if (body?.mode === "send") {
        return {
          status: 409,
          body: {
            ok: false,
            reason: "accepted_but_unverified",
            status: "unknown",
            deliveryState: "accepted_unverified",
            providerMessageId: "gmail-1",
            row: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", business: "emoro" },
          },
        };
      }
      if (body?.mode === "reconcile") {
        return { status: 200, body: { ok: true, deliveryState: "sent_confirmed", providerMessageId: "gmail-1", status: "sent" } };
      }
      if (body?.mode === "gate" && body.enabled === false) return { status: 200, body: { ok: true, closeOnly: true } };
      return { status: 500, body: { ok: false, reason: "unexpected" } };
    },
  };
  const receipt = await runDeterministicStage2cdSession({
    deps,
    env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: "owner-cookie-value" },
    argv: ["node", "runner", "--run"],
    brands: [PLAN],
  });
  assert.equal(receipt.ok, true, receipt.reason);
  const sendIndex = calls.findIndex((item) => item.endsWith(":send"));
  const reconcileIndex = calls.findIndex((item) => item.endsWith(":reconcile"));
  assert.equal(reconcileIndex, sendIndex + 1);
  assert.equal(JSON.stringify(receipt).includes("owner-cookie-value"), false);
});

test("deterministic runner aborts on window insufficiency and unknown timeout with backupCloseOnly", async () => {
  let backup = 0;
  let now = Date.now();
  const deps = {
    now: () => now,
    sleep: async () => undefined,
    log: () => undefined,
    fetchJson: async ({ path, body }: { path: string; body?: Record<string, unknown> }) => {
      if (path.includes("backupCloseOnly=true")) {
        backup += 1;
        return { status: 200, body: { ok: true } };
      }
      if (path.includes("/watchdog")) return { status: 200, body: { ok: true } };
      if (body?.mode === "gate" && body.sendEnabled === true) {
        return { status: 200, body: { ok: true, sessionDeadline: new Date(now + 60_000).toISOString() } };
      }
      if (body?.mode === "approve") {
        return { status: 200, body: { ok: true, approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", expiresAt: new Date(now + 60_000).toISOString(), business: "emoro" } };
      }
      if (body?.mode === "enqueue") {
        return {
          status: 200,
          body: {
            ok: true,
            row: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", scheduledSendAt: new Date(now + 30_000).toISOString(), business: "emoro", payload: {} },
          },
        };
      }
      return { status: 409, body: { ok: false, reason: "unknown", status: "unknown", deliveryState: "unknown" } };
    },
  };
  const window = await runDeterministicStage2cdSession({
    deps,
    env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: "owner-cookie-value" },
    argv: ["node", "runner"],
    brands: [{ ...PLAN, sessionDeadline: new Date(now + 60_000).toISOString() }],
  });
  assert.equal(window.ok, false);
  assert.equal(window.reason, "sending_window_insufficient");
  assert.equal(window.backupCloseOnly, true);
  assert.equal(backup, 1);

  now = Date.now();
  const unknown = await runDeterministicStage2cdSession({
    deps: {
      ...deps,
      now: () => now,
      sleep: async (ms: number) => { now += ms; },
      fetchJson: async ({ path, body }: { path: string; body?: Record<string, unknown> }) => {
        if (path.includes("backupCloseOnly=true")) {
          backup += 1;
          return { status: 200, body: { ok: true } };
        }
        if (path.includes("/watchdog")) return { status: 200, body: { ok: true, alertRequired: false } };
        if (body?.mode === "gate" && body.sendEnabled === true) {
          return { status: 200, body: { ok: true, sessionDeadline: new Date(now + 14 * 60_000).toISOString() } };
        }
        if (body?.mode === "approve") {
          return { status: 200, body: { ok: true, approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", expiresAt: new Date(now + 14 * 60_000).toISOString(), business: "emoro" } };
        }
        if (body?.mode === "enqueue") {
          return {
            status: 200,
            body: {
              ok: true,
              row: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", scheduledSendAt: new Date(now + 1000).toISOString(), business: "emoro", payload: {} },
            },
          };
        }
        return { status: 409, body: { ok: false, reason: "unknown", status: "unknown", deliveryState: "unknown" } };
      },
    },
    env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: "owner-cookie-value" },
    argv: ["node", "runner"],
    brands: [{ ...PLAN, sessionDeadline: new Date(now + 14 * 60_000).toISOString() }],
  });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.reason, "unknown");
  assert.equal(unknown.backupCloseOnly, true);
  assert.equal(backup, 2);

  const argvSecret = await runDeterministicStage2cdSession({
    deps,
    env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: "owner-cookie-value" },
    argv: ["node", "runner", "--cookie", "leaked"],
    brands: [PLAN],
  });
  assert.equal(argvSecret.reason, "argv_secret_rejected");
  assert.equal(sendPayload(PLAN, "a", "b").mode, "send");
  assert.equal(remainingSafetyDeadlineMs(new Date(now + 120_000).toISOString(), new Date(now + 180_000).toISOString()) > now, true);
});
