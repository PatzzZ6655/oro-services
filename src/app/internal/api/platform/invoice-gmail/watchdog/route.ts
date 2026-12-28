import { drawingsJson, requireDrawingUser } from "@/lib/draw/http";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import {
  handleInvoiceGmailWatchdogRequest,
  invoiceGmailProductionWatchdogEnabled,
} from "@/lib/platform/gmail-production/watchdog";

export const maxDuration = 30;

/**
 * Default-OFF online auto-lockback watchdog.
 * GET is reserved for a later approved Vercel Cron bearer tick.
 * POST is the owner/internal trigger.
 * UNAPPROVED — offline ready only. Not registered in vercel.json or OpenClaw cron.
 */
async function runWatchdogRoute(request: Request): Promise<Response> {
  if (!invoiceGmailProductionWatchdogEnabled()) {
    return drawingsJson({
      ok: false,
      skipped: true,
      reason: "disabled",
      locked: 0,
      note: "UNAPPROVED — offline ready only. Watchdog stays default-OFF.",
    }, 403);
  }
  const authorizationHeader = request.headers.get("authorization");
  const internal = Boolean(authorizationHeader);
  const user = internal ? null : await requireDrawingUser(request);
  if (user instanceof Response) return user;
  const opened = await openBillingQuery();
  if (!opened) return drawingsJson({ ok: false, message: "The invoice record could not be read.", locked: 0 }, 503);
  return handleInvoiceGmailWatchdogRequest({
    session: user,
    authorizationHeader,
    query: opened.query,
  });
}

export async function GET(request: Request): Promise<Response> {
  return runWatchdogRoute(request);
}

export async function POST(request: Request): Promise<Response> {
  return runWatchdogRoute(request);
}
