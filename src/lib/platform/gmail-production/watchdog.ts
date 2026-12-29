/**
 * Online auto-lockback watchdog. Default-OFF. Fail-closed.
 * Never reopens a gate, never replays unknown sends, never touches real invoices.
 * Cron activation remains UNAPPROVED until Pat separately approves Stage 2C+D.
 */
import type { Query } from "@/lib/jobs/queries";
import type { StaffSession } from "@/lib/auth/session";
import { staffRole, tokensMatch } from "@/lib/auth/session";
import { drawingsJson } from "@/lib/draw/http";
import { parseSessionDeadline } from "@/lib/platform/gmail-production/send-gate";
import { detectStage1SchemaReady } from "@/lib/platform/gmail-production/schema-ready";
import { invoiceGmailProductionWatchdogEnabled } from "@/lib/platform/gmail-production/flags";
import { closedSafeEntryReason } from "@/lib/platform/gmail-production/production-safe-entry";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";
import { recoverySchemaAllowsSessionGates } from "@/lib/platform/gmail-production/schema-ready";
import { lockBackSessionGates } from "@/lib/platform/gmail-production/session-gate";
import {
  acquireStage2AdvisoryLock,
  lockControlledSessionRow,
  lockLegacyGatesInBusinessOrder,
  lockSessionGatesInBusinessOrder,
} from "@/lib/platform/gmail-production/lock-order";

export { invoiceGmailProductionWatchdogEnabled };
export const ONLINE_WATCHDOG_LOCK = "stage2-online-auto-lockback-watchdog";
export const SESSION_DEADLINE_CEILING_MS = 15 * 60 * 1000;
export const REMAINING_WINDOW_SAFETY_MS = 90 * 1000;
/**
 * Bounded in-flight lease for `status='sending'`. Schema 068 has no dedicated
 * `lease_expires_at`; the authoritative lease is `claimed_at` + `claim_token`
 * on `platform.email_outbox`. Token refresh (10s) + Gmail send (20s) + DB
 * commit fit inside this TTL. Past the TTL the attempt is stranded.
 */
export const SENDING_LEASE_TTL_MS = 90 * 1000;
/**
 * Tiny bounded tolerance for `claimed_at` slightly ahead of the DB clock.
 * A timestamp further in the future is treated as a stranded lease.
 */
export const MAX_FUTURE_CLOCK_SKEW_MS = 5_000;

export type WatchdogAlertMetadata = {
  required: boolean;
  reason: string | null;
  brands: readonly ["emoro", "emporo"];
  backupCloseOnlyRequired: boolean;
  fatalLockbackFailed: boolean;
};

export type OnlineWatchdogResult = {
  ok: true;
  locked: number;
  skipped: boolean;
  scanned: number;
  replayedUnknown: false;
  alertRequired: boolean;
  backupCloseOnlyRequired: boolean;
  fatalLockbackFailed: boolean;
  alert: WatchdogAlertMetadata;
  gates?: Array<{ business: string; sendEnabled: boolean; revoked: boolean }>;
  sessions?: Array<{ sessionId: string; status: string }>;
  sessionTerminal?: boolean;
  dbNow?: string;
} | {
  ok: false;
  reason: string;
  locked: number;
  skipped: boolean;
  replayedUnknown: false;
  alertRequired: boolean;
  backupCloseOnlyRequired: boolean;
  fatalLockbackFailed: boolean;
  alert: WatchdogAlertMetadata;
};

const DUAL_BRANDS = ["emoro", "emporo"] as const;

function emptyAlert(): WatchdogAlertMetadata {
  return {
    required: false,
    reason: null,
    brands: DUAL_BRANDS,
    backupCloseOnlyRequired: false,
    fatalLockbackFailed: false,
  };
}

function freezeAlert(reason: string, lockbackFailed: boolean): WatchdogAlertMetadata {
  return {
    required: true,
    reason,
    brands: DUAL_BRANDS,
    backupCloseOnlyRequired: true,
    fatalLockbackFailed: lockbackFailed,
  };
}

