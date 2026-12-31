import { openN2Runtime,assertN2CalendarJob } from "./n2-runtime";
import { neonOnlyOn, notionExitGuardOn } from "./flags";
import { readOwnedContactGroups } from "./owned-contact-groups";
import { N1OwnershipHold, n1Query, resolveN1Owner, strictPageId } from "./n1-ownership";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import type { JobContact, JobRecord } from "@/lib/jobs-app/job-record";
import { contactRole } from "@/lib/jobs-app/contact-groups";
import { neighbourProgress } from "@/lib/jobs-app/contact-groups";
import { cleanJobId } from "@/lib/jobs-app/webhooks";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { deskScopeStatusFilter, type DeskListScope } from "@/lib/jobs-app/desk-list";
import type { SmsOpenJob } from "@/lib/sms-reply-jobs";
import type { TodayRow } from "@/lib/jobs-app/jobs-today";
import { SQL_JOB_EXCLUDE_STAGE2C_J } from "@/lib/platform/invoices/synthetic-isolation";

type JobRow = {
  notion_id: string;
  business: string;
  title: string | null;
  address: string | null;
  status: string | null;
  status_raw: string | null;
  description: string | null;
  scheduled_at: string | null;
  departed_at: string | null;
  completed_at: string | null;
  key_pickup_on: string | null;
  keys_returned: boolean | null;
  keys_returned_at: string | null;
  key_email_status: string | null;
  neighbour_contacted: string | null;
  contact_party: string | null;
  intro_email_status: string | null;
  email_msg_id: string | null;
  notion_created_at: string | Date | null;
  edited_at: string | Date | null;
  customer_name: string | null;
  pm_email: string | null;
};

function sameId(value: string): string {
  return value.replace(/-/g, "").toLowerCase();
}

