import { isBusiness, type Business } from "@/lib/jobs-app/types";
import { isQuoteLinkStatus } from "@/lib/platform/quotes/online/lifecycle";
import { parseFrozenQuoteSnapshot } from "@/lib/platform/quotes/online/snapshot";
import {
  DEFAULT_ORG_ID,
  type QuoteAcceptanceAudit,
  type QuoteAuditAction,
  type QuoteLinkRow,
  type QuoteOtpChallenge,
} from "@/lib/platform/quotes/online/types";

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

function snapshotOf(value: unknown) {
  if (typeof value === "string") {
    try {
      return parseFrozenQuoteSnapshot(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return parseFrozenQuoteSnapshot(value);
}

export function asQuoteLinkRow(row: Record<string, unknown>): QuoteLinkRow | null {
  const snapshot = snapshotOf(row.snapshot_json ?? row.snapshot);
  if (!snapshot || !isBusiness(row.business) || (row.legal_entity_id??row.legalEntityId)!==row.business || snapshot.billingEntity!==row.business ||
      (row.snapshot_hash??row.snapshotHash)!==snapshot.snapshotHash || (row.recipient_email??row.recipientEmail)!==snapshot.recipientEmail) return null;
  const status = typeof row.status === "string" && isQuoteLinkStatus(row.status) ? row.status : null;
  if(!status)return null;
  const createdAt = requiredIso(row.created_at ?? row.createdAt, new Date(0).toISOString());
  return {
    id: String(row.id ?? ""),
    orgId: String(row.org_id ?? row.orgId ?? DEFAULT_ORG_ID),
    legalEntityId: businessOf(row.legal_entity_id ?? row.legalEntityId ?? row.business),
    business: businessOf(row.business),
    quoteId: String(row.quote_id ?? row.quoteId ?? ""),
    jobId: row.job_id || row.jobId ? String(row.job_id ?? row.jobId) : null,
    tokenHash: String(row.token_hash ?? row.tokenHash ?? ""),
    status,
    recipientEmail: String(row.recipient_email ?? row.recipientEmail ?? ""),
    recipientName: String(row.recipient_name ?? row.recipientName ?? ""),
    expiresAt: iso(row.expires_at ?? row.expiresAt),
    withdrawnAt: iso(row.withdrawn_at ?? row.withdrawnAt),
    withdrawnReason: String(row.withdrawn_reason ?? row.withdrawnReason ?? ""),
    snapshot,
    snapshotHash: String(row.snapshot_hash ?? row.snapshotHash ?? snapshot.snapshotHash),
    publishedAt: iso(row.published_at ?? row.publishedAt),
    acceptedAt: iso(row.accepted_at ?? row.acceptedAt),
    declinedAt: iso(row.declined_at ?? row.declinedAt),
    createdAt,
    updatedAt: requiredIso(row.updated_at ?? row.updatedAt, createdAt),
  };
}

export function asQuoteOtpChallenge(row: Record<string, unknown>): QuoteOtpChallenge {
  const createdAt = requiredIso(row.created_at ?? row.createdAt, new Date(0).toISOString());
  return {
    id: String(row.id ?? ""),
    orgId: String(row.org_id ?? row.orgId ?? DEFAULT_ORG_ID),
    legalEntityId: businessOf(row.legal_entity_id ?? row.legalEntityId ?? row.business),
    business: businessOf(row.business),
    quoteLinkId: String(row.quote_link_id ?? row.quoteLinkId ?? ""),
    email: String(row.email ?? ""),
    codeHash: String(row.code_hash ?? row.codeHash ?? ""),
    expiresAt: requiredIso(row.expires_at ?? row.expiresAt, createdAt),
    attempts: Number(row.attempts ?? 0),
    maxAttempts: Number(row.max_attempts ?? row.maxAttempts ?? 5),
    consumedAt: iso(row.consumed_at ?? row.consumedAt),
    lastSentAt: requiredIso(row.last_sent_at ?? row.lastSentAt, createdAt),
    createdAt,
  };
}

export function asQuoteAcceptanceAudit(row: Record<string, unknown>): QuoteAcceptanceAudit {
  const action = row.action === "declined" || row.action === "withdrawn" ? row.action : "accepted";
  return {
    id: String(row.id ?? ""),
    orgId: String(row.org_id ?? row.orgId ?? DEFAULT_ORG_ID),
    legalEntityId: businessOf(row.legal_entity_id ?? row.legalEntityId ?? row.business),
    business: businessOf(row.business),
    quoteLinkId: String(row.quote_link_id ?? row.quoteLinkId ?? ""),
    action: action as QuoteAuditAction,
    signerName: String(row.signer_name ?? row.signerName ?? ""),
    signerEmail: String(row.signer_email ?? row.signerEmail ?? ""),
    poNumber: String(row.po_number ?? row.poNumber ?? ""),
    note: String(row.note ?? ""),
    otpVerifiedAt: iso(row.otp_verified_at ?? row.otpVerifiedAt),
    snapshotHash: String(row.snapshot_hash ?? row.snapshotHash ?? ""),
    ipHash: String(row.ip_hash ?? row.ipHash ?? ""),
    userAgent: String(row.user_agent ?? row.userAgent ?? ""),
    createdAt: requiredIso(row.created_at ?? row.createdAt, new Date(0).toISOString()),
  };
}
