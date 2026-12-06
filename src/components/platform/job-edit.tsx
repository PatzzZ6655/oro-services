"use client";

import { useState } from "react";
import { JobDetailChips } from "@/components/jobs/job-detail-chips";
import { scheduleHref } from "@/lib/job-status/booking-plan";
import { emptyJobDetails, type JobDetails } from "@/lib/jobs-app/job-details";
import { jobChanges, shownFields, type JobFields } from "@/lib/platform/jobs/edit";
import type { SampleJob } from "@/lib/platform-jobs/sample";

function fieldsOf(job: SampleJob): JobFields {
  const amount = job.invoice?.amountExGst ? job.invoice.amountExGst.toFixed(2) : job.quote?.amountExGst ? job.quote.amountExGst.toFixed(2) : "";
  return shownFields({
    status: job.notionStatus === "No status" ? "" : job.notionStatus,
    booked: job.scheduledStart || job.scheduledOn,
    description: job.description,
    tenantName: job.tenantName,
    tenantPhone: job.tenantPhone,
    tenantEmail: job.tenantEmail,
    amount,
    keyCollectDate: job.keyCollectDate || "",
    keyCollectTime: job.keyCollectTime || "",
    keyReturnDate: job.keyReturnDate || "",
    keyReturnTime: job.keyReturnTime || "",
    waitingDate: job.waitingDate || "",
    waitingTime: job.waitingTime || "",
  });
}

