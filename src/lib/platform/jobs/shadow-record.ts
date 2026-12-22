import { mapStatus } from "@/lib/job-status/map";
import { applyCalendarPlan } from "@/lib/platform/calendar/write";
import { jobDetailStoredText, type JobDetails } from "@/lib/jobs-app/job-details";
import { planVisitMail, planVisitSteps, cleanVisitPlace, type JobVisit, type VisitMail } from "@/lib/platform/jobs/visits";
import { syncJobTime, type JobClock, type TimeKind, type TimeSync } from "@/lib/job-status/times";
import { assertShadowBranch, productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { hiddenEmail, hiddenName, hiddenPhone, type JobFields } from "@/lib/platform/jobs/edit";
import type { SampleJob } from "@/lib/platform-jobs/sample";
import type { Query } from "@/lib/jobs/queries";
import { createdAtForOwnJob, keepJobCreatedAtSql } from "@/lib/platform/jobs/created-at";
import { compactNotionId, loadNativeBackupPages } from "@/lib/platform/cutover/native-copy";

export type JobAudit = {
  jobId: string;
  business: string;
  who: string;
  what: string;
  reason: string;
  before: string;
  after: string;
};

export type StoredJob = JobFields & { id: string; address: string };

type SaveJob = JobAudit & {
  title: string;
  address: string;
  fields: JobFields;
  priority: string;
  contactState: SampleJob["contactState"];
  rework: boolean;
  scheduledEnd: string;
  calendarEventId: string;
  emailThreadId: string;
  pmEmail: string;
  propertyId: string;
  visits?: JobVisit[];
  notify?: boolean;
  ccPm?: boolean;
  details?: JobDetails;
};

const ensureSql = [
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS address text`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS amount_ex_gst numeric(12, 2)`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS email_msg_id text`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS last_schedule_emailed text`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS edited_at timestamptz`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS status_main text`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS status_sub text`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS status_raw text`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS needs_follow_up boolean NOT NULL DEFAULT false`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS contact_party text NOT NULL DEFAULT 'tenant'`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS emergency boolean NOT NULL DEFAULT false`,
  `CREATE TABLE IF NOT EXISTS platform.job_tenants (
      id text PRIMARY KEY,
      job_id text NOT NULL,
      business text NOT NULL,
      name text NOT NULL,
      phone text,
      email text
    )`,
  `CREATE TABLE IF NOT EXISTS platform.job_edits (
      id text PRIMARY KEY,
      job_id text NOT NULL,
      business text NOT NULL,
      actor text NOT NULL,
      action text NOT NULL,
      reason text NOT NULL,
      before_text text NOT NULL,
      after_text text NOT NULL,
      at timestamptz NOT NULL DEFAULT now()
    )`,
];

async function guard(query: Query | null, branchId: string): Promise<{ ok: true; query: Query } | { ok: false; reason: string }> {
  if (!query) return { ok: false, reason: "The test database is not connected. This is a preview only." };
  if (branchId.includes(productionBranchId)) return { ok: false, reason: "Refusing the production database." };
  try {
    assertShadowBranch(branchId);
  } catch {
    return { ok: false, reason: "Shadow runs only use the platform test branch." };
  }
  if (branchId !== testBranchId) return { ok: false, reason: "Shadow runs only use the platform test branch." };
  for (const statement of ensureSql) await query(statement);
  return { ok: true, query };
}

function amountParam(value: string): string | null {
  return value.trim() ? value.trim() : null;
}

/** Notion rows fill the platform only while nobody has edited that job here. */
export async function importUneditedJobs(jobs: readonly SampleJob[], query: Query | null, branchId: string): Promise<{ ok: boolean; reason: string }> {
  const guarded = await guard(query, branchId);
  if (!guarded.ok) return guarded;
  const backupPages = await loadNativeBackupPages(guarded.query);
  const nativeIds = new Set(
    (await guarded.query<{ notion_id: string }>(`SELECT notion_id FROM platform.jobs WHERE native_source = 'native'`).catch(() => []))
      .map((row) => compactNotionId(row.notion_id))
      .filter(Boolean),
  );
  for (const job of jobs) {
    const jobKey = compactNotionId(job.id);
    if (jobKey && (backupPages.has(jobKey) || nativeIds.has(jobKey))) continue;
    if (job.propertyId && job.address && job.address !== "No address") {
      await guarded.query(
        `INSERT INTO platform.properties (notion_id, business, address)
         VALUES ($1, $2, $3)
         ON CONFLICT (notion_id) DO UPDATE SET address = EXCLUDED.address`,
        [job.propertyId, job.business, job.address],
      );
    }
    const amount = job.invoice?.amountExGst ? job.invoice.amountExGst.toFixed(2) : job.quote?.amountExGst ? job.quote.amountExGst.toFixed(2) : null;
    const createdAt = await createdAtForOwnJob(job.id);
    await guarded.query(
      `INSERT INTO platform.jobs (
         notion_id, business, title, description, status, priority, contact_state, property_id,
         scheduled_at, scheduled_end, address, amount_ex_gst, google_calendar_event_id, email_thread_id,
         email_msg_id, last_schedule_emailed, schedule_recipient, rework, keys_returned, notion_created_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8,
         $9, $10, $11, $12, $13, $14,
         '', '', $15, $16, $17, $18::timestamptz
       )
       ON CONFLICT (notion_id) DO UPDATE SET
         title = EXCLUDED.title,
         description = EXCLUDED.description,
         status = EXCLUDED.status,
         priority = EXCLUDED.priority,
         contact_state = EXCLUDED.contact_state,
         property_id = EXCLUDED.property_id,
         scheduled_at = EXCLUDED.scheduled_at,
         scheduled_end = EXCLUDED.scheduled_end,
         address = EXCLUDED.address,
         amount_ex_gst = EXCLUDED.amount_ex_gst,
         google_calendar_event_id = EXCLUDED.google_calendar_event_id,
         email_thread_id = EXCLUDED.email_thread_id,
         schedule_recipient = EXCLUDED.schedule_recipient,
         rework = EXCLUDED.rework,
         keys_returned = EXCLUDED.keys_returned,
         ${keepJobCreatedAtSql}
       WHERE platform.jobs.edited_at IS NULL`,
      [
        job.id,
        job.business,
        job.title || job.address || "Untitled job",
        job.description,
        job.notionStatus === "No status" ? "" : job.notionStatus,
        job.priority,
        job.contactState,
        job.propertyId || null,
        job.scheduledStart || job.scheduledOn,
        job.scheduledEnd || "",
        job.address === "No address" ? "" : job.address,
        amount,
        job.calendarEventId || "",
        job.emailThreadId || "",
        job.pmEmail.includes("@") ? job.pmEmail : "",
        job.rework,
        job.keysReturned,
        createdAt,
      ],
    );
    await guarded.query(
      `UPDATE platform.jobs SET notion_created_at = $2::timestamptz WHERE notion_id = $1 AND notion_created_at IS NULL`,
      [job.id, createdAt],
    );
    await guarded.query(
      `DELETE FROM platform.job_tenants
       WHERE job_id = $1
         AND NOT EXISTS (SELECT 1 FROM platform.jobs WHERE notion_id = $1 AND edited_at IS NOT NULL)`,
      [job.id],
    );
    const tenantName = hiddenName(job.tenantName) ? "" : job.tenantName.trim();
    const tenantPhone = hiddenPhone(job.tenantPhone) ? "" : job.tenantPhone.trim();
    const tenantEmail = hiddenEmail(job.tenantEmail) ? "" : job.tenantEmail.trim();
    if (tenantName || tenantPhone || tenantEmail) {
      await guarded.query(
        `INSERT INTO platform.job_tenants (id, job_id, business, name, phone, email)
         SELECT gen_random_uuid()::text, $1, $2, $3, $4, $5
         WHERE NOT EXISTS (SELECT 1 FROM platform.jobs WHERE notion_id = $1 AND edited_at IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM platform.job_tenants WHERE job_id = $1)`,
        [job.id, job.business, tenantName, tenantPhone, tenantEmail],
      );
    }
    const raw = job.notionStatus === "No status" ? "" : job.notionStatus;
    const mapped = mapStatus(raw);
    await guarded.query(
      `UPDATE platform.jobs SET status_main = $2, status_sub = $3, status_raw = $4 WHERE notion_id = $1`,
      [job.id, mapped?.main ?? "", mapped?.sub ?? raw, raw],
    );
  }
  return { ok: true, reason: "Notion was imported. Later edits stay on the platform." };
}

export async function loadEditedJobs(query: Query): Promise<StoredJob[]> {
  const rows = await query<{
    id: string;
    status: string | null;
    description: string | null;
    booked: string | null;
    amount: string | null;
    address: string | null;
    name: string | null;
    phone: string | null;
    email: string | null;
  }>(
    `SELECT j.notion_id AS id, j.status, j.description, j.scheduled_at AS booked, j.amount_ex_gst::text AS amount, j.address,
            t.name, t.phone, t.email
     FROM platform.jobs j
     LEFT JOIN platform.job_tenants t ON t.job_id = j.notion_id
     WHERE j.edited_at IS NOT NULL`,
  );
  const byId = new Map<string, StoredJob>();
  for (const row of rows) {
    if (byId.has(row.id)) continue;
    byId.set(row.id, {
      id: row.id,
      status: row.status ?? "",
      booked: row.booked ?? "",
      description: row.description ?? "",
      tenantName: row.name ?? "",
      tenantPhone: row.phone ?? "",
      tenantEmail: row.email ?? "",
      amount: row.amount ?? "",
      address: row.address ?? "",
      keyCollectDate: "",
      keyCollectTime: "",
      keyReturnDate: "",
      keyReturnTime: "",
      waitingDate: "",
      waitingTime: "",
    });
  }
  return [...byId.values()];
}

/** Edited platform rows replace the imported Notion copy. Unedited jobs stay as imported. */
export function applyStoredJobs(jobs: readonly SampleJob[], stored: readonly StoredJob[]): SampleJob[] {
  const byId = new Map(stored.map((row) => [row.id, row]));
  return jobs.map((job) => {
    const saved = byId.get(job.id);
    if (!saved) return job;
    const amount = Number(saved.amount);
    return {
      ...job,
      address: saved.address || job.address,
      notionStatus: saved.status || job.notionStatus,
      description: saved.description,
      scheduledStart: saved.booked || job.scheduledStart,
      scheduledOn: saved.booked ? saved.booked.slice(0, 10) : job.scheduledOn,
      tenantName: saved.tenantName,
      tenantPhone: saved.tenantPhone,
      tenantEmail: saved.tenantEmail,
      invoice: job.invoice && Number.isFinite(amount) && saved.amount ? { ...job.invoice, amountExGst: amount } : job.invoice,
    };
  });
}

/** Saves the platform job and an audit row. Notion is not written. A changed time also plans a shadow calendar event and a draft. */
export async function recordJobEdit(row: SaveJob, query: Query | null, branchId: string): Promise<{ recorded: boolean; reason: string; drafts?: TimeSync[]; mail?: VisitMail | null }> {
  const guarded = await guard(query, branchId);
  if (!guarded.ok) return { recorded: false, reason: guarded.reason };
  const previous = await readStoredTimes(guarded.query, row.jobId);
  const createdAt = await createdAtForOwnJob(row.jobId);
  await guarded.query(
    `INSERT INTO platform.jobs (
       notion_id, business, title, description, status, priority, contact_state,
       scheduled_at, scheduled_end, address, amount_ex_gst, google_calendar_event_id,
       email_thread_id, schedule_recipient, rework, keys_returned, edited_at, notion_created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, false, now(), $16::timestamptz)
     ON CONFLICT (notion_id) DO UPDATE SET
       description = EXCLUDED.description,
       status = EXCLUDED.status,
       scheduled_at = EXCLUDED.scheduled_at,
       address = EXCLUDED.address,
       amount_ex_gst = EXCLUDED.amount_ex_gst,
       edited_at = now(),
       ${keepJobCreatedAtSql}`,
    [
      row.jobId,
      row.business,
      row.title || row.address || "Untitled job",
      row.fields.description,
      row.fields.status,
      row.priority,
      row.contactState,
      row.fields.booked,
      row.scheduledEnd,
      row.address,
      amountParam(row.fields.amount),
      row.calendarEventId,
      row.emailThreadId,
      row.pmEmail.includes("@") ? row.pmEmail : "",
      row.rework,
      createdAt,
    ],
  );
  await guarded.query(`DELETE FROM platform.job_tenants WHERE job_id = $1`, [row.jobId]);
  if (row.fields.tenantName || row.fields.tenantPhone || row.fields.tenantEmail) {
    await guarded.query(
      `INSERT INTO platform.job_tenants (id, job_id, business, name, phone, email)
       VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5)`,
      [row.jobId, row.business, row.fields.tenantName, row.fields.tenantPhone, row.fields.tenantEmail],
    );
  }
  const drafts = await writeJobTimes(guarded.query, row, previous);
  if (row.details) {
    await guarded.query(
      `UPDATE platform.jobs SET detail_area = $2, detail_time = $3, detail_visits = $4 WHERE notion_id = $1`,
      [row.jobId, row.details.area, jobDetailStoredText(row.details.time), jobDetailStoredText(row.details.visits)],
    ).catch(() => []);
  }
  const mail = row.visits ? await saveJobVisits(guarded.query, row, previous, drafts) : null;
  await guarded.query(
    `INSERT INTO platform.job_edits (id, job_id, business, actor, action, reason, before_text, after_text)
     VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7)`,
    [row.jobId, row.business, row.who, row.what, row.reason, row.before, row.after],
  );
  const prepared = drafts.filter((item) => item.effect !== "keep");
  const extra = prepared.length ? " A time change prepared a draft. Nothing was sent." : "";
  return { recorded: true, reason: `Saved on the test branch only. Notion was not changed.${extra}`, drafts: prepared, ...(row.visits ? { mail } : {}) };
}

async function saveJobVisits(query: Query, row: SaveJob, previous: StoredTimes | undefined, drafts: TimeSync[]): Promise<VisitMail | null> {
  const business = row.business === "emporo" ? "emporo" : "emoro";
  const next = (row.visits ?? []).map((visit) => ({ ...visit, place: cleanVisitPlace(visit.place), date: visit.date.trim(), time: visit.time.trim() }));
  const stored = await query<{ id: string; position: number | string; visit_date: string | null; visit_time: string | null; place: string | null; event_id: string | null }>(
    `SELECT id, position, visit_date, visit_time, place, event_id FROM platform.job_visits WHERE job_id = $1 ORDER BY position`,
    [row.jobId],
  ).catch(() => []);
  const beforeExtras: JobVisit[] = stored.filter((item) => Number(item.position) > 1).map((item) => ({
    id: item.id,
    date: item.visit_date ?? "",
    time: item.visit_time ?? "",
    place: cleanVisitPlace(item.place ?? ""),
    eventId: item.event_id ?? "",
  }));
  const steps = planVisitSteps({
    before: beforeExtras,
    next: next.slice(1),
    business,
    address: row.address,
    jobId: row.jobId,
    phone: row.fields.tenantPhone,
  });
  const eventIds = new Map(beforeExtras.map((visit) => [visit.id, visit.eventId]));
  for (const step of steps) {
    if (step.change === "keep" || !step.payload) continue;
    const written = await applyCalendarPlan(step.payload);
    if (step.change === "delete") {
      eventIds.set(step.id, "");
      continue;
    }
    if (written.eventId && written.action !== "skipped" && written.action !== "failed") eventIds.set(step.id, written.eventId);
  }
  await query(`DELETE FROM platform.job_visits WHERE job_id = $1`, [row.jobId]).catch(() => []);
  const work = drafts.find((item) => item.kind === "work");
  const visit1Event = work && work.effect !== "keep" && work.eventId ? work.eventId : previous?.google_calendar_event_id || row.calendarEventId;
  for (let index = 0; index < next.length; index += 1) {
    const visit = next[index];
    if (!visit || !visit.date) continue;
    const eventId = index === 0 ? visit1Event : eventIds.get(visit.id) || visit.eventId;
    await query(
      `INSERT INTO platform.job_visits (id, job_id, position, visit_date, visit_time, place, event_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [visit.id || `visit-${index + 1}`, row.jobId, index + 1, visit.date, visit.time, visit.place, eventId],
    ).catch(() => []);
  }
  const beforeFirst: JobVisit[] = previous?.scheduled_at?.trim()
    ? [{ id: "visit-1", date: previous.scheduled_at.slice(0, 10), time: previous.scheduled_at.includes("T") ? previous.scheduled_at.slice(11, 16) : "", place: "", eventId: previous.google_calendar_event_id ?? "" }]
    : [];
  const firstName = row.fields.tenantName.trim().split(/\s+/)[0] || "there";
  return planVisitMail({
    before: [...beforeFirst, ...beforeExtras],
    next,
    business,
    address: row.address,
    greeting: firstName,
    tenantEmail: row.fields.tenantEmail,
    pmEmail: row.pmEmail,
    description: row.fields.description,
    ccPm: row.ccPm === true,
    notify: row.notify === true,
  });
}

