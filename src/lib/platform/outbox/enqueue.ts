import type { Query } from "@/lib/jobs/queries";
import { emailReconciliationRef } from "@/lib/platform/outbox/idempotency";
import { asEmailOutboxRow } from "@/lib/platform/outbox/row";
import { scheduledSendAt } from "@/lib/platform/outbox/schedule";
import {
  INSERT_EMAIL_OUTBOX_SQL,
  SELECT_ACTIVE_EMAIL_OUTBOX_BY_LOGICAL_KEY_SQL,
  SELECT_EMAIL_OUTBOX_BY_KEY_SQL,
} from "@/lib/platform/outbox/sql";
import { DEFAULT_ORG_ID, type EmailOutboxEnqueueInput, type EmailOutboxRow } from "@/lib/platform/outbox/types";

export function planEmailOutboxEnqueue(input: EmailOutboxEnqueueInput, now: Date, id: string): EmailOutboxRow {
  const sendAt = scheduledSendAt(now, input.channel, input.immediate === true);
  const at = now.toISOString();
  return {
    id,
    orgId: input.orgId?.trim() || DEFAULT_ORG_ID,
    business: input.business,
    jobId: input.jobId?.trim() || null,
    invoiceId: input.invoiceId?.trim() || null,
    channel: input.channel.trim(),
    idempotencyKey: input.idempotencyKey.trim(),
    status: "queued",
    scheduledSendAt: sendAt.toISOString(),
    canceledAt: null,
    claimedAt: null,
    claimToken: null,
    sentAt: null,
    smtpMessageId: "",
    reconciliationRef: input.reconciliationRef?.trim() || emailReconciliationRef(id),
    logicalSendKey: input.logicalSendKey?.trim() || input.idempotencyKey.trim(),
    providerMessageId: "",
    deliveredRfcMessageId: "",
    transport: input.transport?.trim() || "",
    revisionKey: input.revisionKey?.trim() || "",
    attemptCount: 0,
    lastError: "",
    payload: input.payload ?? {},
    createdAt: at,
    updatedAt: at,
  };
}

/** Insert one queued email. A repeated idempotency key returns the existing row. */
export async function enqueueEmailOutbox(
  query: Query,
  input: EmailOutboxEnqueueInput,
  now = new Date(),
  id = crypto.randomUUID(),
): Promise<{ queued: boolean; idempotent: boolean; row: EmailOutboxRow | null; reason: string }> {
  const key = input.idempotencyKey.trim();
  if (!key) return { queued: false, idempotent: false, row: null, reason: "An idempotency key is required." };
  if (!input.channel.trim()) return { queued: false, idempotent: false, row: null, reason: "A channel is required." };
  const planned = planEmailOutboxEnqueue({ ...input, idempotencyKey: key }, now, id);
  const inserted = await query<Parameters<typeof asEmailOutboxRow>[0]>(INSERT_EMAIL_OUTBOX_SQL, [
    planned.id,
    planned.orgId,
    planned.business,
    planned.jobId,
    planned.invoiceId,
    planned.channel,
    planned.idempotencyKey,
    planned.scheduledSendAt,
    planned.reconciliationRef,
    JSON.stringify(planned.payload),
    planned.createdAt,
    planned.logicalSendKey,
    planned.transport,
    planned.revisionKey,
  ]);
  if (inserted[0]) return { queued: true, idempotent: false, row: asEmailOutboxRow(inserted[0]), reason: "" };
  const existing = await query<Parameters<typeof asEmailOutboxRow>[0]>(SELECT_EMAIL_OUTBOX_BY_KEY_SQL, [key]);
  if (existing[0]) return { queued: false, idempotent: true, row: asEmailOutboxRow(existing[0]), reason: "This email is already queued." };
  const logical = await query<Parameters<typeof asEmailOutboxRow>[0]>(SELECT_ACTIVE_EMAIL_OUTBOX_BY_LOGICAL_KEY_SQL, [
    planned.orgId,
    planned.business,
    planned.logicalSendKey,
  ]);
  if (logical[0]) {
    return {
      queued: false,
      idempotent: false,
      row: asEmailOutboxRow(logical[0]),
      reason: "logical_send_exists",
    };
  }
  return { queued: false, idempotent: false, row: null, reason: "The email was not queued." };
}
