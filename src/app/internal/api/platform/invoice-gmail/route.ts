import { drawingsJson, requireDrawingUser } from "@/lib/draw/http";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { handleInvoiceGmailRequest } from "@/lib/platform/gmail-production/invoice-gmail-handler";
import { readGmailRouteTestHooks } from "@/lib/platform/gmail-production/route-test-hooks";
import { recoverUnknownProductionSend } from "@/lib/platform/gmail-production/production-send";

export const maxDuration = 60;

export async function POST(request: Request): Promise<Response> {
  const user = await requireDrawingUser(request);
  if (user instanceof Response) return user;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const hooks = readGmailRouteTestHooks();
  const opened = hooks?.query ? { query: hooks.query, branch: "local-isolated" } : await openBillingQuery();
  if (!opened) return drawingsJson({ ok: false, message: "The invoice record could not be read." }, 503);
  const response = await handleInvoiceGmailRequest({
    session: user,
    body: body ?? {},
    query: opened.query,
    transport: hooks?.transport,
    gmail: hooks?.gmail,
    now: hooks?.now,
  });
  if (hooks?.confirmSend && (body?.mode === "send" || body?.mode === "dispatch") && hooks.gmail) {
    const sent = await response.clone().json().catch(() => null) as Record<string, unknown> | null;
    if (sent && sent.reason === "accepted_but_unverified" && typeof sent.outboxId === "string") {
      const recovered = await recoverUnknownProductionSend({
        query: opened.query,
        outboxId: sent.outboxId,
        gmail: hooks.gmail,
        actorEmail: user.email,
        business: typeof sent.business === "string" ? sent.business : undefined,
        now: hooks.now,
      });
      if (recovered.ok && recovered.deliveryState === "sent_confirmed") {
        return drawingsJson({
          ...recovered,
          orgId: sent.orgId,
          business: sent.business,
          jobId: sent.jobId,
          invoiceNumber: sent.invoiceNumber,
          outboxId: sent.outboxId,
          approvalId: sent.approvalId,
          sessionId: sent.sessionId,
          dbNow: sent.dbNow,
        }, 200);
      }
    }
  }
  return response;
}
