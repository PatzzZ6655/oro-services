import {
  contactCardName,
  contactRole,
  neighbourProgress,
  notionSelectName,
  type ContactRole,
  type NeighbourProgress,
} from "@/lib/jobs-app/contact-groups";
import { contactSyncPayload, groupEmailPayload, keyPickupPayload, type ContactSyncPayload, type GroupEmailPayload, type KeyPickupPayload } from "@/lib/jobs-app/group-messages";
import { isBusiness, type Business } from "@/lib/jobs-app/types";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { cleanJobId } from "@/lib/jobs-app/webhooks";
import { clipContactNote, contactCopiesToJobTenants } from "@/lib/jobs-app/temporary-contact";
import { neonOnlyOn, neonPrimaryOn, notionExitGuardOn } from "@/lib/platform/cutover/flags";
import { openN2JobRuntime } from "@/lib/platform/cutover/n2-runtime";
import { resolveN1Owner } from "@/lib/platform/cutover/n1-ownership";
import { neonOwnsJob } from "@/lib/platform/cutover/source";
import { loadNeonJob, loadNeonJobMeta, writeNeonJobPatch } from "@/lib/platform/cutover/neon-jobs";
import { enqueueNotionBackup } from "@/lib/platform/cutover/outbox";
import type { Query } from "@/lib/jobs/queries";
import { loadVisitScheduleMap, overlayDeskScheduled } from "@/lib/platform/jobs/schedule-sync-store";
import { editOwnedContactGroup } from "@/lib/platform/cutover/owned-contact-groups";

const notionVersion = "2025-09-03";

const jobs: Record<Business, { dataSource: string; address: string }> = {
  emoro: { dataSource: "e2a99c4d-87e9-4f3d-a99f-35d777781c32", address: "Property Address (rollup)" },
  emporo: { dataSource: "e9b91037-f9ca-8388-abb9-87e3f743cb6d", address: "Address Rollup" },
};

const contactsDb: Record<Business, { dataSource: string; relation: string }> = {
  emoro: { dataSource: "8df4fd74-0cdb-426e-8c42-d45038551b7d", relation: "Jobs" },
  emporo: { dataSource: "60491037-f9ca-82cd-b1ef-072c1552caee", relation: "Jobs (Plumbing)" },
};

export type JobContact = {
  pageId: string;
  name: string;
  phone: string;
  email: string;
  role: ContactRole;
  note?: string;
  googleStatus: string;
  phoneMuted?: boolean;
  emailMuted?: boolean;
};

export type JobRecord = {
  operationalWorkflow?:import("@/lib/platform/workflow/display").OperationalDisplay;
  business: Business;
  jobId: string;
  title: string;
  address: string;
  status: string;
  scheduled: string;
  vacant: boolean;
  contactParty?: string;
  keyPickupDate: string;
  keyEmailStatus: string;
  keysReturned: boolean;
  keysReturnedAt: string;
  keysCollectedAt?: string;
  stepLogs?: import("@/lib/jobs-app/step-log").StepLogEntry[];
  neighbour: NeighbourProgress;
  neighbourAt: string;
  description: string;
  customer: string;
  pmEmail: string;
  pmPhone: string;
  contacts: JobContact[];
  createdAt?: string;
  introEmailStatus?: string;
  introEmailAt?: string;
  introBouncedAt?: string;
  introBounceRecipient?: string;
  emailThreadId?: string;
  emailMsgId?: string;
  neighbourThreadId?: string;
  departedAt?: string;
  visitDepartedAt?: string;
  openDeparture?: boolean;
  introSkippedAt?: string;
  smsSkippedAt?: string;
  bookSkippedAt?: string;
  quoteSkippedAt?: string;
  departSkippedAt?: string;
  photoSkippedAt?: string;
  chaseStep?: number;
  completedAt?: string;
  completionEmailed?: boolean;
  firstBookingAt?: string;
  native?: boolean;
  notionPageId?: string;
  statusStepMode?: string;
};

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function token(): string {
  return process.env.NOTION_TOKEN?.trim() ?? "";
}

