import { contactRole, primarySelectFilter } from "@/lib/jobs-app/contact-groups";
import { smsAddressesMatch } from "@/lib/sms-address";
import { isAllowedSmsStatus, isDepartSmsStatus, isSmsTestJob, smsIncludeTestJobs, smsJobStage, smsJobStatuses } from "@/lib/sms-job-statuses";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { deskScopeStatusFilter, type DeskListScope } from "@/lib/jobs-app/desk-list";
import { isBusiness, type Business, type JobsError } from "@/lib/jobs-app/types";
import { checked, dateStart, rollupEmail, rollupText, selectName } from "@/lib/platform/fields";
import { cleanJobId } from "@/lib/jobs-app/webhooks";
import type { SmsJobContact, SmsOpenJob } from "@/lib/sms-reply-job-view";

export type { SmsJobContact, SmsOpenJob } from "@/lib/sms-reply-job-view";

/**
 * Active jobs are read from the Emoro and Emporo Notion Jobs databases,
 * filtered by the status names in sms-job-statuses.ts. Tenant names and
 * mobiles are read from "Tenant contacts (not Owner)".
 * The only Notion write is saveTenantPhone, and only after Pat confirms.
 * Nothing here calls the Depart, Leave, or new-job webhooks.
 */

export type SmsTenantPage = {
  pageId: string;
  name: string;
  phone: string;
};

export type SmsPhoneLink = {
  business: Business;
  jobId: string;
  name: string;
  phone: string;
};

const notionVersion = "2025-09-03";
const tenantDatabases: Record<Business, { dataSource: string; relation: string }> = {
  emoro: { dataSource: "8df4fd74-0cdb-426e-8c42-d45038551b7d", relation: "Jobs" },
  emporo: { dataSource: "60491037-f9ca-82cd-b1ef-072c1552caee", relation: "Jobs (Plumbing)" },
};
const jobDatabases: Record<Business, { dataSource: string; address: string }> = {
  emoro: { dataSource: "e2a99c4d-87e9-4f3d-a99f-35d777781c32", address: "Property Address (rollup)" },
  emporo: { dataSource: "e9b91037-f9ca-8388-abb9-87e3f743cb6d", address: "Address Rollup" },
};

function dataSourceQuery(id: string): string {
  return `https://api.notion.com/v1/data_sources/${id}/query`;
}

/** A log line for a failed Notion call. Never includes the token or request headers. */
export function formatNotionError(scope: string, status: number, payload: unknown): string {
  let code = "";
  let message = "";
  if (payload && typeof payload === "object") {
    const row = payload as { code?: unknown; message?: unknown };
    if (typeof row.code === "string") code = row.code.replace(/\s+/g, " ").slice(0, 60);
    if (typeof row.message === "string") message = row.message.replace(/\s+/g, " ").slice(0, 240);
  }
  return `sms-reply notion ${scope} status=${status} code=${code} message=${message}`;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function oneLine(value: string, max: number): string {
  return value.replace(/[\u0000-\u001F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function plainText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const title = (value as { title?: unknown }).title;
  if (!Array.isArray(title)) return "";
  const text = title
    .map((part) => (part && typeof part === "object" && typeof (part as { plain_text?: unknown }).plain_text === "string" ? (part as { plain_text: string }).plain_text : ""))
    .join("");
  return oneLine(text, 80);
}

function phoneText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const phone = (value as { phone_number?: unknown }).phone_number;
  return typeof phone === "string" ? phone : "";
}

function checkboxText(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && (value as { checkbox?: unknown }).checkbox === true);
}

function contactPartyText(value: unknown): string {
  const name = selectText(value).toLowerCase();
  if (name === "landlord") return "landlord";
  if (name === "pm") return "pm";
  return "tenant";
}

function selectText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { select?: { name?: unknown }; status?: { name?: unknown } };
  const select = row.select && typeof row.select === "object" && typeof row.select.name === "string" ? row.select.name : "";
  if (select) return select;
  const status = row.status && typeof row.status === "object" && typeof row.status.name === "string" ? row.status.name : "";
  return status;
}

function richBlock(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const rich = (value as { rich_text?: unknown }).rich_text;
  if (!Array.isArray(rich)) return "";
  return rich
    .map((part) => (part && typeof part === "object" && typeof (part as { plain_text?: unknown }).plain_text === "string" ? (part as { plain_text: string }).plain_text : ""))
    .join("")
    .replace(/\u0000/g, "")
    .trim()
    .slice(0, 4000);
}

function richText(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return value
    .map((part) => (part && typeof part === "object" && typeof (part as { plain_text?: unknown }).plain_text === "string" ? (part as { plain_text: string }).plain_text : ""))
    .join("");
}

function rollupNames(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const rollup = (value as { rollup?: unknown }).rollup;
  if (!rollup || typeof rollup !== "object") return [];
  const array = (rollup as { array?: unknown }).array;
  if (!Array.isArray(array)) return [];
  return array
    .map((item) => {
      if (!item || typeof item !== "object") return "";
      return richText((item as { title?: unknown }).title);
    })
    .filter(Boolean);
}

