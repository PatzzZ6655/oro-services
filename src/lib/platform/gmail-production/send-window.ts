import type { Query } from "@/lib/jobs/queries";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { lockBackSendGate, parseSessionDeadline } from "@/lib/platform/gmail-production/send-gate";
import {
  isControlledSyntheticNumber,
  isStage2cSyntheticNumber,
  isStage2cdSessionSyntheticNumber,
  STAGE2C_SYNTHETIC_INVOICE_NUMBERS,
} from "@/lib/platform/invoices/synthetic-isolation";
import { detectStage2cdRecoverySchemaReady } from "@/lib/platform/gmail-production/schema-ready";
import { readSessionIdForInvoice } from "@/lib/platform/gmail-production/session-gate";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { createInvoiceSendApproval, type InvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import {
  STAGE2CD_SHUTDOWN_RESERVE_MS,
  assertBoundDeploymentMatchesRuntime,
  assertWindowReserveOnDbClock,
  detectAdmissionSchemaReady,
} from "@/lib/platform/gmail-production/admission";
import { STAGE2_ADVISORY_LOCK, lockSessionGatesInBusinessOrder } from "@/lib/platform/gmail-production/lock-order";

export const APPROVAL_WINDOW_MS = 15 * 60 * 1000;
export const REMAINING_WINDOW_SAFETY_MS = 90 * 1000;
export const MAX_STAGE2_SYNTHETIC_AUTHORIZATIONS = 2;
export const STAGE2C_BUDGET_LOCK = "stage2c-synthetic-budget";
export const STAGE2CD_SESSION_BUDGET_LOCK = "stage2cd-session-budget";
export const SESSION_DEADLINE_CEILING_MS = APPROVAL_WINDOW_MS;

export async function readDbClock(query: Query): Promise<Date> {
  const rows = await query<{ now: string | Date }>(`SELECT clock_timestamp() AS now`);
  const value = rows[0]?.now;
  if (value instanceof Date) return value;
  const parsed = Date.parse(String(value ?? ""));
  if (!Number.isFinite(parsed)) throw new Error("db_clock_unavailable");
  return new Date(parsed);
}

export async function readDbNow(query: Query): Promise<Date> {
  return readDbClock(query);
}

export function remainingWindowMs(expiresAt: string | Date, now: Date): number {
  const expiry = expiresAt instanceof Date ? expiresAt.getTime() : Date.parse(String(expiresAt));
  if (!Number.isFinite(expiry)) return 0;
  return expiry - now.getTime();
}

export async function assertApprovalWindowOpen(input: {
  query: Query;
  expiresAt: string | Date;
  now?: Date;
}): Promise<{ ok: true; now: Date; remainingMs: number } | { ok: false; reason: string }> {
  let now: Date;
  try {
    now = await readDbClock(input.query);
  } catch {
    return { ok: false, reason: "db_clock_unavailable" };
  }
  const remainingMs = remainingWindowMs(input.expiresAt, now);
  if (remainingMs <= 0) return { ok: false, reason: "approval_expired" };
  if (remainingMs < REMAINING_WINDOW_SAFETY_MS) return { ok: false, reason: "remaining_window_insufficient" };
  return { ok: true, now, remainingMs };
}

export async function lockBackExpiredSendGate(input: {
  query: Query;
  orgId: string;
  business: string;
  updatedBy: string;
}): Promise<void> {
  await lockBackSendGate(input);
}

export async function countStage2SyntheticAuthorizations(query: Query): Promise<number> {
  const rows = await query<{ n: string | number }>(
    `SELECT count(*)::int AS n
       FROM platform.invoice_send_approval
      WHERE send_mode = 'synthetic_probe'
        AND invoice_number = ANY($1::text[])`,
    [STAGE2C_SYNTHETIC_INVOICE_NUMBERS],
  );
  return Number(rows[0]?.n ?? 0);
}

async function checkBudgetOnTx(tx: Query, input: {
  invoiceNumber: string;
  taxPdfSha256: string;
  companionPdfSha256: string;
  expectedTaxSha256?: string;
  expectedCompanionSha256?: string;
  phase?: "approve" | "enqueue";
  allowStage1MockSynthetic?: boolean;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const number = input.invoiceNumber.trim();
  if (!isControlledSyntheticNumber(number)) {
    if (input.allowStage1MockSynthetic === true) return { ok: true };
    return { ok: false, reason: "synthetic_fixture_not_pinned" };
  }
  if (!input.expectedTaxSha256 || !input.expectedCompanionSha256) {
    return { ok: false, reason: "expected_hash_required" };
  }
  if (input.taxPdfSha256 !== input.expectedTaxSha256) return { ok: false, reason: "tax_pdf_hash_mismatch" };
  if (input.companionPdfSha256 !== input.expectedCompanionSha256) {
    return { ok: false, reason: "companion_pdf_hash_mismatch" };
  }
  const sessionScoped = isStage2cdSessionSyntheticNumber(number);
  await tx(`SELECT pg_advisory_xact_lock(hashtext($1))`, [STAGE2_ADVISORY_LOCK]);
  if (sessionScoped) {
    if (!(await detectStage2cdRecoverySchemaReady(tx))) return { ok: false, reason: "schema_069_required" };
    if (!(await detectAdmissionSchemaReady(tx))) return { ok: false, reason: "schema_070_required" };
    const sessionId = await readSessionIdForInvoice(tx, number);
    if (!sessionId) return { ok: false, reason: "session_missing" };
    const session = await tx<{ status: string; window_start: string | Date | null; window_end: string | Date | null }>(
      `SELECT status, window_start, window_end FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid FOR UPDATE`,
      [sessionId],
    );
    await lockSessionGatesInBusinessOrder(tx, sessionId);
    if (!session[0]?.window_start || !session[0]?.window_end) return { ok: false, reason: "approval_window_required" };
    const clock = await tx<{ open: boolean }>(
      `SELECT clock_timestamp() >= $1::timestamptz AND clock_timestamp() <= $2::timestamptz AS open`,
      [session[0].window_start, session[0].window_end],
    );
    if (clock[0]?.open !== true) return { ok: false, reason: "approval_window_closed" };
    const reserve = await assertWindowReserveOnDbClock({
      query: tx,
      windowEnd: session[0].window_end,
      reserveMs: STAGE2CD_SHUTDOWN_RESERVE_MS,
    });
    if (!reserve.ok) return reserve;
    const { assertSessionSendAdmission } = await import("@/lib/platform/gmail-production/admission");
    const admission = await assertSessionSendAdmission({ query: tx, sessionId });
    if (!admission.ok) return admission;
    if (!session[0] || session[0].status === "revoked" || session[0].status === "closed") {
      return { ok: false, reason: "session_lockback_immutable" };
    }
  } else if (!isStage2cSyntheticNumber(number)) {
    return { ok: false, reason: "synthetic_fixture_not_pinned" };
  }
  const sessionFixtures = sessionScoped
    ? await tx<{ invoice_number: string; business: string }>(
      `SELECT invoice_number, business FROM platform.invoice_gmail_session_fixture WHERE session_id = $1::uuid`,
      [await readSessionIdForInvoice(tx, number)],
    )
    : [];
  const budgetNumbers = sessionScoped ? sessionFixtures.map((row) => row.invoice_number) : [...STAGE2C_SYNTHETIC_INVOICE_NUMBERS];
  const emporoOnly = sessionScoped && sessionFixtures.length === 1 && sessionFixtures[0]?.business === "emporo";
  if (sessionScoped && sessionFixtures.length !== 2 && !emporoOnly) return { ok: false, reason: "session_fixture_missing" };
  const authorizationLimit = emporoOnly ? 1 : MAX_STAGE2_SYNTHETIC_AUTHORIZATIONS;
  await tx(`SELECT pg_advisory_xact_lock(hashtext($1))`, [sessionScoped ? STAGE2CD_SESSION_BUDGET_LOCK : STAGE2C_BUDGET_LOCK]);
  const existing = await tx<{ invoice_number: string }>(
    `SELECT invoice_number FROM platform.invoice_send_approval
      WHERE send_mode = 'synthetic_probe'
        AND invoice_number = $1
      FOR UPDATE`,
    [number],
  );
  if ((input.phase ?? "approve") === "approve" && existing.length > 0) {
    return { ok: false, reason: "synthetic_authorization_consumed" };
  }
  const used = await tx<{ n: string | number }>(
    `SELECT count(*)::int AS n
       FROM platform.invoice_send_approval
      WHERE send_mode = 'synthetic_probe'
        AND invoice_number = ANY($1::text[])`,
    [budgetNumbers],
  );
  const usedCount = Number(used[0]?.n ?? 0);
  if ((input.phase ?? "approve") === "approve" && usedCount >= authorizationLimit) {
    return { ok: false, reason: "synthetic_authorization_limit" };
  }
  if ((input.phase ?? "approve") === "enqueue" && usedCount > authorizationLimit) {
    return { ok: false, reason: "synthetic_authorization_limit" };
  }
  return { ok: true };
}

export async function assertStage2SyntheticAuthorizationBudget(input: {
  query: Query;
  invoiceNumber: string;
  taxPdfSha256: string;
  companionPdfSha256: string;
  expectedTaxSha256?: string;
  expectedCompanionSha256?: string;
  phase?: "approve" | "enqueue";
  allowStage1MockSynthetic?: boolean;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    return await runQueryTransaction(input.query, async (tx) => checkBudgetOnTx(tx, input));
  } catch {
    return { ok: false, reason: "synthetic_budget_unavailable" };
  }
}

export async function createStage2SyntheticApprovalAtomically(input: {
  query: Query;
  orgId: string;
  business: string;
  invoiceId: string;
  invoiceNumber: string;
  invoiceVersion: string;
  rootInvoiceId: string;
  taxPdfSha256: string;
  companionPdfSha256: string;
  expectedTaxSha256: string;
  expectedCompanionSha256: string;
  fromHeader: string;
  toHeader: string;
  subject: string;
  bodySha256: string;
  bodyText: string;
  sendMode: "synthetic_probe" | "customer";
  notionId: string;
  expiresAt: Date;
  authorizedBy: string;
}): Promise<{ ok: true; approval: InvoiceSendApproval } | { ok: false; reason: string }> {
  try {
    return await runQueryTransaction(input.query, async (tx) => {
      const budget = await checkBudgetOnTx(tx, {
        invoiceNumber: input.invoiceNumber,
        taxPdfSha256: input.taxPdfSha256,
        companionPdfSha256: input.companionPdfSha256,
        expectedTaxSha256: input.expectedTaxSha256,
        expectedCompanionSha256: input.expectedCompanionSha256,
        phase: "approve",
      });
      if (!budget.ok) return budget;
      return createInvoiceSendApproval({
        query: tx,
        orgId: input.orgId,
        business: input.business,
        invoiceId: input.invoiceId,
        invoiceNumber: input.invoiceNumber,
        invoiceVersion: input.invoiceVersion,
        rootInvoiceId: input.rootInvoiceId,
        taxPdfSha256: input.taxPdfSha256,
        companionPdfSha256: input.companionPdfSha256,
        fromHeader: input.fromHeader,
        toHeader: input.toHeader,
        subject: input.subject,
        bodySha256: input.bodySha256,
        bodyText: input.bodyText,
        sendMode: input.sendMode,
        notionId: input.notionId,
        expiresAt: input.expiresAt,
        authorizedBy: input.authorizedBy,
      });
    });
  } catch {
    return { ok: false, reason: "synthetic_budget_unavailable" };
  }
}

export async function runStage2GateWatchdog(input: {
  query: Query;
  enabled?: boolean;
}): Promise<{ ok: true; locked: number; skipped: boolean } | { ok: false; reason: string }> {
  if (input.enabled !== true) return { ok: true, locked: 0, skipped: true };
  const now = await readDbClock(input.query);
  const rows = await input.query<{ org_id: string; business: string; send_enabled: boolean; revoked: boolean; updated_by: string }>(
    `SELECT org_id, business, send_enabled, revoked, updated_by
       FROM platform.invoice_gmail_send_gate
      WHERE send_enabled = true OR revoked = false`,
  );
  let locked = 0;
  for (const row of rows) {
    const deadline = parseSessionDeadline(row.updated_by);
    const expired = !deadline || deadline.getTime() <= now.getTime() || remainingWindowMs(deadline, now) < REMAINING_WINDOW_SAFETY_MS;
    if (!row.send_enabled && row.revoked) continue;
    if (!expired && row.send_enabled) continue;
    await lockBackSendGate({
      query: input.query,
      orgId: row.org_id,
      business: row.business,
      updatedBy: "stage2-watchdog",
    });
    locked += 1;
  }
  return { ok: true, locked, skipped: false };
}

export { UNDO_SEND_WINDOW_MS };
