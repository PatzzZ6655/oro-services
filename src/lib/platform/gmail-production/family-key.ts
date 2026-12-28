import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";

function compact(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function compactId(value: string | null | undefined): string {
  return compact(value).replace(/-/g, "");
}

/**
 * Logical invoice family key. Invariant across smtp_465 vs gmail_api_https.
 * Never includes transport. Revision keys stay related through baseFamilyKey.
 */
export function invoiceFamilyKey(input: {
  orgId?: string;
  business: string;
  invoiceId: string;
  invoiceNumber: string;
  revisionKey?: string | null;
}): string {
  const parts = [
    compact(input.orgId) || DEFAULT_ORG_ID,
    compact(input.business),
    compactId(input.invoiceId),
    compact(input.invoiceNumber),
  ];
  const revision = compact(input.revisionKey);
  if (revision) parts.push(`rev:${revision}`);
  return parts.join(":");
}

export function invoiceBaseFamilyKey(input: {
  orgId?: string;
  business: string;
  invoiceId: string;
  invoiceNumber: string;
}): string {
  return invoiceFamilyKey({ ...input, revisionKey: "" });
}
