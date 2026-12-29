import type { Business } from "@/lib/jobs-app/types";

/** Future SaaS account key. Named org_id so it is not confused with a rental tenant. */
export const DEFAULT_ORG_ID = "oro";

export const DEFAULT_BOOKING_TIMEZONE = "Australia/Melbourne";

export const BOOKING_TOKEN_BYTES = 32;
export const BOOKING_RESCHEDULE_MAX_SLOTS = 3;
export const BOOKING_RESCHEDULE_MAX_PENDING = 1;

export const bookingCardStatuses = [
  "confirmed",
  "reschedule_requested",
  "rescheduled",
  "completed",
  "cancelled",
] as const;
export type BookingCardStatus = (typeof bookingCardStatuses)[number];

export const bookingRescheduleStatuses = ["pending", "approved", "declined", "superseded"] as const;
export type BookingRescheduleStatus = (typeof bookingRescheduleStatuses)[number];

export type BookingSlotWindow = {
  start: string;
  end: string;
};

export type BookingCardRow = {
  id: string;
  orgId: string;
  legalEntityId: Business;
  business: Business;
  jobId: string;
  tokenHash: string;
  status: BookingCardStatus;
  scheduledStart: string;
  scheduledEnd: string;
  timezone: string;
  propertySuburb: string;
  propertyAddress: string;
  agencyCompanyName: string;
  tenantFirstName: string;
  tenantEmail: string;
  pmEmail: string;
  workItems: string[];
  firstNotificationSentAt: string | null;
  /** A dry-run plan is not a delivered message. */
  firstNotificationPlannedAt?: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type BookingRescheduleRequest = {
  id: string;
  orgId: string;
  legalEntityId: Business;
  business: Business;
  bookingCardId: string;
  requestedSlots: BookingSlotWindow[];
  reason: string;
  status: BookingRescheduleStatus;
  reviewedBy: string;
  reviewedAt: string | null;
  decisionNote: string;
  ipHash: string;
  userAgent: string;
  createdAt: string;
};

export type BookingRequestMeta = {
  ip?: string;
  userAgent?: string;
};

export type BookingMailPlan = {
  kind: "first_booking" | "follow_up";
  dryRun: true;
  liveSend: false;
  channel: "booking";
  to: string;
  cc: string;
  subject: string;
  text: string;
  scheduledSendAt: string;
  delayMs: number;
};

export type BookingPublicView =
  | {
      available: false;
      state: "unavailable";
      message: string;
    }
  | {
      available: true;
      state: BookingCardStatus;
      brand: string;
      legalName: string;
      greeting: string;
      tenantFirstName: string;
      agencyCompanyName: string;
      propertySuburb: string;
      propertyAddress: string;
      scheduledStart: string;
      scheduledEnd: string;
      timezone: string;
      timezoneAbbreviation: string;
      whenLabel: string;
      workLines: string[];
      notice: string;
      canRequestReschedule: boolean;
      pendingRequest: null | {
        id: string;
        requestedSlots: Array<BookingSlotWindow & { whenLabel: string }>;
        reason: string;
        createdAt: string;
      };
    };
