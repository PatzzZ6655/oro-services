import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Authed } from "@/app/jobs/authed";
import { JobRecordScreen } from "@/components/jobs/job-record-screen";
import { Screen, Spinner } from "@/components/jobs/ui";
import { isBusiness } from "@/lib/jobs-app/types";
import {cookies} from "next/headers";
import {JOBS_COOKIE,readJobsSession} from "@/lib/jobs-app/session";
import {staffRole} from "@/lib/auth/session";
import {managedCalendarPilot} from "@/lib/platform/integrations/manual-provider-runtime";
import {providerDatabaseUrl} from "@/lib/platform/integrations/provider-admission";

export const metadata: Metadata = { title: "Job" };

export default function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ business?: string }>;
}) {
  return (
    <Suspense fallback={<Screen title="Job"><Spinner label="Opening" /></Screen>}>
      <JobPage params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function JobPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ business?: string }>;
}) {
  await connection();
  const { id } = await params;
  const query = await searchParams;
  const business = isBusiness(query.business) ? query.business : "emoro";
  const session=process.env.ORO_MANUAL_PROVIDER_ENTRY==="1"?await readJobsSession((await cookies()).get(JOBS_COOKIE)?.value):null;
  const pilot=session&&staffRole(session.email)==="owner"&&providerDatabaseUrl("calendar")?managedCalendarPilot(process.env):null;
  const manualCalendar=pilot&&pilot.jobId===id&&pilot.legalEntityId===business?{lane:"calendar" as const,business,selectionId:pilot.selectionId}:undefined;
  return (
    <Authed>
      <JobRecordScreen id={id} business={business} manualCalendar={manualCalendar} />
    </Authed>
  );
}
