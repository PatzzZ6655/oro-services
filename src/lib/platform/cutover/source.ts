import { ownedInvoicePointers, type OwnedInvoicePointer } from "@/lib/platform/invoices/owned-invoice-pointers";
import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import type { DeskDoc } from "@/lib/jobs-app/desk-list";
import { drivePdfUrl, invoiceStatusChip, notionPageUrl, quoteStatusChip, type DocListKind, type DocListRow } from "@/lib/jobs-app/doc-list";
import { invoiceTypeFromNotion } from "@/lib/platform/invoices/notion-draft";
import { notionInvoiceDeskState } from "@/lib/platform/invoices/sent-status";
import { invoiceRecordDueDate } from "@/lib/platform/billing/invoice-copy";
import { quoteValidUntil } from "@/lib/jobs-app/quote-valid";
import type { SmsOpenJob } from "@/lib/sms-reply-jobs";
import { neonOnlyOn, neonPrimaryOn } from "@/lib/platform/cutover/flags";
import { ownDatabaseForCreatedAt } from "@/lib/platform/cutover/cutoff";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";

function sameId(value: string): string {
  return value.replace(/-/g, "").toLowerCase();
}

function stamp(value: string | Date | null | undefined): string {
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : "";
}

async function openCopy(): Promise<Query | null> {
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return null;
  if (opened.branch === productionBranchId || opened.branch.includes(productionBranchId)) return null;
  if (opened.branch && opened.branch !== testBranchId && !opened.branch.includes(testBranchId)) return null;
  return opened.query;
}

/** Neon is the source only when the flag is on and the job was created after the cutoff. Neon-only owns every job. */
export function neonOwnsJob(createdAt: string | Date | null | undefined, env: object = process.env): boolean {
  if (neonOnlyOn(env)) return true;
  return neonPrimaryOn(env) && ownDatabaseForCreatedAt(createdAt);
}

function deskJobKeys(job: SmsOpenJob): string[] {
  const keys = [sameId(job.jobId)];
  const mapped = sameId(job.notionPageId ?? "");
  if (mapped && mapped !== keys[0]) keys.push(mapped);
  return keys.filter(Boolean);
}

/** A mapped copied row never replaces the native job, whatever order the rows arrive in. */
export function preferNativeDeskJobs(jobs: readonly SmsOpenJob[]): SmsOpenJob[] {
  const nativeKeys = new Set<string>();
  for (const job of jobs) {
    if (job.native !== true) continue;
    for (const key of deskJobKeys(job)) nativeKeys.add(key);
  }
  const kept: SmsOpenJob[] = [];
  const seen = new Set<string>();
  for (const job of jobs) {
    if (job.native === true) {
      const id = sameId(job.jobId);
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      kept.push(job);
      continue;
    }
    if (deskJobKeys(job).some((key) => nativeKeys.has(key))) continue;
    kept.push(job);
  }
  return kept;
}

function rememberNeonJob(neonById: Map<string, SmsOpenJob>, job: SmsOpenJob): void {
  for (const key of deskJobKeys(job)) {
    const existing = neonById.get(key);
    if (existing?.native === true && job.native !== true) continue;
    neonById.set(key, job);
  }
}

export function chooseDeskJobs(notionJobs: readonly SmsOpenJob[], neonJobs: readonly SmsOpenJob[], env: object = process.env): SmsOpenJob[] {
  const neon = preferNativeDeskJobs(neonJobs);
  if (neonOnlyOn(env)) return neon;
  if (!neonPrimaryOn(env)) return [...notionJobs];
  const neonById = new Map<string, SmsOpenJob>();
  for (const job of neon) rememberNeonJob(neonById, job);
  const seen = new Set<string>();
  const chosen: SmsOpenJob[] = [];
  for (const job of notionJobs) {
    const key = sameId(job.jobId);
    seen.add(key);
    const copied = neonById.get(key);
    if (copied) {
      for (const copiedKey of deskJobKeys(copied)) seen.add(copiedKey);
    }
    const createdAt = job.createdAt || copied?.createdAt || "";
    chosen.push(copied && (copied.native === true || neonOwnsJob(createdAt, env)) ? copied : job);
  }
  for (const job of neon) {
    if (deskJobKeys(job).some((key) => seen.has(key))) continue;
    if (job.native === true || neonOwnsJob(job.createdAt, env)) chosen.push(job);
  }
  return chosen;
}

type CutoffTodayRow = {
  id: string;
  createdAt?: string | null;
};