function skippedResult(): OnlineWatchdogResult {
  return {
    ok: true,
    locked: 0,
    skipped: true,
    scanned: 0,
    replayedUnknown: false,
    alertRequired: false,
    backupCloseOnlyRequired: false,
    fatalLockbackFailed: false,
    alert: emptyAlert(),
  };
}

function parseClock(value: string | Date | undefined | null): Date | null {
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

export function sendingLeaseInvalidReason(input: {
  status: string;
  claimedAt: string | Date | null | undefined;
  claimToken: string | null | undefined;
  now: Date;
  leaseTtlMs?: number;
  maxFutureSkewMs?: number;
}): "future_claimed_at_skew" | "stranded_sending_lease" | null {
  if (input.status !== "sending") return "stranded_sending_lease";
  const token = (input.claimToken ?? "").trim();
  if (!token) return "stranded_sending_lease";
  const claimedAt = parseClock(input.claimedAt ?? null);
  if (!claimedAt) return "stranded_sending_lease";
  const claimedAtMs = claimedAt.getTime();
  const nowMs = input.now.getTime();
  const maxFutureSkewMs = input.maxFutureSkewMs ?? MAX_FUTURE_CLOCK_SKEW_MS;
  if (claimedAtMs > nowMs + maxFutureSkewMs) return "future_claimed_at_skew";
  const ttl = input.leaseTtlMs ?? SENDING_LEASE_TTL_MS;
  if (!(claimedAtMs + ttl > nowMs)) return "stranded_sending_lease";
  return null;
}

export function sendingLeaseIsValid(input: {
  status: string;
  claimedAt: string | Date | null | undefined;
  claimToken: string | null | undefined;
  now: Date;
  leaseTtlMs?: number;
  maxFutureSkewMs?: number;
}): boolean {
  return sendingLeaseInvalidReason(input) === null;
}

export type DualBrandLockbackResult =
  | { ok: true; alertRequired: false; backupCloseOnlyRequired: false }
  | { ok: false; reason: string; alertRequired: true; backupCloseOnlyRequired: true };

async function closeLegacyGatesOnTx(tx: Query, actor: string): Promise<void> {
  await acquireStage2AdvisoryLock(tx);
  await lockLegacyGatesInBusinessOrder(tx);
  for (const business of ["emoro", "emporo"] as const) {
    await tx(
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
             END`,
      [DEFAULT_ORG_ID, business, actor],
    );
  }
  const rows = await tx<{ business: string; send_enabled: boolean; revoked: boolean }>(
    `SELECT business, send_enabled, revoked
       FROM platform.invoice_gmail_send_gate
      WHERE org_id = $1 AND business IN ('emoro', 'emporo')
      ORDER BY business`,
    [DEFAULT_ORG_ID],
  );
  if (
    rows.length !== 2
    || rows.some((row) => row.send_enabled === true || row.revoked !== true)
  ) {
    throw new Error("dual_brand_lockback_failed");
  }
}

async function lockBothBrandsOnTx(tx: Query, actor: string): Promise<DualBrandLockbackResult> {
  await closeLegacyGatesOnTx(tx, actor);
  const recovery = await recoverySchemaAllowsSessionGates(tx);
  if (!recovery.ok) throw new Error(recovery.reason);
  if (recovery.ready) {
    const sessionLock = await lockBackSessionGates({
      query: tx,
      updatedBy: actor,
      reason: "dual_brand_lockback",
    });
    if (!sessionLock.ok) throw new Error(sessionLock.reason);
  }
  return { ok: true, alertRequired: false, backupCloseOnlyRequired: false };
}

export async function closeBothBrandsOnFatalSend(input: {
  query: Query;
  updatedBy: string;
}): Promise<DualBrandLockbackResult> {
  const actor = input.updatedBy.trim() || "stage2-fatal-lockback";
  try {
    await runQueryTransaction(input.query, async (tx) => {
      await closeLegacyGatesOnTx(tx, actor);
    });
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "dual_brand_lockback_failed",
      alertRequired: true,
      backupCloseOnlyRequired: true,
    };
  }
  try {
    return await runQueryTransaction(input.query, async (tx) => {
      await acquireStage2AdvisoryLock(tx);
      await lockLegacyGatesInBusinessOrder(tx);
      const recovery = await recoverySchemaAllowsSessionGates(tx);
      if (!recovery.ok) throw new Error(recovery.reason);
      if (recovery.ready) {
        const sessionLock = await lockBackSessionGates({
          query: tx,
          updatedBy: actor,
          reason: "dual_brand_lockback",
        });
        if (!sessionLock.ok) throw new Error(sessionLock.reason);
      }
      return { ok: true, alertRequired: false, backupCloseOnlyRequired: false };
    });
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "session_lockback_failed",
      alertRequired: true,
      backupCloseOnlyRequired: true,
    };
  }
}

export async function runBackupCloseOnlyLockback(input: {
  query: Query;
  enabled?: boolean;
  updatedBy?: string;
}): Promise<OnlineWatchdogResult> {
  if (input.enabled !== true) return skippedResult();
  if (!(await detectStage1SchemaReady(input.query))) {
    return {
      ok: false,
      reason: "stage1_schema_absent",
      locked: 0,
      skipped: false,
      replayedUnknown: false,
      alertRequired: true,
      backupCloseOnlyRequired: true,
      fatalLockbackFailed: true,
      alert: freezeAlert("stage1_schema_absent", true),
    };
  }
  const closed = await closeBothBrandsOnFatalSend({
    query: input.query,
    updatedBy: (input.updatedBy ?? "stage2-backup-close-only").trim() || "stage2-backup-close-only",
  });
  if (!closed.ok) {
    return {
      ok: false,
      reason: closed.reason,
      locked: 0,
      skipped: false,
      replayedUnknown: false,
      alertRequired: true,
      backupCloseOnlyRequired: true,
      fatalLockbackFailed: true,
      alert: freezeAlert("backup_close_only_failed", true),
    };
  }
  const gates = await input.query<{ business: string; send_enabled: boolean; revoked: boolean }>(
    `SELECT business, send_enabled, revoked
       FROM platform.invoice_gmail_send_gate
      WHERE org_id = $1 AND business IN ('emoro', 'emporo')
      ORDER BY business`,
    [DEFAULT_ORG_ID],
  );
  if (gates.length !== 2 || gates.some((row) => row.send_enabled === true || row.revoked !== true)) {
    return {
      ok: false,
      reason: "backup_close_only_unverified",
      locked: 0,
      skipped: false,
      replayedUnknown: false,
      alertRequired: true,
      backupCloseOnlyRequired: true,
      fatalLockbackFailed: true,
      alert: freezeAlert("backup_close_only_unverified", true),
    };
  }
  const recovery = await recoverySchemaAllowsSessionGates(input.query);
  if (!recovery.ok) {
    return {
      ok: false,
      reason: recovery.reason,
      locked: 0,
      skipped: false,
      replayedUnknown: false,
      alertRequired: true,
      backupCloseOnlyRequired: true,
      fatalLockbackFailed: true,
      alert: freezeAlert(recovery.reason, true),
    };
  }
  let sessions: Array<{ sessionId: string; status: string }> = [];
  if (recovery.ready) {
    const sessionGates = await input.query<{ send_enabled: boolean; revoked: boolean }>(
      `SELECT send_enabled, revoked FROM platform.invoice_gmail_session_gate`,
    );
    if (sessionGates.some((row) => row.send_enabled === true || row.revoked !== true)) {
      return {
        ok: false,
        reason: "session_gate_close_unverified",
        locked: 0,
        skipped: false,
        replayedUnknown: false,
        alertRequired: true,
        backupCloseOnlyRequired: true,
        fatalLockbackFailed: true,
        alert: freezeAlert("session_gate_close_unverified", true),
      };
    }
    sessions = (await input.query<{ session_id: string; status: string }>(
      `SELECT session_id::text AS session_id, status FROM platform.invoice_gmail_controlled_session`,
    )).map((row) => ({ sessionId: row.session_id, status: row.status }));
    if (sessions.some((row) => row.status === "seeded" || row.status === "open")) {
      return {
        ok: false,
        reason: "session_not_terminal",
        locked: 0,
        skipped: false,
        replayedUnknown: false,
        alertRequired: true,
        backupCloseOnlyRequired: true,
        fatalLockbackFailed: true,
        alert: freezeAlert("session_not_terminal", true),
      };
    }
  }
  const clock = await input.query<{ now: string | Date }>(`SELECT clock_timestamp() AS now`);
  const dbNow = clock[0]?.now instanceof Date ? clock[0].now.toISOString() : new Date(String(clock[0]?.now ?? "")).toISOString();
  return {
    ok: true,
    locked: 2,
    skipped: false,
    scanned: 2,
    replayedUnknown: false,
    alertRequired: false,
    backupCloseOnlyRequired: false,
    fatalLockbackFailed: false,
    alert: emptyAlert(),
    gates: gates.map((row) => ({ business: row.business, sendEnabled: row.send_enabled === true, revoked: row.revoked === true })),
    sessions,
    sessionTerminal: true,
    dbNow,
  };
}

type FatalSessionScan = {
  fatal: boolean;
  reason: string | null;
};

async function sessionHasUnknownOrFatalSend(query: Query, now: Date): Promise<FatalSessionScan> {
  const outbox = await query<{
    status: string;
    claimed_at: string | Date | null;
    claim_token: string | null;
  }>(
    `SELECT status, claimed_at, claim_token
       FROM platform.email_outbox
      WHERE org_id = $1
        AND status IN ('unknown', 'sending')`,
    [DEFAULT_ORG_ID],
  );
  for (const row of outbox) {
    if (row.status === "unknown") return { fatal: true, reason: "unknown_send_freeze" };
    if (row.status === "sending") {
      const leaseReason = sendingLeaseInvalidReason({
        status: row.status,
        claimedAt: row.claimed_at,
        claimToken: row.claim_token,
        now,
      });
      if (leaseReason) {
        return { fatal: true, reason: leaseReason };
      }
    }
  }
  const barrier = await query<{ n: string | number }>(
    `SELECT count(*)::int AS n
       FROM platform.invoice_send_family_barrier
      WHERE org_id = $1
        AND state IN ('unknown', 'stranded', 'post_send_db_failed', 'accepted_unverified')`,
    [DEFAULT_ORG_ID],
  );
  if (Number(barrier[0]?.n ?? 0) > 0) return { fatal: true, reason: "unknown_or_fatal_barrier" };
  return { fatal: false, reason: null };
}

export async function runOnlineAutoLockbackWatchdog(input: {
  query: Query;
  enabled?: boolean;
  now?: Date;
}): Promise<OnlineWatchdogResult> {
  if (input.enabled !== true) return skippedResult();
  if (!(await detectStage1SchemaReady(input.query))) {
    return {
      ok: false,
      reason: "stage1_schema_absent",
      locked: 0,
      skipped: false,
      replayedUnknown: false,
      alertRequired: false,
      backupCloseOnlyRequired: false,
      fatalLockbackFailed: false,
      alert: emptyAlert(),
    };
  }
  try {
    return await runQueryTransaction(input.query, async (tx) => {
      await acquireStage2AdvisoryLock(tx);
      const recoveryEarly = await recoverySchemaAllowsSessionGates(tx);
      if (!recoveryEarly.ok) throw new Error(recoveryEarly.reason);
      if (recoveryEarly.ready) {
        const liveSessions = await tx<{ session_id: string }>(
          `SELECT session_id::text AS session_id FROM platform.invoice_gmail_controlled_session
            WHERE status IN ('seeded', 'open') ORDER BY session_id FOR UPDATE`,
        );
        for (const row of liveSessions) {
          await lockControlledSessionRow(tx, row.session_id);
        }
      }
      await lockLegacyGatesInBusinessOrder(tx);
      if (recoveryEarly.ready) {
        const liveSessions = await tx<{ session_id: string }>(
          `SELECT session_id::text AS session_id FROM platform.invoice_gmail_controlled_session
            WHERE status IN ('seeded', 'open') ORDER BY session_id`,
        );
        for (const row of liveSessions) {
          await lockSessionGatesInBusinessOrder(tx, row.session_id);
        }
      }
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
          ORDER BY business
          FOR UPDATE`,
      );
      const clock = input.now
        ? [{ now: input.now }]
        : await tx<{ now: string | Date }>(`SELECT clock_timestamp() AS now`);
      const now = parseClock(clock[0]?.now);
      if (!now) {
        throw new Error("db_clock_unavailable");
      }
      const fatalSession = await sessionHasUnknownOrFatalSend(tx, now);
      if (fatalSession.fatal) {
        const closed = await lockBothBrandsOnTx(tx, "stage2-watchdog-unknown");
        if (!closed.ok) throw new Error(closed.reason);
        const alert = freezeAlert(fatalSession.reason ?? "unknown_send_freeze", false);
        return {
          ok: true as const,
          locked: 2,
          skipped: false,
          scanned: rows.length,
          replayedUnknown: false as const,
          alertRequired: true,
          backupCloseOnlyRequired: true,
          fatalLockbackFailed: false,
          alert,
        };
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
      const recovery = await recoverySchemaAllowsSessionGates(tx);
      if (!recovery.ok) throw new Error(recovery.reason);
      if (recovery.ready) {
        const sessionGates = await tx<{
          session_id: string;
          org_id: string;
          business: string;
          send_enabled: boolean;
          revoked: boolean;
          updated_by: string;
        }>(
          `SELECT session_id::text AS session_id, org_id, business, send_enabled, revoked, updated_by
             FROM platform.invoice_gmail_session_gate
            WHERE send_enabled = true
            FOR UPDATE`,
        );
        for (const row of sessionGates) {
          if (!gateRequiresLockback({
            sendEnabled: row.send_enabled === true,
            revoked: row.revoked === true,
            updatedBy: row.updated_by ?? "",
            now,
          })) {
            continue;
          }
          const sessionLock = await lockBackSessionGates({
            query: tx,
            sessionId: row.session_id,
            updatedBy: "stage2-watchdog",
            reason: "session_deadline_lockback",
          });
          if (!sessionLock.ok) throw new Error(sessionLock.reason);
          locked += 1;
        }
      }
      return {
        ok: true as const,
        locked,
        skipped: false,
        scanned: rows.length,
        replayedUnknown: false as const,
        alertRequired: false,
        backupCloseOnlyRequired: false,
        fatalLockbackFailed: false,
        alert: emptyAlert(),
      };
    });
  } catch (error) {
    const raw = error instanceof Error ? error.message : "";
    const reason = raw.startsWith("schema_069_")
      ? raw
      : closedSafeEntryReason(error) === "seed_failed" ? "watchdog_failed" : closedSafeEntryReason(error);
    return {
      ok: false,
      reason,
      locked: 0,
      skipped: false,
      replayedUnknown: false,
      alertRequired: true,
      backupCloseOnlyRequired: true,
      fatalLockbackFailed: true,
      alert: freezeAlert(reason, true),
    };
  }
}

