import { readFileSync } from "node:fs";
import { join } from "node:path";

import { postTelegram } from "@/lib/job-status/chase";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { findMissedSteps, missedStepThresholds, type MissedAlert, type MissedJob } from "@/lib/platform/aftercare/monitor";
import { nativeAftercareEnabled } from "@/lib/platform/drive/aftercare-quote";

export const missedStepCron = {
  path: "/api/platform/missed-steps",
  schedule: "0 8 * * *",
  timezone: "Australia/Melbourne",
  enabled: false as const,
  openClaw: "TZ=Australia/Melbourne cron '0 8 * * *' curl -fsS -X POST -H \"Authorization: Bearer $CRON_SECRET\" -H \"content-type: application/json\" -d '{\"dry_run\":true}' https://www.orosvc.com/api/platform/missed-steps",
};

type Row = {
  id: string;
  business: string | null;
  address: string | null;
  status: string | null;
  scheduled_at: string | null;
  completed_at: string | null;
  created_at: string | null;
  has_invoice: boolean | string | null;
  issue_date: string | null;
  paid: boolean | string | null;
};

function yes(value: boolean | string | null): boolean {
  return value === true || value === "t" || value === "true";
}

function dateOf(value: string | null): string {
  return (value ?? "").trim().slice(0, 10);
}

export async function loadMissedJobs(query: Query): Promise<MissedJob[]> {
  const rows = await query<Row>(
    `SELECT j.notion_id AS id, j.business, COALESCE(j.address, '') AS address, COALESCE(j.status, '') AS status,
        COALESCE(j.scheduled_at, '') AS scheduled_at, COALESCE(j.completed_at, '') AS completed_at,
        COALESCE(j.notion_created_at::text, '') AS created_at,
        EXISTS (SELECT 1 FROM platform.invoices i WHERE i.job_id = j.notion_id) AS has_invoice,
        COALESCE((SELECT i.issue_date FROM platform.invoices i WHERE i.job_id = j.notion_id AND COALESCE(i.paid_date, '') = '' ORDER BY i.issue_date LIMIT 1), '') AS issue_date,
        EXISTS (SELECT 1 FROM platform.invoices i WHERE i.job_id = j.notion_id AND COALESCE(i.paid_date, '') <> '') AS paid
      FROM platform.jobs j
      WHERE COALESCE(j.status, '') NOT IN ('Cancelled', 'Complete', 'Bad Debt', 'Refund', 'Combined', 'Draft')`,
  );
  return rows.flatMap((row) => {
    if (row.business !== "emoro" && row.business !== "emporo") return [];
    return [{
      id: row.id,
      business: row.business,
      address: row.address ?? "",
      status: row.status ?? "",
      scheduledDate: dateOf(row.scheduled_at),
      since: dateOf(row.created_at),
      completedDate: dateOf(row.completed_at),
      hasInvoice: yes(row.has_invoice),
      invoiceIssueDate: dateOf(row.issue_date),
      invoicePaid: yes(row.paid),
    }];
  });
}

async function ensure(query: Query): Promise<void> {
  const source = readFileSync(join(process.cwd(), "db/migrations/036_missed_step_alerts.sql"), "utf8");
  for (const statement of sqlStatements(source)) await query(statement);
}

async function alreadyToday(query: Query, today: string): Promise<Set<string>> {
  const rows = await query<{ job_id: string; kind: string }>(
    `SELECT job_id, kind FROM platform.missed_step_alerts WHERE alerted_on = $1`,
    [today],
  );
  return new Set(rows.map((row) => `${row.job_id}:${row.kind}`));
}

export async function runMissedSteps(input: {
  query: Query;
  today: string;
  dryRun: boolean;
  env?: object;
  send?: (alert: MissedAlert) => Promise<boolean>;
}): Promise<{ ok: true; dryRun: boolean; flag: boolean; skipped?: string; thresholds: typeof missedStepThresholds; alerts: MissedAlert[]; sent: number }> {
  const env = input.env ?? process.env;
  const flag = nativeAftercareEnabled(env);
  const jobs = await loadMissedJobs(input.query);
  const alerts = findMissedSteps(jobs, input.today);
  if (input.dryRun) {
    return { ok: true, dryRun: true, flag, thresholds: missedStepThresholds, alerts, sent: 0 };
  }
  if (!flag) {
    return { ok: true, dryRun: false, flag, skipped: "off", thresholds: missedStepThresholds, alerts: [], sent: 0 };
  }
  await ensure(input.query);
  const seen = await alreadyToday(input.query, input.today);
  let sent = 0;
  for (const alert of alerts) {
    const key = `${alert.jobId}:${alert.kind}`;
    if (seen.has(key)) continue;
    const told = input.send ? await input.send(alert).catch(() => false) : false;
    if (!told) continue;
    await input.query(
      `INSERT INTO platform.missed_step_alerts (job_id, kind, alerted_on) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [alert.jobId, alert.kind, input.today],
    );
    sent += 1;
  }
  return { ok: true, dryRun: false, flag, thresholds: missedStepThresholds, alerts, sent };
}