export function mergeTodayRowsByCutoff<T extends CutoffTodayRow>(copyRows: readonly T[], notionRows: readonly T[], env: object = process.env): T[] {
  if (neonOnlyOn(env)) return [...copyRows];
  if (!neonPrimaryOn(env)) return [...copyRows];
  const copyById = new Map(copyRows.map((row) => [sameId(row.id), row]));
  const notionById = new Map(notionRows.map((row) => [sameId(row.id), row]));
  const ids = new Set([...copyById.keys(), ...notionById.keys()]);
  const merged: T[] = [];
  for (const id of ids) {
    const copied = copyById.get(id);
    const notion = notionById.get(id);
    const createdAt = notion?.createdAt || copied?.createdAt || "";
    if (neonOwnsJob(createdAt, env) && copied) merged.push(copied);
    else if (notion) merged.push(notion);
    else if (copied) merged.push(copied);
  }
  return merged;
}

function createdAtForJob(jobId: string, createdByJob: ReadonlyMap<string, string>): string {
  return createdByJob.get(sameId(jobId)) ?? "";
}

export function applyCutoffDeskDocs(
  notionDocs: readonly DeskDoc[],
  neonDocs: readonly DeskDoc[],
  createdByJob: ReadonlyMap<string, string>,
  env: object = process.env,
): DeskDoc[] {
  if (neonOnlyOn(env)) return [...neonDocs];
  if (!neonPrimaryOn(env)) return [...notionDocs];
  const neonByNumber = new Map(neonDocs.map((doc) => [`${sameId(doc.jobId)}:${doc.number.trim().toLowerCase()}`, doc]));
  const used = new Set<string>();
  const rows = notionDocs.map((doc) => {
    const key = `${sameId(doc.jobId)}:${doc.number.trim().toLowerCase()}`;
    const copied = neonByNumber.get(key);
    if (!copied || !neonOwnsJob(createdAtForJob(doc.jobId, createdByJob), env)) return doc;
    used.add(key);
    return copied;
  });
  for (const doc of neonDocs) {
    const key = `${sameId(doc.jobId)}:${doc.number.trim().toLowerCase()}`;
    if (used.has(key)) continue;
    if (!neonOwnsJob(createdAtForJob(doc.jobId, createdByJob), env)) continue;
    if (notionDocs.some((item) => sameId(item.jobId) === sameId(doc.jobId) && item.number.trim().toLowerCase() === doc.number.trim().toLowerCase())) continue;
    rows.push(doc);
  }
  return rows;
}

export function applyCutoffDocList(
  notionRows: readonly DocListRow[],
  neonRows: readonly DocListRow[],
  createdByJob: ReadonlyMap<string, string>,
  env: object = process.env,
): DocListRow[] {
  if (neonOnlyOn(env)) return [...neonRows];
  if (!neonPrimaryOn(env)) return [...notionRows];
  const neonByNumber = new Map(neonRows.map((row) => [`${row.business}:${row.number.trim().toLowerCase()}`, row]));
  const used = new Set<string>();
  const rows = notionRows.map((row) => {
    const key = `${row.business}:${row.number.trim().toLowerCase()}`;
    const copied = neonByNumber.get(key);
    const createdAt = createdAtForJob(row.jobId, createdByJob) || createdAtForJob(copied?.jobId ?? "", createdByJob);
    if (!copied || !neonOwnsJob(createdAt, env)) return row;
    used.add(key);
    return copied;
  });
  for (const row of neonRows) {
    const key = `${row.business}:${row.number.trim().toLowerCase()}`;
    if (used.has(key)) continue;
    if (!neonOwnsJob(createdAtForJob(row.jobId, createdByJob), env)) continue;
    rows.push(row);
  }
  return rows;
}

/** Later billing or PDF fills must not replace a post-cutoff row that the own database already has. */
export function keepNeonOwnedDeskDocs(
  rows: readonly DeskDoc[],
  neonDocs: readonly DeskDoc[],
  createdByJob: ReadonlyMap<string, string>,
  env: object = process.env,
): DeskDoc[] {
  if (neonOnlyOn(env)) return [...neonDocs];
  if (!neonPrimaryOn(env)) return [...rows];
  const neonById = new Map(neonDocs.map((doc) => [sameId(doc.pageId), doc]));
  const neonByNumber = new Map(neonDocs.map((doc) => [`${sameId(doc.jobId)}:${doc.number.trim().toLowerCase()}`, doc]));
  return rows.map((doc) => {
    const copied = neonById.get(sameId(doc.pageId)) ?? neonByNumber.get(`${sameId(doc.jobId)}:${doc.number.trim().toLowerCase()}`);
    if (!copied || !neonOwnsJob(createdAtForJob(doc.jobId || copied.jobId, createdByJob), env)) return doc;
    return copied;
  });
}

