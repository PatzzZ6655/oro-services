import { siteUrl } from "@/lib/content";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { testLeaveInstead } from "@/lib/jobs-app/leave-test";
import { isBusiness } from "@/lib/jobs-app/types";
import { leaveJob } from "@/lib/jobs-app/webhooks";
import { nativeLeaveResult } from "@/lib/platform/leave/run";
import { leaveFeedbackCopy } from "@/lib/platform/feedback/copy";
import { feedbackSecret, signFeedbackToken } from "@/lib/platform/feedback/token";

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
  const token = signFeedbackToken({ jobId, business, address: result.body.address }, feedbackSecret());
  const link = token ? `${siteUrl}/rate/${token}` : "The rating link is not ready.";
  const reply = result.body.vacant !== true && Boolean(result.body.replyTo?.trim());
  const preview = leaveFeedbackCopy({ business, address: result.body.address, link, firstName: result.body.tenant, reply });
  const hidePersonalSms = process.env.PLATFORM_AUTOMATION_LIVE === "1";
  return jobsJson({ ...result.body, feedbackPreview: preview, hidePersonalSms }, result.status);
}
