import {loadWorkflowOverlay,applyWorkflowOverlay} from "@/lib/platform/workflow/surface-overlay";
import {jobsCookieValue,readJobsSession} from "@/lib/jobs-app/session";
import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { listNoteJobs } from "@/lib/jobs-app/job-notes-store";
import { loadOpenDepartures } from "@/lib/jobs-app/open-departure";
import { plainJobId } from "@/lib/jobs-app/visit";
import { loadJobStepMarks } from "@/lib/platform/jobs/step-marks";
import { melbourneYmd } from "@/lib/jobs-app/note-groups";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { openN2AggregateRuntime } from "@/lib/platform/cutover/n2-runtime";
import { verifiedNoteContacts } from "@/lib/jobs-app/verified-note-contacts";

export const maxDuration = 30;

export async function POST(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const listed = await listNoteJobs();
  if (listed.status !== 200) return jobsJson({ ok: false, error: "upstream", message: listed.message }, listed.status);
  const marks = await loadJobStepMarks(listed.jobs.map((job) => job.jobId));
  const open = new Set((await loadOpenDepartures()).map((visit) => `${visit.business}:${plainJobId(visit.jobId)}`));
  const source = neonOnlyOn() ? await verifiedNoteContacts(listed.jobs, await openN2AggregateRuntime().catch(() => null)) : listed.jobs;
  let visible:Awaited<ReturnType<typeof listNoteJobs>>["jobs"];
  try{const session=await readJobsSession(jobsCookieValue(request));visible=applyWorkflowOverlay(source,await loadWorkflowOverlay(session?.email??""));}catch{return jobsJson({ok:false,error:"upstream",message:"Workflow status could not be verified."},503);}
  const jobs = visible.map((job) => ({ ...job, ...marks.get(job.jobId.replace(/-/g, "")), openDeparture: open.has(`${job.business}:${plainJobId(job.jobId)}`) }));
  return jobsJson({ ok: true, today: melbourneYmd(new Date()), jobs });
}