export function keepNeonOwnedDocList(
  rows: readonly DocListRow[],
  neonRows: readonly DocListRow[],
  createdByJob: ReadonlyMap<string, string>,
  env: object = process.env,
): DocListRow[] {
  if (neonOnlyOn(env)) return [...neonRows];
  if (!neonPrimaryOn(env)) return [...rows];
  const neonById = new Map(neonRows.map((row) => [sameId(row.id), row]));
  const neonByNumber = new Map(neonRows.map((row) => [`${row.business}:${row.number.trim().toLowerCase()}`, row]));
  return rows.map((row) => {
    const copied = neonById.get(sameId(row.id)) ?? neonByNumber.get(`${row.business}:${row.number.trim().toLowerCase()}`);
    const createdAt = createdAtForJob(row.jobId, createdByJob) || createdAtForJob(copied?.jobId ?? "", createdByJob);
    if (!copied || !neonOwnsJob(createdAt, env)) return row;
    if (row.kind === "quote" && (row.amountInc.trim() || row.amountNote?.trim())) {
      return {
        ...copied,
        amountInc: row.amountInc.trim() || copied.amountInc,
        amountEx: row.amountEx ?? copied.amountEx,
        amountNote: row.amountNote ?? copied.amountNote,
      };
    }
    return copied;
  });
}

export async function loadJobCreatedAtMap(query?: Query | null): Promise<Map<string, string>> {
  const db = query === undefined ? await openCopy() : query;
  const created = new Map<string, string>();
  if (!db) return created;
  const rows = await db<{ notion_id: string; notion_created_at: string | Date | null }>(
    `SELECT notion_id, notion_created_at FROM platform.jobs`,
  ).catch(() => []);
  for (const row of rows) {
    const createdAt = stamp(row.notion_created_at).trim();
    if (createdAt) created.set(sameId(row.notion_id), createdAt);
  }
  return created;
}

/** When the own database has no job creation time, quote and invoice lists use the Notion job time. */
export function fillMissingJobCreatedAt(
  createdByJob: Map<string, string>,
  notionJobs: readonly { jobId: string; createdAt?: string | null }[],
): Map<string, string> {
  for (const job of notionJobs) {
    const key = sameId(job.jobId);
    if ((createdByJob.get(key) ?? "").trim()) continue;
    const createdAt = (job.createdAt ?? "").trim();
    if (createdAt) createdByJob.set(key, createdAt);
  }
  return createdByJob;
}

function amountIncFromEx(value: string | number | null | undefined): string {
  if (value == null || value === "") return "";
  const amount = (Number(value) * 1.1).toFixed(2);
  return amount === "NaN" ? "" : amount;
}

type StoredDoc = OwnedInvoicePointer;

async function loadStoredDocs(db: Query, kind: "quote" | "invoice",strict=false): Promise<Map<string, StoredDoc[]>> {
  const rows = await db<StoredDoc>(
    `SELECT parent_id, business, label, external_id, url FROM platform.documents WHERE parent_kind = $1`,
    [kind],
  ).catch(e=>{if(strict)throw e;return []});
  const grouped = new Map<string, StoredDoc[]>();
  for (const row of rows) {
    const key = sameId(row.parent_id);
    grouped.set(key, [...(grouped.get(key) ?? []), row]);
  }
  return grouped;
}

function dayStamp(value: string | Date | null | undefined): string {
  const text = stamp(value).trim();
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : "";
}

function sectionText(sections: unknown, key: string): string {
  if (!sections || typeof sections !== "object") return "";
  const value = (sections as Record<string, unknown>)[key];
  return typeof value === "string" ? value.trim() : "";
}

function invoiceDueType(invoiceType: string): string {
  const fromNotion = invoiceTypeFromNotion(invoiceType);
  if (fromNotion !== "general") return fromNotion;
  const trimmed = invoiceType.trim().toLowerCase();
  if (trimmed === "deposit" || trimmed === "stage1" || trimmed === "stage2" || trimmed === "final" || trimmed === "general") return trimmed;
  return "general";
}

