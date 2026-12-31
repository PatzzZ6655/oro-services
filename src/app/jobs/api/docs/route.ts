import { openN2AggregateRuntime } from "@/lib/platform/cutover/n2-runtime";
import { loadN2DeskRegistry,validateN2DeskPromoted,splitN2FinancialRows } from "@/lib/platform/cutover/n2-desk-source";
import type { Query } from "@/lib/jobs/queries";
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
import { applyLatestDocumentAmounts, applyStoredDocumentAmounts, fillMissingDocumentAmounts, remainingDocumentAmountReads } from "@/lib/jobs-app/doc-amount-read";
import { neonOnlyOn, neonPrimaryOn } from "@/lib/platform/cutover/flags";
import { listDeskNotionJobs } from "@/lib/sms-reply-jobs";
import { applyCutoffDocList, fillMissingJobCreatedAt, keepNeonOwnedDocList, loadJobCreatedAtMap, neonDocList } from "@/lib/platform/cutover/source";
import { loadQuoteJobScopes } from "@/lib/jobs-app/quote-list-work-scope";
import { SQL_BILLING_DOC_EXCLUDE_STAGE2C } from "@/lib/platform/invoices/synthetic-isolation";

export const maxDuration = 60;

const notionVersion = "2025-09-03";

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function stamp(value: string | Date | null | undefined): string {
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : "";
}

async function notionDocs(business: Business, kind: DocListKind,strict=false): Promise<DocListRow[]> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token){if(strict)throw Error("N2 Notion financial list unconfigured");return []}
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
    if (!response?.ok){if(strict)throw Error("N2 Notion financial list incomplete");break}
    const json = (await response.json()) as { results?: { id?: string; created_time?: string; properties?: Record<string, unknown> }[]; has_more?: boolean; next_cursor?: string | null };
    if(strict&&(!Array.isArray(json.results)||typeof json.has_more!=="boolean"))throw Error("N2 Notion financial page malformed");
    for (const item of json.results ?? []) {
      const row = kind === "quote" ? quoteRowFromNotion(item, business) : invoiceRowFromNotion(item, business);
      if (row) found.push(row);
    }
    if (json.has_more !== true) return found;
    if(!json.next_cursor||json.next_cursor===cursor){if(strict)throw Error("N2 Notion financial cursor incomplete");break}
    cursor = json.next_cursor;
  }
  if(strict)throw Error("N2 Notion financial page limit");
  return found;
}

async function billingDocs(kind: DocListKind, business: Business | "all",query?:Query): Promise<BillingDocListRow[]> {
  const opened = query?{query}:await openBillingQuery();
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
       AND ${SQL_BILLING_DOC_EXCLUDE_STAGE2C}
     ORDER BY d.created_at DESC`,
    [kind, business],
  ).catch(e=>{if(query)throw e;return []});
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
  try{
  const n2=await openN2AggregateRuntime();
  const registry=n2?await loadN2DeskRegistry(n2,"emoro"):[];
  if(n2)for(const company of companies)await validateN2DeskPromoted(n2,registry,company);
  const onlyNeon = neonOnlyOn();
  const useNeon = onlyNeon || neonPrimaryOn();
  // In Neon-only mode, Notion is not a prerequisite for even a read-only
  // financial list. Do not fetch rows only to discard them after cutover.
  const notionRows = onlyNeon ? [] : (await Promise.all(companies.map((company) => notionDocs(company, kind,Boolean(n2))))).flat();
  const allNeonRows = useNeon||n2 ? await neonDocList(kind, business,n2??undefined,onlyNeon||Boolean(n2)) : [];
  const allBilling=await billingDocs(kind,business,n2??undefined);
  const split=n2?splitN2FinancialRows({registry,notion:notionRows,neon:allNeonRows,billing:allBilling}):null;
  const neonRows=split?.ordinaryNeon??allNeonRows;
  const createdByJob = !onlyNeon && neonPrimaryOn() ? await loadJobCreatedAtMap() : new Map<string, string>();
  if (!onlyNeon && neonPrimaryOn()) {
    const notionJobs = (await Promise.all(companies.map((company) => listDeskNotionJobs(company)))).flat();
    fillMissingJobCreatedAt(createdByJob, notionJobs);
  }
  const ordinaryNotion=split?.ordinaryNotion??notionRows;
  const notion = useNeon ? applyCutoffDocList(ordinaryNotion, neonRows, createdByJob) : ordinaryNotion;
  const billing = allBilling.filter(row=>!split||split.ordinaryBilling.includes(row));
  const merged = useNeon
    ? keepNeonOwnedDocList(mergeDocListRows(notion, billing), neonRows, createdByJob)
    : mergeDocListRows(notion, billing);
  const typed = merged.map((row) => ({ ...row, kind: row.kind }));
  const cached = kind === "quote" ? typed : await applyStoredDocumentAmounts(typed);
  const filled = kind !== "quote" && input.fill === true ? await fillMissingDocumentAmounts(cached) : cached;
  const owned = useNeon ? keepNeonOwnedDocList(filled, neonRows, createdByJob) : filled;
  // Read stored/cached amounts first. Historical quotes stay available,
  // but opening the current list never triggers their missing-amount downloads.
  const ordinary = kind === "quote" ? await applyLatestDocumentAmounts(owned) : owned;
  const rows = split ? [...ordinary,...split.canonical] : ordinary;
  if(kind==="quote"&&onlyNeon){
    const scoped=await loadQuoteJobScopes(n2??(await openBillingQuery())?.query??null,rows);
    const currentOrdinary=scoped.slice(0,ordinary.length).filter(row=>row.quoteJobScope!=="history");
    if(input.fill===true)await applyLatestDocumentAmounts(currentOrdinary,true);
    return jobsJson({ok:true,kind,business,rows:scoped,remaining:remainingDocumentAmountReads(currentOrdinary)});
  }
  if(kind==="quote"&&input.fill===true)await applyLatestDocumentAmounts(ordinary,true);
  if(split)return jobsJson({ok:true,kind,business,rows,remaining:remainingDocumentAmountReads(ordinary)});
  return jobsJson({ ok: true, kind, business, rows, remaining: remainingDocumentAmountReads(rows) });
  }catch{return jobsJson({ok:false,message:"Financial document sources could not be verified. Please retry."},503)}
}
