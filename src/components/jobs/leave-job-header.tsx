"use client";

import Link from "next/link";
import { ActionHint } from "@/components/jobs/action-hint";
import { leaveSwitchLabel } from "@/lib/job-action-hints";
import { leaveJobHeading, type LeaveChoice } from "@/lib/jobs-app/leave-heading";
import type { Business } from "@/lib/jobs-app/types";

export function LeaveJobHeader({ address, title, tenant, business, onSwitch }: { address: string; title?: string; tenant: string; business: Business | ""; onSwitch?: () => void }) {
  const heading = leaveJobHeading({ address, title, tenant, business });
  if (!heading.address) return null;
  return (
    <header className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-lg font-semibold">{heading.address}</p>
        {heading.detail ? <p className="text-sm text-neutral-500">{heading.detail}</p> : null}
      </div>
      {onSwitch ? (
        <div className="flex shrink-0 flex-col items-end">
          <button type="button" onClick={onSwitch} className="text-sm font-semibold underline">{leaveSwitchLabel}</button>
          <ActionHint id="leaveSwitch" />
        </div>
      ) : null}
    </header>
  );
}

export function LeaveJobPicker({ jobs }: { jobs: readonly LeaveChoice[] }) {
  if (jobs.length === 0) return <p className="text-lg">No jobs to leave.</p>;
  return (
    <div className="flex flex-col gap-3">
      {jobs.map((job) => (
        <Link key={`${job.business}:${job.jobId}`} href={`/jobs/leave?job=${encodeURIComponent(job.jobId)}&business=${encodeURIComponent(job.business)}`} className="rounded-2xl border border-black px-4 py-3">
          <LeaveJobHeader address={job.address} title={job.title} tenant={job.tenant} business={job.business} />
        </Link>
      ))}
    </div>
  );
}
