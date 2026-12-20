"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { postJobs } from "@/components/jobs/api";
import { useClientReady } from "@/components/jobs/client-ready";
import { VisitSwitch } from "@/components/jobs/visit-switch";
import { Screen, fieldClass } from "@/components/jobs/ui";
import { filterJobSearch } from "@/lib/jobs-app/job-search";
import { jobsToDo, jobStepLinks, type TodoJob } from "@/lib/jobs-app/next-step";
import type { NoteJob } from "@/lib/jobs-app/note-groups";
import { isSmsTestJob } from "@/lib/sms-job-statuses";
import { clearStoredLeaveDraft } from "@/lib/jobs-app/leave-draft";
import { businessLabel } from "@/lib/jobs-app/types";
import { mapsHref } from "@/lib/jobs-app/address";
import { hiddenName, hiddenPhone } from "@/lib/platform/jobs/edit";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { DeskNav } from "@/components/jobs/desk-nav";
import { invoiceMoneySummary } from "@/lib/jobs-app/notion-money";
import type { DocListRow } from "@/lib/jobs-app/doc-list";
import { clearVisit, formatMelbourne, loadVisit } from "@/lib/jobs-app/visit";

export function HomeScreen() {
  const ready = useClientReady();
  const [gone, setGone] = useState(false);
  const [query, setQuery] = useState("");
  const [jobs, setJobs] = useState<TodoJob[] | null>(null);
  const [money, setMoney] = useState<ReturnType<typeof invoiceMoneySummary> | null>(null);
  const [moneyFailed, setMoneyFailed] = useState(false);
  const visit = ready && !gone ? loadVisit() : null;
  const matches = filterJobSearch((jobs ?? []).map((job) => ({ ...job, title: job.title ?? "" })), query);
  const waiting = jobsToDo(jobs ?? [], (job) => jobStepLinks({
    jobId: job.jobId,
    business: job.business,
    smsHref: job.hasTenantPhone === false ? "" : "group",
    bookingAllowed: job.bookingAllowed,
    native: job.native === true,
    notionPageId: job.notionPageId,
  }));

  useEffect(() => {
    let cancel = false;
    postJobs<{ jobs: NoteJob[] }>("/jobs/api/notes/jobs", {})
      .then((data) => { if (!cancel) setJobs(data.jobs.map(asTodo)); })
      .catch(() => { if (!cancel) setJobs([]); });
    postJobs<{ rows: DocListRow[] }>("/jobs/api/docs", { kind: "invoice", business: "all" })
      .then((data) => {
        if (cancel) return;
        setMoney(invoiceMoneySummary(data.rows));
        return postJobs<{ rows: DocListRow[] }>("/jobs/api/docs", { kind: "invoice", business: "all", fill: true }).then((filled) => { if (!cancel) setMoney(invoiceMoneySummary(filled.rows)); });
      })
      .catch(() => { if (!cancel) setMoneyFailed(true); });
    return () => { cancel = true; };
  }, []);

  function clearDeparture() {
    clearVisit();
    clearStoredLeaveDraft();
    setGone(true);
  }

  return (
    <Screen
      wide
      title="Jobs"
      action={
        <form action="/jobs/api/logout" method="post">
          <button type="submit" className="min-h-11 text-base font-semibold underline">
            Sign out
          </button>
        </form>
      }
    >
      <div className="flex items-center gap-3">
        <Image src="/jobs/icons/apple-touch-icon-jobs.png" alt="" width={48} height={48} preload className="h-12 w-12" />
        <p className="text-lg font-semibold">ORO Jobs</p>
        <span className="ml-auto hidden min-[1100px]:flex">
          <DeskNav current="jobs" />
        </span>
      </div>
      {visit ? (
        <section className="rounded-2xl border border-black px-4 py-4">
          <p className="text-sm">In progress</p>
          <p className="mt-1 text-lg font-semibold">{visit.title}</p>
          <p className="mt-1 text-base">{visit.address}</p>
          <p className="mt-2 text-sm">
            {businessLabel(visit.business)}
            {visit.departedAt ? ` · ${formatMelbourne(visit.departedAt)}` : ""}
          </p>
          <div className="mt-3">
            <VisitSwitch onClear={clearDeparture} />
          </div>
        </section>
      ) : null}
      {money === null && !moneyFailed ? <p className="text-sm text-slate-600">Loading money owed</p> : null}
      {money ? (
        <section className="rounded-2xl border border-black px-4 py-3 text-sm">
          <p className="font-semibold">Money owed</p>
          <p className="mt-1">Unpaid {money.unpaid}</p>
          <p>Overdue {money.overdue}</p>
          <p className="text-slate-600">{money.missing} invoice{money.missing === 1 ? "" : "s"} left out because the amount is missing.</p>
        </section>
      ) : null}
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">To do</h2>
        {jobs === null ? <p className="text-base">Loading</p> : null}
        {jobs && waiting.length === 0 ? <p className="text-base">Nothing waiting.</p> : null}
        <ul className="flex flex-col gap-2">
          {waiting.slice(0, 12).map((item) => {
            const job = (jobs ?? []).find((row) => row.jobId === item.jobId && row.business === item.business);
            const phone = job?.tenantPhone && !hiddenPhone(job.tenantPhone) ? normalizePhone(job.tenantPhone) : null;
            const tenant = hiddenName(item.tenant ?? "") ? "" : item.tenant;
            return (
            <li key={`${item.business}-${item.jobId}`} className="rounded-2xl border border-black px-4 py-3">
              <a href={item.href} target="_blank" rel="noopener noreferrer" className="block">
                <span className="block text-base font-semibold">{item.address}</span>
                <span className="block text-sm">{tenant || "No tenant"}</span>
                <span className="mt-1 block text-sm">{item.stage}</span>
                <span className="mt-1 inline-flex min-h-8 items-center rounded-full border border-black bg-black px-3 text-sm text-white">{item.label}</span>
              </a>
              <details className="mt-3">
                <summary className="min-h-11 cursor-pointer text-sm font-semibold">More actions</summary>
                <div className="mt-2 flex flex-wrap gap-2">
                  {phone ? <a href={`tel:${phone}`} className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Call</a> : null}
                  <a href={mapsHref(item.address)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Navigate</a>
                  <a href={`/jobs/depart?job=${encodeURIComponent(item.jobId)}&business=${encodeURIComponent(item.business)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Depart</a>
                  <a href={`/jobs/photos?job=${encodeURIComponent(item.jobId)}&business=${encodeURIComponent(item.business)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Photos</a>
                  <a href={`/jobs/leave?job=${encodeURIComponent(item.jobId)}&business=${encodeURIComponent(item.business)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Leave</a>
                </div>
              </details>
            </li>
            );
          })}
        </ul>
      </section>
      <label className="mt-2 flex flex-col gap-2 text-base">
        Find a job
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onFocus={() => {
            if (jobs) return;
            postJobs<{ jobs: NoteJob[] }>("/jobs/api/notes/jobs", {})
              .then((data) => setJobs(data.jobs.map(asTodo)))
              .catch(() => setJobs([]));
          }}
          placeholder="Address, tenant, or title"
          className={fieldClass}
        />
      </label>
      {query.trim() ? (
        <ul className="flex flex-col gap-2">
          {matches.length === 0 ? <li className="text-base">No matching job.</li> : null}
          {matches.slice(0, 12).map((item) => (
            <li key={`${item.business}-${item.jobId}`}>
              <a href={`/jobs/job/${item.jobId}?business=${item.business}`} target="_blank" rel="noopener noreferrer" className="block rounded-2xl border border-black px-4 py-3">
                <span className="block text-base font-semibold">{item.address || item.title}</span>
                <span className="block text-sm">{hiddenName(item.tenant ?? "") ? (item.customer || item.title) : (item.tenant || item.customer || item.title)}</span>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-2 flex flex-col gap-3">
        <a href="/jobs/new" target="_blank" rel="noopener noreferrer" className="flex min-h-16 items-center justify-center rounded-2xl bg-black text-xl font-semibold text-white">
          New job
        </a>
        <a href="/jobs/schedule" target="_blank" rel="noopener noreferrer" className="flex min-h-16 items-center justify-center rounded-2xl bg-black text-xl font-semibold text-white">
          Schedule
        </a>
        <a href="/jobs/calendar" target="_blank" rel="noopener noreferrer" className="flex min-h-16 items-center justify-center rounded-2xl bg-black text-xl font-semibold text-white">
          Calendar
        </a>
        <a href="/internal/sms-reply" target="_blank" rel="noopener noreferrer" className="flex min-h-16 items-center justify-center rounded-2xl bg-black text-xl font-semibold text-white">
          SMS reply
        </a>
        <a href="/jobs/leave" target="_blank" rel="noopener noreferrer" className="flex min-h-16 items-center justify-center rounded-2xl bg-black text-xl font-semibold text-white">
          Leave
        </a>
        <a href="/jobs/photos" target="_blank" rel="noopener noreferrer" className="flex min-h-16 items-center justify-center rounded-2xl bg-black text-xl font-semibold text-white">
          Photos
        </a>
        <a href="/jobs/voucher" target="_blank" rel="noopener noreferrer" className="flex min-h-16 items-center justify-center rounded-2xl bg-black text-xl font-semibold text-white">
          Apply voucher
        </a>
      </div>
    </Screen>
  );
}

function asTodo(job: NoteJob): TodoJob {
  const test = isSmsTestJob(job.title) || isSmsTestJob(job.address) || isSmsTestJob(job.tenant);
  return {
    ...job,
    hasTenantPhone: true,
    bookingAllowed: test,
  };
}
