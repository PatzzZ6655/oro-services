import {assertLegacyWorkflowJob} from "@/lib/platform/workflow/legacy-fence";
import { openN2Runtime,assertN2CalendarJob } from "@/lib/platform/cutover/n2-runtime";
import "server-only";
import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { assertShadowBranch, platformDatabaseDecision } from "@/lib/platform/automations/types";
import { applyPlatformMigrations } from "@/lib/platform/parallel/migrate";
import { confirmBooking, insertChase, nextStepView, type ChaseContact, type ChaseStep } from "@/lib/job-status/chase";
import { shadowVisitPlan } from "@/lib/job-status/keys";
import { applyCalendarPlan, realCalendarEventId } from "@/lib/platform/calendar/write";

export async function openChaseQuery(): Promise<{ query: Query; branch: string } | { note: string }> {
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  const decision = platformDatabaseDecision(url);
  if (decision === "missing") return { note: "The test database is not connected." };
  if (decision === "refused") return { note: "Refusing the production database." };
  const sql = neon(databaseConnectionString(url));
  const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
  const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
  const branch = found[0]?.branch ?? "";
  assertShadowBranch(branch);
  await applyPlatformMigrations(query, branch);
  return { query, branch };
}

export async function saveChase(query: Query, input: {
  jobId: string;
  step: 1 | 2 | 3;
  status: string;
  phone: string;
  tenantName: string;
  address: string;
  brand: string;
}): Promise<{ id: string; nextStatus: string; sends: false }> {
  const row = insertChase(input);
  await query(row.text, row.params);
  return { id: row.id, nextStatus: row.nextStatus, sends: false };
}

export async function loadChase(query: Query, id: string): Promise<ChaseContact | null> {
  const rows = await query<{
    job_id: string;
    step: number;
    status_snapshot: string | null;
    phone: string | null;
    tenant_name: string | null;
    address: string | null;
    brand: string | null;
    pm_email: string | null;
    thread_id: string | null;
    subject: string | null;
    flow: string | null;
  }>(
    `SELECT job_id, step, status_snapshot, phone, tenant_name, address, brand, pm_email, thread_id, subject, flow
     FROM platform.tenant_chases WHERE id = $1 AND stopped_at IS NULL`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    jobId: row.job_id,
    step: row.step,
    statusSnapshot: row.status_snapshot ?? "",
    phone: row.phone ?? "",
    tenantName: row.tenant_name ?? "",
    address: row.address ?? "",
    brand: row.brand ?? "",
    pmEmail: row.pm_email ?? "",
    threadId: row.thread_id ?? "",
    subject: row.subject ?? "",
    emergency: row.flow === "emergency",
  };
}

/** Records the booked time and the same shadow calendar plan the schedule flow would use. Google is not written. */
export async function storeBooking(query: Query, chaseId: string, start: string, address: string, business: "emoro" | "emporo" = "emoro", jobId = ""): Promise<ReturnType<typeof confirmBooking> & { calendarPlan: ReturnType<typeof shadowVisitPlan> }> {
  if(jobId)await assertLegacyWorkflowJob(query,{jobId,business});
  const n2=await openN2Runtime(query);
  if(n2){if(!jobId)throw Error("N2 runtime hold: job identity required");await assertN2CalendarJob(n2,{jobId,business})}
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(start.trim());
  const existing = jobId
    ? await query<{ google_calendar_event_id: string | null; business: string | null; status: string | null }>(`SELECT google_calendar_event_id, business, status FROM platform.jobs WHERE notion_id = $1`, [jobId]).catch(() => [])
    : [];
  const company = existing[0]?.business === "emporo" || existing[0]?.business === "emoro" ? existing[0].business : business;
  const booked = confirmBooking({ address, start, status: existing[0]?.status ?? "", business: company });
  const plan = shadowVisitPlan({
    id: jobId || chaseId,
    business: company,
    address,
    date: match?.[1] ?? "",
    time: match?.[2] ?? "",
    eventId: realCalendarEventId(existing[0]?.google_calendar_event_id ?? ""),
  });
  const chasePhones = await query<{ phone: string | null }>(`SELECT phone FROM platform.tenant_chases WHERE id = $1`, [chaseId]).catch(() => []);
  const tenantPhones = jobId
    ? await query<{ phone: string | null }>(`SELECT phone FROM platform.job_tenants WHERE job_id = $1`, [jobId]).catch(() => [])
    : [];
  const phone = [...chasePhones, ...tenantPhones].map((item) => item.phone ?? "").filter(Boolean).join(",");
  const written = await applyCalendarPlan({ ...plan.payload, phone },fetch,process.env,query,{jobId,business:company});
  if(written.action==="failed")throw Error("Calendar could not be verified; booking not recorded.");
  if (jobId && written.eventId && written.action !== "skipped") {
    await query(`UPDATE platform.jobs SET google_calendar_event_id = $2, scheduled_at = $3 WHERE notion_id = $1`, [jobId, written.eventId, start]).catch(() => []);
  }
  await query(
    `UPDATE platform.tenant_chases
     SET stopped_at = now(), booked_start = $2, intended_status = $3, calendar_plan = $4, when_date = $5, when_time = $6, all_day = false
     WHERE id = $1 AND stopped_at IS NULL`,
    [chaseId, start, booked.status, JSON.stringify(plan), match?.[1] ?? "", match?.[2] ?? ""],
  );
  return { ...booked, calendar: { ...booked.calendar, title: plan.summary || booked.calendar.title }, calendarPlan: plan };
}

export async function storeNextStep(query: Query, chase: ChaseContact, chaseId: string): Promise<{ nextStatus: string; sends: false }> {
  const view = nextStepView(chase);
  if (view.kind === "sms") {
    const row = insertChase({
      jobId: chase.jobId,
      step: 2,
      status: chase.statusSnapshot,
      phone: chase.phone,
      tenantName: chase.tenantName,
      address: chase.address,
      brand: chase.brand,
      pmEmail: chase.pmEmail,
      threadId: chase.threadId,
      subject: chase.subject,
    });
    await query(row.text, row.params);
    await query(`UPDATE platform.tenant_chases SET stopped_at = now() WHERE id = $1`, [chaseId]);
    return { nextStatus: view.nextStatus, sends: false };
  }
  await query(
    `UPDATE platform.tenant_chases SET stopped_at = now(), intended_status = $2, step = 3, next_status = $2 WHERE id = $1`,
    [chaseId, view.nextStatus],
  );
  return { nextStatus: view.nextStatus, sends: false as const };
}

export function chaseStep(value: number): ChaseStep {
  if (value === 2) return 2;
  if (value === 3) return 3;
  return 1;
}
