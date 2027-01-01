import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import type { InvoiceTask } from "@/lib/jobs-app/invoice";
import type { Query } from "@/lib/jobs/queries";
import { billingShadowEnabled } from "@/lib/platform/billing/gate";
import { refreshInvoiceRecord } from "@/lib/platform/billing/invoice-doc";
import { quoteAcceptance, reusableShadowInvoiceNumber } from "@/lib/platform/billing/quote-store";
import {
  amountSuggestion,
  depositProjectExFromText,
  draftInvoiceFolder,
  generalInvoiceFileName,
  invoiceFillRequests,
  invoiceRecordDueDate,
  invoiceTemplateId,
  invoiceTypeChoice,
  nextInvoiceNumber,
  invoiceModuleDeletes,
  invoiceModulesOff,
  melbourneIssueDate,
  quotedExGst,
  stageScheduleFromEx,
  withoutMoney,
  type InvoiceDocEdit,
  type InvoiceModules,
  type StageSchedule,
  type TextReplace,
} from "@/lib/platform/billing/invoice-copy";
import { listNotionInvoicesForJob } from "@/lib/platform/invoices/doc-source";
import { findJobQuotes, googleDocPlainText } from "@/lib/jobs-app/quote-doc";
import type { BillingBusiness } from "@/lib/platform/billing/types";
import { extractA9DocsText } from "@/lib/platform/invoices/a9-document-content";
import { assertA10PaymentIdentity, a10PostFillLayoutEdits, a10TemplateDocForbidden, selectA10Template, verifyA10DraftCopy, verifyA10ExistingDraft, verifyA10Template } from "@/lib/platform/invoices/a10-production-template";

/** Copies one template into Draft. The original file is not updated. */
export async function copyGeneralTemplate(input: {
  token: string;
  business: BillingBusiness;
  name: string;
  fetchImpl: typeof fetch;
  templateId?: string;
}): Promise<{ id: string; name: string }> {
  const templateId = input.templateId || invoiceTemplateId(input.business, "general");
  const response = await input.fetchImpl(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(templateId)}/copy?supportsAllDrives=true&fields=id,name`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: input.name, parents: [draftInvoiceFolder[input.business]] }),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) throw new Error("The invoice template was not copied.");
  const saved = (await response.json()) as { id?: unknown; name?: unknown };
  if (typeof saved.id !== "string" || !saved.id || saved.id === templateId) throw new Error("The invoice template was not copied.");
  return { id: saved.id, name: typeof saved.name === "string" ? saved.name : input.name };
}

export async function invoiceDocJson(token: string, docId: string, fetchImpl: typeof fetch): Promise<unknown> {
  const response = await fetchImpl(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The invoice copy could not be read.");
  return response.json();
}

export async function invoiceDocBatch(token: string, docId: string, requests: readonly unknown[], fetchImpl: typeof fetch, revisionId?: string): Promise<void> {
  if (requests.length === 0) return;
  const response = await fetchImpl(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ requests, ...(revisionId ? {writeControl:{requiredRevisionId:revisionId}} : {}) }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The invoice copy could not be updated.");
}

function invoicePaid(status: string, paidAt: string): boolean {
  return Boolean(paidAt.trim()) || /^Paid\b/i.test(status);
}

/** Quote total first, then the deposit Doc's project total. Missing data stays blank. */
export async function loadStageSchedule(input: {
  business: BillingBusiness;
  jobId: string;
  kind: string;
  quoteEx?: string;
  driveToken?: string | null;
  notionToken?: string;
  invoices?: readonly { type: string; paidAt?: string }[];
  query?: Query | null;
  fetchImpl: typeof fetch;
}): Promise<StageSchedule | null> {
  if (input.kind !== "stage1" && input.kind !== "stage2") return null;
  let project = quotedExGst(input.quoteEx ?? "");
  if (!project && input.query) {
    const acceptance = await quoteAcceptance(input.query, input.jobId).catch(() => null);
    project = quotedExGst(acceptance?.quote?.amount ?? "");
  }
  const notionToken = input.notionToken?.trim() ?? "";
  const pages = notionToken || neonOnlyOn()
    ? await listNotionInvoicesForJob({ business: input.business, jobId: input.jobId, type: "", token: notionToken, fetchImpl: input.fetchImpl }).catch(() => [])
    : [];
  if (!project) {
    const quotes = await findJobQuotes(input.business, input.jobId, input.fetchImpl).catch(() => []);
    project = quotes.map((quote) => quotedExGst(quote.quotedEx ?? "")).find(Boolean) ?? "";
  }
  const driveToken = input.driveToken?.trim() ?? "";
  if (!project && driveToken) {
    const deposit = pages.find((page) => page.invoiceType === "deposit" && page.docId);
    if (deposit) {
      const response = await input.fetchImpl(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(deposit.docId)}`, {
        headers: { authorization: `Bearer ${driveToken}` },
        signal: AbortSignal.timeout(20_000),
      }).catch(() => null);
      if (response?.ok) project = depositProjectExFromText(googleDocPlainText(await response.json()));
    }
  }
  const rows = input.invoices ?? [];
  return stageScheduleFromEx(project, input.kind, {
    deposit: pages.some((page) => page.invoiceType === "deposit" && invoicePaid(page.status, "")) || rows.some((row) => row.type === "deposit" && invoicePaid("", row.paidAt ?? "")),
    stage1: pages.some((page) => page.invoiceType === "stage1" && invoicePaid(page.status, "")) || rows.some((row) => row.type === "stage1" && invoicePaid("", row.paidAt ?? "")),
  });
}