function rollupAddress(value: unknown): string {
  return oneLine(rollupNames(value).join(", "), 200);
}

function dateText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const date = (value as { date?: unknown }).date;
  if (!date || typeof date !== "object") return "";
  const start = (date as { start?: unknown }).start;
  return typeof start === "string" ? oneLine(start, 40) : "";
}

/** Keep tenant rows and drop an Owner row if one is returned. Phones become +61. */
export function tenantContactsFromNotion(payload: unknown): SmsJobContact[] {
  if (!payload || typeof payload !== "object") return [];
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  const contacts: SmsJobContact[] = [];
  for (const item of results) {
    if (!item || typeof item !== "object") continue;
    const properties = (item as { properties?: unknown }).properties;
    if (!properties || typeof properties !== "object") continue;
    const row = properties as Record<string, unknown>;
    if (contactRole(selectText(row.Select)) !== "tenant") continue;
    const phone = normalizePhone(phoneText(row.Phone));
    if (!phone || contacts.some((contact) => contact.phone === phone)) continue;
    contacts.push({ name: plainText(row.Name), phone });
    if (contacts.length >= 10) break;
  }
  return contacts;
}

/** Tenant rows including a contact whose phone is still empty. Owners are dropped. */
export function tenantPagesFromNotion(payload: unknown): SmsTenantPage[] {
  if (!payload || typeof payload !== "object") return [];
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  const pages: SmsTenantPage[] = [];
  for (const item of results) {
    if (!item || typeof item !== "object") continue;
    const page = item as { id?: unknown; properties?: unknown };
    const pageId = cleanJobId(typeof page.id === "string" ? page.id : "");
    if (!pageId || !page.properties || typeof page.properties !== "object") continue;
    const row = page.properties as Record<string, unknown>;
    if (contactRole(selectText(row.Select)) !== "tenant") continue;
    pages.push({ pageId, name: plainText(row.Name), phone: normalizePhone(phoneText(row.Phone)) ?? "" });
    if (pages.length >= 10) break;
  }
  return pages;
}

function relationIds(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const relation = (value as { relation?: unknown }).relation;
  if (!Array.isArray(relation)) return [];
  const ids: string[] = [];
  for (const item of relation) {
    if (!item || typeof item !== "object") continue;
    const id = (item as { id?: unknown }).id;
    if (typeof id === "string" && id.trim()) ids.push(id.trim());
  }
  return ids;
}

function sameJob(left: string, right: string): boolean {
  return left.replace(/-/g, "").toLowerCase() === right.replace(/-/g, "").toLowerCase();
}

/** A Depart press matches the job the link loaded, with or without dashes. */
export function findDepartJob(jobs: readonly SmsOpenJob[], jobId: string, business: Business | "" = ""): SmsOpenJob | null {
  const wanted = jobId.trim();
  if (!wanted) return null;
  return jobs.find((item) => sameJob(item.jobId, wanted) && (!business || item.business === business)) ?? null;
}

/** Contacts that carry this mobile, and the jobs they are linked to. */
export function phoneLinksFromNotion(payload: unknown, business: Business): SmsPhoneLink[] {
  if (!payload || typeof payload !== "object") return [];
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  const relation = tenantDatabases[business].relation;
  const links: SmsPhoneLink[] = [];
  for (const item of results) {
    if (!item || typeof item !== "object") continue;
    const properties = (item as { properties?: unknown }).properties;
    if (!properties || typeof properties !== "object") continue;
    const row = properties as Record<string, unknown>;
    if (contactRole(selectText(row.Select)) !== "tenant") continue;
    const phone = normalizePhone(phoneText(row.Phone));
    if (!phone) continue;
    const name = plainText(row.Name);
    for (const jobId of relationIds(row[relation])) {
      const id = cleanJobId(jobId);
      if (!id) continue;
      links.push({ business, jobId: id, name, phone });
    }
  }
  return links;
}

export function phoneQuery(business: Business, phone: string): { url: string; body: string } {
  const source = tenantDatabases[business];
  const national = phone.replace(/^\+61/, "");
  return {
    url: dataSourceQuery(source.dataSource),
    body: JSON.stringify({
      page_size: 20,
      filter: {
        and: [
          primarySelectFilter(),
          {
            or: [
              { property: "Phone", phone_number: { equals: phone } },
              { property: "Phone", phone_number: { contains: national } },
            ],
          },
        ],
      },
    }),
  };
}

