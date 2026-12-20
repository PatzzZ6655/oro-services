import { readFileSync } from "node:fs";
import { join } from "node:path";

import { loadJob } from "@/lib/jobs-app/job-record";
import type { Business, DepartResult, JobsResult } from "@/lib/jobs-app/types";
import { notionId } from "@/lib/platform/fields";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { ensureLeavePhotoFolder } from "@/lib/platform/drive/leave-photos";
import { driveFullAccessToken } from "@/lib/platform/drive/token";
import {
  departBrand,
  departContacts,
  departAsksKind,
  departKind,
  departNextStatus,
  departPhone,
  alreadyDepartedMessage,
  departSms,
  type DepartKind,
  melbourneDepartStamp,
  nativeDepartAllowed,
  nativeDepartEnabled,
  type DepartPerson,
  type DepartVisit,
} from "@/lib/platform/depart/plan";

const notionVersion = "2025-09-03";

const visits: Record<Business, string> = {
  emoro: "41e91037-f9ca-8149-a2af-000bdea154a6",
  emporo: "41e91037-f9ca-8122-bd4c-000bef5afe1a",
};

const contacts: Record<Business, { source: string; relation: string }> = {
  emoro: { source: "8df4fd74-0cdb-426e-8c42-d45038551b7d", relation: "Jobs" },
  emporo: { source: "60491037-f9ca-82cd-b1ef-072c1552caee", relation: "Jobs (Plumbing)" },
};

const addressName: Record<Business, string> = {
  emoro: "Property Address (rollup)",
  emporo: "Address Rollup",
};

export type DepartFacts = {
  title: string;
  address: string;
  status: string;
  people: DepartPerson[];
  latest: DepartVisit | null;
};

export type DepartWrite = {
  created: Record<string, unknown>[];
  patched: Record<string, unknown>[];
};

type FetchLike = typeof fetch;

function fail(status: number, message: string): JobsResult<DepartResult> {
  return { status, body: { ok: false, error: status === 404 ? "jobNotFound" : "upstream", message } };
}

function titleText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const title = (value as { title?: { plain_text?: string }[] }).title;
  if (!Array.isArray(title)) return "";
  return title.map((part) => part.plain_text ?? "").join("").replace(/\s+/g, " ").trim();
}

function selectName(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const name = (value as { select?: { name?: unknown } }).select?.name;
  return typeof name === "string" ? name : "";
}

function rollupTitle(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const array = (value as { rollup?: { array?: unknown[] } }).rollup?.array;
  if (!Array.isArray(array)) return "";
  return array.map((item) => titleText(item)).filter(Boolean).join(", ");
}

function phoneOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const phone = (value as { phone_number?: unknown }).phone_number;
  return typeof phone === "string" ? phone : "";
}

function visitTitle(title: string, visit: number): string {
  return `${title} – Visit ${visit}`;
}

export function departResult(input: {
  business: Business;
  title: string;
  address: string;
  status: string;
  visit: number;
  departedAt: string;
  people: readonly DepartPerson[];
  kind?: DepartKind | "";
}): DepartResult {
  const brand = departBrand(input.business);
  const chosen = departContacts(input.people);
  const ready = chosen.flatMap((person) => {
    const phone = departPhone(person.phone);
    if (!phone) return [];
    return [{
      name: person.name,
      phone,
      sms: departSms({ name: person.name, brand, address: input.address, visit: input.visit, status: input.status, kind: input.kind }),
    }];
  }).slice(0, 3);
  const named = chosen[0];
  const sms = ready[0]?.sms ?? departSms({ name: named?.name ?? "", brand, address: input.address, visit: input.visit, status: input.status, kind: input.kind });
  const tenant = ready[0]?.name || named?.name || "";
  return {
    ok: true,
    business: input.business,
    brand,
    visit: String(input.visit),
    jobTitle: input.title,
    address: input.address,
    tenant,
    contacts: ready,
    sms,
    departedAt: input.departedAt,
    jobStatus: input.status,
  };
}

