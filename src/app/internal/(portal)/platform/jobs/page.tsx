import { Suspense } from "react";
import { requireUser } from "@/lib/auth/current";
import { melbourneToday } from "@/lib/appointments";
import { PortalFallback } from "@/components/internal/portal-frame";
import { PlatformJobsBoard } from "@/components/internal/platform-jobs-board";
import { sampleJobs } from "@/lib/platform-jobs/sample";

export const metadata = { title: "Jobs board", robots: { index: false, follow: false } };

export default function Page() {
  return (
    <Suspense fallback={<PortalFallback />}>
      <Board />
    </Suspense>
  );
}

async function Board() {
  const user = await requireUser();
  const today = melbourneToday();
  return <PlatformJobsBoard email={user.email} name={user.name} today={today} jobs={sampleJobs(today)} />;
}
