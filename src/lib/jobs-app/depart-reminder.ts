import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import {openN2AutomationGuard,reportN2AutomationHolds} from "@/lib/platform/cutover/n2-automation";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { isTestJob } from "@/lib/platform/test-job";
import { departReminderButton, departReminderDue, departReminderEnabled, departReminderText } from "@/lib/jobs-app/calendar-phase2";
import { visitInstant } from "@/lib/jobs-app/calendar-feed";

export const departReminderCron = {
  path: "/api/platform/depart-reminder",
  schedule: "*/15 * * * *",
  timezone: "Australia/Melbourne",
  enabled: false as const,
  openClaw: "TZ=Australia/Melbourne cron '*/15 * * * *' curl -fsS -X POST -H \"Authorization: Bearer $CRON_SECRET\" -H \"content-type: application/json\" -d '{\"dry_run\":true}' https://www.orosvc.com/api/platform/depart-reminder",
};

export type DepartVisit = {
  id: string;
  jobId: string;
  business: "emoro" | "emporo";
  address: string;
  date: string;
  time: string;
  phones: string[];
  alertedStart: string;
};

export type DepartAlert = {
  visitKey: string;
  jobId: string;
  business: "emoro" | "emporo";
  start: string;
  text: string;
  button: { text: string; url: string };
};

export function departAlerts(visits: readonly DepartVisit[], nowMs: number): DepartAlert[] {
  return visits.flatMap((visit) => {
    if (!isTestJob(visit.phones)) return [];
    const startMs = visitInstant(visit.date, visit.time);
    if (!departReminderDue(startMs, nowMs)) return [];
    const start = `${visit.date}T${visit.time}`;
    if (visit.alertedStart === start) return [];
    return [{
      visitKey: visit.id,
      jobId: visit.jobId,
      business: visit.business,
      start,
      text: departReminderText(visit.address, visit.time),
      button: departReminderButton(visit.jobId, visit.business),
    }];
  });
}

async function ensure(query: Query): Promise<void> {
  if(await runtimeSchemaVerified(query,"departReminder"))return;
  const source = readFileSync(join(process.cwd(), "db/migrations/037_depart_reminders.sql"), "utf8");
  for (const statement of sqlStatements(source)) await query(statement);
}

export async function loadDepartVisits(query: Query, day: string): Promise<DepartVisit[]> {
  const rows = await query<{
    id: string;
    job_id: string;
    business: string | null;
    address: string | null;
    visit_date: string | null;
    visit_time: string | null;
    phones: string | null;
    alerted_start: string | null;
  }>(
    `SELECT v.id, v.job_id, j.business, COALESCE(j.address, '') AS address, v.visit_date, v.visit_time,
        COALESCE((SELECT string_agg(COALESCE(t.phone, ''), ',') FROM platform.job_tenants t WHERE t.job_id = v.job_id), '') AS phones,
        COALESCE(r.alerted_start, '') AS alerted_start
      FROM platform.job_visits v
      JOIN platform.jobs j ON j.notion_id = v.job_id
      LEFT JOIN platform.depart_reminders r ON r.visit_key = v.id
      WHERE v.visit_date = $1 AND btrim(v.visit_time) <> ''`,
    [day],
  );
  return rows.flatMap((row) => {
    if (row.business !== "emoro" && row.business !== "emporo") return [];
    return [{
      id: row.id,
      jobId: row.job_id,
      business: row.business,
      address: row.address ?? "",
      date: (row.visit_date ?? "").slice(0, 10),
      time: (row.visit_time ?? "").slice(0, 5),
      phones: (row.phones ?? "").split(",").map((phone) => phone.trim()).filter(Boolean),
      alertedStart: row.alerted_start ?? "",
    }];
  });
}

export async function runDepartReminders(input: {
  query: Query;
  now?: Date;
  dryRun: boolean;
  fixtureHoldCapture?:boolean;
  env?: object;
  send?: (alert: DepartAlert) => Promise<boolean>;
}): Promise<{ ok: true; dryRun: boolean; flag: boolean; skipped?: string; alerts: DepartAlert[]; sent: number;held?:number }> {
  const env = input.env ?? process.env;
  const authorityGuard=await openN2AutomationGuard(input.query,env,input.fixtureHoldCapture===true,true);
  let held=0;
  const flag = departReminderEnabled(env);
  const now = input.now ?? new Date();
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  let visits: DepartVisit[] = [];
  try {
    visits = await loadDepartVisits(input.query, day);
  } catch(e) {
    if(authorityGuard)throw e;
    visits = [];
  }
  const alerts:DepartAlert[]=[];
  for(const alert of departAlerts(visits,now.getTime())){if(await authorityGuard?.(alert.jobId,{flow:"depart-reminder",eventIdentity:JSON.stringify([alert.visitKey,alert.start]),dueAt:new Date(visitInstant(alert.start.slice(0,10),alert.start.slice(11,16))).toISOString(),dryRun:input.dryRun||!flag})){held++;continue}alerts.push(alert)}
  if (input.dryRun) return { ok: true, dryRun: true, flag, alerts, sent: 0,...reportN2AutomationHolds("depart-reminder",held) };
  if (!flag) return { ok: true, dryRun: false, flag, skipped: "off", alerts: [], sent: 0 };
  await ensure(input.query);
  let sent = 0;
  for (const alert of alerts) {
    const told = input.send ? await input.send(alert).catch(() => false) : false;
    if (!told) continue;
    await input.query(
      `INSERT INTO platform.depart_reminders (visit_key, job_id, alerted_start) VALUES ($1, $2, $3)
       ON CONFLICT (visit_key) DO UPDATE SET alerted_start = EXCLUDED.alerted_start, job_id = EXCLUDED.job_id`,
      [alert.visitKey, alert.jobId, alert.start],
    );
    sent += 1;
  }
  return { ok: true, dryRun: false, flag, alerts, sent,...reportN2AutomationHolds("depart-reminder",held) };
}
