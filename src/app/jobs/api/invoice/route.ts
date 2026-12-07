import { invoiceNumberForJob, invoiceTypeLabel, isAmountLayout, isInvoiceType, isNotesMode, isQaChoice, type InvoiceTask } from "@/lib/jobs-app/invoice";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { attachPhotoFacts, libraryPrompt, suggestAdditions, type DraftSections } from "@/lib/jobs-app/draft-copy";
import { reviseInvoiceSections } from "@/lib/jobs-app/draft-ai";
import { englishInvoiceDictation, invoicePhotoDictation, loadJobPhotoFacts } from "@/lib/jobs-app/photo-facts";
import { photoJobId } from "@/lib/jobs-app/photo-drive";
import { notionWordingLibrary } from "@/lib/jobs-app/wording-library";
import { invoiceContext, invoiceCreate, invoiceDraft } from "@/lib/jobs-app/webhooks";
import { isBusiness } from "@/lib/jobs-app/types";
import { scheduleBillingTee } from "@/lib/platform/billing/schedule";
import { isBillingTestJob, billingShadowEnabled } from "@/lib/platform/billing/gate";
import { invoicePrefillFromQuote, parseEmailQuoteJson, quoteInvoiceDiff } from "@/lib/platform/billing/quote-flow";
import { invoiceTextFromDraft } from "@/lib/jobs-app/draft-ai";
import { runBillingTee } from "@/lib/platform/billing/tee";
import { isDepartStyleTestJob } from "@/lib/jobs-app/leave-test";
import { allocateShadowNumber, openBillingQuery } from "@/lib/platform/billing/quote-store";

export const maxDuration = 60;

