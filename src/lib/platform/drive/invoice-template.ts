import type { InvoiceTask } from "@/lib/jobs-app/invoice";
import type { Query } from "@/lib/jobs/queries";
import { refreshInvoiceRecord } from "@/lib/platform/billing/invoice-doc";
import {
  amountSuggestion,
  draftInvoiceFolder,
  generalDueDate,
  generalInvoiceFileName,
  generalInvoiceTemplate,
  invoiceFillRequests,
  invoiceModuleDeletes,
  invoiceModulesOff,
  melbourneIssueDate,
  withoutMoney,
  type InvoiceDocEdit,
  type InvoiceModules,
  type TextReplace,
} from "@/lib/platform/billing/invoice-copy";
import type { BillingBusiness } from "@/lib/platform/billing/types";

/** Copies the General template into Draft. The original file is not updated. */
export async function copyGeneralTemplate(input: {
  token: string;
  business: BillingBusiness;
  name: string;
  fetchImpl: typeof fetch;
}): Promise<{ id: string; name: string }> {
  const templateId = generalInvoiceTemplate[input.business];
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
  amountEx: string;
  token: string | null;
  query: Query | null;
  branchId: string;
  env: object;
  fetchImpl: typeof fetch;
  now?: Date;
  allocate?: (query: Query) => Promise<string | null>;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const suggestion = amountSuggestion(input.amountEx);
  if (input.type !== "general") {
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
        isTest: true,
        amountSuggestion: suggestion,
        message: "A TEST job copies the General template only. Make was not called.",
      },
    };
  }
  const requested = input.invoiceNumber.trim();
  if (/^EMB_INV_|^EMP_INV_|^EMB_CN_|^EMP_CN_/i.test(requested)) {
    return { status: 403, body: { ok: false, status: "skipped", message: "A real invoice number was left unchanged. The template was not copied." } };
  }
  if (input.query) {
    const existing = await input.query<{ doc_id: string; number: string | null }>(
      `SELECT sections->>'docId' AS doc_id, number FROM platform.billing_docs WHERE job_id = $1 AND kind = 'invoice' AND coalesce(sections->>'docId', '') <> '' ORDER BY created_at DESC LIMIT 1`,
      [input.jobId],
    ).catch(() => []);
    const found = existing[0];
    if (found?.doc_id) {
      return {
        status: 200,
        body: {
          ok: true,
          status: "exists",
          invoicePageId: "",
          notionUrl: "",
          invoiceNumber: (found.number ?? requested).trim(),
          docId: found.doc_id,
          docUrl: `https://docs.google.com/document/d/${found.doc_id}`,
          templateCheck: "",
          isTest: true,
          amountSuggestion: suggestion,
          message: "This job already has an invoice Doc. A second copy was not made.",
        },
      };
    }
  }
  let invoiceNumber = /^TEST_INV_S\d+$/.test(requested) ? requested : "";
  if (!invoiceNumber && input.query && input.allocate) invoiceNumber = (await input.allocate(input.query)) ?? "";
  if (!/^TEST_INV_S\d+$/.test(invoiceNumber)) {
    return { status: 503, body: { ok: false, message: "A TEST invoice number was not available. The template was not copied." } };
  }
  if (!input.token) {
    return { status: 503, body: { ok: false, message: "Drive is not connected. The template was not copied." } };
  }
  const issueDate = melbourneIssueDate(input.now ?? new Date());
  const dueDate = generalDueDate(issueDate);
  const name = generalInvoiceFileName({ number: invoiceNumber, address: input.address, issueDate, business: input.business });
  const copied = await copyGeneralTemplate({ token: input.token, business: input.business, name, fetchImpl: input.fetchImpl });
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
  });
  let written = true;
  try {
    const doc = await invoiceDocJson(input.token, copied.id, input.fetchImpl);
    const deletes = invoiceModuleDeletes(doc, modules);
    await writeInvoiceCopy({ token: input.token, docId: copied.id, requests, deletes, fetchImpl: input.fetchImpl });
  } catch {
    written = false;
  }
  const docUrl = `https://docs.google.com/document/d/${copied.id}`;
  if (input.query) {
    await refreshInvoiceRecord({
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
        docUrl,
      },
    }).catch(() => undefined);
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
      isTest: true,
      amountSuggestion: suggestion,
      message: written
        ? `Copied the General template into Draft as ${name}. Amounts are left blank.${suggestionNote}`
        : `Copied the General template into Draft as ${name}. The wording was not written. Amounts are left blank.${suggestionNote}`,
    },
  };
}
