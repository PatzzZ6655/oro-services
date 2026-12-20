import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import type { DeskDoc } from "@/lib/jobs-app/desk-list";
import type { DocListKind, DocListRow } from "@/lib/jobs-app/doc-list";
import type { SmsOpenJob } from "@/lib/sms-reply-jobs";
import { neonPrimaryOn } from "@/lib/platform/cutover/flags";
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

/** Neon is the source only when the flag is on and the job was created after the cutoff. */
export function neonOwnsJob(createdAt: string | Date | null | undefined, env: object = process.env): boolean {
  return neonPrimaryOn(env) && ownDatabaseForCreatedAt(createdAt);
}

export function chooseDeskJobs(notionJobs: readonly SmsOpenJob[], neonJobs: readonly SmsOpenJob[], env: object = process.env): SmsOpenJob[] {
  if (!neonPrimaryOn(env)) return [...notionJobs];
  const neonById = new Map(neonJobs.map((job) => [sameId(job.jobId), job]));
  const seen = new Set<string>();
  const chosen: SmsOpenJob[] = [];
  for (const job of notionJobs) {
    const key = sameId(job.jobId);
    seen.add(key);
    const copied = neonById.get(key);
    const createdAt = job.createdAt || copied?.createdAt || "";
    chosen.push(copied && neonOwnsJob(createdAt, env) ? copied : job);
  }
  for (const job of neonJobs) {
    const key = sameId(job.jobId);
    if (seen.has(key)) continue;
    if (neonOwnsJob(job.createdAt, env)) chosen.push(job);
  }
  return chosen;
}

type CutoffTodayRow = {
  id: string;
  createdAt?: string | null;
};

