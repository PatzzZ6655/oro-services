import type { Query } from "@/lib/jobs/queries";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";
import { detectStage1SchemaReady } from "@/lib/platform/gmail-production/schema-ready";

export type LiveSendGate = {
  sendEnabled: boolean;
  revoked: boolean;
  updatedBy: string;
  sessionDeadline: Date | null;
};

const DEADLINE_MARK = "session_deadline=";

export function encodeGateUpdatedBy(actor: string, sessionDeadline?: Date | null): string {
  const who = actor.trim() || "stage2";
  if (!sessionDeadline) return who;
  return `${who}|${DEADLINE_MARK}${sessionDeadline.toISOString()}`;
}

export function parseSessionDeadline(updatedBy: string | null | undefined): Date | null {
  const raw = (updatedBy ?? "").trim();
  const index = raw.indexOf(DEADLINE_MARK);
  if (index < 0) return null;
  const parsed = Date.parse(raw.slice(index + DEADLINE_MARK.length).trim());
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

export async function readLiveSendGate(input: {
  query: Query;
  orgId?: string;
  business: string;
}): Promise<LiveSendGate> {
  if (!(await detectStage1SchemaReady(input.query))) {
    return { sendEnabled: false, revoked: true, updatedBy: "", sessionDeadline: null };
  }
  const rows = await input.query<{ send_enabled: boolean; revoked: boolean; updated_by: string }>(
    `SELECT send_enabled, revoked, updated_by
       FROM platform.invoice_gmail_send_gate
      WHERE org_id = $1 AND business = $2`,
    [(input.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID, input.business],
  );
  const row = rows[0];
  if (!row) return { sendEnabled: false, revoked: false, updatedBy: "", sessionDeadline: null };
  return {
    sendEnabled: row.send_enabled === true,
    revoked: row.revoked === true,
    updatedBy: row.updated_by ?? "",
    sessionDeadline: parseSessionDeadline(row.updated_by),
  };
}

export async function writeLiveSendGate(input: {
  query: Query;
  orgId?: string;
  business: string;
  sendEnabled: boolean;
  revoked: boolean;
  updatedBy: string;
  sessionDeadline?: Date | null;
}): Promise<void> {
  const deadline = input.sendEnabled
    ? (input.sessionDeadline ?? new Date(Date.now() + 30 * 60 * 1000))
    : input.sessionDeadline ?? null;
  await input.query(
    `INSERT INTO platform.invoice_gmail_send_gate (org_id, business, send_enabled, revoked, updated_at, updated_by)
     VALUES ($1, $2, $3, $4, clock_timestamp(), $5)
     ON CONFLICT (org_id, business) DO UPDATE
       SET send_enabled = CASE
             WHEN platform.invoice_gmail_send_gate.revoked THEN false
             ELSE EXCLUDED.send_enabled
           END,
           revoked = CASE
             WHEN platform.invoice_gmail_send_gate.revoked OR EXCLUDED.revoked THEN true
             ELSE EXCLUDED.revoked
           END,
           updated_at = clock_timestamp(),
           updated_by = EXCLUDED.updated_by`,
    [
      (input.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID,
      input.business,
      input.sendEnabled,
      input.revoked,
      encodeGateUpdatedBy(input.updatedBy, deadline),
    ],
  );
}

/** Emergency close-only. Always latches send_enabled=false and revoked=true. Never reopens. */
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
  await input.query(
    `INSERT INTO platform.invoice_gmail_send_gate (org_id, business, send_enabled, revoked, updated_at, updated_by)
     VALUES ($1, $2, false, true, clock_timestamp(), $3)
     ON CONFLICT (org_id, business) DO UPDATE
       SET send_enabled = false,
           revoked = true,
           updated_at = clock_timestamp(),
           updated_by = EXCLUDED.updated_by`,
    [orgId, business, encodeGateUpdatedBy(input.updatedBy)],
  );
  const rows = await input.query<{ send_enabled: boolean; revoked: boolean }>(
    `SELECT send_enabled, revoked FROM platform.invoice_gmail_send_gate WHERE org_id = $1 AND business = $2`,
    [orgId, business],
  );
  if (rows.length !== 1 || rows[0]?.send_enabled === true || rows[0]?.revoked !== true) {
    return { ok: false, reason: "gate_close_failed" };
  }
  return { ok: true };
}

export async function lockBackSendGate(input: {
  query: Query;
  orgId: string;
  business: string;
  updatedBy: string;
}): Promise<void> {
  await closeLiveSendGate(input);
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
