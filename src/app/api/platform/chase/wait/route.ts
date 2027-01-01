import {assertLegacyWorkflowJob} from "@/lib/platform/workflow/legacy-fence";
import { openN2Runtime,assertN2CalendarJob } from "@/lib/platform/cutover/n2-runtime";
import { connection } from "next/server";
import { chaseEnabled, readChasePageToken } from "@/lib/job-status/chase";
import { openChaseQuery } from "@/lib/job-status/chase-store";
import { shadowVisitPlan } from "@/lib/job-status/keys";
import { applyCalendarPlan } from "@/lib/platform/calendar/write";
import { waitSavedMessage } from "@/lib/job-status/wait-copy";

export async function POST(request: Request): Promise<Response> {
  await connection();
  const body = (await request.json().catch(() => null)) as { token?: unknown; date?: unknown; time?: unknown } | null;
  const token = typeof body?.token === "string" ? body.token : "";
  const date = typeof body?.date === "string" ? body.date.trim() : "";
  const time = typeof body?.time === "string" ? body.time.trim() : "";
  const page = readChasePageToken(token, process.env.TELEGRAM_WEBHOOK_SECRET ?? "");
  if (!page || page.kind !== "wait" || (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) || (time && !/^\d{2}:\d{2}$/.test(time))) {
    return Response.json({ saved: false, message: "这个链接无效或已过期。" }, { status: 400 });
  }
  if (!chaseEnabled(process.env)) return Response.json({ saved: false, sends: false, message: "跟进提醒是关着的。没有保存。" });
  try {
    const opened = await openChaseQuery();
    if ("note" in opened) return Response.json({ saved: false, message: opened.note }, { status: 503 });
    await assertLegacyWorkflowJob(opened.query,{jobId:page.jobId});
    const n2=await openN2Runtime(opened.query);
    if(n2)await assertN2CalendarJob(n2,{jobId:page.jobId});
    if (!date) {
      await opened.query(
        `UPDATE platform.jobs
         SET waiting_follow_date = '', waiting_follow_time = '', waiting_calendar_plan = ''
         WHERE notion_id = $1 AND reminder_paused_at IS NOT NULL`,
        [page.jobId],
      );
      return Response.json({ saved: true, sends: false, writesNotion: false, follow: "14 days", message: "没有选日期。14 天后再提醒，之后每 14 天一次，直到可以开工。" });
    }
    const jobs = await opened.query<{ business: string | null; address: string | null; waiting_event_id: string | null }>(
      `SELECT business, address, waiting_event_id FROM platform.jobs WHERE notion_id = $1`,
      [page.jobId],
    );
    const phones = await opened.query<{ phone: string | null }>(`SELECT phone FROM platform.job_tenants WHERE job_id = $1`, [page.jobId]).catch(() => []);
    const job = jobs[0];
    const business = job?.business === "emporo" ? "emporo" : "emoro";
    const plan = shadowVisitPlan({
      id: page.jobId,
      business,
      address: job?.address ?? "",
      date,
      time,
      eventId: job?.waiting_event_id ?? "",
    });
    const written = await applyCalendarPlan({ ...plan.payload, phone: phones.map((item) => item.phone ?? "").filter(Boolean).join(",") },fetch,process.env,opened.query,{jobId:page.jobId,business});
    if(written?.action==="failed")return Response.json({saved:false,message:"Calendar could not be verified. No changes saved."},{status:409});
    const eventId = written.eventId && written.action !== "skipped" ? written.eventId : plan.payload.event ?? "";
    await opened.query(
      `UPDATE platform.jobs
       SET waiting_follow_date = $2, waiting_follow_time = $3, waiting_calendar_plan = $4, waiting_event_id = $5, waiting_reminded_at = NULL
       WHERE notion_id = $1 AND reminder_paused_at IS NOT NULL`,
      [page.jobId, date, time, JSON.stringify(plan), eventId],
    );
    return Response.json({
      saved: true,
      sends: false,
      writesNotion: false,
      calendar: plan,
      message: waitSavedMessage(date, time, written),
    });
  } catch {
    return Response.json({ saved: false, message: "没有保存。" }, { status: 503 });
  }
}
