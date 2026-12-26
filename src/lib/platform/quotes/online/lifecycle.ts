import type { QuoteLinkRow, QuoteLinkStatus } from "@/lib/platform/quotes/online/types";

const transitions: Record<QuoteLinkStatus, readonly QuoteLinkStatus[]> = {
  draft: ["published"],
  published: ["accepted", "declined", "withdrawn", "expired"],
  accepted: [],
  declined: [],
  withdrawn: [],
  expired: [],
};

export function isQuoteLinkStatus(value: string): value is QuoteLinkStatus {
  return value === "draft" || value === "published" || value === "accepted" || value === "declined" || value === "withdrawn" || value === "expired";
}

export function canTransitionQuoteLink(from: QuoteLinkStatus, to: QuoteLinkStatus): boolean {
  return transitions[from].includes(to);
}

export function quoteLinkExpired(row: Pick<QuoteLinkRow, "status" | "expiresAt">, now: Date): boolean {
  if (row.status === "expired") return true;
  if (!row.expiresAt) return false;
  const expires = Date.parse(row.expiresAt);
  return Number.isFinite(expires) && expires <= now.getTime();
}

/** Published links past expires_at become expired. Terminal states stay as they are. */
export function effectiveQuoteLinkStatus(row: QuoteLinkRow, now: Date): QuoteLinkStatus {
  if (row.status === "published" && quoteLinkExpired(row, now)) return "expired";
  return row.status;
}

export function quoteLinkOpenForDecision(row: QuoteLinkRow, now: Date): boolean {
  return effectiveQuoteLinkStatus(row, now) === "published";
}

export function quoteLinkUnavailableMessage(): string {
  return "This quotation link is not available.";
}
