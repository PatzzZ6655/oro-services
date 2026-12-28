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
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const orgId = (input.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID;
  if (!input.sendEnabled) {
    await closeLiveSendGate({ query: input.query, orgId, business: input.business, updatedBy: input.updatedBy });
    return { ok: true };
  }
  if (!input.sessionDeadline || !Number.isFinite(input.sessionDeadline.getTime())) {
    return { ok: false, reason: "session_deadline_required" };
  }
  const clock = await input.query<{ now: string | Date }>(`SELECT clock_timestamp() AS now`);
  const now = clock[0]?.now instanceof Date ? clock[0].now : new Date(String(clock[0]?.now ?? ""));
  if (!Number.isFinite(now.getTime())) return { ok: false, reason: "db_clock_unavailable" };
  const remaining = input.sessionDeadline.getTime() - now.getTime();
  if (remaining < 90_000) return { ok: false, reason: "session_deadline_required" };
  if (remaining > 15 * 60 * 1000) return { ok: false, reason: "session_deadline_exceeds_ceiling" };
  const existing = await input.query<{ send_enabled: boolean; revoked: boolean; updated_by: string }>(
    `SELECT send_enabled, revoked, updated_by FROM platform.invoice_gmail_send_gate WHERE org_id = $1 AND business = $2`,
    [orgId, input.business],
  );
  if (existing[0]?.revoked || existing[0]?.send_enabled) {
    return { ok: false, reason: existing[0]?.revoked ? "gate_reopen_rejected" : "gate_already_open" };
  }
  const inserted = await input.query<{ business: string }>(
    `INSERT INTO platform.invoice_gmail_send_gate (org_id, business, send_enabled, revoked, updated_at, updated_by)
     VALUES ($1, $2, true, false, clock_timestamp(), $3)
     ON CONFLICT (org_id, business) DO UPDATE
       SET send_enabled = true,
           revoked = false,
           updated_at = clock_timestamp(),
           updated_by = EXCLUDED.updated_by
     WHERE platform.invoice_gmail_send_gate.send_enabled = false
       AND platform.invoice_gmail_send_gate.revoked = false
     RETURNING business`,
    [orgId, input.business, encodeGateUpdatedBy(input.updatedBy, input.sessionDeadline)],
  );
  if (inserted.length !== 1) return { ok: false, reason: "gate_already_open" };
  return { ok: true };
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
           updated_at = CASE
             WHEN platform.invoice_gmail_send_gate.send_enabled = false
              AND platform.invoice_gmail_send_gate.revoked = true
             THEN platform.invoice_gmail_send_gate.updated_at
             ELSE clock_timestamp()
           END,
           updated_by = CASE
             WHEN platform.invoice_gmail_send_gate.send_enabled = false
              AND platform.invoice_gmail_send_gate.revoked = true
             THEN platform.invoice_gmail_send_gate.updated_by
             ELSE EXCLUDED.updated_by
           END`,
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
