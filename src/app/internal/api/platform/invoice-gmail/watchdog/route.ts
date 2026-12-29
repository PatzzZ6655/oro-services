import { drawingsJson, requireDrawingUser } from "@/lib/draw/http";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import {
  authorizeWatchdogCaller,
  handleInvoiceGmailWatchdogRequest,
  invoiceGmailProductionWatchdogEnabled,
} from "@/lib/platform/gmail-production/watchdog";
import { readGmailRouteTestHooks } from "@/lib/platform/gmail-production/route-test-hooks";

export const maxDuration = 30;

/**
 * Default-OFF online auto-lockback watchdog.
 * GET is reserved for a later approved Vercel Cron bearer tick.
 * POST is the owner/internal trigger.
 * Emergency backup close-only is independent of INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED
 * and still requires exact bearer or owner session auth. It can only lock both brands.
 * UNAPPROVED — offline ready only. Not registered in vercel.json or OpenClaw cron.
 */
async function runWatchdogRoute(request: Request, method: "GET" | "POST"): Promise<Response> {
  const url = new URL(request.url);
  const backupCloseOnly = url.searchParams.get("backupCloseOnly") === "true"
    || url.searchParams.get("backup_close_only") === "true";
  const clockOnly = url.searchParams.get("clockOnly") === "true"
    || url.searchParams.get("clock_only") === "true";
  if (!backupCloseOnly && !clockOnly && !invoiceGmailProductionWatchdogEnabled()) {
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
  const authorizationHeader = request.headers.get("authorization");
  if (method === "GET" || authorizationHeader) {
    const auth = authorizeWatchdogCaller({
      session: null,
      authorizationHeader,
      cronSecret: process.env.CRON_SECRET,
      requireBearer: true,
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
  }
  const user = method === "GET" || authorizationHeader ? null : await requireDrawingUser(request);
  if (user instanceof Response) return user;
  const hooks = readGmailRouteTestHooks();
  const opened = hooks?.query ? { query: hooks.query, branch: "local-isolated" } : await openBillingQuery();
  if (!opened) {
    return drawingsJson({
      ok: false,
      message: "The invoice record could not be read.",
      locked: 0,
      alertRequired: true,
      backupCloseOnlyRequired: true,
      fatalLockbackFailed: true,
    }, 503);
  }
  return handleInvoiceGmailWatchdogRequest({
    session: user,
    authorizationHeader,
    query: opened.query,
    method,
    backupCloseOnly,
    clockOnly,
    sessionId: url.searchParams.get("sessionId") ?? url.searchParams.get("session_id") ?? "",
    now: hooks?.now,
  });
}

export async function GET(request: Request): Promise<Response> {
  return runWatchdogRoute(request, "GET");
}

export async function POST(request: Request): Promise<Response> {
  return runWatchdogRoute(request, "POST");
}
