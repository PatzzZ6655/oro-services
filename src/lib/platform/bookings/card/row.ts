import { isBusiness, type Business } from "@/lib/jobs-app/types";
import { isBookingCardStatus } from "@/lib/platform/bookings/card/lifecycle";
import { bookingAgencyCompanyName, bookingTenantFirstName } from "@/lib/platform/bookings/card/names";
import { parseStoredSlots } from "@/lib/platform/bookings/card/slots";
import { normalizeBookingWorkItems } from "@/lib/platform/bookings/card/work";
import {
  DEFAULT_BOOKING_TIMEZONE,
  DEFAULT_ORG_ID,
  type BookingCardRow,
  type BookingRescheduleRequest,
  type BookingRescheduleStatus,
} from "@/lib/platform/bookings/card/types";

function iso(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value);
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : text;
}

function requiredIso(value: unknown, fallback: string): string {
  return iso(value) ?? fallback;
}

function businessOf(value: unknown): Business {
  return isBusiness(value) ? value : "emoro";
}

function workItemsOf(value: unknown): string[] {
  if (typeof value === "string") {
    try {
      return normalizeBookingWorkItems(JSON.parse(value));
    } catch {
      return normalizeBookingWorkItems(value);
    }
  }
  return normalizeBookingWorkItems(value);
}

function requestStatusOf(value: unknown): BookingRescheduleStatus {
  if (value === "approved" || value === "declined" || value === "superseded") return value;
  return "pending";
}

export function asBookingCardRow(row: Record<string, unknown>): BookingCardRow | null {
  const status = typeof row.status === "string" && isBookingCardStatus(row.status) ? row.status : null;
  if (!status || !isBusiness(row.business) || (row.legal_entity_id??row.legalEntityId)!==row.business) return null;
  const createdAt = requiredIso(row.created_at ?? row.createdAt, new Date(0).toISOString());
  const scheduledStart = iso(row.scheduled_start ?? row.scheduledStart);
  const scheduledEnd = iso(row.scheduled_end ?? row.scheduledEnd);
  if (!scheduledStart || !scheduledEnd) return null;
  return {
    id: String(row.id ?? ""),
    orgId: String(row.org_id ?? row.orgId ?? DEFAULT_ORG_ID),
    legalEntityId: businessOf(row.legal_entity_id ?? row.legalEntityId ?? row.business),
    business: businessOf(row.business),
    jobId: String(row.job_id ?? row.jobId ?? ""),
    tokenHash: String(row.token_hash ?? row.tokenHash ?? ""),
    status,
    scheduledStart,
    scheduledEnd,
    timezone: String(row.timezone ?? DEFAULT_BOOKING_TIMEZONE) || DEFAULT_BOOKING_TIMEZONE,
    propertySuburb: String(row.property_suburb ?? row.propertySuburb ?? ""),
    propertyAddress: String(row.property_address ?? row.propertyAddress ?? ""),
    agencyCompanyName: bookingAgencyCompanyName(String(row.agency_company_name ?? row.agencyCompanyName ?? "")),
    tenantFirstName: bookingTenantFirstName(String(row.tenant_first_name ?? row.tenantFirstName ?? "")),
    tenantEmail: String(row.tenant_email ?? row.tenantEmail ?? ""),
    pmEmail: String(row.pm_email ?? row.pmEmail ?? ""),
    workItems: workItemsOf(row.work_items_json ?? row.workItems),
    firstNotificationSentAt: iso(row.first_notification_sent_at ?? row.firstNotificationSentAt),
    firstNotificationPlannedAt: iso(row.first_notification_planned_at ?? row.firstNotificationPlannedAt),
    revokedAt: iso(row.revoked_at ?? row.revokedAt),
    createdAt,
    updatedAt: requiredIso(row.updated_at ?? row.updatedAt, createdAt),
  };
}

export function asBookingRescheduleRequest(row: Record<string, unknown>): BookingRescheduleRequest {
  const createdAt = requiredIso(row.created_at ?? row.createdAt, new Date(0).toISOString());
  return {
    id: String(row.id ?? ""),
    orgId: String(row.org_id ?? row.orgId ?? DEFAULT_ORG_ID),
    legalEntityId: businessOf(row.legal_entity_id ?? row.legalEntityId ?? row.business),
    business: businessOf(row.business),
    bookingCardId: String(row.booking_card_id ?? row.bookingCardId ?? ""),
    requestedSlots: parseStoredSlots(row.requested_slots_json ?? row.requestedSlots),
    reason: String(row.reason ?? ""),
    status: requestStatusOf(row.status),
    reviewedBy: String(row.reviewed_by ?? row.reviewedBy ?? ""),
    reviewedAt: iso(row.reviewed_at ?? row.reviewedAt),
    decisionNote: String(row.decision_note ?? row.decisionNote ?? ""),
    ipHash: String(row.ip_hash ?? row.ipHash ?? ""),
    userAgent: String(row.user_agent ?? row.userAgent ?? ""),
    createdAt,
  };
}
