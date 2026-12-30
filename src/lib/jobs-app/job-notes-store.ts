import { SMS_GEMINI_MODEL, geminiSmsUrl } from "@/lib/sms-reply";
import { cleanJobId } from "@/lib/jobs-app/webhooks";
import { isBusiness, type Business } from "@/lib/jobs-app/types";
import { listAllNotionJobs, type SmsOpenJob } from "@/lib/sms-reply-jobs";
import {
  deletedNoteItems,
  fallbackNote,
  noteFromGeminiText,
  noteNotionProperties,
  noteTitle,
  type ParsedNote,
  type StoredNote,
} from "@/lib/jobs-app/job-notes";
import type { NoteReminder } from "@/lib/jobs-app/note-reminders";
import type { NoteJob } from "@/lib/jobs-app/note-groups";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { testBranchId } from "@/lib/platform/automations/types";
import { decodeNativeNote, findNativeNote, listNativeNotes, patchNativeNote, saveNativeNote } from "@/lib/jobs-app/native-note-store";

function nativeNotesOn() {
  return neonOnlyOn() && process.env.PLATFORM_NATIVE_JOB_NOTES_ENABLED === "1";
}

async function nativeNoteQuery() {
  const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
  const opened = await openBillingQuery();
  if (!opened || opened.branch !== testBranchId) throw new Error("Wrong note database target.");
  return opened.query;
}


const notionVersion = "2025-09-03";
const tenantSources: Record<Business, { dataSource: string; relation: string }> = {
  emoro: { dataSource: "8df4fd74-0cdb-426e-8c42-d45038551b7d", relation: "Jobs" },
  emporo: { dataSource: "60491037-f9ca-82cd-b1ef-072c1552caee", relation: "Jobs (Plumbing)" },
};

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function noteReadSecret(): string {
  return process.env.JOB_NOTES_READ_SECRET?.trim() ?? "";
}

export function noteShortcutSecret(): string {
  return process.env.JOB_NOTES_SHORTCUT_TOKEN?.trim() ?? "";
}

export function noteDataSource(): string {
  return process.env.NOTION_JOB_NOTES_DATA_SOURCE?.trim() ?? "";
}

export function bearerToken(header: string | null): string {
  const match = /^Bearer\s+(\S+)$/.exec(header ?? "");
  return match?.[1] ?? "";
}

export function noteSecretOk(provided: string, expected: string): boolean {
  if (!expected || expected.length < 16 || provided.length !== expected.length) return false;
  let mismatch = 0;
  for (let index = 0; index < expected.length; index += 1) mismatch |= provided.charCodeAt(index) ^ expected.charCodeAt(index);
  return mismatch === 0;
}

