import { Suspense } from "react";
import { connection } from "next/server";
import { requireUser } from "@/lib/auth/current";
import { PortalHome } from "@/components/internal/portal-home";
import { PortalFallback, PortalFrame } from "@/components/internal/portal-frame";
import { loadCachedPortalOverview } from "@/lib/internal/portal-overview-load";

export const maxDuration = 60;

export default function Page() {
  return (
    <Suspense fallback={<PortalFallback />}>
      <Hub />
    </Suspense>
  );
}

async function Hub() {
  const user = await requireUser();

  return (
    <PortalFrame email={user.email} name={user.name} wide>
      <h1 className="text-2xl font-semibold text-brand-navy">Staff portal</h1>
      <Suspense fallback={<JobsOverviewPlaceholder />}>
        <JobsOverview />
      </Suspense>
    </PortalFrame>
  );
}

function JobsOverviewPlaceholder() {
  return <p className="mt-4 text-sm text-slate-600">Loading jobs…</p>;
}

async function JobsOverview() {
  await connection();
  const overview = await loadCachedPortalOverview();
  return <PortalHome overview={overview} />;
}
