import type { Query } from "@/lib/jobs/queries";
import { isDepartStyleTestJob } from "@/lib/jobs-app/leave-test";
import { invoiceLive } from "@/lib/platform/test-job";
import type { BillingBusiness } from "@/lib/platform/billing/types";
import { mapStatus } from "@/lib/job-status/map";
import { invoiceSentSeen } from "@/lib/platform/billing/invoice-mail";
import { recordBillingShadow } from "@/lib/platform/billing/record";
import { createdAtForOwnJob, keepJobCreatedAtSql } from "@/lib/platform/jobs/created-at";
import { invoiceCountsAsPaid } from "@/lib/platform/aftercare/monitor";
import { invoiceRowExcludedFromChasing } from "@/lib/platform/invoices/lifecycle-read";

const invoiceNumberPattern = /TEST_INV_S\d+|TEST_CN_S\d+|EMB_INV_\d+|EMP_INV_\d+/;

const months: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

export type InvoiceDocFigures = {
  invoiceNumber: string;
  amountEx: string;
  amountInc: string;
  gst: string;
  dueDate: string;
};

export function invoiceUpdateAllowed(input: { title?: string; address?: string; phones?: readonly string[]; invoiceNumber: string }, env: object = process.env): "ok" | "not-test" | "real-number" {
  const number = input.invoiceNumber.trim();
  if (isDepartStyleTestJob(input)) {
    if (/^EMB_INV_|^EMP_INV_/.test(number)) return "real-number";
    return "ok";
  }
  if (!invoiceLive(env)) return "not-test";
  if (/^TEST_INV_|^TEST_CN_/.test(number)) return "real-number";
  return "ok";
}

/** Keeps an unsent draft's real number. A missing row is stored. A new sequence number is not taken. */
export async function keepRealInvoiceNumber(input: { query: Query; business: BillingBusiness; jobId: string; invoiceType: string; number: string }): Promise<string | null> {
  const number = input.number.trim();
  try {
    const found = await input.query<{ number: string }>(
      `SELECT number FROM platform.billing_docs WHERE business = $1 AND kind = 'invoice' AND number = $2 LIMIT 1`,
      [input.business, number],
    );
    if (found[0]?.number) return found[0].number;
    await input.query(
      `INSERT INTO platform.billing_docs (
         kind, business, job_id, is_test, shadow, number, suffix, revision, status,
         invoice_type, make_hook_used, created_by, note, sections
       ) VALUES ('invoice', $1, $2, false, false, $3, '', 1, 'draft', NULLIF($4, ''), false, 'invoice-live', $3, '{}'::jsonb)`,
      [input.business, input.jobId, number, input.invoiceType],
    );
    return number;
  } catch {
    return null;
  }
}

/** Reserves the next EMB_INV_ or EMP_INV_ number. The number is kept even if the Doc copy later fails. */
export async function claimRealInvoiceNumber(input: { query: Query; business: BillingBusiness; jobId: string; invoiceType: string; externalHighest: number }): Promise<string | null> {
  const prefix = input.business === "emoro" ? "EMB_INV_" : "EMP_INV_";
  const pattern = `^${prefix}(\\d+)$`;
  try {
    const rows = await input.query<{ number: string }>(
      `WITH locked AS (SELECT pg_advisory_xact_lock(hashtext($1))),
       found AS (
         SELECT COALESCE(MAX((regexp_match(number, $2))[1]::int), 0) AS n
         FROM platform.billing_docs, locked
         WHERE business = $3 AND kind = 'invoice' AND number ~ $2
       ),
       picked AS (SELECT GREATEST(found.n, $4::int) + 1 AS seq FROM found),
       rev AS (
         SELECT coalesce(max(revision), 0) + 1 AS revision
         FROM platform.billing_docs, locked
         WHERE replace(job_id, '-', '') = replace($5, '-', '') AND kind = 'invoice' AND coalesce(invoice_type, '') = $6
       )
       INSERT INTO platform.billing_docs (
         kind, business, job_id, is_test, shadow, number, suffix, revision, status,
         invoice_type, make_hook_used, created_by, note, sections
       )
       SELECT 'invoice', $3, $5, false, false,
         $7 || lpad(picked.seq::text, 4, '0'),
         '', rev.revision, 'draft', NULLIF($6, ''), false, 'invoice-live',
         $7 || lpad(picked.seq::text, 4, '0'), '{}'::jsonb
       FROM picked, rev
       RETURNING number`,
      [`invoice-live:${input.business}`, pattern, input.business, input.externalHighest, input.jobId, input.invoiceType, prefix],
    );
    return rows[0]?.number ?? null;
  } catch {
    return null;
  }
}

