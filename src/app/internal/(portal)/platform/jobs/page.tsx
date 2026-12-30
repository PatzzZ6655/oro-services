import { redirect } from "next/navigation";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/current";
import { staffRole } from "@/lib/auth/session";
import { statusEditEnabled } from "@/lib/job-status/edit";
import { melbourneToday } from "@/lib/appointments";
import { PlatformJobsBoard } from "@/components/internal/platform-jobs-board";
import { loadCachedBoard } from "@/lib/platform-jobs/live";
import { prepareJobBoard } from "@/lib/platform/jobs/store";
import type { BoardLoad } from "@/lib/platform-jobs/read";
import type { SampleJob } from "@/lib/platform-jobs/sample";

export const metadata = { title: "Jobs board", robots: { index: false, follow: false } };

export const maxDuration = 60;

export default function Page() {
  return (
    <Suspense fallback={<JobsFallback />}>
      <Board />
    </Suspense>
  );
}

function JobsFallback() {
  return (
    <div className="min-h-screen bg-slate-50">
      <p className="px-4 py-16 text-sm text-slate-600">Loading jobs…</p>
    </div>
  );
}

function boardNote(load: Extract<BoardLoad, { status: "ready" }>): string {
  const { jobCounts, notionJobCounts, unmapped } = load.read;
  const parts = [
    `Emoro ${jobCounts.emoro} of ${notionJobCounts.emoro} Notion jobs`,
    `Emporo ${jobCounts.emporo} of ${notionJobCounts.emporo} Notion jobs`,
  ];
  if (load.unreadable.length > 0) parts.push(`could not read ${load.unreadable.join(", ")}`);
  if (unmapped.length > 0) {
    const shown = unmapped.slice(0, 6).map((gap) => `${gap.status} (${gap.count})`);
    const more = unmapped.length > 6 ? ", …" : "";
    parts.push(`not in the colour key: ${shown.join(", ")}${more}`);
  }
  return parts.join(" · ");
}

function boardProblem(load: BoardLoad): string {
  if (load.status === "unconfigured") return "Notion is not connected, so there are no jobs to show.";
  if (load.status === "error") return "The job list could not be loaded from Notion. Nothing was changed.";
  return "";
}

async function Board() {
  const user = await requireUser();
  if (neonOnlyOn()) redirect("/jobs/list");
  const today = melbourneToday();
  const load = await loadCachedBoard(today);
  const loaded: SampleJob[] = load.status === "ready" ? load.read.jobs : [];
  const stored = await prepareJobBoard(loaded);
  return (
    <PlatformJobsBoard
      email={user.email}
      name={user.name}
      today={today}
      jobs={stored.jobs}
      note={load.status === "ready" ? boardNote(load) : ""}
      problem={boardProblem(load)}
      storageNote={stored.note}
      statusEdit={statusEditEnabled() && staffRole(user.email) === "owner"}
    />
  );
}
