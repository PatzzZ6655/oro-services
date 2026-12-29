/**
 * Deterministic Stage 2C+D execution runner.
 * Owner cookie is read only from env. Secrets are never logged.
 * Zero manual UUID transcription: IDs come from JSON responses.
 */
import { readRuntimeDeploymentId } from "@/lib/platform/gmail-production/runtime-identity";

const UNDO_SEND_WINDOW_MS = 10 * 60 * 1000;
const REMAINING_WINDOW_SAFETY_MS = 90 * 1000;
const SESSION_DEADLINE_CEILING_MS = 15 * 60 * 1000;

export const STAGE2CD_OWNER_SESSION_COOKIE_ENV = "STAGE2CD_OWNER_SESSION_COOKIE";
export const STAGE2CD_BASE_URL_ENV = "STAGE2CD_BASE_URL";
export const STAGE2CD_RUNNER_BRANDS = ["emoro", "emporo"] as const;
export const BRAND_SESSION_WINDOW_MS = 14 * 60 * 1000;

const SECRET_ARGV = ["--cookie", "--session-cookie", "--owner-cookie", "--authorization", "--cron-secret"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RECEIPT_BRAND_FIELDS = [
  "business",
  "jobId",
  "invoiceNumber",
  "orgId",
  "sessionId",
  "approvalId",
  "outboxId",
  "scheduledSendAt",
  "sessionDeadline",
  "providerMessageId",
  "undoWindowMs",
  "baselineEvidence",
] as const;

export type RunnerBrand = (typeof STAGE2CD_RUNNER_BRANDS)[number];

export type RunnerHttpResponse = {
  status: number;
  body: Record<string, unknown>;
};

export type RunnerDeps = {
  fetchJson: (input: {
    method: "POST";
    path: string;
    body?: Record<string, unknown>;
    cookie: string;
  }) => Promise<RunnerHttpResponse>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
};

export type RunnerBrandPlan = {
  business: RunnerBrand;
  jobId: string;
  invoiceNumber: string;
  orgId: string;
  sessionId: string;
};

export type RunnerReceipt = {
  ok: boolean;
  reason: string;
  brands: Array<Record<string, unknown>>;
  backupCloseOnly: boolean;
  backupCloseOnlyVerified: boolean;
  sessionClosed: boolean;
  note: string;
};

export function argvContainsSecret(argv: readonly string[]): boolean {
  return argv.some((arg) => SECRET_ARGV.includes(arg) || arg.startsWith("--cookie=") || arg.startsWith("--session-cookie="));
}

export function readOwnerCookieFromEnv(env: Record<string, string | undefined>): { ok: true; cookie: string } | { ok: false; reason: string } {
  const cookie = (env[STAGE2CD_OWNER_SESSION_COOKIE_ENV] ?? "").trim();
  if (!cookie) return { ok: false, reason: "owner_cookie_env_required" };
  return { ok: true, cookie };
}

export function isUuid(value: string): boolean {
  return UUID_RE.test(value.trim());
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function flag(value: unknown): boolean {
  return value === true;
}

function requireMatch(body: Record<string, unknown>, expected: RunnerBrandPlan, fields: Array<keyof RunnerBrandPlan>): { ok: true } | { ok: false; reason: string } {
  for (const field of fields) {
    const actual = text(body[field]);
    if (!actual) return { ok: false, reason: `${field}_missing` };
    if (actual !== expected[field]) return { ok: false, reason: `${field}_mismatch` };
  }
  return { ok: true };
}

export function extractApproveFields(body: Record<string, unknown>, expected: RunnerBrandPlan): {
  ok: true;
  approvalId: string;
  expiresAt: string;
} | { ok: false; reason: string } {
  const identity = requireMatch(body, expected, ["orgId", "business", "jobId", "invoiceNumber"]);
  if (!identity.ok) return identity;
  const approvalId = text(body.approvalId);
  const expiresAt = text(body.expiresAt);
  if (!isUuid(approvalId)) return { ok: false, reason: "approval_id_invalid" };
  if (!expiresAt || !Number.isFinite(Date.parse(expiresAt))) return { ok: false, reason: "approval_expires_missing" };
  return { ok: true, approvalId, expiresAt };
}

export function extractEnqueueFields(body: Record<string, unknown>, expected: RunnerBrandPlan & { approvalId: string }): {
  ok: true;
  outboxId: string;
  scheduledSendAt: string;
} | { ok: false; reason: string } {
  const identity = requireMatch(body, expected, ["orgId", "business", "jobId", "invoiceNumber"]);
  if (!identity.ok) return identity;
  const row = body.row && typeof body.row === "object" ? body.row as Record<string, unknown> : null;
  if (!row) return { ok: false, reason: "outbox_row_missing" };
  const outboxId = text(row.id) || text(body.outboxId);
  const scheduledSendAt = text(row.scheduledSendAt);
  if (!isUuid(outboxId)) return { ok: false, reason: "outbox_id_invalid" };
  if (text(body.outboxId) && text(body.outboxId) !== outboxId) return { ok: false, reason: "outbox_id_mismatch" };
  if (!scheduledSendAt || !Number.isFinite(Date.parse(scheduledSendAt))) return { ok: false, reason: "scheduled_send_at_missing" };
  if (text(row.business) !== expected.business) return { ok: false, reason: "brand_mismatch" };
  if (text(row.jobId) !== expected.jobId) return { ok: false, reason: "job_mismatch" };
  if (text(row.orgId) && text(row.orgId) !== expected.orgId) return { ok: false, reason: "org_mismatch" };
  const payload = row.payload && typeof row.payload === "object" ? row.payload as Record<string, unknown> : {};
  if (text(payload.approvalId) !== expected.approvalId) return { ok: false, reason: "approval_mismatch" };
  if (text(payload.invoiceNumber) !== expected.invoiceNumber) return { ok: false, reason: "invoice_mismatch" };
  return { ok: true, outboxId, scheduledSendAt };
}

export function isAcceptedUnverified409(response: RunnerHttpResponse, expected: RunnerBrandPlan & { outboxId: string }): boolean {
  if (response.status !== 409) return false;
  const body = response.body;
  if (text(body.reason) !== "accepted_but_unverified") return false;
  if (text(body.status) !== "unknown") return false;
  if (text(body.deliveryState) !== "accepted_unverified") return false;
  if (!text(body.providerMessageId)) return false;
  if (flag(body.alertRequired) || flag(body.backupCloseOnlyRequired) || flag(body.fatalLockbackFailed)) return false;
  if (text(body.orgId) !== expected.orgId) return false;
  if (text(body.business) !== expected.business) return false;
  if (text(body.jobId) !== expected.jobId) return false;
  if (text(body.invoiceNumber) !== expected.invoiceNumber) return false;
  if (text(body.outboxId) !== expected.outboxId) return false;
  const row = body.row && typeof body.row === "object" ? body.row as Record<string, unknown> : null;
  if (!row || text(row.id) !== expected.outboxId || text(row.business) !== expected.business) return false;
  return true;
}

export function remainingSafetyDeadlineMs(expiresAt: string, sessionDeadline: string): number {
  const expiry = Date.parse(expiresAt);
  const session = Date.parse(sessionDeadline);
  if (!Number.isFinite(expiry) || !Number.isFinite(session)) return 0;
  return Math.min(expiry, session) - REMAINING_WINDOW_SAFETY_MS;
}

export function brandSessionDeadline(nowMs: number): string {
  const windowMs = Math.min(BRAND_SESSION_WINDOW_MS, SESSION_DEADLINE_CEILING_MS);
  return new Date(nowMs + windowMs).toISOString();
}

export function sendPayload(plan: RunnerBrandPlan, approvalId: string, outboxId: string): Record<string, unknown> {
  return {
    mode: "send",
    jobId: plan.jobId,
    invoiceNumber: plan.invoiceNumber,
    orgId: plan.orgId,
    business: plan.business,
    approvalId,
    outboxId,
    sessionId: plan.sessionId,
  };
}

export function backupCloseOnlyVerified(response: RunnerHttpResponse): boolean {
  if (response.status !== 200 || response.body.ok !== true) return false;
  if (Number(response.body.locked) < 2 || response.body.fatalLockbackFailed === true) return false;
  if (response.body.sessionTerminal !== true) return false;
  const gates = Array.isArray(response.body.gates) ? response.body.gates as Array<Record<string, unknown>> : [];
  if (gates.length !== 2) return false;
  const brands = gates.map((row) => text(row.business));
  if (brands.length !== 2 || brands.filter((brand) => brand === "emoro").length !== 1 || brands.filter((brand) => brand === "emporo").length !== 1) {
    return false;
  }
  return gates.every((row) => row.sendEnabled === false && row.revoked === true);
}

function readDbNowMs(body: Record<string, unknown>): number | null {
  const raw = text(body.dbNow);
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function watchdogHealthy(response: RunnerHttpResponse): boolean {
  return response.status === 200
    && response.body.ok === true
    && !flag(response.body.alertRequired)
    && !flag(response.body.backupCloseOnlyRequired)
    && !flag(response.body.fatalLockbackFailed);
}

function terminalSentConfirmed(body: Record<string, unknown>): boolean {
  const status = text(body.status) || text((body.row as Record<string, unknown> | undefined)?.status);
  return text(body.deliveryState) === "sent_confirmed" && status === "sent";
}

export function sanitizeBrandReceipt(input: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const field of RECEIPT_BRAND_FIELDS) {
    if (input[field] !== undefined) clean[field] = input[field];
  }
  return clean;
}

export function sanitizeRunnerReceipt(receipt: RunnerReceipt): RunnerReceipt {
  return {
    ok: receipt.ok,
    reason: receipt.reason,
    brands: receipt.brands.map((brand) => sanitizeBrandReceipt(brand)),
    backupCloseOnly: receipt.backupCloseOnly,
    backupCloseOnlyVerified: receipt.backupCloseOnlyVerified,
    sessionClosed: receipt.sessionClosed,
    note: "UNAPPROVED — offline ready only",
  };
}

async function backupCloseOnly(deps: RunnerDeps, cookie: string, sessionId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const response = await deps.fetchJson({
      method: "POST",
      path: `/internal/api/platform/invoice-gmail/watchdog?backupCloseOnly=true&sessionId=${encodeURIComponent(sessionId)}`,
      cookie,
    });
    if (!backupCloseOnlyVerified(response)) {
      deps.log(JSON.stringify({
        ok: false,
        reason: "backup_close_only_failed",
        status: response.status,
        locked: response.body.locked ?? null,
        fatalLockbackFailed: response.body.fatalLockbackFailed ?? null,
      }));
      return { ok: false, reason: "backup_close_only_failed" };
    }
    return { ok: true };
  } catch (error) {
    deps.log(JSON.stringify({
      ok: false,
      reason: "backup_close_only_failed",
      error: error instanceof Error ? error.message : "fetch_failed",
    }));
    return { ok: false, reason: "backup_close_only_failed" };
  }
}

export async function runDeterministicStage2cdSession(input: {
  deps: RunnerDeps;
  env: Record<string, string | undefined>;
  argv: readonly string[];
  brands: RunnerBrandPlan[];
}): Promise<RunnerReceipt> {
  const empty = (reason: string, extra: Partial<RunnerReceipt> = {}): RunnerReceipt => sanitizeRunnerReceipt({
    ok: false,
    reason,
    brands: extra.brands ?? [],
    backupCloseOnly: extra.backupCloseOnly ?? false,
    backupCloseOnlyVerified: extra.backupCloseOnlyVerified ?? false,
    sessionClosed: extra.sessionClosed ?? false,
    note: "UNAPPROVED — offline ready only",
  });
  if (argvContainsSecret(input.argv)) return empty("argv_secret_rejected");
  const browserSession = input.env.STAGE2CD_BROWSER_SESSION === "1";
  const cookieRead = browserSession ? { ok: true as const, cookie: "" } : readOwnerCookieFromEnv(input.env);
  if (!cookieRead.ok) return empty(cookieRead.reason);
  const cookie = cookieRead.cookie;
  const runtimeDeploymentId = readRuntimeDeploymentId(input.env);
  if (!runtimeDeploymentId) return empty("deployment_id_required");
  const receipts: Array<Record<string, unknown>> = [];
  const sessionId = input.brands[0]?.sessionId ?? "";
  if (!isUuid(sessionId) || input.brands.some((brand) => brand.sessionId !== sessionId || !isUuid(brand.sessionId))) {
    return empty("session_id_invalid");
  }
  const brandNames = input.brands.map((brand) => brand.business);
  if (new Set(brandNames).size !== brandNames.length) return empty("brand_duplicate");
  if (input.brands.length === 0 || input.brands.length > 2) return empty("brand_count_invalid");
  if (input.brands.length === 1 && input.brands[0]?.business !== "emporo") return empty("emporo_only_brand_required");
  if (input.brands.length === 2 && !(brandNames.includes("emoro") && brandNames.includes("emporo"))) return empty("brand_mismatch");

  const fail = async (reason: string, extra: Record<string, unknown> = {}): Promise<RunnerReceipt> => {
    const closed = await backupCloseOnly(input.deps, cookie, sessionId);
    return empty(closed.ok ? reason : "backup_close_only_failed", {
      brands: [...receipts, sanitizeBrandReceipt(extra)],
      backupCloseOnly: true,
      backupCloseOnlyVerified: closed.ok,
      sessionClosed: closed.ok,
    });
  };

  try {
    const authorized = await input.deps.fetchJson({
      method: "POST",
      path: "/internal/api/platform/stage2cd",
      cookie,
      body: { mode: "session_plan", sessionId },
    });
    const authorizedBrands = Array.isArray(authorized.body.brands) ? authorized.body.brands as RunnerBrandPlan[] : [];
    const { planMatchesAuthorizedSet } = await import("@/lib/platform/gmail-production/emporo-only");
    if (authorized.status !== 200 || authorized.body.ok !== true || !planMatchesAuthorizedSet(input.brands, authorizedBrands)) {
      return fail(text(authorized.body.reason) || "session_plan_mismatch");
    }
    for (const plan of input.brands) {
      if (plan.business !== "emoro" && plan.business !== "emporo") {
        return fail("brand_mismatch", { business: plan.business });
      }
      const clockTick = await input.deps.fetchJson({
        method: "POST",
        path: `/internal/api/platform/invoice-gmail/watchdog?clockOnly=true&sessionId=${encodeURIComponent(sessionId)}`,
        cookie,
      });
      if (!watchdogHealthy(clockTick)) {
        return fail(text(clockTick.body.reason) || "db_clock_unavailable", { business: plan.business });
      }
      if (text(clockTick.body.deploymentId) !== runtimeDeploymentId || text(clockTick.body.runtimeDeploymentId) !== runtimeDeploymentId) {
        return fail("deployment_id_mismatch", { business: plan.business });
      }
      const dbNow = readDbNowMs(clockTick.body);
      if (dbNow == null) return fail("db_clock_unavailable", { business: plan.business });
      const sessionDeadline = brandSessionDeadline(dbNow);
      const gate = await input.deps.fetchJson({
        method: "POST",
        path: "/internal/api/platform/invoice-gmail",
        cookie,
        body: {
          mode: "gate",
          orgId: plan.orgId,
          business: plan.business,
          jobId: plan.jobId,
          invoiceNumber: plan.invoiceNumber,
          sessionId: plan.sessionId,
          sendEnabled: true,
          sessionDeadline,
        },
      });
      if (gate.status !== 200 || gate.body.ok !== true) {
        return fail(text(gate.body.reason) || "gate_open_failed", { business: plan.business });
      }
      const gateIdentity = requireMatch(gate.body, plan, ["orgId", "business", "jobId", "invoiceNumber", "sessionId"]);
      if (!gateIdentity.ok) return fail(gateIdentity.reason, { business: plan.business });
      const openedDeadline = text(gate.body.sessionDeadline);
      if (!openedDeadline || !Number.isFinite(Date.parse(openedDeadline))) {
        return fail("session_deadline_missing", { business: plan.business });
      }

      const approved = await input.deps.fetchJson({
        method: "POST",
        path: "/internal/api/platform/invoice-gmail",
        cookie,
        body: {
          mode: "approve",
          jobId: plan.jobId,
          invoiceNumber: plan.invoiceNumber,
          orgId: plan.orgId,
          business: plan.business,
          sessionId: plan.sessionId,
        },
      });
      if (approved.status !== 200 || approved.body.ok !== true) {
        return fail(text(approved.body.reason) || "approve_failed", { business: plan.business });
      }
      const approveFields = extractApproveFields(approved.body, plan);
      if (!approveFields.ok) return fail(approveFields.reason, { business: plan.business });

      const enqueued = await input.deps.fetchJson({
        method: "POST",
        path: "/internal/api/platform/invoice-gmail",
        cookie,
        body: {
          mode: "enqueue",
          jobId: plan.jobId,
          invoiceNumber: plan.invoiceNumber,
          orgId: plan.orgId,
          business: plan.business,
          approvalId: approveFields.approvalId,
          sessionId: plan.sessionId,
        },
      });
      if (enqueued.status !== 200 || enqueued.body.ok !== true) {
        return fail(text(enqueued.body.reason) || "enqueue_failed", { business: plan.business });
      }
      const enqueueFields = extractEnqueueFields(enqueued.body, { ...plan, approvalId: approveFields.approvalId });
      if (!enqueueFields.ok) return fail(enqueueFields.reason, { business: plan.business });

      const scheduled = Date.parse(enqueueFields.scheduledSendAt);
      const safetyDeadline = remainingSafetyDeadlineMs(approveFields.expiresAt, openedDeadline);
      if (!Number.isFinite(scheduled) || safetyDeadline <= scheduled) {
        return fail("sending_window_insufficient", {
          business: plan.business,
          scheduledSendAt: enqueueFields.scheduledSendAt,
          sessionDeadline: openedDeadline,
        });
      }

      let observedDbNow = readDbNowMs(enqueued.body) ?? dbNow;
      while (observedDbNow < scheduled || input.deps.now() < scheduled) {
        if (remainingSafetyDeadlineMs(approveFields.expiresAt, openedDeadline) - Math.max(observedDbNow, input.deps.now()) < 0) {
          return fail("sending_window_insufficient", { business: plan.business });
        }
        const tick = await input.deps.fetchJson({
          method: "POST",
          path: `/internal/api/platform/invoice-gmail/watchdog?clockOnly=true&sessionId=${encodeURIComponent(sessionId)}`,
          cookie,
        });
        if (!watchdogHealthy(tick)) {
          return fail(text(tick.body.reason) || "queued_watchdog_failed", { business: plan.business });
        }
        const tickDbNow = readDbNowMs(tick.body);
        if (tickDbNow == null) return fail("db_clock_unavailable", { business: plan.business });
        observedDbNow = tickDbNow;
        const wait = Math.min(15_000, Math.max(250, scheduled - Math.min(observedDbNow, input.deps.now())));
        const before = input.deps.now();
        await input.deps.sleep(wait);
        if (input.deps.now() <= before) {
          return fail("clock_did_not_advance", { business: plan.business });
        }
      }

      const payload = sendPayload(plan, approveFields.approvalId, enqueueFields.outboxId);
      if (Math.max(observedDbNow, input.deps.now()) > remainingSafetyDeadlineMs(approveFields.expiresAt, openedDeadline)) {
        return fail("sending_window_insufficient", { business: plan.business });
      }

      const sent = await input.deps.fetchJson({
        method: "POST",
        path: "/internal/api/platform/invoice-gmail",
        cookie,
        body: payload,
      });

      let providerMessageId = text(sent.body.providerMessageId);
      let baselineEvidence: unknown = sent.body.baselineEvidence;
      if (sent.status === 200 && sent.body.ok === true && terminalSentConfirmed(sent.body)) {
        const sendIdentity = requireMatch(sent.body, plan, ["orgId", "business", "jobId", "invoiceNumber", "sessionId"]);
        if (!sendIdentity.ok) return fail(sendIdentity.reason, { business: plan.business });
        if (text(sent.body.outboxId) !== enqueueFields.outboxId) {
          return fail("outbox_id_mismatch", { business: plan.business });
        }
        if (text(sent.body.approvalId) && text(sent.body.approvalId) !== approveFields.approvalId) {
          return fail("approval_mismatch", { business: plan.business });
        }
        providerMessageId = providerMessageId || text((sent.body.row as Record<string, unknown> | undefined)?.providerMessageId);
        if (!providerMessageId) return fail("provider_message_id_missing", { business: plan.business });
        if (flag(sent.body.alertRequired) || flag(sent.body.backupCloseOnlyRequired) || flag(sent.body.fatalLockbackFailed)) {
          return fail("send_fatal_flag", { business: plan.business });
        }
      } else if (isAcceptedUnverified409(sent, { ...plan, outboxId: enqueueFields.outboxId })) {
        const sendProviderId = text(sent.body.providerMessageId);
        const reconciled = await input.deps.fetchJson({
          method: "POST",
          path: "/internal/api/platform/invoice-gmail",
          cookie,
          body: {
            mode: "reconcile",
            jobId: plan.jobId,
            invoiceNumber: plan.invoiceNumber,
            orgId: plan.orgId,
            business: plan.business,
            outboxId: enqueueFields.outboxId,
            sessionId: plan.sessionId,
          },
        });
        if (reconciled.status !== 200 || reconciled.body.ok !== true || !terminalSentConfirmed(reconciled.body)) {
          return fail(text(reconciled.body.reason) || "reconcile_unconfirmed", { business: plan.business });
        }
        const reconcileIdentity = requireMatch(reconciled.body, plan, ["orgId", "business", "jobId", "invoiceNumber", "sessionId"]);
        if (!reconcileIdentity.ok) return fail(reconcileIdentity.reason, { business: plan.business });
        if (text(reconciled.body.outboxId) !== enqueueFields.outboxId) {
          return fail("outbox_id_mismatch", { business: plan.business });
        }
        const reconcileProviderId = text(reconciled.body.providerMessageId);
        if (!sendProviderId || !reconcileProviderId) return fail("provider_message_id_missing", { business: plan.business });
        if (reconcileProviderId !== sendProviderId) {
          return fail("provider_message_id_mismatch", { business: plan.business });
        }
        providerMessageId = reconcileProviderId;
        if (reconciled.body.baselineEvidence !== undefined) baselineEvidence = reconciled.body.baselineEvidence;
      } else {
        return fail(text(sent.body.reason) || "send_failed", { business: plan.business });
      }

      const confirmedTick = await input.deps.fetchJson({
        method: "POST",
        path: `/internal/api/platform/invoice-gmail/watchdog?clockOnly=true&sessionId=${encodeURIComponent(sessionId)}`,
        cookie,
      });
      if (text(confirmedTick.body.runtimeDeploymentId) !== runtimeDeploymentId || text(confirmedTick.body.deploymentId) !== runtimeDeploymentId) {
        return fail("deployment_id_mismatch", { business: plan.business });
      }
      const healthTick = await input.deps.fetchJson({
        method: "POST",
        path: "/internal/api/platform/invoice-gmail/watchdog",
        cookie,
      });
      if (!watchdogHealthy(healthTick)) {
        return fail(text(healthTick.body.reason) || "sent_confirmed_watchdog_failed", { business: plan.business });
      }
      if (!providerMessageId) {
        return fail("sent_terminal_unconfirmed", { business: plan.business });
      }
      if (flag(sent.body.fatalLockbackFailed)) {
        return fail("send_fatal_flag", { business: plan.business });
      }

      const closed = await input.deps.fetchJson({
        method: "POST",
        path: "/internal/api/platform/invoice-gmail",
        cookie,
        body: {
          mode: "gate",
          orgId: plan.orgId,
          business: plan.business,
          jobId: plan.jobId,
          invoiceNumber: plan.invoiceNumber,
          sessionId: plan.sessionId,
          enabled: false,
        },
      });
      if (closed.status !== 200 || closed.body.ok !== true) {
        return fail(text(closed.body.reason) || "gate_close_failed", { business: plan.business });
      }

      receipts.push(sanitizeBrandReceipt({
        business: plan.business,
        jobId: plan.jobId,
        invoiceNumber: plan.invoiceNumber,
        orgId: plan.orgId,
        sessionId: plan.sessionId,
        approvalId: approveFields.approvalId,
        outboxId: enqueueFields.outboxId,
        scheduledSendAt: enqueueFields.scheduledSendAt,
        sessionDeadline: openedDeadline,
        providerMessageId,
        undoWindowMs: UNDO_SEND_WINDOW_MS,
        baselineEvidence,
      }));
    }

    const last = input.brands[input.brands.length - 1]!;
    const sessionClose = await input.deps.fetchJson({
      method: "POST",
      path: "/internal/api/platform/invoice-gmail",
      cookie,
      body: {
        mode: "session_close",
        sessionId,
        orgId: last.orgId,
        business: last.business,
        jobId: last.jobId,
        invoiceNumber: last.invoiceNumber,
      },
    });
    if (sessionClose.status !== 200 || sessionClose.body.ok !== true || text(sessionClose.body.status) !== "closed") {
      return fail(text(sessionClose.body.reason) || "session_close_failed");
    }
    const confirm = await input.deps.fetchJson({
      method: "POST",
      path: `/internal/api/platform/invoice-gmail/watchdog?backupCloseOnly=true&sessionId=${encodeURIComponent(sessionId)}`,
      cookie,
    });
    if (!backupCloseOnlyVerified(confirm)) {
      return fail("terminal_state_unconfirmed");
    }
    const confirmOutboxes = Array.isArray(confirm.body.outboxes) ? confirm.body.outboxes as Array<Record<string, unknown>> : [];
    if (confirmOutboxes.length !== authorizedBrands.length || receipts.length !== authorizedBrands.length) {
      return fail("terminal_state_unconfirmed");
    }
    for (const brand of authorizedBrands) {
      const receipt = receipts.find((row) => text(row.business) === brand.business);
      const match = confirmOutboxes.find((row) => text(row.business) === brand.business);
      if (!receipt || !match || text(match.status) !== "sent" || !text(match.providerMessageId) || text(match.providerMessageId) !== text(receipt.providerMessageId)) {
        return fail("terminal_state_unconfirmed");
      }
    }

    return sanitizeRunnerReceipt({
      ok: true,
      reason: "",
      brands: receipts,
      backupCloseOnly: false,
      backupCloseOnlyVerified: false,
      sessionClosed: true,
      note: "UNAPPROVED — offline ready only",
    });
  } catch (error) {
    return fail(error instanceof Error && error.message === "fetch_timeout" ? "fetch_timeout" : "network_error");
  }
}
