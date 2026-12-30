import {openN2AutomationGuard} from "@/lib/platform/cutover/n2-automation";
import { loadJob } from "@/lib/jobs-app/job-record";
import { contactKind, planCompletion, type CompletionPlan } from "@/lib/jobs-app/contact-situation";
import { withJobMutes } from "@/lib/platform/contacts/mute-store";
import { loadJobFamily } from "@/lib/platform/jobs/job-link";
import { leaveReviewLink } from "@/lib/platform/leave/plan";
import { leaveVoucherCode } from "@/lib/platform/leave/sms-text";
import { completionInWindow, completionSubject, nativeCompletionAllowed } from "@/lib/platform/completion/plan";
import { openCompletionQuery, queueCompletionEmail } from "@/lib/platform/completion/run";
import { recordIssuedVoucher, jobHasVoucher } from "@/lib/platform/vouchers/run";
import type { Business } from "@/lib/jobs-app/types";

export async function loadCompletionPlan(input: {
  business: Business;
  jobId: string;
  includeVoucher: boolean;
  includeReview: boolean;
}): Promise<CompletionPlan | null> {
  const loaded = await loadJob(input.business, input.jobId).catch(() => null);
  if (!loaded?.ok) return null;
  const contacts = await withJobMutes(loaded.job.jobId, loaded.job.contacts);
  const family = await loadJobFamily(loaded.job.jobId).catch(() => null);
  const kind = contactKind({
    vacant: loaded.job.vacant,
    access: family?.access,
    contactParty: loaded.job.contactParty,
  });
  const reviewLink = input.includeReview
    ? leaveReviewLink({ business: input.business, jobId: loaded.job.jobId, address: loaded.job.address })
    : "";
  return planCompletion({
    kind,
    business: input.business,
    address: loaded.job.address,
    jobId: loaded.job.jobId,
    contacts,
    neighbourTicked: family?.neighbour === true,
    pmName: loaded.job.customer,
    pmPhone: loaded.job.pmPhone,
    pmEmail: loaded.job.pmEmail,
    includeVoucher: input.includeVoucher,
    includeReview: input.includeReview,
    reviewLink,
  });
}

export async function sendCompletionMessage(input: {
  business: Business;
  jobId: string;
  includeVoucher: boolean;
  includeReview: boolean;
  confirm: boolean;
  text?: string;
  resend?: boolean;
}): Promise<{ ok: true; channel: "email" | "sms"; message: string; sms?: string; phone?: string; to?: string } | { ok: false; message: string }> {
  if (!input.confirm) return { ok: false, message: "Confirm before sending. Nothing was sent." };
  try{const guard=await openN2AutomationGuard();if(await guard?.(input.jobId))return {ok:false,message:"This historical job requires review before completing its communications. Nothing was sent."}}catch{return {ok:false,message:"Job authority could not be verified. Nothing was sent."}}
  const plan = await loadCompletionPlan(input);
  if (!plan) return { ok: false, message: "That job could not be read. Nothing was sent." };
  const loaded = await loadJob(input.business, input.jobId).catch(() => null);
  const phones = loaded && loaded.ok ? loaded.job.contacts.map((contact) => contact.phone) : [];
  if (input.includeVoucher) {
    const already = await jobHasVoucher(input.business, input.jobId).catch(() => false);
    if (!already) {
      await recordIssuedVoucher({
        code: leaveVoucherCode(input.business, input.jobId),
        jobId: input.jobId,
        business: input.business,
        phones,
        address: loaded && loaded.ok ? loaded.job.address : "",
        names: plan.target.name,
      }).catch(() => undefined);
    }
  }
  if (plan.channel === "sms") {
    if (!plan.target.phone) return { ok: false, message: "No phone is ready for this completion text. Nothing was sent." };
    return { ok: true, channel: "sms", message: "Open Messages to send the completion text.", sms: plan.sms, phone: plan.target.phone };
  }
  if (!nativeCompletionAllowed(phones)) {
    return { ok: false, message: "Completion email is only for a TEST job, and only when it is switched on. Nothing was sent." };
  }
  const database = await openCompletionQuery().catch(() => null);
  if (!database || "refused" in database) return { ok: false, message: "The completion email could not be queued. Nothing was sent." };
  const replyTo = loaded && loaded.ok ? (loaded.job.emailMsgId ?? "") : "";
  const queued = await queueCompletionEmail({
    phones,
    letter: {
      jobId: input.jobId,
      business: input.business,
      address: loaded && loaded.ok ? loaded.job.address : "",
      names: [plan.target.name].filter(Boolean),
      vacant: plan.kind === "vacant",
      replyTo,
      emails: [plan.target.email],
      text: input.text?.trim() || plan.email,
      html: (input.text?.trim() || plan.email).replace(/\n/g, "<br>"),
      subject: completionSubject(loaded && loaded.ok ? loaded.job.address : "", input.business, { replyTo, vacant: plan.kind === "vacant" }),
    },
    query: database.query,
    resend: input.resend === true,
  });
  if (queued.status === "refused" || queued.status === "skipped") {
    return { ok: false, message: "The completion email was not sent." };
  }
  const windowNote = completionInWindow() ? `Completion email sent to ${queued.to}` : `Completion email queued for 07:30 to ${queued.to}`;
  return { ok: true, channel: "email", message: windowNote, to: queued.to };
}
