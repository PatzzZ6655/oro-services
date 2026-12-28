import type { Business } from "@/lib/jobs-app/types";
import { isEmailOutboxStatus } from "@/lib/platform/outbox/state";
import { DEFAULT_ORG_ID, type EmailOutboxRow } from "@/lib/platform/outbox/types";

function stamp(value: string | Date | null | undefined): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === "string" && value.trim()) return value;
  return null;
}

function payloadOf(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
    } catch {
      return {};
    }
  }
  return typeof value === "object" ? value as Record<string, unknown> : {};
}

export function asEmailOutboxRow(row: {
  id: string;
  org_id?: string | null;
  business: string;
  job_id?: string | null;
  invoice_id?: string | null;
  channel: string;
  idempotency_key: string;
  status: string;
  scheduled_send_at: string | Date;
  canceled_at?: string | Date | null;
  claimed_at?: string | Date | null;
  claim_token?: string | null;
  sent_at?: string | Date | null;
  smtp_message_id?: string | null;
  reconciliation_ref?: string | null;
  logical_send_key?: string | null;
  provider_message_id?: string | null;
  delivered_rfc_message_id?: string | null;
  transport?: string | null;
  revision_key?: string | null;
  attempt_count?: number | string | null;
  last_error?: string | null;
  payload?: unknown;
  created_at: string | Date;
  updated_at: string | Date;
}): EmailOutboxRow {
  const status = isEmailOutboxStatus(row.status) ? row.status : "failed";
  const business: Business = row.business === "emporo" ? "emporo" : "emoro";
  return {
    id: row.id,
    orgId: row.org_id?.trim() || DEFAULT_ORG_ID,
    business,
    jobId: row.job_id?.trim() || null,
    invoiceId: row.invoice_id?.trim() || null,
    channel: row.channel,
    idempotencyKey: row.idempotency_key,
    status,
    scheduledSendAt: stamp(row.scheduled_send_at) ?? "",
    canceledAt: stamp(row.canceled_at),
    claimedAt: stamp(row.claimed_at),
    claimToken: row.claim_token?.trim() || null,
    sentAt: stamp(row.sent_at),
    smtpMessageId: row.smtp_message_id ?? "",
    reconciliationRef: row.reconciliation_ref ?? "",
    logicalSendKey: row.logical_send_key ?? "",
    providerMessageId: row.provider_message_id ?? "",
    deliveredRfcMessageId: row.delivered_rfc_message_id ?? "",
    transport: row.transport ?? "",
    revisionKey: row.revision_key ?? "",
    attemptCount: Number(row.attempt_count ?? 0) || 0,
    lastError: row.last_error ?? "",
    payload: payloadOf(row.payload),
    createdAt: stamp(row.created_at) ?? "",
    updatedAt: stamp(row.updated_at) ?? "",
  };
}