function moneyAfter(lines: readonly string[], label: RegExp, skip?: RegExp): string {
  const index = lines.findIndex((line) => label.test(line) && !(skip && skip.test(line)));
  if (index < 0) return "";
  const onLine = lines[index]?.match(/\$\s*([\d,]+(?:\.\d+)?)/);
  if (onLine?.[1]) return onLine[1].replace(/,/g, "");
  const next = lines[index + 1]?.match(/\$\s*([\d,]+(?:\.\d+)?)/);
  return next?.[1] ? next[1].replace(/,/g, "") : "";
}

/** Reads a due date. Australian day/month/year is kept. Unrecognised text stays blank. */
export function invoiceDueDate(text: string): string {
  const iso = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const slash = text.match(/\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/);
  if (slash) return `${slash[3]}-${slash[2].padStart(2, "0")}-${slash[1].padStart(2, "0")}`;
  const named = text.match(/\b(\d{1,2})\s+([A-Za-z]{3,9})\s+(20\d{2})\b/);
  const month = named ? months[named[2].slice(0, 3).toLowerCase()] : "";
  if (named && month) return `${named[3]}-${month}-${named[1].padStart(2, "0")}`;
  return "";
}

/** Amounts and the invoice number read from the Doc. Nothing is written back. */
export function invoiceFiguresFromText(text: string): InvoiceDocFigures {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const joined = lines.join("\n");
  const number = joined.match(invoiceNumberPattern)?.[0] ?? "";
  const dueIndex = lines.findIndex((line) => /\bdue\b/i.test(line));
  const dueDate = dueIndex < 0 ? "" : invoiceDueDate(lines[dueIndex] ?? "") || invoiceDueDate(lines[dueIndex + 1] ?? "");
  return {
    invoiceNumber: number,
    amountEx: moneyAfter(lines, /excl|ex gst|subtotal/i),
    gst: moneyAfter(lines, /\bgst\b/i, /excl|ex gst/i),
    amountInc: moneyAfter(lines, /amount due|balance due|total inc|incl/i) || moneyAfter(lines, /^total\b/i),
    dueDate,
  };
}

export type ListedInvoice = {
  id: string;
  invoiceNumber: string;
  docId: string;
  docUrl: string;
  pdfUrl: string;
  amountEx: string;
  amountInc: string;
  dueDate: string;
  issueDate: string;
  sent: boolean;
  sentAt: string;
  paidAt: string;
  invoiceType: string;
  pdfId: string;
  reminderSentAt: string;
};

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export async function listJobInvoices(query: Query, jobId: string): Promise<ListedInvoice[]> {
  const rows = await query<{ id: string; number: string | null; note: string | null; sections: unknown; due_date: string | Date | null; issue_date: string | Date | null; any_sent?: unknown; emailed?: unknown; sent_at?: string | Date | null; emailed_at?: string | Date | null }>(
    `SELECT id::text AS id, number, note, sections, due_date::text AS due_date, issue_date::text AS issue_date,
      ${sentFlagsSql("platform.billing_docs.id")}
     FROM platform.billing_docs WHERE replace(job_id, '-', '') = replace($1, '-', '') AND kind = 'invoice' ORDER BY created_at DESC`,
    [jobId],
  );
  return rows.map((row) => {
    const sections = row.sections && typeof row.sections === "object" ? row.sections as Record<string, unknown> : {};
    const docId = textOf(sections.docId);
    const number = (row.number ?? "").trim() || textOf(sections.invoiceNumber) || (row.note ?? "").trim();
    const due = textOf(sections.dueDate) || (row.due_date ? String(row.due_date).slice(0, 10) : "");
    const flags = rowSentFlags(row);
    const sent = invoiceCountsAsSent(number, flags.anySent, flags.emailed);
    const emailedAt = row.emailed_at instanceof Date ? row.emailed_at.toISOString() : typeof row.emailed_at === "string" ? row.emailed_at : "";
    const anyAt = row.sent_at instanceof Date ? row.sent_at.toISOString() : typeof row.sent_at === "string" ? row.sent_at : "";
    return {
      id: row.id,
      invoiceNumber: number,
      docId,
      docUrl: docId ? `https://docs.google.com/document/d/${docId}` : "",
      pdfUrl: textOf(sections.pdfId) ? `https://drive.google.com/file/d/${textOf(sections.pdfId)}/view` : textOf(sections.pdfUrl),
      amountEx: textOf(sections.amountEx),
      amountInc: textOf(sections.amountInc),
      dueDate: due,
      issueDate: textOf(sections.issueDate) || (row.issue_date ? String(row.issue_date).slice(0, 10) : ""),
      sent,
      sentAt: sent ? emailedAt || anyAt : "",
      paidAt: textOf(sections.paidAt),
      invoiceType: textOf(sections.invoiceType),
      pdfId: textOf(sections.pdfId),
      reminderSentAt: textOf(sections.reminderSentAt),
    };
  });
}

