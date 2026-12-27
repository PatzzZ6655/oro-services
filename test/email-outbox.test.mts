import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CLAIM_DUE_EMAIL_OUTBOX_SQL,
  UNDO_SEND_WINDOW_MS,
  cancelQueuedEmail,
  claimQueuedEmail,
  emailOutboxBlindRetryAllowed,
  emailOutboxIdempotencyKey,
  emailReconciliationRef,
  findOutboxByReconcileEvidence,
  isImmediateEmailChannel,
  markEmailFailed,
  markEmailSent,
  markEmailUnknown,
  planEmailOutboxEnqueue,
  reconcileOutboxEmail,
  scheduledSendAt,
  undoWindowOpen,
} from "@/lib/platform/outbox/index";

const migration = readFileSync(new URL("../db/migrations/056_email_outbox_invoice_lifecycle.sql", import.meta.url), "utf8");
const NOW = new Date("2026-12-26T01:00:00.000Z");

function queued(overrides: Partial<ReturnType<typeof planEmailOutboxEnqueue>> = {}) {
  return {
    ...planEmailOutboxEnqueue({
      business: "emoro",
      channel: "tax_invoice",
      idempotencyKey: "oro:emoro:tax_invoice:job1:inv1:send:pm@example.com",
      jobId: "job-1",
      invoiceId: "inv-1",
    }, NOW, "11111111-1111-4111-8111-111111111111"),
    ...overrides,
  };
}

test("the undo-send window is 10 minutes, not 3", () => {
  assert.equal(UNDO_SEND_WINDOW_MS, 10 * 60 * 1000);
  assert.notEqual(UNDO_SEND_WINDOW_MS, 3 * 60 * 1000);
  const standard = scheduledSendAt(NOW, "tax_invoice");
  assert.equal(standard.getTime() - NOW.getTime(), UNDO_SEND_WINDOW_MS);
  const quotation = scheduledSendAt(NOW, "quotation");
  assert.equal(quotation.getTime() - NOW.getTime(), UNDO_SEND_WINDOW_MS);
});

test("OTP, urgent, and immediate channels skip the 10-minute hold", () => {
  for (const channel of ["otp", "urgent", "immediate"]) {
    assert.equal(isImmediateEmailChannel(channel), true);
    assert.equal(scheduledSendAt(NOW, channel).getTime(), NOW.getTime());
  }
  assert.equal(isImmediateEmailChannel("tax_invoice"), false);
  assert.equal(scheduledSendAt(NOW, "tax_invoice", true).getTime(), NOW.getTime());
  const planned = planEmailOutboxEnqueue({
    business: "emporo",
    channel: "otp",
    idempotencyKey: "otp-1",
  }, NOW, "22222222-2222-4222-8222-222222222222");
  assert.equal(planned.scheduledSendAt, NOW.toISOString());
  assert.equal(planned.status, "queued");
});

test("idempotency keys are deterministic for the same logical email", () => {
  const input = {
    business: "emoro",
    channel: "Tax_Invoice",
    jobId: "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE",
    invoiceId: "INV-1",
    purpose: "Send",
    recipient: "PM@Example.com",
  };
  const first = emailOutboxIdempotencyKey(input);
  const second = emailOutboxIdempotencyKey({ ...input, jobId: "aaaaaaaabbbbccccddddeeeeeeeeeeee" });
  assert.equal(first, second);
  assert.equal(first, "oro:emoro:tax_invoice:aaaaaaaabbbbccccddddeeeeeeeeeeee:inv1:send:pm@example.com");
  assert.notEqual(first, emailOutboxIdempotencyKey({ ...input, recipient: "other@example.com" }));
});

test("enqueue plans a 10-minute hold and a stable reconciliation ref", () => {
  const row = queued();
  assert.equal(row.status, "queued");
  assert.equal(Date.parse(row.scheduledSendAt) - NOW.getTime(), UNDO_SEND_WINDOW_MS);
  assert.equal(row.reconciliationRef, emailReconciliationRef(row.id));
  assert.equal(undoWindowOpen(row, NOW), true);
  assert.equal(undoWindowOpen(row, new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS)), false);
});

test("cancel succeeds only while queued and unclaimed", () => {
  const row = queued();
  const canceled = cancelQueuedEmail(row, new Date(NOW.getTime() + 60_000));
  assert.equal(canceled.ok, true);
  if (!canceled.ok) return;
  assert.equal(canceled.row.status, "canceled");
  assert.equal(canceled.row.canceledAt, "2026-12-26T01:01:00.000Z");

  const claimed = claimQueuedEmail(row, new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS), "claim-1");
  assert.equal(claimed.ok, true);
  if (!claimed.ok) return;
  const afterClaim = cancelQueuedEmail(claimed.row, new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS + 1));
  assert.equal(afterClaim.ok, false);
  if (afterClaim.ok) return;
  assert.equal(afterClaim.conflict, true);
  assert.equal(afterClaim.status, "sending");

  const sent = markEmailSent(claimed.row, { now: new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS + 2), smtpMessageId: "<id@smtp>" });
  assert.equal(sent.ok, true);
  if (!sent.ok) return;
  const afterSend = cancelQueuedEmail(sent.row, new Date());
  assert.equal(afterSend.ok, false);
  if (afterSend.ok) return;
  assert.equal(afterSend.status, "sent");
});

