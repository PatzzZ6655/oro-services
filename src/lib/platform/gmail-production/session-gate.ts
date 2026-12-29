import type { Query } from "@/lib/jobs/queries";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";
import { detectStage2cdRecoverySchemaReady, detectStage2cdRecoverySchemaStatus } from "@/lib/platform/gmail-production/schema-ready";
import { queryTransactionRunner, runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { encodeGateUpdatedBy, parseSessionDeadline, type LiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { isStage2cdSessionSyntheticNumber } from "@/lib/platform/invoices/synthetic-isolation";

import {
  acquireStage2AdvisoryLock,
  lockControlledSessionRow,
  lockLegacyGatesInBusinessOrder,
  lockSessionGatesInBusinessOrder,
} from "@/lib/platform/gmail-production/lock-order";
import {
  STAGE2CD_SHUTDOWN_RESERVE_MS,
  assertBoundDeploymentMatchesRuntime,
  assertWindowReserveOnDbClock,
  detectAdmissionSchemaReady,
} from "@/lib/platform/gmail-production/admission";

async function withSessionTx<T>(query: Query, fn: (tx: Query) => Promise<T>): Promise<T> {
  if (queryTransactionRunner(query)) return runQueryTransaction(query, fn);
  return fn(query);
}

async function lockSessionAndGates(tx: Query, sessionId: string): Promise<void> {
  await acquireStage2AdvisoryLock(tx);
  await lockControlledSessionRow(tx, sessionId);
  await lockLegacyGatesInBusinessOrder(tx);
  await lockSessionGatesInBusinessOrder(tx, sessionId);
}

export type ControlledSessionStatus = "seeded" | "open" | "closed" | "revoked";

export type ControlledSessionRow = {
  sessionId: string;
  runId: string;
  orgId: string;
  status: ControlledSessionStatus;
  approvalSha256: string;
  createdBy: string;
};

export async function readControlledSession(query: Query, sessionId: string): Promise<ControlledSessionRow | null> {
  if (!(await detectStage2cdRecoverySchemaReady(query))) return null;
  const rows = await query<{
    session_id: string;
    run_id: string;
    org_id: string;
    status: string;
    approval_sha256: string;
    created_by: string;
  }>(
    `SELECT session_id::text AS session_id, run_id, org_id, status, approval_sha256, created_by
       FROM platform.invoice_gmail_controlled_session
      WHERE session_id = $1::uuid`,
    [sessionId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    sessionId: row.session_id,
    runId: row.run_id,
    orgId: row.org_id,
    status: row.status as ControlledSessionStatus,
    approvalSha256: row.approval_sha256,
    createdBy: row.created_by,
  };
}

export async function readSessionIdForInvoice(query: Query, invoiceNumber: string): Promise<string | null> {
  if (!isStage2cdSessionSyntheticNumber(invoiceNumber)) return null;
  if (!(await detectStage2cdRecoverySchemaReady(query))) return null;
  const rows = await query<{ session_id: string }>(
    `SELECT session_id::text AS session_id
       FROM platform.invoice_gmail_session_fixture
      WHERE invoice_number = $1`,
    [invoiceNumber.trim()],
  );
  return rows[0]?.session_id ?? null;
}

export async function readSessionSendGate(input: {
  query: Query;
  sessionId: string;
  orgId?: string;
  business: string;
}): Promise<LiveSendGate> {
  if (!(await detectStage2cdRecoverySchemaReady(input.query))) {
    return { sendEnabled: false, revoked: true, updatedBy: "", sessionDeadline: null };
  }
  const rows = await input.query<{ send_enabled: boolean; revoked: boolean; updated_by: string }>(
    `SELECT send_enabled, revoked, updated_by
       FROM platform.invoice_gmail_session_gate
      WHERE session_id = $1::uuid AND org_id = $2 AND business = $3`,
    [input.sessionId, (input.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID, input.business],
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

export async function writeSessionSendGate(input: {
  query: Query;
  sessionId: string;
  orgId?: string;
  business: string;
  sendEnabled: boolean;
  revoked: boolean;
  updatedBy: string;
  sessionDeadline?: Date | null;
  now?: Date;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const schema = await detectStage2cdRecoverySchemaStatus(input.query);
  if (schema !== "ready") return { ok: false, reason: schema === "absent" ? "schema_069_required" : "schema_069_partial" };
  const orgId = (input.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID;
  if (!input.sendEnabled) {
    return closeSessionSendGate({
      query: input.query,
      sessionId: input.sessionId,
      orgId,
      business: input.business,
      updatedBy: input.updatedBy,
    });
  }
  return withSessionTx(input.query, async (tx) => {
    await lockSessionAndGates(tx, input.sessionId);
    const session = await readControlledSession(tx, input.sessionId);
    if (!session) return { ok: false, reason: "session_missing" };
    if (session.status === "revoked" || session.status === "closed") {
      return { ok: false, reason: "session_lockback_immutable" };
    }
    if (await detectAdmissionSchemaReady(tx)) {
      const window = await tx<{ window_start: string | Date | null; window_end: string | Date | null; open: boolean }>(
        `SELECT window_start, window_end,
                clock_timestamp() >= window_start AND clock_timestamp() <= window_end AS open
           FROM platform.invoice_gmail_controlled_session
          WHERE session_id = $1::uuid`,
        [input.sessionId],
      );
      if (!window[0]?.window_start || !window[0]?.window_end) return { ok: false, reason: "approval_window_required" };
      if (window[0].open !== true) return { ok: false, reason: "approval_window_closed" };
      const reserve = await assertWindowReserveOnDbClock({
        query: tx,
        windowEnd: window[0].window_end,
        reserveMs: STAGE2CD_SHUTDOWN_RESERVE_MS,
      });
      if (!reserve.ok) return reserve;
      const { assertSessionSendAdmission } = await import("@/lib/platform/gmail-production/admission");
      const admission = await assertSessionSendAdmission({ query: tx, sessionId: input.sessionId });
      if (!admission.ok) return admission;
    }
    if (!input.sessionDeadline || !Number.isFinite(input.sessionDeadline.getTime())) {
      return { ok: false, reason: "session_deadline_required" };
    }
    const clock = input.now
      ? [{ now: input.now }]
      : await tx<{ now: string | Date }>(`SELECT clock_timestamp() AS now`);
    const now = clock[0]?.now instanceof Date ? clock[0].now : new Date(String(clock[0]?.now ?? ""));
    if (!Number.isFinite(now.getTime())) return { ok: false, reason: "db_clock_unavailable" };
    const remaining = input.sessionDeadline.getTime() - now.getTime();
    if (remaining < 90_000) return { ok: false, reason: "session_deadline_required" };
    if (remaining > 15 * 60 * 1000) return { ok: false, reason: "session_deadline_exceeds_ceiling" };
    const existing = await tx<{ send_enabled: boolean; revoked: boolean }>(
      `SELECT send_enabled, revoked FROM platform.invoice_gmail_session_gate
        WHERE session_id = $1::uuid AND org_id = $2 AND business = $3`,
      [input.sessionId, orgId, input.business],
    );
    if (existing.length !== 1) return { ok: false, reason: "session_gate_missing" };
    if (existing[0]?.revoked || existing[0]?.send_enabled) {
      return { ok: false, reason: existing[0]?.revoked ? "gate_reopen_rejected" : "gate_already_open" };
    }
    const updated = await tx<{ business: string }>(
      `UPDATE platform.invoice_gmail_session_gate
          SET send_enabled = true,
              revoked = false,
              updated_at = clock_timestamp(),
              updated_by = $4
        WHERE session_id = $1::uuid AND org_id = $2 AND business = $3
          AND send_enabled = false AND revoked = false
        RETURNING business`,
      [input.sessionId, orgId, input.business, encodeGateUpdatedBy(input.updatedBy, input.sessionDeadline)],
    );
    if (updated.length !== 1) return { ok: false, reason: "gate_already_open" };
    const sessionUpdated = await tx<{ session_id: string }>(
      `UPDATE platform.invoice_gmail_controlled_session
          SET status = 'open'
        WHERE session_id = $1::uuid AND status IN ('seeded', 'open')
        RETURNING session_id::text AS session_id`,
      [input.sessionId],
    );
    if (sessionUpdated.length !== 1) return { ok: false, reason: "session_lockback_immutable" };
    return { ok: true };
  });
}

export async function closeSessionSendGate(input: {
  query: Query;
  sessionId: string;
  orgId: string;
  business: string;
  updatedBy: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const orgId = input.orgId.trim();
  const business = input.business.trim();
  if (orgId !== DEFAULT_ORG_ID) return { ok: false, reason: "org_mismatch" };
  if (business !== "emoro" && business !== "emporo") return { ok: false, reason: "brand_mismatch" };
  if (!input.updatedBy.trim()) return { ok: false, reason: "actor_required" };
  const schema = await detectStage2cdRecoverySchemaStatus(input.query);
  if (schema !== "ready") return { ok: false, reason: schema === "absent" ? "schema_069_required" : "schema_069_partial" };
  return withSessionTx(input.query, async (tx) => {
    await lockSessionAndGates(tx, input.sessionId);
    await tx(
      `UPDATE platform.invoice_gmail_session_gate
          SET send_enabled = false,
              revoked = true,
              updated_at = CASE WHEN send_enabled = false AND revoked = true THEN updated_at ELSE clock_timestamp() END,
              updated_by = CASE WHEN send_enabled = false AND revoked = true THEN updated_by ELSE $4 END
        WHERE session_id = $1::uuid AND org_id = $2 AND business = $3`,
      [input.sessionId, orgId, business, encodeGateUpdatedBy(input.updatedBy)],
    );
    const rows = await tx<{ send_enabled: boolean; revoked: boolean }>(
      `SELECT send_enabled, revoked FROM platform.invoice_gmail_session_gate
        WHERE session_id = $1::uuid AND org_id = $2 AND business = $3`,
      [input.sessionId, orgId, business],
    );
    if (rows.length !== 1 || rows[0]?.send_enabled === true || rows[0]?.revoked !== true) {
      return { ok: false, reason: "gate_close_failed" };
    }
    return { ok: true };
  });
}

export async function assertSessionSendGateOpen(input: {
  query: Query;
  sessionId: string;
  orgId?: string;
  business: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const session = await readControlledSession(input.query, input.sessionId);
  if (!session) return { ok: false, reason: "session_missing" };
  if (session.status === "revoked" || session.status === "closed") {
    return { ok: false, reason: "session_lockback_immutable" };
  }
  const gate = await readSessionSendGate(input);
  if (gate.revoked) return { ok: false, reason: "send_gate_revoked" };
  if (!gate.sendEnabled) return { ok: false, reason: "send_gate_disabled" };
  return { ok: true };
}

export async function finalizeControlledSession(input: {
  query: Query;
  sessionId: string;
  status: "closed" | "revoked";
  reason: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const schema = await detectStage2cdRecoverySchemaStatus(input.query);
  if (schema !== "ready") return { ok: false, reason: schema === "absent" ? "schema_069_required" : "schema_069_partial" };
  return withSessionTx(input.query, async (tx) => {
    await lockSessionAndGates(tx, input.sessionId);
    const session = await readControlledSession(tx, input.sessionId);
    if (!session) return { ok: false, reason: "session_missing" };
    if (session.status === "closed" || session.status === "revoked") {
      return { ok: true };
    }
    await tx(
      `UPDATE platform.invoice_gmail_session_gate
          SET send_enabled = false,
              revoked = true,
              updated_at = CASE WHEN send_enabled = false AND revoked = true THEN updated_at ELSE clock_timestamp() END
        WHERE session_id = $1::uuid`,
      [input.sessionId],
    );
    const gates = await tx<{ send_enabled: boolean; revoked: boolean }>(
      `SELECT send_enabled, revoked FROM platform.invoice_gmail_session_gate WHERE session_id = $1::uuid`,
      [input.sessionId],
    );
    if (gates.length !== 2 || gates.some((row) => row.send_enabled === true || row.revoked !== true)) {
      return { ok: false, reason: "session_gate_lockback_failed" };
    }
    const updated = await tx<{ session_id: string }>(
      `UPDATE platform.invoice_gmail_controlled_session
          SET status = $2,
              closed_at = clock_timestamp(),
              lockback_reason = $3
        WHERE session_id = $1::uuid AND status IN ('seeded', 'open')
        RETURNING session_id::text AS session_id`,
      [input.sessionId, input.status, input.reason.slice(0, 240)],
    );
    if (updated.length !== 1) return { ok: false, reason: "session_finalize_failed" };
    return { ok: true };
  });
}

export async function lockBackSessionGates(input: {
  query: Query;
  sessionId?: string;
  updatedBy: string;
  reason?: string;
}): Promise<{ ok: true; locked: number } | { ok: false; reason: string }> {
  const schema = await detectStage2cdRecoverySchemaStatus(input.query);
  if (schema === "absent") return { ok: true, locked: 0 };
  if (schema !== "ready") return { ok: false, reason: "schema_069_partial" };
  const sessions = input.sessionId
    ? [{ session_id: input.sessionId }]
    : await input.query<{ session_id: string }>(
      `SELECT session_id::text AS session_id
         FROM platform.invoice_gmail_controlled_session
        WHERE status IN ('seeded', 'open')`,
    );
  let locked = 0;
  for (const session of sessions) {
    await acquireStage2AdvisoryLock(input.query);
    await lockControlledSessionRow(input.query, session.session_id);
    await lockLegacyGatesInBusinessOrder(input.query);
    await lockSessionGatesInBusinessOrder(input.query, session.session_id);
    await input.query(
      `UPDATE platform.invoice_gmail_session_gate
          SET send_enabled = false,
              revoked = true,
              updated_at = CASE WHEN send_enabled = false AND revoked = true THEN updated_at ELSE clock_timestamp() END,
              updated_by = CASE WHEN send_enabled = false AND revoked = true THEN updated_by ELSE $2 END
        WHERE session_id = $1::uuid`,
      [session.session_id, encodeGateUpdatedBy(input.updatedBy)],
    );
    const gates = await input.query<{ business: string; send_enabled: boolean; revoked: boolean }>(
      `SELECT business, send_enabled, revoked FROM platform.invoice_gmail_session_gate
        WHERE session_id = $1::uuid ORDER BY business`,
      [session.session_id],
    );
    if (gates.length !== 2 || gates.some((row) => row.send_enabled === true || row.revoked !== true)) {
      return { ok: false, reason: "session_gate_lockback_failed" };
    }
    await input.query(
      `UPDATE platform.invoice_gmail_controlled_session
          SET status = 'revoked',
              closed_at = clock_timestamp(),
              lockback_reason = $2
        WHERE session_id = $1::uuid AND status IN ('seeded', 'open')`,
      [session.session_id, (input.reason ?? "session_lockback").slice(0, 240)],
    );
    locked += 2;
  }
  return { ok: true, locked };
}