/** Active jobs whose current tenant contact has this mobile. Closed jobs are ignored. */
export function matchJobsByPhone(phone: string, jobs: SmsOpenJob[], links: SmsPhoneLink[], includeTest = smsIncludeTestJobs()): SmsOpenJob[] {
  const target = normalizePhone(phone);
  if (!target) return [];
  const active = keepActiveSmsJobs(jobs, includeTest);
  const seen = new Set<string>();
  const matched: SmsOpenJob[] = [];
  for (const link of links) {
    if (normalizePhone(link.phone) !== target) continue;
    const job = active.find((item) => item.business === link.business && sameJob(item.jobId, link.jobId));
    if (!job) continue;
    const key = `${job.business}:${job.jobId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    matched.push(job);
  }
  return matched.sort(compareSmsJobs);
}

export type TenantSavePlan = { action: "already" } | { action: "update"; pageId: string } | { action: "create" };

/** Use an empty tenant phone when there is one. Never replace a phone that is already set. */
export function planTenantSave(phone: string, pages: SmsTenantPage[]): TenantSavePlan {
  const target = normalizePhone(phone);
  if (!target) return { action: "already" };
  if (pages.some((page) => normalizePhone(page.phone) === target)) return { action: "already" };
  const empty = pages.find((page) => !normalizePhone(page.phone));
  if (empty) return { action: "update", pageId: empty.pageId };
  return { action: "create" };
}

export function tenantCreateBody(business: Business, jobId: string, phone: string, name: string): Record<string, unknown> {
  const source = tenantDatabases[business];
  const cleaned = name.replace(/[\u0000-\u001F]/g, " ").trim().slice(0, 80);
  const title = !cleaned || normalizePhone(cleaned) ? "Tenant" : cleaned;
  return {
    parent: { type: "data_source_id", data_source_id: source.dataSource },
    properties: {
      Name: { title: [{ type: "text", text: { content: title } }] },
      Phone: { phone_number: phone },
      Select: { select: { name: "Tenant" } },
      [source.relation]: { relation: [{ id: jobId }] },
    },
  };
}

function notionHeaders(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "notion-version": notionVersion,
  };
}

export function tenantQuery(business: Business, jobId: string): { url: string; body: string } {
  const source = tenantDatabases[business];
  return {
    url: dataSourceQuery(source.dataSource),
    body: JSON.stringify({
      page_size: 10,
      filter: {
        and: [
          { property: source.relation, relation: { contains: jobId } },
          primarySelectFilter(),
        ],
      },
      sorts: [{ timestamp: "created_time", direction: "ascending" }],
    }),
  };
}

export function jobsQuery(business: Business, depart = false): { url: string; body: string } {
  const source = jobDatabases[business];
  const names = depart ? departJobStatuses(business) : smsJobStatuses[business];
  return {
    url: dataSourceQuery(source.dataSource),
    body: JSON.stringify({
      page_size: 100,
      sorts: [{ timestamp: "created_time", direction: "descending" }],
      filter: {
        or: names.map((name) => ({ property: "Status", select: { equals: name } })),
      },
    }),
  };
}

/** Active statuses plus invoicing and return visits, for a Depart link. */
export function departJobStatuses(business: Business): string[] {
  const names = new Set(smsJobStatuses[business]);
  for (const name of ["Invoicing (deposit)", "Invoicing (deposit)_received", "Invoicing (Stage 1)", "Invoicing (Stage 1)_received", "Invoicing (Stage 2)", "Invoicing (Stage 2)_received", "Invoicing (final)", "Return Visit"]) {
    names.add(name);
  }
  return [...names];
}

/** One job page, used when a Depart link points at a status the list query missed. */
export async function readSmsJobPage(business: Business, jobId: string, fetchImpl?: FetchLike): Promise<SmsOpenJob | null> {
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(jobId)) {
    const { listNeonDeskJobs } = await import("@/lib/platform/cutover/neon-jobs");
    const jobs = await listNeonDeskJobs(business).catch(() => []);
    const wanted = jobId.replace(/-/g, "").toLowerCase();
    return jobs.find((job) => job.jobId.replace(/-/g, "").toLowerCase() === wanted) ?? null;
  }
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  const id = cleanJobId(jobId);
  if (!token || !id) return null;
  const call = fetchImpl ?? globalThis.fetch;
  const response = await call(`https://api.notion.com/v1/pages/${id}`, {
    headers: { authorization: `Bearer ${token}`, "notion-version": notionVersion },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!response?.ok) return null;
  const page = await response.json().catch(() => null);
  return jobsFromNotion({ results: [page] }, business)[0] ?? null;
}

/** The job from a Depart link stays in the list even when the status query did not return it. */
export function withLinkedDepartJob(jobs: readonly SmsOpenJob[], linked: SmsOpenJob | null): SmsOpenJob[] {
  if (!linked?.jobId) return [...jobs];
  const id = linked.jobId.replace(/-/g, "").toLowerCase();
  if (jobs.some((job) => job.business === linked.business && job.jobId.replace(/-/g, "").toLowerCase() === id)) return [...jobs];
  return [linked, ...jobs];
}

/** Jobs whose title starts with TEST, including invoicing and other statuses the day-to-day list leaves out. */
export function testJobsQuery(business: Business): { url: string; body: string } {
  const source = jobDatabases[business];
  return {
    url: dataSourceQuery(source.dataSource),
    body: JSON.stringify({
      page_size: 100,
      filter: { property: "Job", title: { starts_with: "TEST" } },
    }),
  };
}

