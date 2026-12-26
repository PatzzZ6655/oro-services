import { planEmailOutboxEnqueue } from "@/lib/platform/outbox/enqueue";
import { scheduledSendAt } from "@/lib/platform/outbox/schedule";
import { planBookingNotification, type BookingNotifyInput } from "@/lib/platform/bookings/card/notify";
import type { BookingMailPlan } from "@/lib/platform/bookings/card/types";

export type BookingMailer = {
  stage(input: BookingNotifyInput & { jobId?: string | null; bookingCardId: string; now: Date }): Promise<BookingMailPlan>;
};

/**
 * Booking mail is planned through the Phase 1A-4 outbox (10-minute undo window).
 * Delivery stays dry-run: this adapter never calls the live Gmail sender.
 */
export function createDryRunBookingMailer(): BookingMailer {
  return {
    async stage(input) {
      const planned = planBookingNotification(input);
      const outbox = planEmailOutboxEnqueue({
        business: input.card.business,
        jobId: input.jobId,
        channel: "booking",
        idempotencyKey: `booking:${input.bookingCardId}:${planned.kind}:${input.now.toISOString()}`,
        payload: {
          purpose: planned.kind,
          bookingCardId: input.bookingCardId,
          to: planned.to,
          cc: planned.cc,
          subject: planned.subject,
          dryRun: true,
          liveSend: false,
        },
      }, input.now, `booking-${input.bookingCardId}`);
      const sendAt = scheduledSendAt(input.now, "booking");
      const delayMs = Math.max(0, Date.parse(outbox.scheduledSendAt || sendAt.toISOString()) - input.now.getTime());
      return {
        ...planned,
        scheduledSendAt: outbox.scheduledSendAt || sendAt.toISOString(),
        delayMs,
      };
    },
  };
}
