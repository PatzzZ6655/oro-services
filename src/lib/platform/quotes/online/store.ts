import type {
  QuoteAcceptanceAudit,
  QuoteLinkRow,
  QuoteOtpChallenge,
} from "@/lib/platform/quotes/online/types";

export type OnlineQuoteStore = {
  insertLink(row: QuoteLinkRow): Promise<void>;
  updateLink(row: QuoteLinkRow): Promise<void>;
  findLinkById(id: string): Promise<QuoteLinkRow | null>;
  findLinkByTokenHash(tokenHash: string): Promise<QuoteLinkRow | null>;
  insertOtp(row: QuoteOtpChallenge): Promise<void>;
  updateOtp(row: QuoteOtpChallenge): Promise<void>;
  latestOtp(quoteLinkId: string, email: string): Promise<QuoteOtpChallenge | null>;
  consumeOpenOtps(quoteLinkId: string, nowIso: string): Promise<void>;
  insertAudit(row: QuoteAcceptanceAudit): Promise<void>;
  listAudit(quoteLinkId: string): Promise<QuoteAcceptanceAudit[]>;
};