function headers(secret: string): Record<string, string> {
  return { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": notionVersion };
}

function oneLine(value: string, max: number): string {
  return value.replace(/[\u0000-\u001F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function titleText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const title = (value as { title?: unknown }).title;
  if (!Array.isArray(title)) return "";
  return oneLine(title.map((part) => (part && typeof part === "object" && typeof (part as { plain_text?: unknown }).plain_text === "string" ? (part as { plain_text: string }).plain_text : "")).join(""), 200);
}

function rich(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const text = (value as { rich_text?: unknown }).rich_text;
  if (!Array.isArray(text)) return "";
  return text
    .map((part) => (part && typeof part === "object" && typeof (part as { plain_text?: unknown }).plain_text === "string" ? (part as { plain_text: string }).plain_text : ""))
    .join("")
    .replace(/\u0000/g, "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .slice(0, 4000);
}

/** Notion select, or the status property type. A missing name stays blank so the caller can tell. */
export function notionOptionName(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { select?: { name?: unknown }; status?: { name?: unknown } };
  const select = row.select && typeof row.select === "object" && typeof row.select.name === "string" ? row.select.name.trim() : "";
  if (select) return select;
  const status = row.status && typeof row.status === "object" && typeof row.status.name === "string" ? row.status.name.trim() : "";
  return status;
}

function selectName(value: unknown): string {
  return notionOptionName(value);
}

function checked(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && (value as { checkbox?: unknown }).checkbox === true);
}

function dateStart(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const date = (value as { date?: unknown }).date;
  if (!date || typeof date !== "object") return "";
  const start = (date as { start?: unknown }).start;
  return typeof start === "string" ? start.slice(0, 40) : "";
}

function phoneOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const phone = (value as { phone_number?: unknown }).phone_number;
  return typeof phone === "string" ? phone : "";
}

export function rollupEmail(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const array = (value as { rollup?: { array?: unknown[] } }).rollup?.array;
  if (!Array.isArray(array)) return "";
  for (const item of array) {
    if (!item || typeof item !== "object") continue;
    const email = (item as { email?: unknown }).email;
    if (typeof email === "string" && email.includes("@")) return email.replace(/[\r\n]+/g, " ").trim();
  }
  return "";
}

function emailOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const email = (value as { email?: unknown }).email;
  return typeof email === "string" ? email : "";
}

function rollupTitle(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const rollup = (value as { rollup?: unknown }).rollup;
  if (!rollup || typeof rollup !== "object") return "";
  const array = (rollup as { array?: unknown }).array;
  if (!Array.isArray(array)) return "";
  return oneLine(array.map((item) => titleText(item)).filter(Boolean).join(", "), 200);
}

function relationIds(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const relation = (value as { relation?: unknown }).relation;
  if (!Array.isArray(relation)) return [];
  return relation.flatMap((item) => (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string" ? [(item as { id: string }).id] : []));
}

export function contactCreateBody(business: Business, jobId: string, input: { name: string; phone: string; email: string; role: ContactRole }): Record<string, unknown> {
  const source = contactsDb[business];
  const properties: Record<string, unknown> = {
    Name: { title: [{ type: "text", text: { content: oneLine(input.name, 80) || roleLabelFallback(input.role) } }] },
    Select: { select: { name: notionSelectName(input.role) } },
    [source.relation]: { relation: [{ id: jobId }] },
    "Google Contact Status": { select: { name: input.phone ? "pending" : "no phone" } },
  };
  if (input.phone) properties.Phone = { phone_number: input.phone };
  if (input.email) properties.Email = { email: input.email };
  return { parent: { type: "data_source_id", data_source_id: source.dataSource }, properties };
}

function roleLabelFallback(role: ContactRole): string {
  return notionSelectName(role);
}

export function contactUpdateProperties(input: { name: string; phone: string; email: string; role: ContactRole }): Record<string, unknown> {
  return {
    Name: { title: [{ type: "text", text: { content: oneLine(input.name, 80) || roleLabelFallback(input.role) } }] },
    Select: { select: { name: notionSelectName(input.role) } },
    Phone: input.phone ? { phone_number: input.phone } : { phone_number: null },
    Email: input.email.trim() ? { email: oneLine(input.email, 120) } : { email: null },
    "Google Contact Status": { select: { name: input.phone ? "pending" : "no phone" } },
  };
}

export { contactSaved, contactSaveLine } from "@/lib/jobs-app/contact-save";

export function flagOn(name: "JOB_CONTACT_SYNC" | "JOB_KEY_EMAIL" | "JOB_GROUP_EMAIL"): boolean {
  return process.env[name] === "1";
}

function makeTarget(): { secret: string; url: string } | null {
  if (neonOnlyOn()) return null;
  const secret = process.env.MAKE_SHORTCUTS_SECRET?.trim() ?? "";
  const url = process.env.MAKE_NEWJOB_URL?.trim() ?? "";
  if (!secret || !url) return null;
  return { secret, url };
}

async function postMake(payload: Record<string, unknown>, fetchImpl?: FetchLike): Promise<{ ok: true } | { ok: false; message: string }> {
  const target = makeTarget();
  if (!target) return { ok: false, message: neonOnlyOn() ? "The legacy Make route is retired. Use the current workflow." : "The server is not set up yet." };
  const call = fetchImpl ?? globalThis.fetch;
  const response = await call(target.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ secret: target.secret, ...payload }),
  });
  if (!response.ok) return { ok: false, message: "The server did not reply. Try again." };
  return { ok: true };
}