type StoredTimes = {
  scheduled_at: string | null;
  google_calendar_event_id: string | null;
  key_collect_date: string | null;
  key_collect_time: string | null;
  key_collect_event_id: string | null;
  key_return_date: string | null;
  key_return_time: string | null;
  key_return_event_id: string | null;
  waiting_follow_date: string | null;
  waiting_follow_time: string | null;
  waiting_event_id: string | null;
  email_thread_id: string | null;
};

async function readStoredTimes(query: Query, jobId: string): Promise<StoredTimes | undefined> {
  const found = await query<StoredTimes>(
    `SELECT scheduled_at, google_calendar_event_id, key_collect_date, key_collect_time, key_collect_event_id,
            key_return_date, key_return_time, key_return_event_id, waiting_follow_date, waiting_follow_time,
            waiting_event_id, email_thread_id
     FROM platform.jobs WHERE notion_id = $1`,
    [jobId],
  ).catch(() => []);
  return found[0];
}

async function writeJobTimes(query: Query, row: SaveJob, current: StoredTimes | undefined): Promise<TimeSync[]> {
  const before: JobClock = {
    work: current?.scheduled_at ?? "",
    collectDate: current?.key_collect_date ?? "",
    collectTime: current?.key_collect_time ?? "",
    returnDate: current?.key_return_date ?? "",
    returnTime: current?.key_return_time ?? "",
    waitingDate: current?.waiting_follow_date ?? "",
    waitingTime: current?.waiting_follow_time ?? "",
    workEventId: current?.google_calendar_event_id ?? row.calendarEventId,
    collectEventId: current?.key_collect_event_id ?? "",
    returnEventId: current?.key_return_event_id ?? "",
    waitingEventId: current?.waiting_event_id ?? "",
  };
  const next: JobClock = {
    ...before,
    work: row.fields.booked,
    collectDate: row.fields.keyCollectDate,
    collectTime: row.fields.keyCollectTime,
    returnDate: row.fields.keyReturnDate,
    returnTime: row.fields.keyReturnTime,
    waitingDate: row.fields.waitingDate,
    waitingTime: row.fields.waitingTime,
  };
  const business = row.business === "emporo" ? "emporo" : "emoro";
  const subject = current?.email_thread_id || row.emailThreadId ? `Repair Request At ${row.address}` : `Repair Request At ${row.address}`;
  const plans = (["work", "collect", "return", "waiting"] as TimeKind[]).map((kind) => syncJobTime({
    kind,
    before,
    next,
    jobId: row.jobId,
    business,
    address: row.address,
    subject,
    threadId: current?.email_thread_id || row.emailThreadId,
    pmEmail: row.pmEmail,
    tenantEmail: row.fields.tenantEmail,
  }));
  for (const plan of plans) {
    if (plan.effect !== "move" || !plan.calendar) continue;
    const written = await applyCalendarPlan({ ...plan.calendar.payload, phone: row.fields.tenantPhone });
    if (written.eventId && written.action !== "skipped" && written.action !== "failed") plan.eventId = written.eventId;
  }
  const work = plans.find((item) => item.kind === "work");
  const collect = plans.find((item) => item.kind === "collect");
  const back = plans.find((item) => item.kind === "return");
  const waiting = plans.find((item) => item.kind === "waiting");
  await query(
    `UPDATE platform.jobs SET
       key_collect_date = $2, key_collect_time = $3, key_collect_event_id = $4,
       key_return_date = $5, key_return_time = $6, key_return_event_id = $7,
       waiting_follow_date = $8, waiting_follow_time = $9, waiting_event_id = $10,
       waiting_calendar_plan = $11, google_calendar_event_id = CASE WHEN $12 = '' THEN google_calendar_event_id ELSE $12 END
     WHERE notion_id = $1`,
    [
      row.jobId,
      next.collectDate,
      next.collectTime,
      collect?.eventId ?? "",
      next.returnDate,
      next.returnTime,
      back?.eventId ?? "",
      next.waitingDate,
      next.waitingTime,
      waiting?.eventId ?? "",
      JSON.stringify(waiting?.calendar ?? null),
      work?.eventId ?? "",
    ],
  ).catch(() => []);
  for (const plan of plans) {
    if (plan.effect === "keep" || plan.kind === "work") continue;
    const flow = plan.kind === "collect" ? "collect" : plan.kind === "return" ? "return" : "";
    if (!flow) {
      if (plan.effect === "move" || plan.effect === "cancel") {
        await query(`UPDATE platform.jobs SET waiting_reminded_at = NULL WHERE notion_id = $1`, [row.jobId]).catch(() => []);
      }
      continue;
    }
    if (plan.effect === "cancel") {
      await query(`UPDATE platform.tenant_chases SET stopped_at = now() WHERE job_id = $1 AND flow = $2 AND stopped_at IS NULL`, [row.jobId, flow]).catch(() => []);
    } else {
      const [date, time] = plan.after.includes("T") ? plan.after.split("T") : [plan.after, ""];
      await query(
        `UPDATE platform.tenant_chases SET when_date = $3, when_time = $4, asked_at = NULL WHERE job_id = $1 AND flow = $2 AND stopped_at IS NULL`,
        [row.jobId, flow, date, time],
      ).catch(() => []);
    }
  }
  return plans;
}
