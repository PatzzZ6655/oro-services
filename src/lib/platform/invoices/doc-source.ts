import {openN2FinancialScope,readN2InvoiceList,assertN2LegacyFinancialJobWrite,assertN2LegacyFinancialChildWrite} from "@/lib/platform/cutover/n2-financial-view";
import { notionInvoiceFileProperties, notionSentInvoiceProperties } from "@/lib/platform/invoices/sent-status";
import { invoiceDocProperty } from "@/lib/platform/real-switch";
import type { InvoiceBusiness } from "@/lib/platform/invoices/numbering";
import { invoicePageForNumber, invoicePdfFields, invoiceTypeFromNotion, matchingUnsentDraft, notionDraftProperties, type NotionInvoiceRow } from "@/lib/platform/invoices/notion-draft";
import { platformSources } from "@/lib/platform/catalog";
import { writeInvoiceWithLifecycle } from "@/lib/platform/invoices/lifecycle-write";
import { loadOwnedInvoicePointers } from "./owned-invoice-pointers";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { invoiceKindFrom } from "./recent";

const notionVersion = "2025-09-03";

const invoiceSources = {
  emoro: "51b12b54-f7c5-4609-9448-536d94d98780",
  emporo: "d4e91037-f9ca-82ce-891a-87e75d0b6490",
} as const;

function plain(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const parts = (value as { rich_text?: unknown }).rich_text;
  if (!Array.isArray(parts)) return "";
  return parts.map((part) => (part && typeof part === "object" && typeof (part as { plain_text?: unknown }).plain_text === "string" ? (part as { plain_text: string }).plain_text : "")).join("").trim();
}

