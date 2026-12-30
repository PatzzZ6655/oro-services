import type { Business } from "@/lib/jobs-app/types";
import type { Query } from "@/lib/jobs/queries";
import { platformSources } from "@/lib/platform/catalog";
import { createdAt, dateStart, notionId, plain, relationIds, selectName, type NotionPage } from "@/lib/platform/fields";
import { mapInvoice, mapJob, mapQuote } from "@/lib/platform/map";
import { syncAllowed } from "@/lib/platform/parallel/report";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { neonPrimaryOn, neonOnlyOn, notionExitGuardOn } from "@/lib/platform/cutover/flags";
import { compactNotionId, isNativeBackupPage } from "@/lib/platform/cutover/native-copy";
import { ownDatabaseForCreatedAt } from "@/lib/platform/cutover/cutoff";
import { keepJobCreatedAtSql } from "@/lib/platform/jobs/created-at";
import { quoteKeepsDocumentAmount } from "@/lib/jobs-app/quote-amount-store";
import { N1OwnershipHold, strictPageId } from "@/lib/platform/cutover/n1-ownership";
import { openN2Runtime } from "@/lib/platform/cutover/n2-runtime";
import { guardN1Copy } from "./n1-copy-guard";
import { runQueryTransaction, queryTransactionRunner } from "@/lib/platform/invoices/query-transaction";
import { writeInvoiceWithLifecycle } from "@/lib/platform/invoices/lifecycle-write";

const notionVersion = "2025-09-03";

export const syncBudgetMs = 8_000;
export const syncPageSize = 20;

export type SyncKind = "job" | "invoice" | "quote" | "visit";

export type SyncSource = { kind: SyncKind; business: Business; id: string };

/** Emoro and Plumbing jobs, invoices, quotes, then visit rows. One pass, resumed across calls. */
export const syncSources: readonly SyncSource[] = [
  { kind: "job", business: "emoro", id: platformSources.emoro.jobs },
  { kind: "job", business: "emporo", id: platformSources.emporo.jobs },
  { kind: "invoice", business: "emoro", id: platformSources.emoro.invoices },
  { kind: "invoice", business: "emporo", id: platformSources.emporo.invoices },
  { kind: "quote", business: "emoro", id: platformSources.emoro.quotes },
  { kind: "quote", business: "emporo", id: platformSources.emporo.quotes },
  { kind: "visit", business: "emoro", id: "41e91037-f9ca-8149-a2af-000bdea154a6" },
  { kind: "visit", business: "emporo", id: "41e91037-f9ca-8122-bd4c-000bef5afe1a" },
];

export type SyncState = { watermark: string; source: number; cursor: string; cycleStart: string };

export type SyncCounts = Record<SyncKind, number> & { inactive: number };

export type SyncReport = {
  ok: true;
  skipped?: boolean;
  dryRun: boolean;
  wrote: boolean;
  resumed: boolean;
  done: boolean;
  counts: SyncCounts;
  source: string;
  watermark: string;
};

const emptyCounts = (): SyncCounts => ({ job: 0, invoice: 0, quote: 0, visit: 0, inactive: 0 });

export function pageIsInactive(page: { archived?: unknown; in_trash?: unknown }): boolean {
  return page.archived === true || page.in_trash === true;
}

export function freshSyncState(now: Date): SyncState {
  const stamp = now.toISOString();
  return { watermark: "1970-01-01T00:00:00.000Z", source: 0, cursor: "", cycleStart: stamp };
}

const ensureSql = [
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS status_raw text`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS scheduled_end text`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS address text`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS edited_at timestamptz`,
  `ALTER TABLE platform.invoices ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`,
  `ALTER TABLE platform.quotes ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`,
  `ALTER TABLE platform.job_visits ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`,
  `CREATE TABLE IF NOT EXISTS platform.sync_state (
      id text PRIMARY KEY,
      watermark timestamptz NOT NULL,
      source_index integer NOT NULL,
      start_cursor text NOT NULL DEFAULT '',
      cycle_start timestamptz NOT NULL
    )`,
];

function money(value: string): string | null {
  const number = Number(value.trim());
  return value.trim() && Number.isFinite(number) ? number.toFixed(2) : null;
}

function stamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" && value ? value : "";
}

