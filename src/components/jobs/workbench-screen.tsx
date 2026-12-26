"use client";

import { useEffect, useMemo, useState } from "react";
import { JobsClientError, getJobs, postJobs } from "@/components/jobs/api";
import { DeskNav } from "@/components/jobs/desk-nav";
import { Alert, JobsButton, Spinner } from "@/components/jobs/ui";
import { simulateReviewAction } from "@/lib/platform/workbench/review";
import type {
  TrackerJobCard,
  WorkbenchActivityEvent,
  WorkbenchBusinessFilter,
  WorkbenchReviewItem,
  WorkbenchSnapshot,
  WorkbenchSourceChip,
  WorkbenchTab,
} from "@/lib/platform/workbench/types";

type WorkbenchSyncResponse = {
  ok: true;
  snapshot: WorkbenchSnapshot;
  dataStale: boolean;
};

const tabs: { id: WorkbenchTab; label: string }[] = [
  { id: "tracker", label: "Tracker" },
  { id: "review", label: "To review" },
  { id: "activity", label: "Activity" },
];

const companies: { id: WorkbenchBusinessFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "emoro", label: "Emoro" },
  { id: "emporo", label: "Emporo" },
];

function companyClass(tone: "ochre" | "blue"): string {
  return tone === "ochre"
    ? "border-[#c4a35a] bg-[#f8f1de] text-[#8a6a22]"
    : "border-brand-blue bg-blue-50 text-brand-blue";
}

function chipClass(chip: WorkbenchSourceChip): string {
  if (chip.status === "live") return "border-emerald-700 bg-emerald-50 text-emerald-950";
  if (chip.status === "sample") return "border-neutral-400 bg-neutral-50 text-neutral-800";
  return "border-amber-700 bg-amber-50 text-amber-950";
}

function TrackerCard({ job }: { job: TrackerJobCard }) {
  return (
    <article className={`rounded-2xl border bg-white p-4 ${job.urgent ? "border-red-700" : "border-neutral-200"}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${companyClass(job.companyTone)}`}>
          {job.companyLabel}
        </span>
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${job.statusTone}`}>{job.statusLabel}</span>
        {job.urgent ? <span className="rounded-full bg-red-700 px-2 py-0.5 text-xs font-semibold text-white">Urgent safety</span> : null}
        {job.bookingBadgeLabel ? (
          <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${job.bookingBadge === "unverified" ? "bg-amber-100 text-amber-950" : "bg-emerald-100 text-emerald-950"}`}>
            {job.bookingBadgeLabel}
          </span>
        ) : null}
      </div>
      <h3 className="mt-3 text-lg font-semibold">
        {job.mapsHref ? <a href={job.mapsHref} className="underline">{job.addressDisplay}</a> : job.addressDisplay}
      </h3>
      {job.hideTenant ? (
        <p className="mt-1 text-sm text-neutral-500">Tenant details hidden</p>
      ) : (
        <p className="mt-1 text-sm text-neutral-700">
          {[job.tenantFirstName, job.tenantPhone].filter(Boolean).join(" · ")}
          {job.smsHref ? <> · <a href={job.smsHref} className="font-semibold underline">💬 SMS</a></> : null}
        </p>
      )}
      <p className="mt-2 text-sm"><span className="font-semibold">Next step:</span> {job.nextStep}</p>
      {job.lastUpdatedLabel ? <p className="mt-1 text-xs text-neutral-500">Updated {job.lastUpdatedLabel}</p> : null}
      <div className="mt-3 flex flex-wrap gap-3 text-sm font-semibold">
        <a href={job.jobHref} className="underline">Open job</a>
        <a href={job.invoiceHref} className="underline">Invoice editor</a>
        <a href={job.reportHref} className="underline">Plumbing reports</a>
      </div>
    </article>
  );
}

