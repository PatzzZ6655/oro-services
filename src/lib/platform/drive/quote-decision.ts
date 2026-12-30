import {assertN2LegacyFinancialJobWrite,assertN2LegacyFinancialChildWrite} from "@/lib/platform/cutover/n2-financial-view";
import type { Business } from "@/lib/jobs-app/types";
import { isJobsTodayTest } from "@/lib/jobs-app/jobs-today";
import { jobAddressKey } from "@/lib/jobs-app/job-address-key";
import { readDriveFile } from "@/lib/platform/drive/invoice-move";
import { notionId, rollupText } from "@/lib/platform/fields";
import { realSwitchOn } from "@/lib/platform/real-switch";

/** Off unless the env is exactly 1. Notion buttons keep calling Make. */
export function quoteDecisionEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_QUOTE_DECISION?: string }).PLATFORM_NATIVE_QUOTE_DECISION === "1";
}

/** The same folders Make moves the quote PDF into. These folders are not created or renamed. */
export const quoteDecisionFolders = {
  emoro: {
    approve: "1BEmvVMrMta_SREMdORLdk2WokYY7wdyh",
    reject: "12DqBdozxyCGFPMlVavc3y0-9yv0erZH7",
  },
  emporo: {
    approve: "1cRxABwAHmh4Uoab8L-sXw3O_NjcGw0m3",
    reject: "179QBYbUgscW4iKNlZ99n1goUO98mnEIN",
  },
} as const;

export { quoteApprovedWebhook, quoteRejectedWebhook, quoteDecisionMark } from "@/lib/platform/drive/quote-decision-mark";
import { quoteApprovedWebhook, quoteRejectedWebhook } from "@/lib/platform/drive/quote-decision-mark";
export const jobQuoteApproved = "Quote (Approved)";

export type QuoteDecision = "approve" | "reject";

export function quoteDecisionFolder(business: Business, decision: QuoteDecision): string {
  return quoteDecisionFolders[business][decision];
}

export function quoteDecisionFolderName(business: Business, decision: QuoteDecision): string {
  const brand = business === "emoro" ? "Emoro" : "Emporo";
  return `${brand} ${decision === "approve" ? "Approved" : "Cancelled"}`;
}

/** Test mobile, or a title or address that starts with test. Real jobs stay on the Notion button. */
export function quoteDecisionTestJob(input: { title: string; address: string; phones: readonly string[] }): boolean {
  return isJobsTodayTest(input);
}

export type QuotePageFacts = {
  pdfId: string;
  fileMoved: boolean;
  jobPageId: string;
};

export function quotePageFacts(properties: Record<string, unknown> | undefined): QuotePageFacts {
  return {
    pdfId: richText(properties?.["PDF ID"]),
    fileMoved: checkbox(properties?.["Quote File Moved"]),
    jobPageId: relationId(properties?.Job),
  };
}

export function jobPageFacts(business: Business, properties: Record<string, unknown> | undefined): { title: string; address: string; phones: string[] } {
  const phone = rollupText(properties?.["Contact Phone"]);
  return {
    title: titleText(properties?.Job),
    address: rollupText(properties?.[jobAddressKey(business)]),
    phones: phone ? [phone] : [],
  };
}

export function sameNotionPage(left: string, right: string): boolean {
  const a = notionId(left);
  const b = notionId(right);
  return a.length === 32 && a === b;
}

/** Approve ticks the quote and sets the job status. Reject only sets the quote status. No date is written. */
export function quoteDecisionProperties(decision: QuoteDecision): { quote: Record<string, unknown>; job: Record<string, unknown> | null; status: string } {
  if (decision === "approve") {
    return {
      quote: {
        Status: { select: { name: quoteApprovedWebhook } },
        "Quote File Moved": { checkbox: true },
      },
      job: { Status: { select: { name: jobQuoteApproved } } },
      status: quoteApprovedWebhook,
    };
  }
  return {
    quote: { Status: { select: { name: quoteRejectedWebhook } } },
    job: null,
    status: quoteRejectedWebhook,
  };
}

/** Move the existing PDF into the destination. A file already there is left alone. */
export function quoteParentMove(parents: readonly string[], to: string): { add: string; remove: string } | { already: true } | { blocked: string } {
  if (!to) return { blocked: "Nothing was moved." };
  if (parents.includes(to)) return { already: true };
  if (parents.length === 0) return { blocked: "That PDF has no folder. Nothing was moved." };
  return { add: to, remove: parents.join(",") };
}