export function authorizeWatchdogCaller(input: {
  session: StaffSession | null;
  authorizationHeader?: string | null;
  cronSecret?: string | null;
  allowlistRaw?: string;
  requireBearer?: boolean;
}): { ok: true; actor: string } | { ok: false; reason: string; status: number } {
  const secret = (input.cronSecret ?? "").trim();
  const header = (input.authorizationHeader ?? "").trim();
  if (secret.length >= 16 && header.startsWith("Bearer ")) {
    const given = header.slice("Bearer ".length);
    if (tokensMatch(given, secret)) return { ok: true, actor: "internal-watchdog" };
    return { ok: false, reason: "unauthorized", status: 401 };
  }
  if (input.requireBearer === true) {
    return { ok: false, reason: "unauthorized", status: 401 };
  }
  if (header.startsWith("Bearer ")) {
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
  method?: "GET" | "POST";
  backupCloseOnly?: boolean;
  clockOnly?: boolean;
  sessionId?: string;
  now?: Date;
}): Promise<Response> {
  const env = input.env ?? process.env;
  const backupCloseOnly = input.backupCloseOnly === true;
  const clockOnly = input.clockOnly === true;
  if (clockOnly) {
    const method = input.method ?? "POST";
    const auth = authorizeWatchdogCaller({
      session: input.session,
      authorizationHeader: input.authorizationHeader,
      cronSecret: env.CRON_SECRET,
      requireBearer: method === "GET",
    });
    if (!auth.ok) {
      return drawingsJson({
        ok: false,
        reason: auth.reason,
        locked: 0,
        alertRequired: false,
        backupCloseOnlyRequired: false,
        fatalLockbackFailed: false,
      }, auth.status);
    }
    const clock = input.now
      ? [{ now: input.now }]
      : await input.query<{ now: string | Date }>(`SELECT clock_timestamp() AS now`).catch(() => []);
    const dbNow = clock[0]?.now instanceof Date
      ? clock[0].now.toISOString()
      : (clock[0]?.now ? new Date(String(clock[0].now)).toISOString() : "");
    if (!dbNow) {
      return drawingsJson({ ok: false, reason: "db_clock_unavailable", dbNow: "" }, 409);
    }
    let windowOpen: boolean | null = null;
    const sessionId = (input.sessionId ?? "").trim();
    if (sessionId) {
      const rows = await input.query<{ open: boolean; deployment_id: string }>(
        `SELECT clock_timestamp() >= window_start AND clock_timestamp() <= window_end AS open,
                deployment_id
           FROM platform.invoice_gmail_controlled_session
          WHERE session_id = $1::uuid`,
        [sessionId],
      ).catch(() => []);
      windowOpen = rows[0]?.open === true;
      if (rows.length !== 1) {
        return drawingsJson({ ok: false, reason: "session_missing", dbNow, windowOpen: false }, 409);
      }
      if (windowOpen !== true) {
        return drawingsJson({ ok: false, reason: "approval_window_closed", dbNow, windowOpen: false }, 409);
      }
      const deploymentId = (rows[0]?.deployment_id ?? "").trim();
      if (!deploymentId) {
        return drawingsJson({ ok: false, reason: "deployment_unbound", dbNow, windowOpen, deploymentId: "" }, 409);
      }
      const { readRuntimeDeploymentId } = await import("@/lib/platform/gmail-production/admission");
      const runtimeDeploymentId = readRuntimeDeploymentId(env);
      if (!runtimeDeploymentId) {
        return drawingsJson({ ok: false, reason: "deployment_id_required", dbNow, windowOpen, deploymentId, runtimeDeploymentId: "" }, 409);
      }
      if (runtimeDeploymentId !== deploymentId) {
        return drawingsJson({
          ok: false,
          reason: "deployment_id_mismatch",
          dbNow,
          windowOpen,
          deploymentId,
          runtimeDeploymentId,
        }, 409);
      }
      return drawingsJson({
        ok: true,
        clockOnly: true,
        locked: 0,
        skipped: true,
        alertRequired: false,
        backupCloseOnlyRequired: false,
        fatalLockbackFailed: false,
        actor: auth.actor,
        dbNow,
        windowOpen,
        deploymentId,
        runtimeDeploymentId,
        note: "UNAPPROVED — offline ready only. Clock-only tick writes nothing.",
      });
    }
    return drawingsJson({
      ok: true,
      clockOnly: true,
      locked: 0,
      skipped: true,
      alertRequired: false,
      backupCloseOnlyRequired: false,
      fatalLockbackFailed: false,
      actor: auth.actor,
      dbNow,
      windowOpen,
      note: "UNAPPROVED — offline ready only. Clock-only tick writes nothing.",
    });
  }
  if (!backupCloseOnly && !invoiceGmailProductionWatchdogEnabled(env)) {
    return drawingsJson({
      ok: false,
      skipped: true,
      reason: "disabled",
      locked: 0,
      alertRequired: false,
      backupCloseOnlyRequired: false,
      fatalLockbackFailed: false,
      note: "UNAPPROVED — offline ready only. Watchdog stays default-OFF.",
    }, 403);
  }
  const method = input.method ?? "POST";
  const auth = authorizeWatchdogCaller({
    session: input.session,
    authorizationHeader: input.authorizationHeader,
    cronSecret: env.CRON_SECRET,
    requireBearer: method === "GET",
  });
  if (!auth.ok) {
    return drawingsJson({
      ok: false,
      reason: auth.reason,
      locked: 0,
      alertRequired: false,
      backupCloseOnlyRequired: false,
      fatalLockbackFailed: false,
    }, auth.status);
  }
  const result = backupCloseOnly
    ? await runBackupCloseOnlyLockback({ query: input.query, enabled: true, updatedBy: auth.actor })
    : await runOnlineAutoLockbackWatchdog({ query: input.query, enabled: true, now: input.now });
  const clock = input.now
    ? [{ now: input.now }]
    : await input.query<{ now: string | Date }>(`SELECT clock_timestamp() AS now`).catch(() => []);
  const dbNow = clock[0]?.now instanceof Date
    ? clock[0].now.toISOString()
    : (clock[0]?.now ? new Date(String(clock[0].now)).toISOString() : "");
  if (!result.ok) return drawingsJson({ ...result, actor: auth.actor, dbNow }, 409);
  let outboxes: Array<{ business: string; status: string; providerMessageId: string }> = [];
  if (backupCloseOnly) {
    const sessionTable = await input.query<{ present: boolean }>(
      `SELECT to_regclass('platform.invoice_gmail_controlled_session') IS NOT NULL AS present`,
    ).catch(() => [{ present: false }]);
    if (sessionTable[0]?.present === true) try {
      const requested = (input.sessionId ?? "").trim();
      const sessions = await input.query<{ session_id: string }>(
        requested
          ? `SELECT session_id::text AS session_id FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`
          : `SELECT session_id::text AS session_id FROM platform.invoice_gmail_controlled_session ORDER BY created_at DESC LIMIT 1`,
        requested ? [requested] : [],
      );
      const sessionId = sessions[0]?.session_id ?? "";
      if (sessionId) {
        const rows = await input.query<{ business: string; status: string; provider_message_id: string | null; outbox_id: string }>(
          `SELECT f.business, o.status, o.provider_message_id, o.id::text AS outbox_id
             FROM platform.invoice_gmail_session_fixture f
             JOIN platform.billing_docs d ON d.number = f.invoice_number AND d.business = f.business
             JOIN platform.email_outbox o ON o.invoice_id = d.id::text AND o.business = f.business
            WHERE f.session_id = $1::uuid
              AND o.payload->>'productionGmail' = 'true'`,
          [sessionId],
        );
        const byBrand = new Map<string, number>();
        for (const row of rows) byBrand.set(row.business, (byBrand.get(row.business) ?? 0) + 1);
        if ([...byBrand.values()].some((count) => count !== 1)) {
          return drawingsJson({
            ...result,
            ok: false,
            reason: "outbox_not_terminal",
            alertRequired: true,
            outboxes: [],
            actor: auth.actor,
            dbNow,
          }, 409);
        }
        outboxes = rows.map((row) => ({
          business: row.business,
          status: row.status,
          providerMessageId: row.provider_message_id ?? "",
        }));
      }
    } catch {
      return drawingsJson({
        ...result,
        ok: false,
        reason: "terminal_read_failed",
        alertRequired: true,
        outboxes: [],
        actor: auth.actor,
        dbNow,
      }, 409);
    }
    if (outboxes.some((row) => row.status === "unknown" || row.status === "failed" || row.status === "sending")) {
      return drawingsJson({
        ...result,
        ok: false,
        reason: "outbox_not_terminal",
        alertRequired: true,
        outboxes,
        actor: auth.actor,
        dbNow,
      }, 409);
    }
  }
  return drawingsJson({
    ...result,
    outboxes,
    actor: auth.actor,
    dbNow,
    note: "UNAPPROVED — offline ready only. Cron activation is HOLD.",
  });
}
