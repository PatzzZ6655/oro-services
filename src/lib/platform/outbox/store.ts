import type { Query } from "@/lib/jobs/queries";
import { asEmailOutboxRow } from "@/lib/platform/outbox/row";
import { cancelQueuedEmail } from "@/lib/platform/outbox/state";
import { detectA9B2SchemaReady } from "@/lib/platform/outbox/schema-ready";
import {
  CANCEL_QUEUED_EMAIL_OUTBOX_SQL,
  CLAIM_DUE_EMAIL_OUTBOX_SQL,
  SELECT_EMAIL_OUTBOX_BY_ID_067_SQL,
  SELECT_EMAIL_OUTBOX_BY_ID_SQL,
} from "@/lib/platform/outbox/sql";
import type { EmailOutboxConflict, EmailOutboxRow, EmailOutboxSuccess } from "@/lib/platform/outbox/types";

export async function readEmailOutbox(query: Query, id: string): Promise<EmailOutboxRow | null> {
  const sql = (await detectA9B2SchemaReady(query)) ? SELECT_EMAIL_OUTBOX_BY_ID_067_SQL : SELECT_EMAIL_OUTBOX_BY_ID_SQL;
  const rows = await query<Parameters<typeof asEmailOutboxRow>[0]>(sql, [id]);
  return rows[0] ? asEmailOutboxRow(rows[0]) : null;
}

/** Cancel only while queued and unclaimed. A claimed, sent, or unknown row returns a conflict. */
export async function cancelEmailOutbox(
  query: Query,
  id: string,
  now = new Date(),
): Promise<EmailOutboxSuccess | EmailOutboxConflict> {
  const updated = await query<{ id: string }>(CANCEL_QUEUED_EMAIL_OUTBOX_SQL, [id, now.toISOString()]);
  const row = await readEmailOutbox(query, id);
  if (!row) return { ok: false, conflict: true, status: "missing", reason: "This email is not in the outbox." };
  if (updated[0]) return { ok: true, conflict: false, row };
  return cancelQueuedEmail(row, now);
}

export async function claimDueEmailOutbox(
  query: Query,
  input: { now?: Date; limit?: number; claimToken?: string } = {},
): Promise<EmailOutboxRow[]> {
  const now = input.now ?? new Date();
  const token = input.claimToken?.trim() || crypto.randomUUID();
  const rows = await query<Parameters<typeof asEmailOutboxRow>[0]>(CLAIM_DUE_EMAIL_OUTBOX_SQL, [
    now.toISOString(),
    input.limit ?? 10,
    token,
  ]);
  return rows.map(asEmailOutboxRow);
}