function ReviewCard({
  item,
  onPreview,
}: {
  item: WorkbenchReviewItem;
  onPreview: (id: string, action: "approve" | "dismiss") => void;
}) {
  return (
    <article className="flex h-full flex-col rounded-2xl border border-neutral-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${companyClass(item.business === "emoro" ? "ochre" : "blue")}`}>
          {item.business === "emoro" ? "Emoro" : "Emporo"}
        </span>
        {item.priority === "urgent" ? <span className="rounded-full bg-red-700 px-2 py-0.5 text-xs font-semibold text-white">Urgent</span> : null}
        <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-semibold text-neutral-700">{item.status}</span>
        <span className="rounded-full border border-black px-2 py-0.5 text-xs font-semibold">Dry-run preview</span>
      </div>
      <h3 className="mt-3 text-lg font-semibold">{item.title}</h3>
      <p className="mt-1 text-sm text-neutral-700">{item.summary}</p>
      <p className="mt-2 text-xs text-neutral-500">Evidence: {item.evidenceSource} · Draft v{item.draftVersion}</p>
      <p className="mt-1 break-all text-xs text-neutral-500">Idempotency: {item.idempotencyKey}</p>
      {item.conflictWarnings.length > 0 ? (
        <ul className="mt-2 flex flex-wrap gap-2">
          {item.conflictWarnings.map((warning) => (
            <li key={warning} className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-950">{warning}</li>
          ))}
        </ul>
      ) : null}
      {item.status === "pending" ? (
        <div className="mt-auto grid grid-cols-2 gap-2 pt-3">
          <JobsButton type="button" onClick={() => onPreview(item.id, "approve")}>Preview approve</JobsButton>
          <JobsButton type="button" variant="outline" onClick={() => onPreview(item.id, "dismiss")}>Preview dismiss</JobsButton>
        </div>
      ) : (
        <p className="mt-auto pt-3 text-sm text-neutral-600">Preview state is {item.status}. Nothing was sent.</p>
      )}
    </article>
  );
}

function ActivityRow({ event }: { event: WorkbenchActivityEvent }) {
  return (
    <li className="rounded-2xl border border-neutral-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
        <span className={`rounded-full border px-2 py-0.5 ${companyClass(event.business === "emoro" ? "ochre" : "blue")}`}>
          {event.business === "emoro" ? "Emoro" : "Emporo"}
        </span>
        <span className="uppercase tracking-wide text-neutral-500">{event.kind}</span>
      </div>
      <p className="mt-2 text-sm">{event.summary}</p>
      <p className="mt-1 text-xs text-neutral-500">{event.occurredLabel} · {event.sourceTable}</p>
    </li>
  );
}

