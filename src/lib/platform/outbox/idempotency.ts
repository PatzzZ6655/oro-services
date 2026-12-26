import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";

function compactId(value: string | null | undefined): string {
  return (value ?? "").replace(/-/g, "").trim().toLowerCase();
}

/** Stable key for one logical outbound email. Same inputs always produce the same key. */
export function emailOutboxIdempotencyKey(input: {
  orgId?: string;
  business: string;
  channel: string;
  jobId?: string | null;
  invoiceId?: string | null;
  purpose: string;
  recipient: string;
}): string {
  return [
    (input.orgId ?? DEFAULT_ORG_ID).trim().toLowerCase() || DEFAULT_ORG_ID,
    input.business.trim().toLowerCase(),
    input.channel.trim().toLowerCase(),
    compactId(input.jobId),
    compactId(input.invoiceId),
    input.purpose.trim().toLowerCase(),
    input.recipient.trim().toLowerCase(),
  ].join(":");
}

export function emailReconciliationRef(outboxId: string): string {
  return `oro-outbox:${outboxId.trim().toLowerCase()}`;
}
