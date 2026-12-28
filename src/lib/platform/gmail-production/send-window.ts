import type { Query } from "@/lib/jobs/queries";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { writeLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { isStage2cSyntheticNumber, STAGE2C_SYNTHETIC_INVOICE_NUMBERS } from "@/lib/platform/invoices/synthetic-isolation";

export const APPROVAL_WINDOW_MS = 15 * 60 * 1000;
export const REMAINING_WINDOW_SAFETY_MS = 90 * 1000;
export const MAX_STAGE2_SYNTHETIC_AUTHORIZATIONS = 2;

export async function readDbNow(query: Query): Promise<Date> {
  const rows = await query<{ now: string | Date }>(`SELECT NOW() AS now`);
  const value = rows[0]?.now;
  if (value instanceof Date) return value;
  const parsed = Date.parse(String(value ?? ""));
  if (!Number.isFinite(parsed)) throw new Error("db_clock_unavailable");
  return new Date(parsed);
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
    now = await readDbNow(input.query);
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
  await writeLiveSendGate({
    query: input.query,
    orgId: input.orgId,
    business: input.business,
    sendEnabled: false,
    revoked: false,
    updatedBy: input.updatedBy,
  });
}

export async function countStage2SyntheticAuthorizations(query: Query): Promise<number> {
  const rows = await query<{ n: string | number }>(
    `SELECT count(*)::int AS n
       FROM platform.invoice_send_approval
      WHERE send_mode = 'synthetic_probe'
        AND invoice_number = ANY($1::text[])
        AND revoked_at IS NULL`,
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
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!isStage2cSyntheticNumber(input.invoiceNumber)) return { ok: true };
  if (input.expectedTaxSha256 && input.taxPdfSha256 !== input.expectedTaxSha256) {
    return { ok: false, reason: "tax_pdf_hash_mismatch" };
  }
  if (input.expectedCompanionSha256 && input.companionPdfSha256 !== input.expectedCompanionSha256) {
    return { ok: false, reason: "companion_pdf_hash_mismatch" };
  }
  const existing = await input.query<{ invoice_number: string }>(
    `SELECT invoice_number FROM platform.invoice_send_approval
      WHERE send_mode = 'synthetic_probe'
        AND invoice_number = $1
        AND consumed_at IS NOT NULL
        AND revoked_at IS NULL
      LIMIT 2`,
    [input.invoiceNumber],
  );
  if (existing.length > 0) return { ok: false, reason: "synthetic_authorization_consumed" };
  const used = await input.query<{ n: string | number }>(
    `SELECT count(*)::int AS n
       FROM platform.invoice_send_approval
      WHERE send_mode = 'synthetic_probe'
        AND invoice_number = ANY($1::text[])
        AND consumed_at IS NOT NULL
        AND revoked_at IS NULL`,
    [STAGE2C_SYNTHETIC_INVOICE_NUMBERS],
  );
  if (Number(used[0]?.n ?? 0) >= MAX_STAGE2_SYNTHETIC_AUTHORIZATIONS) {
    return { ok: false, reason: "synthetic_authorization_limit" };
  }
  return { ok: true };
}

export { UNDO_SEND_WINDOW_MS };