function headers(secret: string): Record<string, string> {
  return { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": notionVersion };
}

async function notionQuery(source: string, body: unknown, fetchImpl: FetchLike, secret: string): Promise<unknown[] | null> {
  const response = await fetchImpl(`https://api.notion.com/v1/data_sources/${source}/query`, {
    method: "POST",
    headers: headers(secret),
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return null;
  const json = (await response.json().catch(() => null)) as { results?: unknown[] } | null;
  return json?.results ?? [];
}

export async function loadDepartFacts(business: Business, jobId: string, fetchImpl: FetchLike = fetch): Promise<DepartFacts | null> {
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(jobId)) {
    const { loadNeonJob } = await import("@/lib/platform/cutover/neon-jobs");
    const job = await loadNeonJob(business, jobId);
    if (!job) return null;
    const opened = await openBillingQuery().catch(() => null);
    const visits = opened
      ? await opened.query<{ id: string; position: number | null }>(
        `SELECT id, position FROM platform.job_visits WHERE replace(job_id, '-', '') = replace($1, '-', '') ORDER BY position DESC LIMIT 1`,
        [jobId],
      ).catch(() => [])
      : [];
    const visit = visits[0];
    const { readOwnedLeave } = await import("@/lib/platform/cutover/owned-visit");
    const leave = opened ? await readOwnedLeave(jobId, opened.query) : null;
    const departures = opened
      ? await opened.query<{ departed_at: string | Date | null; notion_visit_id: string | null }>(
        `SELECT departed_at, notion_visit_id FROM platform.departures WHERE replace(job_id, '-', '') = replace($1, '-', '') LIMIT 1`,
        [jobId],
      ).catch(() => [])
      : [];
    const departedAt = departures[0]?.departed_at instanceof Date
      ? departures[0].departed_at.toISOString()
      : String(departures[0]?.departed_at ?? job.departedAt ?? "");
    return {
      title: job.title,
      address: job.address,
      status: job.status,
      people: job.contacts.map((contact) => ({ name: contact.name, phone: contact.phone, role: "Tenant", createdAt: "" })),
      latest: visit ? {
        id: visit.id,
        number: visit.position ?? 0,
        departedAt,
        leftAt: leave?.leftAt ?? "",
        photos: leave?.photos ?? "",
      } : null,
    };
  }
  const secret = process.env.NOTION_TOKEN?.trim() ?? "";
  const id = notionId(jobId);
  if (!secret || !id) return null;
  const page = await fetchImpl(`https://api.notion.com/v1/pages/${id}`, { method: "GET", headers: headers(secret), cache: "no-store", signal: AbortSignal.timeout(20_000) });
  if (!page.ok) return null;
  const job = (await page.json().catch(() => null)) as { properties?: Record<string, unknown> } | null;
  const properties = job?.properties;
  if (!properties) return null;
  const book = contacts[business];
  const tenantRows = await notionQuery(book.source, {
    page_size: 10,
    sorts: [{ timestamp: "created_time", direction: "ascending" }],
    filter: {
      and: [
        { property: book.relation, relation: { contains: id } },
        { or: [{ property: "Select", select: { equals: "Tenant" } }, { property: "Select", select: { is_empty: true } }] },
      ],
    },
  }, fetchImpl, secret);
  if (!tenantRows) return null;
  let rows = tenantRows;
  if (rows.length === 0) {
    const owners = await notionQuery(book.source, {
      page_size: 10,
      sorts: [{ timestamp: "created_time", direction: "ascending" }],
      filter: {
        and: [
          { property: book.relation, relation: { contains: id } },
          { property: "Select", select: { equals: "Owner" } },
        ],
      },
    }, fetchImpl, secret);
    if (!owners) return null;
    rows = owners;
  }
  const people: DepartPerson[] = rows.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as { created_time?: unknown; properties?: Record<string, unknown> };
    const props = row.properties ?? {};
    return [{
      name: titleText(props.Name),
      phone: phoneOf(props.Phone),
      role: selectName(props.Select),
      createdAt: typeof row.created_time === "string" ? row.created_time : "",
    }];
  });
  const visitRows = await notionQuery(visits[business], {
    page_size: 1,
    filter: { property: "Job", relation: { contains: id } },
    sorts: [{ property: "Visit #", direction: "descending" }],
  }, fetchImpl, secret);
  if (!visitRows) return null;
  const latestRow = visitRows[0] as { id?: unknown; properties?: Record<string, unknown> } | undefined;
  const latestProps = latestRow?.properties;
  const number = latestProps && typeof latestProps["Visit #"] === "object" ? (latestProps["Visit #"] as { number?: unknown }).number : null;
  const departed = latestProps && typeof latestProps["Departed At"] === "object" ? (latestProps["Departed At"] as { date?: { start?: unknown } }).date?.start : "";
  const left = latestProps && typeof latestProps["Left At"] === "object" ? (latestProps["Left At"] as { date?: { start?: unknown } }).date?.start : "";
  const photos = latestProps && typeof latestProps.Photos === "object" ? (latestProps.Photos as { url?: unknown }).url : "";
  const latest: DepartVisit | null = typeof number === "number" && typeof latestRow?.id === "string"
    ? { id: notionId(latestRow.id), number, departedAt: typeof departed === "string" ? departed : "", leftAt: typeof left === "string" ? left : "", photos: typeof photos === "string" ? photos : "" }
    : null;
  const { withoutMutedSmsContacts } = await import("@/lib/platform/contacts/mute-store");
  const livePeople = await withoutMutedSmsContacts(id, people).catch(() => people);
  return {
    title: titleText(properties.Job),
    address: rollupTitle(properties[addressName[business]]),
    status: selectName(properties.Status),
    people: livePeople,
    latest,
  };
}

