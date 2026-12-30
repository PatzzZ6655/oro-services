import {n2PreviewQuery} from "@/lib/platform/cutover/n2-preview-query";
import {openN2AutomationGuard} from "@/lib/platform/cutover/n2-automation";
import type { Query } from "@/lib/jobs/queries";
import {
  chaseAlertWhen,
  chaseBacklog,
  chaseOpenSql,
  patAlertSeedId,
} from "@/lib/job-status/chase";
import { melbourneStart, scheduledStart, visitAlertSql, visitAlertWhen, visitBacklog } from "@/lib/job-status/pre-visit";
import { isTestJob, patAlertsRealJobs } from "@/lib/platform/test-job";

export type PatAlertItem = {
  kind: "chase" | "visit";
  jobId: string;
  address: string;
  status: string;
  reason: string;
  when: "now" | "24h";
};

type ChaseRow = {
  id: string;
  job_id?: string | null;
  recorded_at: string | Date;
  phone: string | null;
  address: string | null;
  reminded_at: string | Date | null;
  status_snapshot: string | null;
  status_now: string | null;
  flow: string | null;
};

type VisitRow = {
  visit_key: string;
  job_id: string;
  visit_date: string | null;
  visit_time: string | null;
  scheduled_at: string | null;
  address: string | null;
  status: string | null;
  tenants: string | null;
  alerted_start: string | null;
};

