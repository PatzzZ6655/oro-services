import {assertLegacyWorkflowJob} from "@/lib/platform/workflow/legacy-fence";
import { openN2Runtime,assertN2CalendarJob } from "@/lib/platform/cutover/n2-runtime";
import { connection } from "next/server";
import { chaseEnabled, readChasePageToken } from "@/lib/job-status/chase";
import { openChaseQuery } from "@/lib/job-status/chase-store";
import { syncJobTime, type JobClock } from "@/lib/job-status/times";
import { applyCalendarPlan } from "@/lib/platform/calendar/write";

export async function POST(request: Request): Promise<Response> {
  await connection();
  const body = (await request.json().catch(() => null)) as { token?: unknown; date?: unknown; time?: unknown } | null;
  const token = typeof body?.token === "string" ? body.token : "";
  const date = typeof body?.date === "string" ? body.date.trim() : "";
  const time = typeof body?.time === "string" ? body.time.trim() : "";
  const page = readChasePageToken(token, process.env.TELEGRAM_WEBHOOK_SECRET ?? "");
  if (!page || page.kind !== "when" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || (time && !/^\d{2}:\d{2}$/.test(time))) {
    return Response.json({ saved: false, message: "这个链接无效或已过期。" }, { status: 400 });
  }
  if (!chaseEnabled(process.env)) return Response.json({ saved: false, sends: false, message: "跟进提醒是关着的。没有保存。" });
  try {
    const opened = await openChaseQuery();
    if ("note" in opened) return Response.json({ saved: false, message: opened.note }, { status: 503 });
    const rows = await opened.query<{
      flow: string | null;
      address: string | null;
      business: string | null;
      pm_email: string | null;
      thread_id: string | null;
      subject: string | null;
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
      phone: string | null;
      job_id: string | null;
    }>(
      `SELECT c.flow, c.job_id, c.phone, COALESCE(j.address, c.address) AS address, COALESCE(NULLIF(c.business, ''), j.business, 'emoro') AS business,
              COALESCE(NULLIF(c.pm_email, ''), j.schedule_recipient, '') AS pm_email, COALESCE(NULLIF(c.thread_id, ''), j.email_thread_id, '') AS thread_id,
              c.subject, j.scheduled_at, j.google_calendar_event_id, j.key_collect_date, j.key_collect_time, j.key_collect_event_id,
              j.key_return_date, j.key_return_time, j.key_return_event_id, j.waiting_follow_date, j.waiting_follow_time, j.waiting_event_id
       FROM platform.tenant_chases c
       LEFT JOIN platform.jobs j ON j.notion_id = c.job_id
       WHERE c.id = $1`,
      [page.chaseId],
    );
    const row = rows[0];
    await assertLegacyWorkflowJob(opened.query,{jobId:page.jobId});
    const n2=await openN2Runtime(opened.query);
    if(n2){if(!row?.job_id)return Response.json({saved:false,message:"工单无法核实。没有保存。"},{status:503});await assertN2CalendarJob(n2,{jobId:row.job_id})}
    if (!row) return Response.json({ saved: false, message: "找不到这条跟进。" }, { status: 404 });
    const kind = row.flow === "return" ? "return" : "collect";
    const before: JobClock = {
      work: row.scheduled_at ?? "",
      collectDate: row.key_collect_date ?? "",
      collectTime: row.key_collect_time ?? "",
      returnDate: row.key_return_date ?? "",
      returnTime: row.key_return_time ?? "",
      waitingDate: row.waiting_follow_date ?? "",
      waitingTime: row.waiting_follow_time ?? "",
      workEventId: row.google_calendar_event_id ?? "",
      collectEventId: row.key_collect_event_id ?? "",
      returnEventId: row.key_return_event_id ?? "",
      waitingEventId: row.waiting_event_id ?? "",
    };
    const next: JobClock = { ...before, ...(kind === "return" ? { returnDate: date, returnTime: time } : { collectDate: date, collectTime: time }) };
    const plan = syncJobTime({
      kind,
      before,
      next,
      jobId: page.jobId,
      business: row.business === "emporo" ? "emporo" : "emoro",
      address: row.address ?? "",
      subject: row.subject || `Repair Request At ${row.address ?? ""}`,
      threadId: row.thread_id ?? "",
      pmEmail: row.pm_email ?? "",
      tenantEmail: "",
    });
    const tenants = await opened.query<{ phone: string | null }>(`SELECT phone FROM platform.job_tenants WHERE job_id = $1`, [row.job_id ?? page.jobId]).catch(() => []);
    const phone = [row.phone ?? "", ...tenants.map((item) => item.phone ?? "")].filter(Boolean).join(",");
    const written = plan.calendar ? await applyCalendarPlan({ ...plan.calendar.payload, phone },fetch,process.env,opened.query,{jobId:page.jobId,business:row.business==="emporo"?"emporo":"emoro"}) : null;
    if(written?.action==="failed")return Response.json({saved:false,message:"Calendar could not be verified. No changes saved."},{status:409});
    const eventId = written && written.eventId && written.action !== "skipped" ? written.eventId : plan.eventId;
    if (kind === "collect") {
      await opened.query(
        `UPDATE platform.jobs SET key_collect_date = $2, key_collect_time = $3, key_collect_event_id = $4 WHERE notion_id = $1`,
        [page.jobId, date, time, eventId],
      );
    } else {
      await opened.query(
        `UPDATE platform.jobs SET key_return_date = $2, key_return_time = $3, key_return_event_id = $4 WHERE notion_id = $1`,
        [page.jobId, date, time, eventId],
      );
    }
    await opened.query(
      `UPDATE platform.tenant_chases SET when_date = $2, when_time = $3, asked_at = NULL, calendar_plan = $4 WHERE id = $1`,
      [page.chaseId, date, time, JSON.stringify(plan.calendar)],
    );
    return Response.json({
      saved: true,
      sends: false,
      writesNotion: false,
      calendar: plan.calendar,
      draft: plan.draft,
      message: plan.draft ? "时间已改。邮件草稿在下面，不会自动发送。" : "时间已改。没有自动发邮件。",
    });
  } catch {
    return Response.json({ saved: false, message: "没有保存。" }, { status: 503 });
  }
}