/** Saves figures read from the Doc. Existing draft wording in sections is left in place. */
export async function refreshInvoiceRecord(input: {
  query: Query;
  branchId: string;
  env: object;
  business: BillingBusiness;
  jobId: string;
  title: string;
  address: string;
  docId: string;
  figures: InvoiceDocFigures;
  pdfId?: string;
  pdfUrl?: string;
  wording?: Record<string, unknown>;
}): Promise<{ updated: boolean; created: boolean; invoiceNumber: string; pdfUrl: string }> {
  const number = input.figures.invoiceNumber.trim();
  const found = await input.query<{ id: string; number: string | null; sections: unknown }>(
    `SELECT id::text AS id, number, sections FROM platform.billing_docs
     WHERE replace(job_id, '-', '') = replace($1, '-', '') AND kind = 'invoice' AND ($2 = '' OR number = $2 OR note = $2)
     ORDER BY created_at DESC LIMIT 1`,
    [input.jobId, number],
  );
  const patch = {
    invoiceNumber: number,
    amountEx: input.figures.amountEx,
    amountInc: input.figures.amountInc,
    gst: input.figures.gst,
    dueDate: input.figures.dueDate,
    docId: input.docId,
    ...(input.pdfId ? { pdfId: input.pdfId, pdfUrl: input.pdfUrl ?? "" } : input.pdfUrl ? { pdfUrl: input.pdfUrl } : {}),
    ...(input.wording ?? {}),
  };
  const due = /^\d{4}-\d{2}-\d{2}$/.test(input.figures.dueDate) ? input.figures.dueDate : null;
  const issued = textOf(input.wording?.issueDate).slice(0, 10);
  const issue = /^\d{4}-\d{2}-\d{2}$/.test(issued) ? issued : null;
  const row = found[0];
  const rowNumber = (row?.number ?? "").trim();
  if (row?.id && (!rowNumber || rowNumber === number)) {
    await input.query(
      `UPDATE platform.billing_docs SET sections = coalesce(sections, '{}'::jsonb) || $2::jsonb, due_date = COALESCE($3::date, due_date), issue_date = COALESCE($4::date, issue_date) WHERE id = $1::uuid`,
      [row.id, JSON.stringify(patch), due, issue],
    );
    const pdfUrl = input.pdfUrl || textOf((row.sections as { pdfUrl?: unknown } | null)?.pdfUrl);
    return { updated: true, created: false, invoiceNumber: (row.number ?? number).trim(), pdfUrl };
  }
  if (!/^TEST_(INV|CN)_S\d+$/.test(number)) return { updated: false, created: false, invoiceNumber: number, pdfUrl: "" };
  const saved = await recordBillingShadow({
    kind: "invoice",
    business: input.business,
    jobId: input.jobId,
    job: { title: input.title, address: input.address, isTest: true },
    env: input.env,
    sections: patch,
    dueDate: due,
    issueDate: issue,
    makeHookUsed: false,
    number,
    note: number,
    createdBy: "invoice-update",
    invoiceType: textOf(input.wording?.invoiceType),
  }, input.query, input.branchId);
  return { updated: saved.recorded, created: saved.recorded, invoiceNumber: number, pdfUrl: input.pdfUrl ?? "" };
}

/** Invoice types already stored on the job. Used as a read-only hint on a Final invoice. */
export async function listStoredInvoiceTypes(query: Query, jobId: string): Promise<{ number: string; type: string }[]> {
  const rows = await query<{ number: string | null; note: string | null; sections: unknown }>(
    `SELECT number, note, sections FROM platform.billing_docs WHERE replace(job_id, '-', '') = replace($1, '-', '') AND kind = 'invoice' ORDER BY created_at`,
    [jobId],
  );
  return rows.map((row) => {
    const sections = row.sections && typeof row.sections === "object" ? row.sections as Record<string, unknown> : {};
    const number = (row.number ?? "").trim() || textOf(sections.invoiceNumber) || (row.note ?? "").trim();
    return { number, type: textOf(sections.invoiceType) };
  });
}

