"use client";

import { useState } from "react";
import { JobDetailChips } from "@/components/jobs/job-detail-chips";
import { emptyJobDetails, type JobDetails } from "@/lib/jobs-app/job-details";
import { jobChanges, shownFields, type JobFields } from "@/lib/platform/jobs/edit";
import type { SampleJob } from "@/lib/platform-jobs/sample";

function visitPayload(
  booked: string,
  place: "" | "outdoor" | "roof",
  eventId: string,
  extras: { id: string; date: string; time: string; place: "" | "outdoor" | "roof" }[],
) {
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/.exec(booked.trim());
  const first = match ? [{ id: "visit-1", date: match[1], time: match[2] ?? "", place, eventId }] : [];
  return [...first, ...extras.filter((visit) => /^\d{4}-\d{2}-\d{2}$/.test(visit.date)).map((visit) => ({ ...visit, eventId: "" }))];
}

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
  const [place, setPlace] = useState<"" | "outdoor" | "roof">("");
  const [extras, setExtras] = useState<{ id: string; date: string; time: string; place: "" | "outdoor" | "roof" }[]>([]);
  const [notify, setNotify] = useState(false);
  const [ccPm, setCcPm] = useState(false);
  const [details, setDetails] = useState<JobDetails>(emptyJobDetails);
  if (job.id !== jobId) {
    setJobId(job.id);
    setFields(original);
    setReason("");
    setNote("");
    setPlace("");
    setExtras([]);
    setNotify(false);
    setCcPm(false);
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
    if (changes.length === 0 && extras.length === 0 && !place) {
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
        notify,
        ccPm,
        details,
        visits: visitPayload(fields.booked, place, job.calendarEventId || "", extras),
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
      <label className="mt-3 block text-sm font-semibold" htmlFor="job-booked">预约时间 Booked time</label>
      <input id="job-booked" value={fields.booked} onChange={(event) => set("booked", event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3" />
      <label className="mt-3 block text-sm font-semibold" htmlFor="job-place">Visit 1 place</label>
      <select id="job-place" value={place} onChange={(event) => setPlace(event.target.value as "" | "outdoor" | "roof")} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3">
        <option value="">At the property</option>
        <option value="outdoor">Outdoor</option>
        <option value="roof">On the roof</option>
      </select>
      {extras.map((visit, index) => (
        <div key={visit.id} className="mt-3 grid gap-2 rounded-md border border-slate-200 p-3">
          <p className="text-sm font-semibold">Visit {index + 2}</p>
          <input type="date" value={visit.date} onChange={(event) => setExtras((current) => current.map((item) => item.id === visit.id ? { ...item, date: event.target.value } : item))} className="h-11 rounded-md border border-slate-300 px-3" />
          <input type="time" value={visit.time} onChange={(event) => setExtras((current) => current.map((item) => item.id === visit.id ? { ...item, time: event.target.value } : item))} className="h-11 rounded-md border border-slate-300 px-3" />
          <select value={visit.place} onChange={(event) => setExtras((current) => current.map((item) => item.id === visit.id ? { ...item, place: event.target.value as "" | "outdoor" | "roof" } : item))} className="h-11 rounded-md border border-slate-300 px-3">
            <option value="">At the property</option>
            <option value="outdoor">Outdoor</option>
            <option value="roof">On the roof</option>
          </select>
          <button type="button" onClick={() => setExtras((current) => current.filter((item) => item.id !== visit.id))} className="h-11 text-sm font-semibold text-slate-700">Remove visit</button>
        </div>
      ))}
      <button type="button" onClick={() => setExtras((current) => [...current, { id: `visit-${current.length + 2}-${Date.now()}`, date: "", time: "", place: "" }])} className="mt-3 h-11 rounded-md border border-slate-300 px-3 text-sm font-semibold">Add visit</button>
      <label className="mt-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={notify} onChange={(event) => setNotify(event.target.checked)} />
        Notify tenant
      </label>
      <p className="text-xs text-slate-500">Off by default. Calendar only, no email. On sends one Schedule Updated email to the tenant, not the property manager.</p>
      <label className="mt-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={ccPm} onChange={(event) => setCcPm(event.target.checked)} />
        CC property manager on the first booking email
      </label>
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