/** First segment of "Customer - address - work", when the title has a dash. */
function jobCustomer(title: string): string {
  const parts = title.split(/\s+[-–—]\s+/).map((part) => part.trim()).filter(Boolean);
  return parts.length > 1 ? parts[0]!.slice(0, 80) : "";
}

/** Read job rows. Status filtering happens in keepActiveSmsJobs. */
export function jobsFromNotion(payload: unknown, business: Business): SmsOpenJob[] {
  if (!payload || typeof payload !== "object") return [];
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  const addressKey = jobDatabases[business].address;
  const jobs: SmsOpenJob[] = [];
  for (const item of results) {
    if (!item || typeof item !== "object") continue;
    const page = item as { id?: unknown; created_time?: unknown; last_edited_time?: unknown; properties?: unknown };
    const jobId = cleanJobId(typeof page.id === "string" ? page.id : "");
    if (!jobId || !page.properties || typeof page.properties !== "object") continue;
    const row = page.properties as Record<string, unknown>;
    const title = plainText(row.Job);
    const status = oneLine(selectText(row.Status), 80);
    if (!title || !status) continue;
    jobs.push({
      business,
      jobId,
      title,
      address: rollupAddress(row[addressKey]),
      status,
      scheduled: dateText(row["Scheduled Date"]),
      tenant: rollupAddress(row["Tenant Name (rollup)"]) || rollupText(row["Contacts Name (Rollup)"]) || rollupText(row["Tenant Name (rollup)"]),
      tenantPhone: rollupText(row["Contact Phone"]),
      tenantEmail: rollupText(row["Contacts Email (Rollup)"]),
      tenantCount: rollupNames(row["Tenant Name (rollup)"]).length || rollupNames(row["Contacts Name (Rollup)"]).length || undefined,
      pmEmail: rollupEmail(row["PM Email (rollup)"]) || rollupEmail(row["Customer Email"]),
      vacant: checked(row["Vacant Collect Keys"]),
      keyPickupOn: dateStart(row["Key Pickup Date"]).slice(0, 10),
      keyEmailStatus: selectName(row["Key Email Status"]),
      keysReturned: checked(row["Keys Returned"]),
      customer: jobCustomer(title),
      emergency: checkboxText(row.Emergency),
      contactParty: contactPartyText(row["Contact Party"]),
      description: richBlock(row["Job Description"]),
      createdAt: typeof page.created_time === "string" ? page.created_time : "",
      editedAt: typeof page.last_edited_time === "string" ? page.last_edited_time : "",
      introEmailStatus: selectText(row["Intro Email status"]),
      introEmailAt: dateText(row["Intro Email at"]),
      emailThreadId: richBlock(row["Email Thread ID"]),
      emailMsgId: richBlock(row["Email Msg ID"]),
      departedAt: dateText(row["Departed At"]),
      completedAt: dateText(row["Completed At"]),
      completionEmailed: checkboxText(row["Completion Emailed"]),
      contactIds: relationIds(row.Contacts),
      addressLink: plainText(row["Address Link"]) || (row["Address Link"] && typeof row["Address Link"] === "object" && typeof (row["Address Link"] as { url?: unknown }).url === "string" ? (row["Address Link"] as { url: string }).url : ""),
      calId: richBlock(row["Google Calendar Event ID"]),
      scheduledEnd: (() => {
        const date = row["Scheduled Date"] && typeof row["Scheduled Date"] === "object" ? (row["Scheduled Date"] as { date?: { end?: unknown } }).date : null;
        return date && typeof date.end === "string" ? date.end : "";
      })(),
      customerId: relationIds(row.Customer)[0] ?? "",
    });
  }
  return jobs;
}

export { smsJobPickerLabel } from "@/lib/sms-reply-job-view";

/** Keep the configured active statuses. A depart list also keeps invoicing and return visits. Drop a title or address that starts with TEST. */
export function keepActiveSmsJobs(jobs: SmsOpenJob[], includeTest = smsIncludeTestJobs(), depart = false): SmsOpenJob[] {
  return jobs.filter((job) => (depart ? isDepartSmsStatus(job.status) : isAllowedSmsStatus(job.status)) && (includeTest || !(isSmsTestJob(job.title) || isSmsTestJob(job.address))));
}

export function compareSmsJobs(left: SmsOpenJob, right: SmsOpenJob): number {
  const stage = smsJobStage(left.status) - smsJobStage(right.status);
  if (stage !== 0) return stage;
  const address = (left.address || left.title).localeCompare(right.address || right.title, "en-AU");
  if (address !== 0) return address;
  return left.title.localeCompare(right.title, "en-AU");
}

/**
 * Match one address to active jobs only. A completed or cancelled job with the
 * same address is ignored, even when it is passed in.
 */
export function matchActiveSmsJobs(address: string, jobs: SmsOpenJob[], includeTest = smsIncludeTestJobs()): SmsOpenJob[] {
  if (!address.trim()) return [];
  return keepActiveSmsJobs(jobs, includeTest)
    .filter((job) => smsAddressesMatch(address, job.address || job.title))
    .sort(compareSmsJobs);
}