async function ensure(query: Query): Promise<void> {
  const source = readFileSync(join(process.cwd(), "db/migrations/029_departures.sql"), "utf8");
  for (const statement of sqlStatements(source)) await query(statement);
}

export async function claimDeparture(query: Query, jobId: string, visit: number, departedAt: string, reopen = false): Promise<"claimed" | "held"> {
  const guard = reopen ? "TRUE /* reopen */" : "platform.departures.departed_at < now() - interval '2 minutes'";
  const rows = await query<{ job_id: string }>(
    `INSERT INTO platform.departures (job_id, visit_number, departed_at, notion_visit_id, result_text)
     VALUES ($1, $2, $3, '', '')
     ON CONFLICT (job_id) DO UPDATE
       SET visit_number = EXCLUDED.visit_number, departed_at = EXCLUDED.departed_at, notion_visit_id = '', result_text = ''
       WHERE ${guard}
     RETURNING job_id`,
    [jobId, visit, departedAt],
  );
  return rows[0]?.job_id ? "claimed" : "held";
}

export async function saveDeparture(query: Query, jobId: string, notionVisitId: string, result: DepartResult): Promise<void> {
  await query(`UPDATE platform.departures SET notion_visit_id = $2, result_text = $3 WHERE job_id = $1`, [jobId, notionVisitId, JSON.stringify(result)]);
}

export async function releaseDeparture(query: Query, jobId: string): Promise<void> {
  await query(`UPDATE platform.departures SET departed_at = '2000-01-01T00:00:00Z' WHERE job_id = $1 AND notion_visit_id = ''`, [jobId]);
}

export async function readDeparture(query: Query, jobId: string): Promise<DepartResult | null> {
  const rows = await query<{ result_text: string | null }>(`SELECT result_text FROM platform.departures WHERE job_id = $1`, [jobId]);
  const text = rows[0]?.result_text ?? "";
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as DepartResult;
    return parsed?.ok === true ? parsed : null;
  } catch {
    return null;
  }
}

