import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import {assertLegacyWorkflowJob} from "@/lib/platform/workflow/legacy-fence";
import { openN2Runtime,assertN2CalendarJob } from "@/lib/platform/cutover/n2-runtime";
import { bookingConfirmAllowed } from "@/lib/job-status/book-slot";
import { bookingMail, bookingTargetStatus, replyTargetStatus, selectUniqueVisit, type BookingAction } from "@/lib/job-status/booking-plan";
import { insertChase, nextStepView, type ChaseContact } from "@/lib/job-status/chase";
import { shadowVisitPlan } from "@/lib/job-status/keys";
import { makeCalendarDescription, saveCalendarNotion } from "@/lib/platform/calendar/notion";
import { melbourneDateTime } from "@/lib/platform/calendar/zone";
import { applyCalendarPlan, calendarSyncEnabled, realCalendarEventId } from "@/lib/platform/calendar/write";
import { realSwitchOn } from "@/lib/platform/real-switch";
import { calendarSyncRealJobs, isTestJob, nativeScheduleEmail, passesTestJobGate } from "@/lib/platform/test-job";
import type { Query } from "@/lib/jobs/queries";
import type { JobVisit } from "@/lib/platform/jobs/visits";
import { cleanVisitFor, loadStoredVisits, replaceStoredVisits, scheduleMailAllowed, scopedVisitId, type VisitFor } from "@/lib/job-status/visit-for";
import { planNativeScheduleEmail, scheduleKey } from "@/lib/platform/schedule/native-mail";
import { createdAtForOwnJob, keepJobCreatedAtSql } from "@/lib/platform/jobs/created-at";
import { syncJobScheduledAt } from "@/lib/platform/jobs/schedule-sync-store";

export type BookingWrite = {
  query: Query;
  jobId: string;
  business: "emoro" | "emporo";
  action: BookingAction;
  date: string;
  time: string;
  visitId?: string;
  notify: boolean;
  phone: string;
  currentStatus?: string;
  address: string;
  tenantName: string;
  tenantEmail: string;
  pmEmail: string;
  actor: string;
  threadId?: string;
  visitFor?: VisitFor;
  neighbourEmail?: string;
  mentionTenant?: boolean;
  sendMail?: (mail: { to: string; cc: string; bcc?: string; subject: string; text: string; threadId: string }) => Promise<boolean>;
};

type StoredVisit = { id: string; date: string; time: string; eventId: string; audience: VisitFor; neighbourEmail: string; mentionTenant: boolean };

function clock(time: string): string {
  return /^\d{2}:\d{2}$/.test(time) ? time : "";
}

function stamp(date: string, time: string): string {
  const hour = clock(time);
  return hour ? `${date}T${hour}` : date;
}

async function rows<T>(query: Query, text: string, params: unknown[]): Promise<T[]> {
  return query<T>(text, params);
}

function visitIdMatches(jobId: string, storedId: string, wanted: string): boolean {
  const want = wanted.trim();
  if (!want) return false;
  return storedId === want || scopedVisitId(jobId, storedId) === scopedVisitId(jobId, want);
}

function findVisit<T extends { id: string }>(jobId: string, visits: readonly T[], visitId: string | undefined): T | undefined {
  const wanted = visitId?.trim() ?? "";
  return selectUniqueVisit(visits,wanted,(stored,want)=>visitIdMatches(jobId,stored,want));
}

function siblingEventIds(visits: readonly { id: string; eventId: string }[], exceptId: string, jobEvent: string, firstId: string): string {
  const ids = new Set<string>();
  for (const visit of visits) {
    if (visit.id === exceptId) continue;
    const own = realCalendarEventId(visit.eventId);
    if (own) ids.add(own);
  }
  if (firstId && exceptId !== firstId) {
    const job = realCalendarEventId(jobEvent);
    if (job) ids.add(job);
  }
  return [...ids].join(",");
}

function calendarPayload(plan: Record<string, string>, phone: string, eventId: string, excludeEvents: string, action: "create" | "update" | "delete", keepStyle = false): Record<string, string> {
  return {
    ...plan,
    phone,
    claim: "1",
    excludeEvents,
    ...(eventId ? { event: eventId, action, ...(keepStyle && action === "update" ? { keepStyle: "1" } : {}) } : { action: "create" }),
  };
}

function bookingSaveFailed(calendarUpdated: boolean): { ok: false; message: string; mailed: false; stamp: ""; status: "" } {
  return {
    ok: false,
    mailed: false,
    stamp: "",
    status: "",
    message: calendarUpdated
      ? "The calendar was updated. The booking was not saved. Retry to save the booking. A second calendar event will not be created."
      : "The booking was not saved. Nothing was sent.",
  };
}