function plainTitle(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const title = (value as { title?: unknown }).title;
  if (!Array.isArray(title)) return "";
  return title
    .map((part) => (part && typeof part === "object" && typeof (part as { plain_text?: unknown }).plain_text === "string" ? (part as { plain_text: string }).plain_text : ""))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function relationIds(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const relation = (value as { relation?: unknown }).relation;
  if (!Array.isArray(relation)) return [];
  return relation
    .map((item) => (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string" ? cleanJobId((item as { id: string }).id) : null))
    .filter((id): id is string => Boolean(id));
}

/** First tenant name on each job. Owners fill in only when the job has no tenant. */
export function tenantNamesFromNotion(payload: unknown, business: Business): Map<string, string> {
  const tenants = new Map<string, string>();
  const owners = new Map<string, string>();
  if (!payload || typeof payload !== "object") return tenants;
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return tenants;
  const relation = tenantSources[business].relation;
  for (const item of results) {
    if (!item || typeof item !== "object") continue;
    const properties = (item as { properties?: unknown }).properties;
    if (!properties || typeof properties !== "object") continue;
    const row = properties as Record<string, unknown>;
    const select = row.Select && typeof row.Select === "object" ? (row.Select as { select?: { name?: unknown } }).select?.name : "";
    const role = typeof select === "string" ? select.toLowerCase() : "";
    if (role === "neighbour" || role === "other") continue;
    const name = plainTitle(row.Name);
    if (!name) continue;
    const target = role === "owner" ? owners : tenants;
    for (const jobId of relationIds(row[relation])) {
      if (!target.has(jobId)) target.set(jobId, name.slice(0, 80));
    }
  }
  for (const [jobId, name] of owners) {
    if (!tenants.has(jobId)) tenants.set(jobId, name);
  }
  return tenants;
}

function toNoteJob(job: SmsOpenJob, tenant: string): NoteJob {
  return {
    business: job.business,
    jobId: job.jobId,
    title: job.title,
    address: job.address,
    status: job.status,
    scheduled: job.scheduled,
    tenant,
    tenantPhone: job.tenantPhone ?? "",
    tenantEmail: job.tenantEmail ?? "",
    tenantCount: job.tenantCount,
    customer: job.customer ?? "",
    emergency: job.emergency === true,
    contactParty: job.contactParty || "tenant",
    vacant: job.vacant === true,
    createdAt: job.createdAt,
    introEmailStatus: job.introEmailStatus,
    introEmailAt: job.introEmailAt,
    emailThreadId: job.emailThreadId,
    emailMsgId: job.emailMsgId,
    departedAt: job.departedAt,
    completedAt: job.completedAt,
    completionEmailed: job.completionEmailed,
    native: job.native === true,
    notionPageId: job.notionPageId ?? "",
  };
}

export async function listNoteJobs(fetchImpl?: FetchLike): Promise<{ status: number; jobs: NoteJob[]; message: string }> {
  const listed = await listAllNotionJobs(fetchImpl);
  if (!listed.body.ok) return { status: listed.status, jobs: [], message: listed.body.message };
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  const names = new Map<string, string>();
  const { neonOwnsJob } = await import("@/lib/platform/cutover/source");
  const { neonPrimaryOn } = await import("@/lib/platform/cutover/flags");
  const ownsNoteJob = (job: SmsOpenJob) => neonOnlyOn() || (neonPrimaryOn() && (job.native === true || neonOwnsJob(job.createdAt || "")));
  const needsNotionTenants = listed.body.jobs.some((job) => !ownsNoteJob(job));
  if (token && needsNotionTenants) {
    const call = fetchImpl ?? globalThis.fetch;
    await Promise.all(
      (["emoro", "emporo"] as const).map(async (business) => {
        try {
          const response = await call(`https://api.notion.com/v1/data_sources/${tenantSources[business].dataSource}/query`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              "notion-version": notionVersion,
            },
            body: JSON.stringify({
              page_size: 100,
              filter: {
                or: [
                  { property: "Select", select: { is_empty: true } },
                  { property: "Select", select: { equals: "Tenant" } },
                  { property: "Select", select: { equals: "Owner" } },
                ],
              },
            }),
            cache: "no-store",
            signal: AbortSignal.timeout(20_000),
          });
          if (!response.ok) return;
          const found = tenantNamesFromNotion(await response.json().catch(() => null), business);
          for (const [jobId, name] of found) names.set(`${business}:${jobId}`, name);
        } catch {
          // The address list still works when tenant names cannot be read.
        }
      }),
    );
  }
  const jobs = listed.body.jobs
    .map((job) => {
      const owned = ownsNoteJob(job);
      const tenant = owned ? (job.tenant || "") : (job.tenant || names.get(`${job.business}:${job.jobId}`) || "");
      return toNoteJob(job, tenant);
    });
  return { status: 200, jobs, message: "" };
}

const systemPrompt = [
  "You turn one spoken site note into JSON.",
  "The speaker mixes Chinese and English. Keep material names, tool names, and notes in the words he used. Do not translate them.",
  "Do not invent items, costs, or stores. A cost is Australian dollars only when he stated one.",
  "Leave dates as he said them.",
  'Return JSON only: {"materials":[{"item":"","qty":"","cost_aud":null,"store":""}],"tools_to_bring":[],"notes":[],"todos":[{"text":"","due":""}]}',
  "Do not write a message to a customer.",
].join(" ");

export async function parseSpokenNote(text: string, fetchImpl: typeof fetch = fetch, now = new Date()): Promise<ParsedNote> {
  const spoken = text.replace(/\s+/g, " ").trim().slice(0, 2000);
  if (!spoken) return fallbackNote("");
  const key = process.env.GEMINI_SMS_API_KEY?.trim() ?? "";
  if (!key) return fallbackNote(spoken);
  try {
    const response = await fetchImpl(geminiSmsUrl(SMS_GEMINI_MODEL), {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: spoken }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 800 },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return fallbackNote(spoken);
    const payload = (await response.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }> };
    const parts = payload.candidates?.[0]?.content?.parts ?? [];
    const raw = parts.filter((part) => part.thought !== true && part.text).map((part) => part.text).join("");
    const parsed = noteFromGeminiText(raw, now);
    if (parsed.materials.length + parsed.tools.length + parsed.notes.length + parsed.todos.length === 0) return fallbackNote(spoken);
    return parsed;
  } catch {
    return fallbackNote(spoken);
  }
}

