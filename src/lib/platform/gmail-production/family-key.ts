import type { Query } from "@/lib/jobs/queries";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";

function compact(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function compactId(value: string | null | undefined): string {
  return compact(value).replace(/-/g, "");
}

export function canonicalRootInvoiceId(input: {
  invoiceId: string;
  rootInvoiceId?: string | null;
  parentInvoiceId?: string | null;
}): string {
  return compactId(input.rootInvoiceId) || compactId(input.parentInvoiceId) || compactId(input.invoiceId);
}

/** Walk supersedes_id to the original root. Cycles and dangling links fail closed. */
export async function resolveRootInvoiceId(query: Query, invoiceId: string): Promise<{ ok: true; rootInvoiceId: string } | { ok: false; reason: string }> {
  const seen = new Set<string>();
  let current = invoiceId.trim();
  if (!current) return { ok: false, reason: "invoice_record_required" };
  while (current) {
    const key = compactId(current);
    if (seen.has(key)) return { ok: false, reason: "revision_cycle" };
    seen.add(key);
    let rows: { id: string; supersedes_id: string | null }[];
    try {
      rows = await query<{ id: string; supersedes_id: string | null }>(
        `SELECT id::text AS id, supersedes_id::text AS supersedes_id
           FROM platform.billing_docs
          WHERE id = $1::uuid
          LIMIT 2`,
        [current],
      );
    } catch {
      return { ok: false, reason: "root_lookup_failed" };
    }
    if (rows.length !== 1) return { ok: false, reason: rows.length === 0 ? "dangling_revision_link" : "ambiguous_invoice_lookup" };
    const parent = (rows[0]!.supersedes_id ?? "").trim();
    if (!parent) return { ok: true, rootInvoiceId: rows[0]!.id };
    current = parent;
  }
  return { ok: false, reason: "dangling_revision_link" };
}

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
