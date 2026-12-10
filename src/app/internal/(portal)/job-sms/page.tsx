import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { requireUser } from "@/lib/auth/current";
import { JobSmsScreen } from "@/components/internal/job-sms-screen";
import { PortalFallback, PortalFrame } from "@/components/internal/portal-frame";
import { findSmsPick } from "@/lib/sms-job-pick";
import { loadSmsPicks } from "@/lib/sms-job-pick-live";
import { loadIntroDetails } from "@/lib/platform/jobs/intro-details";

export const metadata: Metadata = {
  title: "SMS for a job",
  robots: { index: false, follow: false },
};

export default function Page({ searchParams }: { searchParams: Promise<{ job?: string }> }) {
  return (
    <Suspense fallback={<PortalFallback />}>
      <JobSms searchParams={searchParams} />
    </Suspense>
  );
}

async function JobSms({ searchParams }: { searchParams: Promise<{ job?: string }> }) {
  await connection();
  const user = await requireUser();
  const query = await searchParams;
  const initialId = (query.job ?? "").trim().slice(0, 120);
  let initialJob = null;
  let initialNote = "";
  if (initialId) {
    const loaded = await loadSmsPicks();
    if (!loaded.ok) initialNote = loaded.message;
    else {
      const found = findSmsPick(loaded.jobs, initialId);
      if (!found) initialNote = "That job was not found.";
      else initialJob = { ...found, ...(await loadIntroDetails(found.id)) };
    }
  }
  return (
    <PortalFrame email={user.email} name={user.name} showLogo={false}>
      <h1 className="text-2xl font-semibold text-brand-navy">SMS for an existing job</h1>
      <p className="mt-2 text-sm leading-relaxed text-slate-600">
        Search Emoro and Emporo, pick the job, then open Messages with the wording for its status. Nothing is sent from here.
      </p>
      <JobSmsScreen initialJob={initialJob} initialNote={initialNote} />
    </PortalFrame>
  );
}
