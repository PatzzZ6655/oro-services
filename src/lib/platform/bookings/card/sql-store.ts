import type { Query } from "@/lib/jobs/queries";
import { asBookingCardRow, asBookingRescheduleRequest } from "@/lib/platform/bookings/card/row";
import {
  INSERT_BOOKING_CARD_SQL,
  INSERT_BOOKING_RESCHEDULE_SQL,
  SELECT_BOOKING_CARD_BY_HASH_SQL,
  SELECT_BOOKING_CARD_BY_ID_SQL,
  SELECT_BOOKING_RESCHEDULE_BY_ID_SQL,
  SELECT_BOOKING_RESCHEDULE_FOR_CARD_SQL,
  SELECT_PENDING_BOOKING_RESCHEDULE_SQL,
  UPDATE_BOOKING_CARD_SQL,
  UPDATE_BOOKING_RESCHEDULE_SQL,
} from "@/lib/platform/bookings/card/sql";
import type { BookingCardStore } from "@/lib/platform/bookings/card/store";
import type { BookingCardRow, BookingRescheduleRequest } from "@/lib/platform/bookings/card/types";

export function createSqlBookingCardStore(query: Query): BookingCardStore {
  return {
    async insertCard(row: BookingCardRow) {
      await query(INSERT_BOOKING_CARD_SQL, [
        row.id,
        row.orgId,
        row.legalEntityId,
        row.business,
        row.jobId,
        row.tokenHash,
        row.status,
        row.scheduledStart,
        row.scheduledEnd,
        row.timezone,
        row.propertySuburb,
        row.propertyAddress,
        row.agencyCompanyName,
        row.tenantFirstName,
        row.tenantEmail,
        row.pmEmail,
        JSON.stringify(row.workItems),
        row.firstNotificationSentAt,
        row.revokedAt,
        row.createdAt,
        row.updatedAt,
      ]);
    },
    async updateCard(row: BookingCardRow) {
      await query(UPDATE_BOOKING_CARD_SQL, [
        row.id,
        row.status,
        row.scheduledStart,
        row.scheduledEnd,
        row.timezone,
        row.propertySuburb,
        row.propertyAddress,
        row.agencyCompanyName,
        row.tenantFirstName,
        row.tenantEmail,
        row.pmEmail,
        JSON.stringify(row.workItems),
        row.firstNotificationSentAt,
        row.revokedAt,
        row.updatedAt,
      ]);
    },
    async findCardById(id: string) {
      const rows = await query<Record<string, unknown>>(SELECT_BOOKING_CARD_BY_ID_SQL, [id]);
      return rows[0] ? asBookingCardRow(rows[0]) : null;
    },
    async findCardByTokenHash(tokenHash: string) {
      const rows = await query<Record<string, unknown>>(SELECT_BOOKING_CARD_BY_HASH_SQL, [tokenHash]);
      return rows[0] ? asBookingCardRow(rows[0]) : null;
    },
    async insertRequest(row: BookingRescheduleRequest) {
      await query(INSERT_BOOKING_RESCHEDULE_SQL, [
        row.id,
        row.orgId,
        row.legalEntityId,
        row.business,
        row.bookingCardId,
        JSON.stringify(row.requestedSlots),
        row.reason,
        row.status,
        row.reviewedBy,
        row.reviewedAt,
        row.decisionNote,
        row.ipHash,
        row.userAgent,
        row.createdAt,
      ]);
    },
    async updateRequest(row: BookingRescheduleRequest) {
      await query(UPDATE_BOOKING_RESCHEDULE_SQL, [
        row.id,
        row.status,
        row.reviewedBy,
        row.reviewedAt,
        row.decisionNote,
      ]);
    },
    async findRequestById(id: string) {
      const rows = await query<Record<string, unknown>>(SELECT_BOOKING_RESCHEDULE_BY_ID_SQL, [id]);
      return rows[0] ? asBookingRescheduleRequest(rows[0]) : null;
    },
    async listRequests(bookingCardId: string) {
      const rows = await query<Record<string, unknown>>(SELECT_BOOKING_RESCHEDULE_FOR_CARD_SQL, [bookingCardId]);
      return rows.map(asBookingRescheduleRequest);
    },
    async pendingRequest(bookingCardId: string) {
      const rows = await query<Record<string, unknown>>(SELECT_PENDING_BOOKING_RESCHEDULE_SQL, [bookingCardId]);
      return rows[0] ? asBookingRescheduleRequest(rows[0]) : null;
    },
  };
}