export async function runNativeDepart(input: {
  business: Business;
  jobId: string;
  phones: readonly string[];
  env?: object;
  facts: DepartFacts;
  kind?: DepartKind | "";
  now?: Date;
  query: Query;
  writeVisit: (properties: Record<string, unknown>) => Promise<string | null>;
  patchJob: (properties: Record<string, unknown>) => Promise<boolean>;
  patchVisit?: (visitId: string, properties: Record<string, unknown>) => Promise<boolean>;
  ensurePhotoFolder?: () => Promise<string>;
}): Promise<JobsResult<DepartResult>> {
  if (!nativeDepartAllowed(input.phones, input.env)) return fail(403, "Native Depart is only for a TEST job, and only when it is switched on.");
  const now = input.now ?? new Date();
  const stamp = melbourneDepartStamp(now);
  const closed = Boolean(input.facts.latest?.leftAt?.trim());
  if (input.facts.latest?.departedAt && !closed) {
    return fail(409, alreadyDepartedMessage(input.facts.latest.departedAt));
  }
  const visit = (input.facts.latest?.number ?? 0) + 1;
  const kind = departKind(input.kind);
  if (departAsksKind(visit, input.facts.status) && !kind) {
    return { status: 409, body: { ok: false, error: "need_depart_kind", message: "Choose repair or inspect and quote." } };
  }
  const claim = await claimDeparture(input.query, notionId(input.jobId), visit, stamp, closed);
  if (claim === "held") {
    const stored = await readDeparture(input.query, notionId(input.jobId));
    return fail(409, alreadyDepartedMessage(stored?.departedAt ?? input.facts.latest?.departedAt ?? ""));
  }
  const nextStatus = departNextStatus(visit, input.facts.status, kind);
  const createdId = await input.writeVisit({
    Visit: { title: [{ type: "text", text: { content: visitTitle(input.facts.title, visit) } }] },
    Job: { relation: [{ id: notionId(input.jobId) }] },
    "Visit #": { number: visit },
    "Departed At": { date: { start: stamp } },
    ...(input.facts.latest?.photos ? { Photos: { url: input.facts.latest.photos } } : {}),
  });
  if (!createdId) {
    await releaseDeparture(input.query, notionId(input.jobId));
    return fail(502, "The visit could not be saved. Nothing was sent.");
  }
  if (visit === 1 && input.ensurePhotoFolder && input.patchVisit) {
    const folderUrl = await input.ensurePhotoFolder().catch(() => "");
    if (folderUrl) await input.patchVisit(createdId, { Photos: { url: folderUrl } });
  }
  const jobProperties: Record<string, unknown> = { "Departed At": { date: { start: stamp } } };
  if (nextStatus) jobProperties.Status = { select: { name: nextStatus } };
  const patched = await input.patchJob(jobProperties);
  if (!patched) {
    await releaseDeparture(input.query, notionId(input.jobId));
    return fail(502, "The job could not be updated. Nothing was sent.");
  }
  const body = departResult({
    business: input.business,
    title: input.facts.title,
    address: input.facts.address,
    status: input.facts.status,
    visit,
    departedAt: stamp,
    people: input.facts.people,
    kind,
  });
  await saveDeparture(input.query, notionId(input.jobId), createdId, body);
  return { status: 200, body };
}

