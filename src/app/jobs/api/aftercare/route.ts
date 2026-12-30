import {openN2AutomationGuard} from "@/lib/platform/cutover/n2-automation";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { isBusiness } from "@/lib/jobs-app/types";
import { cleanJobId } from "@/lib/jobs-app/webhooks";
import { isDepartStyleTestJob } from "@/lib/jobs-app/leave-test";
import { smsJobContacts } from "@/lib/sms-reply-jobs";
import { aftercareRunOpen } from "@/lib/platform/drive/aftercare-actions";
import { runAftercareAction, type AftercareAction } from "@/lib/platform/drive/aftercare-run";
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
    action?: unknown;
    confirm?: unknown;
    title?: unknown;
  } | null;
  const business = body?.business;
  const jobId = cleanJobId(body?.jobId);
  const quoteId = typeof body?.quoteId === "string" ? body.quoteId.trim() : "";
  const address = typeof body?.address === "string" ? body.address.trim() : "";
  const customer = typeof body?.customer === "string" ? body.customer.trim() : "";
  const issueDate = typeof body?.issueDate === "string" ? body.issueDate.trim().slice(0, 10) : "";
  const pageId = typeof body?.pageId === "string" ? body.pageId.trim() : "";
  const title = typeof body?.title === "string" ? body.title : "";
  const action = body?.action;
  if(jobId&&action!=="list"){try{const guard=await openN2AutomationGuard();if(await guard?.(jobId))return jobsJson({ok:false,error:"upstream",message:"This historical job requires a reviewed aftercare action."},409)}catch{return jobsJson({ok:false,error:"upstream",message:"Job authority could not be verified."},503)}}
  if (action === "list") {
    if (!isBusiness(business) || business !== "emoro" || !jobId) return jobsJson({ ok: true, warranties: [] });
    const listed = await smsJobContacts(business, jobId, fetch, true).catch(() => null);
    const phones = listed?.body.ok ? listed.body.contacts.map((contact) => contact.phone) : [];
    if (!aftercareRunOpen(process.env, isDepartStyleTestJob({ title, address, phones }))) return jobsJson({ ok: true, warranties: [] });
    const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
    if (await neonOwnsJobId(jobId)) {
      const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
      const opened = await openBillingQuery().catch(() => null);
      const rows = opened
        ? await opened.query<{ notion_id: string; warranty_number: string | null }>(
          `SELECT notion_id, warranty_number FROM platform.warranties WHERE replace(coalesce(job_id, ''), '-', '') = replace($1, '-', '')`,
          [jobId],
        ).catch(() => [])
        : [];
      return jobsJson({ ok: true, warranties: rows.map((row) => ({ pageId: row.notion_id, warrantyId: row.warranty_number ?? "" })) });
    }
    const token = process.env.NOTION_TOKEN?.trim() ?? "";
    if (!token) return jobsJson({ ok: true, warranties: [] });
    const response = await fetch("https://api.notion.com/v1/data_sources/6130c6ed-38d9-4331-9f73-cd2851495e04/query", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": "2025-09-03" },
      body: JSON.stringify({ page_size: 10, filter: { property: "Job", relation: { contains: jobId.replace(/-/g, "") } } }),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (!response?.ok) return jobsJson({ ok: true, warranties: [] });
    const json = (await response.json()) as { results?: { id?: string; properties?: Record<string, unknown> }[] };
    const warranties = (json.results ?? []).flatMap((page) => {
      if (!page.id) return [];
      const title = page.properties?.["Warranty ID"];
      const parts = title && typeof title === "object" ? (title as { title?: { plain_text?: string }[] }).title ?? [] : [];
      const warrantyId = parts.map((part) => part.plain_text ?? "").join("").trim();
      return [{ pageId: page.id, warrantyId }];
    });
    return jobsJson({ ok: true, warranties });
  }
  const deskAction: AftercareAction | "" = action === "quote" || action === "quoteSend" || action === "quoteMove" || action === "ticket" || action === "ticketSend" || action === "expire" ? action : "";
  if (deskAction) {
    if (!isBusiness(business) || business !== "emoro" || !jobId || !pageId) return jobsJson({ ok: false, message: "That aftercare step was not recognised." }, 400);
    if (body?.confirm !== true) return jobsJson({ ok: false, message: "Confirm this aftercare step. Nothing was changed." }, 400);
    const listed = await smsJobContacts(business, jobId, fetch, true).catch(() => null);
    const phones = listed?.body.ok ? listed.body.contacts.map((contact) => contact.phone) : [];
    if (!aftercareRunOpen(process.env, isDepartStyleTestJob({ title, address, phones }))) return jobsJson({ ok: false, message: "Aftercare steps are off for this job. Nothing was changed." }, 403);
    const token = await driveFullAccessToken(fetch).catch(() => null);
    const result = await runAftercareAction({
      action: deskAction,
      jobId,
      pageId,
      quoteId,
      customer,
      address,
      issueDate,
      driveToken: token,
      notionToken: process.env.NOTION_TOKEN?.trim() ?? "",
      fetchImpl: fetch,
    }).catch(() => ({ ok: false, message: "The aftercare step did not finish. Nothing else was changed.", http: 502 }));
    return jobsJson({ ok: result.ok, message: result.message }, result.http);
  }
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
    const noted = pageId ? await writeAftercareDocId(pageId, copied.id, jobId) : false;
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

async function writeAftercareDocId(pageId: string, docId: string, jobId = ""): Promise<boolean> {
  if (jobId) {
    const { writeOwnedAftercare } = await import("@/lib/platform/drive/aftercare-owned");
    if (await writeOwnedAftercare(jobId, pageId, { "Doc ID (Aftercare)": { rich_text: [{ text: { content: docId } }] } })) return true;
  }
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
