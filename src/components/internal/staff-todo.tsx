import Link from "next/link";
import { listNoteJobs } from "@/lib/jobs-app/job-notes-store";
import { jobsToDo, jobStepLinks, type TodoJob } from "@/lib/jobs-app/next-step";
import { loadJobStepMarks } from "@/lib/platform/jobs/step-marks";
import { isSmsTestJob } from "@/lib/sms-job-statuses";

export async function StaffTodo() {
  const listed = await listNoteJobs().catch(() => ({ status: 503, jobs: [], message: "" }));
  const marks = listed.jobs.length > 0 ? await loadJobStepMarks(listed.jobs.map((job) => job.jobId)).catch(() => new Map()) : new Map();
  const jobs: TodoJob[] = listed.jobs.map((job) => {
    const mark = marks.get(job.jobId.replace(/-/g, ""));
    const test = isSmsTestJob(job.title) || isSmsTestJob(job.address) || isSmsTestJob(job.tenant);
    return { ...job, ...mark, hasTenantPhone: true, bookingAllowed: test };
  });
  const waiting = jobsToDo(jobs, (job) => jobStepLinks({
    jobId: job.jobId,
    business: job.business,
    smsHref: job.hasTenantPhone === false ? "" : "group",
    bookingAllowed: job.bookingAllowed,
  })).slice(0, 8);

  return (
    <section className="mt-4 rounded-2xl border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-slate-500">To do</h2>
      {listed.status !== 200 ? <p className="mt-2 text-sm text-slate-600">The job list could not be loaded.</p> : null}
      {listed.status === 200 && waiting.length === 0 ? <p className="mt-2 text-sm text-slate-600">Nothing waiting.</p> : null}
      <ul className="mt-2 flex flex-col gap-2">
        {waiting.map((item) => (
          <li key={`${item.business}-${item.jobId}`}>
            <Link href={item.href} className="block rounded-xl border border-slate-200 px-3 py-2">
              <span className="block text-sm font-semibold text-brand-navy">{item.address}</span>
              <span className="block text-xs text-slate-600">{item.stage}{item.tenant ? ` · ${item.tenant}` : ""}</span>
              <span className="block text-xs text-slate-500">{item.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