export function JobShadowEdit({ job, onSaved }: { job: SampleJob; onSaved?: (fields: JobFields) => void }) {
  const original = fieldsOf(job);
  const [fields, setFields] = useState<JobFields>(original);
  const [jobId, setJobId] = useState(job.id);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [compareNotion, setCompareNotion] = useState(false);
  const [details, setDetails] = useState<JobDetails>(emptyJobDetails);
  if (job.id !== jobId) {
    setJobId(job.id);
    setFields(original);
    setReason("");
    setNote("");
    setDetails(emptyJobDetails);
  }
  const changes = jobChanges({
    status: job.notionStatus === "No status" ? "" : job.notionStatus,
    booked: job.scheduledStart || job.scheduledOn,
    description: job.description,
    tenantName: job.tenantName,
    tenantPhone: job.tenantPhone,
    tenantEmail: job.tenantEmail,
    amount: original.amount,
    keyCollectDate: job.keyCollectDate || "",
    keyCollectTime: job.keyCollectTime || "",
    keyReturnDate: job.keyReturnDate || "",
    keyReturnTime: job.keyReturnTime || "",
    waitingDate: job.waitingDate || "",
    waitingTime: job.waitingTime || "",
  }, fields);
  const shownLabel: Record<string, string> = {
    status: "状态 Status",
    booked: "预约时间 Booked time",
    description: "说明 Description",
    tenantName: "租客 Tenant name",
    tenantPhone: "电话 Phone",
    tenantEmail: "邮箱 Email",
    amount: "金额 Amount ex GST",
    keyCollectDate: "收钥匙日期 Key collect date",
    keyCollectTime: "收钥匙时间 Key collect time",
    keyReturnDate: "还钥匙日期 Key return date",
    keyReturnTime: "还钥匙时间 Key return time",
    waitingDate: "等待跟进日期 Waiting date",
    waitingTime: "等待跟进时间 Waiting time",
  };
  const diff = compareNotion
    ? changes.map((change) => {
        const place = change.field.startsWith("tenant") ? " on the Job, not the Property" : "";
        return `${shownLabel[change.field]}${place}: ${change.before || "blank"} → ${change.after || "blank"}`;
      })
    : [];

  function set<K extends keyof JobFields>(key: K, value: JobFields[K]) {
    setFields((current) => ({ ...current, [key]: value }));
  }

  async function save() {
    if (!reason.trim()) {
      setNote("填写原因 Enter a reason.");
      return;
    }
    if (changes.length === 0) {
      setNote("没有改动 Nothing changed.");
      return;
    }
    const response = await fetch("/internal/platform/jobs/edit", {
      method: "POST",
      headers: { "content-type": "application/json" },
        body: JSON.stringify({
        jobId: job.id,
        business: job.business,
        title: job.title,
        address: job.address,
        priority: job.priority,
        contactState: job.contactState,
        rework: job.rework,
        scheduledEnd: job.scheduledEnd || "",
        calendarEventId: job.calendarEventId || "",
        emailThreadId: job.emailThreadId || "",
        pmEmail: job.pmEmail,
        fields,
        what: changes.map((change) => change.label).join(", "),
        reason: reason.trim(),
        before: JSON.stringify(Object.fromEntries(changes.map((change) => [change.field, change.before]))),
        after: JSON.stringify(Object.fromEntries(changes.map((change) => [change.field, change.after]))),
        notify: false,
        ccPm: false,
        details,
      }),
    });
    const body = (await response.json().catch(() => null)) as { recorded?: boolean; reason?: string; mail?: { body?: string; cc?: string; sends?: boolean } | null } | null;
    const draft = body?.mail?.body ? `\n\n${body.mail.cc ? `CC ${body.mail.cc}\n` : ""}${body.mail.body}` : "";
    setNote(`${body?.reason || "The edit could not be saved."}${draft}`);
    if (body?.recorded) onSaved?.(fields);
  }

  return (
    <section className="col-span-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">编辑 Edit</h3>
      <p className="mt-2 text-sm text-slate-600">This save is the platform record. Notion is not changed. A tenant stays on this job.</p>
      <label className="mt-3 block text-sm font-semibold" htmlFor="job-status">状态 Status</label>
      <input id="job-status" value={fields.status} onChange={(event) => set("status", event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3" />
      <div className="mt-3 rounded-md border border-slate-300 p-3">
        <p className="text-sm font-semibold">Booking</p>
        <p className="mt-1 text-sm text-slate-700">{fields.booked || "No time booked yet."}</p>
        <a href={scheduleHref(job.id, job.business)} className="mt-3 flex min-h-12 items-center justify-center rounded-md bg-brand-navy px-3 text-base font-semibold text-white">Open Schedule</a>
      </div>
      <label className="mt-3 block text-sm font-semibold" htmlFor="job-collect-date">收钥匙日期 Key collect date</label>
      <input id="job-collect-date" type="date" value={fields.keyCollectDate} onChange={(event) => set("keyCollectDate", event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3" />
      <label className="mt-3 block text-sm font-semibold" htmlFor="job-collect-time">收钥匙时间 Key collect time</label>
      <input id="job-collect-time" type="time" value={fields.keyCollectTime} onChange={(event) => set("keyCollectTime", event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3" />
      <label className="mt-3 block text-sm font-semibold" htmlFor="job-return-date">还钥匙日期 Key return date</label>
      <input id="job-return-date" type="date" value={fields.keyReturnDate} onChange={(event) => set("keyReturnDate", event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3" />
      <label className="mt-3 block text-sm font-semibold" htmlFor="job-return-time">还钥匙时间 Key return time</label>
      <input id="job-return-time" type="time" value={fields.keyReturnTime} onChange={(event) => set("keyReturnTime", event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3" />
      <label className="mt-3 block text-sm font-semibold" htmlFor="job-wait-date">等待跟进日期 Waiting date</label>
      <input id="job-wait-date" type="date" value={fields.waitingDate} onChange={(event) => set("waitingDate", event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3" />
      <label className="mt-3 block text-sm font-semibold" htmlFor="job-wait-time">等待跟进时间 Waiting time</label>
      <input id="job-wait-time" type="time" value={fields.waitingTime} onChange={(event) => set("waitingTime", event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3" />
      <div className="mt-4">
        <p className="text-sm font-semibold">Job details</p>
        <p className="mt-1 text-xs text-slate-500">Optional. Nothing is selected until you tap. Unpicked lines stay out of the email.</p>
        <div className="mt-3">
          <JobDetailChips value={details} onChange={setDetails} />
        </div>
      </div>
      <label className="mt-3 block text-sm font-semibold" htmlFor="job-description">说明 Description</label>
      <textarea id="job-description" value={fields.description} onChange={(event) => set("description", event.target.value)} className="mt-1 min-h-24 w-full rounded-md border border-slate-300 px-3 py-2" />
      <label className="mt-3 block text-sm font-semibold" htmlFor="job-tenant">租客 Tenant</label>
      <input id="job-tenant" value={fields.tenantName} onChange={(event) => set("tenantName", event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3" />
      <label className="mt-3 block text-sm font-semibold" htmlFor="job-phone">电话 Phone</label>
      <input id="job-phone" value={fields.tenantPhone} onChange={(event) => set("tenantPhone", event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3" />
      <label className="mt-3 block text-sm font-semibold" htmlFor="job-email">邮箱 Email</label>
      <input id="job-email" value={fields.tenantEmail} onChange={(event) => set("tenantEmail", event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3" />
      <label className="mt-3 block text-sm font-semibold" htmlFor="job-amount">金额 Amount ex GST</label>
      <input id="job-amount" value={fields.amount} onChange={(event) => set("amount", event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3" />
      <label className="mt-3 block text-sm font-semibold" htmlFor="job-reason">原因 Reason</label>
      <input id="job-reason" value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3" />
      <label className="mt-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={compareNotion} onChange={(event) => setCompareNotion(event.target.checked)} />
        对照 Notion Compare with Notion
      </label>
      {diff.length > 0 ? (
        <div className="mt-3">
          <p className="text-sm font-semibold">会改 Notion Would change in Notion</p>
          <ul className="mt-1 list-disc pl-5 text-sm text-slate-700">{diff.map((line) => <li key={line}>{line}</li>)}</ul>
        </div>
      ) : null}
      <button type="button" onClick={() => void save()} className="mt-3 h-11 rounded-md bg-brand-navy px-3 text-sm font-semibold text-white">保存预览 Save preview</button>
      {note ? <p className="mt-2 text-sm">{note}</p> : null}
      <details className="mt-4">
        <summary className="cursor-pointer text-sm font-semibold text-brand-navy">Details (后台详情)</summary>
        <p className="mt-2 text-sm text-slate-700">The platform database is the record for the job, its tenant, the address, and the status. Notion is imported one way and is not written. The compare above can stay off. No Notion field is deleted. Unknown, Vacant, and 0400 000 000 are hidden here. The saved row also keeps the booked time, calendar id, email thread, and amount the schedule emails and invoices use.</p>
      </details>
    </section>
  );
}