async function queryBrandJobs(business: Business, token: string, call: FetchLike, depart = false): Promise<SmsOpenJob[] | null> {
  const first = jobsQuery(business, depart);
  let cursor = "";
  const jobs: SmsOpenJob[] = [];
  for (let page = 0; page < 5; page += 1) {
    const body = cursor ? JSON.stringify({ ...JSON.parse(first.body), start_cursor: cursor }) : first.body;
    const response = await call(first.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "notion-version": notionVersion,
      },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      console.error(formatNotionError(business, response.status, await response.json().catch(() => null)));
      return null;
    }
    const payload = (await response.json().catch(() => null)) as unknown;
    jobs.push(...jobsFromNotion(payload, business));
    const row = payload && typeof payload === "object" ? (payload as { has_more?: unknown; next_cursor?: unknown }) : {};
    const next = typeof row.next_cursor === "string" ? row.next_cursor : "";
    if (row.has_more !== true || !next) break;
    cursor = next;
  }
  return jobs;
}

/** Desktop list jobs, newest first. Pass a scope to skip Complete or Closed jobs in Notion. */
export function deskJobsQuery(business: Business, scope: DeskListScope | "all" = "all"): { url: string; body: string } {
  const source = jobDatabases[business];
  const body: Record<string, unknown> = {
    page_size: 100,
    sorts: [{ timestamp: "created_time", direction: "descending" }],
  };
  if (scope !== "all") {
    const chosen = deskScopeStatusFilter(scope, business);
    if (chosen.include) {
      body.filter = { or: chosen.include.map((name) => ({ property: "Status", select: { equals: name } })) };
    } else if (chosen.exclude) {
      body.filter = { and: chosen.exclude.map((name) => ({ property: "Status", select: { does_not_equal: name } })) };
    }
  }
  return {
    url: dataSourceQuery(source.dataSource),
    body: JSON.stringify(body),
  };
}