async function readState(query: Query, now: Date): Promise<SyncState> {
  const rows = await query<{ watermark: string | Date; source_index: number; start_cursor: string; cycle_start: string | Date }>(
    `SELECT watermark, source_index, start_cursor, cycle_start FROM platform.sync_state WHERE id = 'notion'`,
  );
  const row = rows[0];
  if (!row) return freshSyncState(now);
  return {
    watermark: stamp(row.watermark) || "1970-01-01T00:00:00.000Z",
    source: Number(row.source_index) || 0,
    cursor: row.start_cursor ?? "",
    cycleStart: stamp(row.cycle_start) || now.toISOString(),
  };
}

async function saveState(query: Query, state: SyncState): Promise<void> {
  await query(
    `INSERT INTO platform.sync_state (id, watermark, source_index, start_cursor, cycle_start)
     VALUES ('notion', $1, $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET
       watermark = EXCLUDED.watermark,
       source_index = EXCLUDED.source_index,
       start_cursor = EXCLUDED.start_cursor,
       cycle_start = EXCLUDED.cycle_start`,
    [state.watermark, state.source, state.cursor, state.cycleStart],
  );
}

async function queryNotion(input: { source: SyncSource; watermark: string; cursor: string; token: string; fetchImpl: typeof fetch; strict?:boolean }): Promise<{ pages: NotionPage[]; cursor: string } | null> {
  const response = await input.fetchImpl(`https://api.notion.com/v1/data_sources/${input.source.id}/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({
      page_size: input.strict ? 1 : syncPageSize,
      sorts: [{ timestamp: "last_edited_time", direction: "ascending" }],
      filter: { timestamp: "last_edited_time", last_edited_time: { on_or_after: input.watermark } },
      ...(input.cursor ? { start_cursor: input.cursor } : {}),
    }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) return null;
  const json = (await response.json()) as { results?: NotionPage[]; has_more?: unknown; next_cursor?: unknown };
  if(input.strict&&(!Array.isArray(json.results)||typeof json.has_more!=="boolean"||(json.has_more&&(typeof json.next_cursor!=="string"||!json.next_cursor||json.next_cursor===input.cursor))))return null;
  return {
    pages: json.results ?? [],
    cursor: json.has_more === true && typeof json.next_cursor === "string" ? json.next_cursor : "",
  };
}

type StrictTarget={id:string;jobId?:string};
async function writeJob(query: Query, business: Business, page: NotionPage, strict?:StrictTarget): Promise<boolean> {
  const mapped = mapJob(business, page, []);
  if (!strict && await isNativeBackupPage(query, mapped.notionId || String(page.id ?? ""))) return false;
  if(strict)mapped.notionId=strict.id;
  const raw = selectName(page.properties?.Status);
  const inactive = pageIsInactive(page);
  const rows=await query<{notion_id:string}>(
    `INSERT INTO platform.jobs (
       notion_id, business, title, description, status, status_raw, priority, contact_state,
       scheduled_at, scheduled_end, address, inactive, google_calendar_event_id, notion_created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NULLIF($13, ''), NULLIF($14, '')::timestamptz)
     ON CONFLICT (notion_id) DO UPDATE SET
       status = EXCLUDED.status,
       status_raw = EXCLUDED.status_raw,
       scheduled_at = EXCLUDED.scheduled_at,
       scheduled_end = EXCLUDED.scheduled_end,
       address = CASE WHEN EXCLUDED.address <> '' THEN EXCLUDED.address ELSE platform.jobs.address END,
       google_calendar_event_id = CASE WHEN $13 <> '' THEN $13 ELSE platform.jobs.google_calendar_event_id END,
       inactive = EXCLUDED.inactive,
       copied_at = now(),
       title = CASE WHEN platform.jobs.edited_at IS NULL THEN EXCLUDED.title ELSE platform.jobs.title END,
       description = CASE WHEN platform.jobs.edited_at IS NULL THEN EXCLUDED.description ELSE platform.jobs.description END,
       ${keepJobCreatedAtSql}
       WHERE platform.jobs.business = EXCLUDED.business
       ${strict ? "RETURNING notion_id" : ""}`,
    [mapped.notionId, business, mapped.title, mapped.description, mapped.status, raw, mapped.priority, mapped.contactState, mapped.scheduledAt, mapped.scheduledEnd, mapped.address, inactive, mapped.googleCalendarEventId, mapped.createdAt],
  );
  if(strict&&rows.length!==1)throw new N1OwnershipHold("job_copy_not_written");
  if (mapped.googleCalendarEventId) {
    await query(`UPDATE platform.job_visits SET event_id = $2 WHERE job_id = $1 AND position = 1`, [mapped.notionId, mapped.googleCalendarEventId]);
  }
  return true;
}

async function writeDocuments(query: Query, business: Business, parentKind: "quote" | "invoice", parentId: string, documents: { id: string; label: string; externalId: string; url: string }[]): Promise<void> {
  await query(`DELETE FROM platform.documents WHERE business = $1 AND parent_kind = $2 AND parent_id = $3`, [business, parentKind, parentId]);
  for (const document of documents) {
    if (!document.externalId && !document.url) continue;
    await query(
      `INSERT INTO platform.documents (id, business, parent_kind, parent_id, label, external_id, url)
       VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''), NULLIF($7, ''))
       ON CONFLICT (id) DO UPDATE SET external_id = EXCLUDED.external_id, url = EXCLUDED.url, copied_at = now()
       WHERE platform.documents.business = EXCLUDED.business
         AND platform.documents.parent_kind = EXCLUDED.parent_kind
         AND platform.documents.parent_id = EXCLUDED.parent_id`,
      [document.id, business, parentKind, parentId, document.label, document.externalId, document.url],
    );
  }
}

/** Preserve previously registered pointers. A legacy source omission or changed
 * pointer cannot erase/replace an authoritative reference without review. */
export async function writeN1Documents(query: Query,business:Business,parentKind:"quote"|"invoice",parentId:string,documents:{id:string;label:string;externalId:string;url:string}[]){
 if(!queryTransactionRunner(query))throw new N1OwnershipHold("document_transaction_required");
 return runQueryTransaction(query, async query=>{
 const old=await query<{id:string;label:string;external_id:string|null;url:string|null}>(
  "SELECT id,label,external_id,url FROM platform.documents WHERE business=$1 AND parent_kind=$2 AND parent_id=$3 FOR UPDATE",
  [business,parentKind,parentId]);
 const labels=new Set<string>();
 for(const d of documents){if(!d.label||labels.has(d.label)||(!d.externalId&&!d.url))throw new N1OwnershipHold("invalid_document_set");labels.add(d.label)}
 if(new Set(old.map(d=>d.label)).size!==old.length)throw new N1OwnershipHold("duplicate_existing_document_label");
 const byLabel=new Map(documents.map(d=>[d.label,d]));
 for(const d of old){
  const incoming=byLabel.get(d.label);
  if(!incoming||incoming.externalId!==(d.external_id??"")||incoming.url!==(d.url??""))throw new N1OwnershipHold("document_pointer_change_review");
 }
 for(const d of documents){
  if(old.some(x=>x.label===d.label))continue;
  const rows=await query<{id:string}>(`INSERT INTO platform.documents(id,business,parent_kind,parent_id,label,external_id,url)
   VALUES($1,$2,$3,$4,$5,NULLIF($6,''),NULLIF($7,''))
   ON CONFLICT(id) DO NOTHING RETURNING id`,[parentId+":"+d.label,business,parentKind,parentId,d.label,d.externalId,d.url]);
  if(rows.length!==1)throw new N1OwnershipHold("document_identity_conflict");
 }
 });
}

export async function writeSyncedInvoice(query: Query, business: Business, page: NotionPage, strict?:StrictTarget): Promise<void> {
  const mapped = mapInvoice(business, page);
  if(strict){mapped.notionId=strict.id;mapped.jobId=strict.jobId??mapped.jobId;}
  const amount = money(mapped.amountExGst);
  if(strict&&amount!==null){
    const old=await query<{amount_ex_gst:string|null}>("SELECT amount_ex_gst FROM platform.invoices WHERE notion_id=$1 AND business=$2 FOR UPDATE",[strict.id,business]);
    if(old[0]?.amount_ex_gst!=null&&money(String(old[0].amount_ex_gst))!==amount)throw new N1OwnershipHold("invoice_amount_conflict");
  }
  const written = await writeInvoiceWithLifecycle({
    query,
    notionId: mapped.notionId,
    business,
    status: mapped.status,
    paidDate: mapped.paidDate,
    amountExGst: amount,
    source: "notion_sync",
    invoiceNumber: mapped.invoiceNumber,
    jobId: mapped.jobId,
    invoiceType: mapped.invoiceType,
    issueDate: mapped.issueDate,
    legacyWrite: async (resolvedNotionId, query) => {
      await query(
        `INSERT INTO platform.invoices (
           notion_id, business, invoice_number, job_id, status, invoice_type, issue_date, paid_date, amount_ex_gst, inactive
         ) VALUES (
           $1, $2, $3, (SELECT notion_id FROM platform.jobs WHERE notion_id = $4), $5, $6, NULLIF($7, ''), NULLIF($8, ''), $9, $10
         )
         ON CONFLICT (notion_id) DO UPDATE SET
           invoice_number = CASE WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.invoice_number ELSE EXCLUDED.invoice_number END,
           job_id = CASE WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.job_id ELSE EXCLUDED.job_id END,
           invoice_type = CASE WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.invoice_type ELSE EXCLUDED.invoice_type END,
           issue_date = CASE WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.issue_date ELSE EXCLUDED.issue_date END,
           paid_date = CASE
             WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.paid_date
             WHEN coalesce(platform.invoices.paid_date, '') <> '' AND coalesce(EXCLUDED.paid_date, '') = '' THEN platform.invoices.paid_date
             ELSE EXCLUDED.paid_date
           END,
           amount_ex_gst = CASE
             WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.amount_ex_gst
             WHEN EXCLUDED.amount_ex_gst IS NULL THEN platform.invoices.amount_ex_gst
             WHEN platform.invoices.amount_ex_gst IS NOT NULL THEN platform.invoices.amount_ex_gst
             ELSE EXCLUDED.amount_ex_gst
           END,
           inactive = CASE WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.inactive ELSE EXCLUDED.inactive END,
           status = CASE
             WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.status
             WHEN lower(coalesce(platform.invoices.status, '')) LIKE 'paid%' AND lower(coalesce(EXCLUDED.status, '')) NOT LIKE 'paid%' THEN platform.invoices.status
             ELSE EXCLUDED.status
           END,
           copied_at = now()
         WHERE coalesce(platform.invoices.business, '') = '' OR platform.invoices.business = EXCLUDED.business
         RETURNING notion_id, business`,
        [resolvedNotionId, business, mapped.invoiceNumber, mapped.jobId, mapped.status, mapped.invoiceType, mapped.issueDate, mapped.paidDate, amount, pageIsInactive(page)],
      );
    },
  });
  if (written.action === "keep") return;
  await query(
    `UPDATE platform.invoices SET inactive = $3
     WHERE business = $2
       AND (notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', ''))`,
    [written.notionId, business, pageIsInactive(page)],
  ).catch((error: unknown) => {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code?: string }).code ?? "") : "";
    if (code !== "42703") throw error;
  });
  if(strict)await writeN1Documents(query,business,"invoice",written.notionId,mapped.documents);
  else await writeDocuments(query, business, "invoice", written.notionId, mapped.documents);
}

