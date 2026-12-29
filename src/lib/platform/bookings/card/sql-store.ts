import type { Query } from "@/lib/jobs/queries";
import { queryTransactionRunner, runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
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

export function createSqlBookingCardStore(query: Query, options: { locked?:boolean; orgId?:string; requireTransaction?:boolean } = {}): BookingCardStore {
  const locked = options.locked === true;
  const scope = options.orgId;
  function assertWrite(row:{orgId:string}) {
    if (scope && row.orgId !== scope) throw new Error("Link organization mismatch.");
    if (options.requireTransaction && !locked) throw new Error("Link write requires a transaction.");
  }
  function scoped(sql:string, params:unknown[], lock=false): [string,unknown[]] {
    let statement=sql;
    const match=statement.match(/\b(?:ORDER BY|LIMIT)\b/i);
    if (scope && match?.index!==undefined) {
      statement=statement.slice(0,match.index)+"AND org_id = $"+(params.length+1)+"\n"+statement.slice(match.index);
      params=[...params,scope];
    }
    return [statement+(locked && lock?" FOR UPDATE":""),params];
  }
  async function update(sql:string,params:unknown[]) {
    if(!scope) { await query(sql,params); return; }
    const rows=await query(sql+" AND org_id = $"+(params.length+1)+" RETURNING id", [...params,scope]);
    if(rows.length!==1) throw new Error("Link update was not applied.");
  }
  const transaction=queryTransactionRunner(query);
  return {
    ...(!locked && transaction ? {transaction: <T>(callback:(store:BookingCardStore)=>Promise<T>)=>runQueryTransaction(query, async tx=>callback(createSqlBookingCardStore(tx,{...options,locked:true})))} : {}),
    async insertCard(row: BookingCardRow) {
      assertWrite(row);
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
        row.firstNotificationPlannedAt ?? null,
        row.revokedAt,
        row.createdAt,
        row.updatedAt,
      ]);
    },
    async updateCard(row: BookingCardRow) {
      assertWrite(row);
      await update(UPDATE_BOOKING_CARD_SQL, [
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
        row.firstNotificationPlannedAt ?? null,
        row.revokedAt,
        row.updatedAt,
      ]);
    },
    async findCardById(id: string) {
      const rows = await query<Record<string, unknown>>(...scoped(SELECT_BOOKING_CARD_BY_ID_SQL, [id], true));
      return rows[0] ? asBookingCardRow(rows[0]) : null;
    },
    async findCardByTokenHash(tokenHash: string) {
      const rows = await query<Record<string, unknown>>(...scoped(SELECT_BOOKING_CARD_BY_HASH_SQL, [tokenHash], true));
      return rows[0] ? asBookingCardRow(rows[0]) : null;
    },
    async insertRequest(row: BookingRescheduleRequest) {
      assertWrite(row);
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
      assertWrite(row);
      await update(UPDATE_BOOKING_RESCHEDULE_SQL, [
        row.id,
        row.status,
        row.reviewedBy,
        row.reviewedAt,
        row.decisionNote,
      ]);
    },
    async findRequestById(id: string) {
      const rows = await query<Record<string, unknown>>(...scoped(SELECT_BOOKING_RESCHEDULE_BY_ID_SQL, [id], true));
      return rows[0] ? asBookingRescheduleRequest(rows[0]) : null;
    },
    async listRequests(bookingCardId: string) {
      const rows = await query<Record<string, unknown>>(...scoped(SELECT_BOOKING_RESCHEDULE_FOR_CARD_SQL, [bookingCardId], false));
      return rows.map(asBookingRescheduleRequest);
    },
    async pendingRequest(bookingCardId: string) {
      const rows = await query<Record<string, unknown>>(...scoped(SELECT_PENDING_BOOKING_RESCHEDULE_SQL, [bookingCardId], true));
      return rows[0] ? asBookingRescheduleRequest(rows[0]) : null;
    },
  };
}