async function pageJobs(business: Business, first: { url: string; body: string }, pages: number, fetchImpl?: FetchLike, strict=false): Promise<SmsOpenJob[]> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) {if(strict)throw Error("N2 Notion job list unconfigured");return []}
  const call = fetchImpl ?? globalThis.fetch;
  let cursor = "";
  const jobs: SmsOpenJob[] = [];
  for (let page = 0; page < pages; page += 1) {
    const body = cursor ? JSON.stringify({ ...JSON.parse(first.body), start_cursor: cursor }) : first.body;
    const response = await call(first.url, {
      method: "POST",
      headers: notionHeaders(token),
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (!response?.ok) {if(strict)throw Error("N2 Notion job list incomplete");break}
    const payload = (await response.json().catch(() => null)) as unknown;
    if(strict&&(!payload||typeof payload!=="object"||!Array.isArray((payload as {results?:unknown}).results)||typeof (payload as {has_more?:unknown}).has_more!=="boolean"))throw Error("N2 Notion job page malformed");
    jobs.push(...jobsFromNotion(payload, business));
    const row = payload && typeof payload === "object" ? (payload as { has_more?: unknown; next_cursor?: unknown }) : {};
    const next = typeof row.next_cursor === "string" ? row.next_cursor : "";
    if (row.has_more !== true) return jobs;
    if(!next||next===cursor){if(strict)throw Error("N2 Notion pagination incomplete");break}
    cursor = next;
  }
  if(strict)throw Error("N2 Notion job list page limit");
  return jobs;
}

/** Desktop list: newest first. Twenty pages is 2,000 jobs. Default keeps every status for docs and the portal. */
export async function listDeskNotionJobs(business: Business, fetchImpl?: FetchLike, scope: DeskListScope | "all" = "all", strict=false): Promise<SmsOpenJob[]> {
  return pageJobs(business, deskJobsQuery(business, scope), 20, fetchImpl, strict);
}

/** TEST-titled jobs for the desktop list. The day-to-day status filter is not applied. */
export async function listTestNotionJobs(business: Business, fetchImpl?: FetchLike): Promise<SmsOpenJob[]> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return [];
  const call = fetchImpl ?? globalThis.fetch;
  const first = testJobsQuery(business);
  let cursor = "";
  const jobs: SmsOpenJob[] = [];
  for (let page = 0; page < 3; page += 1) {
    const body = cursor ? JSON.stringify({ ...JSON.parse(first.body), start_cursor: cursor }) : first.body;
    const response = await call(first.url, {
      method: "POST",
      headers: notionHeaders(token),
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (!response?.ok) break;
    const payload = (await response.json().catch(() => null)) as unknown;
    jobs.push(...jobsFromNotion(payload, business));
    const row = payload && typeof payload === "object" ? (payload as { has_more?: unknown; next_cursor?: unknown }) : {};
    const next = typeof row.next_cursor === "string" ? row.next_cursor : "";
    if (row.has_more !== true || !next) break;
    cursor = next;
  }
  return jobs;
}

/** Every job row, including closed ones. Callers apply their own filters. */
async function copiedDeskJobs(): Promise<SmsOpenJob[]> {
  const { listNeonDeskJobs } = await import("@/lib/platform/cutover/neon-jobs");
  return (await Promise.all((["emoro", "emporo"] as const).map((business) => listNeonDeskJobs(business).catch(() => [])))).flat();
}

async function withCutoffJobs(notionJobs: SmsOpenJob[]): Promise<SmsOpenJob[]> {
  const { neonPrimaryOn } = await import("@/lib/platform/cutover/flags");
  if (!neonPrimaryOn()) return notionJobs;
  const { chooseDeskJobs } = await import("@/lib/platform/cutover/source");
  return chooseDeskJobs(notionJobs, await copiedDeskJobs());
}

/** When Notion cannot be read, keep the post-cutoff jobs that the own database already holds. */
async function ownedJobsWhenNotionFails(): Promise<SmsOpenJob[] | null> {
  const { neonPrimaryOn } = await import("@/lib/platform/cutover/flags");
  if (!neonPrimaryOn()) return null;
  const { neonOwnsJob } = await import("@/lib/platform/cutover/source");
  const { preferNativeDeskJobs } = await import("@/lib/platform/cutover/source");
  const copied = preferNativeDeskJobs(await copiedDeskJobs());
  return copied.filter((job) => job.native === true || neonOwnsJob(job.createdAt || ""));
}

/** N2 full provider pagination before filtering. Never let a partial list
 * look like a complete active-job set to callers or automated notifications. */
export async function loadN2RoutedJobs(query:import("@/lib/jobs/queries").Query,fetchImpl?:FetchLike):Promise<SmsOpenJob[]>{
 const {loadN2DeskRegistry,mergeN2DeskJobs,validateN2DeskPromoted}=await import("@/lib/platform/cutover/n2-desk-source");
 const {listNeonDeskJobs}=await import("@/lib/platform/cutover/neon-jobs");
 const {neonOnlyOn}=await import("@/lib/platform/cutover/flags");
 const registry=await loadN2DeskRegistry(query,"emoro");
 const all=await Promise.all((["emoro","emporo"] as const).map(async business=>{
  await validateN2DeskPromoted(query,registry,business);
  const [notion,neon]=await Promise.all([neonOnlyOn()?Promise.resolve([]):listDeskNotionJobs(business,fetchImpl,"all",true),listNeonDeskJobs(business,query,"all",true)]);
  return mergeN2DeskJobs({business,registry,notion,neon}).jobs;
 }));
 return all.flat();
}
async function n2RoutedList(fetchImpl?:FetchLike):Promise<SmsOpenJob[]|null>{
 const {openN2AggregateRuntime}=await import("@/lib/platform/cutover/n2-runtime");
 const query=await openN2AggregateRuntime();
 if(!query)return null;
 return loadN2RoutedJobs(query,fetchImpl);
}
export async function listAllNotionJobs(fetchImpl?: FetchLike): Promise<{ status: number; body: { ok: true; jobs: SmsOpenJob[] } | JobsError }> {
  try{const routed=await n2RoutedList(fetchImpl);if(routed)return {status:200,body:{ok:true,jobs:routed}}}
  catch{return {status:503,body:{ok:false,error:"upstream",message:"The job data sources could not be verified."}}}
  const { neonOnlyOn } = await import("@/lib/platform/cutover/flags");
  if (neonOnlyOn()) {
    const { chooseDeskJobs } = await import("@/lib/platform/cutover/source");
    return { status: 200, body: { ok: true, jobs: chooseDeskJobs([], await copiedDeskJobs()) } };
  }
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  const call = fetchImpl ?? globalThis.fetch;
  try {
    const notionJobs = token
      ? await Promise.all([queryBrandJobs("emoro", token, call), queryBrandJobs("emporo", token, call)])
      : null;
    if (notionJobs?.[0] && notionJobs[1]) {
      return { status: 200, body: { ok: true, jobs: await withCutoffJobs([...notionJobs[0], ...notionJobs[1]]) } };
    }
    const owned = await ownedJobsWhenNotionFails();
    if (owned) return { status: 200, body: { ok: true, jobs: owned } };
    if (!token) return { status: 503, body: { ok: false, error: "unconfigured", message: "Jobs database not connected." } };
    return { status: 502, body: { ok: false, error: "upstream", message: "The job list could not be loaded." } };
  } catch (error) {
    const owned = await ownedJobsWhenNotionFails().catch(() => null);
    if (owned) return { status: 200, body: { ok: true, jobs: owned } };
    const name = error instanceof Error ? error.name : "Error";
    console.error(`sms-reply notion list ${name}`);
    return { status: 502, body: { ok: false, error: "upstream", message: "The job list could not be loaded." } };
  }
}

export async function listSmsJobs(fetchImpl?: FetchLike, includeTest = false, depart = false): Promise<{ status: number; body: { ok: true; jobs: SmsOpenJob[] } | JobsError }> {
  try{const routed=await n2RoutedList(fetchImpl);if(routed)return {status:200,body:{ok:true,jobs:keepActiveSmsJobs(routed,includeTest,depart).sort(compareSmsJobs)}}}
  catch{return {status:503,body:{ok:false,error:"upstream",message:"The job data sources could not be verified."}}}
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  const call = fetchImpl ?? globalThis.fetch;
  try {
    const notionJobs = token
      ? await Promise.all([queryBrandJobs("emoro", token, call, depart), queryBrandJobs("emporo", token, call, depart)])
      : null;
    if (notionJobs?.[0] && notionJobs[1]) {
      const jobs = keepActiveSmsJobs(await withCutoffJobs([...notionJobs[0], ...notionJobs[1]]), includeTest, depart).sort(compareSmsJobs);
      return { status: 200, body: { ok: true, jobs } };
    }
    const owned = await ownedJobsWhenNotionFails();
    if (owned) return { status: 200, body: { ok: true, jobs: keepActiveSmsJobs(owned, includeTest, depart).sort(compareSmsJobs) } };
    if (!token) return { status: 503, body: { ok: false, error: "unconfigured", message: "Jobs database not connected." } };
    return { status: 502, body: { ok: false, error: "upstream", message: "The job list could not be loaded." } };
  } catch (error) {
    const owned = await ownedJobsWhenNotionFails().catch(() => null);
    if (owned) return { status: 200, body: { ok: true, jobs: keepActiveSmsJobs(owned, includeTest, depart).sort(compareSmsJobs) } };
    const name = error instanceof Error ? error.name : "Error";
    console.error(`sms-reply notion list ${name}`);
    return { status: 502, body: { ok: false, error: "upstream", message: "The job list could not be loaded." } };
  }
}

export async function smsJobContacts(
  business: Business,
  jobId: string,
  fetchImpl?: FetchLike,
  includeTest = false,
  depart = false,
): Promise<{ status: number; body: { ok: true; business: Business; jobId: string; contacts: SmsJobContact[] } | JobsError }> {
  const id = cleanJobId(jobId);
  if (!id || !isBusiness(business)) {
    return { status: 400, body: { ok: false, error: "bad_request", message: "That job was not recognised." } };
  }
  const listed = await listSmsJobs(fetchImpl, includeTest, depart);
  if (!listed.body.ok) return { status: listed.status, body: listed.body };
  const job = listed.body.jobs.find((item) => item.business === business && sameJob(item.jobId, id))
    ?? (depart ? await readSmsJobPage(business, id, fetchImpl) : null);
  if (!job) return { status: 404, body: { ok: false, error: "not_found", message: "That job is not an active job." } };
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(id)) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return { status: 200, body: { ok: true, business, jobId: id, contacts: [] } };
    const rows = await opened.query<{ name: string | null; phone: string | null }>(
      `SELECT name, phone FROM platform.job_tenants WHERE replace(job_id, '-', '') = replace($1, '-', '')`,
      [id],
    ).catch(() => []);
    return {
      status: 200,
      body: {
        ok: true,
        business,
        jobId: id,
        contacts: rows.map((row) => ({ name: row.name ?? "", phone: row.phone ?? "" })),
      },
    };
  }
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return { status: 200, body: { ok: true, business, jobId: id, contacts: [] } };
  const query = tenantQuery(business, id);
  const call = fetchImpl ?? globalThis.fetch;
  try {
    const response = await call(query.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "notion-version": notionVersion,
      },
      body: query.body,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return { status: 200, body: { ok: true, business, jobId: id, contacts: [] } };
    const payload = (await response.json().catch(() => null)) as unknown;
    return { status: 200, body: { ok: true, business, jobId: id, contacts: tenantContactsFromNotion(payload) } };
  } catch {
    return { status: 200, body: { ok: true, business, jobId: id, contacts: [] } };
  }
}

