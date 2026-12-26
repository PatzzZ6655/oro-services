import type { Query } from "@/lib/jobs/queries";
import { asQuoteAcceptanceAudit, asQuoteLinkRow, asQuoteOtpChallenge } from "@/lib/platform/quotes/online/row";
import {
  CONSUME_OPEN_QUOTE_OTPS_SQL,
  INSERT_QUOTE_AUDIT_SQL,
  INSERT_QUOTE_LINK_SQL,
  INSERT_QUOTE_OTP_SQL,
  SELECT_LATEST_QUOTE_OTP_SQL,
  SELECT_QUOTE_AUDIT_SQL,
  SELECT_QUOTE_LINK_BY_HASH_SQL,
  SELECT_QUOTE_LINK_BY_ID_SQL,
  UPDATE_QUOTE_LINK_SQL,
  UPDATE_QUOTE_OTP_SQL,
} from "@/lib/platform/quotes/online/sql";
import type { OnlineQuoteStore } from "@/lib/platform/quotes/online/store";
import type { QuoteAcceptanceAudit, QuoteLinkRow, QuoteOtpChallenge } from "@/lib/platform/quotes/online/types";

export function createSqlOnlineQuoteStore(query: Query): OnlineQuoteStore {
  return {
    async insertLink(row: QuoteLinkRow) {
      await query(INSERT_QUOTE_LINK_SQL, [
        row.id,
        row.orgId,
        row.legalEntityId,
        row.business,
        row.quoteId,
        row.jobId,
        row.tokenHash,
        row.status,
        row.recipientEmail,
        row.recipientName,
        row.expiresAt,
        row.withdrawnAt,
        row.withdrawnReason,
        JSON.stringify(row.snapshot),
        row.snapshotHash,
        row.publishedAt,
        row.acceptedAt,
        row.declinedAt,
        row.createdAt,
        row.updatedAt,
      ]);
    },
    async updateLink(row: QuoteLinkRow) {
      await query(UPDATE_QUOTE_LINK_SQL, [
        row.id,
        row.status,
        row.expiresAt,
        row.withdrawnAt,
        row.withdrawnReason,
        JSON.stringify(row.snapshot),
        row.snapshotHash,
        row.publishedAt,
        row.acceptedAt,
        row.declinedAt,
        row.updatedAt,
      ]);
    },
    async findLinkById(id: string) {
      const rows = await query<Record<string, unknown>>(SELECT_QUOTE_LINK_BY_ID_SQL, [id]);
      return rows[0] ? asQuoteLinkRow(rows[0]) : null;
    },
    async findLinkByTokenHash(tokenHash: string) {
      const rows = await query<Record<string, unknown>>(SELECT_QUOTE_LINK_BY_HASH_SQL, [tokenHash]);
      return rows[0] ? asQuoteLinkRow(rows[0]) : null;
    },
    async insertOtp(row: QuoteOtpChallenge) {
      await query(INSERT_QUOTE_OTP_SQL, [
        row.id,
        row.orgId,
        row.legalEntityId,
        row.business,
        row.quoteLinkId,
        row.email,
        row.codeHash,
        row.expiresAt,
        row.attempts,
        row.maxAttempts,
        row.consumedAt,
        row.lastSentAt,
        row.createdAt,
      ]);
    },
    async updateOtp(row: QuoteOtpChallenge) {
      await query(UPDATE_QUOTE_OTP_SQL, [
        row.id,
        row.attempts,
        row.consumedAt,
        row.lastSentAt,
        row.codeHash,
        row.expiresAt,
      ]);
    },
    async latestOtp(quoteLinkId: string, email: string) {
      const rows = await query<Record<string, unknown>>(SELECT_LATEST_QUOTE_OTP_SQL, [quoteLinkId, email]);
      return rows[0] ? asQuoteOtpChallenge(rows[0]) : null;
    },
    async consumeOpenOtps(quoteLinkId: string, nowIso: string) {
      await query(CONSUME_OPEN_QUOTE_OTPS_SQL, [quoteLinkId, nowIso]);
    },
    async insertAudit(row: QuoteAcceptanceAudit) {
      await query(INSERT_QUOTE_AUDIT_SQL, [
        row.id,
        row.orgId,
        row.legalEntityId,
        row.business,
        row.quoteLinkId,
        row.action,
        row.signerName,
        row.signerEmail,
        row.poNumber,
        row.note,
        row.otpVerifiedAt,
        row.snapshotHash,
        row.ipHash,
        row.userAgent,
        row.createdAt,
      ]);
    },
    async listAudit(quoteLinkId: string) {
      const rows = await query<Record<string, unknown>>(SELECT_QUOTE_AUDIT_SQL, [quoteLinkId]);
      return rows.map(asQuoteAcceptanceAudit);
    },
  };
}