/**
 * Any sent event blocks another email, including an older row whose detail
 * has no emailed flag and a driver that returns the boolean as "t".
 * A dry run does not write a sent event, so it does not block.
 */
export function invoiceCountsAsSent(number: string, anySent: boolean, emailed: boolean): boolean {
  void number;
  return anySent || emailed;
}

function rowSentFlags(row: { any_sent?: unknown; emailed?: unknown; sent?: unknown }): { anySent: boolean; emailed: boolean } {
  return {
    anySent: invoiceSentSeen(row.any_sent) || invoiceSentSeen(row.sent),
    emailed: invoiceSentSeen(row.emailed),
  };
}

function sentFlagsSql(docId: string): string {
  return `EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = ${docId} AND e.action = 'sent') AS any_sent,
      EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = ${docId} AND e.action = 'sent' AND e.detail->>'emailed' = 'true') AS emailed,
      (SELECT max(e.at) FROM platform.billing_events e WHERE e.doc_id = ${docId} AND e.action = 'sent') AS sent_at,
      (SELECT max(e.at) FROM platform.billing_events e WHERE e.doc_id = ${docId} AND e.action = 'sent' AND e.detail->>'emailed' = 'true') AS emailed_at`;
}

/** Reads whether this invoice was already emailed. A dry run is not sent. */
export async function invoiceSendState(input: { query: Query; jobId: string; number: string }): Promise<{ id: string; sent: boolean } | null> {
  const found = await input.query<{ id: string; any_sent: boolean; emailed: boolean; number: string | null; note: string | null; sections: unknown }>(
    `SELECT d.id::text AS id, d.number, d.note, d.sections, ${sentFlagsSql("d.id")}
     FROM platform.billing_docs d
     WHERE replace(d.job_id, '-', '') = replace($1, '-', '') AND d.kind = 'invoice' AND ($2 = '' OR d.number = $2 OR d.note = $2)
     ORDER BY d.created_at DESC LIMIT 1`,
    [input.jobId, input.number.trim()],
  );
  const row = found[0];
  if (!row?.id) return null;
  const sections = row.sections && typeof row.sections === "object" ? row.sections as Record<string, unknown> : {};
  const number = (row.number ?? "").trim() || textOf(sections.invoiceNumber) || (row.note ?? "").trim() || input.number.trim();
  const flags = rowSentFlags(row);
  return { id: row.id, sent: invoiceCountsAsSent(number, flags.anySent, flags.emailed) };
}

export async function loadInvoicePayment(input: { query: Query; jobId: string; number: string }): Promise<{ id: string; sent: boolean; paidAt: string; pdfId: string; invoiceType: string; dueDate: string; issueDate: string; sentAt: string; reminderSentAt: string } | null> {
  const found = await input.query<{ id: string; any_sent: boolean; emailed: boolean; number: string | null; note: string | null; sections: unknown; issue_date: string | Date | null; sent_at: string | Date | null; emailed_at: string | Date | null }>(
    `SELECT d.id::text AS id, d.number, d.note, d.sections, d.issue_date::text AS issue_date, ${sentFlagsSql("d.id")}
     FROM platform.billing_docs d
     WHERE replace(d.job_id, '-', '') = replace($1, '-', '') AND d.kind = 'invoice' AND ($2 = '' OR d.number = $2 OR d.note = $2)
     ORDER BY d.created_at DESC LIMIT 1`,
    [input.jobId, input.number.trim()],
  );
  const row = found[0];
  if (!row?.id) return null;
  const sections = row.sections && typeof row.sections === "object" ? row.sections as Record<string, unknown> : {};
  const number = (row.number ?? "").trim() || textOf(sections.invoiceNumber) || (row.note ?? "").trim() || input.number.trim();
  const flags = rowSentFlags(row);
  const sent = invoiceCountsAsSent(number, flags.anySent, flags.emailed);
  const emailedAt = row.emailed_at instanceof Date ? row.emailed_at.toISOString() : typeof row.emailed_at === "string" ? row.emailed_at : "";
  const anyAt = row.sent_at instanceof Date ? row.sent_at.toISOString() : typeof row.sent_at === "string" ? row.sent_at : "";
  const sentAt = sent ? emailedAt || anyAt : "";
  return {
    id: row.id,
    sent,
    paidAt: textOf(sections.paidAt),
    pdfId: textOf(sections.pdfId),
    invoiceType: textOf(sections.invoiceType),
    dueDate: textOf(sections.dueDate),
    issueDate: textOf(sections.issueDate) || (row.issue_date ? String(row.issue_date).slice(0, 10) : ""),
    sentAt,
    reminderSentAt: textOf(sections.reminderSentAt),
  };
}