export async function findSmsPhones(phone: string, fetchImpl?: FetchLike): Promise<SmsPhoneLink[]> {
  const target = normalizePhone(phone);
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!target) return [];
  const call = fetchImpl ?? globalThis.fetch;
  const { neonPrimaryOn } = await import("@/lib/platform/cutover/flags");
  const ownedLinks: SmsPhoneLink[] = [];
  if (neonPrimaryOn()) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const { neonOwnsJob } = await import("@/lib/platform/cutover/source");
    const opened = await openBillingQuery().catch(() => null);
    const rows = opened
      ? await opened.query<{ business: string; job_id: string; name: string | null; phone: string | null; notion_created_at: string | Date | null; native_source: string | null }>(
        `SELECT j.business, t.job_id, t.name, t.phone, j.notion_created_at, j.native_source
         FROM platform.job_tenants t
         JOIN platform.jobs j ON replace(j.notion_id, '-', '') = replace(t.job_id, '-', '')`,
      ).catch(() => [])
      : [];
    for (const row of rows) {
      const createdAt = row.notion_created_at instanceof Date ? row.notion_created_at.toISOString() : (row.notion_created_at ?? "");
      if (row.native_source !== "native" && !neonOwnsJob(createdAt)) continue;
      if (normalizePhone(row.phone ?? "") !== target) continue;
      if (row.business !== "emoro" && row.business !== "emporo") continue;
      ownedLinks.push({ business: row.business, jobId: row.job_id, name: row.name ?? "", phone: target });
    }
  }
  if (!token) return ownedLinks;
  const found = await Promise.all(
    (["emoro", "emporo"] as const).map(async (business) => {
      const query = phoneQuery(business, target);
      try {
        const response = await call(query.url, {
          method: "POST",
          headers: notionHeaders(token),
          body: query.body,
          cache: "no-store",
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) return [];
        return phoneLinksFromNotion((await response.json().catch(() => null)) as unknown, business);
      } catch {
        return [];
      }
    }),
  );
  const notionLinks = found.flat();
  if (ownedLinks.length === 0) return notionLinks;
  const ownedJobs = new Set(ownedLinks.map((link) => link.jobId.replace(/-/g, "").toLowerCase()));
  return [...notionLinks.filter((link) => !ownedJobs.has(link.jobId.replace(/-/g, "").toLowerCase())), ...ownedLinks];
}

