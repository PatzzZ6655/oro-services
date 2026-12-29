import type {FormalQuoteRef} from "@/lib/platform/quotes/online/formal-pdf/source";
import type {FormalPdfArtifact} from "@/lib/platform/quotes/online/formal-pdf/types";
import type {
  QuoteAcceptanceAudit,
  QuoteLinkRow,
  QuoteOtpChallenge,
} from "@/lib/platform/quotes/online/types";

export type OnlineQuoteStore = {
  /** SQL runtime binds a single connection and row locks for the whole service operation. */
  transaction?<T>(fn: (store: OnlineQuoteStore) => Promise<T>): Promise<T>;
  insertLink(row: QuoteLinkRow): Promise<void>;
  formalSourceOpen?(row:QuoteLinkRow):Promise<boolean>;
  verifyFormalQuoteRef?(ref:FormalQuoteRef):Promise<boolean>;
  insertFormalPdf?(row:FormalPdfArtifact):Promise<void>;
  readFormalPdf?(quoteLinkId:string):Promise<FormalPdfArtifact|null>;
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