export async function listFinalUnpaidInvoices(query: Query): Promise<{ id: string; number: string | null; business: string; job_id: string; is_test: boolean | string | null; property_address: string | null; sections: unknown; issue_date: string | Date | null; sent: boolean | string | null; sent_at: string | Date | null; notion_status?: string | null; notion_paid_date?: string | null; job_status?: string | null; invoice_notion_id?: string | null }[]> {
  const sql = `SELECT d.id::text AS id, d.number, d.business, d.job_id, d.is_test, d.property_address, d.sections, d.issue_date::text AS issue_date,
      EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'sent') AS sent,
      (SELECT max(e.at) FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'sent') AS sent_at,
      coalesce(i.status, '') AS notion_status,
      coalesce(i.paid_date, '') AS notion_paid_date,
      coalesce(j.status, '') AS job_status,
      i.notion_id AS invoice_notion_id,
      i.document_status, i.delivery_status, i.payment_status,
      r.review_state
     FROM platform.billing_docs d
     LEFT JOIN platform.invoices i
       ON i.business = d.business
      AND replace(coalesce(i.invoice_number, ''), ' ', '') = replace(coalesce(d.number, ''), ' ', '')
     LEFT JOIN platform.invoice_lifecycle_review r ON r.notion_id = i.notion_id
     LEFT JOIN platform.jobs j
       ON replace(j.notion_id, '-', '') = replace(d.job_id, '-', '')
     WHERE d.kind = 'invoice'
       AND (
         coalesce(d.invoice_type, '') IN ('final', 'stage1', 'stage2')
         OR coalesce(d.sections->>'invoiceType', '') IN ('final', 'stage1', 'stage2')
       )
       AND coalesce(d.sections->>'paidAt', '') = ''
       AND coalesce(d.number, '') NOT IN ('TEST_INV_S901', 'TEST_INV_S902') AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R0%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R1%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R2%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R3%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R4%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R5%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R6%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R7%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R8%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R9%'
       AND coalesce(d.job_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(d.job_id, '') NOT LIKE 'stage2cd-%-emoro' AND coalesce(d.job_id, '') NOT LIKE 'stage2cd-%-emporo'`;
  let rows: { id: string; number: string | null; business: string; job_id: string; is_test: boolean | string | null; property_address: string | null; sections: unknown; issue_date: string | Date | null; sent: boolean | string | null; sent_at: string | Date | null; notion_status?: string | null; notion_paid_date?: string | null; job_status?: string | null; invoice_notion_id?: string | null; review_state?: string | null; document_status?: string | null; delivery_status?: string | null; payment_status?: string | null }[];
  try {
    rows = await query(sql);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code?: string }).code ?? "") : "";
    if (code !== "42P01" && code !== "42703") throw error;
    rows = await query(
      `SELECT d.id::text AS id, d.number, d.business, d.job_id, d.is_test, d.property_address, d.sections, d.issue_date::text AS issue_date,
        EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'sent') AS sent,
        (SELECT max(e.at) FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'sent') AS sent_at,
        coalesce(i.status, '') AS notion_status,
        coalesce(i.paid_date, '') AS notion_paid_date,
        coalesce(j.status, '') AS job_status,
        i.notion_id AS invoice_notion_id
       FROM platform.billing_docs d
       LEFT JOIN platform.invoices i
         ON i.business = d.business
        AND replace(coalesce(i.invoice_number, ''), ' ', '') = replace(coalesce(d.number, ''), ' ', '')
       LEFT JOIN platform.jobs j
         ON replace(j.notion_id, '-', '') = replace(d.job_id, '-', '')
       WHERE d.kind = 'invoice'
         AND (
           coalesce(d.invoice_type, '') IN ('final', 'stage1', 'stage2')
           OR coalesce(d.sections->>'invoiceType', '') IN ('final', 'stage1', 'stage2')
         )
         AND coalesce(d.sections->>'paidAt', '') = ''
         AND coalesce(d.number, '') NOT IN ('TEST_INV_S901', 'TEST_INV_S902') AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R0%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R1%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R2%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R3%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R4%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R5%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R6%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R7%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R8%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R9%'
         AND coalesce(d.job_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(d.job_id, '') NOT LIKE 'stage2cd-%-emoro' AND coalesce(d.job_id, '') NOT LIKE 'stage2cd-%-emporo'`,
    );
  }
  return rows.filter((row) => {
    if (invoiceCountsAsPaid(row.notion_status ?? "", row.notion_paid_date ?? "")) return true;
    return !invoiceRowExcludedFromChasing({
      ...row,
      invoicePresent: Boolean(row.invoice_notion_id),
    });
  });
}

