import { after, connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { attachSkippedPhotoFolder, loadOpenDepartures, pickOpenDeparture, recordSkippedDeparture } from "@/lib/jobs-app/open-departure";
import { recordFlowSkip, recordStepSkip } from "@/lib/platform/jobs/step-marks";
import { leaveReviewLink } from "@/lib/platform/leave/plan";
import { isBusiness } from "@/lib/jobs-app/types";

export const maxDuration = 30;

export async function GET(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const url = new URL(request.url);
  const jobId = url.searchParams.get("job") ?? "";
  const business = url.searchParams.get("business") ?? "";
  const rows = await loadOpenDepartures(jobId);
  const visit = pickOpenDeparture(rows, { jobId, business: isBusiness(business) ? business : "" });
  return jobsJson({ ok: true, visit });
}

export async function POST(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as { action?: unknown; jobId?: unknown; business?: unknown; title?: unknown; address?: unknown; status?: unknown; step?: unknown } | null;
  const jobId = typeof body?.jobId === "string" ? body.jobId.trim() : "";
  if (!jobId) return jobsJson({ ok: false, message: "Choose a job. Nothing was sent." }, 400);
  const business = isBusiness(body?.business) ? body.business : "emoro";
  if (body?.action === "review-link") {
    const address = typeof body.address === "string" ? body.address : "";
    return jobsJson({ ok: true, reviewLink: leaveReviewLink({ business, jobId, address }), sends: false });
  }
  if (body?.action === "skip-depart") {
    const saved = await recordSkippedDeparture({
      jobId,
      business,
      title: typeof body.title === "string" ? body.title : "",
      address: typeof body.address === "string" ? body.address : "",
      status: typeof body.status === "string" ? body.status : "",
      linkNow: false,
    });
    if (saved.ok) {
      const title = saved.visit.title;
      after(() => attachSkippedPhotoFolder({ jobId, business, title }).catch(() => undefined));
    }
    return jobsJson(saved, saved.ok ? 200 : 502);
  }
  if (body?.action === "skip-photo") {
    const saved = await recordFlowSkip({ jobId, step: "photo" });
    return jobsJson(saved, saved.ok ? 200 : 502);
  }
  if (body?.action === "skip-step" && (body.step === "intro" || body.step === "sms")) {
    const saved = await recordStepSkip({ business, jobId, step: body.step });
    return jobsJson(saved, saved.ok ? 200 : 502);
  }
  return jobsJson({ ok: false, message: "That action is not available. Nothing was sent." }, 400);
}
