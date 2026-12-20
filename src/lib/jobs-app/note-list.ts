import type { ReadNote } from "@/lib/jobs-app/job-notes-store";
import type { NoteJob } from "@/lib/jobs-app/note-groups";
import { earliestReminder, normaliseReminders, type NoteReminder } from "@/lib/jobs-app/note-reminders";
import { sortByRemindDate } from "@/lib/jobs-app/opportunity";

export type NoteKindFilter = "all" | "job" | "chore" | "opportunity" | "reminders";

export type ViewNote = {
  id: string;
  title: string;
  body: string;
  jobId: string;
  type: "job" | "chore" | "opportunity";
  created: string;
  savedAt: string;
  remindOn: string;
  observed: string;
  suggested: string;
  reminders: NoteReminder[];
};

export function melbourneDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Monday of the Melbourne week that contains `now`, as YYYY-MM-DD. */
export function melbourneWeekStart(now: Date): string {
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Australia/Melbourne", weekday: "short" }).format(now);
  const index = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }[weekday] ?? 0;
  const [year, month, day] = melbourneDate(now).split("-").map(Number);
  const start = new Date(Date.UTC(year, month - 1, day) - index * 86_400_000);
  return start.toISOString().slice(0, 10);
}

export function noteFullText(note: ReadNote): string {
  const spoken = note.items.text?.trim() ?? "";
  const parts = [
    spoken,
    ...note.items.notes,
    ...note.items.materials.map((item) => `Material: ${[item.qty, item.item].filter(Boolean).join(" ")}`),
    ...note.items.tools.map((item) => `Tool: ${item}`),
    ...note.items.todos.map((item) => item.text),
  ]
    .map((item) => item.trim())
    .filter(Boolean);
  return [...new Set(parts)].join("\n") || note.title;
}

export function noteDay(note: { savedAt: string; created: string }): string {
  if (note.savedAt) {
    const parsed = new Date(note.savedAt);
    if (!Number.isNaN(parsed.getTime())) return melbourneDate(parsed);
  }
  return note.created.slice(0, 10);
}

function sameJob(left: string, right: string): boolean {
  const a = left.replace(/-/g, "");
  const b = right.replace(/-/g, "");
  return a.length > 0 && a === b;
}

/** A hidden note stays in storage. It is only left out of the list. */
export function noteIsHidden(items: { draft?: boolean; deleted?: boolean }): boolean {
  return items.draft === true || items.deleted === true;
}

/** Drop draft and deleted rows, then newest first. */
export function notesForStaff(notes: ReadNote[]): ViewNote[] {
  return notes
    .filter((note) => !noteIsHidden(note.items))
    .filter((note) => note.items.done !== true)
    .map((note) => ({
      id: note.id,
      title: note.title,
      body: note.type === "opportunity" ? [note.items.observed, note.items.suggested].filter(Boolean).join("\n") || noteFullText(note) : noteFullText(note),
      jobId: note.jobId,
      type: note.type,
      created: note.created,
      savedAt: note.savedAt,
      remindOn: note.items.remindOn ?? "",
      observed: note.items.observed ?? "",
      suggested: note.items.suggested ?? "",
      reminders: normaliseReminders(note.items.reminders, note.title),
    }))
    .sort((left, right) => (left.savedAt < right.savedAt ? 1 : left.savedAt > right.savedAt ? -1 : 0));
}

export function filterViewNotes(
  notes: ViewNote[],
  input: {
    kind: NoteKindFilter;
    thisWeek: boolean;
    query: string;
    now: Date;
    jobs: Array<Pick<NoteJob, "jobId" | "title" | "address" | "business">>;
  },
): ViewNote[] {
  const needle = input.query.trim().toLowerCase();
  const start = input.thisWeek ? melbourneWeekStart(input.now) : "";
  const filtered = notes.filter((note) => {
    if (input.kind === "reminders") {
      if (note.reminders.length === 0) return false;
    } else if (input.kind !== "all" && note.type !== input.kind) return false;
    if (start && noteDay(note) < start) return false;
    if (!needle) return true;
    const job = input.jobs.find((item) => sameJob(item.jobId, note.jobId));
    const hay = [note.title, note.body, note.jobId, job?.title ?? "", job?.address ?? "", ...note.reminders.map((reminder) => reminder.title)].join("\n").toLowerCase();
    return hay.includes(needle);
  });
  if (input.kind === "reminders") {
    return [...filtered].sort((left, right) => earliestReminder(left.reminders).localeCompare(earliestReminder(right.reminders)));
  }
  if (input.kind !== "opportunity") return filtered;
  return sortByRemindDate(filtered, melbourneDate(input.now));
}

/** Width of the revealed Delete control. A later action can use the other side. */
export const noteDeleteWidth = 88;

/**
 * Horizontal drag for a note card. Only a left swipe moves it.
 * `open` is the card that already shows Delete. Positive movement is ignored so a right swipe can be added later.
 */
export function noteSwipeOffset(input: { dx: number; open: boolean; width?: number }): number {
  const width = input.width ?? noteDeleteWidth;
  const base = input.open ? -width : 0;
  return Math.min(0, Math.max(-width, base + input.dx));
}

export function noteSwipeEnd(offset: number, width = noteDeleteWidth): "open" | "closed" {
  return offset <= -width / 2 ? "open" : "closed";
}

export function jobLink(
  note: Pick<ViewNote, "jobId">,
  jobs: Array<Pick<NoteJob, "jobId" | "title" | "address" | "business" | "native" | "notionPageId">>,
): { href: string; label: string } | null {
  if (!note.jobId) return null;
  const job = jobs.find((item) => sameJob(item.jobId, note.jobId));
  if (job && (job.business === "emoro" || job.business === "emporo")) {
    return {
      href: `/jobs/job/${encodeURIComponent(job.jobId)}?business=${encodeURIComponent(job.business)}`,
      label: job.address || job.title || "Open job",
    };
  }
  return { href: `https://www.notion.so/${note.jobId}`, label: "Open job" };
}