/** Stage invoices copied from Notion that have no platform billing row yet. */
export async function listSyncedStageInvoices(query: Query): Promise<{ id: string; number: string | null; business: string; job_id: string; property_address: string | null; title: string | null; issue_date: string | null; notion_status: string | null; notion_paid_date: string | null; job_status: string | null; invoice_type: string | null; pm_email: string | null; reminded: boolean | string | null }[]> {
  let rows: { id: string; number: string | null; business: string; job_id: string; property_address: string | null; title: string | null; issue_date: string | null; notion_status: string | null; notion_paid_date: string | null; job_status: string | null; invoice_type: string | null; pm_email: string | null; reminded: boolean | string | null; review_state?: string | null }[];
  try {
    rows = await query(
      `SELECT i.notion_id AS id, i.invoice_number AS number, i.business, coalesce(i.job_id, '') AS job_id,
        coalesce(j.address, '') AS property_address, coalesce(j.title, '') AS title,
        i.issue_date, coalesce(i.status, '') AS notion_status, coalesce(i.paid_date, '') AS notion_paid_date,
        coalesce(j.status, '') AS job_status, i.invoice_type, coalesce(i.pm_email, '') AS pm_email,
        i.document_status, i.delivery_status, i.payment_status, r.review_state,
        EXISTS (
          SELECT 1 FROM platform.billing_events e
          WHERE e.action = 'reminded' AND e.detail->>'notionId' = i.notion_id
        ) AS reminded
       FROM platform.invoices i
       LEFT JOIN platform.invoice_lifecycle_review r ON r.notion_id = i.notion_id
       LEFT JOIN platform.jobs j ON j.notion_id = i.job_id
       WHERE i.invoice_type IN ('Stage 1', 'Stage 2')
         AND coalesce(i.invoice_number, '') NOT IN ('TEST_INV_S901', 'TEST_INV_S902') AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R0%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R1%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R2%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R3%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R4%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R5%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R6%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R7%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R8%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R9%'
         AND coalesce(i.job_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(i.job_id, '') NOT LIKE 'stage2cd-%-emoro' AND coalesce(i.job_id, '') NOT LIKE 'stage2cd-%-emporo'
         AND NOT EXISTS (
           SELECT 1 FROM platform.billing_docs billed
           WHERE billed.kind = 'invoice'
             AND replace(coalesce(billed.number, ''), ' ', '') = replace(coalesce(i.invoice_number, ''), ' ', '')
         )`,
    );
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code?: string }).code ?? "") : "";
    if (code !== "42P01" && code !== "42703") throw error;
    rows = await query(
      `SELECT i.notion_id AS id, i.invoice_number AS number, i.business, coalesce(i.job_id, '') AS job_id,
        coalesce(j.address, '') AS property_address, coalesce(j.title, '') AS title,
        i.issue_date, coalesce(i.status, '') AS notion_status, coalesce(i.paid_date, '') AS notion_paid_date,
        coalesce(j.status, '') AS job_status, i.invoice_type, coalesce(i.pm_email, '') AS pm_email,
        EXISTS (
          SELECT 1 FROM platform.billing_events e
          WHERE e.action = 'reminded' AND e.detail->>'notionId' = i.notion_id
        ) AS reminded
       FROM platform.invoices i
       LEFT JOIN platform.jobs j ON j.notion_id = i.job_id
       WHERE i.invoice_type IN ('Stage 1', 'Stage 2')
         AND coalesce(i.invoice_number, '') NOT IN ('TEST_INV_S901', 'TEST_INV_S902') AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R0%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R1%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R2%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R3%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R4%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R5%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R6%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R7%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R8%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R9%'
         AND coalesce(i.job_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(i.job_id, '') NOT LIKE 'stage2cd-%-emoro' AND coalesce(i.job_id, '') NOT LIKE 'stage2cd-%-emporo'
         AND NOT EXISTS (
           SELECT 1 FROM platform.billing_docs billed
           WHERE billed.kind = 'invoice'
             AND replace(coalesce(billed.number, ''), ' ', '') = replace(coalesce(i.invoice_number, ''), ' ', '')
         )`,
    );
  }
  return rows.filter((row) => {
    if (invoiceCountsAsPaid(row.notion_status ?? "", row.notion_paid_date ?? "")) return true;
    return !invoiceRowExcludedFromChasing({ ...row, invoicePresent: true });
  });
}

