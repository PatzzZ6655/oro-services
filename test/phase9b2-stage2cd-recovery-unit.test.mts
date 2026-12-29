import assert from "node:assert/strict";
import test from "node:test";
import {
  argvContainsSecret,
  backupCloseOnlyVerified,
  brandSessionDeadline,
  extractApproveFields,
  extractEnqueueFields,
  isAcceptedUnverified409,
  isUuid,
  readOwnerCookieFromEnv,
  remainingSafetyDeadlineMs,
  runDeterministicStage2cdSession,
  sanitizeBrandReceipt,
  sendPayload,
  STAGE2CD_OWNER_SESSION_COOKIE_ENV,
} from "@/lib/platform/gmail-production/deterministic-runner";
import { neverAcceptedQueuedOutbox } from "@/lib/platform/gmail-production/legacy-queued-void";
import { isUnifiedSyntheticRecord } from "@/lib/platform/invoices/synthetic-isolation";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { REMAINING_WINDOW_SAFETY_MS } from "@/lib/platform/gmail-production/send-window";
import { verifyApprovalRawHash } from "@/lib/platform/gmail-production/recovery-connect";
import { sha256Hex } from "@/lib/platform/gmail-production/production-safe-entry";

const PLAN = {
  business: "emoro" as const,
  jobId: "stage2cd-recoveryrun1-emoro",
  invoiceNumber: "TEST_INV_R100001",
  orgId: "oro",
  sessionId: "11111111-1111-4111-8111-111111111111",
};

const EMPORO = {
  business: "emporo" as const,
  jobId: "stage2cd-recoveryrun1-emporo",
  invoiceNumber: "TEST_INV_R100002",
  orgId: "oro",
  sessionId: PLAN.sessionId,
};

function identity(plan: typeof PLAN | typeof EMPORO) {
  return { orgId: plan.orgId, business: plan.business, jobId: plan.jobId, invoiceNumber: plan.invoiceNumber, sessionId: plan.sessionId };
}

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
});

test("similar run IDs produce distinct collision-resistant fixture identities", async () => {
  const { runScopedSessionFixtureIdentity } = await import("@/lib/platform/invoices/synthetic-isolation");
  const left = runScopedSessionFixtureIdentity("recovery-run-aaaa", "emoro");
  const right = runScopedSessionFixtureIdentity("recovery-run-aaab", "emoro");
  assert.notEqual(left.invoiceNumber, right.invoiceNumber);
  assert.notEqual(left.jobId, right.jobId);
  assert.notEqual(left.notionId, right.notionId);
  assert.match(left.invoiceNumber, /^TEST_INV_R\d+$/);
  assert.deepEqual(runScopedSessionFixtureIdentity("recovery-run-aaaa", "emoro"), left);
});

test("session fixtures stay isolated from legacy S901/S902 pins and customer invoices", () => {
  assert.equal(isUnifiedSyntheticRecord({
    isTest: true, inactive: true, invoiceNumber: "TEST_INV_R100001", jobId: "stage2cd-recoveryrun1-emoro",
    notionId: "stage2cd-notion-recoveryrun1-emoro", business: "emoro", orgId: "oro",
  }), true);
  assert.equal(UNDO_SEND_WINDOW_MS, 10 * 60 * 1000);
  assert.equal(REMAINING_WINDOW_SAFETY_MS, 90 * 1000);
});

test("runner rejects argv secrets, invalid UUIDs, and missing identity fields", () => {
  assert.equal(argvContainsSecret(["node", "runner", "--cookie", "abc"]), true);
  assert.equal(readOwnerCookieFromEnv({}).ok, false);
  assert.equal(isUuid(PLAN.sessionId), true);
  assert.equal(isUuid("not-a-uuid"), false);
  const approve = extractApproveFields({
    approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    expiresAt: new Date(Date.now() + 14 * 60_000).toISOString(),
    ...identity(PLAN),
  }, PLAN);
  assert.equal(approve.ok, true);
  assert.equal(extractApproveFields({
    approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    expiresAt: new Date().toISOString(),
    business: "emoro",
  }, PLAN).ok, false);
  const enqueue = extractEnqueueFields({
    ...identity(PLAN),
    outboxId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    row: {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      scheduledSendAt: new Date().toISOString(),
      business: "emoro",
      jobId: PLAN.jobId,
      orgId: "oro",
      payload: { approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", invoiceNumber: "TEST_INV_R100001" },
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
      outboxId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      ...identity(PLAN),
      row: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", business: "emoro" },
    },
  }, { ...PLAN, outboxId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }), true);
});

test("receipt sanitization allowlists fields and drops secrets or payloads", () => {
  const clean = sanitizeBrandReceipt({
    ...identity(PLAN),
    approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    outboxId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    cookie: "secret",
    payload: { to: "zhuyubskl@gmail.com" },
    authorization: "Bearer abc",
  });
  assert.equal("cookie" in clean, false);
  assert.equal("payload" in clean, false);
  assert.equal(clean.business, "emoro");
});

