import type { Query } from "@/lib/jobs/queries";
import {
  GMAIL_METADATA_SCOPE,
} from "@/lib/platform/outbox/gmail-reconcile";
import {
  INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV,
  INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE_ENV,
  INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE_ENV,
  invoiceGmailProductionReconcileEnabled,
} from "@/lib/platform/gmail-production/flags";

export const STAGE2CD_EMPORO_ONLY_MODE = "emporo_only";
export const STAGE2CD_DUAL_BRAND_MODE = "dual_brand";
export const STAGE2CD_PINNED_MAILBOX = "pat.z@orosvc.com";
export const STAGE2CD_PINNED_RECONCILE_MODE = "gmail_metadata_bounded";

export type Stage2cdSendMode = typeof STAGE2CD_EMPORO_ONLY_MODE | typeof STAGE2CD_DUAL_BRAND_MODE;

export function parseStage2cdSendMode(value: unknown): Stage2cdSendMode | null {
  const mode = typeof value === "string" ? value.trim() : "";
  if (!mode || mode === STAGE2CD_DUAL_BRAND_MODE) return STAGE2CD_DUAL_BRAND_MODE;
  if (mode === STAGE2CD_EMPORO_ONLY_MODE) return STAGE2CD_EMPORO_ONLY_MODE;
  return null;
}

export function strictReconcileGuard(env: Record<string, string | undefined> = process.env): {
  ok: boolean;
  reconcileEnabled: boolean;
  reconcileMode: boolean;
  oauthScope: boolean;
  mailbox: boolean;
} {
  const reconcileEnabled = invoiceGmailProductionReconcileEnabled(env);
  const reconcileMode = (env[INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE_ENV] ?? "").trim() === STAGE2CD_PINNED_RECONCILE_MODE;
  const oauthScope = (env[INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE_ENV] ?? "").trim() === GMAIL_METADATA_SCOPE;
  const mailbox = (env[INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV] ?? "").trim().toLowerCase() === STAGE2CD_PINNED_MAILBOX;
  return {
    ok: reconcileEnabled && reconcileMode && oauthScope && mailbox,
    reconcileEnabled,
    reconcileMode,
    oauthScope,
    mailbox,
  };
}

export async function readSessionSendMode(query: Query, sessionId: string): Promise<Stage2cdSendMode | null> {
  const rows = await query<{ business: string }>(
    `SELECT business FROM platform.invoice_gmail_session_fixture WHERE session_id = $1::uuid ORDER BY business`,
    [sessionId],
  ).catch(() => []);
  if (rows.length === 2 && rows.some((row) => row.business === "emoro") && rows.some((row) => row.business === "emporo")) {
    return STAGE2CD_DUAL_BRAND_MODE;
  }
  if (rows.length === 1 && rows[0]?.business === "emporo") return STAGE2CD_EMPORO_ONLY_MODE;
  return null;
}

export async function assertEmporoOnlyBrandAllowed(input: {
  query: Query;
  sessionId: string;
  business: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const mode = await readSessionSendMode(input.query, input.sessionId);
  if (mode !== STAGE2CD_EMPORO_ONLY_MODE) return { ok: true };
  if (input.business !== "emporo") return { ok: false, reason: "emporo_only_brand_rejected" };
  return { ok: true };
}
