import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { isBusiness } from "@/lib/jobs-app/types";
import { loadCompletionPlan, sendCompletionMessage } from "@/lib/platform/leave/completion-send";

export const maxDuration = 60;

export async function POST(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as {
    action?: unknown;
    business?: unknown;
    jobId?: unknown;
    includeVoucher?: unknown;
    includeReview?: unknown;
    confirm?: unknown;
  } | null;
  const business = body?.business;
  const jobId = typeof body?.jobId === "string" ? body.jobId.trim() : "";
  if (!isBusiness(business) || !jobId) return jobsJson({ ok: false, message: "Choose a job. Nothing was sent." }, 400);
  const includeVoucher = body?.includeVoucher === true;
  const includeReview = body?.includeReview === true;
  if (body?.action === "plan") {
    const plan = await loadCompletionPlan({ business, jobId, includeVoucher, includeReview });
    if (!plan) return jobsJson({ ok: false, message: "That job could not be read. Nothing was sent." }, 404);
    return jobsJson({ ok: true, plan, sends: false });
  }
  if (body?.action !== "send") return jobsJson({ ok: false, message: "That action is not available. Nothing was sent." }, 400);
  const sent = await sendCompletionMessage({
    business,
    jobId,
    includeVoucher,
    includeReview,
    confirm: body.confirm === true,
  });
  return jobsJson(sent, sent.ok ? 200 : 400);
}
