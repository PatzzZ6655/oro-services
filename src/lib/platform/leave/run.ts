import { readFileSync } from "node:fs";
import { join } from "node:path";

import { loadJob } from "@/lib/jobs-app/job-record";
import { thankYouVoucherSentence } from "@/lib/jobs-app/sms";
import type { Business, Contact, JobsResult, LeaveResult } from "@/lib/jobs-app/types";
import { cleanJobId } from "@/lib/jobs-app/webhooks";
import { notionId } from "@/lib/platform/fields";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { completionStatusLine } from "@/lib/platform/completion/plan";
import { leavePhotoNote, nativeLeavePhotosAllowed, saveLeavePhotos, type LeavePhotoFile } from "@/lib/platform/drive/leave-photos";
import { ensureVisitPhotoFolder } from "@/lib/platform/depart/run";
import { driveFullAccessToken } from "@/lib/platform/drive/token";
import { LEAVE_MAX_PHOTOS } from "@/lib/jobs-app/photos";
import { jobHasVoucher, recordIssuedVoucher } from "@/lib/platform/vouchers/run";
import { isBusiness } from "@/lib/jobs-app/types";
import {
  jobCompleteOutcome,
  leaveJobStatus,
  leaveBrand,
  leaveIssueComment,
  leaveOneLine,
  leaveReviewLink,
  leaveIsTest,
  leaveSms,
  leaveSummary,
  shouldIssueLeaveVoucher,
  leaveVoucherCode,
  leaveVoucherExpiryText,
  melbourneLeaveDate,
  melbourneLeaveStamp,
  nativeLeaveAllowed,
  nativeLeaveEnabled,
  returnVisitOutcome,
} from "@/lib/platform/leave/plan";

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

type FetchLike = typeof fetch;

export type LeaveFacts = {
  title: string;
  address: string;
  vacant?: boolean;
  replyTo?: string;
  people: { name: string; phone: string; email?: string; role: string }[];
  openVisit: { id: string; number: number; photos: string } | null;
  rework?: boolean;
  hasVoucher?: boolean;
  status?: string;
};

async function readLeavePhotos(form: FormData): Promise<LeavePhotoFile[]> {
  const files = form.getAll("photos").filter((item): item is File => item instanceof File && item.size > 0 && item.type.startsWith("image/"));
  const chosen = files.slice(0, LEAVE_MAX_PHOTOS);
  const photos: LeavePhotoFile[] = [];
  for (const file of chosen) {
    photos.push({ name: file.name || "photo.jpg", mime: file.type || "image/jpeg", bytes: new Uint8Array(await file.arrayBuffer()) });
  }
  return photos;
}

function fail(status: number, error: string, message: string): JobsResult<LeaveResult> {
  return { status, body: { ok: false, error, message } };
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

function urlOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const url = (value as { url?: unknown }).url;
  return typeof url === "string" && url.startsWith("https://") ? url : "";
}