export function mergeTodayRowsByCutoff<T extends CutoffTodayRow>(copyRows: readonly T[], notionRows: readonly T[], env: object = process.env): T[] {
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
  if (!neonPrimaryOn(env)) return [...notionDocs];
  const neonByNumber = new Map(neonDocs.map((doc) => [`${sameId(doc.jobId)}:${doc.number.trim().toLowerCase()}`, doc]));
  const used = new Set<string>();
  const rows = notionDocs.map((doc) => {
    const key = `${sameId(doc.jobId)}:${doc.number.trim().toLowerCase()}`;
    const copied = neonByNumber.get(key);
    if (!copied || !neonOwnsJob(createdAtForJob(doc.jobId, createdByJob), env)) return doc;
    used.add(key);
    return {
      ...doc,
      amountInc: (copied.amountInc ?? "").trim() || doc.amountInc,
      docStatus: copied.docStatus || doc.docStatus,
    };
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
  if (!neonPrimaryOn(env)) return [...notionRows];
  const neonByNumber = new Map(neonRows.map((row) => [`${row.business}:${row.number.trim().toLowerCase()}`, row]));
  const used = new Set<string>();
  const rows = notionRows.map((row) => {
    const key = `${row.business}:${row.number.trim().toLowerCase()}`;
    const copied = neonByNumber.get(key);
    const createdAt = createdAtForJob(row.jobId, createdByJob) || createdAtForJob(copied?.jobId ?? "", createdByJob);
    if (!copied || !neonOwnsJob(createdAt, env)) return row;
    used.add(key);
    return {
      ...row,
      amountInc: copied.amountInc.trim() || row.amountInc,
      status: copied.status || row.status,
      chip: copied.chip || row.chip,
    };
  });
  for (const row of neonRows) {
    const key = `${row.business}:${row.number.trim().toLowerCase()}`;
    if (used.has(key)) continue;
    if (!neonOwnsJob(createdAtForJob(row.jobId, createdByJob), env)) continue;
    rows.push(row);
  }
  return rows;
}

export async function loadJobCreatedAtMap(query?: Query | null): Promise<Map<string, string>> {
  const db = query === undefined ? await openCopy() : query;
  const created = new Map<string, string>();
  if (!db) return created;
  const rows = await db<{ notion_id: string; notion_created_at: string | Date | null }>(
    `SELECT notion_id, notion_created_at FROM platform.jobs`,
  ).catch(() => []);
  for (const row of rows) created.set(sameId(row.notion_id), stamp(row.notion_created_at));
  return created;
}

export async function loadNeonDeskDocs(business: Business, kind: "quote" | "invoice", query?: Query | null): Promise<DeskDoc[]> {
  const db = query === undefined ? await openCopy() : query;
  if (!db) return [];
  if (kind === "quote") {
    const rows = await db<{ notion_id: string; quote_number: string; job_id: string | null; status: string | null; quoted_amount_ex_gst: string | number | null }>(
      `SELECT notion_id, quote_number, job_id, status, quoted_amount_ex_gst
       FROM platform.quotes
       WHERE business = $1 AND coalesce(inactive, false) = false`,
      [business],
    ).catch(() => []);
    return rows.flatMap((row) => {
      if (!row.job_id || !row.quote_number) return [];
      const amount = row.quoted_amount_ex_gst == null || row.quoted_amount_ex_gst === "" ? "" : (Number(row.quoted_amount_ex_gst) * 1.1).toFixed(2);
      return [{
        pageId: row.notion_id,
        jobId: row.job_id,
        number: row.quote_number,
        docId: "",
        pdfUrl: "",
        amountInc: amount === "NaN" ? "" : amount,
        docStatus: row.status ?? "",
      }];
    });
  }
  const rows = await db<{ notion_id: string; invoice_number: string; job_id: string | null; status: string | null; amount_ex_gst: string | number | null; paid_date: string | null }>(
    `SELECT notion_id, invoice_number, job_id, status, amount_ex_gst, paid_date
     FROM platform.invoices
     WHERE business = $1 AND coalesce(inactive, false) = false`,
    [business],
  ).catch(() => []);
  return rows.flatMap((row) => {
    if (!row.job_id || !row.invoice_number) return [];
    const amount = row.amount_ex_gst == null || row.amount_ex_gst === "" ? "" : (Number(row.amount_ex_gst) * 1.1).toFixed(2);
    return [{
      pageId: row.notion_id,
      jobId: row.job_id,
      number: row.invoice_number,
      docId: "",
      pdfUrl: "",
      amountInc: amount === "NaN" ? "" : amount,
      paidOn: row.paid_date ?? "",
      docStatus: row.status ?? "",
    }];
  });
}

export async function neonDocList(kind: DocListKind, business: Business | "all", query?: Query | null): Promise<DocListRow[]> {
  const db = query === undefined ? await openCopy() : query;
  if (!db) return [];
  if (kind === "quote") {
    const rows = await db<{
      notion_id: string;
      business: string;
      quote_number: string;
      job_id: string | null;
      status: string | null;
      quoted_amount_ex_gst: string | number | null;
      notion_created_at: string | Date | null;
    }>(
      `SELECT notion_id, business, quote_number, job_id, status, quoted_amount_ex_gst, notion_created_at
       FROM platform.quotes
       WHERE coalesce(inactive, false) = false AND ($1 = 'all' OR business = $1)
       ORDER BY notion_created_at DESC NULLS LAST`,
      [business],
    ).catch(() => []);
    return rows.flatMap((row) => {
      if (row.business !== "emoro" && row.business !== "emporo") return [];
      const amount = row.quoted_amount_ex_gst == null || row.quoted_amount_ex_gst === "" ? "" : (Number(row.quoted_amount_ex_gst) * 1.1).toFixed(2);
      return [{
        id: row.notion_id,
        kind: "quote" as const,
        business: row.business,
        jobId: row.job_id ?? "",
        number: row.quote_number,
        address: "",
        title: row.quote_number,
        status: row.status ?? "",
        chip: row.status ?? "",
        amountInc: amount === "NaN" ? "" : amount,
        dueOn: "",
        createdAt: stamp(row.notion_created_at),
        docId: "",
        pdfUrl: "",
        notionUrl: "",
        invoiceType: "",
        sent: false,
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
    notion_created_at: string | Date | null;
    paid_date: string | null;
  }>(
    `SELECT notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, notion_created_at, paid_date
     FROM platform.invoices
     WHERE coalesce(inactive, false) = false AND ($1 = 'all' OR business = $1)
     ORDER BY notion_created_at DESC NULLS LAST`,
    [business],
  ).catch(() => []);
  return rows.flatMap((row) => {
    if (row.business !== "emoro" && row.business !== "emporo") return [];
    const amount = row.amount_ex_gst == null || row.amount_ex_gst === "" ? "" : (Number(row.amount_ex_gst) * 1.1).toFixed(2);
    return [{
      id: row.notion_id,
      kind: "invoice" as const,
      business: row.business,
      jobId: row.job_id ?? "",
      number: row.invoice_number,
      address: "",
      title: row.invoice_number,
      status: row.status ?? "",
      chip: row.status ?? "",
      amountInc: amount === "NaN" ? "" : amount,
      dueOn: "",
      createdAt: stamp(row.notion_created_at),
      docId: "",
      pdfUrl: "",
      notionUrl: "",
      invoiceType: row.invoice_type ?? "",
      sent: /sent/i.test(row.status ?? ""),
      paidAt: row.paid_date ?? "",
    }];
  });
}