/** A reply writes Time Confirming for this stage. It does not book a visit or send a message. */
export async function applyReply(input: { query: Query; jobId: string; business: "emoro" | "emporo"; phone: string; currentStatus?: string }): Promise<{ ok: boolean; message: string; status: string }> {
  try {
    const jobId = input.jobId.trim();
    if (!jobId) return { ok: false, message: "Choose a job.", status: "" };
    const storedPhone = await rows<{ phone: string | null }>(input.query, `SELECT phone FROM platform.job_tenants WHERE job_id = $1`, [jobId]);
    const chasePhone = await rows<{ phone: string | null }>(input.query, `SELECT phone FROM platform.tenant_chases WHERE job_id = $1 ORDER BY recorded_at DESC LIMIT 1`, [jobId]);
    const phone = [...storedPhone, ...chasePhone].map((row) => row.phone ?? "").find((value) => value.trim()) || input.phone;
    if (!passesTestJobGate(phone)) return { ok: false, message: "Read only. Only the test job can be booked. Nothing was saved.", status: "" };
    const existing = await rows<{ status: string | null }>(input.query, `SELECT status FROM platform.jobs WHERE notion_id = $1`, [jobId]);
    const currentStatus = existing[0]?.status?.trim() || input.currentStatus?.trim() || "";
    const next = replyTargetStatus(input.business, currentStatus);
    await rows(input.query, `UPDATE platform.tenant_chases SET stopped_at = now(), intended_status = $2 WHERE job_id = $1 AND stopped_at IS NULL`, [jobId, next || currentStatus]);
    return { ok: true, message: `Reply recorded. Status stays ${currentStatus || "unchanged"} until you confirm it.`, status: "" };
  } catch {
    return { ok: false, message: "The reply was not saved.", status: "" };
  }
}

/** A booking email already went out. A saved time with no email does not count. */
export async function scheduleWasEmailed(query: Query, jobId: string): Promise<boolean> {
  const jobs = await rows<{ mailed: string | null; thread: string | null }>(
    query,
    `SELECT COALESCE(last_schedule_emailed, '') AS mailed, COALESCE(email_thread_id, '') AS thread FROM platform.jobs WHERE notion_id = $1`,
    [jobId],
  );
  if ((jobs[0]?.mailed ?? "").trim() || (jobs[0]?.thread ?? "").trim()) return true;
  const edits = await rows<{ action: string }>(query, `SELECT action FROM platform.job_edits WHERE job_id = $1 AND action = 'schedule-email' LIMIT 1`, [jobId]);
  return edits.length > 0;
}

async function rememberScheduleEmail(query: Query, jobId: string, business: "emoro" | "emporo", actor: string): Promise<void> {
  await rows(query, `UPDATE platform.jobs SET last_schedule_emailed = 'sent' WHERE notion_id = $1`, [jobId]);
  await rows(
    query,
    `INSERT INTO platform.job_edits (id, job_id, business, actor, action, reason, before_text, after_text) VALUES ($1, $2, $3, $4, 'schedule-email', 'Schedule email', '', 'sent')`,
    [crypto.randomUUID(), jobId, business, actor.slice(0, 200)],
  );
}

async function chasePhone(query: Query, jobId: string, fallback: string): Promise<string> {
  const storedPhone = await rows<{ phone: string | null }>(query, `SELECT phone FROM platform.job_tenants WHERE job_id = $1`, [jobId]);
  const chasePhoneRows = await rows<{ phone: string | null }>(query, `SELECT phone FROM platform.tenant_chases WHERE job_id = $1 ORDER BY recorded_at DESC LIMIT 1`, [jobId]);
  return [...storedPhone, ...chasePhoneRows].map((row) => row.phone ?? "").find((value) => value.trim()) || fallback;
}

/** No reply records the next chase step for this stage. It does not send a message or open Schedule. */
export async function advanceChase(input: { query: Query; jobId: string; business: "emoro" | "emporo"; phone: string; currentStatus?: string }): Promise<{ ok: boolean; message: string; status: string }> {
  try {
    return await writeChaseStep(input);
  } catch {
    return { ok: false, message: "The chase step was not saved.", status: "" };
  }
}

