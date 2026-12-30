import { redirect } from "next/navigation";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { Suspense } from "react";
import type { Metadata } from "next";
import { ScheduleShadowScreen } from "@/components/platform/schedule";
import { requireUser } from "@/lib/auth/current";
import { melbourneToday } from "@/lib/appointments";
import { loadCachedBoard } from "@/lib/platform-jobs/live";
import { bookedSchedulePreviews } from "@/lib/platform/schedule/preview";

export const metadata: Metadata = { title: "Schedule" };
export const maxDuration = 60;

export default function Page() {
  return (
    <Suspense fallback={<p className="px-4 py-16 text-sm text-slate-600">Loading schedule…</p>}>
      <Screen />
    </Suspense>
  );
}

async function Screen() {
  await requireUser();
  if (neonOnlyOn()) redirect("/jobs/calendar");
  const today = melbourneToday();
  const load = await loadCachedBoard(today);
  return <ScheduleShadowScreen rows={bookedSchedulePreviews(load, today)} />;
}