function iso(value: string | Date | null | undefined): string {
  if (!value) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function phonesOf(tenants: string): string[] {
  return tenants.split("\n").map((line) => line.split("\t")[1]?.trim() ?? "").filter(Boolean);
}

function visitStart(row: VisitRow): { date: string; time: string; ms: number } | null {
  const dated = row.visit_time?.trim()
    ? { date: row.visit_date ?? "", time: row.visit_time.trim() }
    : scheduledStart(row.scheduled_at ?? "");
  if (!dated) return null;
  const ms = melbourneStart(dated.date, dated.time);
  if (ms === null) return null;
  return { ...dated, ms };
}

async function seedClock(query: Query): Promise<Date | null> {
  const found = await query<{ seeded_at: string | Date | null }>(`SELECT seeded_at FROM platform.pat_alert_seed WHERE id = $1`, [patAlertSeedId]);
  const value = found[0]?.seeded_at;
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/**
 * The first live run with PAT_ALERTS_REAL_JOBS=1 marks real chases that are already due,
 * and real visits whose start has already passed, so Pat is not sent the backlog.
 * Later runs leave that mark in place. Test jobs are not marked.
 */
export async function ensurePatAlertSeed(input: { env: object; query: Query; now?: Date }): Promise<{ seeded: boolean; chases: number; visits: number; at: string;held?:number }> {
  if (!patAlertsRealJobs(input.env)) return { seeded: false, chases: 0, visits: 0, at: "" };
  const now = input.now ?? new Date();
  const existing = await seedClock(input.query);
  if (existing) return { seeded: false, chases: 0, visits: 0, at: existing.toISOString() };
  const authorityGuard=await openN2AutomationGuard(input.query,input.env);
  if(authorityGuard)throw Error("N2 requires the existing verified Pat-alert seed; do not reseed legacy history.");
  const chases = await input.query<ChaseRow>(chaseOpenSql);
  let chaseCount = 0;
  for (const row of chases) {
    const recordedAt = iso(row.recorded_at);
    if (!chaseBacklog({ phone: row.phone, flow: row.flow, recordedAt, seededAt: now })) continue;
    await input.query(`UPDATE platform.tenant_chases SET reminded_at = $2 WHERE id = $1`, [row.id, now.toISOString()]);
    chaseCount += 1;
  }
  const visits = await input.query<VisitRow>(visitAlertSql);
  let visitCount = 0;
  for (const row of visits) {
    const start = visitStart(row);
    if (!start) continue;
    const phones = phonesOf(row.tenants ?? "");
    if (!visitBacklog(start.ms, phones, now)) continue;
    const stamp = `${start.date}T${start.time}`;
    if ((row.alerted_start ?? "") === stamp) continue;
    await input.query(
      `INSERT INTO platform.visit_alerts (visit_key, job_id, alerted_start) VALUES ($1, $2, $3)
       ON CONFLICT (visit_key) DO UPDATE SET alerted_start = EXCLUDED.alerted_start, job_id = EXCLUDED.job_id, alerted_at = now()`,
      [row.visit_key, row.job_id, stamp],
    );
    visitCount += 1;
  }
  await input.query(`INSERT INTO platform.pat_alert_seed (id, seeded_at) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`, [patAlertSeedId, now.toISOString()]);
  return { seeded: true, chases: chaseCount, visits: visitCount, at: now.toISOString() };
}

/** Real jobs only. Does not send and does not write the seed. Backlog is omitted, matching the first live run. */
export async function previewPatAlerts(input: { env: object; query: Query; now?: Date }): Promise<{
  patAlertsRealJobs: boolean;
  seeded: boolean;
  held?:number;
  suppressed: { chases: number; visits: number };
  now: PatAlertItem[];
  next24h: PatAlertItem[];
}> {
  const now = input.now ?? new Date();
  const query=n2PreviewQuery(input.query);
  const authorityGuard=await openN2AutomationGuard(query,input.env);
  const stored = await seedClock(query);
  const seededAt = stored ?? now;
  const chases = await query<ChaseRow>(chaseOpenSql);
  const visits = await query<VisitRow>(visitAlertSql);
  const dueNow: PatAlertItem[] = [];
  const later: PatAlertItem[] = [];
  let suppressedChases = 0;
  let suppressedVisits = 0,held=0;
  for (const row of chases) {
    if(await authorityGuard?.(row.job_id)){held++;continue}
    if (isTestJob(row.phone)) continue;
    const recordedAt = iso(row.recorded_at);
    if (chaseBacklog({ phone: row.phone, flow: row.flow, recordedAt, seededAt })) {
      suppressedChases += 1;
      continue;
    }
    const plan = chaseAlertWhen({
      flow: row.flow,
      recordedAt,
      remindedAt: iso(row.reminded_at),
      statusNow: row.status_now ?? "",
      snapshot: row.status_snapshot ?? "",
      phone: row.phone,
      now,
      seededAt,
    });
    if (!plan) continue;
    const item: PatAlertItem = {
      kind: "chase",
      jobId: row.job_id ?? "",
      address: row.address ?? "",
      status: row.status_now ?? "",
      reason: plan.reason,
      when: plan.when,
    };
    (plan.when === "now" ? dueNow : later).push(item);
  }
  for (const row of visits) {
    if(await authorityGuard?.(row.job_id)){held++;continue}
    const start = visitStart(row);
    if (!start) continue;
    const phones = phonesOf(row.tenants ?? "");
    if (phones.some((phone) => isTestJob(phone))) continue;
    if (visitBacklog(start.ms, phones, seededAt)) {
      suppressedVisits += 1;
      continue;
    }
    const stamp = `${start.date}T${start.time}`;
    const plan = visitAlertWhen(start.ms, now.getTime(), (row.alerted_start ?? "") === stamp, phones, seededAt);
    if (!plan) continue;
    const item: PatAlertItem = {
      kind: "visit",
      jobId: row.job_id,
      address: row.address ?? "",
      status: row.status ?? "",
      reason: plan.reason,
      when: plan.when,
    };
    (plan.when === "now" ? dueNow : later).push(item);
  }
  return { patAlertsRealJobs: patAlertsRealJobs(input.env), seeded: stored !== null, suppressed: { chases: suppressedChases, visits: suppressedVisits }, now: dueNow, next24h: later,...(held?{held}:{}) };
}