async function writeQuote(query: Query, business: Business, page: NotionPage, strict?:StrictTarget): Promise<void> {
  const mapped = mapQuote(business, page);
  if(strict){mapped.notionId=strict.id;mapped.jobId=strict.jobId??mapped.jobId;}
  const candidate=money(mapped.quotedAmountExGst);
  let preserveExisting=false;
  if(strict){
    const old=await query<{quoted_amount_ex_gst:string|null}>("SELECT quoted_amount_ex_gst FROM platform.quotes WHERE notion_id=$1 AND business=$2 FOR UPDATE",[strict.id,business]);
    const saved=old[0]?.quoted_amount_ex_gst;
    if(saved!=null){
      if(candidate!==null&&money(String(saved))!==candidate)throw new N1OwnershipHold("quote_amount_conflict");
      preserveExisting=true;
    }
  }
  const keepAmount = preserveExisting || await quoteKeepsDocumentAmount(query, mapped.notionId);
  const rows=await query<{notion_id:string}>(
    `INSERT INTO platform.quotes (
       notion_id, business, quote_number, job_id, status, pricing_type, issue_date, quoted_amount_ex_gst, inactive
     ) VALUES (
       $1, $2, $3, (SELECT notion_id FROM platform.jobs WHERE notion_id = $4), $5, NULLIF($6, ''), NULLIF($7, ''), $8, $9
     )
     ON CONFLICT (notion_id) DO UPDATE SET
       quote_number = EXCLUDED.quote_number,
       job_id = EXCLUDED.job_id,
       status = EXCLUDED.status,
       pricing_type = EXCLUDED.pricing_type,
       issue_date = EXCLUDED.issue_date,
       quoted_amount_ex_gst = CASE WHEN $10 THEN platform.quotes.quoted_amount_ex_gst ELSE EXCLUDED.quoted_amount_ex_gst END,
       inactive = EXCLUDED.inactive,
       copied_at = now()
       WHERE platform.quotes.business=EXCLUDED.business
       ${strict ? "RETURNING notion_id" : ""}`,
    [mapped.notionId, business, mapped.quoteNumber, mapped.jobId, mapped.status, mapped.pricingType, mapped.issueDate, candidate, pageIsInactive(page), keepAmount],
  );
  if(strict){if(rows.length!==1)throw new N1OwnershipHold("quote_copy_not_written");await writeN1Documents(query,business,"quote",mapped.notionId,mapped.documents)}
  else await writeDocuments(query, business, "quote", mapped.notionId, mapped.documents);
}

