import {openN2AutomationGuard} from "@/lib/platform/cutover/n2-automation";
import {notionPageId} from "@/lib/job-status/edit";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { isBusiness } from "@/lib/jobs-app/types";
import { applyVoucher } from "@/lib/jobs-app/webhooks";
import { redeemNativeVoucher } from "@/lib/platform/vouchers/run";

export const maxDuration = 30;

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
  }
  if (!body || typeof body !== "object") {
    return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
  }
  const { jobRef, code, business } = body as { jobRef?: unknown; code?: unknown; business?: unknown };
  if (typeof jobRef !== "string" || typeof code !== "string" || !isBusiness(business)) {
    return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
  }
  let guarded=false;
  try{const guard=await openN2AutomationGuard();guarded=!!guard;if(await guard?.(notionPageId(jobRef)))return jobsJson({ok:false,error:"upstream",message:"This historical job requires a reviewed voucher action."},409)}catch{return jobsJson({ok:false,error:"upstream",message:"Job authority could not be verified."},503)}
  let native:Awaited<ReturnType<typeof redeemNativeVoucher>>=null;
  try{native=await redeemNativeVoucher({jobRef,code,business})}catch{if(guarded)return jobsJson({ok:false,error:"upstream",message:"Voucher result could not be verified. Retry requires review."},503)}
  const result = native ?? await applyVoucher(jobRef, code, business);
  return jobsJson(result.body, result.status);
}