/** Null means this press still belongs to Make. */
export async function nativeDepartResult(business: Business, jobId: string, kind: DepartKind | "" = "", fetchImpl?: FetchLike): Promise<JobsResult<DepartResult> | null> {
  if (!nativeDepartEnabled()) return null;
  const loaded = await loadJob(business, jobId, fetchImpl).catch(() => null);
  const phones = loaded && loaded.ok ? loaded.job.contacts.map((contact) => contact.phone) : [];
  if (!nativeDepartAllowed(phones)) return null;
  const facts = await loadDepartFacts(business, jobId, fetchImpl);
  if (!facts) return fail(404, "That job could not be read. Nothing was sent.");
  const opened = await openBillingQuery();
  if (!opened || opened.branch === productionBranchId || opened.branch !== testBranchId) {
    return fail(503, "Refusing to write this database. Nothing was sent.");
  }
  await ensure(opened.query);
  const secret = process.env.NOTION_TOKEN?.trim() ?? "";
  const call = fetchImpl ?? fetch;
  const departed = await runNativeDepart({
    business,
    jobId,
    phones,
    facts,
    kind,
    query: opened.query,
    writeVisit: async (properties) => {
      const response = await call("https://api.notion.com/v1/pages", {
        method: "POST",
        headers: headers(secret),
        body: JSON.stringify({ parent: { type: "data_source_id", data_source_id: visits[business] }, properties }),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) return null;
      const json = (await response.json().catch(() => null)) as { id?: unknown } | null;
      const visitId = typeof json?.id === "string" ? notionId(json.id) : null;
      if (visitId) {
        const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
        if (await neonOwnsJobId(jobId, opened.query)) {
          const number = properties["Visit #"] && typeof properties["Visit #"] === "object" ? (properties["Visit #"] as { number?: unknown }).number : 0;
          const departedAt = properties["Departed At"] && typeof properties["Departed At"] === "object"
            ? String((properties["Departed At"] as { date?: { start?: unknown } }).date?.start ?? "")
            : "";
          await opened.query(
            `INSERT INTO platform.job_visits (id, job_id, position, visit_date, visit_time, place, event_id)
             VALUES ($1, $2, $3, $4, '', '', '')
             ON CONFLICT (id) DO NOTHING`,
            [visitId, jobId, typeof number === "number" ? number : 0, departedAt.slice(0, 10)],
          ).catch(() => undefined);
          await opened.query(
            `UPDATE platform.departures SET notion_visit_id = $2 WHERE replace(job_id, '-', '') = replace($1, '-', '')`,
            [jobId, visitId],
          ).catch(() => undefined);
          const { writeOwnedVisitPatch } = await import("@/lib/platform/cutover/owned-visit");
          await writeOwnedVisitPatch({
            jobId,
            visitId,
            properties,
            query: opened.query,
            notionPatch: async () => true,
          });
        }
      }
      return visitId;
    },
    patchJob: async (properties) => {
      const { writeOwnedJobPatch } = await import("@/lib/platform/cutover/owned");
      return writeOwnedJobPatch({
        jobId,
        properties,
        query: opened.query,
        notionPatch: async () => {
          const response = await call(`https://api.notion.com/v1/pages/${notionId(jobId)}`, {
            method: "PATCH",
            headers: headers(secret),
            body: JSON.stringify({ properties }),
            cache: "no-store",
            signal: AbortSignal.timeout(20_000),
          });
          return response.ok;
        },
      });
    },
    patchVisit: async (visitId, properties) => {
      const { writeOwnedVisitPatch } = await import("@/lib/platform/cutover/owned-visit");
      return writeOwnedVisitPatch({
        jobId,
        visitId,
        properties,
        query: opened.query,
        notionPatch: async () => {
          const response = await call(`https://api.notion.com/v1/pages/${visitId}`, {
            method: "PATCH",
            headers: headers(secret),
            body: JSON.stringify({ properties }),
            cache: "no-store",
            signal: AbortSignal.timeout(20_000),
          });
          return response.ok;
        },
      });
    },
    ensurePhotoFolder: async () => {
      const token = await driveFullAccessToken(call).catch(() => null);
      if (!token) return "";
      const folder = await ensureLeavePhotoFolder({ token, business, jobId, title: facts.title, fetchImpl: call });
      return folder.folderUrl;
    },
  });
  if (!departed.body.ok || !loaded?.ok || !loaded.job.vacant) return departed;
  const { fillSmsTemplate } = await import("@/lib/sms-templates");
  const sms = fillSmsTemplate(
    "Hi [PM Name], when's a good time to pick up the keys for [Address]? Thanks, Pat – [Brand]",
    { name: "", pmName: loaded.job.customer, brand: departed.body.brand, agency: "", address: loaded.job.address, day: "", time: "", mins: "", reason: "", issue: "" },
  );
  const phone = loaded.job.pmPhone.trim();
  return {
    status: departed.status,
    body: {
      ...departed.body,
      contacts: phone ? [{ name: loaded.job.customer, phone, sms }] : [],
      sms,
      tenant: loaded.job.customer,
    },
  };
}

/**
 * Find or create the Make job-photo folder and set the visit Photos link.
 * An existing folder is left where it is. A missing visit row is created first.
 */
export async function ensureVisitPhotoFolder(input: {
  business: Business;
  jobId: string;
  title: string;
  visitId?: string;
  existingFolderUrl?: string;
  fetchImpl?: FetchLike;
}): Promise<{ visitId: string; folderUrl: string }> {
  const call = input.fetchImpl ?? fetch;
  const secret = process.env.NOTION_TOKEN?.trim() ?? "";
  const job = notionId(input.jobId);
  let visitId = input.visitId?.trim() ?? "";
  let folderUrl = input.existingFolderUrl?.trim() ?? "";
  if (secret && job && !visitId) {
    const rows = await notionQuery(visits[input.business], {
      page_size: 1,
      sorts: [{ property: "Visit #", direction: "descending" }],
      filter: { and: [{ property: "Job", relation: { contains: job } }, { property: "Left At", date: { is_empty: true } }] },
    }, call, secret);
    const row = rows?.[0] as { id?: unknown; properties?: Record<string, unknown> } | undefined;
    if (typeof row?.id === "string") {
      visitId = notionId(row.id);
      const url = row.properties && typeof row.properties.Photos === "object" ? (row.properties.Photos as { url?: unknown }).url : "";
      if (!folderUrl && typeof url === "string") folderUrl = url;
    }
  }
  if (secret && job && !visitId) {
    const response = await call("https://api.notion.com/v1/pages", {
      method: "POST",
      headers: headers(secret),
      body: JSON.stringify({
        parent: { type: "data_source_id", data_source_id: visits[input.business] },
        properties: {
          Visit: { title: [{ type: "text", text: { content: `${input.title} – Visit 1`.slice(0, 200) } }] },
          Job: { relation: [{ id: job }] },
          "Visit #": { number: 1 },
        },
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (response.ok) {
      const json = (await response.json().catch(() => null)) as { id?: unknown } | null;
      if (typeof json?.id === "string") visitId = notionId(json.id);
    }
  }
  if (!folderUrl) {
    const token = await driveFullAccessToken(call).catch(() => null);
    if (token) {
      const folder = await ensureLeavePhotoFolder({ token, business: input.business, jobId: input.jobId, title: input.title, fetchImpl: call });
      folderUrl = folder.folderUrl;
    }
  }
  if (visitId && folderUrl && !input.existingFolderUrl?.trim()) {
    const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
    if (await neonOwnsJobId(input.jobId)) {
      const opened = await openBillingQuery().catch(() => null);
      if (opened) {
        const { writeOwnedVisitPatch } = await import("@/lib/platform/cutover/owned-visit");
        await writeOwnedVisitPatch({
          jobId: input.jobId,
          visitId,
          properties: { Photos: { url: folderUrl } },
          query: opened.query,
          notionPatch: async () => true,
        });
      }
    } else if (secret) {
      await call(`https://api.notion.com/v1/pages/${visitId}`, {
        method: "PATCH",
        headers: headers(secret),
        body: JSON.stringify({ properties: { Photos: { url: folderUrl } } }),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      }).catch(() => undefined);
    }
  }
  return { visitId, folderUrl };
}
