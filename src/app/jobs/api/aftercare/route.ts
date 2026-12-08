import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { isBusiness } from "@/lib/jobs-app/types";
import { cleanJobId } from "@/lib/jobs-app/webhooks";
import { smsJobContacts } from "@/lib/sms-reply-jobs";
import { driveFullAccessToken } from "@/lib/platform/drive/token";
import {
  aftercareQuoteBlocked,
  aftercareReplacements,
  copyAftercareQuote,
  nativeAftercareAllowed,
  writeAftercareTokens,
  aftercareFileName,
} from "@/lib/platform/drive/aftercare-quote";

/**
 * Native copy of the Aftercare member quote. The Notion button still calls Make.
 * The flag defaults off. When it is on, only phone 0430016655 is copied.
 * Nothing is emailed.
 */
export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as {
    business?: unknown;
    jobId?: unknown;
    pageId?: unknown;
    quoteId?: unknown;
    customer?: unknown;
    address?: unknown;
    issueDate?: unknown;
  } | null;
  const business = body?.business;
  const jobId = cleanJobId(body?.jobId);
  const quoteId = typeof body?.quoteId === "string" ? body.quoteId.trim() : "";
  const address = typeof body?.address === "string" ? body.address.trim() : "";
  const customer = typeof body?.customer === "string" ? body.customer.trim() : "";
  const issueDate = typeof body?.issueDate === "string" ? body.issueDate.trim().slice(0, 10) : "";
  const pageId = typeof body?.pageId === "string" ? body.pageId.trim() : "";
  if (!isBusiness(business) || !jobId || !quoteId || !issueDate) {
    return jobsJson({ ok: false, message: "That aftercare quote was not recognised." }, 400);
  }
  if (business !== "emoro") return jobsJson({ ok: false, message: "Emporo aftercare still uses Make." }, 403);
  if (aftercareQuoteBlocked(quoteId)) return jobsJson({ ok: false, message: "That quote document is left unchanged." }, 403);
  const listed = await smsJobContacts(business, jobId, fetch, true).catch(() => null);
  const phones = listed?.body.ok ? listed.body.contacts.map((contact) => contact.phone) : [];
  if (!nativeAftercareAllowed(process.env, phones)) {
    return jobsJson({ ok: false, message: "Aftercare copy is switched off." }, 503);
  }
  const token = await driveFullAccessToken(fetch).catch(() => null);
  if (!token) return jobsJson({ ok: false, message: "The aftercare template was not copied." }, 502);
  try {
    const copied = await copyAftercareQuote({
      token,
      name: aftercareFileName(quoteId, address, issueDate),
      fetchImpl: fetch,
    });
    await writeAftercareTokens({
      token,
      docId: copied.id,
      replacements: aftercareReplacements({ customer, address, quoteId, issueDate }),
      fetchImpl: fetch,
    });
    const noted = pageId ? await writeAftercareDocId(pageId, copied.id) : false;
    return jobsJson({
      ok: true,
      docId: copied.id,
      docUrl: `https://docs.google.com/document/d/${copied.id}`,
      noted,
      message: "The aftercare quote copy is ready. Nothing was sent.",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The aftercare template was not copied.";
    return jobsJson({ ok: false, message }, 502);
  }
}

async function writeAftercareDocId(pageId: string, docId: string): Promise<boolean> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return false;
  const response = await fetch(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": "2025-09-03" },
    body: JSON.stringify({ properties: { "Doc ID (Aftercare)": { rich_text: [{ text: { content: docId } }] } } }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  return Boolean(response?.ok);
}
