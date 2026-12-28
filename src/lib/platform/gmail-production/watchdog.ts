/**
 * Online auto-lockback watchdog. Default-OFF. Fail-closed.
 * Never reopens a gate, never replays unknown sends, never touches real invoices.
 * Cron activation remains UNAPPROVED until Pat separately approves Stage 2C+D.
 */
import type { Query } from "@/lib/jobs/queries";
import type { StaffSession } from "@/lib/auth/session";
import { staffRole, tokensMatch } from "@/lib/auth/session";
import { drawingsJson } from "@/lib/draw/http";
import { closeLiveSendGate, parseSessionDeadline } from "@/lib/platform/gmail-production/send-gate";
import { detectStage1SchemaReady } from "@/lib/platform/gmail-production/schema-ready";
import { invoiceGmailProductionWatchdogEnabled } from "@/lib/platform/gmail-production/flags";
import { closedSafeEntryReason } from "@/lib/platform/gmail-production/production-safe-entry";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";

export { invoiceGmailProductionWatchdogEnabled };
export const ONLINE_WATCHDOG_LOCK = "stage2-online-auto-lockback-watchdog";
export const SESSION_DEADLINE_CEILING_MS = 15 * 60 * 1000;
export const REMAINING_WINDOW_SAFETY_MS = 90 * 1000;

export type OnlineWatchdogResult = {
  ok: true;
  locked: number;
  skipped: boolean;
  scanned: number;
  replayedUnknown: false;
} | {
  ok: false;
  reason: string;
  locked: number;
  skipped: boolean;
  replayedUnknown: false;
};

function parseClock(value: string | Date | undefined): Date | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  const parsed = Date.parse(String(value ?? ""));
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

export function gateRequiresLockback(input: {
  sendEnabled: boolean;
  revoked: boolean;
  updatedBy: string;
  now: Date;
}): boolean {
  if (input.sendEnabled !== true) return false;
  if (input.revoked === true) return true;
  const deadline = parseSessionDeadline(input.updatedBy);
  if (!deadline) return true;
  if (deadline.getTime() <= input.now.getTime()) return true;
  if (deadline.getTime() - input.now.getTime() < REMAINING_WINDOW_SAFETY_MS) return true;
  if (deadline.getTime() - input.now.getTime() > SESSION_DEADLINE_CEILING_MS) return true;
  return false;
}

export async function closeBothBrandsOnFatalSend(input: {
  query: Query;
  updatedBy: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const actor = input.updatedBy.trim() || "stage2-fatal-lockback";
  for (const business of ["emoro", "emporo"] as const) {
    const closed = await closeLiveSendGate({
      query: input.query,
      orgId: DEFAULT_ORG_ID,
      business,
      updatedBy: actor,
    });
    if (!closed.ok) return closed;
  }
  return { ok: true };
}

export async function runOnlineAutoLockbackWatchdog(input: {
  query: Query;
  enabled?: boolean;
}): Promise<OnlineWatchdogResult> {
  if (input.enabled !== true) {
    return { ok: true, locked: 0, skipped: true, scanned: 0, replayedUnknown: false };
  }
  if (!(await detectStage1SchemaReady(input.query))) {
    return { ok: false, reason: "stage1_schema_absent", locked: 0, skipped: false, replayedUnknown: false };
  }
  try {
    return await runQueryTransaction(input.query, async (tx) => {
      await tx(`SELECT pg_advisory_xact_lock(hashtext($1))`, [ONLINE_WATCHDOG_LOCK]);
      const rows = await tx<{
        org_id: string;
        business: string;
        send_enabled: boolean;
        revoked: boolean;
        updated_by: string;
      }>(
        `SELECT org_id, business, send_enabled, revoked, updated_by
           FROM platform.invoice_gmail_send_gate
          WHERE send_enabled = true
          FOR UPDATE`,
      );
      const clock = await tx<{ now: string | Date }>(`SELECT clock_timestamp() AS now`);
      const now = parseClock(clock[0]?.now);
      if (!now) {
        throw new Error("db_clock_unavailable");
      }
      let locked = 0;
      for (const row of rows) {
        if (row.org_id !== DEFAULT_ORG_ID) continue;
        if (row.business !== "emoro" && row.business !== "emporo") continue;
        if (!gateRequiresLockback({
          sendEnabled: row.send_enabled === true,
          revoked: row.revoked === true,
          updatedBy: row.updated_by ?? "",
          now,
        })) {
          continue;
        }
        const updated = await tx<{ business: string }>(
          `UPDATE platform.invoice_gmail_send_gate
              SET send_enabled = false,
                  revoked = true,
                  updated_at = clock_timestamp()
            WHERE org_id = $1
              AND business = $2
              AND send_enabled = true
          RETURNING business`,
          [row.org_id, row.business],
        );
        if (updated.length === 1) locked += 1;
      }
      return { ok: true as const, locked, skipped: false, scanned: rows.length, replayedUnknown: false as const };
    });
  } catch (error) {
    return {
      ok: false,
      reason: closedSafeEntryReason(error) === "seed_failed" ? "watchdog_failed" : closedSafeEntryReason(error),
      locked: 0,
      skipped: false,
      replayedUnknown: false,
    };
  }
}

export function authorizeWatchdogCaller(input: {
  session: StaffSession | null;
  authorizationHeader?: string | null;
  cronSecret?: string | null;
  allowlistRaw?: string;
}): { ok: true; actor: string } | { ok: false; reason: string; status: number } {
  const secret = (input.cronSecret ?? "").trim();
  const header = (input.authorizationHeader ?? "").trim();
  if (secret.length >= 16 && header.startsWith("Bearer ")) {
    const given = header.slice("Bearer ".length);
    if (tokensMatch(given, secret)) return { ok: true, actor: "internal-watchdog" };
    return { ok: false, reason: "unauthorized", status: 401 };
  }
  if (!input.session?.email) return { ok: false, reason: "unauthorized", status: 401 };
  if (staffRole(input.session.email, input.allowlistRaw) !== "owner") {
    return { ok: false, reason: "owner_required", status: 403 };
  }
  return { ok: true, actor: input.session.email.trim().toLowerCase() };
}

export async function handleInvoiceGmailWatchdogRequest(input: {
  session: StaffSession | null;
  authorizationHeader?: string | null;
  query: Query;
  env?: Record<string, string | undefined>;
}): Promise<Response> {
  const env = input.env ?? process.env;
  if (!invoiceGmailProductionWatchdogEnabled(env)) {
    return drawingsJson({
      ok: false,
      skipped: true,
      reason: "disabled",
      locked: 0,
      note: "UNAPPROVED — offline ready only. Watchdog stays default-OFF.",
    }, 403);
  }
  const auth = authorizeWatchdogCaller({
    session: input.session,
    authorizationHeader: input.authorizationHeader,
    cronSecret: env.CRON_SECRET,
  });
  if (!auth.ok) {
    return drawingsJson({ ok: false, reason: auth.reason, locked: 0 }, auth.status);
  }
  const result = await runOnlineAutoLockbackWatchdog({ query: input.query, enabled: true });
  if (!result.ok) return drawingsJson({ ...result, actor: auth.actor }, 409);
  return drawingsJson({
    ...result,
    actor: auth.actor,
    note: "UNAPPROVED — offline ready only. Cron activation is HOLD.",
  });
}
