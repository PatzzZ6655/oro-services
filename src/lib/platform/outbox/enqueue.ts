import type { Query } from "@/lib/jobs/queries";
import { emailReconciliationRef } from "@/lib/platform/outbox/idempotency";
import { asEmailOutboxRow } from "@/lib/platform/outbox/row";
import { detectA9B2SchemaReady } from "@/lib/platform/outbox/schema-ready";
import { scheduledSendAt } from "@/lib/platform/outbox/schedule";
import {
  INSERT_EMAIL_OUTBOX_067_SQL,
  INSERT_EMAIL_OUTBOX_SQL,
  SELECT_CLAIMED_HISTORY_BY_LOGICAL_KEY_SQL,
  SELECT_EMAIL_OUTBOX_BY_KEY_067_SQL,
  SELECT_EMAIL_OUTBOX_BY_KEY_SQL,
  SELECT_LEDGER_BY_LOGICAL_KEY_SQL,
  SELECT_LEGACY_A9B_INVOICE_HISTORY_SQL,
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

async function blockedByClaimedHistory(query: Query, planned: EmailOutboxRow): Promise<EmailOutboxRow | null> {
  const history = await query<Parameters<typeof asEmailOutboxRow>[0]>(SELECT_CLAIMED_HISTORY_BY_LOGICAL_KEY_SQL, [
    planned.orgId,
    planned.business,
    planned.logicalSendKey,
  ]);
  if (history[0]) return asEmailOutboxRow(history[0]);
  const ledger = await query<{ id: string }>(SELECT_LEDGER_BY_LOGICAL_KEY_SQL, [
    planned.orgId,
    planned.business,
    planned.logicalSendKey,
  ]);
  if (ledger[0]) {
    return planned;
  }
  if (planned.payload.a9bControlledTest === true && planned.invoiceId && !planned.revisionKey) {
    const legacy = await query<Parameters<typeof asEmailOutboxRow>[0]>(SELECT_LEGACY_A9B_INVOICE_HISTORY_SQL, [
      planned.orgId,
      planned.business,
      planned.invoiceId,
    ]);
    if (legacy[0]) return asEmailOutboxRow(legacy[0]);
  }
  return null;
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
  const schemaReady = await detectA9B2SchemaReady(query);
  const wantsA9B2 = planned.payload.a9bControlledTest === true || Boolean(input.logicalSendKey?.trim());
  if (wantsA9B2 && !schemaReady) {
    return { queued: false, idempotent: false, row: null, reason: "schema_067_required" };
  }

  if (schemaReady && wantsA9B2) {
    const blocked = await blockedByClaimedHistory(query, planned);
    if (blocked) {
      const existingKey = await query<Parameters<typeof asEmailOutboxRow>[0]>(SELECT_EMAIL_OUTBOX_BY_KEY_067_SQL, [key]);
      if (existingKey[0]) {
        return { queued: false, idempotent: true, row: asEmailOutboxRow(existingKey[0]), reason: "This email is already queued." };
      }
      return { queued: false, idempotent: false, row: blocked, reason: "logical_send_exists" };
    }
    const inserted = await query<Parameters<typeof asEmailOutboxRow>[0]>(INSERT_EMAIL_OUTBOX_067_SQL, [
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
    const existing = await query<Parameters<typeof asEmailOutboxRow>[0]>(SELECT_EMAIL_OUTBOX_BY_KEY_067_SQL, [key]);
    if (existing[0]) return { queued: false, idempotent: true, row: asEmailOutboxRow(existing[0]), reason: "This email is already queued." };
    const history = await blockedByClaimedHistory(query, planned);
    if (history) return { queued: false, idempotent: false, row: history, reason: "logical_send_exists" };
    return { queued: false, idempotent: false, row: null, reason: "The email was not queued." };
  }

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
  ]);
  if (inserted[0]) return { queued: true, idempotent: false, row: asEmailOutboxRow(inserted[0]), reason: "" };
  const existing = await query<Parameters<typeof asEmailOutboxRow>[0]>(SELECT_EMAIL_OUTBOX_BY_KEY_SQL, [key]);
  if (existing[0]) return { queued: false, idempotent: true, row: asEmailOutboxRow(existing[0]), reason: "This email is already queued." };
  return { queued: false, idempotent: false, row: null, reason: "The email was not queued." };
}
