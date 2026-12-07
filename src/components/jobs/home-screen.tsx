"use client";

import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { useClientReady } from "@/components/jobs/client-ready";
import { VisitSwitch } from "@/components/jobs/visit-switch";
import { Screen, fieldClass } from "@/components/jobs/ui";
import { filterJobSearch, type SearchableJob } from "@/lib/jobs-app/job-search";
import { clearStoredLeaveDraft } from "@/lib/jobs-app/leave-draft";
import { businessLabel } from "@/lib/jobs-app/types";
import { clearVisit, formatMelbourne, loadVisit } from "@/lib/jobs-app/visit";

export function HomeScreen() {
  const ready = useClientReady();
  const [gone, setGone] = useState(false);
  const [query, setQuery] = useState("");
  const [jobs, setJobs] = useState<SearchableJob[] | null>(null);
  const visit = ready && !gone ? loadVisit() : null;
  const matches = filterJobSearch(jobs ?? [], query);

  function clearDeparture() {
    clearVisit();
    clearStoredLeaveDraft();
    setGone(true);
  }

  return (
    <Screen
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
        <Image src="/jobs/icons/apple-touch-icon.png" alt="" width={48} height={48} preload className="h-12 w-12" />
        <p className="text-lg font-semibold">ORO Jobs</p>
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
      <label className="mt-2 flex flex-col gap-2 text-base">
        Find a job
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onFocus={() => {
            if (jobs) return;
            postJobs<{ jobs: SearchableJob[] }>("/jobs/api/notes/jobs", {})
              .then((data) => setJobs(data.jobs))
              .catch((reason: unknown) => setJobs(reason instanceof JobsClientError ? [] : []));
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
              <Link href={`/jobs/job/${item.jobId}?business=${item.business}`} className="block rounded-2xl border border-black px-4 py-3">
                <span className="block text-base font-semibold">{item.address || item.title}</span>
                <span className="block text-sm">{item.tenant || item.customer || item.title}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-2 flex flex-col gap-3">
        <Link href="/jobs/new" className="flex min-h-16 items-center justify-center rounded-2xl bg-black text-xl font-semibold text-white">
          New job
        </Link>
        <Link href="/jobs/schedule" className="flex min-h-16 items-center justify-center rounded-2xl bg-black text-xl font-semibold text-white">
          Schedule
        </Link>
        <Link href="/jobs/calendar" className="flex min-h-16 items-center justify-center rounded-2xl bg-black text-xl font-semibold text-white">
          Calendar
        </Link>
        <Link href="/internal/sms-reply" className="flex min-h-16 items-center justify-center rounded-2xl bg-black text-xl font-semibold text-white">
          SMS reply
        </Link>
        <Link href="/jobs/leave" className="flex min-h-16 items-center justify-center rounded-2xl bg-black text-xl font-semibold text-white">
          Leave
        </Link>
        <Link href="/jobs/photos" className="flex min-h-16 items-center justify-center rounded-2xl bg-black text-xl font-semibold text-white">
          Photos
        </Link>
        <Link href="/jobs/voucher" className="flex min-h-16 items-center justify-center rounded-2xl bg-black text-xl font-semibold text-white">
          Apply voucher
        </Link>
      </div>
    </Screen>
  );
}
