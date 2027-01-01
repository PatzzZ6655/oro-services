import type { Business } from "@/lib/jobs-app/types";

/** Future SaaS account key. Named org_id so it is not confused with a rental tenant. */
export const DEFAULT_ORG_ID = "oro";

export const quoteLinkStatuses = ["draft", "published", "accepted", "declined", "withdrawn", "expired"] as const;
export type QuoteLinkStatus = (typeof quoteLinkStatuses)[number];

export const quoteAuditActions = ["accepted", "declined", "withdrawn"] as const;
export type QuoteAuditAction = (typeof quoteAuditActions)[number];

export const QUOTE_TOKEN_BYTES = 32;
export const QUOTE_OTP_DIGITS = 6;
export const QUOTE_OTP_TTL_MS = 10 * 60 * 1000;
export const QUOTE_OTP_MAX_ATTEMPTS = 5;
export const QUOTE_OTP_RESEND_COOLDOWN_MS = 60 * 1000;
export const QUOTE_LINK_DEFAULT_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export type QuoteLineItem = {
  label: string;
  amountExGstCents: number;
  gstCents: number;
  amountIncGstCents: number;
};

export type QuoteSnapshot = {
  quoteNumber: string;
  billingEntity: Business;
  legalName: string;
  tradingName: string;
  abn: string;
  email: string;
  customerName: string;
  address: string;
  recipientName: string;
  recipientEmail: string;
  scopeItems: string[];
  lineItems: QuoteLineItem[];
  subtotalExGstCents: number;
  gstCents: number;
  totalIncGstCents: number;
  termsSummary: string;
  expiresAt: string;
  snapshotHash: string;
  formalPdf?: {sha256:string;sourceSha256:string};
  formalDetails?: {issueDate:string;sections:readonly {heading:string;text:string}[]};
};

export type QuoteLinkRow = {
  id: string;
  orgId: string;
  legalEntityId: Business;
  business: Business;
  quoteId: string;
  jobId: string | null;
  tokenHash: string;
  status: QuoteLinkStatus;
  recipientEmail: string;
  recipientName: string;
  expiresAt: string | null;
  withdrawnAt: string | null;
  withdrawnReason: string;
  snapshot: QuoteSnapshot;
  snapshotHash: string;
  publishedAt: string | null;
  acceptedAt: string | null;
  declinedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type QuoteOtpChallenge = {
  id: string;
  orgId: string;
  legalEntityId: Business;
  business: Business;
  quoteLinkId: string;
  email: string;
  codeHash: string;
  expiresAt: string;
  attempts: number;
  maxAttempts: number;
  consumedAt: string | null;
  lastSentAt: string;
  createdAt: string;
};

export type QuoteAcceptanceAudit = {
  id: string;
  orgId: string;
  legalEntityId: Business;
  business: Business;
  quoteLinkId: string;
  action: QuoteAuditAction;
  signerName: string;
  signerEmail: string;
  poNumber: string;
  note: string;
  otpVerifiedAt: string | null;
  snapshotHash: string;
  ipHash: string;
  userAgent: string;
  createdAt: string;
};

export type QuotePublicView =
  | {
      available: false;
      state: "unavailable";
      message: string;
    }
  | {
      available: true;
      state: "published" | "accepted" | "declined";
      snapshot: Omit<QuoteSnapshot, never>;
      scopeLines: string[];
      receipt: null | {
        action: "accepted" | "declined";
        signerName: string;
        signerEmail: string;
        poNumber: string;
        decidedAt: string;
      };
    };

export type QuoteRequestMeta = {
  ip?: string;
  userAgent?: string;
};

export type QuoteOtpMailPlan = {
  dryRun: boolean;
  liveSend: false;
  channel: "otp";
  delayMs: 0;
  scheduledSendAt: string;
  to: string;
};
