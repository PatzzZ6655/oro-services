import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { testLeaveInstead } from "@/lib/jobs-app/leave-test";
import { isBusiness } from "@/lib/jobs-app/types";
import { leaveJob } from "@/lib/jobs-app/webhooks";
import { nativeLeaveResult } from "@/lib/platform/leave/run";

export const maxDuration = 60;

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
  }
  const native = await nativeLeaveResult(form);
  const skipped = native ? null : await testLeaveInstead(form);
  const result = native ?? (skipped ? { status: 200, body: skipped } : await leaveJob(form));
  if (!result.body.ok || result.body.outcome !== "complete") return jobsJson(result.body, result.status);
  const business = form.get("business");
  const jobValue = form.get("jobId");
  const jobId = typeof jobValue === "string" ? jobValue.trim() : "";
  if (!isBusiness(business) || !jobId) return jobsJson(result.body, result.status);
  const { loadCompletionPlan } = await import("@/lib/platform/leave/completion-send");
  const completion = await loadCompletionPlan({
    business,
    jobId,
    includeVoucher: form.get("includeVoucher") === "1",
    includeReview: form.get("includeReview") === "1",
  }).catch(() => null);
  return jobsJson({ ...result.body, completion, hidePersonalSms: true }, result.status);
}