/** Keep a stored billing due date. Otherwise use the own-database issue date and the existing due-date rules. */
export function dueOnFromOwnDatabase(input: {
  storedDueOn: string;
  kind: "quote" | "invoice";
  issueDate: string | Date | null | undefined;
  invoiceType?: string | null;
}): string {
  const stored = input.storedDueOn.trim();
  if (stored) return stored;
  const issued = dayStamp(input.issueDate);
  if (!issued) return "";
  if (input.kind === "quote") return quoteValidUntil(issued);
  return invoiceRecordDueDate(invoiceDueType(input.invoiceType ?? ""), issued);
}

function billingDocNumber(kind: "quote" | "invoice", row: { number: string | null; note: string | null; sections: unknown }): string {
  const sections = typeof row.sections === "string" ? (() => { try { return JSON.parse(row.sections) as unknown; } catch { return {}; } })() : row.sections;
  return (row.number ?? "").trim() || sectionText(sections, kind === "quote" ? "quoteNumber" : "invoiceNumber") || (row.note ?? "").trim();
}

/** Copied quote and invoice tables do not store a due date. The own platform keeps it on billing_docs. */
async function loadBillingDueDates(db: Query, kind: "quote" | "invoice",strict=false): Promise<Map<string, string>> {
  const rows = await db<{
    business: string;
    number: string | null;
    note: string | null;
    sections: unknown;
    due_date: string | Date | null;
    valid_until: string | Date | null;
  }>(
    `SELECT business, number, note, sections, due_date, valid_until
     FROM platform.billing_docs
     WHERE kind = $1
     ORDER BY created_at DESC`,
    [kind],
  ).catch(e=>{if(strict)throw e;return []});
  const due = new Map<string, string>();
  for (const row of rows) {
    const sections = typeof row.sections === "string" ? (() => { try { return JSON.parse(row.sections) as unknown; } catch { return {}; } })() : row.sections;
    const number = billingDocNumber(kind, row);
    if (!number) continue;
    const key = `${row.business}:${number.toLowerCase()}`;
    if (due.has(key)) continue;
    const dueOn = sectionText(sections, "dueDate") || dayStamp(row.due_date) || (kind === "quote" ? dayStamp(row.valid_until) : "");
    if (dueOn) due.set(key, dueOn);
  }
  return due;
}

/** Newest billing document time for each quote or invoice number. */
async function loadBillingCreatedAt(db: Query, kind: "quote" | "invoice",strict=false): Promise<Map<string, string>> {
  const rows = await db<{
    business: string;
    number: string | null;
    note: string | null;
    sections: unknown;
    created_at: string | Date | null;
  }>(
    `SELECT business, number, note, sections, created_at
     FROM platform.billing_docs
     WHERE kind = $1
     ORDER BY created_at DESC`,
    [kind],
  ).catch(e=>{if(strict)throw e;return []});
  const created = new Map<string, string>();
  for (const row of rows) {
    const number = billingDocNumber(kind, row);
    if (!number) continue;
    const key = `${row.business}:${number.toLowerCase()}`;
    if (created.has(key)) continue;
    const createdAt = stamp(row.created_at).trim();
    if (createdAt) created.set(key, createdAt);
  }
  return created;
}

/** Notion creation time, then the billing document time, then the own-database copy time. */
function docListCreatedAt(
  notionCreatedAt: string | Date | null | undefined,
  copiedAt: string | Date | null | undefined,
  billingCreatedAt: string,
): string {
  return stamp(notionCreatedAt).trim() || billingCreatedAt.trim() || stamp(copiedAt).trim();
}

function fileFields(docs: readonly StoredDoc[], kind: "quote" | "invoice"): { docId: string; pdfUrl: string } {
  const pick = (labels: readonly string[]) => docs.find((doc) => labels.includes(doc.label));
  const doc = kind === "quote"
    ? pick(["quote_doc"])
    : pick(["deposit_doc", "stage_1_doc", "stage_2_doc", "final_doc", "general_doc"]);
  const pdf = kind === "quote"
    ? pick(["quote_pdf", "quote_url"])
    : pick(["deposit_pdf", "stage_1_pdf", "stage_2_pdf", "final_pdf", "deposit_url", "stage_1_url", "stage_2_url", "final_url"]);
  return {
    docId: (doc?.external_id ?? "").trim(),
    pdfUrl: drivePdfUrl((pdf?.external_id ?? "").trim(), (pdf?.url ?? "").trim()),
  };
}
function invoiceFileFields(row: {notion_id:string;invoice_number:string;invoice_type:string|null}, business: Business, docs: readonly StoredDoc[]) {
  if (!neonOnlyOn()) return fileFields(docs,"invoice");
  const stored=ownedInvoicePointers(row,business,docs);
  return {docId:stored.docId,pdfUrl:drivePdfUrl(stored.pdfId,"")};
}


