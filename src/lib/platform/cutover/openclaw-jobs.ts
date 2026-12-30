import {openN2AggregateRuntime} from "./n2-runtime";
import {loadN2DeskRegistry,validateN2DeskPromoted} from "./n2-desk-source";
import type { Query } from "@/lib/jobs/queries";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { neonOnlyOn, neonPrimaryOn } from "@/lib/platform/cutover/flags";
import { neonOwnsJob } from "@/lib/platform/cutover/source";
import { platformSources } from "@/lib/platform/catalog";
import { listAllNotionJobs,loadN2RoutedJobs } from "@/lib/sms-reply-jobs";
import type { SmsOpenJob } from "@/lib/sms-reply-jobs";
import { jobNotionHref } from "@/lib/jobs-app/next-step";
import { withoutScreenshotNote } from "@/lib/jobs-app/tenant-text";

export type OpenClawContact = { id: string; name: string; phone: string; email: string; role: string; note?: string };

export type OpenClawSchedule = { start: string; end: string | null; time_zone: string | null };

export type OpenClawJob = {
  brand: string;
  id: string;
  url: string;
  title: string;
  status: string;
  customer: string;
  address: string;
  work: string;
  description: string;
  phone: string;
  tenant: string;
  contact_ids: string[];
  address_link: string;
  cal_id: string;
  scheduled: OpenClawSchedule | null;
  scheduledEnd: string;
  vacant: boolean;
  vacantCollectKeys: boolean;
  contactParty: string;
  pm_name: string;
  pm_phone: string;
  pmEmail: string;
  agency: string;
  agencyAddress: string;
  completedAt: string;
  keysReturned: boolean;
  createdAt: string;
  native: boolean;
  source: "own" | "notion";
  migrationHold?: boolean;
  authorityAliases?: string[];
  tenants: OpenClawContact[];
  contacts: OpenClawContact[];
};

function notionUrl(id: string): string {
  return `https://www.notion.so/${id.replace(/-/g, "")}`;
}

function openClawJobUrl(job: { jobId: string; business: string; native?: boolean; notionPageId?: string }): string {
  const href = jobNotionHref(job);
  if (href.startsWith("/")) return `https://www.orosvc.com${href}`;
  return href || notionUrl(job.jobId);
}

async function ownedOpenClawUrl(query: { (text: string, params?: unknown[]): Promise<unknown[]> }, jobId: string, business: string, native: boolean): Promise<string> {
  const { mappedNotionId } = await import("@/lib/platform/cutover/backup");
  const { jobNotionHref } = await import("@/lib/jobs-app/next-step");
  const mapped = await mappedNotionId(query as never, jobId).catch(() => "");
  const href = jobNotionHref({ jobId, business, native, notionPageId: mapped });
  if (href.startsWith("/")) return `https://www.orosvc.com${href}`;
  return href || notionUrl(jobId);
}

function sameId(value: string): string {
  return value.replace(/-/g, "").toLowerCase();
}

function scheduleOf(start: string, end: string): OpenClawSchedule | null {
  if (!start.trim()) return null;
  return { start, end: end.trim() || null, time_zone: start.includes("T") ? "Australia/Melbourne" : null };
}

function plain(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { title?: { plain_text?: string }[]; rich_text?: { plain_text?: string }[]; phone_number?: unknown; url?: unknown };
  if (typeof row.phone_number === "string") return row.phone_number;
  if (typeof row.url === "string") return row.url;
  const parts = Array.isArray(row.title) ? row.title : Array.isArray(row.rich_text) ? row.rich_text : [];
  return parts.map((part) => part.plain_text ?? "").join("").trim();
}