function headers(secret: string): Record<string, string> {
  return { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": notionVersion };
}

function rich(content: string): { rich_text: { type: "text"; text: { content: string } }[] } {
  return content ? { rich_text: [{ type: "text", text: { content: content.slice(0, 1900) } }] } : { rich_text: [] };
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

export async function loadLeaveFacts(business: Business, jobId: string, fetchImpl: FetchLike = fetch): Promise<LeaveFacts | null> {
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
    const open = visit && !(leave && leave.visitId.replace(/-/g, "") === visit.id.replace(/-/g, "") && leave.leftAt);
    return {
      title: job.title,
      address: job.address,
      vacant: job.vacant,
      replyTo: job.emailMsgId ?? "",
      status: job.status,
      people: (job.contacts.some((contact) => contact.role === "tenant")
        ? job.contacts.filter((contact) => contact.role === "tenant")
        : job.contacts.filter((contact) => contact.role === "owner"))
        .map((contact) => ({ name: contact.name, phone: contact.phone, email: contact.email, role: contact.role === "owner" ? "Owner" : "Tenant" })),
      openVisit: open && visit ? { id: visit.id, number: visit.position ?? 0, photos: leave?.photos ?? "" } : null,
    };
  }
  const secret = process.env.NOTION_TOKEN?.trim() ?? "";
  const id = notionId(jobId);
  if (!secret || !id) return null;
  const page = await fetchImpl(`https://api.notion.com/v1/pages/${id}`, { method: "GET", headers: headers(secret), cache: "no-store", signal: AbortSignal.timeout(20_000) });
  if (!page.ok) return null;
  const job = (await page.json().catch(() => null)) as { properties?: Record<string, unknown> } | null;
  if (!job?.properties) return null;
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
      filter: { and: [{ property: book.relation, relation: { contains: id } }, { property: "Select", select: { equals: "Owner" } }] },
    }, fetchImpl, secret);
    if (!owners) return null;
    rows = owners;
  }
  const visitRows = await notionQuery(visits[business], {
    page_size: 1,
    sorts: [{ property: "Visit #", direction: "descending" }],
    filter: { and: [{ property: "Job", relation: { contains: id } }, { property: "Left At", date: { is_empty: true } }] },
  }, fetchImpl, secret);
  if (!visitRows) return null;
  const visit = visitRows[0] as { id?: unknown; properties?: Record<string, unknown> } | undefined;
  const number = visit?.properties && typeof visit.properties["Visit #"] === "object" ? (visit.properties["Visit #"] as { number?: unknown }).number : null;
  const message = job.properties["Email Msg ID"];
  const replyTo = message && typeof message === "object" && Array.isArray((message as { rich_text?: { plain_text?: string }[] }).rich_text)
    ? (message as { rich_text: { plain_text?: string }[] }).rich_text.map((part) => part.plain_text ?? "").join("").trim()
    : "";
  return {
    title: titleText(job.properties.Job),
    address: rollupTitle(job.properties[addressName[business]]),
    vacant: Boolean(job.properties["Vacant Collect Keys"] && typeof job.properties["Vacant Collect Keys"] === "object" && (job.properties["Vacant Collect Keys"] as { checkbox?: unknown }).checkbox === true),
    replyTo,
    status: selectName(job.properties.Status),
    rework: Boolean(job.properties.Rework && typeof job.properties.Rework === "object" && (job.properties.Rework as { checkbox?: unknown }).checkbox === true),
    people: rows.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const props = (item as { properties?: Record<string, unknown> }).properties ?? {};
      const email = props.Email && typeof props.Email === "object" && typeof (props.Email as { email?: unknown }).email === "string"
        ? (props.Email as { email: string }).email
        : "";
      return [{ name: titleText(props.Name), phone: phoneOf(props.Phone), email, role: selectName(props.Select) }];
    }),
    openVisit: typeof number === "number" && typeof visit?.id === "string"
      ? { id: notionId(visit.id), number, photos: urlOf(visit.properties?.Photos) }
      : null,
  };
}

async function ensure(query: Query): Promise<void> {
  for (const file of ["030_leaves.sql", "035_leave_photo_links.sql"]) {
    const source = readFileSync(join(process.cwd(), "db/migrations", file), "utf8");
    for (const statement of sqlStatements(source)) await query(statement);
  }
}