export async function loadNeonDeskDocs(business: Business, kind: "quote" | "invoice", query?: Query | null,strict=false): Promise<DeskDoc[]> {
  const db = query === undefined ? await openCopy() : query;
  if (!db) {if(strict)throw Error("N2 Neon docs unavailable");return []}
  const files = await loadStoredDocs(db, kind,strict);
  const dueDates = await loadBillingDueDates(db, kind,strict);
  if (kind === "quote") {
    const rows = await db<{ notion_id: string; quote_number: string; job_id: string | null; status: string | null; quoted_amount_ex_gst: string | number | null; issue_date: string | Date | null; customer_name: string | null }>(
      `SELECT q.notion_id, q.quote_number, q.job_id, q.status, q.quoted_amount_ex_gst, q.issue_date, c.name AS customer_name
       FROM platform.quotes q
       LEFT JOIN platform.contacts c ON c.notion_id = q.customer_id
       WHERE q.business = $1 AND coalesce(q.inactive, false) = false`,
      [business],
    ).catch(e=>{if(strict)throw e;return []});
    return rows.flatMap((row) => {
      if (!row.job_id || !row.quote_number) return [];
      const stored = fileFields(files.get(sameId(row.notion_id)) ?? [], "quote");
      return [{
        pageId: row.notion_id,
        jobId: row.job_id,
        number: row.quote_number,
        docId: stored.docId,
        pdfUrl: stored.pdfUrl,
        amountInc: amountIncFromEx(row.quoted_amount_ex_gst),
        dueOn: dueOnFromOwnDatabase({
          storedDueOn: dueDates.get(`${business}:${row.quote_number.trim().toLowerCase()}`) ?? "",
          kind: "quote",
          issueDate: row.issue_date,
        }),
        docStatus: row.status ?? "",
        customer: row.customer_name ?? "",
      }];
    });
  }
  const rows = await db<{ notion_id: string; invoice_number: string; job_id: string | null; status: string | null; invoice_type: string | null; amount_ex_gst: string | number | null; issue_date: string | Date | null; paid_date: string | null; customer_name: string | null }>(
    `SELECT i.notion_id, i.invoice_number, i.job_id, i.status, i.invoice_type, i.amount_ex_gst, i.issue_date, i.paid_date, c.name AS customer_name
     FROM platform.invoices i
     LEFT JOIN platform.contacts c ON c.notion_id = i.customer_id
     WHERE i.business = $1 AND coalesce(i.inactive, false) = false AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_S%'`,
    [business],
  ).catch(e=>{if(strict)throw e;return []});
  return rows.flatMap((row) => {
    if (!row.job_id || !row.invoice_number) return [];
    const stored = invoiceFileFields(row,business,files.get(sameId(row.notion_id)) ?? []);
    return [{
      pageId: row.notion_id,
      jobId: row.job_id,
      number: row.invoice_number,
      docId: stored.docId,
      pdfUrl: stored.pdfUrl,
      amountInc: amountIncFromEx(row.amount_ex_gst),
      dueOn: dueOnFromOwnDatabase({
        storedDueOn: dueDates.get(`${business}:${row.invoice_number.trim().toLowerCase()}`) ?? "",
        kind: "invoice",
        issueDate: row.issue_date,
        invoiceType: row.invoice_type,
      }),
      paidOn: row.paid_date ?? "",
      docStatus: row.status ?? "",
      customer: row.customer_name ?? "",
    }];
  });
}

