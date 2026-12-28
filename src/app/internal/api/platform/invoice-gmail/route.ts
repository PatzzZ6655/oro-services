import { drawingsJson, requireDrawingUser } from "@/lib/draw/http";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { handleInvoiceGmailRequest } from "@/lib/platform/gmail-production/invoice-gmail-handler";

export const maxDuration = 60;

export async function POST(request: Request): Promise<Response> {
  const user = await requireDrawingUser(request);
  if (user instanceof Response) return user;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const opened = await openBillingQuery();
  if (!opened) return drawingsJson({ ok: false, message: "The invoice record could not be read." }, 503);
  return handleInvoiceGmailRequest({
    session: user,
    body: body ?? {},
    query: opened.query,
  });
}
