"use client";

import Image from "next/image";
import Link from "next/link";
import { usePreventTodayPullRefresh } from "@/components/jobs/today-pull-guard";
import {operationalWorkLabel} from "@/lib/platform/workflow/display";
import { statusDisplayLabel } from "@/lib/jobs-app/status-display";
import { dailyQueueScope, dailyRecordNeedsReview } from "@/lib/jobs-app/daily-queue-scope";
import { useCallback, useEffect, useRef, useState } from "react";
import { postJobs } from "@/components/jobs/api";
import { useClientReady } from "@/components/jobs/client-ready";
import { VisitSwitch } from "@/components/jobs/visit-switch";
import { Screen } from "@/components/jobs/ui";
import { filterJobSearch } from "@/lib/jobs-app/job-search";
import { jobsHomeRefreshLabel, jobsHomeShouldReload, todayActionPolicy } from "@/lib/jobs-app/home-refresh";
import { jobContactLine, jobsToDo, jobStepLinks, type TodoJob, type TodoRow } from "@/lib/jobs-app/next-step";
import type { NoteJob } from "@/lib/jobs-app/note-groups";
import { isSmsTestJob } from "@/lib/sms-job-statuses";
import { clearStoredLeaveDraft } from "@/lib/jobs-app/leave-draft";
import { businessLabel, isBusiness } from "@/lib/jobs-app/types";
import { focusedTodayRow, prioritizeTodayRows, todayFocusGroup, todayFocusKey } from "@/lib/jobs-app/today-focus";
import { jobWorkspaceHref } from "@/lib/jobs-app/job-workspace-route";
import { mapsHref } from "@/lib/jobs-app/address";
import { hiddenName } from "@/lib/platform/jobs/edit";
import { contactReviewBeforeBooking, usableContactEmail, usableContactPhone } from "@/lib/jobs-app/contact-review";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { WorkspaceFrame } from "@/components/jobs/desk-nav";
import { clearVisitIfMatches, formatMelbourne, loadVisit } from "@/lib/jobs-app/visit";