function visitFields(page: NotionPage): { id: string; jobId: string; position: number; date: string; time: string; place: string } | null {
  const properties = page.properties ?? {};
  const jobId = relationIds(properties.Job)[0] ?? "";
  if (!jobId) return null;
  const number = properties["Visit #"] && typeof properties["Visit #"] === "object" ? (properties["Visit #"] as { number?: unknown }).number : null;
  const raw = dateStart(properties["Visit Date"]) || dateStart(properties.Date) || dateStart(properties["Scheduled Date"]) || dateStart(properties["Left At"]);
  const time = /T(\d{2}:\d{2})/.exec(raw)?.[1] ?? "";
  return {
    id: notionId(page.id),
    jobId,
    position: typeof number === "number" ? number : 0,
    date: /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : "",
    time,
    place: plain(properties.Place) || selectName(properties.Place),
  };
}

async function writeVisit(query: Query, page: NotionPage,strict?:StrictTarget): Promise<boolean> {
  const visit = visitFields(page);
  if (!visit) return false;
  if(strict){visit.id=strict.id;visit.jobId=strict.jobId??visit.jobId;}
  const rows=await query<{id:string}>(
    `INSERT INTO platform.job_visits (id, job_id, position, visit_date, visit_time, place, event_id, inactive)
     VALUES ($1, $2, $3, $4, $5, $6, '', $7)
     ON CONFLICT (id) DO UPDATE SET
       job_id = EXCLUDED.job_id,
       position = EXCLUDED.position,
       visit_date = EXCLUDED.visit_date,
       visit_time = EXCLUDED.visit_time,
       place = EXCLUDED.place,
       inactive = EXCLUDED.inactive
       ${strict ? "WHERE platform.job_visits.job_id=EXCLUDED.job_id RETURNING id" : ""}`,
    [visit.id, visit.jobId, visit.position, visit.date, visit.time, visit.place, pageIsInactive(page)],
  );
  if(strict&&rows.length!==1)throw new N1OwnershipHold("visit_copy_not_written");
  return true;
}