export async function syncContact(input: Omit<ContactSyncPayload, "mode">, fetchImpl?: FetchLike): Promise<{ ok: true; skipped?: boolean } | { ok: false; message: string }> {
  if (!flagOn("JOB_CONTACT_SYNC")) return { ok: true, skipped: true };
  return postMake(contactSyncPayload(input), fetchImpl);
}

export async function sendKeyPickup(input: Omit<KeyPickupPayload, "mode" | "subject" | "body">, fetchImpl?: FetchLike): Promise<{ ok: true; skipped?: boolean } | { ok: false; message: string }> {
  if (!flagOn("JOB_KEY_EMAIL")) return { ok: true, skipped: true };
  return postMake(keyPickupPayload(input), fetchImpl);
}

export async function sendNeighbourEmail(input: Omit<GroupEmailPayload, "mode" | "group">, fetchImpl?: FetchLike): Promise<{ ok: true; skipped?: boolean } | { ok: false; message: string }> {
  if (!flagOn("JOB_GROUP_EMAIL")) return { ok: true, skipped: true };
  return postMake(groupEmailPayload(input), fetchImpl);
}

async function notion(path: string, init: RequestInit, fetchImpl?: FetchLike): Promise<Response | null> {
  const secret = token();
  if (!secret) return null;
  const call = fetchImpl ?? globalThis.fetch;
  return call(`https://api.notion.com/v1/${path}`, { ...init, headers: headers(secret), cache: "no-store" });
}

/** Both job databases show linked people on a relation named Contacts. */
export function linkedContactIds(value: unknown): { ids: string[]; hasMore: boolean } {
  if (!value || typeof value !== "object") return { ids: [], hasMore: false };
  const relation = (value as { relation?: unknown }).relation;
  const ids: string[] = [];
  if (Array.isArray(relation)) {
    for (const item of relation) {
      if (!item || typeof item !== "object") continue;
      const id = cleanJobId((item as { id?: unknown }).id);
      if (id && !ids.includes(id)) ids.push(id);
    }
  }
  return { ids, hasMore: (value as { has_more?: unknown }).has_more === true };
}

function contactFromPage(item: unknown): JobContact | null {
  if (!item || typeof item !== "object") return null;
  const row = item as { id?: unknown; in_trash?: unknown; archived?: unknown; properties?: Record<string, unknown> };
  if (row.in_trash === true || row.archived === true) return null;
  const pageId = cleanJobId(typeof row.id === "string" ? row.id : "");
  if (!pageId || !row.properties) return null;
  return {
    pageId,
    name: titleText(row.properties.Name),
    phone: normalizePhone(phoneOf(row.properties.Phone)) ?? "",
    email: emailOf(row.properties.Email),
    role: contactRole(selectName(row.properties.Select)),
    googleStatus: selectName(row.properties["Google Contact Status"]),
  };
}

async function withVisitSchedule(job: JobRecord): Promise<JobRecord> {
  const visits = await loadVisitScheduleMap([job.jobId]).catch(() => new Map<string, string>());
  const scheduled = overlayDeskScheduled([{ jobId: job.jobId, scheduled: job.scheduled }], visits)[0]?.scheduled ?? job.scheduled;
  return { ...job, scheduled };
}

