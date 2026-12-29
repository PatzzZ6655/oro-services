import { drawingsJson, requireDrawingUser } from "@/lib/draw/http";
import { invoiceGmailProductionSendEnabled } from "@/lib/platform/gmail-production/flags";
import { staffRole } from "@/lib/auth/session";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { readGmailRouteTestHooks } from "@/lib/platform/gmail-production/route-test-hooks";
import {
  authorizeOwnerSend,
  bindOwnerDeployment,
  claimOwnerRunnerStart,
  readOwnerPreflight,
  seedOwnerSession,
} from "@/lib/platform/gmail-production/owner-flow";

export const maxDuration = 60;

function ownerOrReject(email: string): Response | null {
  if (staffRole(email) !== "owner") return drawingsJson({ ok: false, message: "This request is not authorized." }, 403);
  return null;
}

function sameOriginRequired(request: Request): Response | null {
  const origin = request.headers.get("origin");
  if (!origin) return drawingsJson({ ok: false, reason: "origin_required" }, 403);
  return null;
}

export async function GET(request: Request): Promise<Response> {
  const user = await requireDrawingUser(request);
  if (user instanceof Response) return user;
  const denied = ownerOrReject(user.email);
  if (denied) return denied;
  const hooks = readGmailRouteTestHooks();
  const opened = hooks?.query ? { query: hooks.query } : await openBillingQuery();
  const preflight = await readOwnerPreflight({
    query: opened?.query ?? null,
    ownerEmail: user.email,
  });
  return drawingsJson(preflight);
}

export async function POST(request: Request): Promise<Response> {
  const originDenied = sameOriginRequired(request);
  if (originDenied) return originDenied;
  const user = await requireDrawingUser(request);
  if (user instanceof Response) return user;
  const denied = ownerOrReject(user.email);
  if (denied) return denied;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const mode = typeof body?.mode === "string" ? body.mode : "";
  const hooks = readGmailRouteTestHooks();
  const opened = hooks?.query ? { query: hooks.query } : await openBillingQuery();
  if (!opened) return drawingsJson({ ok: false, reason: "database_unavailable" }, 503);
  const manifestRaw = typeof body?.approvalManifest === "string" ? body.approvalManifest : "";
  const approvalSha256 = typeof body?.approvalSha256 === "string" ? body.approvalSha256 : "";
  const sessionId = typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
  if (mode === "seed_session") {
    const seeded = await seedOwnerSession({ query: opened.query, actor: user.email, manifestRaw, approvalSha256 });
    return drawingsJson(seeded, seeded.ok ? 200 : seeded.reason === "disabled" ? 403 : 409);
  }
  if (mode === "bind_deployment") {
    if (!sessionId) return drawingsJson({ ok: false, reason: "session_id_required" }, 400);
    const bound = await bindOwnerDeployment({
      query: opened.query,
      actor: user.email,
      request,
      templateRaw: manifestRaw,
      approvalSha256,
      sessionId,
    });
    return drawingsJson(bound, bound.ok ? 200 : bound.reason === "disabled" ? 403 : 409);
  }
  if (mode === "authorize_controlled_send") {
    if (!sessionId) return drawingsJson({ ok: false, reason: "session_id_required" }, 400);
    const authorized = await authorizeOwnerSend({
      query: opened.query,
      actor: user.email,
      templateRaw: manifestRaw,
      approvalSha256,
      sessionId,
    });
    return drawingsJson(authorized, authorized.ok ? 200 : authorized.reason === "disabled" ? 403 : 409);
  }
  if (mode === "reconcile_unknown") {
    if (invoiceGmailProductionSendEnabled() || (process.env.INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED ?? "") === "true") {
      return drawingsJson({ ok: false, reason: "send_flags_must_stay_off" }, 403);
    }
    if ((process.env.INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED ?? "") !== "true") {
      return drawingsJson({ ok: false, reason: "disabled" }, 403);
    }
    const outboxId = typeof body?.outboxId === "string" ? body.outboxId.trim() : "";
    if (outboxId !== "194f1db9-1402-4542-9061-d72a9362f573") return drawingsJson({ ok: false, reason: "recovery_outbox_not_pinned" }, 409);
    const { recoverUnknownProductionSend } = await import("@/lib/platform/gmail-production/production-send");
    const { createProductionGmailReconcileClient, PRODUCTION_GMAIL_RECONCILE_BUDGET_MS } = await import("@/lib/platform/gmail-production/reconcile-client");
    const budgetMs = hooks?.reconcileBudgetMs ?? PRODUCTION_GMAIL_RECONCILE_BUDGET_MS;
    const continuationSecret = (process.env.INTERNAL_SESSION_SECRET ?? "").trim();
    let continuation = typeof body?.continuation === "string" ? body.continuation : "";
    let recovered = await recoverUnknownProductionSend({
      query: opened.query,
      outboxId,
      gmail: hooks?.gmail ?? createProductionGmailReconcileClient({
        env: process.env,
        fetchImpl: hooks?.fetchImpl,
        deadlineMs: Date.now() + budgetMs,
        budgetMs,
      }),
      actorEmail: user.email,
      business: "emoro",
      deadlineMs: Date.now() + budgetMs,
      continuation: continuation || undefined,
      continuationSecret: continuationSecret || undefined,
      sessionId: "e3384257-44da-490e-9d3e-d9afb6d5ce7a",
    });
    const overallDeadline = Date.now() + 50_000;
    while (!recovered.ok && recovered.continuation && Date.now() < overallDeadline) {
      continuation = recovered.continuation;
      const deadlineMs = Date.now() + budgetMs;
      recovered = await recoverUnknownProductionSend({
        query: opened.query,
        outboxId,
        gmail: hooks?.gmail ?? createProductionGmailReconcileClient({
          env: process.env,
          fetchImpl: hooks?.fetchImpl,
          deadlineMs,
          budgetMs,
        }),
        actorEmail: user.email,
        business: "emoro",
        deadlineMs,
        continuation,
        continuationSecret: continuationSecret || undefined,
        sessionId: "e3384257-44da-490e-9d3e-d9afb6d5ce7a",
      });
    }
    return drawingsJson(recovered, recovered.ok ? 200 : 409);
  }
  if (mode === "runner_start") {
    if (!sessionId) return drawingsJson({ ok: false, reason: "session_id_required" }, 400);
    const claimed = await claimOwnerRunnerStart({ query: opened.query, sessionId });
    if (!claimed.ok && claimed.reason === "disabled") return drawingsJson(claimed, 403);
    return drawingsJson(claimed, claimed.ok ? 200 : 409);
  }
  return drawingsJson({ ok: false, reason: "mode_required" }, 400);
}