/** One reminder for a Notion invoice that has no billing row. A second claim changes nothing. */
export async function claimSyncedStageReminder(input: { query: Query; notionId: string; number: string; sentAt: string }): Promise<boolean> {
  const rows = await input.query<{ id: string }>(
    `INSERT INTO platform.billing_events (doc_id, actor, action, detail)
     SELECT NULL, 'billing-shadow', 'reminded', $1::jsonb
     WHERE NOT EXISTS (
       SELECT 1 FROM platform.billing_events e
       WHERE e.action = 'reminded' AND e.detail->>'notionId' = $2
     )
     RETURNING id::text AS id`,
    [JSON.stringify({ notionId: input.notionId, number: input.number, sentAt: input.sentAt }), input.notionId],
  );
  return Boolean(rows[0]?.id);
}

/** Removes that claim when the email was not sent. */
export async function releaseSyncedStageReminder(input: { query: Query; notionId: string; sentAt: string }): Promise<void> {
  await input.query(
    `DELETE FROM platform.billing_events
     WHERE action = 'reminded' AND detail->>'notionId' = $1 AND detail->>'sentAt' = $2`,
    [input.notionId, input.sentAt],
  );
}

/** Claims the one reminder. A second claim, including a concurrent one, changes nothing. Notion is not written. */
export async function claimInvoiceReminder(input: { query: Query; id: string; sentAt: string }): Promise<boolean> {
  const rows = await input.query<{ id: string }>(
    `UPDATE platform.billing_docs
     SET sections = coalesce(sections, '{}'::jsonb) || $2::jsonb
     WHERE id = $1::uuid
       AND coalesce(sections->>'reminderSentAt', '') = ''
       AND coalesce(sections->>'paidAt', '') = ''
     RETURNING id::text AS id`,
    [input.id, JSON.stringify({ reminderSentAt: input.sentAt, overdue: true })],
  );
  return Boolean(rows[0]?.id);
}

/** Gives the reminder back when the email was not sent. */
export async function releaseInvoiceReminder(input: { query: Query; id: string; sentAt: string }): Promise<void> {
  await input.query(
    `UPDATE platform.billing_docs
     SET sections = coalesce(sections, '{}'::jsonb) || '{"reminderSentAt":"","overdue":false}'::jsonb
     WHERE id = $1::uuid AND sections->>'reminderSentAt' = $2`,
    [input.id, input.sentAt],
  );
}

export async function recordInvoiceReminder(input: { query: Query; id: string; sentAt: string }): Promise<void> {
  await input.query(
    `INSERT INTO platform.billing_events (doc_id, actor, action, detail) VALUES ($1::uuid, 'billing-shadow', 'reminded', $2::jsonb)`,
    [input.id, JSON.stringify({ sentAt: input.sentAt })],
  );
}

/** Records Paid on the test invoice. Notion is not written. */
export async function saveInvoicePaid(input: { query: Query; id: string; paidAt: string; changedJob: boolean; previousStatus: string }): Promise<void> {
  await input.query(
    `UPDATE platform.billing_docs SET sections = coalesce(sections, '{}'::jsonb) || $2::jsonb WHERE id = $1::uuid`,
    [input.id, JSON.stringify({ paidAt: input.paidAt, paid: true })],
  );
  await input.query(
    `INSERT INTO platform.billing_events (doc_id, actor, action, detail) VALUES ($1::uuid, 'billing-shadow', 'paid', $2::jsonb)`,
    [input.id, JSON.stringify({ paidAt: input.paidAt, changedJob: input.changedJob, previousStatus: input.previousStatus })],
  );
}