async function notionPages(source: string, token: string,strict=false): Promise<{ id?: string; properties?: Record<string, unknown> }[]> {
  const pages: { id?: string; properties?: Record<string, unknown> }[] = [];
  let cursor = "";
  for (let page = 0; page < 8; page += 1) {
    const response = await fetch(`https://api.notion.com/v1/data_sources/${source}/query`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": "2025-09-03" },
      body: JSON.stringify({ page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (!response?.ok){if(strict)throw Error("N2 OpenClaw Notion list incomplete");break}
    const json = (await response.json().catch(() => null)) as { results?: { id?: string; properties?: Record<string, unknown> }[]; has_more?: boolean; next_cursor?: string | null } | null;
    if(strict&&(!json||!Array.isArray(json.results)||typeof json.has_more!=="boolean"))throw Error("N2 OpenClaw Notion page malformed");
    pages.push(...(json?.results ?? []));
    if (!json?.has_more) return pages;
    if(!json.next_cursor||json.next_cursor===cursor){if(strict)throw Error("N2 OpenClaw Notion cursor incomplete");break}
    cursor = json.next_cursor;
  }
  if(strict)throw Error("N2 OpenClaw Notion page limit");
  return pages;
}

function notionJob(job: SmsOpenJob, contacts: Map<string, OpenClawContact>, customers: Map<string, { name: string; phone: string; company: string; address: string; email: string }>): OpenClawJob {
  const ids = job.contactIds ?? [];
  const people = ids.map((id) => contacts.get(sameId(id))).filter((row): row is OpenClawContact => Boolean(row));
  const tenants = people.filter((person) => person.role === "tenant" || person.role === "");
  const customer = job.customerId ? customers.get(sameId(job.customerId)) : undefined;
  const first = tenants[0];
  return {
    brand: job.business,
    id: job.jobId,
    url: openClawJobUrl(job),
    title: job.title,
    status: job.status,
    customer: customer?.name || job.customer || "",
    address: job.address,
    work: withoutScreenshotNote(job.description ?? ""),
    description: withoutScreenshotNote(job.description ?? ""),
    phone: first?.phone || job.tenantPhone || "",
    tenant: first?.name || job.tenant || "",
    contact_ids: ids,
    address_link: job.addressLink ?? "",
    cal_id: job.calId ?? "",
    scheduled: scheduleOf(job.scheduled, job.scheduledEnd ?? ""),
    scheduledEnd: job.scheduledEnd ?? "",
    vacant: job.vacant === true,
    vacantCollectKeys: job.vacant === true,
    contactParty: job.contactParty ?? "",
    pm_name: customer?.name ?? "",
    pm_phone: customer?.phone ?? "",
    pmEmail: customer?.email || job.pmEmail || "",
    agency: customer?.company || customer?.name || job.customer || "",
    agencyAddress: customer?.address ?? "",
    completedAt: job.completedAt ?? "",
    keysReturned: job.keysReturned === true,
    createdAt: job.createdAt ?? "",
    native: job.native === true,
    source: "notion",
    tenants: tenants.length > 0 ? tenants : (job.tenant ? [{ id: "", name: job.tenant, phone: job.tenantPhone ?? "", email: job.tenantEmail ?? "", role: "tenant" }] : []),
    contacts: people,
  };
}

function neonOpenClawOn(): boolean {
  return neonPrimaryOn() || neonOnlyOn();
}

/** Read-only OpenClaw job list. Post-cutoff and native jobs come from the own database. */
export async function loadOpenClawJobs(query?: Query | null): Promise<{ ok: true; jobs: OpenClawJob[]; authoritySnapshot?: "n2-v1" } | { ok: false; status: number; message: string }> {
  const onlyNeon = neonOnlyOn();
  let n2:Query|null=null;
  try{n2=await openN2AggregateRuntime(query)}catch{return {ok:false,status:503,message:"Job data authority could not be verified."}}
  const registry=n2?await loadN2DeskRegistry(n2,"emoro"):[];
  const promoted=new Set(registry.filter(r=>r.phase==="promoted").map(r=>sameId(r.job_id)));
  const holds=new Set(registry.filter(r=>r.phase!=="promoted").map(r=>sameId(r.job_id)));
  if(n2){
   try{for(const b of ["emoro","emporo"] as const)await validateN2DeskPromoted(n2,registry,b);
    for(const h of await n2<{job_id:string}>("SELECT job_id FROM platform.job_calendar_historical_holds"))holds.add(sameId(h.job_id));
   }catch{return {ok:false,status:503,message:"Job data authority could not be verified."}}
  }
  let listed:Awaited<ReturnType<typeof listAllNotionJobs>>;
  try{listed=onlyNeon?{status:200,body:{ok:true,jobs:[]}}:n2?{status:200,body:{ok:true,jobs:await loadN2RoutedJobs(n2)}}:await listAllNotionJobs()}
  catch{return {ok:false,status:503,message:"Job data source list could not be verified."}}
  const notionJobs = listed.body.ok ? listed.body.jobs : [];
  if (!listed.body.ok && (!neonOpenClawOn()||n2)) {
    return { ok: false, status: listed.status, message: listed.body.ok ? "" : listed.body.message };
  }
  const opened = n2?{query:n2,branch:""}:query === undefined ? await openBillingQuery().catch(() => null) : query ? { query, branch: "" } : null;
  const owned = new Map<string, OpenClawJob>();
  const nativeByPage = new Map<string, string>();
  const token = onlyNeon ? "" : (process.env.NOTION_TOKEN?.trim() ?? "");
  if (opened && (neonOpenClawOn()||n2)) {
    const rows = await opened.query<{
      notion_id: string;
      business: string;
      title: string | null;
      status: string | null;
      status_raw: string | null;
      address: string | null;
      description: string | null;
      scheduled_at: string | null;
      scheduled_end: string | null;
      address_url: string | null;
      google_calendar_event_id: string | null;
      contact_party: string | null;
      contact_state: string | null;
      completed_at: string | null;
      keys_returned: boolean | null;
      notion_created_at: string | Date | null;
      native_source: string | null;
      customer_id: string | null;
      customer_name: string | null;
      customer_phone: string | null;
      customer_company: string | null;
      customer_office_address: string | null;
      pm_email: string | null;
    }>(
      `SELECT j.notion_id, j.business, j.title, j.status, j.status_raw, j.address, j.description,
              j.scheduled_at, j.scheduled_end, j.address_url, j.google_calendar_event_id, j.contact_party, j.contact_state,
              j.completed_at, j.keys_returned, j.notion_created_at, j.native_source, j.customer_id,
              c.name AS customer_name, c.phone AS customer_phone, c.company AS customer_company, c.email AS pm_email,
              c.office_address AS customer_office_address
       FROM platform.jobs j
       LEFT JOIN platform.contacts c ON c.notion_id = j.customer_id
       WHERE coalesce(j.inactive, false) = false`,
    ).catch(e=>{if(n2)throw e;return null});
    const jobRows = rows ?? await opened.query<{
      notion_id: string;
      business: string;
      title: string | null;
      status: string | null;
      status_raw: string | null;
      address: string | null;
      description: string | null;
      scheduled_at: string | null;
      scheduled_end: string | null;
      address_url: string | null;
      google_calendar_event_id: string | null;
      contact_party: string | null;
      contact_state: string | null;
      completed_at: string | null;
      keys_returned: boolean | null;
      notion_created_at: string | Date | null;
      native_source: string | null;
      customer_id: string | null;
      customer_name: string | null;
      customer_phone: string | null;
      customer_company: string | null;
      customer_office_address: string | null;
      pm_email: string | null;
    }>(
      `SELECT j.notion_id, j.business, j.title, j.status, j.status_raw, j.address, j.description,
              j.scheduled_at, j.scheduled_end, j.address_url, j.google_calendar_event_id, j.contact_party, j.contact_state,
              j.completed_at, j.keys_returned, j.notion_created_at, j.native_source, j.customer_id,
              c.name AS customer_name, c.phone AS customer_phone, c.company AS customer_company, c.email AS pm_email,
              '' AS customer_office_address
       FROM platform.jobs j
       LEFT JOIN platform.contacts c ON c.notion_id = j.customer_id
       WHERE coalesce(j.inactive, false) = false`,
    ).catch(() => []);
    const tenants = await opened.query<{ id: string; job_id: string; name: string | null; phone: string | null; email: string | null }>(
      `SELECT id, job_id, name, phone, email FROM platform.job_tenants`,
    ).catch(e=>{if(n2)throw e;return []});
    const links = await opened.query<{ job_id: string; contact_id: string; role: string; name: string | null; phone: string | null; email: string | null; note: string | null }>(
      `SELECT jc.job_id, jc.contact_id, jc.role, c.name, c.phone, c.email, COALESCE(jc.note, '') AS note
       FROM platform.job_contacts jc
       LEFT JOIN platform.contacts c ON c.notion_id = jc.contact_id`,
    ).catch(e=>{if(n2)throw e;return opened.query<{ job_id: string; contact_id: string; role: string; name: string | null; phone: string | null; email: string | null }>(
      `SELECT jc.job_id, jc.contact_id, jc.role, c.name, c.phone, c.email
       FROM platform.job_contacts jc
       LEFT JOIN platform.contacts c ON c.notion_id = jc.contact_id`,
    ).then((rows) => rows.map((row) => ({ ...row, note: "" }))).catch(() => [])});
    const { loadNotionPageMap } = await import("@/lib/platform/cutover/backup");
    const nativeRows = await opened.query<{ notion_id: string }>(
      `SELECT notion_id FROM platform.jobs WHERE native_source = 'native'`,
    ).catch(e=>{if(n2)throw e;return []});
    const nativePages = await loadNotionPageMap(opened.query, nativeRows.map((row) => row.notion_id)).catch(e=>{if(n2)throw e;return new Map<string,string>()});
    for (const [localId, pageId] of nativePages) {
      const pageKey = sameId(pageId);
      if (pageKey) nativeByPage.set(pageKey, localId);
    }
    for (const row of jobRows) {
      const createdAt = row.notion_created_at instanceof Date ? row.notion_created_at.toISOString() : (row.notion_created_at ?? "");
      const native = row.native_source === "native";
      if (!native && nativeByPage.has(sameId(row.notion_id))) continue;
      if (!native && !neonOwnsJob(createdAt) && !onlyNeon && !promoted.has(sameId(row.notion_id))) continue;
      if(n2&&registry.some(r=>sameId(r.job_id)===sameId(row.notion_id)&&r.phase!=="promoted"))continue;
      const jobTenants = tenants.filter((tenant) => sameId(tenant.job_id) === sameId(row.notion_id)).map((tenant) => ({
        id: tenant.id,
        name: tenant.name ?? "",
        phone: tenant.phone ?? "",
        email: tenant.email ?? "",
        role: "tenant",
      }));
      const jobContacts = links.filter((link) => sameId(link.job_id) === sameId(row.notion_id)).map((link) => ({
        id: link.contact_id,
        name: link.name ?? "",
        phone: link.phone ?? "",
        email: link.email ?? "",
        role: link.role,
        note: link.note ?? "",
      }));
      const first = jobTenants[0];
      owned.set(sameId(row.notion_id), {
        brand: row.business,
        id: row.notion_id,
        url: await ownedOpenClawUrl(opened.query, row.notion_id, row.business, native),
        title: row.title ?? "",
        status: (row.status_raw || row.status || "").trim(),
        customer: row.customer_name ?? "",
        address: row.address ?? "",
        work: withoutScreenshotNote(row.description ?? ""),
        description: withoutScreenshotNote(row.description ?? ""),
        phone: first?.phone ?? "",
        tenant: first?.name ?? "",
        contact_ids: [...jobTenants, ...jobContacts].map((contact) => contact.id),
        address_link: row.address_url ?? "",
        cal_id: row.google_calendar_event_id ?? "",
        scheduled: scheduleOf(row.scheduled_at ?? "", row.scheduled_end ?? ""),
        scheduledEnd: row.scheduled_end ?? "",
        vacant: (row.contact_party ?? "") === "vacant" || row.contact_state === "vacant_key_pickup",
        vacantCollectKeys: row.contact_state === "vacant_key_pickup" || (row.contact_party ?? "") === "vacant",
        contactParty: row.contact_party ?? "",
        pm_name: row.customer_name ?? "",
        pm_phone: row.customer_phone ?? "",
        pmEmail: row.pm_email ?? "",
        agency: row.customer_company || row.customer_name || "",
        agencyAddress: row.customer_office_address ?? "",
        completedAt: row.completed_at ?? "",
        keysReturned: row.keys_returned === true,
        createdAt,
        native,
        source: "own",
        ...(holds.has(sameId(row.notion_id))?{migrationHold:true}:{}),
        tenants: jobTenants,
        contacts: jobContacts,
      });
    }
  }
  const contacts = new Map<string, OpenClawContact>();
  const customers = new Map<string, { name: string; phone: string; company: string; address: string; email: string }>();
  if (token && listed.body.ok) {
    for (const business of ["emoro", "emporo"] as const) {
      const contactPages = await notionPages(platformSources[business].contacts, token, Boolean(n2));
      for (const page of contactPages) {
        const id = page.id ?? "";
        if (!id) continue;
        const properties = page.properties ?? {};
        const role = typeof (properties.Select as { select?: { name?: string } } | undefined)?.select?.name === "string"
          ? (properties.Select as { select: { name: string } }).select.name.toLowerCase()
          : "";
        contacts.set(sameId(id), {
          id,
          name: plain(properties.Name),
          phone: plain(properties.Phone),
          email: typeof (properties.Email as { email?: unknown } | undefined)?.email === "string" ? (properties.Email as { email: string }).email : "",
          role,
        });
      }
      const customerPages = await notionPages(platformSources[business].customers, token, Boolean(n2));
      for (const page of customerPages) {
        const id = page.id ?? "";
        if (!id) continue;
        const properties = page.properties ?? {};
        customers.set(sameId(id), {
          name: plain(properties.Customer) || plain(properties.Name),
          phone: plain(properties.Phone),
          company: plain(properties.Company),
          address: plain(properties.Address),
          email: typeof (properties.Email as { email?: unknown } | undefined)?.email === "string" ? (properties.Email as { email: string }).email : "",
        });
      }
    }
  }
  const jobs: OpenClawJob[] = [];
  const seen = new Set<string>();
  if (!onlyNeon) {
    for (const job of notionJobs) {
      const key = sameId(job.jobId);
      seen.add(key);
      const nativeId = nativeByPage.get(key) ?? "";
      const own = owned.get(key) ?? (nativeId ? owned.get(sameId(nativeId)) : undefined);
      if (own) {
        seen.add(sameId(own.id));
        jobs.push(own);
        continue;
      }
      if (!listed.body.ok) continue;
      if(promoted.has(key))return {ok:false,status:503,message:"Promoted job could not be read from Neon."};
      jobs.push({...notionJob(job, contacts, customers),...(holds.has(key)?{migrationHold:true}:{})});
    }
  }
  for(const id of promoted)if(!owned.has(id))return {ok:false,status:503,message:"Promoted job could not be read from Neon."};
  for (const job of owned.values()) {
    if (!seen.has(sameId(job.id))) jobs.push(job);
  }
  if(n2){
    // The VM must consume this complete, already-routed snapshot as a unit.
    // Alias IDs are also delivery dedupe keys, not alternate mutation targets.
    const identities=new Set<string>();
    const registryById=new Map(registry.map(r=>[sameId(r.job_id),r]));
    for(const job of jobs){
      const id=sameId(job.id);
      const aliases=new Set((registryById.get(id)?.aliases??[]).map(sameId));
      for(const [page,local] of nativeByPage)if(sameId(local)===id&&page!==id)aliases.add(page);
      for(const key of [id,...aliases]){
        if(!/^[0-9a-f]{32}$/.test(key)||identities.has(key))return {ok:false,status:503,message:"Job identity snapshot could not be verified."};
        identities.add(key);
      }
      job.authorityAliases=[...aliases].sort();
    }
    return {ok:true,jobs,authoritySnapshot:"n2-v1"};
  }
  return { ok: true, jobs };
}
