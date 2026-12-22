import type { Query } from "@/lib/jobs/queries";
import { compactJobId, deskScheduledFrom, scheduledStampFromVisits } from "@/lib/jobs-app/schedule-sync";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";

async function copyQuery(query?: Query | null): Promise<Query | null> {
  if (query) return query;
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return null;
  if (opened.branch === productionBranchId || opened.branch.includes(productionBranchId)) return null;
  if (opened.branch && opened.branch !== testBranchId && !opened.branch.includes(testBranchId)) return null;
  return opened.query;
}

/** Write scheduled_at from the earliest remaining visit. Clears the field when none remain. */
export async function syncJobScheduledAt(query: Query, jobId: string): Promise<string> {
  const id = jobId.trim();
  if (!id) return "";
  const visits = await query<{ visit_date: string | null; visit_time: string | null }>(
    `SELECT visit_date, visit_time FROM platform.job_visits
     WHERE job_id = $1 OR replace(job_id, '-', '') = replace($1, '-', '')
     ORDER BY position`,
    [id],
  ).catch(() => []);
  const stamp = scheduledStampFromVisits(visits);
  await query(
    `UPDATE platform.jobs SET scheduled_at = $2, edited_at = now()
     WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')`,
    [id, stamp],
  ).catch(() => []);
  return stamp;
}

export async function loadVisitScheduleMap(jobIds: readonly string[], query?: Query | null): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const ids = [...new Set(jobIds.map(compactJobId).filter(Boolean))];
  if (ids.length === 0) return map;
  const db = await copyQuery(query);
  if (!db) return map;
  const rows = await db<{ job_id: string; visit_date: string | null; visit_time: string | null; position: number | string | null }>(
    `SELECT job_id, visit_date, visit_time, position FROM platform.job_visits
     WHERE replace(job_id, '-', '') = ANY($1::text[])
     ORDER BY position`,
    [ids],
  ).catch(() => []);
  const grouped = new Map<string, { visit_date: string | null; visit_time: string | null }[]>();
  for (const row of rows) {
    const key = compactJobId(row.job_id);
    const list = grouped.get(key) ?? [];
    list.push(row);
    grouped.set(key, list);
  }
  for (const [key, visits] of grouped) {
    const stamp = scheduledStampFromVisits(visits);
    if (stamp) map.set(key, stamp);
  }
  return map;
}

export function overlayDeskScheduled<T extends { jobId: string; scheduled?: string }>(jobs: readonly T[], visits: Map<string, string>): T[] {
  return jobs.map((job) => ({
    ...job,
    scheduled: deskScheduledFrom(job.scheduled, visits.get(compactJobId(job.jobId))),
  }));
}