export async function runNativeLeave(input: {
  business: Business;
  jobId: string;
  phones: readonly string[];
  env?: object;
  outcome: "complete" | "return";
  includeReview?: boolean;
  includeVoucher?: boolean;
  notes: string;
  checklist: string;
  issues: string;
  facts: LeaveFacts;
  now?: Date;
  query: Query;
  patchVisit: (visitId: string, properties: Record<string, unknown>) => Promise<boolean>;
  patchJob: (properties: Record<string, unknown>) => Promise<boolean>;
  comment: (text: string) => Promise<boolean>;
  queueCompletion?: () => Promise<boolean | { status: string; to: string } | null>;
  photos?: readonly LeavePhotoFile[];
  savePhotos?: (input: {
    visit: number;
    existingFolderUrl: string;
    files: readonly LeavePhotoFile[];
    now: Date;
  }) => Promise<{ folderUrl: string; links: string[] } | null>;
}): Promise<JobsResult<LeaveResult>> {
  if (!nativeLeaveAllowed(input.phones, input.env)) return fail(403, "not_test", "Native Leave is only for a TEST job, and only when it is switched on.");
  const visit = input.facts.openVisit;
  if (!visit) return fail(409, "no_open_visit", "No open visit for this job. Tap Depart first.");
  const now = input.now ?? new Date();
  const stamp = melbourneLeaveStamp(now);
  const claimed = await input.query<{ visit_id: string }>(
    `INSERT INTO platform.leaves (visit_id, job_id, outcome, left_at) VALUES ($1, $2, $3, $4) ON CONFLICT (visit_id) DO NOTHING RETURNING visit_id`,
    [visit.id, notionId(input.jobId), input.outcome, stamp],
  );
  if (!claimed[0]?.visit_id) {
    const stored = await input.query<{ result_text: string | null }>(`SELECT result_text FROM platform.leaves WHERE visit_id = $1`, [visit.id]);
    const text = stored[0]?.result_text ?? "";
    if (text) {
      try {
        const parsed = JSON.parse(text) as LeaveResult;
        if (parsed?.ok === true) return { status: 200, body: parsed };
      } catch {
        return fail(409, "no_open_visit", "No open visit for this job. Tap Depart first.");
      }
    }
    return fail(409, "no_open_visit", "Leave was just pressed. Nothing else was written.");
  }
  const notes = leaveOneLine(input.notes, 1900);
  const checklist = leaveOneLine(input.checklist, 1900);
  const issues = leaveOneLine(input.issues, 1900);
  const outcomeName = input.outcome === "complete" ? jobCompleteOutcome : returnVisitOutcome;
  const patchedVisit = await input.patchVisit(visit.id, {
    "Left At": { date: { start: stamp } },
    Notes: rich(notes),
    Checklist: rich(checklist),
    "Issues Found": rich(issues),
    Outcome: { select: { name: outcomeName } },
  });
  if (!patchedVisit) return fail(502, "upstream", "The visit could not be saved. Nothing was sent.");
  if (input.outcome === "complete") {
    const status = leaveJobStatus(input.facts.status ?? "", "complete");
    const properties: Record<string, unknown> = { "Completed At": { date: { start: stamp } } };
    if (status) properties.Status = { select: { name: status } };
    const patchedJob = await input.patchJob(properties);
    if (!patchedJob) return fail(502, "upstream", "The job could not be updated. Nothing was sent.");
  }
  if (issues) {
    const noted = await input.comment(leaveIssueComment(visit.number, melbourneLeaveDate(now), issues));
    if (!noted) return fail(502, "upstream", "The issues note could not be saved. Nothing was sent.");
  }
  const brand = leaveBrand(input.business);
  const person = input.facts.people[0];
  const reviewOn = input.outcome === "complete" && input.includeReview === true;
  const voucherOn = shouldIssueLeaveVoucher({
    outcome: input.outcome,
    includeVoucher: input.includeVoucher === true,
    rework: input.facts.rework === true,
    hasVoucher: input.facts.hasVoucher === true,
  });
  const reviewLink = reviewOn ? leaveReviewLink({ business: input.business, jobId: input.jobId, address: input.facts.address }, input.env) : "";
  const voucherCode = voucherOn ? leaveVoucherCode(input.business, input.jobId) : "";
  const voucherExpiry = voucherCode ? leaveVoucherExpiryText(now) : "";
  const voucher = voucherCode ? thankYouVoucherSentence(voucherCode, voucherExpiry) : "";
  if (voucherCode) {
    const realJob = !leaveIsTest(input.phones);
    await recordIssuedVoucher({
      code: voucherCode,
      jobId: input.jobId,
      business: input.business,
      phones: input.phones,
      address: input.facts.address,
      now,
      env: input.env,
      recordCopy: realJob,
      names: input.facts.people.map((person) => person.name).filter(Boolean).join(", "),
    }).catch(() => undefined);
  }
  let folderUrl = visit.photos;
  const photoFiles = input.photos ?? [];
  if (nativeLeavePhotosAllowed(input.env ?? process.env, input.phones) && photoFiles.length > 0 && input.savePhotos) {
    const saved = await input.savePhotos({ visit: visit.number, existingFolderUrl: visit.photos, files: photoFiles, now }).catch(() => null);
    if (saved && saved.links.length > 0) {
      folderUrl = saved.folderUrl || folderUrl;
      await input.query(`UPDATE platform.leaves SET photo_links = $2 WHERE visit_id = $1`, [visit.id, saved.links.join("\n")]).catch(() => undefined);
      await input.comment(leavePhotoNote(visit.number, saved.links)).catch(() => false);
      if (!visit.photos && saved.folderUrl) {
        await input.patchVisit(visit.id, { Photos: { url: saved.folderUrl } });
      }
    }
  }
  const sms = leaveSms({ name: person?.name ?? "", brand, address: input.facts.address, outcome: input.outcome, reviewLink, voucher });
  const contactsOut: Contact[] = person?.phone
    ? [{ name: person.name, phone: person.phone, sms }]
    : [];
  const body: LeaveResult = {
    ok: true,
    business: input.business,
    brand,
    outcome: input.outcome,
    visit: String(visit.number),
    jobTitle: input.facts.title,
    address: input.facts.address,
    tenant: person?.name ?? "",
    contacts: contactsOut,
    sms,
    driveLink: folderUrl,
    checklist,
    issues,
    summary: leaveSummary({ visit: visit.number, outcome: input.outcome, checklist, issues }),
    reviewLinkConfigured: input.outcome === "complete" && reviewLink.length > 0,
    pmEmailedTo: "",
    completionLine: "",
    voucherCode,
    voucherExpiry,
    leftAt: stamp,
    vacant: input.facts.vacant,
    replyTo: input.facts.replyTo,
    testLeave: leaveIsTest(input.phones),
  };
  // Completion is a separate confirm step after Leave. Recording the visit does not send it.
  void input.queueCompletion;
  await input.query(`UPDATE platform.leaves SET result_text = $2 WHERE visit_id = $1`, [visit.id, JSON.stringify(body)]);
  return { status: 200, body };
}