export async function saveJobNote(
  note: StoredNote,
  fetchImpl: typeof fetch = fetch,
  now = new Date(),
): Promise<{ ok: true; pageId: string } | { ok: false; status: number; message: string }> {
  if (nativeNotesOn()) {
    try {
      const query = await nativeNoteQuery();
      if (note.jobId) {
        const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
        if (!(await neonOwnsJobId(note.jobId, query))) return { ok: false, status: 409, message: "That job is not ready for notes." };
      }
      const pageId = await saveNativeNote(query, note, now);
      clearJobNoteListCache();
      return { ok: true, pageId };
    } catch {
      return { ok: false, status: 503, message: "The note could not be saved." };
    }
  }
  const source = noteDataSource();
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (note.jobId && !cleanJobId(note.jobId)) return { ok: false, status: 400, message: "That job was not recognised." };
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (note.jobId && await neonOwnsJobId(note.jobId)) {
    const saved = await saveOwnedNote(note, now);
    if (saved) return saved;
  }
  if (!source || !token) return { ok: false, status: 503, message: "Job Notes isn't set up yet." };
  try {
    const response = await fetchImpl("https://api.notion.com/v1/pages", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "notion-version": notionVersion,
      },
      body: JSON.stringify({
        parent: { type: "data_source_id", data_source_id: source },
        properties: noteNotionProperties({ ...note, title: note.title || noteTitle(note.text) }, now),
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return { ok: false, status: 502, message: "The note could not be saved." };
    const json = (await response.json().catch(() => null)) as { id?: unknown } | null;
    const pageId = cleanJobId(typeof json?.id === "string" ? json.id : "") ?? "";
    return { ok: true, pageId };
  } catch {
    return { ok: false, status: 502, message: "The note could not be saved." };
  }
}

function rich(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const parts = (value as { rich_text?: unknown }).rich_text;
  if (!Array.isArray(parts)) return "";
  return parts
    .map((part) => (part && typeof part === "object" && typeof (part as { plain_text?: unknown }).plain_text === "string" ? (part as { plain_text: string }).plain_text : ""))
    .join("");
}

export type ReadNote = {
  id: string;
  title: string;
  jobId: string;
  type: "job" | "chore" | "opportunity";
  items: ParsedNote & {
    draft?: boolean;
    text?: string;
    deleted?: boolean;
    kind?: string;
    observed?: string;
    suggested?: string;
    remindOn?: string;
    remindedOn?: string;
    done?: boolean;
    remindToken?: string;
    address?: string;
    business?: string;
    reminders?: NoteReminder[];
  };
  cost: number;
  created: string;
  savedAt: string;
  needsReview: boolean;
  open: boolean;
};

export function notesFromNotion(payload: unknown): ReadNote[] {
  if (!payload || typeof payload !== "object") return [];
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  const notes: ReadNote[] = [];
  for (const item of results) {
    if (!item || typeof item !== "object") continue;
    const page = item as { id?: unknown; created_time?: unknown; properties?: unknown };
    const id = cleanJobId(typeof page.id === "string" ? page.id : "");
    if (!id || !page.properties || typeof page.properties !== "object") continue;
    const row = page.properties as Record<string, unknown>;
    const typeName = row.Type && typeof row.Type === "object" ? (row.Type as { select?: { name?: unknown } }).select?.name : "";
    let items: ReadNote["items"] = { materials: [], tools: [], notes: [], todos: [] };
    try {
      const parsed = JSON.parse(rich(row.Items)) as ParsedNote & { draft?: boolean; text?: string; deleted?: boolean; kind?: string };
      items = { ...fallbackNote(""), ...parsed };
    } catch {
      items = fallbackNote(rich(row.Items));
    }
    const cost = row.Cost && typeof row.Cost === "object" && typeof (row.Cost as { number?: unknown }).number === "number" ? (row.Cost as { number: number }).number : 0;
    const created = row.Created && typeof row.Created === "object" ? (row.Created as { date?: { start?: unknown } }).date?.start : "";
    notes.push({
      id,
      title: plainTitle(row.Name).slice(0, 80),
      jobId: rich(row.Job).replace(/-/g, "").slice(0, 32),
      type: typeName === "Chore" ? "chore" : typeName === "Opportunity" || items.kind === "opportunity" ? "opportunity" : "job",
      items,
      cost,
      created: typeof created === "string" ? created.slice(0, 25) : "",
      savedAt: typeof page.created_time === "string" ? page.created_time.slice(0, 30) : "",
      needsReview: Boolean(row.Review && typeof row.Review === "object" && (row.Review as { checkbox?: unknown }).checkbox),
      open: Boolean(row.Open && typeof row.Open === "object" && (row.Open as { checkbox?: unknown }).checkbox),
    });
  }
  return notes;
}

async function queueOwnedNoteBackup(query: import("@/lib/jobs/queries").Query, localId: string, content: string): Promise<void> {
  const rows = await query<{ before_text: string }>(
    `SELECT before_text FROM platform.job_edits WHERE action = 'job-note' AND id = $1`,
    [localId],
  ).catch(() => []);
  const notionId = rows[0]?.before_text?.trim() ?? "";
  const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
  if (notionId) {
    await enqueueNotionBackup({
      kind: "job",
      notionId,
      payload: { properties: { Items: { rich_text: [{ type: "text", text: { content } }] } } },
      query,
    });
    return;
  }
  await enqueueNotionBackup({
    kind: "job",
    notionId: localId,
    payload: {
      create: {
        dataSourceId: noteDataSource(),
        localId,
        properties: { Items: { rich_text: [{ type: "text", text: { content } }] } },
      },
    },
    query,
  });
}

async function ownedNoteQuery(): Promise<import("@/lib/jobs/queries").Query | null> {
  const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
  const opened = await openBillingQuery().catch(() => null);
  return opened?.query ?? null;
}

async function saveOwnedNote(
  note: StoredNote,
  now: Date,
): Promise<{ ok: true; pageId: string } | { ok: false; status: number; message: string } | null> {
  const query = await ownedNoteQuery();
  if (!query) return { ok: false, status: 503, message: "The note could not be saved." };
  const pageId = crypto.randomUUID();
  const title = note.title || noteTitle(note.text);
  try {
    await query(
      `INSERT INTO platform.job_edits (id, job_id, business, actor, action, reason, before_text, after_text)
       VALUES ($1, $2, $3, 'platform', 'job-note', $4, '', $5)`,
      [pageId, note.jobId, note.business ?? "", title, JSON.stringify(note)],
    );
  } catch {
    return { ok: false, status: 503, message: "The note could not be saved." };
  }
  const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
  await enqueueNotionBackup({
    kind: "job",
    business: note.business ?? "",
    notionId: pageId,
    payload: {
      create: {
        dataSourceId: noteDataSource(),
        localId: pageId,
        properties: noteNotionProperties({ ...note, title }, now),
      },
      title,
      address: note.address ?? "",
    },
    query,
  });
  clearJobNoteListCache();
  return { ok: true, pageId };
}

async function legacyNativeNoteReadOnly(query: import("@/lib/jobs/queries").Query, id: string): Promise<boolean> {
  // Fail closed on a missing or ambiguous lookup; old malformed JSON is
  // still handled by the existing fallback, not by the versioned store.
  try {
    const current = await findNativeNote(query, id);
    if (!current) return true;
    return (JSON.parse(current.row.after_text) as { storageVersion?: number }).storageVersion === 2;
  } catch { return true; }
}

async function ownedNotes(jobId = ""): Promise<ReadNote[]> {
  const query = await ownedNoteQuery();
  if (!query) return [];
  const rows = jobId
    ? await query<{ id: string; job_id: string; business: string; reason: string; after_text: string; at: string | Date | null }>(
      `SELECT id, job_id, business, reason, after_text, at FROM platform.job_edits WHERE action = 'job-note' AND actor <> 'notion-import' AND replace(job_id, '-', '') = replace($1, '-', '') ORDER BY at DESC`,
      [jobId],
    ).catch(() => [])
    : await query<{ id: string; job_id: string; business: string; reason: string; after_text: string; at: string | Date | null }>(
      `SELECT id, job_id, business, reason, after_text, at FROM platform.job_edits WHERE action = 'job-note' AND actor <> 'notion-import' ORDER BY at DESC LIMIT 100`,
    ).catch(() => []);
  return rows.map((row) => {
    // Native records saved immediately before a failed cutover stay readable
    // after rollback; staged Notion imports remain invisible until activation.
    try {
      if ((JSON.parse(row.after_text) as { storageVersion?: number }).storageVersion === 2) return decodeNativeNote(row);
    } catch { /* preserve the existing fallback for malformed legacy records */ }
    let items: ReadNote["items"] = fallbackNote("");
    try {
      const parsed = JSON.parse(row.after_text) as ReadNote["items"];
      if (parsed && typeof parsed === "object") items = { ...fallbackNote(""), ...parsed };
    } catch {
      items = fallbackNote(row.after_text);
    }
    const created = row.at instanceof Date ? row.at.toISOString() : String(row.at ?? "");
    return {
      id: row.id,
      title: row.reason,
      jobId: row.job_id,
      type: "job" as const,
      items,
      cost: 0,
      created,
      savedAt: created,
      needsReview: false,
      open: (items as { deleted?: boolean }).deleted !== true,
    };
  });
}

export async function readJobNotes(
  query: { jobId?: string; openTodos?: boolean },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; notes: ReadNote[] } | { ok: false; status: number; message: string }> {
  if (nativeNotesOn()) {
    if (!query.openTodos && !cleanJobId(query.jobId ?? "")) return { ok: false, status: 400, message: "That job was not recognised." };
    try {
      const db = await nativeNoteQuery();
      return { ok: true, notes: await listNativeNotes(db, query.jobId, query.openTodos === true) };
    } catch {
      return { ok: false, status: 503, message: "The notes could not be read." };
    }
  }
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (query.jobId && await neonOwnsJobId(query.jobId)) return { ok: true, notes: await ownedNotes(query.jobId) };
  const source = noteDataSource();
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!source || !token) return { ok: false, status: 503, message: "Job Notes isn't set up yet." };
  const filter = query.openTodos
    ? { property: "Open", checkbox: { equals: true } }
    : { property: "Job", rich_text: { contains: (query.jobId ?? "").replace(/-/g, "") } };
  if (!query.openTodos && !cleanJobId(query.jobId ?? "")) return { ok: false, status: 400, message: "That job was not recognised." };
  try {
    const response = await fetchImpl(`https://api.notion.com/v1/data_sources/${source}/query`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "notion-version": notionVersion,
      },
      body: JSON.stringify({ page_size: 20, filter }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return { ok: false, status: 502, message: "The notes could not be read." };
    return { ok: true, notes: notesFromNotion(await response.json().catch(() => null)) };
  } catch {
    return { ok: false, status: 502, message: "The notes could not be read." };
  }
}

const listCacheMs = 30_000;
let listCache: { source: string; at: number; notes: ReadNote[] } | null = null;

export function clearJobNoteListCache(): void {
  listCache = null;
}

/** Recent Job Notes, newest first. Reuses the Notion token and keeps the result for a short time. */
export async function listJobNotes(
  fetchImpl: typeof fetch = fetch,
  nowMs = Date.now(),
): Promise<{ ok: true; notes: ReadNote[] } | { ok: false; status: number; message: string }> {
  if (nativeNotesOn()) {
    try {
      const db = await nativeNoteQuery();
      return { ok: true, notes: await listNativeNotes(db) };
    } catch {
      return { ok: false, status: 503, message: "The notes could not be read." };
    }
  }
  const source = noteDataSource();
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!source || !token) return { ok: false, status: 503, message: "Job Notes isn't set up yet." };
  if (listCache && listCache.source === source && nowMs - listCache.at < listCacheMs) {
    return { ok: true, notes: listCache.notes };
  }
  const notes: ReadNote[] = [];
  let cursor = "";
  try {
    for (let page = 0; page < 3; page += 1) {
      const response = await fetchImpl(`https://api.notion.com/v1/data_sources/${source}/query`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "notion-version": notionVersion,
        },
        body: JSON.stringify({
          page_size: 50,
          sorts: [{ timestamp: "created_time", direction: "descending" }],
          ...(cursor ? { start_cursor: cursor } : {}),
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) return { ok: false, status: 502, message: "The notes could not be read." };
      const payload = (await response.json().catch(() => null)) as { has_more?: unknown; next_cursor?: unknown } | null;
      notes.push(...notesFromNotion(payload));
      cursor = payload && typeof payload.next_cursor === "string" ? payload.next_cursor : "";
      if (!payload || payload.has_more !== true || !cursor) break;
    }
    const owned = await ownedNotes();
    const ownedJobs = new Set(owned.map((note) => note.jobId.replace(/-/g, "").toLowerCase()).filter(Boolean));
    const merged = [...owned, ...notes.filter((note) => !ownedJobs.has(note.jobId.replace(/-/g, "").toLowerCase()))];
    merged.sort((left, right) => (left.savedAt < right.savedAt ? 1 : left.savedAt > right.savedAt ? -1 : 0));
    listCache = { source, at: nowMs, notes: merged };
    return { ok: true, notes: merged };
  } catch {
    return { ok: false, status: 502, message: "The notes could not be read." };
  }
}

function sameSource(left: string, right: string): boolean {
  const a = left.replace(/-/g, "");
  const b = right.replace(/-/g, "");
  return a.length > 0 && a === b;
}

function noteItemsFromPage(page: unknown): ReadNote["items"] {
  if (!page || typeof page !== "object") return fallbackNote("");
  const properties = (page as { properties?: unknown }).properties;
  if (!properties || typeof properties !== "object") return fallbackNote("");
  try {
    const parsed = JSON.parse(rich((properties as Record<string, unknown>).Items)) as ParsedNote & { draft?: boolean; text?: string; deleted?: boolean };
    return { ...fallbackNote(""), ...parsed };
  } catch {
    return fallbackNote(rich((properties as Record<string, unknown>).Items));
  }
}

/** True only when the page belongs to the Job Notes data source. */
export function isJobNotePage(page: unknown, source: string): boolean {
  if (!page || typeof page !== "object") return false;
  const parent = (page as { parent?: unknown }).parent;
  if (!parent || typeof parent !== "object") return false;
  const row = parent as { data_source_id?: unknown; database_id?: unknown };
  const id = typeof row.data_source_id === "string" ? row.data_source_id : typeof row.database_id === "string" ? row.database_id : "";
  return sameSource(id, source);
}

/**
 * Hide one Job Notes page by marking its items deleted.
 * The page stays in Notion. Jobs, photos, invoices, and other databases are refused.
 */
export async function hideJobNote(
  pageId: string,
  fetchImpl: typeof fetch = fetch,
  beforeHide?: (items: ReadNote["items"]) => Promise<void>,
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  if (nativeNotesOn()) {
    try {
      const db = await nativeNoteQuery();
      const found = await findNativeNote(db, pageId);
      if (!found) return { ok: false, status: 404, message: "That note was not recognised." };
      if (found.note.items.deleted === true) return { ok: true };
      if (beforeHide) await beforeHide(found.note.items);
      if (!(await patchNativeNote(db, found, { deleted: true }))) return { ok: false, status: 409, message: "The note changed. Reload and try again." };
      clearJobNoteListCache(); return { ok: true };
    } catch { return { ok: false, status: 503, message: "The note could not be hidden." }; }
  }
  const id = cleanJobId(pageId)?.replace(/-/g, "") ?? "";
  const owned = (await ownedNotes()).find((note) => note.id.replace(/-/g, "") === id);
  if (owned) {
    const query = await ownedNoteQuery();
    if (!query) return { ok: false, status: 503, message: "The note could not be hidden." };
    if (await legacyNativeNoteReadOnly(query, owned.id)) return { ok: false, status: 409, message: "Native notes are temporarily read-only. Nothing was changed." };
    if (beforeHide) await beforeHide(owned.items);
    const content = deletedNoteItems(owned.items);
    if (!content) return { ok: false, status: 400, message: "The note could not be hidden." };
    await query(`UPDATE platform.job_edits SET after_text = $2 WHERE action = 'job-note' AND replace(id, '-', '') = replace($1, '-', '')`, [id, content]);
    await queueOwnedNoteBackup(query, owned.id, content);
    clearJobNoteListCache();
    return { ok: true };
  }
  const source = noteDataSource();
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!source || !token) return { ok: false, status: 503, message: "Job Notes isn't set up yet." };
  if (!id) return { ok: false, status: 400, message: "That note was not recognised." };
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "notion-version": notionVersion,
  };
  try {
    const loaded = await fetchImpl(`https://api.notion.com/v1/pages/${id}`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!loaded.ok) return { ok: false, status: 502, message: "The note could not be hidden." };
    const page = await loaded.json().catch(() => null);
    if (!isJobNotePage(page, source)) return { ok: false, status: 400, message: "That note was not recognised." };
    const items = noteItemsFromPage(page);
    if (beforeHide) await beforeHide(items);
    if (items.deleted === true) {
      clearJobNoteListCache();
      return { ok: true };
    }
    const content = deletedNoteItems(items);
    if (!content) return { ok: false, status: 400, message: "The note could not be hidden." };
    const saved = await fetchImpl(`https://api.notion.com/v1/pages/${id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        properties: { Items: { rich_text: [{ type: "text", text: { content } }] } },
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!saved.ok) return { ok: false, status: 502, message: "The note could not be hidden." };
    clearJobNoteListCache();
    return { ok: true };
  } catch {
    return { ok: false, status: 502, message: "The note could not be hidden." };
  }
}

/** Read one Job Notes page. Refuses any page that is not in Job Notes. */
export async function loadJobNote(
  pageId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; id: string; jobId: string; title: string; items: ReadNote["items"] } | { ok: false; status: number; message: string }> {
  if (nativeNotesOn()) {
    try {
      const db = await nativeNoteQuery();
      const found = await findNativeNote(db, pageId);
      if (!found) return { ok: false, status: 404, message: "That note was not recognised." };
      const { id, jobId, title, items } = found.note;
      return { ok: true, id, jobId: jobId.replace(/-/g, "").slice(0, 32), title, items };
    } catch { return { ok: false, status: 503, message: "The note could not be read." }; }
  }
  const id = cleanJobId(pageId)?.replace(/-/g, "") ?? "";
  const owned = (await ownedNotes()).find((note) => note.id.replace(/-/g, "") === id);
  if (owned) return { ok: true, id: owned.id, jobId: owned.jobId.replace(/-/g, "").slice(0, 32), title: owned.title, items: owned.items };
  const source = noteDataSource();
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!source || !token) return { ok: false, status: 503, message: "Job Notes isn't set up yet." };
  if (!id) return { ok: false, status: 400, message: "That note was not recognised." };
  try {
    const loaded = await fetchImpl(`https://api.notion.com/v1/pages/${id}`, {
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "notion-version": notionVersion,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!loaded.ok) return { ok: false, status: 502, message: "The note could not be read." };
    const page = await loaded.json().catch(() => null);
    if (!isJobNotePage(page, source)) return { ok: false, status: 400, message: "That note was not recognised." };
    const properties = page && typeof page === "object" ? (page as { properties?: unknown }).properties : null;
    const row = properties && typeof properties === "object" ? (properties as Record<string, unknown>) : {};
    return { ok: true, id, jobId: rich(row.Job).replace(/-/g, "").slice(0, 32), title: plainTitle(row.Name).slice(0, 80), items: noteItemsFromPage(page) };
  } catch {
    return { ok: false, status: 502, message: "The note could not be read." };
  }
}

