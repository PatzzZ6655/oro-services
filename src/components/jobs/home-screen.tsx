"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { postJobs } from "@/components/jobs/api";
import { useClientReady } from "@/components/jobs/client-ready";
import { VisitSwitch } from "@/components/jobs/visit-switch";
import { Screen, fieldClass } from "@/components/jobs/ui";
import { filterJobSearch } from "@/lib/jobs-app/job-search";
import { jobsHomeRefreshLabel, jobsHomeShouldReload } from "@/lib/jobs-app/home-refresh";
import { jobContactLine, jobsToDo, jobStepLinks, type TodoJob } from "@/lib/jobs-app/next-step";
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
  const [refreshing, setRefreshing] = useState(false);
  const loadSeq = useRef(0);
  const refreshSeq = useRef(0);
  const loadedOnce = useRef(false);
  const visit = ready && !gone ? loadVisit() : null;
  const matches = filterJobSearch((jobs ?? []).map((job) => ({ ...job, title: job.title ?? "" })), query);
  const waiting = jobsToDo(jobs ?? [], (job) => jobStepLinks({
    jobId: job.jobId,
    business: job.business,
    smsHref: job.vacant || job.hasTenantPhone !== false ? "group" : "",
    bookingAllowed: job.bookingAllowed,
    native: job.native === true,
    notionPageId: job.notionPageId,
  }));

  const loadJobs = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const data = await postJobs<{ jobs: NoteJob[] }>("/jobs/api/notes/jobs", {});
      if (seq !== loadSeq.current) return;
      setJobs(data.jobs.map(asTodo));
    } catch {
      if (seq !== loadSeq.current) return;
      setJobs((current) => current ?? []);
    } finally {
      if (seq === loadSeq.current) loadedOnce.current = true;
    }
  }, []);

  const loadMoney = useCallback(async () => {
    try {
      const data = await postJobs<{ rows: DocListRow[] }>("/jobs/api/docs", { kind: "invoice", business: "all" });
      setMoney(invoiceMoneySummary(data.rows));
      setMoneyFailed(false);
      const filled = await postJobs<{ rows: DocListRow[] }>("/jobs/api/docs", { kind: "invoice", business: "all", fill: true });
      setMoney(invoiceMoneySummary(filled.rows));
    } catch {
      setMoneyFailed(true);
    }
  }, []);

  const refreshHome = useCallback(async (withMoney: boolean) => {
    const seq = ++refreshSeq.current;
    setRefreshing(true);
    try {
      await Promise.all([loadJobs(), withMoney ? loadMoney() : Promise.resolve()]);
    } finally {
      if (seq === refreshSeq.current) setRefreshing(false);
    }
  }, [loadJobs, loadMoney]);

  useEffect(() => {
    void loadJobs();
    void loadMoney();
  }, [loadJobs, loadMoney]);

  useEffect(() => {
    const reload = (type: "visibilitychange" | "pageshow" | "focus", persisted = false) => {
      if (!loadedOnce.current) return;
      if (!jobsHomeShouldReload({ type, visibilityState: document.visibilityState, persisted })) return;
      void refreshHome(false);
    };
    const onVisible = () => reload("visibilitychange");
    const onFocus = () => reload("focus");
    const onPageShow = (event: PageTransitionEvent) => reload("pageshow", event.persisted);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [refreshHome]);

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
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">To do</h2>
          <button
            type="button"
            className="min-h-11 text-base font-semibold underline disabled:opacity-40"
            aria-busy={refreshing}
            disabled={refreshing}
            onClick={() => void refreshHome(true)}
          >
            {jobsHomeRefreshLabel(refreshing)}
          </button>
        </div>
        {jobs === null ? <p className="text-base">Loading</p> : null}
        {refreshing && jobs !== null ? <p className="text-sm" role="status">Refreshing</p> : null}
        {jobs && waiting.length === 0 ? <p className="text-base">Nothing waiting.</p> : null}
        <ul className="flex flex-col gap-2">
          {waiting.slice(0, 12).map((item) => {
            const job = (jobs ?? []).find((row) => row.jobId === item.jobId && row.business === item.business);
            const phone = job?.tenantPhone && !hiddenPhone(job.tenantPhone) ? normalizePhone(job.tenantPhone) : null;
            const tenant = hiddenName(job?.tenant ?? item.tenant ?? "") ? "" : (job?.tenant || item.tenant);
            const contact = jobContactLine({
              tenant,
              customer: job?.customer,
              contactParty: job?.contactParty,
              vacant: job?.vacant,
            });
            return (
            <li key={`${item.business}-${item.jobId}`} className="rounded-2xl border border-black px-4 py-3">
              <a href={item.href} target="_blank" rel="noopener noreferrer" className="block">
                <span className="block text-base font-semibold">{item.address}</span>
                <span className="block text-sm">{contact}</span>
                <span className="mt-1 block text-sm">{item.stage}</span>
                <span className="mt-1 inline-flex min-h-8 items-center rounded-full border border-black bg-black px-3 text-sm text-white">{item.label}</span>
              </a>
              <details className="mt-3">
                <summary className="min-h-11 cursor-pointer text-sm font-semibold">More actions</summary>
                <div className="mt-2 flex flex-wrap gap-2">
                  {phone ? <a href={`tel:${phone}`} onClick={() => { try { sessionStorage.setItem(`oro.callReturn.${item.jobId.replace(/-/g, "")}`, JSON.stringify({ jobId: item.jobId, business: item.business })); } catch { /* Call still opens. */ } }} className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Call</a> : null}
                  <a href={mapsHref(item.address)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Navigate</a>
                  <a href={`/jobs/depart?job=${encodeURIComponent(item.jobId)}&business=${encodeURIComponent(item.business)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Depart</a>
                  <a href={`/jobs/photos?job=${encodeURIComponent(item.jobId)}&business=${encodeURIComponent(item.business)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Photos</a>
                  <a href={`/jobs/leave?job=${encodeURIComponent(item.jobId)}&business=${encodeURIComponent(item.business)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Leave</a>
                  <a href={`/sms?job=${encodeURIComponent(item.jobId)}&business=${encodeURIComponent(item.business)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">SMS</a>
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
            void loadJobs();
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
    introStatus: job.introEmailStatus,
    introAt: job.introEmailAt,
    hasTenantPhone: job.vacant === true || Boolean(job.tenantPhone?.trim()),
    hasTenantEmail: Boolean(job.tenantEmail?.includes("@")),
    vacant: job.vacant === true,
    contactParty: job.contactParty,
    customer: job.customer,
    tenant: job.tenant,
    tenantCount: job.tenantCount,
    bookingAllowed: test,
  };
}
