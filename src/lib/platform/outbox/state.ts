import type { EmailOutboxConflict, EmailOutboxRow, EmailOutboxStatus, EmailOutboxSuccess } from "@/lib/platform/outbox/types";

function stamp(now: Date): string {
  return now.toISOString();
}

function conflict(status: EmailOutboxStatus | "missing", reason: string): EmailOutboxConflict {
  return { ok: false, conflict: true, status, reason };
}

function success(row: EmailOutboxRow, idempotent = false): EmailOutboxSuccess {
  return { ok: true, conflict: false, row, idempotent };
}

export function isEmailOutboxStatus(value: string): value is EmailOutboxStatus {
  return value === "queued" || value === "canceled" || value === "sending" || value === "sent" || value === "unknown" || value === "failed" || value === "mock_delivered";
}

/** Undo succeeds only while the row is still queued and unclaimed. */
export function cancelQueuedEmail(row: EmailOutboxRow, now: Date): EmailOutboxSuccess | EmailOutboxConflict {
  if (row.status === "canceled") return success({ ...row }, true);
  if (row.status !== "queued" || row.claimedAt || row.claimToken) {
    if (row.status === "sending") return conflict("sending", "This email is already being sent. Undo is closed.");
    if (row.status === "sent") return conflict("sent", "This email was already sent. Undo is closed.");
    if (row.status === "unknown") return conflict("unknown", "Delivery is unknown. Undo is closed until reconciliation.");
    if (row.status === "failed") return conflict("failed", "This email already failed. Undo is closed.");
  if (row.status === "mock_delivered") return conflict("mock_delivered", "This mock delivery already finished. Undo is closed.");
    return conflict(row.status, "This email is no longer queued. Undo is closed.");
  }
  const at = stamp(now);
  return success({
    ...row,
    status: "canceled",
    canceledAt: at,
    updatedAt: at,
  });
}

export function claimQueuedEmail(row: EmailOutboxRow, now: Date, claimToken: string): EmailOutboxSuccess | EmailOutboxConflict {
  if (row.status !== "queued" || row.claimedAt) {
    return conflict(row.status, "This email is not available to claim.");
  }
  if (Date.parse(row.scheduledSendAt) > now.getTime()) {
    return conflict("queued", "This email is still inside the undo-send window.");
  }
  const at = stamp(now);
  return success({
    ...row,
    status: "sending",
    claimedAt: at,
    claimToken,
    attemptCount: row.attemptCount + 1,
    updatedAt: at,
  });
}

export function markEmailSent(
  row: EmailOutboxRow,
  input: { now: Date; smtpMessageId: string; claimToken?: string },
): EmailOutboxSuccess | EmailOutboxConflict {
  if (row.status === "sent") return success({ ...row }, true);
  if (row.status !== "sending" && row.status !== "unknown") {
    return conflict(row.status, "Only a sending or unknown email can be marked sent.");
  }
  if (input.claimToken && row.claimToken && input.claimToken !== row.claimToken) {
    return conflict(row.status, "The claim token does not match.");
  }
  const at = stamp(input.now);
  return success({
    ...row,
    status: "sent",
    sentAt: at,
    smtpMessageId: input.smtpMessageId.trim() || row.smtpMessageId,
    lastError: "",
    updatedAt: at,
  });
}

/** Ambiguous SMTP timeout. Never treat this as a safe retry. */
export function markEmailUnknown(
  row: EmailOutboxRow,
  input: { now: Date; error: string; smtpMessageId?: string; claimToken?: string },
): EmailOutboxSuccess | EmailOutboxConflict {
  if (row.status === "unknown") return success({ ...row }, true);
  if (row.status !== "sending") {
    return conflict(row.status, "Only a sending email can move to unknown.");
  }
  if (input.claimToken && row.claimToken && input.claimToken !== row.claimToken) {
    return conflict(row.status, "The claim token does not match.");
  }
  const at = stamp(input.now);
  return success({
    ...row,
    status: "unknown",
    smtpMessageId: (input.smtpMessageId ?? "").trim() || row.smtpMessageId,
    lastError: input.error.trim() || "SMTP timeout. Delivery is unknown.",
    updatedAt: at,
  });
}

export function markEmailFailed(
  row: EmailOutboxRow,
  input: { now: Date; error: string; claimToken?: string },
): EmailOutboxSuccess | EmailOutboxConflict {
  if (row.status !== "sending") {
    return conflict(row.status, "Only a sending email can be marked failed.");
  }
  if (input.claimToken && row.claimToken && input.claimToken !== row.claimToken) {
    return conflict(row.status, "The claim token does not match.");
  }
  const at = stamp(input.now);
  return success({
    ...row,
    status: "failed",
    lastError: input.error.trim() || "The email was not sent.",
    updatedAt: at,
  });
}

/** Unknown and sent rows must not be blindly retried. Failed rows may be reviewed first. */
export function emailOutboxBlindRetryAllowed(status: EmailOutboxStatus): boolean {
  return status === "failed";
}
