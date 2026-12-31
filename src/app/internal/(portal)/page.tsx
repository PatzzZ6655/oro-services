import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { jobsGoogleConfigured } from "@/lib/jobs-app/google";
import { staffPortalLanding } from "@/lib/internal/portal-entry";
import { requireUser } from "@/lib/auth/current";
import { PortalHome } from "@/components/internal/portal-home";
import { PortalFallback, PortalFrame } from "@/components/internal/portal-frame";
import { loadCachedPortalOverview } from "@/lib/internal/portal-overview-load";

export const maxDuration = 60;

export default function Page({ searchParams }: { searchParams: Promise<{ legacy?: string | string[] }> }) {
  return (
    <Suspense fallback={<PortalFallback />}>
      <Hub searchParams={searchParams} />
    </Suspense>
  );
}

async function Hub({ searchParams }: { searchParams: Promise<{ legacy?: string | string[] }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const landing = staffPortalLanding({ email: user.email, jobsConfigured: jobsGoogleConfigured(), legacy: params.legacy });
  if (landing) redirect(landing);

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