export function WorkbenchScreen() {
  const [tab, setTab] = useState<WorkbenchTab>("tracker");
  const [business, setBusiness] = useState<WorkbenchBusinessFilter>("all");
  const [snapshot, setSnapshot] = useState<WorkbenchSnapshot | null>(null);
  const [reviews, setReviews] = useState<WorkbenchReviewItem[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void getJobs<WorkbenchSnapshot>(`/jobs/api/workbench?business=${encodeURIComponent(business)}`)
      .then((data) => {
        if (cancelled) return;
        setSnapshot(data);
        setReviews(data.review.items);
        setError("");
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setError(caught instanceof JobsClientError ? caught.message : "The workbench could not load.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [business]);

  const trackerJobs = snapshot?.tracker.jobs ?? [];
  const activity = snapshot?.activity.events ?? [];
  const pendingCount = useMemo(() => reviews.filter((item) => item.status === "pending").length, [reviews]);

  function previewReview(id: string, action: "approve" | "dismiss") {
    setReviews((current) => current.map((item) => {
      if (item.id !== id) return item;
      const result = simulateReviewAction(item, action);
      return result.item;
    }));
  }

  async function refreshSync() {
    setSyncing(true);
    try {
      const data = await postJobs<WorkbenchSyncResponse>("/jobs/api/workbench/sync", { business });
      setSnapshot(data.snapshot);
      setReviews(data.snapshot.review.items);
      setError("");
    } catch (caught: unknown) {
      setError(caught instanceof JobsClientError ? caught.message : "The read-only sync could not finish.");
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="min-h-dvh bg-white text-black">
      <header className="border-b border-black px-4 py-3 min-[1100px]:px-6">
        <div className="mx-auto flex max-w-6xl flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <a href="/jobs" className="text-sm font-semibold underline">Jobs</a>
            <span className="hidden min-[1100px]:flex"><DeskNav current="workbench" /></span>
          </div>
          <h1 className="text-xl font-semibold min-[1100px]:text-2xl">Workbench</h1>
          <p className="text-sm text-neutral-600">Tracker, review, and activity for Emoro and Emporo. Read-only sync — nothing is sent.</p>
        </div>
      </header>

      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-4 min-[1100px]:px-6">
        {snapshot?.dataStale ? (
          <p role="alert" className="rounded-2xl border border-amber-700 bg-amber-50 px-4 py-3 text-base text-amber-950">
            {snapshot.staleBanner} · {snapshot.staleBannerZh}. One or more sync sources are stale or failed.
          </p>
        ) : null}
        {error ? <Alert>{error}</Alert> : null}

        <div className="flex flex-wrap items-center gap-2">
          <JobsButton type="button" className="w-auto px-4 text-base" onClick={() => void refreshSync()} disabled={syncing}>
            {syncing ? "Refreshing…" : "Refresh Sync (Read-Only)"}
          </JobsButton>
          {snapshot?.sourceMode ? (
            <span className="rounded-full border border-neutral-300 px-3 py-1 text-xs font-semibold uppercase tracking-wide">
              Source: {snapshot.sourceMode}
            </span>
          ) : null}
          {(snapshot?.sources ?? [
            { source: "platform", status: "sample", label: "Platform", dataStale: false, lastError: "" },
            { source: "gmail", status: "sample", label: "Gmail", dataStale: false, lastError: "" },
            { source: "calendar", status: "sample", label: "Calendar", dataStale: false, lastError: "" },
          ]).map((chip) => (
            <span key={chip.source} className={`rounded-full border px-3 py-1 text-xs font-semibold ${chipClass(chip)}`}>
              {chip.label}: {chip.status}
            </span>
          ))}
        </div>

        <div className="flex flex-wrap gap-2" role="group" aria-label="Company filter">
          {companies.map((company) => (
            <button
              key={company.id}
              type="button"
              className={`min-h-11 rounded-full border px-4 text-sm font-semibold ${business === company.id ? "border-black bg-black text-white" : "border-neutral-300 bg-white"}`}
              onClick={() => setBusiness(company.id)}
            >
              {company.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-3 gap-1 rounded-full border border-black p-1" role="tablist" aria-label="Workbench tabs">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`min-h-11 rounded-full px-2 text-sm font-semibold ${tab === item.id ? "bg-black text-white" : "bg-white"}`}
              onClick={() => setTab(item.id)}
            >
              {item.label}{item.id === "review" && pendingCount > 0 ? ` (${pendingCount})` : ""}
            </button>
          ))}
        </div>

        {loading ? <Spinner label="Opening workbench" /> : null}

        {!loading && tab === "tracker" ? (
          trackerJobs.length === 0 ? (
            <p className="rounded-2xl border border-neutral-200 px-4 py-8 text-center text-sm text-neutral-600">No active jobs in this filter.</p>
          ) : (
            <div className="grid gap-3 min-[1100px]:grid-cols-2">
              {trackerJobs.map((job) => <TrackerCard key={`${job.business}-${job.jobId}`} job={job} />)}
            </div>
          )
        ) : null}

        {!loading && tab === "review" ? (
          reviews.length === 0 ? (
            <p className="rounded-2xl border border-neutral-200 px-4 py-8 text-center text-sm text-neutral-600">Nothing waiting for review.</p>
          ) : (
            <div className="grid gap-3 min-[1100px]:grid-cols-2">
              {reviews.map((item) => <ReviewCard key={item.id} item={item} onPreview={previewReview} />)}
            </div>
          )
        ) : null}

        {!loading && tab === "activity" ? (
          activity.length === 0 ? (
            <p className="rounded-2xl border border-neutral-200 px-4 py-8 text-center text-sm text-neutral-600">No activity in this filter.</p>
          ) : (
            <ol className="grid gap-3">
              {activity.map((event) => <ActivityRow key={event.id} event={event} />)}
            </ol>
          )
        ) : null}
      </div>
    </div>
  );
}
