import type { Query } from "@/lib/jobs/queries";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";
import { detectStage1SchemaReady } from "@/lib/platform/gmail-production/schema-ready";

export type LiveSendGate = {
  sendEnabled: boolean;
  revoked: boolean;
};

export async function readLiveSendGate(input: {
  query: Query;
  orgId?: string;
  business: string;
}): Promise<LiveSendGate> {
  if (!(await detectStage1SchemaReady(input.query))) {
    return { sendEnabled: false, revoked: true };
  }
  const rows = await input.query<{ send_enabled: boolean; revoked: boolean }>(
    `SELECT send_enabled, revoked
       FROM platform.invoice_gmail_send_gate
      WHERE org_id = $1 AND business = $2`,
    [(input.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID, input.business],
  );
  const row = rows[0];
  if (!row) return { sendEnabled: false, revoked: false };
  return { sendEnabled: row.send_enabled === true, revoked: row.revoked === true };
}

export async function writeLiveSendGate(input: {
  query: Query;
  orgId?: string;
  business: string;
  sendEnabled: boolean;
  revoked: boolean;
  updatedBy: string;
}): Promise<void> {
  await input.query(
    `INSERT INTO platform.invoice_gmail_send_gate (org_id, business, send_enabled, revoked, updated_at, updated_by)
     VALUES ($1, $2, $3, $4, now(), $5)
     ON CONFLICT (org_id, business) DO UPDATE
       SET send_enabled = EXCLUDED.send_enabled,
           revoked = EXCLUDED.revoked,
           updated_at = now(),
           updated_by = EXCLUDED.updated_by`,
    [
      (input.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID,
      input.business,
      input.sendEnabled,
      input.revoked,
      input.updatedBy.trim(),
    ],
  );
}

/** Emergency close-only. Never enables sending. Missing row stays closed. */
export async function closeLiveSendGate(input: {
  query: Query;
  orgId: string;
  business: string;
  updatedBy: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const orgId = input.orgId.trim();
  const business = input.business.trim();
  if (orgId !== DEFAULT_ORG_ID) return { ok: false, reason: "org_mismatch" };
  if (business !== "emoro" && business !== "emporo") return { ok: false, reason: "brand_mismatch" };
  if (!input.updatedBy.trim()) return { ok: false, reason: "actor_required" };
  await writeLiveSendGate({
    query: input.query,
    orgId,
    business,
    sendEnabled: false,
    revoked: false,
    updatedBy: input.updatedBy,
  });
  const rows = await input.query<{ send_enabled: boolean; revoked: boolean }>(
    `SELECT send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE org_id = $1 AND business = $2`,
    [orgId, business],
  );
  if (rows.length !== 1 || rows[0]?.send_enabled === true) return { ok: false, reason: "gate_close_failed" };
  return { ok: true };
}

export async function assertLiveSendGateOpen(input: {
  query: Query;
  orgId?: string;
  business: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const gate = await readLiveSendGate(input);
  if (gate.revoked) return { ok: false, reason: "send_gate_revoked" };
  if (!gate.sendEnabled) return { ok: false, reason: "send_gate_disabled" };
  return { ok: true };
}
