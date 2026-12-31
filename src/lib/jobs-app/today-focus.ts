import { melbourneYmd, scheduledOnToday } from "./note-groups";
import type { TodoJob, TodoRow } from "./next-step";

export type TodayFocusGroup = "visit" | "today" | "next";
export type TodayFocusKey = { business: string; jobId: string };

export function todayFocusKey(row: TodayFocusKey): string {
  // Brands may have the same historical source id. Never select by id alone.
  return `${row.business}:${row.jobId}`;
}

export function todayFocusGroup(job: TodoJob | undefined, now = new Date()): TodayFocusGroup {
  if (job?.openDeparture === true) return "visit";
  if (job && scheduledOnToday(job.scheduled ?? "", melbourneYmd(now))) return "today";
  return "next";
}

/** Presentation ordering only. Keep every original waiting row, stable within each bucket. */
export function prioritizeTodayRows(rows: readonly TodoRow[], facts: ReadonlyMap<string, TodoJob>, now = new Date()): TodoRow[] {
  const rank: Record<TodayFocusGroup, number> = { visit: 0, today: 1, next: 2 };
  return [...rows].sort((left, right) => rank[todayFocusGroup(facts.get(todayFocusKey(left)), now)] - rank[todayFocusGroup(facts.get(todayFocusKey(right)), now)]);
}

export function focusedTodayRow(rows: readonly TodoRow[], selection: string): TodoRow | undefined {
  // A refresh may remove a selected job. Do not keep its action or silently
  // switch to a different job; let the operator choose again.
  if (selection) return rows.find(row => todayFocusKey(row) === selection);
  return rows[0];
}
