import Link from "next/link";
import { EmailHtmlPreview } from "@/components/jobs/email-preview";
import type { SchedulePreview } from "@/lib/platform/schedule/preview";

export function ScheduleShadowScreen({ rows }: { rows: SchedulePreview[] }) {
  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <p className="text-sm"><Link href="/internal/platform/automations" className="font-semibold text-brand-navy underline">Automations</Link></p>
      <h1 className="mt-2 text-2xl font-semibold text-brand-navy">日程 Schedule</h1>
      <p className="mt-2 text-sm text-slate-600">预览 Preview only. No email is sent, and the calendar is not changed.</p>
      {rows.length === 0 ? <p className="mt-4 text-sm">没有已预约的工单 No booked visits.</p> : null}
      <ul className="mt-4 space-y-4">
        {rows.map((row) => (
          <li key={row.id} className="rounded-md border border-slate-200 p-3 text-sm">
            <p className="font-semibold text-brand-navy">{row.address}</p>
            <p className="text-slate-600">{row.business === "emoro" ? "Emoro" : "Emporo"} · {row.when}</p>
            <h2 className="mt-3 font-semibold">预约邮件 Booking email</h2>
            <pre className="mt-1 whitespace-pre-wrap font-sans">{row.booking}</pre>
            <EmailHtmlPreview text={row.booking} company={row.business} />
            <h2 className="mt-3 font-semibold">改期邮件 Schedule updated</h2>
            <pre className="mt-1 whitespace-pre-wrap font-sans">{row.update}</pre>
            <EmailHtmlPreview text={row.update} company={row.business} />
            <h2 className="mt-3 font-semibold">日历 Calendar</h2>
            <p className="mt-1">{row.calendarTitle}</p>
            <p>{row.calendarTime}</p>
            <p>{row.calendarAddress}</p>
            <p className="mt-2">{row.thread}</p>
          </li>
        ))}
      </ul>
      <details className="mt-8">
        <summary className="cursor-pointer text-sm font-semibold text-brand-navy">Details (后台详情)</summary>
        <p className="mt-3 text-sm text-slate-700">The wording matches Make scenarios 8861244 (Emoro) and 8861281 (Emporo). Make is not changed. A first booking and a later change both reply on the job's one email thread.</p>
        <p className="mt-2 text-sm text-slate-700">The tenant SMS stays softer: it asks them to say as early as they can, and it does not mention 24 hours. This page does not send that SMS.</p>
        <p className="mt-2 text-sm text-slate-700">A new visit would be a calendar event named Schedule Created. A visit that already has an event would be named Schedule Updated. Nothing is written to Google Calendar.</p>
      </details>
    </div>
  );
}
