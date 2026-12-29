import type { Query } from "@/lib/jobs/queries";
import { runScopedSessionFixtureIdentity } from "@/lib/platform/invoices/synthetic-isolation";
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
  if (value === undefined) return STAGE2CD_DUAL_BRAND_MODE;
  if (value === STAGE2CD_DUAL_BRAND_MODE) return STAGE2CD_DUAL_BRAND_MODE;
  if (value === STAGE2CD_EMPORO_ONLY_MODE) return STAGE2CD_EMPORO_ONLY_MODE;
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
  );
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
  let mode: Stage2cdSendMode | null;
  try {
    mode = await readSessionSendMode(input.query, input.sessionId);
  } catch {
    return { ok: false, reason: "session_mode_unreadable" };
  }
  if (!mode) return { ok: false, reason: "session_mode_unreadable" };
  if (mode === STAGE2CD_EMPORO_ONLY_MODE && input.business !== "emporo") {
    return { ok: false, reason: "emporo_only_brand_rejected" };
  }
  return { ok: true };
}

export type AuthorizedSessionBrand = {
  business: "emoro" | "emporo";
  jobId: string;
  invoiceNumber: string;
  orgId: string;
  sessionId: string;
};

export async function readAuthorizedSessionPlan(query: Query, sessionId: string): Promise<
  | { ok: true; sendMode: Stage2cdSendMode; brands: AuthorizedSessionBrand[] }
  | { ok: false; reason: string }
> {
  const sessions = await query<{ session_id: string; run_id: string; org_id: string }>(
    `SELECT session_id::text AS session_id, run_id, org_id
       FROM platform.invoice_gmail_controlled_session
      WHERE session_id = $1::uuid`,
    [sessionId],
  );
  const session = sessions[0];
  if (!session?.run_id) return { ok: false, reason: "session_missing" };
  const mode = await readSessionSendMode(query, sessionId);
  if (!mode) return { ok: false, reason: "session_mode_unreadable" };
  const fixtures = await query<{ business: string; job_id: string; invoice_number: string }>(
    `SELECT business, job_id, invoice_number
       FROM platform.invoice_gmail_session_fixture
      WHERE session_id = $1::uuid
      ORDER BY business`,
    [sessionId],
  );
  const expected = mode === STAGE2CD_EMPORO_ONLY_MODE ? (["emporo"] as const) : (["emoro", "emporo"] as const);
  if (fixtures.length !== expected.length) return { ok: false, reason: "session_fixture_missing" };
  const brands: AuthorizedSessionBrand[] = [];
  for (const business of expected) {
    const pin = runScopedSessionFixtureIdentity(session.run_id, business);
    const row = fixtures.find((fixture) => fixture.business === business);
    if (!row || row.job_id !== pin.jobId || row.invoice_number !== pin.invoiceNumber) {
      return { ok: false, reason: "session_fixture_mismatch" };
    }
    brands.push({
      business,
      jobId: row.job_id,
      invoiceNumber: row.invoice_number,
      orgId: session.org_id || "oro",
      sessionId: session.session_id,
    });
  }
  return { ok: true, sendMode: mode, brands };
}

export function planMatchesAuthorizedSet(
  plan: Array<{ business: string; jobId: string; invoiceNumber: string; orgId: string; sessionId: string }>,
  authorized: AuthorizedSessionBrand[],
): boolean {
  if (plan.length !== authorized.length) return false;
  return authorized.every((brand) => plan.some((item) => (
    item.business === brand.business
    && item.jobId === brand.jobId
    && item.invoiceNumber === brand.invoiceNumber
    && item.orgId === brand.orgId
    && item.sessionId === brand.sessionId
  )));
}

export async function assertSessionCloseOutboxesSent(query: Query, sessionId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const plan = await readAuthorizedSessionPlan(query, sessionId);
  if (!plan.ok) return plan;
  const rows = await query<{ business: string; status: string; provider_message_id: string | null }>(
    `SELECT f.business, o.status, o.provider_message_id
       FROM platform.invoice_gmail_session_fixture f
       JOIN platform.billing_docs d ON d.number = f.invoice_number AND d.business = f.business
       JOIN platform.email_outbox o ON o.invoice_id = d.id::text AND o.business = f.business
      WHERE f.session_id = $1::uuid
        AND o.payload->>'productionGmail' = 'true'`,
    [sessionId],
  );
  if (rows.length !== plan.brands.length) return { ok: false, reason: "session_close_incomplete" };
  for (const brand of plan.brands) {
    const matches = rows.filter((row) => row.business === brand.business);
    if (matches.length !== 1 || matches[0]?.status !== "sent" || !(matches[0]?.provider_message_id ?? "").trim()) {
      return { ok: false, reason: "session_close_incomplete" };
    }
  }
  return { ok: true };
}

export async function assertReadableSessionMode(query: Query, sessionId: string): Promise<{ ok: true; mode: Stage2cdSendMode } | { ok: false; reason: string }> {
  try {
    const mode = await readSessionSendMode(query, sessionId);
    if (!mode) return { ok: false, reason: "session_mode_unreadable" };
    return { ok: true, mode };
  } catch {
    return { ok: false, reason: "session_mode_unreadable" };
  }
}