export type QuoteDecisionResult = { ok: boolean; changed: boolean; status: string; message: string; http: number };

const notionVersion = "2025-09-03";

function notionHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion };
}

async function readNotionPage(pageId: string, token: string, fetchImpl: typeof fetch): Promise<Record<string, unknown> | null> {
  if (!token || !pageId) return null;
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, {
    headers: notionHeaders(token),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return null;
  const json = (await response.json()) as { properties?: Record<string, unknown> };
  return json.properties ?? {};
}

async function patchNotion(pageId: string, properties: Record<string, unknown>, token: string, fetchImpl: typeof fetch): Promise<boolean> {
  if (!token) return false;
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "PATCH",
    headers: notionHeaders(token),
    body: JSON.stringify({ properties }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
}

async function moveQuotePdf(input: { token: string; fileId: string; parents: readonly string[]; to: string; fetchImpl: typeof fetch }): Promise<{ ok: true; already: boolean } | { ok: false; message: string }> {
  const plan = quoteParentMove(input.parents, input.to);
  if ("blocked" in plan) return { ok: false, message: `${plan.blocked} Nothing was changed.` };
  if ("already" in plan) return { ok: true, already: true };
  const params = new URLSearchParams({
    addParents: plan.add,
    removeParents: plan.remove,
    supportsAllDrives: "true",
    fields: "id,parents",
  });
  const response = await input.fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(input.fileId)}?${params}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${input.token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return { ok: false, message: "The PDF was not moved. Nothing was changed." };
  return { ok: true, already: false };
}

/** Moves the quote PDF, then writes Notion. A Make failure is not involved: this path does not call Make. */
export async function runQuoteDecision(input: {
  decision: QuoteDecision;
  business: Business;
  jobId: string;
  pageId: string;
  fetchImpl: typeof fetch;
  driveToken: string | null;
  notionToken: string;
}): Promise<QuoteDecisionResult> {
  try{await assertN2LegacyFinancialJobWrite({jobId:input.jobId,business:input.business});await assertN2LegacyFinancialChildWrite({kind:"quote",pageId:input.pageId,jobId:input.jobId,business:input.business,fetchImpl:input.fetchImpl,token:input.notionToken})}catch{return {ok:false,changed:false,status:"",message:"Historical quote authority requires review. Nothing was moved.",http:409}}
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  const owned = await neonOwnsJobId(input.jobId);
  let facts: QuotePageFacts;
  let job: { title: string; address: string; phones: string[] };
  if (owned) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const { loadNeonJob } = await import("@/lib/platform/cutover/neon-jobs");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return { ok: false, changed: false, status: "", message: "The quote could not be read. Nothing was changed.", http: 502 };
    const quotes = await opened.query<{ job_id: string | null; status: string | null }>(
      `SELECT job_id, status FROM platform.quotes WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '') LIMIT 1`,
      [input.pageId],
    ).catch(() => []);
    const quote = quotes[0];
    if (!quote) return { ok: false, changed: false, status: "", message: "The quote could not be read. Nothing was changed.", http: 502 };
    const docs = await opened.query<{ external_id: string | null }>(
      `SELECT external_id FROM platform.documents WHERE parent_kind = 'quote' AND (parent_id = $1 OR replace(parent_id, '-', '') = replace($1, '-', '')) LIMIT 1`,
      [input.pageId],
    ).catch(() => []);
    facts = {
      pdfId: docs[0]?.external_id ?? "",
      fileMoved: (quote.status ?? "") === quoteApprovedWebhook,
      jobPageId: quote.job_id ?? "",
    };
    const ownedJob = await loadNeonJob(input.business, input.jobId);
    if (!ownedJob) return { ok: false, changed: false, status: "", message: "The job could not be read. Nothing was changed.", http: 502 };
    job = { title: ownedJob.title, address: ownedJob.address, phones: ownedJob.contacts.map((contact) => contact.phone).filter(Boolean) };
  } else {
    const quoteProps = await readNotionPage(input.pageId, input.notionToken, input.fetchImpl);
    if (!quoteProps) return { ok: false, changed: false, status: "", message: "The quote could not be read. Nothing was changed.", http: 502 };
    facts = quotePageFacts(quoteProps);
    const jobProps = await readNotionPage(facts.jobPageId, input.notionToken, input.fetchImpl);
    if (!jobProps) return { ok: false, changed: false, status: "", message: "The job could not be read. Nothing was changed.", http: 502 };
    job = jobPageFacts(input.business, jobProps);
  }
  if (!sameNotionPage(facts.jobPageId, input.jobId)) {
    return { ok: false, changed: false, status: "", message: "That quote is not on this job. Nothing was changed.", http: 400 };
  }
  if (!quoteDecisionTestJob(job) && !realSwitchOn(process.env, "quoteDecision")) {
    return { ok: false, changed: false, status: "", message: "Only a TEST job can approve or reject a quote here. Nothing was moved.", http: 403 };
  }
  if (input.decision === "approve" && facts.fileMoved) {
    return { ok: true, changed: false, status: quoteApprovedWebhook, message: "This quote is already filed. Nothing was moved.", http: 200 };
  }
  if (!facts.pdfId) {
    return { ok: true, changed: false, status: "", message: "This quote has no PDF. Nothing was changed.", http: 200 };
  }
  if (!input.driveToken) {
    return { ok: false, changed: false, status: "", message: "Drive is not connected. Nothing was changed.", http: 503 };
  }
  const file = await readDriveFile(input.driveToken, facts.pdfId, input.fetchImpl);
  if (!file) return { ok: false, changed: false, status: "", message: "The PDF could not be read. Nothing was changed.", http: 502 };
  const to = quoteDecisionFolder(input.business, input.decision);
  const moved = await moveQuotePdf({ token: input.driveToken, fileId: file.id, parents: file.parents, to, fetchImpl: input.fetchImpl });
  if (!moved.ok) return { ok: false, changed: false, status: "", message: moved.message, http: 502 };
  const writes = quoteDecisionProperties(input.decision);
  const quoteSaved = await owned
    ? await (async () => {
      const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
      const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
      const opened = await openBillingQuery().catch(() => null);
      if (!opened) return false;
      const status = typeof (writes.quote.Status as { select?: { name?: string } } | undefined)?.select?.name === "string"
        ? (writes.quote.Status as { select: { name: string } }).select.name
        : "";
      if (status) await opened.query(`UPDATE platform.quotes SET status = $2 WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')`, [input.pageId, status]).catch(() => undefined);
      await enqueueNotionBackup({ kind: "quote", business: input.business, notionId: input.pageId, payload: { properties: writes.quote }, query: opened.query });
      return true;
    })()
    : await patchNotion(input.pageId, writes.quote, input.notionToken, input.fetchImpl);
  const folder = quoteDecisionFolderName(input.business, input.decision);
  if (!quoteSaved) {
    return { ok: false, changed: true, status: "", message: `The PDF is in ${folder}. The quote page was not updated.`, http: 502 };
  }
  if (writes.job) {
    const jobSaved = owned
      ? await (async () => {
        const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
        const { writeOwnedJobPatch } = await import("@/lib/platform/cutover/owned");
        const opened = await openBillingQuery().catch(() => null);
        if (!opened) return false;
        return writeOwnedJobPatch({
          jobId: input.jobId,
          properties: writes.job ?? {},
          query: opened.query,
          notionPatch: async () => false,
        });
      })()
      : await patchNotion(facts.jobPageId, writes.job, input.notionToken, input.fetchImpl);
    if (!jobSaved) {
      return { ok: false, changed: true, status: writes.status, message: `The PDF is in ${folder}. The quote was updated. The job status was not.`, http: 502 };
    }
    return { ok: true, changed: true, status: writes.status, message: `The PDF is in ${folder}. The quote is approved and the job is ${jobQuoteApproved}.`, http: 200 };
  }
  return { ok: true, changed: true, status: writes.status, message: `The PDF is in ${folder}. The quote is rejected.`, http: 200 };
}

function titleText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const title = (value as { title?: { plain_text?: string }[] }).title;
  if (!Array.isArray(title)) return "";
  return title.map((part) => part.plain_text ?? "").join("").replace(/\s+/g, " ").trim();
}

function richText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const rich = (value as { rich_text?: { plain_text?: string }[] }).rich_text;
  if (!Array.isArray(rich)) return "";
  return rich.map((part) => part.plain_text ?? "").join("").trim();
}

function checkbox(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && (value as { checkbox?: unknown }).checkbox === true);
}

function relationId(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const relation = (value as { relation?: { id?: unknown }[] }).relation;
  const id = relation?.[0]?.id;
  return typeof id === "string" ? id : "";
}
