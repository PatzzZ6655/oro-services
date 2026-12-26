import { hashIp } from "@/lib/platform/quotes/online/hash";
import type {
  QuoteAcceptanceAudit,
  QuoteAuditAction,
  QuoteLinkRow,
  QuoteRequestMeta,
} from "@/lib/platform/quotes/online/types";

export function buildQuoteAcceptanceAudit(input: {
  link: QuoteLinkRow;
  action: QuoteAuditAction;
  signerName?: string;
  signerEmail?: string;
  poNumber?: string;
  note?: string;
  otpVerifiedAt?: string | null;
  meta?: QuoteRequestMeta;
  secret: string;
  now: Date;
  id?: string;
}): QuoteAcceptanceAudit {
  return {
    id: input.id ?? crypto.randomUUID(),
    orgId: input.link.orgId,
    legalEntityId: input.link.legalEntityId,
    business: input.link.business,
    quoteLinkId: input.link.id,
    action: input.action,
    signerName: (input.signerName ?? "").trim().slice(0, 160),
    signerEmail: (input.signerEmail ?? "").trim().toLowerCase().slice(0, 160),
    poNumber: (input.poNumber ?? "").trim().slice(0, 80),
    note: (input.note ?? "").trim().slice(0, 400),
    otpVerifiedAt: input.otpVerifiedAt ?? null,
    snapshotHash: input.link.snapshotHash,
    ipHash: hashIp(input.meta?.ip ?? "", input.secret),
    userAgent: (input.meta?.userAgent ?? "").trim().slice(0, 240),
    createdAt: input.now.toISOString(),
  };
}
