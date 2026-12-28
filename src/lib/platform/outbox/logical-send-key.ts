import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";

function compact(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function compactId(value: string | null | undefined): string {
  return compact(value).replace(/-/g, "");
}

/**
 * Frozen business-level logical send identity.
 * Invariant across smtp_465 vs gmail_api_https, process restarts, testRunId,
 * regenerated drafts, and caller-supplied idempotency keys.
 */
export function emailLogicalSendKey(input: {
  orgId?: string;
  business: string;
  channel: string;
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  purpose?: string;
  revisionKey?: string | null;
}): string {
  const parts = [
    compact(input.orgId) || DEFAULT_ORG_ID,
    compact(input.business),
    compact(input.channel),
    compactId(input.invoiceId),
    compact(input.invoiceNumber),
    compact(input.purpose) || "send",
  ];
  const revision = compact(input.revisionKey);
  if (revision) parts.push(`rev:${revision}`);
  return parts.join(":");
}

export function a9bLogicalSendKey(input: {
  orgId?: string;
  business: string;
  invoiceId: string;
  invoiceNumber: string;
  revisionKey?: string | null;
}): string {
  return emailLogicalSendKey({
    orgId: input.orgId,
    business: input.business,
    channel: "tax_invoice",
    invoiceId: input.invoiceId,
    invoiceNumber: input.invoiceNumber,
    purpose: "a9b-send",
    revisionKey: input.revisionKey,
  });
}
