export { buildQuoteAcceptanceAudit } from "@/lib/platform/quotes/online/audit";
export { canonicalJson, hashIp, hexDigestsEqual, hmacSha256Hex, quoteOtpSecret, sha256Hex } from "@/lib/platform/quotes/online/hash";
export {
  canTransitionQuoteLink,
  effectiveQuoteLinkStatus,
  isQuoteLinkStatus,
  quoteLinkExpired,
  quoteLinkOpenForDecision,
  quoteLinkUnavailableMessage,
} from "@/lib/platform/quotes/online/lifecycle";
export { createDryRunQuoteOtpMailer, quoteOtpMailDelayMs } from "@/lib/platform/quotes/online/mail";
export { createMemoryOnlineQuoteStore, memoryOnlineQuoteStore, resetMemoryOnlineQuoteStore } from "@/lib/platform/quotes/online/memory-store";
export {
  hashQuoteOtp,
  mintQuoteOtpCode,
  quoteOtpExpired,
  quoteOtpLocked,
  quoteOtpResendBlocked,
  verifyQuoteOtpCode,
} from "@/lib/platform/quotes/online/otp";
export { formatQuoteScopeLines, formatQuoteScopeText } from "@/lib/platform/quotes/online/scope";
export {
  acceptQuoteLink,
  declineQuoteLink,
  inspectQuoteLink,
  mintQuoteLink,
  parseMintQuoteLinkInput,
  publishQuoteLink,
  readPublicQuote,
  requestQuoteOtp,
  withdrawQuoteLink,
} from "@/lib/platform/quotes/online/service";
export { buildQuoteSnapshot, parseQuoteSnapshot, publicQuoteSnapshot, snapshotHashOf } from "@/lib/platform/quotes/online/snapshot";
export { createSqlOnlineQuoteStore } from "@/lib/platform/quotes/online/sql-store";
export {
  hashQuoteToken,
  isQuoteTokenShape,
  mintQuoteToken,
  quoteTokenHashesEqual,
  quoteTokenLookupHash,
} from "@/lib/platform/quotes/online/token";
export {
  DEFAULT_ORG_ID,
  QUOTE_LINK_DEFAULT_TTL_MS,
  QUOTE_OTP_DIGITS,
  QUOTE_OTP_MAX_ATTEMPTS,
  QUOTE_OTP_RESEND_COOLDOWN_MS,
  QUOTE_OTP_TTL_MS,
  QUOTE_TOKEN_BYTES,
  quoteAuditActions,
  quoteLinkStatuses,
} from "@/lib/platform/quotes/online/types";
export type {
  QuoteAcceptanceAudit,
  QuoteAuditAction,
  QuoteLineItem,
  QuoteLinkRow,
  QuoteLinkStatus,
  QuoteOtpChallenge,
  QuoteOtpMailPlan,
  QuotePublicView,
  QuoteSnapshot,
} from "@/lib/platform/quotes/online/types";