function idForms(value: string): [string, string] {
  const compact = sameId(value);
  if (compact.length === 32) {
    return [value, `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`];
  }
  return [value, compact];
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

const jobSelect = `SELECT j.notion_id, j.business, j.title, j.address, j.status, j.status_raw, j.description,
    j.scheduled_at, j.departed_at, j.completed_at, j.key_pickup_on, j.keys_returned, j.keys_returned_at,
    j.key_email_status, j.neighbour_contacted, j.contact_party, j.intro_email_status, j.email_msg_id, j.notion_created_at,
    c.name AS customer_name, c.email AS pm_email
  FROM platform.jobs j
  LEFT JOIN platform.contacts c ON c.notion_id = j.customer_id`;

export async function loadNeonJobMeta(jobId: string, query?: Query | null): Promise<{ createdAt: string; title: string; address: string; phone: string; business: string } | null> {
  const id = cleanJobId(jobId) ?? "";
  const db = query === undefined ? await openCopy() : query;
  if (!db || !id) return null;
  const forms = idForms(id);
  const rows = await db<{ notion_created_at: string | Date | null; title: string | null; address: string | null; business: string; phone: string | null }>(
    `SELECT j.notion_created_at, j.title, j.address, j.business,
            (SELECT t.phone FROM platform.job_tenants t WHERE t.job_id = j.notion_id OR t.job_id = $3 LIMIT 1) AS phone
     FROM platform.jobs j
     WHERE j.notion_id = $1 OR j.notion_id = $2
     LIMIT 1`,
    [forms[0], forms[1], forms[1]],
  ).catch(() => []);
  const row = rows[0];
  if (!row) return null;
  return {
    createdAt: stamp(row.notion_created_at),
    title: row.title ?? "",
    address: row.address ?? "",
    phone: row.phone ?? "",
    business: row.business,
  };
}

export async function loadNeonJob(business: Business, jobId: string, query?: Query | null): Promise<JobRecord | null> {
  const id = cleanJobId(jobId) ?? "";
  const db = query === undefined ? await openCopy() : query;
  if (!db || !id) return null;
  const forms = idForms(id);
  const rows = await db<JobRow>(
    `${jobSelect} WHERE j.business = $1 AND (j.notion_id = $2 OR j.notion_id = $3) AND coalesce(j.inactive, false) = false LIMIT 1`,
    [business, forms[0], forms[1]],
  ).catch(() => []);
  const row = rows[0];
  if (!row) return null;
  const contacts = neonOnlyOn() ? (await readOwnedContactGroups(db, business, row.notion_id)).map(group => group.contact) : await loadOwnedContacts(db, forms);
  return {
    business,
    jobId: id,
    title: row.title ?? "",
    address: row.address ?? "",
    status: (row.status_raw || row.status || "").trim(),
    scheduled: row.scheduled_at ?? "",
    vacant: (row.contact_party ?? "") === "vacant",
    contactParty: row.contact_party ?? "",
    keyPickupDate: row.key_pickup_on ?? "",
    keyEmailStatus: row.key_email_status ?? "",
    keysReturned: row.keys_returned === true,
    keysReturnedAt: row.keys_returned_at ?? "",
    neighbour: neighbourProgress(row.neighbour_contacted ?? ""),
    neighbourAt: "",
    description: row.description ?? "",
    customer: row.customer_name ?? "",
    pmEmail: row.pm_email ?? "",
    pmPhone: "",
    contacts,
    createdAt: stamp(row.notion_created_at),
    introEmailStatus: row.intro_email_status ?? "",
    emailMsgId: row.email_msg_id ?? "",
    departedAt: row.departed_at ?? "",
    completedAt: row.completed_at ?? "",
    firstBookingAt: await loadFirstBookingAt(db, forms),
    ...(await ownJobNotionLink(db, row.notion_id || id)),
  };
}

async function loadFirstBookingAt(db: Query, forms: [string, string]): Promise<string> {
  const rows = await db<{ first_booking_sms_at: string | Date | null }>(
    `SELECT first_booking_sms_at FROM platform.jobs WHERE notion_id = $1 OR notion_id = $2 LIMIT 1`,
    [forms[0], forms[1]],
  ).catch(() => []);
  return stamp(rows[0]?.first_booking_sms_at);
}

/** Own-database contacts keep the role saved on the job. Tenants already stored only in job_tenants stay tenants. */
async function loadOwnedContacts(db: Query, forms: [string, string]): Promise<JobContact[]> {
  type Linked = { id: string; name: string | null; phone: string | null; email: string | null; role: string | null; note?: string | null };
  const linked = await db<Linked>(
    `SELECT c.notion_id AS id, c.name, c.phone, c.email, jc.role, jc.note
     FROM platform.job_contacts jc
     JOIN platform.contacts c ON c.notion_id = jc.contact_id
     WHERE (jc.job_id = $1 OR jc.job_id = $2) AND jc.role <> 'customer'`,
    [forms[0], forms[1]],
  ).catch(() => db<Linked>(
    `SELECT c.notion_id AS id, c.name, c.phone, c.email, jc.role
     FROM platform.job_contacts jc
     JOIN platform.contacts c ON c.notion_id = jc.contact_id
     WHERE (jc.job_id = $1 OR jc.job_id = $2) AND jc.role <> 'customer'`,
    [forms[0], forms[1]],
  ).catch(() => []));
  const contacts: JobContact[] = linked.map((row) => ({
    pageId: row.id,
    name: row.name ?? "",
    phone: row.phone ?? "",
    email: row.email ?? "",
    role: contactRole(row.role ?? ""),
    note: row.note ?? "",
    googleStatus: "",
  }));
  const seen = new Set(contacts.map((contact) => contact.pageId.replace(/-/g, "").toLowerCase()));
  const tenants = await db<{ id: string; name: string; phone: string | null; email: string | null }>(
    `SELECT id, name, phone, email FROM platform.job_tenants WHERE job_id = $1 OR job_id = $2`,
    [forms[0], forms[1]],
  ).catch(() => []);
  for (const tenant of tenants) {
    const key = tenant.id.replace(/-/g, "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    contacts.push({
      pageId: tenant.id,
      name: tenant.name,
      phone: tenant.phone ?? "",
      email: tenant.email ?? "",
      role: contactRole("tenant"),
      googleStatus: "",
    });
  }
  return contacts;
}