export function HomeScreen() {
  usePreventTodayPullRefresh();
  const ready = useClientReady();
  const [gone, setGone] = useState(false);
  const [query, setQuery] = useState("");
  const [jobs, setJobs] = useState<TodoJob[] | null>(null);
  const [jobsFailed, setJobsFailed] = useState(false);
  const [showAllWaiting, setShowAllWaiting] = useState(false);
  const [focusedKey, setFocusedKey] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const jobLoad = useRef<Promise<void> | null>(null);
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
  const jobByKey = new Map((jobs ?? []).map(job => [todayFocusKey(job), job]));
  const scopeOf = (item: (typeof allWaiting)[number]) => dailyQueueScope(jobByKey.get(`${item.business}:${item.jobId}`) ?? {});
  const waiting = prioritizeTodayRows(allWaiting.filter(item => scopeOf(item) === "work"), jobByKey);
  const visibleWaiting = showAllWaiting ? waiting : waiting.slice(0, 12);
  const focused = focusedTodayRow(visibleWaiting, focusedKey);
  const focusedJob = focused ? jobByKey.get(todayFocusKey(focused)) : undefined;
  const incomplete = (jobs ?? []).filter(dailyRecordNeedsReview);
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

  const refreshHome = useCallback(async () => {
    const seq = ++refreshSeq.current;
    setRefreshing(true);
    try {
      await loadJobs();
    } finally {
      if (seq === refreshSeq.current) setRefreshing(false);
    }
  }, [loadJobs]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  useEffect(() => {
    const reload = (type: "visibilitychange" | "pageshow" | "focus", persisted = false) => {
      if (!loadedOnce.current) return;
      if (!jobsHomeShouldReload({ type, visibilityState: document.visibilityState, persisted })) return;
      void refreshHome();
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
    clearVisitIfMatches(visit);
    clearStoredLeaveDraft(visit, visit);
    setGone(true);
  }

  return (
    <WorkspaceFrame current="today">
    <Screen
      wide
      title="Today"
      titleIcon={<Image src="/jobs/icons/apple-touch-icon-jobs.png" alt="" width={28} height={28} className="size-7 shrink-0 rounded-md" />}
      compact
      action={
        <form action="/jobs/api/logout" method="post">
          <button type="submit" className="min-h-11 text-sm font-semibold text-neutral-600 underline">
            Sign out
          </button>
        </form>
      }
    >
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
      <nav aria-label="Quick work navigation" className="flex flex-wrap gap-2">
        <Link href="/jobs/new" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-black px-4 text-sm font-semibold text-white">New job</Link>
        <Link href="/jobs/schedule" className="inline-flex min-h-11 items-center justify-center rounded-lg border border-neutral-300 px-4 text-sm font-semibold">Schedule</Link>
      <details className="relative">
        <summary className="flex min-h-11 cursor-pointer items-center rounded-lg border border-neutral-300 px-3 text-sm font-semibold">More tools</summary>
        <div className="absolute right-0 top-full z-20 mt-1 grid w-44 gap-1 rounded-lg border border-neutral-200 bg-white p-2 shadow-lg">
          <a href="/internal/sms-reply" target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center justify-center rounded-xl border border-neutral-300 text-sm font-semibold">SMS reply</a>
          <a href="/jobs/leave" target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center justify-center rounded-xl border border-neutral-300 text-sm font-semibold">Leave</a>
          <a href="/jobs/photos" target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center justify-center rounded-xl border border-neutral-300 text-sm font-semibold">Photos</a>
          <a href="/jobs/voucher" target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center justify-center rounded-xl border border-neutral-300 text-sm font-semibold">Apply voucher</a>
        </div>
      </details>
      </nav>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        <span className="sr-only">Find a job</span>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onFocus={() => {
            if (jobs) return;
            void loadJobs();
          }}
          placeholder="Search address, tenant, or title"
          className="min-h-11 w-full rounded-lg border border-neutral-300 px-3 text-base outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-black"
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
            onClick={() => void refreshHome()}
          >
            {jobsHomeRefreshLabel(refreshing)}
          </button>
        </div>
        {jobs === null && !jobsFailed ? <p className="text-base">Loading</p> : null}
        {jobsFailed ? <p role="alert" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">{jobs ? "Could not refresh. Last available jobs shown; verify before acting." : "Jobs could not load. Refresh to retry."}</p> : null}
        {refreshing && jobs !== null ? <p className="text-sm" role="status">Refreshing</p> : null}
        {jobs && !jobsFailed && waiting.length === 0 ? <p className="text-base">Nothing waiting.</p> : null}
        <p className="sr-only text-sm text-neutral-600 min-[1100px]:not-sr-only">Open visits and today’s work first. Other actions stay on the list.</p>
        <div className="grid items-start gap-5 min-[1100px]:grid-cols-[minmax(17rem,22rem)_minmax(0,1fr)]">
        <ul className="grid gap-2">
          {visibleWaiting.map((item, index) => {
            const job = jobByKey.get(todayFocusKey(item));
            const phone = job?.tenantPhone && usableContactPhone({name:job.tenant,phone:job.tenantPhone}) ? normalizePhone(job.tenantPhone) : null;
            const tenant = hiddenName(job?.tenant ?? item.tenant ?? "") ? "" : (job?.tenant || item.tenant);
            const contact = jobContactLine({
              tenant,
              customer: job?.customer,
              contactParty: job?.contactParty,
              vacant: job?.vacant,
            });
            const key = todayFocusKey(item);
            const group = todayFocusGroup(job);
            const previous = index > 0 ? todayFocusGroup(jobByKey.get(todayFocusKey(visibleWaiting[index-1]))) : null;
            const selected = focused ? todayFocusKey(focused) === key : false;
            const brand = isBusiness(item.business) ? businessLabel(item.business) : "Company needs review";
            const actions = todayActionPolicy({ lastFetchFailed: jobsFailed, actionHref: item.href, jobId: item.jobId, business: item.business });
            return (
            <li key={key}>
              {group !== previous ? <p className="px-1 pb-2 pt-2 text-xs font-semibold uppercase tracking-wide text-neutral-600">{group === "visit" ? "Open visits" : group === "today" ? "Today’s appointments" : "Next actions"}</p> : null}
              <div className={`rounded-lg border px-3 py-2.5 ${selected ? "min-[1100px]:border-neutral-400 min-[1100px]:bg-neutral-50 border-neutral-200" : "border-neutral-200"}`}>
              <Link href={actions.href} {...(actions.href.startsWith("/jobs/job/") ? {} : {target:"_blank",rel:"noopener noreferrer"})} className="block min-[1100px]:hidden">
                <span className="block text-base font-semibold">{item.address}</span>
                <span className="mt-1 block text-sm text-neutral-600">{brand} · {contact}</span>
                <span className="mt-1 block text-sm">{job?.operationalWorkflow?operationalWorkLabel(job.operationalWorkflow):statusDisplayLabel(job?.status ?? "") || "Needs review"}</span>
                <span className="mt-1 inline-flex min-h-8 items-center rounded-full border border-black bg-black px-3 text-sm text-white">{actions.allowQuickActions ? `Next: ${item.label}` : "Open work order · verify refreshed data"}</span>
              </Link>
              <button type="button" aria-pressed={selected} onClick={() => setFocusedKey(key)} className="hidden w-full rounded text-left focus-visible:outline focus-visible:outline-2 min-[1100px]:block">
                <span className="block break-words text-base font-semibold">{item.address}</span>
                <span className="mt-1 block text-xs text-neutral-600">{brand}</span>
                <span className="mt-1 block text-sm text-neutral-700">{job?.operationalWorkflow?operationalWorkLabel(job.operationalWorkflow):statusDisplayLabel(job?.status ?? "") || "Needs review"}</span>
                <span className="mt-1 block text-sm font-semibold">Next: {item.label}</span>
              </button>
              {actions.allowQuickActions ? <details className="mt-2">
                <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold">More actions</summary>
                <div className="mt-2 flex flex-wrap gap-2">
                  {phone ? <a href={`tel:${phone}`} onClick={() => { try { sessionStorage.setItem(`oro.callReturn.${item.jobId.replace(/-/g, "")}`, JSON.stringify({ jobId: item.jobId, business: item.business })); } catch { /* Call still opens. */ } }} className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Call</a> : null}
                  {job?.address && /[a-z]/i.test(job.address) ? <a href={mapsHref(job.address)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Navigate</a> : null}
                  <a href={`/jobs/depart?job=${encodeURIComponent(item.jobId)}&business=${encodeURIComponent(item.business)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Depart</a>
                  <a href={`/jobs/photos?job=${encodeURIComponent(item.jobId)}&business=${encodeURIComponent(item.business)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Photos</a>
                  <a href={`/jobs/leave?job=${encodeURIComponent(item.jobId)}&business=${encodeURIComponent(item.business)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">Leave</a>
                  <a href={`/sms?job=${encodeURIComponent(item.jobId)}&business=${encodeURIComponent(item.business)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-black px-3 text-sm font-semibold">SMS</a>
                </div>
              </details> : null}
              </div>
            </li>
            );
          })}
        </ul>
        <aside aria-label="Selected work order" className="hidden min-w-0 rounded-xl border border-neutral-200 p-5 min-[1100px]:block">
          {focused && focusedJob && isBusiness(focused.business) ? <TodayFocusPanel row={focused} job={focusedJob} stale={jobsFailed} /> :
            <p className="py-8 text-center text-sm text-neutral-600">{focusedKey ? "That job is no longer in this list. Choose another work order." : "Choose a work order to see its next step."}</p>}
        </aside>
        </div>
        {waiting.length > 12 ? <button type="button" className="min-h-11 text-sm font-semibold underline" onClick={() => setShowAllWaiting(current => !current)}>{showAllWaiting ? "Show fewer" : `Show all ${waiting.length} jobs`}</button> : null}
        {testWaiting.length > 0 ? <details className="rounded-xl border border-neutral-200 px-3 py-2">
          <summary className="min-h-11 cursor-pointer text-sm font-semibold text-neutral-600">Test jobs ({testWaiting.length})</summary>
          <ul className="space-y-2">{testWaiting.map(item => <li key={`${item.business}-${item.jobId}`}><Link className="block min-h-11 text-sm underline" href={`/jobs/job/${item.jobId}?business=${item.business}`}>{item.address || "Test job"}</Link></li>)}</ul>
        </details> : null}
      </section>
      {incomplete.length > 0 ? <section aria-label="Record maintenance" className="mt-2">
        <details className="rounded-lg border border-amber-200 bg-amber-50 px-3">
          <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-semibold text-amber-950">Records to verify ({incomplete.length})</summary>
          <p className="text-sm text-amber-950">These records lack an address or status. Review separately; they are not daily work.</p>
          <ul className="mt-2 space-y-2">{incomplete.map(item => <li key={`${item.business}-${item.jobId}`}><Link className="block min-h-11 text-sm underline" href={`/jobs/job/${item.jobId}?business=${item.business}`}>{item.address || item.title || "Incomplete job"} · {isBusiness(item.business) ? businessLabel(item.business) : "Company needs review"}</Link></li>)}</ul>
        </details>
      </section> : null}

    </Screen>
    </WorkspaceFrame>
  );
}

function TodayFocusPanel({ row, job, stale }: { row: TodoRow; job: TodoJob; stale: boolean }) {
  if (!isBusiness(row.business) || todayFocusKey(row) !== todayFocusKey(job)) return null;
  const openJob = jobWorkspaceHref(row.jobId, row.business, "today");
  const when = job.scheduled?.trim();
  const hasTenant = Boolean((job.tenant ?? "").trim()) && !hiddenName(job.tenant);
  const contact = job.vacant ? "Vacant" : hasTenant ? job.tenant : job.contactParty === "owner" || job.contactParty === "landlord" ? ((job.customer ?? "").trim() && !hiddenName(job.customer ?? "") ? job.customer : "Owner details not confirmed") : "Contact details not confirmed";
  return <>
    <p className="text-xs font-semibold text-neutral-600"><span aria-hidden="true" className={`mr-1.5 inline-block size-2 rounded-full ${row.business === "emporo" ? "bg-blue-700" : "bg-amber-600"}`}/>{businessLabel(row.business)}</p>
    <h2 className="mt-2 break-words text-2xl font-semibold tracking-tight">{row.address}</h2>
    {job.title && job.title !== row.address ? <p className="mt-2 break-words text-sm text-neutral-600">{job.title}</p> : null}
    <section className="mt-5 rounded-lg border border-neutral-200 bg-neutral-50 px-4 py-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-neutral-600">Next step</p>
      <h3 className="mt-1 text-lg font-semibold">{row.label}</h3>
      <p className="mt-1 text-sm text-neutral-600">Status: {job.operationalWorkflow?operationalWorkLabel(job.operationalWorkflow):statusDisplayLabel(job.status ?? "") || "Needs review"}</p>
      {stale ? <p role="alert" className="mt-3 text-sm text-amber-900">Last available data. Refresh before acting.</p> :
        <div className="mt-4 flex flex-wrap gap-2">
          <Link href={row.href} {...(row.href.startsWith("/jobs/job/") ? {} : {target:"_blank",rel:"noopener noreferrer"})} className="inline-flex min-h-11 items-center rounded-lg bg-black px-4 text-sm font-semibold text-white">{row.href.startsWith("/jobs/job/") ? "Open work order" : row.label}</Link>
          {row.href.startsWith("/jobs/job/") ? null : <Link href={openJob} className="inline-flex min-h-11 items-center rounded-lg border border-neutral-300 px-4 text-sm font-semibold">Open work order</Link>}
        </div>}
    </section>
    <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4 border-t border-neutral-200 pt-4 text-sm">
      <div><dt className="text-neutral-600">Appointment</dt><dd className="mt-1 break-words font-semibold">{when ? (when.length === 10 ? when : formatMelbourne(when)) : "Not recorded"}</dd></div>
      <div><dt className="text-neutral-600">Contact</dt><dd className="mt-1 break-words font-semibold">{contact}</dd></div>

    </dl>
  </>;
}

function asTodo(job: NoteJob): TodoJob {
  const test = isSmsTestJob(job.title) || isSmsTestJob(job.address) || isSmsTestJob(job.tenant);
  const contact = {name:job.tenant,phone:job.tenantPhone,email:job.tenantEmail};
  const hasPhone = usableContactPhone(contact);
  const hasEmail = usableContactEmail(contact);
  return {
    ...job,
    contactReview: contactReviewBeforeBooking({...job,hasPhone,hasEmail}),
    introStatus: job.introEmailStatus,
    introAt: job.introEmailAt,
    hasTenantPhone: job.vacant === true || hasPhone,
    hasTenantEmail: hasEmail,
    vacant: job.vacant === true,
    contactParty: job.contactParty,
    customer: job.customer,
    tenant: job.tenant,
    tenantCount: job.tenantCount,
    bookingAllowed: test,
  };
}