/** Null means this press still belongs to the existing path. */
export async function nativeLeaveResult(form: FormData, fetchImpl?: FetchLike): Promise<JobsResult<LeaveResult> | null> {
  if (!nativeLeaveEnabled()) return null;
  const business = form.get("business");
  const jobId = cleanJobId(form.get("jobId"));
  const outcome = form.get("outcome");
  if (!isBusiness(business) || !jobId || (outcome !== "return" && outcome !== "complete")) return null;
  const loaded = await loadJob(business, jobId, fetchImpl).catch(() => null);
  const phones = loaded && loaded.ok ? loaded.job.contacts.map((contact) => contact.phone) : [];
  if (!nativeLeaveAllowed(phones)) return null;
  const facts = await loadLeaveFacts(business, jobId, fetchImpl);
  if (!facts) return fail(404, "jobNotFound", "That job could not be read. Nothing was sent.");
  const opened = await openBillingQuery();
  if (!opened || opened.branch === productionBranchId || opened.branch !== testBranchId) {
    return fail(503, "upstream", "Refusing to write this database. Nothing was sent.");
  }
  await ensure(opened.query);
  const secret = process.env.NOTION_TOKEN?.trim() ?? "";
  const call = fetchImpl ?? fetch;
  const text = (key: string, max: number) => {
    const value = form.get(key);
    return typeof value === "string" ? value.slice(0, max) : "";
  };
  const photos = nativeLeavePhotosAllowed(process.env, phones) ? await readLeavePhotos(form) : [];
  const linked = facts
    ? await ensureVisitPhotoFolder({
      business,
      jobId,
      title: facts.title,
      visitId: facts.openVisit?.id ?? "",
      existingFolderUrl: facts.openVisit?.photos ?? "",
      fetchImpl: call,
    }).catch(() => ({ visitId: "", folderUrl: "" }))
    : { visitId: "", folderUrl: "" };
  const readyFacts = facts && !facts.openVisit && linked.visitId
    ? { ...facts, openVisit: { id: linked.visitId, number: 1, photos: linked.folderUrl } }
    : facts && facts.openVisit && !facts.openVisit.photos && linked.folderUrl
      ? { ...facts, openVisit: { ...facts.openVisit, photos: linked.folderUrl } }
      : facts;
  return runNativeLeave({
    business,
    jobId,
    phones,
    outcome,
    includeReview: outcome === "complete" && form.get("includeReview") === "1",
    includeVoucher: outcome === "complete" && form.get("includeVoucher") === "1",
    notes: text("notes", 4000),
    checklist: text("checklist", 4000),
    issues: text("issues", 4000),
    photos,
    savePhotos: photos.length === 0 ? undefined : async (details) => {
      const token = await driveFullAccessToken(call).catch(() => null);
      if (!token || !facts) return null;
      const saved = await saveLeavePhotos({
        token,
        business,
        jobId,
        title: facts.title,
        visit: details.visit,
        existingFolderUrl: details.existingFolderUrl,
        files: details.files,
        now: details.now,
        fetchImpl: call,
      });
      return saved.links.length > 0 ? { folderUrl: saved.folderUrl, links: saved.links } : null;
    },
    facts: { ...readyFacts, hasVoucher: facts.hasVoucher === true || await jobHasVoucher(business, jobId, call) },
    query: opened.query,
    queueCompletion: undefined,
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
    comment: async (body) => {
      const { writeOwnedJobComment } = await import("@/lib/platform/cutover/owned-visit");
      return writeOwnedJobComment({
        jobId,
        text: body,
        query: opened.query,
        notionComment: async () => {
          const response = await call("https://api.notion.com/v1/comments", {
            method: "POST",
            headers: headers(secret),
            body: JSON.stringify({ parent: { page_id: notionId(jobId) }, rich_text: [{ type: "text", text: { content: body.slice(0, 1900) } }] }),
            cache: "no-store",
            signal: AbortSignal.timeout(20_000),
          });
          return response.ok;
        },
      });
    },
  });
}
