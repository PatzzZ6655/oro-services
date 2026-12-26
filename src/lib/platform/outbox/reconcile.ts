import type { EmailOutboxRow } from "@/lib/platform/outbox/types";

export type EmailReconcileEvidence = {
  smtpMessageId?: string;
  reconciliationRef?: string;
  /** Present only so callers can see that subject is ignored. */
  subject?: string;
};

export type EmailReconcileMatch =
  | { matched: true; by: "smtp_message_id" | "reconciliation_ref" }
  | { matched: false; reason: "subject_only" | "no_match" };

function norm(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/**
 * Match a Sent-folder or SMTP record to an outbox row.
 * Subject lines are never enough: two invoices can share a subject.
 */
export function reconcileOutboxEmail(row: Pick<EmailOutboxRow, "smtpMessageId" | "reconciliationRef">, evidence: EmailReconcileEvidence): EmailReconcileMatch {
  const messageId = norm(evidence.smtpMessageId);
  const storedMessageId = norm(row.smtpMessageId);
  if (messageId && storedMessageId && messageId === storedMessageId) {
    return { matched: true, by: "smtp_message_id" };
  }
  const ref = norm(evidence.reconciliationRef);
  const storedRef = norm(row.reconciliationRef);
  if (ref && storedRef && ref === storedRef) {
    return { matched: true, by: "reconciliation_ref" };
  }
  if ((evidence.subject ?? "").trim()) return { matched: false, reason: "subject_only" };
  return { matched: false, reason: "no_match" };
}

export function findOutboxByReconcileEvidence(
  rows: readonly EmailOutboxRow[],
  evidence: EmailReconcileEvidence,
): { row: EmailOutboxRow; by: "smtp_message_id" | "reconciliation_ref" } | null {
  for (const row of rows) {
    const match = reconcileOutboxEmail(row, evidence);
    if (match.matched) return { row, by: match.by };
  }
  return null;
}