test("approval hash is checked against raw bytes before parse", () => {
  const bytes = Buffer.from("{\"kind\":\"x\"}\n", "utf8");
  assert.equal(verifyApprovalRawHash(bytes, sha256Hex(bytes)).ok, true);
  assert.equal(verifyApprovalRawHash(bytes, "0".repeat(64)).ok, false);
});

function successFetch(plan: typeof PLAN | typeof EMPORO, now: () => number, extras: {
  backup?: { status: number; body: Record<string, unknown> };
  throwOn?: string;
} = {}) {
  const scheduled = () => new Date(now() + 1000).toISOString();
  const expiresAt = () => new Date(now() + 14 * 60_000).toISOString();
  const approvalId = plan.business === "emoro" ? "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" : "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const outboxId = plan.business === "emoro" ? "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" : "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  return async ({ path, body }: { path: string; body?: Record<string, unknown> }) => {
    if (extras.throwOn && path.includes(extras.throwOn)) throw new Error("network_error");
    if (path.includes("backupCloseOnly=true")) {
      return extras.backup ?? {
        status: 200,
        body: {
          ok: true,
          locked: 2,
          fatalLockbackFailed: false,
          sessionTerminal: true,
          gates: [
            { business: "emoro", sendEnabled: false, revoked: true },
            { business: "emporo", sendEnabled: false, revoked: true },
          ],
          outboxes: plan.business === "emporo"
            ? [{ business: "emporo", status: "sent", providerMessageId: "gmail-1" }]
            : [
              { business: "emoro", status: "sent", providerMessageId: "gmail-1" },
              { business: "emporo", status: "sent", providerMessageId: "gmail-1" },
            ],
        },
      };
    }
    if (body?.mode === "session_plan") {
      return { status: 200, body: { ok: true, sendMode: plan.business === "emporo" ? "emporo_only" : "dual_brand", brands: [plan] } };
    }
    if (path.includes("/watchdog")) {
      return { status: 200, body: { ok: true, alertRequired: false, backupCloseOnlyRequired: false, fatalLockbackFailed: false, dbNow: new Date(now()).toISOString(), deploymentId: "dpl_test_ready", runtimeDeploymentId: "dpl_test_ready" } };
    }
    if (body?.mode === "gate" && body.sendEnabled === true) {
      return { status: 200, body: { ok: true, sessionDeadline: brandSessionDeadline(now()), ...identity(plan) } };
    }
    if (body?.mode === "approve") {
      return { status: 200, body: { ok: true, approvalId, expiresAt: expiresAt(), ...identity(plan) } };
    }
    if (body?.mode === "enqueue") {
      return {
        status: 200,
        body: {
          ok: true,
          ...identity(plan),
          outboxId,
          dbNow: new Date(now()).toISOString(),
          row: {
            id: outboxId,
            scheduledSendAt: scheduled(),
            business: plan.business,
            jobId: plan.jobId,
            orgId: plan.orgId,
            payload: { approvalId, invoiceNumber: plan.invoiceNumber },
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
          outboxId,
          ...identity(plan),
          row: { id: outboxId, business: plan.business },
        },
      };
    }
    if (body?.mode === "reconcile") {
      return { status: 200, body: { ok: true, deliveryState: "sent_confirmed", providerMessageId: "gmail-1", status: "sent", outboxId, ...identity(plan) } };
    }
    if (body?.mode === "gate" && body.enabled === false) return { status: 200, body: { ok: true, closeOnly: true } };
    if (body?.mode === "session_close") return { status: 200, body: { ok: true, status: "closed", sessionId: plan.sessionId } };
    return { status: 500, body: { ok: false, reason: "unexpected" } };
  };
}

test("deterministic runner 409 accepted_unverified reconciles immediately and never retries unknown", async () => {
  const calls: string[] = [];
  let now = Date.now();
  const fetchJson = successFetch(EMPORO, () => now);
  const receipt = await runDeterministicStage2cdSession({
    deps: {
      now: () => now,
      sleep: async (ms: number) => { now += ms; },
      log: () => undefined,
      fetchJson: async (input) => {
        calls.push(`${input.path}:${String(input.body?.mode ?? input.path)}`);
        return fetchJson(input);
      },
    },
    env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: "owner-cookie-value", STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
    argv: ["node", "runner", "--run"],
    brands: [EMPORO],
  });
  assert.equal(receipt.ok, true, receipt.reason);
  assert.equal(receipt.sessionClosed, true);
  const sendIndex = calls.findIndex((item) => item.endsWith(":send"));
  const reconcileIndex = calls.findIndex((item) => item.endsWith(":reconcile"));
  assert.equal(reconcileIndex, sendIndex + 1);
  assert.equal(JSON.stringify(receipt).includes("owner-cookie-value"), false);
});

test("two-brand runner computes a fresh sessionDeadline per brand", async () => {
  let now = Date.now();
  const deadlines: string[] = [];
  const receipt = await runDeterministicStage2cdSession({
    deps: {
      now: () => now,
      sleep: async (ms: number) => { now += ms; },
      log: () => undefined,
      fetchJson: async (input) => {
        if (input.body?.mode === "session_plan") {
          return { status: 200, body: { ok: true, sendMode: "dual_brand", brands: [PLAN, EMPORO] } };
        }
        const plan = input.body?.business === "emporo" ? EMPORO : PLAN;
        if (input.body?.mode === "gate" && input.body.sendEnabled === true) {
          deadlines.push(String(input.body.sessionDeadline));
        }
        return successFetch(plan, () => now)(input);
      },
    },
    env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: "owner-cookie-value", STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
    argv: ["node", "runner"],
    brands: [PLAN, EMPORO],
  });
  assert.equal(receipt.ok, true, receipt.reason);
  assert.equal(deadlines.length, 2);
  assert.equal(Date.parse(deadlines[1]!) > Date.parse(deadlines[0]!), true);
});

test("network errors and failed backup close-only exit as backup_close_only_failed", async () => {
  let now = Date.now();
  const network = await runDeterministicStage2cdSession({
    deps: {
      now: () => now,
      sleep: async (ms: number) => { now += ms; },
      log: () => undefined,
      fetchJson: successFetch(EMPORO, () => now, { throwOn: "/invoice-gmail" }),
    },
    env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: "owner-cookie-value", STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
    argv: ["node", "runner"],
    brands: [EMPORO],
  });
  assert.equal(network.ok, false);
  assert.equal(network.backupCloseOnly, true);

  const failedClose = await runDeterministicStage2cdSession({
    deps: {
      now: () => now,
      sleep: async (ms: number) => { now += ms; },
      log: () => undefined,
      fetchJson: successFetch(EMPORO, () => now, { backup: { status: 500, body: { ok: false, locked: 0, fatalLockbackFailed: true } } }),
    },
    env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: "owner-cookie-value", STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
    argv: ["node", "runner"],
    brands: [EMPORO],
  });
  // force fail by using a bad first gate via custom fetch
  const forced = await runDeterministicStage2cdSession({
    deps: {
      now: () => now,
      sleep: async () => undefined,
      log: () => undefined,
      fetchJson: async ({ path }) => {
        if (path.includes("/watchdog") && !path.includes("backupCloseOnly=true")) {
          return { status: 200, body: { ok: true, alertRequired: false, backupCloseOnlyRequired: false, fatalLockbackFailed: false, dbNow: new Date(now).toISOString(), deploymentId: "dpl_test_ready", runtimeDeploymentId: "dpl_test_ready" } };
        }
        if (path.includes("backupCloseOnly=true")) return { status: 409, body: { ok: false, locked: 0, fatalLockbackFailed: true } };
        return { status: 409, body: { ok: false, reason: "gate_open_failed" } };
      },
    },
    env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: "owner-cookie-value", STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
    argv: ["node", "runner"],
    brands: [EMPORO],
  });
  assert.equal(forced.reason, "backup_close_only_failed");
  assert.equal(backupCloseOnlyVerified({
    status: 200,
    body: {
      ok: true,
      locked: 2,
      fatalLockbackFailed: false,
      sessionTerminal: true,
      gates: [
        { business: "emoro", sendEnabled: false, revoked: true },
        { business: "emporo", sendEnabled: false, revoked: true },
      ],
    },
  }), true);
  assert.equal(backupCloseOnlyVerified({ status: 200, body: { ok: true, locked: 2, fatalLockbackFailed: false } }), false);
  assert.equal(sendPayload(PLAN, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb").mode, "send");
  assert.equal(remainingSafetyDeadlineMs(new Date(now + 120_000).toISOString(), new Date(now + 180_000).toISOString()) > now, true);
  void failedClose;
});

test("runner rejects duplicate brands and provider id mismatch", async () => {
  let now = Date.now();
  const duplicate = await runDeterministicStage2cdSession({
    deps: {
      now: () => now,
      sleep: async (ms: number) => { now += ms; },
      log: () => undefined,
      fetchJson: successFetch(PLAN, () => now),
    },
    env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: "owner-cookie-value", STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
    argv: ["node", "runner"],
    brands: [PLAN, PLAN],
  });
  assert.equal(duplicate.reason, "brand_duplicate");

  const mismatch = await runDeterministicStage2cdSession({
    deps: {
      now: () => now,
      sleep: async (ms: number) => { now += ms; },
      log: () => undefined,
      fetchJson: async (input) => {
        const response = await successFetch(EMPORO, () => now)(input);
        if (input.body?.mode === "reconcile") {
          return { status: 200, body: { ...response.body, providerMessageId: "gmail-other" } };
        }
        return response;
      },
    },
    env: { [STAGE2CD_OWNER_SESSION_COOKIE_ENV]: "owner-cookie-value", STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
    argv: ["node", "runner"],
    brands: [EMPORO],
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.reason, "provider_message_id_mismatch");
  assert.equal(mismatch.backupCloseOnly, true);
});