async function ownJobNotionLink(query: Query, jobId: string): Promise<{ native?: boolean; notionPageId?: string }> {
  const forms = idForms(jobId);
  const rows = await query<{ native_source: string | null }>(
    `SELECT native_source FROM platform.jobs WHERE notion_id = $1 OR notion_id = $2 LIMIT 1`,
    [forms[0], forms[1]],
  ).catch(() => []);
  const { mappedNotionId } = await import("@/lib/platform/cutover/backup");
  const notionPageId = await mappedNotionId(query, jobId).catch(() => "");
  return {
    native: rows[0]?.native_source === "native",
    notionPageId,
  };
}

export async function listNeonDeskJobs(business: Business, query?: Query | null, scope: DeskListScope | "all" = "all",strict=false): Promise<SmsOpenJob[]> {
  const db = query === undefined ? await openCopy() : query;
  if (!db) {if(strict)throw Error("N2 Neon job list unavailable");return [];}
  const chosen = scope === "all" ? null : deskScopeStatusFilter(scope, business);
  const statusSql = "coalesce(nullif(j.status_raw, ''), nullif(j.status, ''), '')";
  const scopeSql = chosen?.include
    ? ` AND ${statusSql} = ANY($2::text[])`
    : chosen?.exclude
      ? ` AND NOT (${statusSql} = ANY($2::text[]))`
      : "";
  const params = chosen?.include || chosen?.exclude ? [business, chosen.include ?? chosen.exclude] : [business];
  const rows = await db<JobRow & { tenant_name: string | null; tenant_phone: string | null; tenant_email: string | null; tenant_count: number | string | null; native_source: string | null; scheduled_end?:string|null }>(
    `SELECT j.notion_id, j.business, j.title, j.address, j.status, j.status_raw, j.description, j.scheduled_at, ${strict?"j.scheduled_end,":""}
            j.departed_at, j.completed_at, j.key_pickup_on, j.keys_returned, j.key_email_status, j.contact_party,
            j.intro_email_status, j.notion_created_at, j.edited_at, j.native_source, c.name AS customer_name, c.email AS pm_email,
            t.name AS tenant_name, t.phone AS tenant_phone, t.email AS tenant_email,
            (SELECT count(*) FROM platform.job_tenants WHERE job_id = j.notion_id) AS tenant_count
     FROM platform.jobs j
     LEFT JOIN platform.contacts c ON c.notion_id = j.customer_id
     LEFT JOIN LATERAL (
       SELECT name, phone, email FROM platform.job_tenants WHERE job_id = j.notion_id LIMIT 1
     ) t ON true
     WHERE j.business = $1 AND coalesce(j.inactive, false) = false AND ${SQL_JOB_EXCLUDE_STAGE2C_J}${scopeSql}
     ORDER BY j.scheduled_at DESC NULLS LAST`,
    params,
  ).catch(e=>{if(strict)throw e;return []});
  const listed: SmsOpenJob[] = rows.flatMap((row) => {
    if (row.business !== "emoro" && row.business !== "emporo") return [];
    const tenantCount = Number(row.tenant_count);
    return [{
      business: row.business,
      jobId: cleanJobId(row.notion_id) || row.notion_id,
      title: row.title ?? "",
      address: row.address ?? "",
      status: (row.status_raw || row.status || "").trim(),
      scheduled: row.scheduled_at ?? "",
      ...(strict?{scheduledEnd:row.scheduled_end??""}:{}),
      tenant: row.tenant_name ?? "",
      tenantPhone: row.tenant_phone ?? "",
      tenantEmail: row.tenant_email ?? "",
      tenantCount: Number.isFinite(tenantCount) ? tenantCount : undefined,
      pmEmail: row.pm_email ?? "",
      vacant: (row.contact_party ?? "") === "vacant",
      contactParty: row.contact_party ?? "",
      customer: row.customer_name ?? "",
      keyPickupOn: row.key_pickup_on ?? "",
      keyEmailStatus: row.key_email_status ?? "",
      keysReturned: row.keys_returned === true,
      description: row.description ?? "",
      createdAt: stamp(row.notion_created_at),
      editedAt: stamp(row.edited_at),
      native: row.native_source === "native",
      introEmailStatus: row.intro_email_status ?? "",
      departedAt: row.departed_at ?? "",
      completedAt: row.completed_at ?? "",
      notionPageId: "",
    }];
  });
  const { loadNotionPageMap } = await import("@/lib/platform/cutover/backup");
  const pages = await loadNotionPageMap(db, listed.map((row) => row.jobId)).catch(() => new Map<string, string>());
  return listed.map((row) => ({ ...row, notionPageId: pages.get(row.jobId.replace(/-/g, "").toLowerCase()) ?? "" }));
}