/** The Doc ID on the invoice page with this number. A different invoice on the job is ignored. */
export async function readNotionInvoiceDoc(input: {
  business: InvoiceBusiness;
  jobId: string;
  type: string;
  number: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<{ pageId: string; docId: string }> {
  const scope=await openN2FinancialScope({jobId:input.jobId,business:input.business});if(scope){const rows=await readN2InvoiceList(scope);const row=rows.find(x=>x.invoiceNumber===input.number);return {pageId:row?.id??"",docId:row?.docId??""}}
  const owned = neonOnlyOn() ? await listOwnedInvoicesForJob(input) : null;
  if (neonOnlyOn() && !owned) throw Error("Owned invoice identity unavailable");
  const rows = owned ?? await queryNotionInvoicePages(input);
  if (!rows) return { pageId: "", docId: "" };
  const found = invoicePageForNumber(rows, input.number);
  if (!("page" in found)) return { pageId: "", docId: "" };
  return { pageId: found.page.pageId, docId: found.page.docId };
}

/** Writes one Doc ID back onto the Notion invoice. It does not copy a template. */
export async function writeNotionInvoiceDoc(input: {
  pageId: string;
  type: string;
  docId: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<boolean> {
  if (!input.pageId || !input.docId.trim()) return false;
  await assertN2LegacyFinancialChildWrite({kind:"invoice",pageId:input.pageId,fetchImpl:input.fetchImpl,token:input.token});
  const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
  const opened = await openBillingQuery().catch(() => null);
  if (opened) {
    const jobs = await opened.query<{ job_id: string | null }>(
      `SELECT job_id FROM platform.invoices WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '') LIMIT 1`,
      [input.pageId],
    ).catch(() => []);
    const jobId = jobs[0]?.job_id ?? "";
    const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
    if (jobId && await neonOwnsJobId(jobId)) {
      const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
      await enqueueNotionBackup({
        kind: "invoice",
        notionId: input.pageId,
        payload: { properties: { [invoiceDocProperty(input.type)]: { rich_text: [{ text: { content: input.docId.trim() } }] } } },
        query: opened.query,
      });
      return true;
    }
  }
  if (!input.token) return false;
  const response = await input.fetchImpl(`https://api.notion.com/v1/pages/${input.pageId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ properties: { [invoiceDocProperty(input.type)]: { rich_text: [{ text: { content: input.docId.trim() } }] } } }),
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
}

/**
 * Writes the sent status and the issue date. Reminder Date is Issue Date plus 45 days
 * in Notion, so it is not patched. reminder send is left as it is.
 */
export async function writeNotionInvoiceSent(input: {
  business: InvoiceBusiness;
  jobId: string;
  type: string;
  number: string;
  issueDate: string;
  token: string;
  fetchImpl: typeof fetch;
  files?: { pdfUrl?: string; pdfId?: string; docId?: string };
  /** False writes the file and issue date and leaves Status as Draft. */
  markSent?: boolean;
}): Promise<{ ok: boolean; pageId: string; created: boolean; message: string }> {
  const failed = (message: string) => ({ ok: false, pageId: "", created: false, message });
  try{await assertN2LegacyFinancialJobWrite({jobId:input.jobId,business:input.business})}catch{return failed("Historical job requires financial action review. Nothing was changed.")}
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(input.jobId)) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return failed("The own database is not connected. The invoice was not updated.");
    const rows = await listNotionInvoicesForJob(input);
    const found = invoicePageForNumber(rows, input.number);
    if ("error" in found) return failed(found.error);
    let pageId = "page" in found ? found.page.pageId : "";
    let created = false;
    if (!pageId) {
      pageId = crypto.randomUUID();
      created = true;
      const links = await opened.query<{ customer_id: string | null; property_id: string | null }>(
        `SELECT customer_id, property_id FROM platform.jobs WHERE replace(notion_id, '-', '') = replace($1, '-', '') LIMIT 1`,
        [input.jobId],
      ).catch(() => []);
      await enqueueNotionBackup({
        kind: "invoice",
        business: input.business,
        notionId: pageId,
        payload: {
          create: {
            dataSourceId: invoiceSources[input.business],
            localId: pageId,
            properties: notionDraftProperties({
              number: input.number,
              jobId: input.jobId,
              type: input.type,
              docId: input.files?.docId ?? "",
              amountEx: "",
              customerId: links[0]?.customer_id ?? "",
              propertyId: links[0]?.property_id ?? "",
            }),
          },
          number: input.number,
        },
        subject: { number: input.number },
        query: opened.query,
      });
    }
    const status = input.markSent === false ? "Draft" : "Sent";
    try {
      const written = await writeInvoiceWithLifecycle({
        query: opened.query,
        notionId: pageId,
        business: input.business,
        status,
        paidDate: null,
        source: "native_sent",
        invoiceNumber: input.number,
        jobId: input.jobId,
        invoiceType: input.type,
        issueDate: input.issueDate,
        mode: "upsert",
        legacyWrite: async (resolvedNotionId, query) => {
          await query(
            `INSERT INTO platform.invoices (notion_id, business, invoice_number, job_id, status, invoice_type, issue_date)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (notion_id) DO UPDATE SET
               status = CASE
                 WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.status
                 WHEN lower(coalesce(platform.invoices.status, '')) LIKE 'paid%' OR coalesce(platform.invoices.paid_date, '') <> '' THEN platform.invoices.status
                 ELSE EXCLUDED.status
               END,
               issue_date = CASE
                 WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.issue_date
                 WHEN lower(coalesce(platform.invoices.status, '')) LIKE 'paid%' OR coalesce(platform.invoices.paid_date, '') <> '' THEN platform.invoices.issue_date
                 ELSE EXCLUDED.issue_date
               END,
               invoice_type = CASE
                 WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.invoice_type
                 ELSE EXCLUDED.invoice_type
               END
             WHERE coalesce(platform.invoices.business, '') = '' OR platform.invoices.business = EXCLUDED.business
             RETURNING notion_id, business`,
            [resolvedNotionId, input.business, input.number, input.jobId, status, input.type, input.issueDate],
          );
        },
      });
      if (!written.ok && written.action === "keep") {
        return failed("The invoice copy was not saved.");
      }
    } catch {
      console.error("invoice copy write failed", { business: input.business, number: input.number });
      return failed("The invoice copy was not saved.");
    }
    await enqueueNotionBackup({
      kind: "invoice",
      business: input.business,
      notionId: pageId,
      payload: {
        properties: input.markSent === false
          ? notionInvoiceFileProperties(input.type, input.issueDate, input.files)
          : notionSentInvoiceProperties(input.type, input.issueDate, input.files),
        number: input.number,
      },
      subject: { number: input.number },
      query: opened.query,
    });
    return { ok: true, pageId, created, message: "" };
  }
  if (!input.token) return failed("Notion is not connected. The invoice page was not updated.");
  const rows = await queryNotionInvoicePages(input);
  if (!rows) return failed("The invoice page could not be read. Nothing else was written.");
  const found = invoicePageForNumber(rows, input.number);
  if ("error" in found) return failed(found.error);
  let pageId = "page" in found ? found.page.pageId : "";
  let created = false;
  if (!pageId) {
    pageId = await ensureNotionInvoiceDraft({
      business: input.business,
      jobId: input.jobId,
      type: input.type,
      number: input.number,
      docId: input.files?.docId ?? "",
      amountEx: "",
      pageId: "",
      token: input.token,
      fetchImpl: input.fetchImpl,
    });
    created = true;
    if (!pageId) return failed("The invoice page could not be created. Nothing else was written.");
  }
  const response = await input.fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({
      properties: input.markSent === false
        ? notionInvoiceFileProperties(input.type, input.issueDate, input.files)
        : notionSentInvoiceProperties(input.type, input.issueDate, input.files),
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return { ok: false, pageId, created, message: "The invoice page was not updated." };
  return { ok: true, pageId, created, message: "" };
}

function titleOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const title = (value as { title?: unknown }).title;
  if (!Array.isArray(title)) return "";
  return title.map((part) => (part && typeof part === "object" && typeof (part as { plain_text?: unknown }).plain_text === "string" ? (part as { plain_text: string }).plain_text : "")).join("").trim();
}

function selectOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const select = (value as { select?: unknown }).select;
  if (!select || typeof select !== "object") return "";
  const name = (select as { name?: unknown }).name;
  return typeof name === "string" ? name : "";
}

function relationOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const relation = (value as { relation?: unknown }).relation;
  if (!Array.isArray(relation)) return "";
  const first = relation[0];
  return first && typeof first === "object" && typeof (first as { id?: unknown }).id === "string" ? (first as { id: string }).id : "";
}

function dateStart(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const start = (value as { date?: { start?: unknown } }).date?.start;
  return typeof start === "string" ? start.slice(0, 10) : "";
}

function rowOf(page: { id?: unknown; properties?: Record<string, unknown> }): NotionInvoiceRow | null {
  if (typeof page.id !== "string" || !page.id) return null;
  const properties = page.properties ?? {};
  const invoiceType = invoiceTypeFromNotion(selectOf(properties["Invoice Type"]));
  return {
    pageId: page.id,
    number: titleOf(properties["Invoice ID"]),
    status: selectOf(properties.Status),
    invoiceType,
    docId: plain(properties[invoiceDocProperty(invoiceType)]),
    pdfId: plain(properties[invoicePdfFields(invoiceType).id]),
    paidDate: dateStart(properties["Paid Date"]),
  };
}

type InvoicePageQuery = {
  business: InvoiceBusiness;
  jobId: string;
  token: string;
  fetchImpl: typeof fetch;
};

function relationNeedles(jobPageId: string): string[] {
  const trimmed = jobPageId.trim();
  const compact = trimmed.replace(/-/g, "").toLowerCase();
  const dashed = /^[0-9a-f]{32}$/.test(compact)
    ? `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`
    : trimmed;
  return [...new Set([dashed, compact, trimmed].filter(Boolean))];
}

function samePage(left: string, right: string): boolean {
  return left.replace(/-/g, "").toLowerCase() === right.replace(/-/g, "").toLowerCase();
}

async function queryInvoiceSource(input: InvoicePageQuery, body: Record<string, unknown>): Promise<{ pages: { id?: unknown; properties?: Record<string, unknown> }[]; cursor: string; more: boolean } | null> {
  const response = await input.fetchImpl(`https://api.notion.com/v1/data_sources/${invoiceSources[input.business]}/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return null;
  const json = (await response.json()) as { results?: { id?: unknown; properties?: Record<string, unknown> }[]; has_more?: unknown; next_cursor?: unknown };
  const cursor = typeof json.next_cursor === "string" ? json.next_cursor : "";
  return { pages: json.results ?? [], cursor, more: json.has_more === true && Boolean(cursor) };
}

function linkedToJob(properties: Record<string, unknown> | undefined, needles: readonly string[]): boolean {
  const relation = properties?.Job;
  if (!relation || typeof relation !== "object") return false;
  const rows = (relation as { relation?: { id?: string }[] }).relation;
  if (!Array.isArray(rows)) return false;
  return rows.some((item) => {
    const id = item.id;
    return typeof id === "string" && needles.some((needle) => samePage(id, needle));
  });
}

async function invoicesForRelation(input: InvoicePageQuery, jobId: string): Promise<NotionInvoiceRow[] | null> {
  const pages: NotionInvoiceRow[] = [];
  let cursor = "";
  for (let page = 0; page < 5; page += 1) {
    const listed = await queryInvoiceSource(input, {
      page_size: 100,
      filter: { property: "Job", relation: { contains: jobId } },
      ...(cursor ? { start_cursor: cursor } : {}),
    });
    if (!listed) return null;
    pages.push(...listed.pages.flatMap((item) => {
      const row = rowOf(item);
      return row ? [row] : [];
    }));
    if (!listed.more) break;
    cursor = listed.cursor;
  }
  return pages;
}

/** Newest invoices whose Job relation matches, when the filtered query misses the link. */
async function recentInvoicesForJob(input: InvoicePageQuery): Promise<NotionInvoiceRow[] | null> {
  const needles = relationNeedles(input.jobId);
  const pages: NotionInvoiceRow[] = [];
  let cursor = "";
  for (let page = 0; page < 3; page += 1) {
    const listed = await queryInvoiceSource(input, {
      page_size: 100,
      sorts: [{ timestamp: "created_time", direction: "descending" }],
      ...(cursor ? { start_cursor: cursor } : {}),
    });
    if (!listed) return null;
    for (const item of listed.pages) {
      if (!linkedToJob(item.properties, needles)) continue;
      const row = rowOf(item);
      if (row) pages.push(row);
    }
    if (!listed.more) break;
    cursor = listed.cursor;
  }
  return pages;
}

/** Every invoice page linked to this job. Null means the read failed, so nothing is guessed. */
async function queryNotionInvoicePages(input: InvoicePageQuery): Promise<NotionInvoiceRow[] | null> {
  if (!input.token || !input.jobId.trim()) return [];
  for (const id of relationNeedles(input.jobId)) {
    const found = await invoicesForRelation(input, id);
    if (found === null) continue;
    if (found.length > 0) return found;
  }
  return recentInvoicesForJob(input);
}

async function listOwnedInvoicesForJob(input: { business: InvoiceBusiness; jobId: string; type: string }): Promise<NotionInvoiceRow[] | null> {
  const onlyNeon = neonOnlyOn();
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (!onlyNeon && !(await neonOwnsJobId(input.jobId))) return null;
  const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) {
    if (onlyNeon) throw Error("Owned invoice database unavailable");
    return [];
  }
  let jobId = input.jobId;
  if (onlyNeon) {
    const { testBranchId } = await import("@/lib/platform/automations/types");
    if (opened.branch !== testBranchId) throw Error("Owned invoice database identity unavailable");
    const { resolveN1Owner } = await import("@/lib/platform/cutover/n1-ownership");
    const owner = await resolveN1Owner({ jobId, business: input.business, query: opened.query, mode: "read" });
    if (owner.source !== "neon") throw Error("Owned invoice job identity unavailable");
    jobId = owner.id;
  }
  const rows = await opened.query<{
    notion_id: string;
    invoice_number: string;
    status: string | null;
    invoice_type: string | null;
    paid_date: string | null;
  }>(
    `SELECT notion_id, invoice_number, status, invoice_type, paid_date
     FROM platform.invoices
     WHERE business = $1 AND replace(coalesce(job_id, ''), '-', '') = replace($2, '-', '')
       AND coalesce(inactive,false)=false
       AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_S%'`,
    [input.business, jobId],
  ).catch((error) => { if (onlyNeon) throw error; return []; });
  const pointers = onlyNeon ? await loadOwnedInvoicePointers(opened.query, input.business, rows) : new Map<string, {docId:string;pdfId:string}>();
  const wanted = input.type.trim().toLowerCase();
  return rows.flatMap((row) => {
    const invoiceType = onlyNeon ? invoiceKindFrom(row.invoice_type ?? "",row.invoice_number).kind : (row.invoice_type ?? "").trim();
    if (wanted && invoiceType.toLowerCase() !== wanted && invoiceTypeFromNotion(invoiceType) !== wanted) return [];
    return [{
      pageId: row.notion_id,
      number: row.invoice_number,
      status: row.status ?? "",
      invoiceType,
      docId: pointers.get(row.notion_id)?.docId ?? "",
      pdfId: pointers.get(row.notion_id)?.pdfId ?? "",
      paidDate: row.paid_date ?? "",
    }];
  });
}

/** Invoice pages already linked to this job. Post-cutoff jobs are read from the own database. */
export async function listNotionInvoicesForJob(input: {
  business: InvoiceBusiness;
  jobId: string;
  type: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<NotionInvoiceRow[]> {
  const scope=await openN2FinancialScope({jobId:input.jobId,business:input.business});if(scope){const rows=await readN2InvoiceList(scope);const wanted=input.type.trim().toLowerCase();return rows.filter(row=>!wanted||row.invoiceType.toLowerCase()===wanted||invoiceTypeFromNotion(row.invoiceType)===wanted).map(row=>({pageId:row.id,number:row.invoiceNumber,status:row.status,invoiceType:row.invoiceType,docId:row.docId,pdfId:row.pdfId,paidDate:row.paidAt==="paid"?"":row.paidAt}))}
  const owned = await listOwnedInvoicesForJob(input);
  if (owned) return owned;
  if (neonOnlyOn()) throw Error("Owned invoice identity unavailable");
  return (await queryNotionInvoicePages(input)) ?? [];
}

export async function findNotionInvoiceDraft(input: {
  business: InvoiceBusiness;
  jobId: string;
  type: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<NotionInvoiceRow | null> {
  const rows = await listNotionInvoicesForJob(input);
  return matchingUnsentDraft(rows, input.type || "general");
}

async function readJobInvoiceLinks(jobId: string, token: string, fetchImpl: typeof fetch): Promise<{ customerId: string; propertyId: string }> {
  if (!token || !jobId.trim()) return { customerId: "", propertyId: "" };
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${jobId}`, {
    headers: { authorization: `Bearer ${token}`, "notion-version": notionVersion },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return { customerId: "", propertyId: "" };
  const json = (await response.json()) as { properties?: Record<string, unknown> };
  const properties = json.properties ?? {};
  return {
    customerId: relationOf(properties.Customer),
    propertyId: relationOf(properties.Property) || relationOf(properties["Properties (Plumbing)"]),
  };
}

/** Creates the invoice page as Draft, or writes the Doc ID onto the draft that is already there. */
export async function ensureNotionInvoiceDraft(input: {
  business: InvoiceBusiness;
  jobId: string;
  type: string;
  number: string;
  docId: string;
  amountEx: string;
  pageId: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<string> {
  await assertN2LegacyFinancialJobWrite({jobId:input.jobId,business:input.business});
  // Native invoice creation has already persisted the draft Doc in billing_docs.
  // There is no external page to create or patch once Notion is retired.
  if (neonOnlyOn()) return "";
  if(input.pageId)await assertN2LegacyFinancialChildWrite({kind:"invoice",pageId:input.pageId,jobId:input.jobId,business:input.business,fetchImpl:input.fetchImpl,token:input.token});
  if (!input.token || !input.number.trim()) return "";
  if (input.pageId) {
    if (!input.docId.trim()) return input.pageId;
    const response = await input.fetchImpl(`https://api.notion.com/v1/pages/${input.pageId}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
      body: JSON.stringify({ properties: { [invoiceDocProperty(input.type)]: { rich_text: [{ type: "text", text: { content: input.docId.trim() } }] } } }),
      signal: AbortSignal.timeout(20_000),
    });
    return response.ok ? input.pageId : "";
  }
  const links = await readJobInvoiceLinks(input.jobId, input.token, input.fetchImpl);
  const response = await input.fetchImpl("https://api.notion.com/v1/pages", {
    method: "POST",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({
      parent: { type: "data_source_id", data_source_id: platformSources[input.business].invoices },
      properties: notionDraftProperties({
        number: input.number,
        jobId: input.jobId,
        type: input.type,
        docId: input.docId,
        amountEx: input.amountEx,
        customerId: links.customerId,
        propertyId: links.propertyId,
      }),
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return "";
  const json = (await response.json()) as { id?: unknown };
  return typeof json.id === "string" ? json.id : "";
}
