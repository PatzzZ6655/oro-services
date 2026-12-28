/**
 * Deterministic Stage 2C+D execution runner.
 * Owner cookie is read only from env. Secrets are never logged.
 * Zero manual UUID transcription: IDs come from JSON responses.
 */
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { REMAINING_WINDOW_SAFETY_MS } from "@/lib/platform/gmail-production/send-window";

export const STAGE2CD_OWNER_SESSION_COOKIE_ENV = "STAGE2CD_OWNER_SESSION_COOKIE";
export const STAGE2CD_BASE_URL_ENV = "STAGE2CD_BASE_URL";
export const STAGE2CD_RUNNER_BRANDS = ["emoro", "emporo"] as const;

const SECRET_ARGV = ["--cookie", "--session-cookie", "--owner-cookie", "--authorization", "--cron-secret"];
const SECRET_LEAK = /postgres(?:ql)?:\/\/|password|secret|refresh_token|client_secret|Bearer\s+[A-Za-z0-9._-]+|oro_session=/i;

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
  sessionDeadline: string;
};

export type RunnerReceipt = {
  ok: boolean;
  reason: string;
  brands: Array<Record<string, unknown>>;
  backupCloseOnly: boolean;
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

export function receiptContainsSecrets(receipt: unknown): boolean {
  return SECRET_LEAK.test(JSON.stringify(receipt));
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function flag(value: unknown): boolean {
  return value === true;
}

export function extractApproveFields(body: Record<string, unknown>, expected: RunnerBrandPlan): {
  ok: true;
  approvalId: string;
  expiresAt: string;
} | { ok: false; reason: string } {
  const approvalId = text(body.approvalId);
  const expiresAt = text(body.expiresAt);
  if (!approvalId) return { ok: false, reason: "approval_id_missing" };
  if (!expiresAt || !Number.isFinite(Date.parse(expiresAt))) return { ok: false, reason: "approval_expires_missing" };
  if (text(body.business) && text(body.business) !== expected.business) return { ok: false, reason: "brand_mismatch" };
  if (text(body.invoiceNumber) && text(body.invoiceNumber) !== expected.invoiceNumber) return { ok: false, reason: "invoice_mismatch" };
  if (text(body.jobId) && text(body.jobId) !== expected.jobId) return { ok: false, reason: "job_mismatch" };
  if (text(body.orgId) && text(body.orgId) !== expected.orgId) return { ok: false, reason: "org_mismatch" };
  return { ok: true, approvalId, expiresAt };
}

export function extractEnqueueFields(body: Record<string, unknown>, expected: RunnerBrandPlan & { approvalId: string }): {
  ok: true;
  outboxId: string;
  scheduledSendAt: string;
} | { ok: false; reason: string } {
  const row = body.row && typeof body.row === "object" ? body.row as Record<string, unknown> : null;
  const outboxId = text(row?.id) || text(body.outboxId);
  const scheduledSendAt = text(row?.scheduledSendAt) || text(body.scheduledSendAt);
  if (!outboxId) return { ok: false, reason: "outbox_id_missing" };
  if (!scheduledSendAt || !Number.isFinite(Date.parse(scheduledSendAt))) return { ok: false, reason: "scheduled_send_at_missing" };
  if (text(row?.business) && text(row?.business) !== expected.business) return { ok: false, reason: "brand_mismatch" };
  const payload = row?.payload && typeof row.payload === "object" ? row.payload as Record<string, unknown> : {};
  if (text(payload.approvalId) && text(payload.approvalId) !== expected.approvalId) return { ok: false, reason: "approval_mismatch" };
  if (text(payload.invoiceNumber) && text(payload.invoiceNumber) !== expected.invoiceNumber) return { ok: false, reason: "invoice_mismatch" };
  return { ok: true, outboxId, scheduledSendAt };
}

export function isAcceptedUnverified409(response: RunnerHttpResponse, expected: { outboxId: string; business: string }): boolean {
  if (response.status !== 409) return false;
  const body = response.body;
  if (text(body.reason) !== "accepted_but_unverified") return false;
  if (text(body.status) !== "unknown") return false;
  if (text(body.deliveryState) !== "accepted_unverified") return false;
  if (!text(body.providerMessageId)) return false;
  if (flag(body.alertRequired) || flag(body.backupCloseOnlyRequired) || flag(body.fatalLockbackFailed)) return false;
  const row = body.row && typeof body.row === "object" ? body.row as Record<string, unknown> : null;
  if (row && text(row.id) && text(row.id) !== expected.outboxId) return false;
  if (row && text(row.business) && text(row.business) !== expected.business) return false;
  if (text(body.business) && text(body.business) !== expected.business) return false;
  return true;
}

export function remainingSafetyDeadlineMs(expiresAt: string, sessionDeadline: string): number {
  const expiry = Date.parse(expiresAt);
  const session = Date.parse(sessionDeadline);
  if (!Number.isFinite(expiry) || !Number.isFinite(session)) return 0;
  return Math.min(expiry, session) - REMAINING_WINDOW_SAFETY_MS;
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

async function backupCloseOnly(deps: RunnerDeps, cookie: string): Promise<void> {
  await deps.fetchJson({
    method: "POST",
    path: "/internal/api/platform/invoice-gmail/watchdog?backupCloseOnly=true",
    cookie,
  });
}

function sanitizeBrandReceipt(input: Record<string, unknown>): Record<string, unknown> {
  const clone = { ...input };
  delete clone.cookie;
  delete clone.authorization;
  return clone;
}

export async function runDeterministicStage2cdSession(input: {
  deps: RunnerDeps;
  env: Record<string, string | undefined>;
  argv: readonly string[];
  brands: RunnerBrandPlan[];
}): Promise<RunnerReceipt> {
  if (argvContainsSecret(input.argv)) {
    return { ok: false, reason: "argv_secret_rejected", brands: [], backupCloseOnly: false, note: "UNAPPROVED — offline ready only" };
  }
  const cookieRead = readOwnerCookieFromEnv(input.env);
  if (!cookieRead.ok) {
    return { ok: false, reason: cookieRead.reason, brands: [], backupCloseOnly: false, note: "UNAPPROVED — offline ready only" };
  }
  const cookie = cookieRead.cookie;
  const receipts: Array<Record<string, unknown>> = [];

  const fail = async (reason: string, extra: Record<string, unknown> = {}): Promise<RunnerReceipt> => {
    await backupCloseOnly(input.deps, cookie);
    const receipt: RunnerReceipt = {
      ok: false,
      reason,
      brands: [...receipts, sanitizeBrandReceipt(extra)],
      backupCloseOnly: true,
      note: "UNAPPROVED — offline ready only",
    };
    if (receiptContainsSecrets(receipt)) {
      return { ok: false, reason: "receipt_secret_leak", brands: [], backupCloseOnly: true, note: "UNAPPROVED — offline ready only" };
    }
    return receipt;
  };

  for (const plan of input.brands) {
    if (plan.business !== "emoro" && plan.business !== "emporo") {
      return fail("brand_mismatch", { business: plan.business });
    }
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
        sessionDeadline: plan.sessionDeadline,
      },
    });
    if (gate.status !== 200 || gate.body.ok !== true) {
      return fail(text(gate.body.reason) || "gate_open_failed", { business: plan.business, gate: gate.body });
    }
    const sessionDeadline = text(gate.body.sessionDeadline) || plan.sessionDeadline;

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
    const safetyDeadline = remainingSafetyDeadlineMs(approveFields.expiresAt, sessionDeadline);
    if (!Number.isFinite(scheduled) || safetyDeadline <= scheduled) {
      return fail("sending_window_insufficient", {
        business: plan.business,
        scheduledSendAt: enqueueFields.scheduledSendAt,
        sessionDeadline,
        expiresAt: approveFields.expiresAt,
      });
    }

    while (input.deps.now() < scheduled) {
      if (remainingSafetyDeadlineMs(approveFields.expiresAt, sessionDeadline) - input.deps.now() < 0) {
        return fail("sending_window_insufficient", { business: plan.business });
      }
      const tick = await input.deps.fetchJson({
        method: "POST",
        path: "/internal/api/platform/invoice-gmail/watchdog",
        cookie,
      });
      if (tick.status !== 200 || tick.body.ok !== true || flag(tick.body.alertRequired) || flag(tick.body.backupCloseOnlyRequired) || flag(tick.body.fatalLockbackFailed)) {
        return fail(text(tick.body.reason) || "queued_watchdog_failed", { business: plan.business });
      }
      const wait = Math.min(15_000, Math.max(250, scheduled - input.deps.now()));
      await input.deps.sleep(wait);
    }

    const payload = sendPayload(plan, approveFields.approvalId, enqueueFields.outboxId);
    if (payload.mode !== "send" || payload.approvalId !== approveFields.approvalId || payload.outboxId !== enqueueFields.outboxId) {
      return fail("send_payload_invalid", { business: plan.business });
    }
    if (input.deps.now() > remainingSafetyDeadlineMs(approveFields.expiresAt, sessionDeadline)) {
      return fail("sending_window_insufficient", { business: plan.business });
    }

    const sent = await input.deps.fetchJson({
      method: "POST",
      path: "/internal/api/platform/invoice-gmail",
      cookie,
      body: payload,
    });

    let providerMessageId = text(sent.body.providerMessageId);
    if (sent.status === 200 && sent.body.ok === true && text(sent.body.deliveryState) === "sent_confirmed") {
      providerMessageId = providerMessageId || text((sent.body.row as Record<string, unknown> | undefined)?.providerMessageId);
    } else if (isAcceptedUnverified409(sent, { outboxId: enqueueFields.outboxId, business: plan.business })) {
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
      if (reconciled.status !== 200 || reconciled.body.ok !== true || text(reconciled.body.deliveryState) !== "sent_confirmed") {
        return fail(text(reconciled.body.reason) || "reconcile_unconfirmed", { business: plan.business });
      }
      providerMessageId = text(reconciled.body.providerMessageId) || providerMessageId;
      if (!providerMessageId) return fail("provider_message_id_missing", { business: plan.business });
      const confirmedTick = await input.deps.fetchJson({
        method: "POST",
        path: "/internal/api/platform/invoice-gmail/watchdog",
        cookie,
      });
      if (confirmedTick.status !== 200 || confirmedTick.body.ok !== true || flag(confirmedTick.body.alertRequired)) {
        return fail(text(confirmedTick.body.reason) || "sent_confirmed_watchdog_failed", { business: plan.business });
      }
    } else {
      return fail(text(sent.body.reason) || "send_failed", {
        business: plan.business,
        status: sent.status,
        deliveryState: text(sent.body.deliveryState),
      });
    }

    const closed = await input.deps.fetchJson({
      method: "POST",
      path: "/internal/api/platform/invoice-gmail",
      cookie,
      body: {
        mode: "gate",
        orgId: plan.orgId,
        business: plan.business,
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
      sessionDeadline,
      providerMessageId,
      undoWindowMs: UNDO_SEND_WINDOW_MS,
    }));
  }

  const receipt: RunnerReceipt = {
    ok: true,
    reason: "",
    brands: receipts,
    backupCloseOnly: false,
    note: "UNAPPROVED — offline ready only",
  };
  if (receiptContainsSecrets(receipt)) {
    return { ok: false, reason: "receipt_secret_leak", brands: [], backupCloseOnly: false, note: "UNAPPROVED — offline ready only" };
  }
  return receipt;
}