export async function loadJob(business: Business, jobId: string, fetchImpl?: FetchLike, query?: Query | null): Promise<{ ok: true; job: JobRecord } | { ok: false; status: number; message: string }> {
  const id = cleanJobId(jobId);
  if (!id || !isBusiness(business)) return { ok: false, status: 400, message: "Choose a job." };
  let n2:Query|null=null;
  try{n2=await openN2JobRuntime({jobId:id,business,query})}catch{return {ok:false,status:503,message:"Job data source could not be verified. Refresh before retrying."}}
  const guarded = notionExitGuardOn()||Boolean(n2);
  const owner = guarded ? await resolveN1Owner({jobId:id,business,query:n2??query,fetchImpl,mode:"read"}).catch(() => null) : null;
  if (guarded && !owner) return {ok:false,status:503,message:"Job ownership could not be verified. Refresh before retrying."};
  if(owner?.source==="neon"){
    const owned=await loadNeonJob(business,owner.id,n2??query).catch(()=>null);
    return owned?{ok:true,job:await withVisitSchedule(owned)}:{ok:false,status:503,message:"The own-database job could not be read."};
  }
  const copied = !guarded && (neonPrimaryOn() || neonOnlyOn()) ? await loadNeonJob(business, id, query).catch(() => null) : null;
  if (copied && (neonOnlyOn() || neonOwnsJob(copied.createdAt))) return { ok: true, job: await withVisitSchedule(copied) };
  if (neonOnlyOn()) return { ok: false, status: 404, message: "That job could not be read." };
  const page = await notion(`pages/${id}`, { method: "GET" }, fetchImpl);
  if (!page || !page.ok) return { ok: false, status: 404, message: "That job could not be read." };
  const json = (await page.json().catch(() => null)) as { created_time?: unknown; properties?: Record<string, unknown> } | null;
  const properties = json?.properties;
  if (!properties) return { ok: false, status: 404, message: "That job could not be read." };
  const notionCreatedAt = typeof json.created_time === "string" ? json.created_time : "";
  if (copied && !(copied.createdAt ?? "").trim() && neonOwnsJob(notionCreatedAt)) return { ok: true, job: await withVisitSchedule(copied) };
  const source = jobs[business];
  const linked = linkedContactIds(properties.Contacts);
  const fromRelation: JobContact[] = [];
  let relationFailed = false;
  if (linked.ids.length > 0) {
    const read = await Promise.all(linked.ids.map(async (pageId) => {
      const contactPage = await notion(`pages/${pageId}`, { method: "GET" }, fetchImpl);
      if (!contactPage?.ok) return "failed" as const;
      return contactFromPage(await contactPage.json().catch(() => null));
    }));
    for (const item of read) {
      if (item === "failed") relationFailed = true;
      else if (item) fromRelation.push(item);
    }
  }
  const fromQuery: JobContact[] = [];
  let queryFailed = false;
  if (linked.hasMore || fromRelation.length === 0) {
    const listed = await notion(`data_sources/${contactsDb[business].dataSource}/query`, {
      method: "POST",
      body: JSON.stringify({
        page_size: 50,
        filter: { property: contactsDb[business].relation, relation: { contains: id } },
      }),
    }, fetchImpl);
    if (!listed?.ok) {
      queryFailed = true;
      console.error(`job contacts query ${listed?.status ?? 0}`);
    } else {
      const rows = ((await listed.json().catch(() => null)) as { results?: unknown[] } | null)?.results ?? [];
      for (const item of rows) {
        const contact = contactFromPage(item);
        if (contact) fromQuery.push(contact);
      }
    }
  }
  if (relationFailed || (queryFailed && fromRelation.length === 0)) return { ok: false, status: 502, message: "The contacts could not be read." };
  const seen = new Set<string>();
  const people: JobContact[] = [];
  for (const contact of [...fromRelation, ...fromQuery]) {
    const key = contact.pageId.replace(/-/g, "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    people.push(contact);
  }
  const customerIds = relationIds(properties.Customer);
  let customer = "";
  let pmPhone = "";
  const customerId = customerIds[0];
  if (customerId) {
    const customerPage = await notion(`pages/${customerId}`, { method: "GET" }, fetchImpl);
    if (customerPage?.ok) {
      const body = (await customerPage.json().catch(() => null)) as { properties?: Record<string, unknown> } | null;
      customer = titleText(body?.properties?.Name) || titleText(body?.properties?.Customer);
      pmPhone = phoneOf(body?.properties?.Phone);
    }
  }
  return { ok: true, job: await withVisitSchedule({
    business,
    jobId: id,
    title: titleText(properties.Job),
    address: rollupTitle(properties[source.address]),
    status: selectName(properties.Status),
    scheduled: dateStart(properties["Scheduled Date"]),
    vacant: checked(properties["Vacant Collect Keys"]),
    contactParty: selectName(properties["Contact Party"]).trim().toLowerCase(),
    keyPickupDate: dateStart(properties["Key Pickup Date"]),
    keyEmailStatus: selectName(properties["Key Email Status"]),
    keysReturned: checked(properties["Keys Returned"]),
    keysReturnedAt: dateStart(properties["Keys Returned At"]),
    neighbour: neighbourProgress(selectName(properties["Neighbour Contacted"])),
    neighbourAt: dateStart(properties["Neighbour Contacted At"]),
    description: rich(properties["Job Description"]),
    customer,
    pmEmail: rollupEmail(properties["PM Email (rollup)"]),
    createdAt: typeof json.created_time === "string" ? json.created_time : "",
    introEmailStatus: selectName(properties["Intro Email status"]),
    introEmailAt: dateStart(properties["Intro Email at"]),
    emailThreadId: rich(properties["Email Thread ID"]),
    emailMsgId: rich(properties["Email Msg ID"]),
    neighbourThreadId: rich(properties["Neighbour Email Thread ID"]),
    departedAt: dateStart(properties["Departed At"]),
    completedAt: dateStart(properties["Completed At"]),
    completionEmailed: checked(properties["Completion Emailed"]),
    firstBookingAt: dateStart(properties["Last Contact Attempt At"]),
    pmPhone,
    contacts: people,
  }) };
}

export { contactDisplay } from "@/lib/jobs-app/contact-save";

export async function writeJobContactLink(query: Query, jobId: string, contactId: string, role: string, note: string): Promise<void> {
  const clipped = clipContactNote(note);
  const saved = await query(
    `INSERT INTO platform.job_contacts (job_id, contact_id, role, note) VALUES ($1, $2, $3, $4)
     ON CONFLICT (job_id, contact_id) DO UPDATE SET role = EXCLUDED.role, note = EXCLUDED.note`,
    [jobId, contactId, role, clipped],
  ).then(() => true).catch(() => false);
  if (saved) return;
  await query(
    `INSERT INTO platform.job_contacts (job_id, contact_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    [jobId, contactId, role],
  );
}

async function writeJobContactRole(query: Query, pageId: string, jobId: string, role: string, note: string): Promise<void> {
  const clipped = clipContactNote(note);
  const saved = await query(
    `UPDATE platform.job_contacts SET role = $3, note = $4
     WHERE (contact_id = $1 OR replace(contact_id, '-', '') = replace($1, '-', ''))
       AND (job_id = $2 OR replace(job_id, '-', '') = replace($2, '-', ''))`,
    [pageId, jobId, role, clipped],
  ).then(() => true).catch(() => false);
  if (saved) return;
  await query(
    `UPDATE platform.job_contacts SET role = $3
     WHERE (contact_id = $1 OR replace(contact_id, '-', '') = replace($1, '-', ''))
       AND (job_id = $2 OR replace(job_id, '-', '') = replace($2, '-', ''))`,
    [pageId, jobId, role],
  ).catch(() => undefined);
}

export async function createJobContact(
  business: Business,
  jobId: string,
  input: { name: string; phone: string; email: string; role: ContactRole; note?: string },
  address: string,
  fetchImpl?: FetchLike,
): Promise<{ ok: true; pageId: string; sync: "skipped" | "sent" } | { ok: false; message: string }> {
  const phone = input.phone ? normalizePhone(input.phone) : "";
  if (input.phone && !phone) return { ok: false, message: "Enter an Australian mobile." };
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(jobId)) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return { ok: false, message: "The contact could not be saved." };
    const pageId = crypto.randomUUID();
    const compactJobId = jobId.replace(/-/g, "");
    const stored = await opened.query<{ notion_id: string }>(
      `SELECT notion_id FROM platform.jobs WHERE notion_id = $1 OR notion_id = $2 LIMIT 1`,
      [jobId, compactJobId],
    ).catch(() => []);
    const storedJobId = stored[0]?.notion_id || jobId;
    const createdBody = contactCreateBody(business, storedJobId, { ...input, phone: phone ?? "" });
    if (contactCopiesToJobTenants(input.role)) {
      await opened.query(
        `INSERT INTO platform.job_tenants (id, job_id, business, name, phone, email) VALUES ($1, $2, $3, $4, $5, $6)`,
        [pageId, storedJobId, business, input.name, phone ?? "", input.email],
      );
    }
    await opened.query(
      `INSERT INTO platform.contacts (notion_id, business, name, phone, email, role) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (notion_id) DO UPDATE SET name = EXCLUDED.name, phone = EXCLUDED.phone, email = EXCLUDED.email, role = EXCLUDED.role`,
      [pageId, business, input.name, phone ?? "", input.email, input.role],
    ).catch(() => undefined);
    await writeJobContactLink(opened.query, storedJobId, pageId, input.role, input.note ?? "");
    const parent = createdBody.parent && typeof createdBody.parent === "object" ? createdBody.parent as { data_source_id?: string } : {};
    await enqueueNotionBackup({
      kind: "contact",
      business,
      notionId: pageId,
      payload: {
        create: {
          dataSourceId: parent.data_source_id ?? "",
          localId: pageId,
          properties: createdBody.properties ?? {},
        },
      },
      query: opened.query,
    });
    return { ok: true, pageId, sync: "skipped" };
  }
  const created = await notion("pages", { method: "POST", body: JSON.stringify(contactCreateBody(business, jobId, { ...input, phone: phone ?? "" })) }, fetchImpl);
  if (!created || !created.ok) return { ok: false, message: "The contact could not be saved." };
  const body = (await created.json().catch(() => null)) as { id?: unknown } | null;
  const pageId = cleanJobId(typeof body?.id === "string" ? body.id : "");
  if (!pageId) return { ok: false, message: "The contact could not be saved." };
  const sync = await syncContact({
    business,
    jobId,
    pageId,
    name: input.name,
    phone: phone ?? "",
    email: input.email,
    role: notionSelectName(input.role),
    displayName: contactCardName(input.name, address, input.role),
  }, fetchImpl);
  if (!sync.ok) return { ok: false, message: sync.message };
  return { ok: true, pageId, sync: sync.skipped ? "skipped" : "sent" };
}

export async function updateJobContact(
  business: Business,
  jobId: string,
  input: { pageId: string; name: string; phone: string; email: string; role: ContactRole; note?: string },
  address: string,
  fetchImpl?: FetchLike,
): Promise<{ ok: true; sync: "skipped" | "sent" } | { ok: false; message: string }> {
  const phone = input.phone ? normalizePhone(input.phone) : "";
  if (input.phone && !phone) return { ok: false, message: "Enter an Australian mobile." };
  const pageId = cleanJobId(input.pageId);
  if (!pageId) return { ok: false, message: "That contact could not be saved." };
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(jobId)) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return { ok: false, message: "The contact could not be saved." };
    if (neonOnlyOn()) {
      try {
        await editOwnedContactGroup(opened.query, business, jobId, { ...input, pageId, phone: phone ?? "" });
        return { ok: true, sync: "skipped" };
      } catch {
        return { ok: false, message: "The contact identity could not be verified. Nothing was saved." };
      }
    }
    if (contactCopiesToJobTenants(input.role)) {
      await opened.query(
        `UPDATE platform.job_tenants SET name = $2, phone = $3, email = $4 WHERE id = $1 OR replace(id, '-', '') = replace($1, '-', '')`,
        [pageId, input.name, phone ?? "", input.email],
      );
    } else if (input.role === "other") {
      await opened.query(
        `DELETE FROM platform.job_tenants WHERE id = $1 OR replace(id, '-', '') = replace($1, '-', '')`,
        [pageId],
      ).catch(() => undefined);
    }
    await opened.query(
      `UPDATE platform.contacts SET name = $2, phone = $3, email = $4, role = $5 WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')`,
      [pageId, input.name, phone ?? "", input.email, input.role],
    ).catch(() => undefined);
    await writeJobContactRole(opened.query, pageId, jobId, input.role, input.note ?? "");
    await enqueueNotionBackup({
      kind: "contact",
      business,
      notionId: pageId,
      payload: { properties: contactUpdateProperties({ ...input, phone: phone ?? "" }) },
      query: opened.query,
    });
    return { ok: true, sync: "skipped" };
  }
  const patched = await notion(`pages/${pageId}`, {
    method: "PATCH",
    body: JSON.stringify({ properties: contactUpdateProperties({ ...input, phone: phone ?? "" }) }),
  }, fetchImpl);
  if (!patched?.ok) return { ok: false, message: "The contact could not be saved." };
  const sync = await syncContact({
    business,
    jobId,
    pageId,
    name: input.name,
    phone: phone ?? "",
    email: input.email,
    role: notionSelectName(input.role),
    displayName: contactCardName(input.name, address, input.role),
  }, fetchImpl);
  if (!sync.ok) return { ok: false, message: sync.message };
  return { ok: true, sync: sync.skipped ? "skipped" : "sent" };
}

