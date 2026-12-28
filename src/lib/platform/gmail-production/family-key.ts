import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";

function compact(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function compactId(value: string | null | undefined): string {
  return compact(value).replace(/-/g, "");
}

/** Strip revision suffixes so INV-100 and INV-100-R1 share one original family. */
export function normalizeOriginalInvoiceNumber(invoiceNumber: string): string {
  return compact(invoiceNumber).replace(/[-_]r\d+$/i, "");
}

export function canonicalRootInvoiceId(input: {
  invoiceId: string;
  rootInvoiceId?: string | null;
  parentInvoiceId?: string | null;
}): string {
  return compactId(input.rootInvoiceId) || compactId(input.parentInvoiceId) || compactId(input.invoiceId);
}

/**
 * Canonical original invoice family. Revisions with different invoiceId or
 * invoiceNumber still map here through rootInvoiceId / parentInvoiceId and
 * normalized invoice numbers. Never includes transport.
 */
export function invoiceBaseFamilyKey(input: {
  orgId?: string;
  business: string;
  invoiceId: string;
  invoiceNumber: string;
  rootInvoiceId?: string | null;
  parentInvoiceId?: string | null;
}): string {
  return [
    compact(input.orgId) || DEFAULT_ORG_ID,
    compact(input.business),
    canonicalRootInvoiceId(input),
    normalizeOriginalInvoiceNumber(input.invoiceNumber),
  ].join(":");
}

export function invoiceFamilyKey(input: {
  orgId?: string;
  business: string;
  invoiceId: string;
  invoiceNumber: string;
  revisionKey?: string | null;
  rootInvoiceId?: string | null;
  parentInvoiceId?: string | null;
}): string {
  const base = invoiceBaseFamilyKey(input);
  const revision = compact(input.revisionKey);
  return revision ? `${base}:rev:${revision}` : base;
}