export async function lastPaidDetail(input: { query: Query; id: string }): Promise<{ changedJob: boolean; previousStatus: string }> {
  const rows = await input.query<{ detail: unknown }>(
    `SELECT detail FROM platform.billing_events WHERE doc_id = $1::uuid AND action = 'paid' ORDER BY at DESC LIMIT 1`,
    [input.id],
  );
  const detail = rows[0]?.detail && typeof rows[0].detail === "object" ? rows[0].detail as Record<string, unknown> : {};
  return { changedJob: detail.changedJob === true, previousStatus: textOf(detail.previousStatus) };
}

/** Clears Paid and leaves the sent event in place. Notion is not written. */
export async function clearInvoicePaid(input: { query: Query; id: string }): Promise<void> {
  await input.query(
    `UPDATE platform.billing_docs SET sections = coalesce(sections, '{}'::jsonb) || $2::jsonb WHERE id = $1::uuid`,
    [input.id, JSON.stringify({ paidAt: "", paid: false })],
  );
  await input.query(
    `INSERT INTO platform.billing_events (doc_id, actor, action, detail) VALUES ($1::uuid, 'billing-shadow', 'unpaid', '{}'::jsonb)`,
    [input.id],
  );
}

/** Sets the platform job status. Notion is not written. */
export async function setPlatformJobStatus(input: { query: Query; jobId: string; business: string; title: string; status: string; protectComplete?: boolean }): Promise<string> {
  const previous = await input.query<{ status: string | null }>(
    `SELECT status FROM platform.jobs WHERE replace(notion_id, '-', '') = replace($1, '-', '') LIMIT 1`,
    [input.jobId],
  );
  const before = previous[0]?.status ?? "";
  if (input.protectComplete && /^complete$/i.test(before.trim()) && !/^complete$/i.test(input.status.trim())) return before;
  const mapped = mapStatus(input.status);
  const label = mapped?.label ?? input.status;
  const main = mapped?.main ?? "";
  const updated = await input.query<{ notion_id: string }>(
    `UPDATE platform.jobs SET status = $2, status_raw = $2, status_main = $3, edited_at = now() WHERE replace(notion_id, '-', '') = replace($1, '-', '') RETURNING notion_id`,
    [input.jobId, label, main || label],
  );
  if (updated.length > 0 || !mapped) return before;
  await input.query(
    `INSERT INTO platform.jobs (notion_id, business, title, status, contact_state, status_raw, status_main, notion_created_at)
     VALUES ($1, $2, $3, $4, 'has_contact', $4, $5, $6::timestamptz)
     ON CONFLICT (notion_id) DO UPDATE SET status = EXCLUDED.status, status_raw = EXCLUDED.status_raw, status_main = EXCLUDED.status_main, ${keepJobCreatedAtSql}`,
    [input.jobId, input.business, input.title.slice(0, 200) || "TEST job", mapped.label, mapped.main, await createdAtForOwnJob(input.jobId)],
  );
  return before;
}

/** Records Sent after the invoice was marked sent outside this system. No email is stored. Notion is not written. */
export async function markInvoiceSentOutside(input: { query: Query; id: string; number: string }): Promise<void> {
  await input.query(
    `INSERT INTO platform.billing_events (doc_id, actor, action, detail) VALUES ($1::uuid, 'billing-shadow', 'sent', $2::jsonb)`,
    [input.id, JSON.stringify({ number: input.number.trim(), emailed: false, outside: true })],
  );
}

/** Records Sent after the mailbox accepted the email. Stores the message id so a later reminder can reply on that email. Notion is not written. */
export async function markInvoiceSent(input: { query: Query; id: string; number: string; messageId?: string; subject?: string }): Promise<void> {
  await input.query(
    `INSERT INTO platform.billing_events (doc_id, actor, action, detail) VALUES ($1::uuid, 'billing-shadow', 'sent', $2::jsonb)`,
    [input.id, JSON.stringify({ number: input.number.trim(), emailed: true, messageId: input.messageId?.trim() ?? "" })],
  );
  const messageId = input.messageId?.trim() ?? "";
  if (!messageId) return;
  await input.query(
    `UPDATE platform.billing_docs SET sections = coalesce(sections, '{}'::jsonb) || $2::jsonb WHERE id = $1::uuid`,
    [input.id, JSON.stringify({ gmailMessageId: messageId, emailSubject: (input.subject ?? "").replace(/[\r\n]+/g, " ").trim() })],
  );
}
