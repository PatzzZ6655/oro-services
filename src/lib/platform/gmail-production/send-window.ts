import type { Query } from "@/lib/jobs/queries";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { lockBackSendGate, parseSessionDeadline } from "@/lib/platform/gmail-production/send-gate";
import { isStage2cSyntheticNumber, STAGE2C_SYNTHETIC_INVOICE_NUMBERS } from "@/lib/platform/invoices/synthetic-isolation";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";

export const APPROVAL_WINDOW_MS = 15 * 60 * 1000;
export const REMAINING_WINDOW_SAFETY_MS = 90 * 1000;
export const MAX_STAGE2_SYNTHETIC_AUTHORIZATIONS = 2;
export const STAGE2C_BUDGET_LOCK = "stage2c-synthetic-budget";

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

export async function assertStage2SyntheticAuthorizationBudget(input: {
  query: Query;
  invoiceNumber: string;
  taxPdfSha256: string;
  companionPdfSha256: string;
  expectedTaxSha256?: string;
  expectedCompanionSha256?: string;
  phase?: "approve" | "enqueue";
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const number = input.invoiceNumber.trim();
  if (/^TEST_INV_S90\d$/.test(number) && !isStage2cSyntheticNumber(number)) {
    return { ok: false, reason: "synthetic_fixture_not_pinned" };
  }
  if (!isStage2cSyntheticNumber(number)) return { ok: true };
  if (!input.expectedTaxSha256 || !input.expectedCompanionSha256) {
    return { ok: false, reason: "expected_hash_required" };
  }
  if (input.taxPdfSha256 !== input.expectedTaxSha256) return { ok: false, reason: "tax_pdf_hash_mismatch" };
  if (input.companionPdfSha256 !== input.expectedCompanionSha256) {
    return { ok: false, reason: "companion_pdf_hash_mismatch" };
  }
  try {
    return await runQueryTransaction(input.query, async (tx) => {
      await tx(`SELECT pg_advisory_xact_lock(hashtext($1))`, [STAGE2C_BUDGET_LOCK]);
      const existing = await tx<{ invoice_number: string }>(
        `SELECT invoice_number FROM platform.invoice_send_approval
          WHERE send_mode = 'synthetic_probe'
            AND invoice_number = $1
          FOR UPDATE`,
        [number],
      );
      if ((input.phase ?? "approve") === "approve" && existing.length > 0) {
        return { ok: false as const, reason: "synthetic_authorization_consumed" };
      }
      const used = await tx<{ n: string | number }>(
        `SELECT count(*)::int AS n
           FROM platform.invoice_send_approval
          WHERE send_mode = 'synthetic_probe'
            AND invoice_number = ANY($1::text[])`,
        [STAGE2C_SYNTHETIC_INVOICE_NUMBERS],
      );
      const usedCount = Number(used[0]?.n ?? 0);
      if ((input.phase ?? "approve") === "approve" && usedCount >= MAX_STAGE2_SYNTHETIC_AUTHORIZATIONS) {
        return { ok: false as const, reason: "synthetic_authorization_limit" };
      }
      if ((input.phase ?? "approve") === "enqueue" && usedCount > MAX_STAGE2_SYNTHETIC_AUTHORIZATIONS) {
        return { ok: false as const, reason: "synthetic_authorization_limit" };
      }
      return { ok: true as const };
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