test("claim is refused inside the undo window and allowed after it", () => {
  const row = queued();
  const early = claimQueuedEmail(row, NOW, "claim-early");
  assert.equal(early.ok, false);
  const due = new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS);
  const claimed = claimQueuedEmail(row, due, "claim-ok");
  assert.equal(claimed.ok, true);
  if (!claimed.ok) return;
  assert.equal(claimed.row.status, "sending");
  assert.equal(claimed.row.claimToken, "claim-ok");
  assert.equal(claimed.row.attemptCount, 1);
});

test("an ambiguous SMTP timeout moves to unknown and blocks blind retry", () => {
  const due = new Date(NOW.getTime() + UNDO_SEND_WINDOW_MS);
  const claimed = claimQueuedEmail(queued(), due, "claim-timeout");
  assert.equal(claimed.ok, true);
  if (!claimed.ok) return;
  const unknown = markEmailUnknown(claimed.row, { now: due, error: "SMTP timeout", claimToken: "claim-timeout" });
  assert.equal(unknown.ok, true);
  if (!unknown.ok) return;
  assert.equal(unknown.row.status, "unknown");
  assert.equal(emailOutboxBlindRetryAllowed(unknown.row.status), false);
  assert.equal(emailOutboxBlindRetryAllowed("sent"), false);
  assert.equal(emailOutboxBlindRetryAllowed("unknown"), false);
  const retryClaim = claimQueuedEmail(unknown.row, due, "claim-retry");
  assert.equal(retryClaim.ok, false);
  const failed = markEmailFailed(claimed.row, { now: due, error: "mailbox rejected" });
  assert.equal(failed.ok, true);
  if (!failed.ok) return;
  assert.equal(emailOutboxBlindRetryAllowed(failed.row.status), true);
});

test("reconciliation matches smtp_message_id or correlation ref, never subject alone", () => {
  const row = {
    ...queued(),
    smtpMessageId: "<abc@gmail>",
    reconciliationRef: "oro-outbox:11111111-1111-4111-8111-111111111111",
  };
  assert.deepEqual(reconcileOutboxEmail(row, { smtpMessageId: "<abc@gmail>", subject: "Tax Invoice EMB_INV_0201" }), {
    matched: true,
    by: "smtp_message_id",
  });
  assert.deepEqual(reconcileOutboxEmail(row, { reconciliationRef: "oro-outbox:11111111-1111-4111-8111-111111111111" }), {
    matched: true,
    by: "reconciliation_ref",
  });
  assert.deepEqual(reconcileOutboxEmail(row, { subject: "Tax Invoice EMB_INV_0201" }), {
    matched: false,
    reason: "subject_only",
  });
  assert.deepEqual(reconcileOutboxEmail(row, { smtpMessageId: "<other@gmail>", subject: "Tax Invoice EMB_INV_0201" }), {
    matched: false,
    reason: "subject_only",
  });
  const found = findOutboxByReconcileEvidence([row], { reconciliationRef: row.reconciliationRef, subject: "anything" });
  assert.equal(found?.by, "reconciliation_ref");
  assert.equal(findOutboxByReconcileEvidence([row], { subject: "Tax Invoice EMB_INV_0201" }), null);
});

test("claim SQL uses FOR UPDATE SKIP LOCKED on due queued rows", () => {
  assert.match(CLAIM_DUE_EMAIL_OUTBOX_SQL, /FOR UPDATE SKIP LOCKED/);
  assert.match(CLAIM_DUE_EMAIL_OUTBOX_SQL, /status = 'queued'/);
  assert.match(CLAIM_DUE_EMAIL_OUTBOX_SQL, /scheduled_send_at <= \$1/);
  assert.match(CLAIM_DUE_EMAIL_OUTBOX_SQL, /isolatedMock/);
  assert.match(CLAIM_DUE_EMAIL_OUTBOX_SQL, /a9bControlledTest/);
});

test("the outbox migration is additive, 10-minute ready, and never auto-runs on production", () => {
  assert.match(migration, /CREATE TABLE IF NOT EXISTS platform\.email_outbox/);
  assert.match(migration, /id uuid PRIMARY KEY DEFAULT gen_random_uuid\(\)/);
  assert.match(migration, /org_id text NOT NULL DEFAULT 'oro'/);
  assert.match(migration, /business text NOT NULL CHECK \(business IN \('emoro', 'emporo'\)\)/);
  assert.match(migration, /job_id text/);
  assert.match(migration, /invoice_id text/);
  assert.match(migration, /idempotency_key text NOT NULL/);
  assert.match(migration, /status IN \('queued', 'canceled', 'sending', 'sent', 'unknown', 'failed'\)/);
  assert.match(migration, /scheduled_send_at timestamptz NOT NULL/);
  assert.match(migration, /canceled_at timestamptz/);
  assert.match(migration, /claimed_at timestamptz/);
  assert.match(migration, /claim_token text/);
  assert.match(migration, /sent_at timestamptz/);
  assert.match(migration, /smtp_message_id text NOT NULL DEFAULT ''/);
  assert.match(migration, /reconciliation_ref text NOT NULL DEFAULT ''/);
  assert.match(migration, /attempt_count integer NOT NULL DEFAULT 0/);
  assert.match(migration, /last_error text NOT NULL DEFAULT ''/);
  assert.match(migration, /email_outbox_idempotency/);
  assert.match(migration, /email_outbox_claim/);
  assert.match(migration, /WHERE status = 'queued'/);
  assert.match(migration, /never production/);
  assert.match(migration, /never auto-run on production/);
  assert.match(migration, /does not apply it to Neon/);
  assert.doesNotMatch(migration, /DROP TABLE|DELETE FROM|TRUNCATE/);
  assert.doesNotMatch(migration, /3 \* 60|3 minutes|180000/);
});
