import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { ScheduleScreen } from "@/components/jobs/schedule-screen";
import { Screen, Spinner } from "@/components/jobs/ui";
import { currentUser } from "@/lib/auth/current";
import { JOBS_COOKIE, readJobsSession } from "@/lib/jobs-app/session";
import { readChasePageToken } from "@/lib/job-status/chase";
import { calendarSyncEnabled } from "@/lib/platform/calendar/write";
import { realSwitchOn } from "@/lib/platform/real-switch";
import { calendarSyncRealJobs, nativeScheduleEmail } from "@/lib/platform/test-job";

export const metadata: Metadata = { title: "Schedule", robots: { index: false, follow: false } };

export default function Page({ searchParams }: { searchParams: Promise<{ job?: string; business?: string; t?: string }> }) {
  return (
    <Suspense fallback={<Screen title="Schedule"><Spinner label="Opening" /></Screen>}>
      <Schedule searchParams={searchParams} />
    </Suspense>
  );
}

async function Schedule({ searchParams }: { searchParams: Promise<{ job?: string; business?: string; t?: string }> }) {
  await connection();
  const query = await searchParams;
  const jobId = (query.job ?? "").trim();
  const token = query.t ?? "";
  const page = token ? readChasePageToken(token, process.env.TELEGRAM_WEBHOOK_SECRET ?? "") : null;
  const signed = Boolean(page && page.kind === "book" && page.jobId === jobId);
  const session = await readJobsSession((await cookies()).get(JOBS_COOKIE)?.value);
  const staff = await currentUser().catch(() => null);
  if (!session && !staff && !signed) redirect("/jobs/login");
  return (
    <ScheduleScreen
      jobId={page?.jobId || jobId}
      business={query.business ?? ""}
      token={signed ? token : ""}
      calendarSync={calendarSyncEnabled()}
      calendarReal={calendarSyncRealJobs() || realSwitchOn(process.env, "calendar")}
      scheduleMail={nativeScheduleEmail()}
      realBooking={realSwitchOn(process.env, "calendar")}
    />
  );
}
