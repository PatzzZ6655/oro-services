import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { draftQuoteSections, reviseQuoteSections } from "@/lib/jobs-app/draft-ai";
import { libraryPrompt, type QuoteSections } from "@/lib/jobs-app/draft-copy";
import { loadJobPhotoFacts, photoFactsText } from "@/lib/jobs-app/photo-facts";
import {
  createQuotePage,
  fillQuotePlaceholders,
  findExistingQuoteDoc,
  quoteHookBody,
  quoteHookEnv,
  quoteHookUrl,
  readQuoteDocId,
} from "@/lib/jobs-app/quote-doc";
import { notionWordingLibrary } from "@/lib/jobs-app/wording-library";
import { isBusiness } from "@/lib/jobs-app/types";
import { cleanJobId } from "@/lib/jobs-app/webhooks";

export const maxDuration = 60;

function sections(value: unknown): QuoteSections {
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const workItems = Array.isArray(row.workItems)
    ? row.workItems.slice(0, 3).map((item) => {
        const task = item && typeof item === "object" ? (item as { title?: unknown; desc?: unknown }) : {};
        return { title: typeof task.title === "string" ? task.title : "", desc: typeof task.desc === "string" ? task.desc : "" };
      })
    : [];
  while (workItems.length < 3) workItems.push({ title: "", desc: "" });
  const notes = Array.isArray(row.notes) ? row.notes.filter((item): item is string => typeof item === "string").slice(0, 3) : [];
  while (notes.length < 3) notes.push("");
  return {
    serviceOverview: typeof row.serviceOverview === "string" ? row.serviceOverview : "",
    workItems,
    materials: typeof row.materials === "string" ? row.materials : "",
    notes,
  };
}

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
  }
  const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const business = input.business;
  const jobId = cleanJobId(typeof input.jobId === "string" ? input.jobId : "") ?? "";
  if (!isBusiness(business) || !jobId) return jobsJson({ ok: false, error: "bad_request", message: "Choose a job." }, 400);
  const kind = input.kind === "inspection" ? "inspection" : "rough";
  const pricing = input.pricing === "two" ? "two" : "one";
  const title = typeof input.title === "string" ? input.title : "";
  const address = typeof input.address === "string" ? input.address : "";
  const customer = typeof input.customer === "string" ? input.customer : "";

  if (input.mode === "quoteDraft" || input.mode === "quoteRevise") {
    try {
      const library = notionWordingLibrary();
      const hint = { text: [title, typeof input.brief === "string" ? input.brief : ""].filter(Boolean).join("\n") };
      const [examples, clauses] = await Promise.all([library.examples(business, hint), library.clauses(business, hint)]);
      const style = libraryPrompt(examples, clauses);
      if (input.mode === "quoteRevise") {
        const message = typeof input.message === "string" ? input.message.trim() : "";
        if (!message) return jobsJson({ ok: false, error: "bad_request", message: "Say what to change." }, 400);
        const next = await reviseQuoteSections(sections(input.sections), message);
        return jobsJson({ ok: true, mode: "quoteRevise", sections: next });
      }
      const facts = kind === "inspection" ? await loadJobPhotoFacts(business, jobId, title) : [];
      const brief = [typeof input.brief === "string" ? input.brief : "", photoFactsText(facts)].filter(Boolean).join("\n\n");
      if (!brief) return jobsJson({ ok: false, error: "bad_request", message: "Add the work order notes or the site notes." }, 400);
      const drafted = await draftQuoteSections({ kind, brief, library: style });
      return jobsJson({ ok: true, mode: "quoteDraft", sections: drafted, suggestions: clauses.map((item) => item.text).filter(Boolean).slice(0, 8) });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The quote could not be written.";
      return jobsJson({ ok: false, error: "upstream", message }, 502);
    }
  }

  if (input.mode === "quoteCreate") {
    const existing = await findExistingQuoteDoc(business, jobId, fetch);
    if (existing) {
      return jobsJson({ ok: true, mode: "quoteCreate", status: "exists", docId: existing, docUrl: `https://docs.google.com/document/d/${existing}`, message: "This job already has a quote document. A new copy was not made." });
    }
    const hook = quoteHookUrl(business, pricing);
    if (!hook) {
      return jobsJson({ ok: false, error: "unconfigured", message: `Set ${quoteHookEnv(business, pricing)} to the existing quote button webhook. Make was not changed.` }, 503);
    }
    try {
      const issueDate = new Date().toISOString().slice(0, 10);
      const quoteTitle = (title || "Quote").slice(0, 80);
      const pageId = await createQuotePage({ business, jobPageId: jobId, title: quoteTitle, pricing, issueDate }, fetch);
      const posted = await fetch(hook, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(quoteHookBody({ quoteId: quoteTitle, customer, address, issueDate })),
        signal: AbortSignal.timeout(50_000),
      });
      if (!posted.ok && posted.status !== 202) return jobsJson({ ok: false, error: "upstream", message: "The quote copy was not made." }, 502);
      let docId = "";
      for (let attempt = 0; attempt < 5 && !docId; attempt += 1) {
        docId = await readQuoteDocId(pageId, fetch);
        if (!docId) await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      if (!docId) return jobsJson({ ok: false, error: "upstream", message: "The quote page is in Notion. The Word copy did not come back." }, 502);
      await fillQuotePlaceholders(docId, sections(input.sections), fetch);
      return jobsJson({ ok: true, mode: "quoteCreate", status: "created", pageId, docId, docUrl: `https://docs.google.com/document/d/${docId}`, message: "Quote draft is ready. Amounts are still blank." });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The quote could not be created.";
      return jobsJson({ ok: false, error: "upstream", message }, 502);
    }
  }

  return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
}
