import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { isBusiness, type Business } from "@/lib/jobs-app/types";
import {
  docListSource,
  invoiceRowFromNotion,
  mergeDocListRows,
  quoteRowFromNotion,
  type BillingDocListRow,
  type DocListKind,
  type DocListRow,
} from "@/lib/jobs-app/doc-list";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { invoiceCountsAsSent } from "@/lib/platform/billing/invoice-doc";
import { applyStoredDocumentAmounts, fillMissingDocumentAmounts, remainingDocumentAmountReads } from "@/lib/jobs-app/doc-amount-read";

export const maxDuration = 60;

const notionVersion = "2025-09-03";

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function stamp(value: string | Date | null | undefined): string {
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : "";
}

async function notionDocs(business: Business, kind: DocListKind): Promise<DocListRow[]> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return [];
  const found: DocListRow[] = [];
  let cursor = "";
  for (let page = 0; page < 20; page += 1) {
    const body: Record<string, unknown> = { page_size: 100, sorts: [{ timestamp: "created_time", direction: "descending" }] };
    if (cursor) body.start_cursor = cursor;
    const response = await fetch(`https://api.notion.com/v1/data_sources/${docListSource(business, kind)}/query`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (!response?.ok) break;
    const json = (await response.json()) as { results?: { id?: string; created_time?: string; properties?: Record<string, unknown> }[]; has_more?: boolean; next_cursor?: string | null };
    for (const item of json.results ?? []) {
      const row = kind === "quote" ? quoteRowFromNotion(item, business) : invoiceRowFromNotion(item, business);
      if (row) found.push(row);
    }
    if (json.has_more !== true || !json.next_cursor) break;
    cursor = json.next_cursor;
  }
  return found;
}

async function neonDocs(kind: DocListKind, business: Business | "all"): Promise<DocListRow[]> {
  const opened = await openBillingQuery();
  if (!opened) return [];
  if (kind === "quote") {
    const rows = await opened.query<{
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
  const rows = await opened.query<{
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

async function billingDocs(kind: DocListKind, business: Business | "all"): Promise<BillingDocListRow[]> {
  const opened = await openBillingQuery();
  if (!opened) return [];
  const rows = await opened.query<{
    id: string;
    business: string;
    job_id: string;
    number: string | null;
    note: string | null;
    property_address: string | null;
    sections: unknown;
    created_at: string | Date | null;
    due_date: string | Date | null;
    total_inc_gst: string | number | null;
    invoice_type: string | null;
    status: string | null;
    any_sent?: unknown;
    emailed?: unknown;
  }>(
    `SELECT d.id::text AS id, d.business, d.job_id, d.number, d.note, d.property_address, d.sections, d.created_at,
            d.due_date::text AS due_date, d.total_inc_gst, d.invoice_type, d.status,
            EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'sent') AS any_sent,
            EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'sent' AND e.detail->>'emailed' = 'true') AS emailed
     FROM platform.billing_docs d
     WHERE d.kind = $1 AND ($2 = 'all' OR d.business = $2)
     ORDER BY d.created_at DESC`,
    [kind, business],
  ).catch(() => []);
  return rows.flatMap((row) => {
    if (row.business !== "emoro" && row.business !== "emporo") return [];
    const sections = row.sections && typeof row.sections === "object" ? row.sections as Record<string, unknown> : {};
    const number = textOf(row.number) || textOf(sections.invoiceNumber) || textOf(sections.quoteNumber) || textOf(row.note);
    if (!number) return [];
    const amount = textOf(sections.amountInc) || (row.total_inc_gst == null || row.total_inc_gst === "" ? "" : Number(row.total_inc_gst).toFixed(2));
    const pdfId = textOf(sections.pdfId);
    const sent = invoiceCountsAsSent(number, row.any_sent === true || row.any_sent === "t" || row.any_sent === "true", row.emailed === true || row.emailed === "t" || row.emailed === "true");
    return [{
      id: row.id,
      kind,
      business: row.business,
      jobId: row.job_id,
      number,
      address: textOf(row.property_address),
      amountInc: amount === "NaN" ? "" : amount,
      dueOn: textOf(sections.dueDate) || stamp(row.due_date).slice(0, 10),
      createdAt: stamp(row.created_at),
      docId: textOf(sections.docId),
      pdfUrl: pdfId ? `https://drive.google.com/file/d/${pdfId}/view` : textOf(sections.pdfUrl),
      invoiceType: textOf(sections.invoiceType) || textOf(row.invoice_type),
      sent,
      paidAt: textOf(sections.paidAt),
      status: textOf(row.status) === "issued" ? (kind === "quote" ? "Quote Sent_Webhook" : "Sent") : "Draft",
    }];
  });
}

export async function POST(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const input = body && typeof body === "object" ? body as { kind?: unknown; business?: unknown; fill?: unknown } : {};
  const kind: DocListKind = input.kind === "invoice" ? "invoice" : "quote";
  const business = input.business === "all" ? "all" : isBusiness(input.business) ? input.business : "emoro";
  const companies: Business[] = business === "all" ? ["emoro", "emporo"] : [business];
  const neonPrimary = (process.env.PLATFORM_NEON_PRIMARY ?? "") === "1";
  const notion = neonPrimary ? await neonDocs(kind, business) : (await Promise.all(companies.map((company) => notionDocs(company, kind)))).flat();
  const billing = await billingDocs(kind, business);
  const merged = mergeDocListRows(notion, billing);
  const cached = await applyStoredDocumentAmounts(merged);
  const rows = input.fill === true ? await fillMissingDocumentAmounts(cached) : cached;
  return jobsJson({ ok: true, kind, business, rows, remaining: remainingDocumentAmountReads(rows) });
}