async function notionCreatedAt(jobId: string, fetchImpl?: FetchLike): Promise<string> {
  const page = await notion(`pages/${jobId}`, { method: "GET" }, fetchImpl);
  if (!page || !page.ok) return "";
  const json = (await page.json().catch(() => null)) as { created_time?: unknown } | null;
  return typeof json?.created_time === "string" ? json.created_time : "";
}

export async function patchJob(jobId: string, properties: Record<string, unknown>, fetchImpl?: FetchLike, query?: Query | null): Promise<boolean> {
  let n2:Query|null=null;
  try{n2=await openN2JobRuntime({jobId,query})}catch{return false}
  if(notionExitGuardOn()||n2){
    const owner=await resolveN1Owner({jobId,query:n2??query,fetchImpl,mode:"write"}).catch(()=>null);
    if(!owner)return false;
    if(owner.source==="neon"){
      const wrote=await writeNeonJobPatch(owner.id,properties,n2??query).catch(()=>false);
      if(!wrote)return false;
      const {sanitizeNotionDateProperties}=await import("@/lib/platform/notion-date");
      const meta=await loadNeonJobMeta(owner.id,query).catch(()=>null);
      await enqueueNotionBackup({kind:"job",business:owner.business,notionId:owner.id,payload:{properties:sanitizeNotionDateProperties(properties),title:meta?.title??"",address:meta?.address??"",phone:meta?.phone??"",createdAt:owner.createdAt},subject:{title:meta?.title??"",address:meta?.address??"",phone:meta?.phone??"",createdAt:owner.createdAt},query});
      return true;
    }
    const {sanitizeNotionDateProperties}=await import("@/lib/platform/notion-date");
    const response=await notion(`pages/${owner.id}`,{method:"PATCH",body:JSON.stringify({properties:sanitizeNotionDateProperties(properties)})},fetchImpl);
    return Boolean(response?.ok);
  }
  if (neonPrimaryOn() || neonOnlyOn()) {
    const meta = await loadNeonJobMeta(jobId, query).catch(() => null);
    const createdAt = neonOnlyOn() ? (meta?.createdAt ?? "") : (meta?.createdAt || await notionCreatedAt(jobId, fetchImpl));
    if (neonOnlyOn() || neonOwnsJob(createdAt)) {
      const wrote = await writeNeonJobPatch(jobId, properties, query).catch(() => false);
      if (wrote) {
        const { sanitizeNotionDateProperties } = await import("@/lib/platform/notion-date");
        const backupProperties = sanitizeNotionDateProperties(properties);
        await enqueueNotionBackup({
          kind: "job",
          notionId: jobId,
          payload: { properties: backupProperties, title: meta?.title ?? "", address: meta?.address ?? "", phone: meta?.phone ?? "", createdAt },
          subject: { title: meta?.title ?? "", address: meta?.address ?? "", phone: meta?.phone ?? "", createdAt },
          query,
        });
        return true;
      }
      if (neonOnlyOn()) return false;
    }
  }
  if (neonOnlyOn()) return false;
  const { sanitizeNotionDateProperties } = await import("@/lib/platform/notion-date");
  const response = await notion(`pages/${jobId}`, { method: "PATCH", body: JSON.stringify({ properties: sanitizeNotionDateProperties(properties) }) }, fetchImpl);
  return Boolean(response?.ok);
}
