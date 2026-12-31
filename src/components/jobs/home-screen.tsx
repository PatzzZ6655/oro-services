"use client";

import Image from "next/image";
import Link from "next/link";
import { dailyQueueScope } from "@/lib/jobs-app/daily-queue-scope";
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
  const [jobsFailed, setJobsFailed] = useState(false);
  const [showAllWaiting, setShowAllWaiting] = useState(false);
  const [money, setMoney] = useState<ReturnType<typeof invoiceMoneySummary> | null>(null);
  const [moneyFailed, setMoneyFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const jobLoad = useRef<Promise<void> | null>(null);
  const moneyLoad = useRef<Promise<void> | null>(null);
  const refreshSeq = useRef(0);
  const loadedOnce = useRef(false);
  const visit = ready && !gone ? loadVisit() : null;
  const matches = filterJobSearch((jobs ?? []).map((job) => ({ ...job, title: job.title ?? "" })), query);
  const allWaiting = jobsToDo(jobs ?? [], (job) => jobStepLinks({
    jobId: job.jobId,
    business: job.business,
    smsHref: job.vacant || job.hasTenantPhone !== false ? "group" : "",
    bookingAllowed: job.bookingAllowed,
    native: job.native === true,
    notionPageId: job.notionPageId,
  }));
  const jobByKey = new Map((jobs ?? []).map(job => [`${job.business}:${job.jobId}`, job]));
  const scopeOf = (item: (typeof allWaiting)[number]) => dailyQueueScope(jobByKey.get(`${item.business}:${item.jobId}`) ?? {});
  const waiting = allWaiting.filter(item => scopeOf(item) === "work");
  const incomplete = allWaiting.filter(item => scopeOf(item) === "review");
  const testWaiting = allWaiting.filter(item => scopeOf(item) === "test");

  const loadJobs = useCallback(async () => {
    if (jobLoad.current) return jobLoad.current;
    const task = (async () => {
      try {
        const data = await postJobs<{ jobs: NoteJob[] }>("/jobs/api/notes/jobs", {});
        setJobs(data.jobs.map(asTodo));
        setJobsFailed(false);
      } catch {
        // A failed request is not an empty work list; preserve last verified data.
        setJobsFailed(true);
      } finally {
        loadedOnce.current = true;
      }
    })();
    jobLoad.current = task;
    try { await task; } finally { if (jobLoad.current === task) jobLoad.current = null; }
  }, []);

  const loadMoney = useCallback(async () => {
    if (moneyLoad.current) return moneyLoad.current;
    const task = (async () => {
      try {
        const data = await postJobs<{ rows: DocListRow[]; remaining?: number }>("/jobs/api/docs", { kind: "invoice", business: "all" });
        const summary = invoiceMoneySummary(data.rows);
        setMoney(summary);
        setMoneyFailed(false);
        if (summary.missing > 0 && (data.remaining ?? 1) > 0) {
          const filled = await postJobs<{ rows: DocListRow[] }>("/jobs/api/docs", { kind: "invoice", business: "all", fill: true });
          setMoney(invoiceMoneySummary(filled.rows));
        }
      } catch {
        setMoneyFailed(true);
      }
    })();
    moneyLoad.current = task;
    try { await task; } finally { if (moneyLoad.current === task) moneyLoad.current = null; }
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
      <div className="flex flex-wrap items-center gap-3">
        <Image src="/jobs/icons/apple-touch-icon-jobs.png" alt="" width={48} height={48} preload className="h-12 w-12" />
        <p className="text-lg font-semibold">ORO Jobs</p>
        <div className="w-full min-[1100px]:ml-auto min-[1100px]:w-auto">
          <DeskNav current="today" />
        </div>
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
      <nav aria-label="Quick work navigation" className="grid grid-cols-2 gap-2">
        <a href="/jobs/new" target="_blank" rel="noopener noreferrer" className="flex min-h-14 items-center justify-center rounded-2xl bg-black text-lg font-semibold text-white">New job</a>
        <a href="/jobs/schedule" target="_blank" rel="noopener noreferrer" className="flex min-h-14 items-center justify-center rounded-xl border border-neutral-300 text-sm font-semibold">Schedule</a>
      </nav>
      <details className="rounded-2xl border border-neutral-300 px-4 py-3">
        <summary className="min-h-11 cursor-pointer font-semibold">More tools</summary>
        <div className="grid grid-cols-2 gap-2">
          <a href="/internal/sms-reply" target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center justify-center rounded-xl border border-neutral-300 text-sm font-semibold">SMS reply</a>
          <a href="/jobs/leave" target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center justify-center rounded-xl border border-neutral-300 text-sm font-semibold">Leave</a>
          <a href="/jobs/photos" target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center justify-center rounded-xl border border-neutral-300 text-sm font-semibold">Photos</a>
          <a href="/jobs/voucher" target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center justify-center rounded-xl border border-neutral-300 text-sm font-semibold">Apply voucher</a>
        </div>
      </details>
      {money === null && !moneyFailed ? <p className="text-sm text-slate-600">Loading money owed</p> : null}
      {money ? (
        <section className="rounded-2xl border border-black px-4 py-3 text-sm">
          <p className="font-semibold">Money owed</p>
          <p className="mt-1">Sent, unpaid {money.unpaid}</p>
          <p>Overdue {money.overdue}</p>
          {money.missing > 0 ? <p className="text-slate-600">{money.missing} unpaid invoice{money.missing === 1 ? "" : "s"} left out because the amount is missing.</p> : null}
          {money.ranged > 0 ? <p className="text-slate-600">{money.ranged} unpaid invoice{money.ranged === 1 ? " has" : "s have"} a non-exact amount and is not included.</p> : null}
        </section>
      ) : null}
      {moneyFailed ? <p role="alert" className="text-sm text-amber-800">{money ? "Money owed refresh incomplete. Last available figures shown." : "Money owed could not load. Refresh to retry."}</p> : null}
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
          {matches.length === 0 ? <li className="text-base">{jobsFailed ? "Search data unavailable. Refresh to retry." : jobs === null ? "Loading jobs" : "No matching job."}</li> : null}
          {matches.slice(0, 12).map((item) => (
            <li key={`${item.business}-${item.jobId}`}>
              <Link href={`/jobs/job/${item.jobId}?business=${item.business}`} className="block rounded-2xl border border-black px-4 py-3">
                <span className="block text-base font-semibold">{item.address || item.title || "Incomplete job"}</span>
                {dailyQueueScope(item) !== "work" ? <span className="block text-xs font-semibold text-amber-800">{dailyQueueScope(item) === "test" ? "Test job" : "Needs record review"}</span> : null}
                <span className="block text-sm">{hiddenName(item.tenant ?? "") ? (item.customer || item.title) : (item.tenant || item.customer || item.title)}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">To do</h2>
          {jobs && !jobsFailed ? <span className="text-sm text-neutral-600">{waiting.length} waiting</span> : null}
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
        {jobs === null && !jobsFailed ? <p className="text-base">Loading</p> : null}
        {jobsFailed ? <p role="alert" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">{jobs ? "Could not refresh. Last available jobs shown; verify before acting." : "Jobs could not load. Refresh to retry."}</p> : null}
        {refreshing && jobs !== null ? <p className="text-sm" role="status">Refreshing</p> : null}
        {jobs && !jobsFailed && waiting.length === 0 ? <p className="text-base">Nothing waiting.</p> : null}
        {incomplete.length > 0 ? <details className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2">
          <summary className="min-h-11 cursor-pointer font-semibold text-sm text-amber-950">Records to verify ({incomplete.length})</summary>
          <p className="text-sm text-amber-950">Address or status is missing. Inspect before taking action.</p>
          <ul className="mt-2 space-y-2">{incomplete.map(item => <li key={`${item.business}-${item.jobId}`}><Link className="block min-h-11 text-sm underline" href={`/jobs/job/${item.jobId}?business=${item.business}`}>{item.address || "Incomplete job"} · {businessLabel(item.business === "emporo" ? "emporo" : "emoro")}</Link></li>)}</ul>
        </details> : null}
        <ul className="grid gap-2 min-[1100px]:grid-cols-2">
          {(showAllWaiting ? waiting : waiting.slice(0, 12)).map((item) => {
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
            <li key={`${item.business}-${item.jobId}`} className="rounded-xl border border-neutral-300 px-4 py-3">
              <Link href={item.href} {...(item.href.startsWith("/jobs/job/") ? {} : {target:"_blank",rel:"noopener noreferrer"})} className="block">
                <span className="block text-base font-semibold">{item.address}</span>
                <span className="block text-sm">{contact}</span>
                <span className="mt-1 block text-sm">{item.stage}</span>
                <span className="mt-1 inline-flex min-h-8 items-center rounded-full border border-black bg-black px-3 text-sm text-white">{item.label}</span>
              </Link>
              <details className="mt-2">
                <summary className="min-h-11 cursor-pointer text-sm font-semibold">More actions</summary>
                <div className="mt-2 flex flex-wrap gap-2">
                  {phone ? <a href={`tel:${phone}`} onClick={() => { try { sessionStorage.setItem(`oro.callReturn.${item.jobId.replace(/-/g, "")}`, JSON.stringify({ jobId: item.jobId, business: item.business })); } catch { /* Call still opens. */ } }} className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Call</a> : null}
                  {job?.address && /[a-z]/i.test(job.address) ? <a href={mapsHref(job.address)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Navigate</a> : null}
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
        {waiting.length > 12 ? <button type="button" className="min-h-11 text-sm font-semibold underline" onClick={() => setShowAllWaiting(current => !current)}>{showAllWaiting ? "Show fewer" : `Show all ${waiting.length} jobs`}</button> : null}
        {testWaiting.length > 0 ? <details className="rounded-xl border border-neutral-200 px-3 py-2">
          <summary className="min-h-11 cursor-pointer text-sm font-semibold text-neutral-600">Test jobs ({testWaiting.length})</summary>
          <ul className="space-y-2">{testWaiting.map(item => <li key={`${item.business}-${item.jobId}`}><Link className="block min-h-11 text-sm underline" href={`/jobs/job/${item.jobId}?business=${item.business}`}>{item.address || "Test job"}</Link></li>)}</ul>
        </details> : null}
      </section>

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