export async function saveTenantPhone(
  business: Business,
  jobId: string,
  phone: string,
  name: string,
  fetchImpl?: FetchLike,
): Promise<{ status: number; body: { ok: true; action: "already" | "updated" | "created"; phone: string } | JobsError }> {
  const id = cleanJobId(jobId);
  const target = normalizePhone(phone);
  if (!id || !isBusiness(business) || !target) {
    return { status: 400, body: { ok: false, error: "bad_request", message: "That number could not be saved." } };
  }
  const listed = await listSmsJobs(fetchImpl);
  if (!listed.body.ok) return { status: listed.status, body: listed.body };
  const job = listed.body.jobs.find((item) => item.business === business && sameJob(item.jobId, id));
  if (!job) return { status: 404, body: { ok: false, error: "not_found", message: "That job is not an active job." } };
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(id)) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return { status: 503, body: { ok: false, error: "unconfigured", message: "The own database is not connected." } };
    const rows = await opened.query<{ id: string; phone: string | null }>(
      `SELECT id, phone FROM platform.job_tenants WHERE replace(job_id, '-', '') = replace($1, '-', '')`,
      [id],
    ).catch(() => []);
    const existing = rows.find((row) => normalizePhone(row.phone ?? "") === target);
    if (existing) return { status: 200, body: { ok: true, action: "already", phone: target } };
    const blank = rows.find((row) => !(row.phone ?? "").trim());
    if (blank) {
      await opened.query(`UPDATE platform.job_tenants SET phone = $2 WHERE id = $1`, [blank.id, target]);
      await enqueueNotionBackup({ kind: "contact", business, notionId: blank.id, payload: { properties: { Phone: { phone_number: target } } }, query: opened.query });
      return { status: 200, body: { ok: true, action: "updated", phone: target } };
    }
    const tenantId = crypto.randomUUID();
    await opened.query(
      `INSERT INTO platform.job_tenants (id, job_id, business, name, phone, email) VALUES ($1, $2, $3, $4, $5, '')`,
      [tenantId, id, business, name.trim() || "Tenant", target],
    );
    await enqueueNotionBackup({ kind: "contact", business, notionId: tenantId, payload: { properties: { Phone: { phone_number: target } }, phone: target }, subject: { phone: target }, query: opened.query });
    return { status: 200, body: { ok: true, action: "created", phone: target } };
  }
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return { status: 503, body: { ok: false, error: "unconfigured", message: "Jobs database not connected." } };
  const query = tenantQuery(business, job.jobId);
  const call = fetchImpl ?? globalThis.fetch;
  let pages: SmsTenantPage[] = [];
  try {
    const response = await call(query.url, {
      method: "POST",
      headers: notionHeaders(token),
      body: query.body,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return { status: 502, body: { ok: false, error: "upstream", message: "The tenant contact could not be saved." } };
    pages = tenantPagesFromNotion((await response.json().catch(() => null)) as unknown);
  } catch {
    return { status: 502, body: { ok: false, error: "upstream", message: "The tenant contact could not be saved." } };
  }
  const plan = planTenantSave(target, pages);
  if (plan.action === "already") return { status: 200, body: { ok: true, action: "already", phone: target } };
  try {
    if (plan.action === "update") {
      const response = await call(`https://api.notion.com/v1/pages/${plan.pageId}`, {
        method: "PATCH",
        headers: notionHeaders(token),
        body: JSON.stringify({ properties: { Phone: { phone_number: target } } }),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) return { status: 502, body: { ok: false, error: "upstream", message: "The tenant contact could not be saved." } };
      return { status: 200, body: { ok: true, action: "updated", phone: target } };
    }
    const response = await call("https://api.notion.com/v1/pages", {
      method: "POST",
      headers: notionHeaders(token),
      body: JSON.stringify(tenantCreateBody(business, job.jobId, target, name)),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return { status: 502, body: { ok: false, error: "upstream", message: "The tenant contact could not be saved." } };
    return { status: 200, body: { ok: true, action: "created", phone: target } };
  } catch {
    return { status: 502, body: { ok: false, error: "upstream", message: "The tenant contact could not be saved." } };
  }
}
