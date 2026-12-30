import type { Query } from "@/lib/jobs/queries";
import { fallbackNote, noteCost, noteTitle, type StoredNote } from "@/lib/jobs-app/job-notes";
import { melbourneYmd } from "@/lib/jobs-app/note-groups";
import type { ReadNote } from "@/lib/jobs-app/job-notes-store";
import { strictPageId } from "@/lib/platform/cutover/n1-ownership";

export type StoredNativeNote = {
  storageVersion: 2;
  type: ReadNote["type"];
  items: ReadNote["items"];
  cost: number;
  created: string;
  savedAt: string;
  needsReview: boolean;
  open: boolean;
};

type NoteRow = { id: string; job_id: string; business: string; reason: string; after_text: string; at: string | Date | null };
const columns = "id, job_id, business, reason, after_text, at";
function timestamp(value: NoteRow["at"]): string {
  return value instanceof Date ? value.toISOString() : String(value ?? "");
}

function validType(value: unknown): ReadNote["type"] | null {
  return value === "job" || value === "chore" || value === "opportunity" ? value : null;
}
function itemsFrom(value: unknown): ReadNote["items"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid note items.");
  const items = value as ReadNote["items"];
  if (!Array.isArray(items.materials) || !Array.isArray(items.notes) || !Array.isArray(items.tools) || !Array.isArray(items.todos)) throw new Error("Invalid note items.");
  return items;
}

/** Current storage uses the existing job-note action, preserving all metadata.
 * Old flattened native notes remain readable; never convert a missing store
 * into an empty list. Historical imports provide exact source dates and IDs. */
export function decodeNativeNote(row: NoteRow): ReadNote {
  const parsed = JSON.parse(row.after_text) as Record<string, unknown>;
  const at = timestamp(row.at);
  let metadata: StoredNativeNote;
  if (parsed.storageVersion === 2) {
    const type = validType(parsed.type);
    if (!type || typeof parsed.created !== "string" || typeof parsed.savedAt !== "string" ||
        typeof parsed.cost !== "number" || !Number.isFinite(parsed.cost) ||
        typeof parsed.needsReview !== "boolean" || typeof parsed.open !== "boolean") throw new Error("Invalid note metadata.");
    metadata = { storageVersion: 2, type, items: itemsFrom(parsed.items), cost: parsed.cost,
      created: parsed.created, savedAt: parsed.savedAt, needsReview: parsed.needsReview, open: parsed.open };
  } else {
    const items = itemsFrom({ ...fallbackNote(""), ...parsed });
    const type = validType(parsed.type) ?? (items.kind === "opportunity" ? "opportunity" : row.job_id ? "job" : "chore");
    metadata = { storageVersion: 2, type, items, cost: noteCost(items.materials),
      created: at, savedAt: at, needsReview: parsed.needsReview === true, open: items.todos.length > 0 };
  }
  const { type, items, cost, created, savedAt, needsReview, open } = metadata;
  return { id: row.id, title: row.reason, jobId: row.job_id, type, items, cost, created, savedAt, needsReview, open };
}

export function nativeEnvelope(note: ReadNote): StoredNativeNote {
  const { type, items, cost, created, savedAt, needsReview, open } = note;
  return { storageVersion: 2, type, items, cost, created, savedAt, needsReview, open };
}

/** New writes keep job identity authoritative and unlinked chores brand-neutral. */
export async function saveNativeNote(query: Query, note: StoredNote, now: Date): Promise<string> {
  const target = note.jobId ? strictPageId(note.jobId) : "";
  if (note.jobId && !target || (note.type !== "chore" && !target) || (note.type === "chore" && target)) throw new Error("Invalid note job.");
  let jobId = "", business = "";
  if (target) {
    const matches = await query<{ notion_id: string; business: string }>(
      "SELECT notion_id,business FROM platform.jobs WHERE lower(replace(notion_id,'-',''))=$1 AND coalesce(inactive,false)=false AND business IN ('emoro','emporo')",
      [target],
    );
    if (matches.length !== 1 || (note.business && note.business !== matches[0]!.business)) throw new Error("Note job identity is ambiguous.");
    jobId = matches[0]!.notion_id; business = matches[0]!.business;
  }
  const pageId = crypto.randomUUID();
  const title = note.title || noteTitle(note.text);
  const items: ReadNote["items"] = { ...note, ...(note.type === "opportunity" ? { kind: "opportunity" } : {}) };
  const meta: StoredNativeNote = { storageVersion: 2, type: note.type, items, cost: noteCost(note.materials),
    created: melbourneYmd(now), savedAt: now.toISOString(), needsReview: note.needsReview, open: note.todos.length > 0 };
  await query("INSERT INTO platform.job_edits(id,job_id,business,actor,action,reason,before_text,after_text,at) VALUES($1,$2,$3,'platform','job-note',$4,'',$5,$6)",
    [pageId,jobId,business,title,JSON.stringify(meta),now.toISOString()]);
  return pageId;
}

export async function listNativeNotes(query: Query, jobId?: string, openTodos = false): Promise<ReadNote[]> {
  const key = jobId ? strictPageId(jobId) : "";
  if (jobId && !key) throw new Error("Invalid note job.");
  // Open todos may be older than the recent list, so don't limit before filtering.
  const rows = await query<NoteRow>(`SELECT ${columns} FROM platform.job_edits WHERE action='job-note'${key ? " AND lower(replace(job_id,'-',''))=$1" : ""} ORDER BY at DESC${openTodos || key ? "" : " LIMIT 150"}`, key ? [key] : []);
  const notes = rows.map(decodeNativeNote);
  return openTodos ? notes.filter(n => n.open && !n.items.deleted && !n.items.done && !n.items.draft) : notes;
}

export async function findNativeNote(query: Query, id: string): Promise<{ row: NoteRow; note: ReadNote } | null> {
  const key = strictPageId(id);
  if (!key) return null;
  const rows = await query<NoteRow>(`SELECT ${columns} FROM platform.job_edits WHERE action='job-note' AND lower(replace(id,'-',''))=$1`, [key]);
  if (rows.length > 1) throw new Error("Ambiguous note identity.");
  return rows[0] ? { row: rows[0], note: decodeNativeNote(rows[0]) } : null;
}

/** Conditional update prevents a stale note editor from overwriting an intervening edit. */
export async function patchNativeNote(query: Query, target: {row: NoteRow; note: ReadNote}, patch: Record<string, unknown>): Promise<boolean> {
  const items = itemsFrom({ ...target.note.items, ...patch });
  const envelope = nativeEnvelope({ ...target.note, items });
  const rows = await query<{ id: string }>("UPDATE platform.job_edits SET after_text=$2 WHERE id=$1 AND action='job-note' AND after_text=$3 RETURNING id",
    [target.row.id,JSON.stringify(envelope),target.row.after_text]);
  return rows.length === 1;
}