function notionText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { select?: { name?: string }; status?: { name?: string }; date?: { start?: string }; rich_text?: { text?: { content?: string } }[]; title?: { text?: { content?: string } }[]; checkbox?: boolean };
  if (row.select?.name) return row.select.name;
  if (row.status?.name) return row.status.name;
  if (row.date?.start) return row.date.start;
  if (typeof row.checkbox === "boolean") return row.checkbox ? "true" : "false";
  const parts = row.rich_text ?? row.title ?? [];
  return parts.map((part) => part.text?.content ?? "").join("").trim();
}

/** Apply a Notion-shaped property patch onto the Neon job row. Empty values are left unchanged. */
export async function writeNeonJobPatch(jobId:string,properties:Record<string,unknown>,query?:Query|null,expectedStatus?:string):Promise<boolean>{
 try{
  const n2=await openN2Runtime(query);
  if(!notionExitGuardOn()&&!n2)return applyNeonJobPatch(jobId,properties,query,undefined,expectedStatus);
  const db=await n1Query(n2??query);
  return await runQueryTransaction(db,async tx=>{
   const id=strictPageId(jobId);
   await tx("SELECT pg_advisory_xact_lock(hashtext($1))",["n1-copy:job:"+id]);
   const owner=await resolveN1Owner({jobId,query:tx});
   if(owner.source!=="neon"||strictPageId(owner.id)!==id)throw new N1OwnershipHold("not_canonical_neon_job");
   if(n2&&["Scheduled Date","Google Calendar Event ID","Scheduled Email Send","Last Schedule Emailed"].some(k=>Object.prototype.hasOwnProperty.call(properties,k)))await assertN2CalendarJob(tx,{jobId:owner.id,business:owner.business});
   return applyNeonJobPatch(owner.id,properties,tx,owner.business,expectedStatus);
  });
 }catch{return false}
}
async function applyNeonJobPatch(jobId: string, properties: Record<string, unknown>, query?: Query | null, strictBusiness?:Business, expectedStatus?:string): Promise<boolean> {
  const db = query === undefined ? await openCopy() : query;
  const id = cleanJobId(jobId) ?? "";
  if (!db || !id) return false;
  const forms = idForms(id);
  const status = notionText(properties.Status);
  const description = notionText(properties["Job Description"]);
  const scheduledDate = properties["Scheduled Date"];
  const scheduledClear = Boolean(scheduledDate && typeof scheduledDate === "object" && (scheduledDate as { date?: unknown }).date === null);
  const scheduled = notionText(properties["Scheduled Date"]);
  const departed = notionText(properties["Departed At"]);
  const completed = notionText(properties["Completed At"]);
  const intro = notionText(properties["Intro Email status"]);
  const thread = notionText(properties["Email Thread ID"]);
  const message = notionText(properties["Email Msg ID"]);
  const calendar = notionText(properties["Google Calendar Event ID"]);
  const firstBookingAt = notionText(properties["Last Contact Attempt At"]);
  const rows = await db<{ notion_id: string }>(
    `UPDATE platform.jobs SET
       status_raw = CASE WHEN $2 <> '' THEN $2 ELSE status_raw END,
       status = CASE WHEN $2 <> '' THEN $2 ELSE status END,
       description = CASE WHEN $3 <> '' THEN $3 ELSE description END,
       scheduled_at = CASE WHEN $4 <> '' THEN $4 WHEN $12 = 'clear-scheduled' THEN '' ELSE scheduled_at END,
       departed_at = CASE WHEN $5 <> '' THEN $5 ELSE departed_at END,
       completed_at = CASE WHEN $6 <> '' THEN $6 ELSE completed_at END,
       intro_email_status = CASE WHEN $8 <> '' THEN $8 ELSE intro_email_status END,
       email_thread_id = CASE WHEN $9 <> '' THEN $9 ELSE email_thread_id END,
       email_msg_id = CASE WHEN $10 <> '' THEN $10 ELSE email_msg_id END,
       google_calendar_event_id = CASE WHEN $11 <> '' THEN $11 ELSE google_calendar_event_id END,
       edited_at = now()
     WHERE (${strictBusiness ? "notion_id=$1 AND business=$13 AND $7::text IS NOT NULL AND coalesce(inactive,false)=false" : "notion_id = $1 OR notion_id = $7"})
       ${expectedStatus===undefined?"":`AND btrim(coalesce(nullif(status_raw,''),status,''))=$${strictBusiness?14:13}${strictBusiness?"":" AND (SELECT count(*) FROM platform.jobs z WHERE z.notion_id=$1 OR z.notion_id=$7)=1"}`}
     RETURNING notion_id`,
    [forms[0], status, description, scheduled, departed, completed, forms[1], intro, thread, message, calendar, scheduledClear ? "clear-scheduled" : "",...(strictBusiness?[strictBusiness]:[]),...(expectedStatus===undefined?[]:[expectedStatus])],
  ).catch(error=>{if(strictBusiness)throw error;return []});
  if(strictBusiness&&rows.length!==1)throw new N1OwnershipHold("owned_job_patch_not_written");
  if (rows.length > 0 && firstBookingAt) {
    await db(
      `UPDATE platform.jobs
       SET first_booking_sms_at = COALESCE(first_booking_sms_at, $3::timestamptz), edited_at = now()
       WHERE ${strictBusiness ? "notion_id=$1 AND business=$4 AND $2::text IS NOT NULL AND coalesce(inactive,false)=false" : "notion_id = $1 OR notion_id = $2"}${strictBusiness?" RETURNING notion_id":""}`,
      [forms[0],forms[1],firstBookingAt,...(strictBusiness?[strictBusiness]:[])],
    ).then(result=>{if(strictBusiness&&result.length!==1)throw new N1OwnershipHold("owned_booking_mark_not_written");return result}).catch(error=>{if(strictBusiness)throw error;return []});
  }
  return rows.length > 0;
}

export async function loadNeonTodayRows(query?: Query | null): Promise<TodayRow[]> {
  const db = query === undefined ? await openCopy() : query;
  if (!db) return [];
  return db<TodayRow>(
    `SELECT j.notion_id AS id, j.business, COALESCE(j.title, '') AS title, COALESCE(j.address, '') AS address,
            COALESCE(NULLIF(j.status_raw, ''), NULLIF(j.status, ''), '') AS status,
            COALESCE(j.scheduled_at, '') AS scheduled_at, COALESCE(j.scheduled_end, '') AS scheduled_end,
            COALESCE((SELECT string_agg(COALESCE(t.phone, ''), ',') FROM platform.job_tenants t WHERE t.job_id = j.notion_id), '') AS phones,
            COALESCE(j.notion_created_at::text, '') AS created_at
     FROM platform.jobs j
     WHERE coalesce(j.inactive, false) = false`,
  ).catch(() => []);
}