async function jobCreatedAt(query: Query, jobId: string): Promise<string> {
  if (!jobId.trim()) return "";
  const compact = jobId.replace(/-/g, "").toLowerCase();
  const rows = await query<{ notion_created_at: string | Date | null }>(
    `SELECT notion_created_at FROM platform.jobs WHERE notion_id = $1 OR replace(notion_id, '-', '') = $2 LIMIT 1`,
    [jobId, compact],
  ).catch(() => []);
  const value = rows[0]?.notion_created_at;
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : "";
}

async function rowExists(query: Query, sql: string, id: string): Promise<boolean> {
  const compact = id.replace(/-/g, "").toLowerCase();
  const rows = await query<{ notion_id: string }>(sql, [id, compact]).catch(() => []);
  return rows.length > 0;
}

/** Native jobs keep a local UUID in platform.jobs.notion_id. Backup records the Notion page id on job_edits. */
async function backedUpNativeJob(query: Query, pageId: string): Promise<boolean> {
  const compact = compactNotionId(pageId);
  if (!compact) return false;
  return isNativeBackupPage(query, compact);
}

async function notionJobCreatedAt(jobId: string, token: string, fetchImpl: typeof fetch): Promise<string> {
  if (!jobId.trim() || !token.trim()) return "";
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${jobId}`, {
    method: "GET",
    headers: { authorization: `Bearer ${token}`, "notion-version": notionVersion },
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!response?.ok) return "";
  const json = (await response.json().catch(() => null)) as { created_time?: unknown } | null;
  return typeof json?.created_time === "string" ? json.created_time : "";
}

/** Own-database job time when present; otherwise the Notion job page creation time. Nothing is written. */
async function cutoffJobCreatedAt(
  query: Query,
  jobId: string,
  token: string,
  fetchImpl: typeof fetch,
  notionCreatedByJob: Map<string, string>,
): Promise<string> {
  const copied = (await jobCreatedAt(query, jobId)).trim();
  if (copied) return copied;
  const key = jobId.replace(/-/g, "").toLowerCase();
  if (notionCreatedByJob.has(key)) return notionCreatedByJob.get(key) ?? "";
  const notionCreated = await notionJobCreatedAt(jobId, token, fetchImpl);
  notionCreatedByJob.set(key, notionCreated);
  return notionCreated;
}

/** When Neon owns a post-cutoff job, Notion must not overwrite the existing copy. Missing rows can still be inserted. */
async function skipNeonOwnedCopy(
  query: Query,
  source: SyncSource,
  page: NotionPage,
  token: string,
  fetchImpl: typeof fetch,
  notionCreatedByJob: Map<string, string>,
): Promise<boolean> {
  if (source.kind === "job") {
    const pageId = String(page.id ?? "");
    if (await backedUpNativeJob(query, pageId) || await backedUpNativeJob(query, notionId(page.id))) return true;
  }
  if (source.kind === "visit") {
    const visit = visitFields(page);
    if (visit && await backedUpNativeJob(query, visit.jobId)) return true;
  }
  if (!neonPrimaryOn()) return false;
  if (source.kind === "job") {
    if (!ownDatabaseForCreatedAt(createdAt(page))) return false;
    return rowExists(query, `SELECT notion_id FROM platform.jobs WHERE notion_id = $1 OR replace(notion_id, '-', '') = $2 LIMIT 1`, notionId(page.id) || String(page.id ?? ""));
  }
  if (source.kind === "quote") {
    const mapped = mapQuote(source.business, page);
    const created = await cutoffJobCreatedAt(query, mapped.jobId, token, fetchImpl, notionCreatedByJob);
    if (!ownDatabaseForCreatedAt(created)) return false;
    return rowExists(query, `SELECT notion_id FROM platform.quotes WHERE notion_id = $1 OR replace(notion_id, '-', '') = $2 LIMIT 1`, mapped.notionId);
  }
  if (source.kind === "invoice") {
    const mapped = mapInvoice(source.business, page);
    const created = await cutoffJobCreatedAt(query, mapped.jobId, token, fetchImpl, notionCreatedByJob);
    if (!ownDatabaseForCreatedAt(created)) return false;
    return rowExists(query, `SELECT notion_id FROM platform.invoices WHERE notion_id = $1 OR replace(notion_id, '-', '') = $2 LIMIT 1`, mapped.notionId);
  }
  const visit = visitFields(page);
  if (!visit) return false;
  const created = await cutoffJobCreatedAt(query, visit.jobId, token, fetchImpl, notionCreatedByJob);
  if (!ownDatabaseForCreatedAt(created)) return false;
  return rowExists(query, `SELECT id AS notion_id FROM platform.job_visits WHERE id = $1 OR replace(id, '-', '') = $2 LIMIT 1`, visit.id);
}

/** Fill a missing job creation time from the Notion page. Other job fields stay as they are. */
async function fillMissingJobCreatedAt(query: Query, page: NotionPage): Promise<void> {
  const created = createdAt(page).trim();
  const id = notionId(page.id) || String(page.id ?? "");
  if (!created || !id) return;
  const compact = id.replace(/-/g, "").toLowerCase();
  await query(
    `UPDATE platform.jobs
     SET notion_created_at = $2::timestamptz
     WHERE (notion_id = $1 OR replace(notion_id, '-', '') = $3)
       AND notion_created_at IS NULL`,
    [id, created, compact],
  );
}

async function writePage(query: Query, source: SyncSource, page: NotionPage, strict?:StrictTarget): Promise<boolean> {
  if (source.kind === "job") {
    return writeJob(query, source.business, page,strict);
  }
  if (source.kind === "invoice") {
    await writeSyncedInvoice(query, source.business, page,strict);
    return true;
  }
  if (source.kind === "quote") {
    await writeQuote(query, source.business, page,strict);
    return true;
  }
  return writeVisit(query, page,strict);
}

/** Copies pages edited since the last finished pass. One call stops inside the time budget and the next call continues. */
export async function runCopySync(input: {
  dryRun: boolean;
  branch: string;
  query: Query;
  fetchImpl: typeof fetch;
  token: string;
  now?: Date;
  hour?: number;
  budgetMs?: number;
  sources?: readonly SyncSource[];
  env?: object;
}): Promise<{ status: number; body: SyncReport | { ok: false; message: string } }> {
  const now = input.now ?? new Date();
  const hour = input.hour ?? Number(new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", hour: "numeric", hourCycle: "h23" }).format(now));
  if (!syncAllowed(input.dryRun, hour)) {
    return { status: 200, body: { ok: true, skipped: true, dryRun: input.dryRun, wrote: false, resumed: false, done: false, counts: emptyCounts(), source: "", watermark: "" } };
  }
  if (input.branch === productionBranchId || input.branch.includes(productionBranchId) || input.branch !== testBranchId) {
    return { status: 503, body: { ok: false, message: "Refusing to write this database." } };
  }
  const env=input.env??process.env;
  if(neonOnlyOn(env))return {status:200,body:{ok:true,skipped:true,dryRun:input.dryRun,wrote:false,resumed:false,done:false,counts:emptyCounts(),source:"neon-only",watermark:""}};
  if (!input.token.trim()) return { status: 503, body: { ok: false, message: "Notion is not connected. Nothing was copied." } };
  let n2:Query|null=null;
  try{n2=await openN2Runtime(input.query,env)}catch{return {status:409,body:{ok:false,message:"Notion copy safety hold: authority unavailable"}}}
  if(notionExitGuardOn(env)||n2)return runStrictCopySync({...input,now,hour,env});
  const sources = input.sources ?? syncSources;
  const budget = input.budgetMs ?? syncBudgetMs;
  const started = Date.now();
  if (!input.dryRun) {
    for (const statement of ensureSql) await input.query(statement);
  }
  let state = await readState(input.query, now).catch(() => freshSyncState(now));
  if (state.source === 0 && !state.cursor) state = { ...state, cycleStart: now.toISOString() };
  const counts = emptyCounts();
  const notionCreatedByJob = new Map<string, string>();
  let resumed = false;
  while (state.source < sources.length) {
    const source = sources[state.source] as SyncSource;
    const page = await queryNotion({ source, watermark: state.watermark, cursor: state.cursor, token: input.token, fetchImpl: input.fetchImpl });
    if (!page) return { status: 502, body: { ok: false, message: "Notion did not answer. Nothing more was copied." } };
    for (const item of page.pages) {
      if (!input.dryRun) {
        if (await skipNeonOwnedCopy(input.query, source, item, input.token, input.fetchImpl, notionCreatedByJob)) {
          if (source.kind === "job") await fillMissingJobCreatedAt(input.query, item);
          continue;
        }
        const wrote = await writePage(input.query, source, item);
        if (!wrote) continue;
      } else if (source.kind === "visit" && !visitFields(item)) {
        continue;
      }
      counts[source.kind] += 1;
      if (pageIsInactive(item)) counts.inactive += 1;
    }
    if (page.cursor) {
      state = { ...state, cursor: page.cursor };
      if (Date.now() - started >= budget) {
        resumed = true;
        break;
      }
      continue;
    }
    state = { ...state, source: state.source + 1, cursor: "" };
    if (Date.now() - started >= budget) {
      resumed = state.source < sources.length;
      break;
    }
  }
  const done = state.source >= sources.length;
  if (done) state = { watermark: state.cycleStart, source: 0, cursor: "", cycleStart: state.cycleStart };
  if (!input.dryRun) await saveState(input.query, state);
  const current = sources[Math.min(state.source, sources.length - 1)];
  return {
    status: 200,
    body: {
      ok: true,
      dryRun: input.dryRun,
      wrote: !input.dryRun,
      resumed,
      done,
      counts,
      source: current ? `${current.business} ${current.kind}` : "",
      watermark: state.watermark,
    },
  };
}

function n1PageIdentity(source:SyncSource,item:NotionPage){
 const id=strictPageId(typeof item.id==="string"?item.id:"");
 const parent=(item as NotionPage&{parent?:{data_source_id?:unknown}}).parent;
 if(!parent||typeof parent.data_source_id!=="string"||strictPageId(parent.data_source_id)!==strictPageId(source.id))throw new N1OwnershipHold("notion_source_parent_unverified");
 if(source.kind==="job")return {id,jobId:id};
 if(source.kind==="quote"||source.kind==="invoice"){
  const number=source.kind==="quote"?mapQuote(source.business,item).quoteNumber:mapInvoice(source.business,item).invoiceNumber;
  const prefix=/^(EMB|EMP)_(?:Q|INV|CN|I)_/i.exec(number.trim())?.[1]?.toUpperCase();
  if(prefix&&prefix!==(source.business==="emoro"?"EMB":"EMP"))throw new N1OwnershipHold("document_number_brand_mismatch");
 }
 const keys=source.kind==="quote"?["Job","Job (sync)","Job 1"]:["Job"];
 const parentIds=new Set<string>();
 for(const key of keys){
  const value=item.properties?.[key] as {relation?:unknown;has_more?:unknown}|undefined;
  if(!value)continue;
  if(value.has_more===true||!Array.isArray(value.relation))throw new N1OwnershipHold("notion_parent_relation_incomplete");
  for(const rel of value.relation)parentIds.add(strictPageId(typeof rel?.id==="string"?rel.id:""));
 }
 if(parentIds.size!==1)throw new N1OwnershipHold("notion_parent_relation_ambiguous");
 return {id,jobId:[...parentIds][0]!};
}

/** N1 strict copy uses one locked transaction per complete provider page.
 * Guard/write/cursor checkpoint are atomic. Network pagination occurs outside
 * the transaction; a competing cursor advance causes a hold, not a replay. */
async function runStrictCopySync(input:{dryRun:boolean;branch:string;query:Query;fetchImpl:typeof fetch;token:string;now:Date;hour:number;env:object;budgetMs?:number;sources?:readonly SyncSource[];}):Promise<{status:number;body:SyncReport|{ok:false;message:string}}>{
 const sources=input.sources??syncSources,counts=emptyCounts(),started=Date.now(),budget=input.budgetMs??syncBudgetMs;
 const now=input.now;
 try{
  let persisted=await readState(input.query,now),state={...persisted};
  if(state.source<0||state.source>=sources.length)throw new N1OwnershipHold("invalid_cursor_state");
  if(state.source===0&&!state.cursor)state={...state,cycleStart:now.toISOString()};
  while(state.source<sources.length){
   const source=sources[state.source]!;
   const page=await queryNotion({source,watermark:state.watermark,cursor:state.cursor,token:input.token,fetchImpl:input.fetchImpl,strict:true});
   if(!page)throw new N1OwnershipHold("notion_page_incomplete");
   const next=page.cursor?{...state,cursor:page.cursor}:{...state,source:state.source+1,cursor:""};
   const done=next.source>=sources.length;
   const checkpoint=done?{watermark:next.cycleStart,source:0,cursor:"",cycleStart:next.cycleStart}:next;
   if(input.dryRun){for(const item of page.pages){counts[source.kind]++;if(pageIsInactive(item))counts.inactive++}}
   else{
    await runQueryTransaction(input.query,async tx=>{
     await tx("SELECT pg_advisory_xact_lock(hashtext($1))",["n1-copy:cursor"]);
     const actual=await readState(tx,now);
     if(JSON.stringify(actual)!==JSON.stringify(persisted))throw new N1OwnershipHold("cursor_concurrent_change");
     for(const item of page.pages){
      const {id:recordId,jobId}=n1PageIdentity(source,item);
      const target=await guardN1Copy({query:tx,kind:source.kind,business:source.business,id:recordId,jobId,sourceCreated:createdAt(item),env:input.env});
      if(target.skip)continue;
      if(!await writePage(tx,source,item,target))throw new N1OwnershipHold("copy_not_written");
      counts[source.kind]++;if(pageIsInactive(item))counts.inactive++;
     }
     await saveState(tx,checkpoint);
    });
   }
   persisted=checkpoint;state=next;
   if(done||Date.now()-started>=budget)return {status:200,body:{ok:true,dryRun:input.dryRun,wrote:!input.dryRun,resumed:!done,done,counts,source:done?"":`${source.business} ${source.kind}`,watermark:checkpoint.watermark}};
  }
  throw new N1OwnershipHold("invalid_cursor_state");
 }catch(e){return {status:409,body:{ok:false,message:e instanceof N1OwnershipHold?e.message:"Notion copy safety hold: transaction or source failed"}}}
}