function tasks(value: unknown): InvoiceTask[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as Record<string, unknown>;
      return {
        label: typeof row.label === "string" ? row.label : "",
        text: typeof row.text === "string" ? row.text : "",
      };
    })
    .filter((row): row is InvoiceTask => row !== null);
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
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
  const mode = input.mode;
  if (mode === "invoiceFinish") {
    return jobsJson({ ok: false, error: "finish_disabled", message: "finish disabled" }, 403);
  }
  const business = input.business;
  const type = input.type;
  const jobId = typeof input.jobId === "string" ? input.jobId : "";
  if (!isBusiness(business) || !isInvoiceType(type)) {
    return jobsJson({ ok: false, error: "bad_request", message: "Choose the company and the invoice type." }, 400);
  }
  if (mode === "invoiceContext") {
    const shadowJob = { title: typeof input.title === "string" ? input.title : "", address: typeof input.address === "string" ? input.address : "" };
    if (isBillingTestJob(shadowJob)) {
      const opened = await openBillingQuery();
      const number = (opened ? await allocateShadowNumber(opened.query, "invoice") : null) ?? "TEST invoice";
      const facts = await loadJobPhotoFacts(business, photoJobId(jobId), shadowJob.title);
      return jobsJson({
        ok: true,
        mode: "invoiceContext",
        brand: business === "emporo" ? "Emporo Plumbing" : "Emoro Building",
        jobId,
        jobUrl: "",
        jobTitle: shadowJob.title,
        customer: { id: "", name: shadowJob.title },
        property: { id: "", name: shadowJob.address },
        suggestedNumber: number,
        latestNumberSeen: "",
        numberNote: "TEST job. The real invoice counter was not used.",
        today: "",
        invoicesOnJob: "",
        existingInvoice: { id: "", url: "", number: "", status: "", docIds: [] },
        reuseExistingPage: false,
        photoNotes: invoicePhotoDictation(facts),
      });
    }
    const result = await invoiceContext({ business, type, jobId });
    if (!result.body.ok) return jobsJson(result.body, result.status);
    const facts = await loadJobPhotoFacts(business, photoJobId(jobId), result.body.jobTitle);
    return jobsJson({ ...result.body, photoNotes: invoicePhotoDictation(facts) }, result.status);
  }
  if (mode === "invoiceDraft") {
    const spoken = typeof input.dictation === "string" ? input.dictation : "";
    const accepted = parseEmailQuoteJson(JSON.stringify(input.acceptedQuote ?? {}));
    const shadowJob = { title: typeof input.title === "string" ? input.title : "", address: typeof input.address === "string" ? input.address : "", phone: typeof input.phone === "string" ? input.phone : "" };
    if (accepted && billingShadowEnabled() && isBillingTestJob(shadowJob)) {
      const drafted = invoicePrefillFromQuote(accepted, spoken);
      return jobsJson({ ok: true, mode: "invoiceDraft", draft: { ...drafted, suggestedClauses: [], qaBox: "keep", amountLayoutSuggestion: "combined", scopeArea: "", depositObjective: "", conditions: [], missing: [], questions: [] }, differences: quoteInvoiceDiff(accepted.lines, invoiceTextFromDraft(drafted)), suggestions: [] });
    }
    const title = typeof input.title === "string" ? input.title : "";
    const facts = await loadJobPhotoFacts(business, photoJobId(jobId), title);
    const dictation = englishInvoiceDictation(spoken);
    const clauses = await notionWordingLibrary().clauses(business, { text: `${title}\n${dictation}`, invoiceType: invoiceTypeLabel(type), document: "invoice" });
    const result = await invoiceDraft({ business, type, jobId, dictation });
    if (!result.body.ok) return jobsJson(result.body, result.status);
    const nextTasks = attachPhotoFacts(result.body.draft.tasks, facts);
    const current = [result.body.draft.primaryObjective, ...nextTasks.map((task) => `${task.label} ${task.text}`), result.body.draft.notesText].join("\n");
    return jobsJson({ ...result.body, draft: { ...result.body.draft, tasks: nextTasks }, suggestions: suggestAdditions(current, clauses) }, result.status);
  }
  if (mode === "invoiceRevise") {
    const instruction = typeof input.message === "string" ? input.message.trim() : "";
    if (!instruction) return jobsJson({ ok: false, error: "bad_request", message: "Say what to change." }, 400);
    const current: DraftSections = {
      primaryObjective: typeof input.primaryObjective === "string" ? input.primaryObjective : "",
      tasks: tasks(input.tasks),
      recommendation: typeof input.recommendation === "string" ? input.recommendation : "",
      notesText: typeof input.notesText === "string" ? input.notesText : "",
    };
    try {
      const library = notionWordingLibrary();
      const hint = {
        text: [current.primaryObjective, ...current.tasks.map((task) => `${task.label} ${task.text}`), current.notesText].join("\n"),
        invoiceType: invoiceTypeLabel(type),
        document: "invoice" as const,
      };
      const [examples, clauses] = await Promise.all([library.examples(business, hint), library.clauses(business, hint)]);
      const next = await reviseInvoiceSections(current, instruction, libraryPrompt(examples, clauses));
      return jobsJson({ ok: true, mode: "invoiceRevise", draft: next });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The draft could not be rewritten.";
      return jobsJson({ ok: false, error: "upstream", message }, 502);
    }
  }
  if (mode === "invoiceCreate") {
    const shadowJob = { title: typeof input.title === "string" ? input.title : "", address: typeof input.address === "string" ? input.address : "", phone: typeof input.phone === "string" ? input.phone : "" };
    if (isDepartStyleTestJob({ title: shadowJob.title, address: shadowJob.address, phones: shadowJob.phone ? [shadowJob.phone] : [] })) {
      return jobsJson({
        ok: true,
        status: "skipped",
        invoicePageId: "",
        notionUrl: "",
        invoiceNumber: "",
        docUrl: "",
        templateCheck: "",
        isTest: true,
        message: "TEST job: Word draft not generated, Make not called",
      });
    }
    let invoiceNumber = typeof input.invoiceNumber === "string" ? input.invoiceNumber : "";
    if (isBillingTestJob(shadowJob)) {
      const requested = invoiceNumber.trim();
      if (!/^TEST_(INV|CN)_S\d+$/.test(requested)) {
        const kind = /_CN_|credit/i.test(requested) ? "credit" : "invoice";
        const opened = await openBillingQuery();
        const shadow = (opened ? await allocateShadowNumber(opened.query, kind) : null) ?? (kind === "credit" ? "TEST credit" : "TEST invoice");
        invoiceNumber = invoiceNumberForJob({ testJob: true, requested, shadowNumber: shadow });
      }
    }
    const result = await invoiceCreate({
      business,
      type,
      jobId,
      invoiceNumber,
      primaryObjective: typeof input.primaryObjective === "string" ? input.primaryObjective : "",
      tasks: tasks(input.tasks),
      recommendation: typeof input.recommendation === "string" ? input.recommendation : "",
      notesMode: isNotesMode(input.notesMode) ? input.notesMode : "remove",
      notesText: typeof input.notesText === "string" ? input.notesText : "",
      qaBox: isQaChoice(input.qaBox) ? input.qaBox : "keep",
      amountLayout: isAmountLayout(input.amountLayout) ? input.amountLayout : "combined",
      labourLabel: typeof input.labourLabel === "string" ? input.labourLabel : "",
      keepCallout: typeof input.keepCallout === "boolean" ? input.keepCallout : undefined,
      variationDesc: typeof input.variationDesc === "string" ? input.variationDesc : "",
      scopeArea: typeof input.scopeArea === "string" ? input.scopeArea : "",
      depositObjective: typeof input.depositObjective === "string" ? input.depositObjective : "",
      conditions: strings(input.conditions),
    });
    if (result.body.ok && (result.body.status === "created" || result.body.status === "exists")) {
      const created = result.body;
      scheduleBillingTee(() => runBillingTee({
        env: process.env,
        job: {
          title: typeof input.title === "string" ? input.title : "",
          address: typeof input.address === "string" ? input.address : "",
          phone: typeof input.phone === "string" ? input.phone : "",
          isTest: created.isTest,
        },
        doc: {
          kind: "invoice",
          business,
          jobId,
          invoiceType: type,
          sections: {
            primaryObjective: typeof input.primaryObjective === "string" ? input.primaryObjective : "",
            tasks: tasks(input.tasks),
            recommendation: typeof input.recommendation === "string" ? input.recommendation : "",
            notesMode: isNotesMode(input.notesMode) ? input.notesMode : "remove",
            notesText: typeof input.notesText === "string" ? input.notesText : "",
            qaBox: isQaChoice(input.qaBox) ? input.qaBox : "keep",
            amountLayout: isAmountLayout(input.amountLayout) ? input.amountLayout : "combined",
            labourLabel: typeof input.labourLabel === "string" ? input.labourLabel : "",
            keepCallout: typeof input.keepCallout === "boolean" ? input.keepCallout : undefined,
            variationDesc: typeof input.variationDesc === "string" ? input.variationDesc : "",
            scopeArea: typeof input.scopeArea === "string" ? input.scopeArea : "",
            depositObjective: typeof input.depositObjective === "string" ? input.depositObjective : "",
            conditions: strings(input.conditions),
          },
          makeHookUsed: true,
          note: created.invoiceNumber,
        },
      }));
    }
    return jobsJson(result.body, result.status);
  }
  return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
}