export async function neonDocList(kind: DocListKind, business: Business | "all", query?: Query | null,strict=false): Promise<DocListRow[]> {
  const db = query === undefined ? await openCopy() : query;
  if (!db) {if(strict)throw Error("N2 Neon doc list unavailable");return []}
  const files = await loadStoredDocs(db, kind,strict);
  const dueDates = await loadBillingDueDates(db, kind,strict);
  const billingCreated = await loadBillingCreatedAt(db, kind,strict);
  if (kind === "quote") {
    const rows = await db<{
      notion_id: string;
      business: string;
      quote_number: string;
      job_id: string | null;
      status: string | null;
      quoted_amount_ex_gst: string | number | null;
      issue_date: string | Date | null;
      notion_created_at: string | Date | null;
      copied_at: string | Date | null;
      address: string | null;
    }>(
      `SELECT q.notion_id, q.business, q.quote_number, q.job_id, q.status, q.quoted_amount_ex_gst, q.issue_date, q.notion_created_at, q.copied_at, j.address
       FROM platform.quotes q
       LEFT JOIN platform.jobs j ON j.notion_id = q.job_id
       WHERE coalesce(q.inactive, false) = false AND ($1 = 'all' OR q.business = $1)
       ORDER BY COALESCE(q.notion_created_at, q.copied_at) DESC NULLS LAST`,
      [business],
    ).catch(e=>{if(strict)throw e;return []});
    return rows.flatMap((row) => {
      if (row.business !== "emoro" && row.business !== "emporo") return [];
      const status = row.status ?? "";
      const stored = fileFields(files.get(sameId(row.notion_id)) ?? [], "quote");
      return [{
        id: row.notion_id,
        kind: "quote" as const,
        business: row.business,
        jobId: row.job_id ?? "",
        number: row.quote_number,
        address: row.address ?? "",
        title: row.quote_number,
        status,
        chip: quoteStatusChip(status),
        amountInc: amountIncFromEx(row.quoted_amount_ex_gst),
        dueOn: dueOnFromOwnDatabase({
          storedDueOn: dueDates.get(`${row.business}:${row.quote_number.trim().toLowerCase()}`) ?? "",
          kind: "quote",
          issueDate: row.issue_date,
        }),
        createdAt: docListCreatedAt(row.notion_created_at, row.copied_at, billingCreated.get(`${row.business}:${row.quote_number.trim().toLowerCase()}`) ?? ""),
        docId: stored.docId,
        pdfUrl: stored.pdfUrl,
        notionUrl: notionPageUrl(row.notion_id),
        invoiceType: "",
        sent: quoteStatusChip(status) !== "Draft",
        paidAt: "",
      }];
    });
  }
  const rows = await db<{
    notion_id: string;
    business: string;
    invoice_number: string;
    job_id: string | null;
    status: string | null;
    invoice_type: string | null;
    amount_ex_gst: string | number | null;
    issue_date: string | Date | null;
    notion_created_at: string | Date | null;
    copied_at: string | Date | null;
    paid_date: string | null;
    address: string | null;
  }>(
    `SELECT i.notion_id, i.business, i.invoice_number, i.job_id, i.status, i.invoice_type, i.amount_ex_gst, i.issue_date, i.notion_created_at, i.copied_at, i.paid_date, j.address
     FROM platform.invoices i
     LEFT JOIN platform.jobs j ON j.notion_id = i.job_id
     WHERE coalesce(i.inactive, false) = false AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_S%' AND ($1 = 'all' OR i.business = $1)
     ORDER BY COALESCE(i.notion_created_at, i.copied_at) DESC NULLS LAST`,
    [business],
  ).catch(e=>{if(strict)throw e;return []});
  return rows.flatMap((row) => {
    if (row.business !== "emoro" && row.business !== "emporo") return [];
    const status = row.status ?? "";
    const paidOn = row.paid_date ?? "";
    const desk = notionInvoiceDeskState(status, paidOn);
    const stored = invoiceFileFields(row,row.business,files.get(sameId(row.notion_id)) ?? []);
    return [{
      id: row.notion_id,
      kind: "invoice" as const,
      business: row.business,
      jobId: row.job_id ?? "",
      number: row.invoice_number,
      address: row.address ?? "",
      title: row.invoice_number,
      status,
      chip: invoiceStatusChip(status, desk.paidAt, desk.sent),
      amountInc: amountIncFromEx(row.amount_ex_gst),
      dueOn: dueOnFromOwnDatabase({
        storedDueOn: dueDates.get(`${row.business}:${row.invoice_number.trim().toLowerCase()}`) ?? "",
        kind: "invoice",
        issueDate: row.issue_date,
        invoiceType: row.invoice_type,
      }),
      createdAt: docListCreatedAt(row.notion_created_at, row.copied_at, billingCreated.get(`${row.business}:${row.invoice_number.trim().toLowerCase()}`) ?? ""),
      docId: stored.docId,
      pdfUrl: stored.pdfUrl,
      notionUrl: notionPageUrl(row.notion_id),
      invoiceType: invoiceTypeFromNotion(row.invoice_type ?? ""),
      sent: desk.sent,
      paidAt: desk.paidAt,
    }];
  });
}
