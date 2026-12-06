import type { Query } from "@/lib/jobs/queries";
import { isShadowEligible } from "@/lib/platform/billing/gate";
import { logBillingShadow } from "@/lib/platform/billing/log";
import type { BillingBusiness, BillingJob, BillingKind } from "@/lib/platform/billing/types";

export type BillingShadowInput = {
  kind: BillingKind;
  business: BillingBusiness;
  jobId: string;
  job: BillingJob;
  env: object;
  invoiceType?: string | null;
  pricingType?: "one" | "two" | null;
  customerName?: string;
  propertyAddress?: string;
  sections: unknown;
  issueDate?: string | null;
  dueDate?: string | null;
  validUntil?: string | null;
  makeHookUsed: boolean;
  note?: string;
  /** A TEST_Q_S, TEST_INV_S, or TEST_CN_S number already allocated. Stored as-is, without taking another number. */
  number?: string;
  createdBy?: string;
};

const insertSql = `WITH locked AS (
  SELECT pg_advisory_xact_lock(hashtext($1))
),
rev AS (
  SELECT coalesce(max(revision), 0) + 1 AS revision
  FROM platform.billing_docs, locked
  WHERE job_id = $2 AND kind = $3 AND coalesce(invoice_type, '') = $4
),
seed AS (
  INSERT INTO platform.billing_sequences_shadow (key, next)
  SELECT $5, 1
  WHERE $18 = ''
  ON CONFLICT (key) DO UPDATE SET next = platform.billing_sequences_shadow.next
  RETURNING key
),
seq AS (
  UPDATE platform.billing_sequences_shadow AS s
  SET next = s.next + 1
  FROM seed
  WHERE s.key = seed.key
  RETURNING s.next - 1 AS allocated
),
ins AS (
  INSERT INTO platform.billing_docs (
    kind, business, job_id, is_test, shadow, number, suffix, revision, status,
    invoice_type, pricing_type, customer_name, property_address, sections,
    issue_date, due_date, valid_until, make_hook_used, qbo_ref, created_by, note
  )
  SELECT $3, $6, $2, true, true,
    CASE WHEN $18 <> '' THEN $18 ELSE $7 || lpad(picked.allocated::text, 3, '0') END,
    '', picked.revision, 'draft',
    NULLIF($4, ''), $17, $8, $9, $10::jsonb,
    $11::date, $12::date, $13::date, $14, NULL, $15, $16
  FROM (
    SELECT rev.revision, seq.allocated
    FROM rev
    LEFT JOIN seq ON true
  ) AS picked
  ON CONFLICT (job_id, kind, (coalesce(invoice_type, '')), revision) DO NOTHING
  RETURNING id, revision
)
INSERT INTO platform.billing_events (doc_id, actor, action, detail)
SELECT ins.id, $15, 'shadow-recorded', jsonb_build_object('revision', ins.revision)
FROM ins
RETURNING doc_id::text AS id`;

function explicitShadowNumber(value: string | undefined): string {
  const text = (value ?? "").trim();
  return /^TEST_(?:Q|INV|CN)_S\d+$/.test(text) ? text : "";
}

function day(value: string | null | undefined): string | null {
  const text = (value ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

/** One new revision on the test branch. A missing table records nothing. */
export async function recordBillingShadow(doc: BillingShadowInput, query: Query | null, branchId: string): Promise<{ recorded: boolean; reason: string }> {
  const gate = isShadowEligible({ job: doc.job, env: doc.env, branchId });
  if (!gate.ok) return { recorded: false, reason: gate.reason };
  if (!query) return { recorded: false, reason: "The test database is not connected. This is a preview only." };
  try {
    const found = await query<{ exists: boolean }>(`SELECT to_regclass('platform.billing_docs') IS NOT NULL AS exists`);
    if (!found[0]?.exists) return { recorded: false, reason: "billing tables not installed" };
    const prefix = doc.kind === "quote" ? "TEST_Q_S" : "TEST_INV_S";
    const key = doc.kind === "quote" ? "quote" : "inv";
    const rows = await query<{ id: string }>(insertSql, [
      `billing:${doc.jobId}:${doc.kind}:${doc.invoiceType ?? ""}`,
      doc.jobId,
      doc.kind,
      doc.invoiceType ?? "",
      key,
      doc.business,
      prefix,
      doc.customerName ?? "",
      doc.propertyAddress ?? "",
      JSON.stringify(doc.sections ?? {}),
      day(doc.issueDate),
      day(doc.dueDate),
      day(doc.validUntil),
      doc.makeHookUsed,
      doc.createdBy?.trim() || "billing-shadow",
      (doc.note ?? "").slice(0, 200),
      doc.pricingType ?? null,
      explicitShadowNumber(doc.number),
    ]);
    if (!rows[0]?.id) return { recorded: false, reason: "already recorded" };
    return { recorded: true, reason: "Saved on the test branch only. Nothing was sent." };
  } catch (error) {
    logBillingShadow(error);
    const text = error instanceof Error ? error.message : "";
    if (/billing_docs|does not exist|42P01|to_regclass/i.test(text)) return { recorded: false, reason: "billing tables not installed" };
    return { recorded: false, reason: "billing shadow failed" };
  }
}