/** Merge fields into one Job Notes page. Refuses any page that is not in Job Notes. */
export async function patchJobNoteItems(
  pageId: string,
  patch: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  if (nativeNotesOn()) {
    try {
      const db = await nativeNoteQuery();
      const found = await findNativeNote(db, pageId);
      if (!found) return { ok: false, status: 404, message: "That note was not recognised." };
      if (!(await patchNativeNote(db, found, patch))) return { ok: false, status: 409, message: "The note changed. Reload and try again." };
      clearJobNoteListCache(); return { ok: true };
    } catch { return { ok: false, status: 503, message: "The note could not be updated." }; }
  }
  const id = cleanJobId(pageId)?.replace(/-/g, "") ?? "";
  const owned = (await ownedNotes()).find((note) => note.id.replace(/-/g, "") === id);
  if (owned) {
    const query = await ownedNoteQuery();
    if (!query) return { ok: false, status: 503, message: "The note could not be updated." };
    if (await legacyNativeNoteReadOnly(query, owned.id)) return { ok: false, status: 409, message: "Native notes are temporarily read-only. Nothing was changed." };
    const content = JSON.stringify({ ...owned.items, ...patch });
    if (content.length > 1900) return { ok: false, status: 400, message: "The note could not be updated." };
    await query(`UPDATE platform.job_edits SET after_text = $2 WHERE action = 'job-note' AND replace(id, '-', '') = replace($1, '-', '')`, [id, content]);
    await queueOwnedNoteBackup(query, owned.id, content);
    clearJobNoteListCache();
    return { ok: true };
  }
  const source = noteDataSource();
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!source || !token) return { ok: false, status: 503, message: "Job Notes isn't set up yet." };
  if (!id) return { ok: false, status: 400, message: "That note was not recognised." };
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "notion-version": notionVersion,
  };
  try {
    const loaded = await fetchImpl(`https://api.notion.com/v1/pages/${id}`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!loaded.ok) return { ok: false, status: 502, message: "The note could not be updated." };
    const page = await loaded.json().catch(() => null);
    if (!isJobNotePage(page, source)) return { ok: false, status: 400, message: "That note was not recognised." };
    const content = JSON.stringify({ ...noteItemsFromPage(page), ...patch });
    if (content.length > 1900) return { ok: false, status: 400, message: "The note could not be updated." };
    const saved = await fetchImpl(`https://api.notion.com/v1/pages/${id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ properties: { Items: { rich_text: [{ type: "text", text: { content } }] } } }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!saved.ok) return { ok: false, status: 502, message: "The note could not be updated." };
    clearJobNoteListCache();
    return { ok: true };
  } catch {
    return { ok: false, status: 502, message: "The note could not be updated." };
  }
}

export function storedFromParsed(input: {
  text: string;
  parsed: ParsedNote;
  jobId: string;
  type: "job" | "chore" | "opportunity";
  needsReview: boolean;
  draft: boolean;
  observed?: string;
  suggested?: string;
  remindOn?: string;
  address?: string;
  business?: string;
  reminders?: StoredNote["reminders"];
}): StoredNote {
  return {
    ...input.parsed,
    title: noteTitle(input.type === "opportunity" ? input.suggested || input.text : input.text),
    text: input.text.slice(0, 1500),
    jobId: input.jobId,
    type: input.type,
    needsReview: input.needsReview,
    draft: input.draft,
    observed: input.observed,
    suggested: input.suggested,
    remindOn: input.remindOn,
    address: input.address,
    business: input.business,
    reminders: input.reminders,
  };
}

export function businessOf(value: unknown): Business | null {
  return isBusiness(value) ? value : null;
}
