import type { InvoiceTask } from "@/lib/jobs-app/invoice";
import type { Query } from "@/lib/jobs/queries";
import { billingShadowEnabled } from "@/lib/platform/billing/gate";
import { refreshInvoiceRecord } from "@/lib/platform/billing/invoice-doc";
import { reusableShadowInvoiceNumber } from "@/lib/platform/billing/quote-store";
import {
  amountSuggestion,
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
  withoutMoney,
  type InvoiceDocEdit,
  type InvoiceModules,
  type TextReplace,
} from "@/lib/platform/billing/invoice-copy";
import type { BillingBusiness } from "@/lib/platform/billing/types";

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

async function invoiceDocJson(token: string, docId: string, fetchImpl: typeof fetch): Promise<unknown> {
  const response = await fetchImpl(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The invoice copy could not be read.");
  return response.json();
}

async function invoiceDocBatch(token: string, docId: string, requests: readonly unknown[], fetchImpl: typeof fetch): Promise<void> {
  if (requests.length === 0) return;
  const response = await fetchImpl(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ requests }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The invoice copy could not be updated.");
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
  const templateId = invoiceTemplateId(input.business, input.type);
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
  });
  let written = true;
  if (!kept) {
    try {
      const doc = await invoiceDocJson(token, copied.id, input.fetchImpl);
      const deletes = invoiceModuleDeletes(doc, modules);
      await writeInvoiceCopy({ token, docId: copied.id, requests, deletes, fetchImpl: input.fetchImpl });
    } catch {
      written = false;
    }
  }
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
      message: written
        ? kept
          ? `The ${label} document is already saved. A new copy was not made.`
          : `Copied the ${label} template into Draft as ${name}. Amounts are left blank.${suggestionNote}`
        : `Copied the ${label} template into Draft as ${name}. The wording was not written. Amounts are left blank.${suggestionNote}`,
    },
  };
}