async function writeChaseStep(input: { query: Query; jobId: string; business: "emoro" | "emporo"; phone: string; currentStatus?: string }): Promise<{ ok: boolean; message: string; status: string }> {
  const jobId = input.jobId.trim();
  if (!jobId) return { ok: false, message: "Choose a job.", status: "" };
  const phone = await chasePhone(input.query, jobId, input.phone);
  if (!passesTestJobGate(phone)) return { ok: false, message: "Read only. Only the test job can be booked. Nothing was saved.", status: "" };
  const open = await rows<{
    id: string;
    step: number | null;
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
    input.query,
    `SELECT id, step, status_snapshot, phone, tenant_name, address, brand, pm_email, thread_id, subject, flow
     FROM platform.tenant_chases WHERE job_id = $1 AND stopped_at IS NULL ORDER BY recorded_at DESC LIMIT 1`,
    [jobId],
  );
  const row = open[0];
  if (!row) {
    const existing = await rows<{ status: string | null }>(input.query, `SELECT status FROM platform.jobs WHERE notion_id = $1`, [jobId]);
    const current = existing[0]?.status?.trim() || input.currentStatus?.trim() || "";
    const target = replyTargetStatus(input.business, current);
    if (!target || target === current) return { ok: false, message: "This status does not have a chase step.", status: "" };
    const inserted = insertChase({ jobId, step: 1, status: current, phone, tenantName: "", address: "", brand: "" });
    await rows(input.query, inserted.text, inserted.params);
    return { ok: true, message: `Next chase step: ${inserted.nextStatus}. Nothing was sent.`, status: inserted.nextStatus };
  }
  const chase: ChaseContact = {
    jobId,
    step: row.step === 2 ? 2 : row.step === 3 ? 3 : 1,
    statusSnapshot: row.status_snapshot ?? "",
    phone: row.phone ?? phone,
    tenantName: row.tenant_name ?? "",
    address: row.address ?? "",
    brand: row.brand ?? "",
    pmEmail: row.pm_email ?? "",
    threadId: row.thread_id ?? "",
    subject: row.subject ?? "",
    emergency: row.flow === "emergency",
  };
  const view = nextStepView(chase);
  if (view.kind === "sms") {
    const inserted = insertChase({
      jobId,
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
    await rows(input.query, inserted.text, inserted.params);
    await rows(input.query, `UPDATE platform.tenant_chases SET stopped_at = now() WHERE id = $1`, [row.id]);
  } else {
    await rows(
      input.query,
      `UPDATE platform.tenant_chases SET stopped_at = now(), intended_status = $2, step = 3, next_status = $2 WHERE id = $1`,
      [row.id, view.nextStatus],
    );
  }
  return { ok: true, message: `Next chase step: ${view.nextStatus}. Nothing was sent.`, status: view.nextStatus };
}

/** Writes the work calendar for a real job and saves the event id. Status, chase, and email stay unchanged. */
async function syncRealJobCalendar(input: BookingWrite, phone: string): Promise<{ ok: boolean; message: string; mailed: boolean; stamp: string; status: string }> {
  const jobId = input.jobId.trim();
  const quiet = { mailed: false, stamp: "", status: "" };
  let calendarUpdated = false;
  try {
    const existing = await rows<{ google_calendar_event_id: string | null; address: string | null }>(
      input.query,
      `SELECT google_calendar_event_id, address FROM platform.jobs WHERE notion_id = $1`,
      [jobId],
    );
    const visitRows = await rows<{ id: string; event_id: string | null; position: number | string }>(
      input.query,
      `SELECT id, position, event_id FROM platform.job_visits WHERE job_id = $1 ORDER BY position`,
      [jobId],
    );
    const stored = input.action === "add" ? undefined : findVisit(jobId, visitRows, input.visitId);
    if (input.action !== "add" && visitRows.length > 0 && !stored) {
      return { ok: false, ...quiet, message: "Choose a visit. Nothing was saved." };
    }
    const visitEvent = realCalendarEventId(stored?.event_id ?? "");
    const jobEvent = realCalendarEventId(existing[0]?.google_calendar_event_id ?? "");
    const usesJobEvent = stored ? stored.id === visitRows[0]?.id : visitRows.length === 0;
    const eventId = visitEvent || (usesJobEvent ? jobEvent : "");
    const excludeEvents = siblingEventIds(
      visitRows.map((row) => ({ id: row.id, eventId: row.event_id ?? "" })),
      stored?.id ?? "",
      jobEvent,
      visitRows[0]?.id ?? "",
    );
    const address = existing[0]?.address || input.address;
    if (input.action === "cancel") {
      if (eventId) {
        const plan = shadowVisitPlan({ id: jobId, business: input.business, address, date: input.date || "2026-01-01", time: clock(input.time), eventId });
        const removed = await applyCalendarPlan(calendarPayload(plan.payload, phone, eventId, excludeEvents, "delete"),fetch,process.env,input.query,{jobId,business:input.business});
        if (removed.action === "failed") return { ok: false, ...quiet, message: "The calendar event was not removed. The booking was not cancelled. Nothing was sent." };
        if (removed.action !== "skipped") calendarUpdated = true;
      }
    } else {
      const plan = shadowVisitPlan({
        id: jobId,
        business: input.business,
        address,
        date: input.date,
        time: clock(input.time),
        eventId,
        contactName: input.tenantName,
        contactPhone: phone,
      });
      plan.payload.description = makeCalendarDescription(input.tenantName, phone, "");
      const written = await applyCalendarPlan(calendarPayload(plan.payload, phone, eventId, excludeEvents, eventId ? "update" : "create", true),fetch,process.env,input.query,{jobId,business:input.business});
      if (written.action === "failed" || written.action === "skipped" || !written.eventId) {
        return { ok: false, ...quiet, message: "Calendar was not changed. The booking was not saved. Nothing was sent." };
      }
      calendarUpdated = true;
      if (stored?.id) {
        await rows(input.query, `UPDATE platform.job_visits SET event_id = $2, visit_date = $3, visit_time = $4 WHERE id = $1`, [stored.id, written.eventId, input.date, clock(input.time)]);
      } else {
        await rows(
          input.query,
          `INSERT INTO platform.job_visits (id, job_id, position, visit_date, visit_time, place, event_id)
           VALUES ($1, $2, $3, $4, $5, '', $6)
           ON CONFLICT (id) DO UPDATE SET visit_date = EXCLUDED.visit_date, visit_time = EXCLUDED.visit_time, event_id = EXCLUDED.event_id`,
          [`${jobId}-visit-${visitRows.length + 1}`, jobId, visitRows.length + 1, input.date, clock(input.time), written.eventId],
        );
      }
      const stamp = await syncJobScheduledAt(input.query, jobId);
      const first = Boolean(stored && stored.id === visitRows[0]?.id) || (!stored && visitRows.length === 0);
      if (first) {
        await rows(input.query, `UPDATE platform.jobs SET google_calendar_event_id = $2 WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')`, [jobId, written.eventId]);
        const saved = await saveCalendarNotion({ jobId, address, eventId: written.eventId, start: stamp, clear: false });
        if (!saved.ok) return { ok: true, ...quiet, stamp, message: "Calendar updated. Notion was not updated. Nothing was sent." };
      }
      return { ok: true, ...quiet, stamp, message: "Calendar updated. Nothing was sent." };
    }
    if (input.action === "cancel") {
      if (stored?.id) await rows(input.query, `DELETE FROM platform.job_visits WHERE id = $1`, [stored.id]);
      else await rows(input.query, `DELETE FROM platform.job_visits WHERE job_id = $1 OR replace(job_id, '-', '') = replace($1, '-', '')`, [jobId]);
    }
    const stamp = await syncJobScheduledAt(input.query, jobId);
    const first = Boolean(stored && stored.id === visitRows[0]?.id) || (!stored && visitRows.length === 0);
    if (first) {
      await rows(input.query, `UPDATE platform.jobs SET google_calendar_event_id = $2 WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')`, [jobId, input.action === "cancel" ? "" : eventId]);
      const saved = await saveCalendarNotion({ jobId, address, eventId, start: stamp, clear: input.action === "cancel" });
      if (!saved.ok) return { ok: true, ...quiet, stamp, message: "Calendar updated. Notion was not updated. Nothing was sent." };
    }
    return { ok: true, ...quiet, stamp, message: "Calendar updated. Nothing was sent." };
  } catch {
    return bookingSaveFailed(calendarUpdated);
  }
}

/** Saves the visit and the Notion date for a real job. Status and email stay unchanged. */
async function saveRealCalendarBooking(input: BookingWrite, phone: string, verifiedCreatedAt?: string | null): Promise<{ ok: boolean; message: string; mailed: boolean; stamp: string; status: string }> {
  const jobId = input.jobId.trim();
  const quiet = { mailed: false, stamp: "", status: "" };
  let calendarUpdated = false;
  try {
    const existing = await rows<{ google_calendar_event_id: string | null; address: string | null; priority: string | null }>(
      input.query,
      `SELECT google_calendar_event_id, address, priority FROM platform.jobs WHERE notion_id = $1`,
      [jobId],
    );
    const eventId = realCalendarEventId(existing[0]?.google_calendar_event_id ?? "");
    const address = existing[0]?.address || input.address;
    if (input.action === "cancel") {
      if (eventId) {
        const plan = shadowVisitPlan({ id: jobId, business: input.business, address, date: input.date || "2026-01-01", time: clock(input.time), eventId });
        const removed = await applyCalendarPlan({ ...plan.payload, action: "delete", event: eventId, phone },fetch,process.env,input.query,{jobId,business:input.business});
        if (removed.action === "failed") return { ok: false, ...quiet, message: "The calendar event was not removed. The booking was not cancelled. Nothing was sent." };
        if (removed.action !== "skipped") calendarUpdated = true;
      }
      await rows(input.query, `UPDATE platform.jobs SET google_calendar_event_id = '', scheduled_at = '' WHERE notion_id = $1`, [jobId]);
      await rows(input.query, `DELETE FROM platform.job_visits WHERE job_id = $1`, [jobId]);
      const cleared = await saveCalendarNotion({ jobId, address, clear: true });
      const notionNote = cleared.ok ? "" : " Notion was not updated.";
      return { ok: true, ...quiet, message: `The booking was cancelled.${notionNote} Nothing was sent.` };
    }
    const start = melbourneDateTime(input.date, clock(input.time));
    const plan = shadowVisitPlan({
      id: jobId,
      business: input.business,
      address,
      date: input.date,
      time: clock(input.time),
      eventId,
      contactName: input.tenantName,
      contactPhone: phone,
    });
    plan.payload.description = makeCalendarDescription(input.tenantName, phone, existing[0]?.priority ?? "");
    if (eventId) plan.payload.keepStyle = "1";
    const written = await applyCalendarPlan({
      ...plan.payload,
      phone,
      claim: "1",
      ...(eventId ? { event: eventId, action: "update" } : { action: "create" }),
    },fetch,process.env,input.query,{jobId,business:input.business});
    if (written.action === "failed" || written.action === "skipped" || !written.eventId) {
      return { ok: false, ...quiet, message: "Calendar was not changed. The booking was not saved. Nothing was sent." };
    }
    calendarUpdated = true;
    const end = plan.payload.end;
    const bookedCreatedAt = verifiedCreatedAt !== undefined ? verifiedCreatedAt : await createdAtForOwnJob(jobId);
    await rows(
      input.query,
      `INSERT INTO platform.jobs (notion_id, business, title, status, contact_state, scheduled_at, address, google_calendar_event_id, notion_created_at)
       VALUES ($1, $2, $3, '', 'has_contact', $4, $5, $6, $7::timestamptz)
       ON CONFLICT (notion_id) DO UPDATE SET scheduled_at = EXCLUDED.scheduled_at, google_calendar_event_id = EXCLUDED.google_calendar_event_id, address = CASE WHEN EXCLUDED.address <> '' THEN EXCLUDED.address ELSE platform.jobs.address END, ${keepJobCreatedAtSql}`,
      [jobId, input.business, address || "Untitled job", start, address, written.eventId, bookedCreatedAt],
    );
    const ready = await loadStoredVisits(input.query, jobId);
    const audience = ready.columns ? cleanVisitFor(input.visitFor) : "tenant";
    await replaceStoredVisits(input.query, jobId, [{
      id: `${jobId}-visit-1`,
      date: input.date,
      time: clock(input.time),
      eventId: written.eventId,
      audience,
      neighbourEmail: audience === "neighbour" ? (input.neighbourEmail ?? "").trim() : "",
      mentionTenant: audience === "neighbour" && input.mentionTenant === true,
    }], ready.columns);
    await syncJobScheduledAt(input.query, jobId);
    const key = nativeScheduleEmail() ? scheduleKey(start, end) : "";
    const saved = await saveCalendarNotion({ jobId, address, eventId: written.eventId, start, end, scheduleKey: key });
    let mailed = false;
    if (key && input.sendMail) {
      const mailPlan = planNativeScheduleEmail({
        audience,
        business: input.business,
        address,
        tenantNames: [input.tenantName],
        tenantEmails: [input.tenantEmail],
        pmEmail: input.pmEmail,
        neighbourEmail: input.neighbourEmail ?? "",
        mentionTenant: input.mentionTenant === true,
        start,
        end,
        phone,
      });
      if (mailPlan.send) {
        await assertLegacyWorkflowJob(input.query,{jobId,business:input.business});
        mailed = await input.sendMail({ to: mailPlan.to, cc: mailPlan.cc, bcc: mailPlan.bcc, subject: mailPlan.subject, text: mailPlan.text, threadId: "" }).catch(() => false);
      }
    }
    const notionNote = saved.ok ? "" : " Notion was not updated.";
    const emailNote = mailed ? " The schedule email was sent." : " Nothing was sent.";
    return { ok: true, mailed, stamp: start, status: "", message: `The time was saved.${notionNote}${emailNote}` };
  } catch {
    return bookingSaveFailed(calendarUpdated);
  }
}

/** A time is agreed. Stop the chase and leave the status until the visit is saved. */
export async function stopChase(input: { query: Query; jobId: string; phone: string }): Promise<{ ok: boolean; message: string }> {
  try {
    const jobId = input.jobId.trim();
    if (!jobId) return { ok: false, message: "Choose a job." };
    const phone = await chasePhone(input.query, jobId, input.phone);
    if (!passesTestJobGate(phone)) return { ok: false, message: "Read only. Only the test job can be booked. Nothing was saved." };
    await rows(input.query, `UPDATE platform.tenant_chases SET stopped_at = now() WHERE job_id = $1 AND stopped_at IS NULL`, [jobId]);
    return { ok: true, message: "Chase stopped. Enter the time on Schedule." };
  } catch {
    return { ok: false, message: "The chase was not stopped. Nothing was saved." };
  }
}

export async function applyBooking(input: BookingWrite): Promise<{ ok: boolean; message: string; mailed: boolean; stamp: string; status: string }> {
  let calendarUpdated = false;
  try {
    return await writeBooking(input, (updated) => {
      calendarUpdated = updated;
    });
  } catch {
    return bookingSaveFailed(calendarUpdated);
  }
}

async function writeBooking(input: BookingWrite, markCalendar: (updated: boolean) => void): Promise<{ ok: boolean; message: string; mailed: boolean; stamp: string; status: string }> {
  const jobId = input.jobId.trim();
  const dated = /^\d{4}-\d{2}-\d{2}$/.test(input.date);
  if (!jobId || (!dated && input.action !== "cancel")) return { ok: false, message: "Choose a date.", mailed: false, stamp: "", status: "" };
  await assertLegacyWorkflowJob(input.query,{jobId,business:input.business});
  const authority=await openN2Runtime(input.query);
  if(authority)await assertN2CalendarJob(authority,{jobId,business:input.business});
  // Pre-read authoritative identity/date before an external calendar action.
  const verifiedCreatedAt = neonOnlyOn() ? await createdAtForOwnJob(jobId, "", fetch, { query: input.query, business: input.business }) : undefined;
  const storedPhone = await rows<{ phone: string | null }>(input.query, `SELECT phone FROM platform.job_tenants WHERE job_id = $1`, [jobId]);
  const chasePhone = await rows<{ phone: string | null }>(input.query, `SELECT phone FROM platform.tenant_chases WHERE job_id = $1 ORDER BY recorded_at DESC LIMIT 1`, [jobId]);
  const phone = [...storedPhone, ...chasePhone].map((row) => row.phone ?? "").find((value) => value.trim()) || input.phone;
  const gate = bookingConfirmAllowed(phone);
  if (!gate.allowed) {
    if (realSwitchOn(process.env, "calendar") && calendarSyncEnabled()) return saveRealCalendarBooking(input, phone, verifiedCreatedAt);
    if (input.action === "cancel" || !calendarSyncRealJobs() || !calendarSyncEnabled()) {
      return { ok: false, message: gate.note, mailed: false, stamp: "", status: "" };
    }
    return syncRealJobCalendar(input, phone);
  }

  const existing = await rows<{ scheduled_at: string | null; google_calendar_event_id: string | null; address: string | null; status: string | null }>(
    input.query,
    `SELECT scheduled_at, google_calendar_event_id, address, status FROM platform.jobs WHERE notion_id = $1`,
    [jobId],
  );
  const loadedVisits = await loadStoredVisits(input.query, jobId);
  let visits: StoredVisit[] = loadedVisits.visits;
  if (visits.length === 0 && existing[0]?.scheduled_at) {
    const match = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/.exec(existing[0].scheduled_at);
    if (match) visits = [{ id: scopedVisitId(jobId, "visit-1"), date: match[1]!, time: match[2] ?? "", eventId: existing[0].google_calendar_event_id ?? "", audience: "tenant", neighbourEmail: "", mentionTenant: false }];
  }
  const introduced = await scheduleWasEmailed(input.query, jobId);

  const chosen = loadedVisits.columns
    ? {
      audience: cleanVisitFor(input.visitFor),
      neighbourEmail: (input.neighbourEmail ?? "").trim(),
      mentionTenant: input.mentionTenant === true,
    }
    : { audience: "tenant" as const, neighbourEmail: "", mentionTenant: false };
  if (loadedVisits.columns && input.action !== "cancel" && chosen.audience === "neighbour" && !chosen.neighbourEmail.includes("@")) {
    return { ok: false, message: "Enter the neighbour email.", mailed: false, stamp: "", status: "" };
  }
  const wantedVisit = input.action === "add" ? "" : (input.visitId ?? "").trim();
  if (input.action !== "add" && visits.length > 0 && !findVisit(jobId, visits, wantedVisit)) {
    return { ok: false, message: "Choose a visit. Nothing was saved.", mailed: false, stamp: "", status: "" };
  }
  const target = input.action === "add" ? undefined : findVisit(jobId, visits, wantedVisit);
  let next: StoredVisit[] = visits;
  if (input.action === "book" || input.action === "change") {
    const current = target ?? { id: scopedVisitId(jobId, "visit-1"), date: "", time: "", eventId: existing[0]?.google_calendar_event_id ?? "", audience: "tenant" as const, neighbourEmail: "", mentionTenant: false };
    const updated = { ...current, id: scopedVisitId(jobId, current.id || "visit-1"), date: input.date, time: input.time || "", ...chosen };
    next = visits.length === 0 ? [updated] : visits.map((visit) => visit.id === updated.id || visitIdMatches(jobId, visit.id, updated.id) ? updated : visit);
    if (!next.some((visit) => visit.id === updated.id)) next = [updated, ...visits];
  } else if (input.action === "add") {
    next = [...visits, { id: scopedVisitId(jobId, `visit-${visits.length + 1}-${crypto.randomUUID().slice(0, 8)}`), date: input.date, time: input.time || "", eventId: "", ...chosen }];
  } else {
    const remove = target ?? visits[0];
    next = remove ? visits.filter((visit) => visit.id !== remove.id) : [];
  }

  const platformStatus = existing[0]?.status?.trim() || "";
  const shownStatus = input.currentStatus?.trim() || "";
  const status = bookingTargetStatus(input.business, input.action, next.length, shownStatus || platformStatus);
  const stored = platformStatus;
  const address = existing[0]?.address || input.address;
  const jobEvent = existing[0]?.google_calendar_event_id ?? "";
  const changed = input.action === "cancel"
    ? (target ?? visits[0])
    : input.action === "add"
      ? next[next.length - 1]
      : next.find((visit) => target && visitIdMatches(jobId, visit.id, target.id)) ?? (visits.length <= 1 ? next[0] : undefined);
  if (changed && input.action !== "cancel") {
    const firstId = visits[0]?.id ?? changed.id;
    const legacySingle = visits.length <= 1;
    const ownEvent = realCalendarEventId(changed.eventId);
    const eventId = ownEvent || ((legacySingle || visitIdMatches(jobId, changed.id, firstId)) ? realCalendarEventId(jobEvent) : "");
    const excludeEvents = siblingEventIds(visits, changed.id, jobEvent, firstId);
    const plan = shadowVisitPlan({
      id: jobId,
      business: input.business,
      address,
      date: changed.date,
      time: clock(changed.time),
      eventId,
    });
    const written = await applyCalendarPlan(calendarPayload(plan.payload, phone, eventId, excludeEvents, eventId ? "update" : "create"),fetch,process.env,input.query,{jobId,business:input.business});
    if (written.action === "failed") {
      return { ok: false, message: "The calendar was not updated. The booking was not saved. Nothing was sent.", mailed: false, stamp: "", status: "" };
    }
    if (written.action !== "skipped") markCalendar(true);
    if (written.eventId) changed.eventId = written.eventId;
  }
  if (input.action === "cancel") {
    const firstId = visits[0]?.id ?? "";
    const cancelTarget = target ?? visits[0];
    const ownEvent = realCalendarEventId(cancelTarget?.eventId ?? "");
    const cancelEvent = ownEvent || ((visits.length <= 1 || (cancelTarget && visitIdMatches(jobId, cancelTarget.id, firstId))) ? realCalendarEventId(jobEvent) : (next.length === 0 ? realCalendarEventId(jobEvent) : ""));
    if (cancelEvent) {
      const excludeEvents = siblingEventIds(visits, cancelTarget?.id ?? "", jobEvent, firstId);
      const plan = shadowVisitPlan({ id: jobId, business: input.business, address, date: cancelTarget?.date || input.date || "2026-01-01", time: clock(cancelTarget?.time || input.time), eventId: cancelEvent });
      const removed = await applyCalendarPlan(calendarPayload(plan.payload, phone, cancelEvent, excludeEvents, "delete"),fetch,process.env,input.query,{jobId,business:input.business});
      if (removed.action === "failed") {
        return { ok: false, message: "The calendar event was not removed. The booking was not cancelled. Nothing was sent.", mailed: false, stamp: "", status: "" };
      }
      if (removed.action !== "skipped") markCalendar(true);
    }
  }

  const first = next[0];
  const scheduled = first ? stamp(first.date, first.time) : "";
  const title = address || "Untitled job";
  const visitCreatedAt = verifiedCreatedAt !== undefined ? verifiedCreatedAt : await createdAtForOwnJob(jobId);
  await rows(input.query, `
    INSERT INTO platform.jobs (notion_id, business, title, status, contact_state, scheduled_at, address, notion_created_at)
    VALUES ($1, $2, $3, $4, 'has_contact', $5, $6, $7::timestamptz)
    ON CONFLICT (notion_id) DO UPDATE SET
      status = CASE WHEN $4 <> '' THEN EXCLUDED.status ELSE platform.jobs.status END,
      scheduled_at = EXCLUDED.scheduled_at,
      address = CASE WHEN EXCLUDED.address <> '' THEN EXCLUDED.address ELSE platform.jobs.address END,
      edited_at = now(),
      ${keepJobCreatedAtSql}`, [jobId, input.business, title, stored, scheduled, address, visitCreatedAt]);
  await replaceStoredVisits(input.query, jobId, next, loadedVisits.columns);
  await syncJobScheduledAt(input.query, jobId);
  if (next.length === 0) {
    await rows(input.query, `UPDATE platform.jobs SET google_calendar_event_id = '' WHERE notion_id = $1`, [jobId]);
  } else if (first?.eventId) {
    await rows(input.query, `UPDATE platform.jobs SET google_calendar_event_id = $2 WHERE notion_id = $1`, [jobId, first.eventId]);
  }
  if (!isTestJob(phone)) {
    if (next.length === 0) {
      await saveCalendarNotion({ jobId, address, clear: true });
    } else if (first?.eventId) {
      const start = melbourneDateTime(first.date, clock(first.time));
      const end = shadowVisitPlan({ id: jobId, business: input.business, address, date: first.date, time: clock(first.time), eventId: first.eventId }).payload.end;
      const key = nativeScheduleEmail() ? scheduleKey(start, end) : "";
      await saveCalendarNotion({ jobId, address, eventId: first.eventId, start, end, scheduleKey: key });
    }
  }

  if (input.action !== "cancel") {
    await rows(input.query, `UPDATE platform.tenant_chases SET stopped_at = now(), booked_start = $2 WHERE job_id = $1 AND stopped_at IS NULL`, [jobId, scheduled]);
  }

  const actionName = input.action === "add" ? "add-visit" : input.action;
  await rows(
    input.query,
    `INSERT INTO platform.job_edits (id, job_id, business, actor, action, reason, before_text, after_text)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [crypto.randomUUID(), jobId, input.business, input.actor.slice(0, 200), actionName, "Booking panel", visits.map((visit) => `${visit.date} ${visit.time}`).join("; "), next.map((visit) => `${visit.date} ${visit.time}`).join("; ")],
  );

  const emergencyRow = await rows<{ emergency: boolean | null }>(input.query, `SELECT emergency FROM platform.jobs WHERE notion_id = $1`, [jobId]);
  const asVisit = (visit: StoredVisit): JobVisit => ({ id: visit.id, date: visit.date, time: clock(visit.time), place: "", eventId: visit.eventId });
  const slot = { date: (input.action === "cancel" ? target?.date : input.date) || "", time: (input.action === "cancel" ? target?.time : input.time) || "" };
  const forWhom = input.action === "cancel" ? (target?.audience ?? chosen.audience) : chosen.audience;
  if (isTestJob(phone)) {
    const start = slot.time ? `${slot.date}T${clock(slot.time)}` : slot.date;
    const plan = planNativeScheduleEmail({
      audience: forWhom,
      business: input.business,
      address,
      tenantNames: [input.tenantName],
      tenantEmails: [input.tenantEmail],
      pmEmail: input.pmEmail,
      neighbourEmail: forWhom === "neighbour" ? (input.action === "cancel" ? target?.neighbourEmail : chosen.neighbourEmail) ?? "" : "",
      mentionTenant: input.action === "cancel" ? target?.mentionTenant === true : chosen.mentionTenant,
      start,
      threadId: "",
      lastScheduleEmailed: introduced ? "sent" : "",
      phone,
    });
    let mailed = false;
    if (plan.send && input.sendMail) {
      await assertLegacyWorkflowJob(input.query,{jobId,business:input.business});
      mailed = await input.sendMail({ to: plan.to, cc: "", bcc: "", subject: plan.subject, text: plan.text, threadId: "" }).catch(() => false);
    }
    if (mailed) await rememberScheduleEmail(input.query, jobId, input.business, input.actor);
    const saved = input.action === "cancel" ? "The booking was cancelled." : "The time was saved.";
    const emailNote = mailed
      ? (forWhom === "neighbour" ? " The neighbour email was sent." : " The tenant email was sent.")
      : " No email was sent.";
    const shown = status || shownStatus || platformStatus || "unchanged";
    return { ok: true, message: `${saved} Status: ${shown}.${emailNote}`, mailed, stamp: scheduled, status: status || "" };
  }
  const mail = bookingMail({
    action: input.action,
    introduced,
    notify: input.notify,
    slot,
    address,
    greeting: input.tenantName.trim().split(/\s+/)[0] || "there",
    tenantEmail: input.tenantEmail,
    pmEmail: input.pmEmail,
    emergency: emergencyRow[0]?.emergency === true,
    business: input.business,
    brand: input.business === "emporo" ? "Emporo Plumbing" : "Emoro Building",
    before: visits.map(asVisit),
    next: next.map(asVisit),
    audience: forWhom,
    neighbourEmail: forWhom === "neighbour" ? (input.action === "cancel" ? target?.neighbourEmail : chosen.neighbourEmail) ?? "" : "",
    mentionTenant: input.action === "cancel" ? target?.mentionTenant === true : chosen.mentionTenant,
  });
  let mailed = false;
  if (nativeScheduleEmail() && mail?.send && input.sendMail && scheduleMailAllowed(phone, mail.to)) {
    await assertLegacyWorkflowJob(input.query,{jobId,business:input.business});
    mailed = await input.sendMail({ to: mail.to, cc: mail.cc, subject: mail.subject, text: mail.body, threadId: input.threadId ?? "" });
  }
  if (mailed) await rememberScheduleEmail(input.query, jobId, input.business, input.actor);
  const saved = input.action === "cancel" ? "The booking was cancelled." : "The time was saved.";
  const emailNote = forWhom === "neighbour"
    ? (mailed ? " The neighbour email was sent." : " No email was sent.")
    : forWhom === "none" || !input.notify
      ? " No email was sent."
      : (mailed ? " The tenant email was sent." : " No email was sent.");
  const shown = status || shownStatus || platformStatus || "unchanged";
  return { ok: true, message: `${saved} Status: ${shown}.${emailNote}`, mailed, stamp: scheduled, status: status || "" };
}
