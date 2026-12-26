import { planEmailOutboxEnqueue } from "@/lib/platform/outbox/enqueue";
import { scheduledSendAt } from "@/lib/platform/outbox/schedule";
import type { Business } from "@/lib/jobs-app/types";
import type { QuoteOtpMailPlan } from "@/lib/platform/quotes/online/types";

export type QuoteOtpMailer = {
  send(input: {
    to: string;
    code: string;
    business: Business;
    quoteLinkId: string;
    jobId?: string | null;
    now: Date;
  }): Promise<QuoteOtpMailPlan>;
};

/**
 * OTP mail uses the outbox immediate-bypass path (channel "otp", delay 0).
 * Delivery stays dry-run: this adapter never calls the live Gmail sender.
 */
export function createDryRunQuoteOtpMailer(): QuoteOtpMailer {
  return {
    async send(input) {
      const planned = planEmailOutboxEnqueue({
        business: input.business,
        jobId: input.jobId,
        channel: "otp",
        immediate: true,
        idempotencyKey: `otp:${input.quoteLinkId}:${input.to}:${input.now.toISOString()}`,
        payload: {
          purpose: "quote_otp",
          quoteLinkId: input.quoteLinkId,
          // The plaintext code is handed to the mailer only. It is never stored on the quote link.
          dryRun: true,
        },
      }, input.now, `otp-${input.quoteLinkId}`);
      const sendAt = scheduledSendAt(input.now, "otp", true);
      return {
        dryRun: true,
        liveSend: false,
        channel: "otp",
        delayMs: 0,
        scheduledSendAt: planned.scheduledSendAt || sendAt.toISOString(),
        to: input.to,
      };
    },
  };
}

export function quoteOtpMailDelayMs(now: Date, scheduledSendAtIso: string): number {
  const scheduled = Date.parse(scheduledSendAtIso);
  if (!Number.isFinite(scheduled)) return Number.POSITIVE_INFINITY;
  return Math.max(0, scheduled - now.getTime());
}