/** Deletes unticked modules, then fills the copy. The template file is not updated. */
export async function writeInvoiceCopy(input: { token: string; docId: string; requests: readonly TextReplace[]; deletes: readonly InvoiceDocEdit[]; fetchImpl: typeof fetch }): Promise<void> {
  await invoiceDocBatch(input.token, input.docId, input.deletes, input.fetchImpl);
  await invoiceDocBatch(input.token, input.docId, input.requests, input.fetchImpl);
}

export async function createTestGeneralInvoice(input: {
  business: BillingBusiness;
  jobId: string;
  title: string;
  address: string;
  customerName: string;
  invoiceNumber: string;
  type: string;
  primaryObjective: string;
  tasks: readonly InvoiceTask[];
  recommendation: string;
  notesMode: string;
  notesText: string;
  modules?: InvoiceModules;
  scopeArea?: string;
  amountEx: string;
  stage?: StageSchedule | null;
  token: string | null;
  query: Query | null;
  branchId: string;
  env: object;
  fetchImpl: typeof fetch;
  now?: Date;
  allocate?: (query: Query) => Promise<string | null>;
  liveNumber?: string;
  existingDocId?: string;
  reuseNumber?: string;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const suggestion = amountSuggestion(input.amountEx);
  const selection = selectA10Template({ business: input.business, kind: input.type, realInvoice: Boolean(input.liveNumber?.trim()), env: input.env });
  if (selection.mode === "blocked") return { status: 503, body: { ok: false, message: selection.reason } };
  const templateId = selection.docId;
  const label = input.type === "stage1" ? "Stage 1" : input.type === "stage2" ? "Stage 2" : input.type === "final" ? "Final" : input.type === "deposit" ? "Deposit" : "General";
  if (!invoiceTypeChoice(input.type, templateId ? { id: templateId, name: `${label} Tax Invoice` } : null).available) {
    return {
      status: 200,
      body: {
        ok: true,
        status: "skipped",
        invoicePageId: "",
        notionUrl: "",
        invoiceNumber: "",
        docUrl: "",
        templateCheck: "",
        isTest: !(input.liveNumber ?? "").trim(),
        amountSuggestion: suggestion,
        message: `The ${label} template was not found. Nothing was copied.`,
      },
    };
  }
  const requested = input.invoiceNumber.trim();
  const liveNumber = (input.liveNumber ?? "").trim();
  if (!liveNumber && /^EMB_INV_|^EMP_INV_|^EMB_CN_|^EMP_CN_/i.test(requested)) {
    return { status: 403, body: { ok: false, status: "skipped", message: "A real invoice number was left unchanged. The template was not copied." } };
  }
  if (liveNumber && !((input.business === "emoro" && /^EMB_INV_\d+$/.test(liveNumber)) || (input.business === "emporo" && /^EMP_INV_\d+$/.test(liveNumber)))) {
    return { status: 403, body: { ok: false, message: "The real invoice number does not match this company. The template was not copied." } };
  }
  if (selection.mode === "v4") {
    const existing = (input.existingDocId ?? "").trim();
    if (existing && a10TemplateDocForbidden(existing, input.env)) return { status: 409, body: { ok: false, message: "A protected template cannot be reused as a draft." } };
    try {
      if (existing) await verifyA10ExistingDraft({ docId:existing, expectedParentId:draftInvoiceFolder[input.business], token:input.token??"", fetchImpl:input.fetchImpl, env:input.env });
      else await verifyA10Template(selection.template, input.token ?? "", input.fetchImpl);
    } catch { return { status: 503, body: { ok: false, message: "The V4 template or existing draft could not be verified. Nothing was copied." } }; }
  }
  const taken = input.query
    ? await input.query<{ number: string | null }>(
      `SELECT number FROM platform.billing_docs WHERE replace(job_id, '-', '') = replace($1, '-', '') AND kind = 'invoice'`,
      [input.jobId],
    ).catch(() => [])
    : [];
  const numbers = taken.map((row) => row.number ?? "");
  const reuse = input.reuseNumber ?? "";
  let invoiceNumber = liveNumber || nextInvoiceNumber(requested, numbers, "", reuse);
  if (!invoiceNumber && input.query) {
    const gap = await reusableShadowInvoiceNumber(input.query);
    invoiceNumber = nextInvoiceNumber(requested, numbers, gap, reuse);
  }
  if (!invoiceNumber && input.query && input.allocate) {
    const allocated = (await input.allocate(input.query)) ?? "";
    invoiceNumber = nextInvoiceNumber(requested, numbers, allocated, reuse);
  }
  if (!liveNumber && !/^TEST_INV_S\d+$/.test(invoiceNumber)) {
    return { status: 503, body: { ok: false, message: "A TEST invoice number was not available. The template was not copied." } };
  }
  const keptEarly = (input.existingDocId ?? "").trim();
  const token = input.token ?? "";
  if (!token && !keptEarly) {
    return { status: 503, body: { ok: false, message: "Drive is not connected. The template was not copied." } };
  }
  const issueDate = melbourneIssueDate(input.now ?? new Date());
  const dueDate = invoiceRecordDueDate(input.type, issueDate);
  const name = generalInvoiceFileName({ number: invoiceNumber, address: input.address, issueDate, business: input.business });
  const kept = (input.existingDocId ?? "").trim();
  const copied = kept
    ? { id: kept }
    : await copyGeneralTemplate({ token, business: input.business, name, templateId, fetchImpl: input.fetchImpl });
  if (!kept && selection.mode === "v4") {
    try { await verifyA10DraftCopy({ record: selection.template, docId: copied.id, expectedParentId: draftInvoiceFolder[input.business], token, fetchImpl: input.fetchImpl, env: input.env }); }
    catch { return { status: 409, body: { ok: false, message: "The new V4 draft could not be verified. It was not filled or registered." } }; }
  }
  const modules = input.modules ?? invoiceModulesOff;
  const requests = invoiceFillRequests({
    customerName: input.customerName,
    address: input.address,
    invoiceNumber,
    issueDate,
    dueDate,
    primaryObjective: input.primaryObjective,
    tasks: input.tasks,
    recommendation: modules.recommendation ? input.recommendation : "",
    notesMode: input.notesMode,
    notesText: input.notesText,
    keepRecommendation: modules.recommendation,
    keepCustomNote: modules.customNote,
    kind: input.type,
    business: input.business,
    scopeArea: input.scopeArea ?? "",
    stage: input.stage ?? null,
  });
  let written = true;
  if (!kept) {
    try {
      const doc = await invoiceDocJson(token, copied.id, input.fetchImpl);
      const fixedV4Modules = selection.mode === "v4" && !["general","final"].includes(input.type);
      const deletes = fixedV4Modules ? [] : invoiceModuleDeletes(doc, modules, { preservePayment: selection.mode === "v4" });
      await writeInvoiceCopy({ token, docId: copied.id, requests, deletes, fetchImpl: input.fetchImpl });
      if (selection.mode === "v4") {
        const filled = await invoiceDocJson(token, copied.id, input.fetchImpl);
        assertA10PaymentIdentity(selection.template, extractA9DocsText(filled));
        const revision = (filled as {revisionId?:unknown})?.revisionId;
        if (typeof revision !== "string" || !revision) throw new Error("V4 filled draft revision is unavailable.");
        await invoiceDocBatch(token, copied.id, a10PostFillLayoutEdits(filled), input.fetchImpl, revision);
        assertA10PaymentIdentity(selection.template, extractA9DocsText(await invoiceDocJson(token,copied.id,input.fetchImpl)));
      }
    } catch {
      written = false;
    }
  }
  if (!written && selection.mode === "v4") return { status: 409, body: { ok: false, message: "The V4 draft could not be filled. It was not registered." } };
  const docUrl = `https://docs.google.com/document/d/${copied.id}`;
  if (input.query) {
    const saved = await refreshInvoiceRecord({
      query: input.query,
      branchId: input.branchId,
      env: input.env,
      business: input.business,
      jobId: input.jobId,
      title: input.title,
      address: input.address,
      docId: copied.id,
      figures: { invoiceNumber, amountEx: "", amountInc: "", gst: "", dueDate },
      pdfUrl: "",
      wording: {
        primaryObjective: withoutMoney(input.primaryObjective),
        tasks: input.tasks.map((task) => ({ label: withoutMoney(task.label), text: withoutMoney(task.text) })),
        recommendation: withoutMoney(input.recommendation),
        notesText: input.notesMode === "remove" ? "" : withoutMoney(input.notesText),
        amountSuggestion: suggestion,
        customerName: input.customerName,
        invoiceType: input.type,
        issueDate,
        docUrl,
      },
    }).catch(() => null);
    if (billingShadowEnabled(input.env) && (!saved || (!saved.updated && !saved.created))) {
      return { status: 503, body: { ok: false, message: "The invoice record was not saved. Nothing else was changed.", invoiceNumber: "", docId: "" } };
    }
  }
  const suggestionNote = suggestion ? ` Quoted ${suggestion} is a suggestion only.` : "";
  const staged = input.type === "stage1" || input.type === "stage2";
  const filled = Boolean(input.stage);
  const amountNote = staged ? (filled ? " The payment schedule was filled." : " The payment schedule was left blank.") : " Amounts are left blank.";
  return {
    status: 200,
    body: {
      ok: true,
      status: "created",
      invoicePageId: "",
      notionUrl: "",
      invoiceNumber,
      docId: copied.id,
      docUrl,
      templateCheck: "",
      isTest: !liveNumber,
      amountSuggestion: suggestion,
      stageFilled: filled,
      message: written
        ? kept
          ? `The ${label} document is already saved. A new copy was not made.`
          : `Copied the ${label} template into Draft as ${name}.${amountNote}${suggestionNote}`
        : `Copied the ${label} template into Draft as ${name}. The wording was not written.${amountNote}${suggestionNote}`,
    },
  };
}
