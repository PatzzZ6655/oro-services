import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import { flagTrue, isStage1IsolatedSyntheticRecord, isSyntheticSendRecord } from "@/lib/platform/invoices/synthetic-isolation";

export type SyntheticSendGuardOk = {
  ok: true;
  notionId: string;
  business: Business;
  invoiceNumber: string;
  lifecycleVersion: number;
};

export type SyntheticSendGuardFail = { ok: false; reason: string };

/**
 * Synthetic-only sendability. Does not call or weaken assertInvoiceSendAllowed.
 * Inactive isolated fixtures are allowed here; real invoices never enter this path.
 */
export async function assertSyntheticInvoiceSendAllowed(
  query: Query,
  input: {
    notionId: string;
    business: Business;
    invoiceNumber: string;
    invoiceId: string;
    jobId: string;
    isTest: unknown;
    inactive: unknown;
    allowStage1MockSynthetic?: boolean;
  },
): Promise<SyntheticSendGuardOk | SyntheticSendGuardFail> {
  const pinned = isSyntheticSendRecord({
    isTest: input.isTest,
    inactive: input.inactive,
    invoiceNumber: input.invoiceNumber,
    jobId: input.jobId,
    notionId: input.notionId,
    business: input.business,
    orgId: "oro",
  });
  const stage1Mock = input.allowStage1MockSynthetic === true && isStage1IsolatedSyntheticRecord({
    isTest: input.isTest,
    inactive: input.inactive,
    invoiceNumber: input.invoiceNumber,
  });
  if (!pinned && !stage1Mock) {
    return { ok: false, reason: "synthetic_record_required" };
  }
  let invoices: { notion_id: string; business: string | null; invoice_number: string | null; inactive: unknown; amount_ex_gst: string | number | null }[];
  let docs: { id: string; is_test: unknown; business: string }[];
  let reviews: { review_state: string | null; lifecycle_version: number | string | null }[];
  try {
    invoices = await query(
      `SELECT notion_id, business, invoice_number, inactive, amount_ex_gst
         FROM platform.invoices
        WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')`,
      [input.notionId],
    );
    docs = await query(
      `SELECT id::text AS id, is_test, business FROM platform.billing_docs WHERE id = $1::uuid`,
      [input.invoiceId],
    );
    reviews = await query(
      `SELECT review_state, lifecycle_version FROM platform.invoice_lifecycle_review
        WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')`,
      [input.notionId],
    );
  } catch {
    return { ok: false, reason: "query_error" };
  }
  if (invoices.length !== 1 || docs.length !== 1 || reviews.length !== 1) {
    return { ok: false, reason: invoices.length === 0 ? "missing_row" : "duplicate_row" };
  }
  const invoice = invoices[0]!;
  const doc = docs[0]!;
  const review = reviews[0]!;
  if ((invoice.business ?? "").trim() !== input.business || doc.business !== input.business) {
    return { ok: false, reason: "entity_mismatch" };
  }
  if ((invoice.invoice_number ?? "").trim() !== input.invoiceNumber.trim()) {
    return { ok: false, reason: "invoice_mismatch" };
  }
  if (!flagTrue(doc.is_test) || !flagTrue(invoice.inactive)) {
    return { ok: false, reason: "synthetic_record_required" };
  }
  const reviewState = (review.review_state ?? "").trim();
  if (reviewState !== "auto_mapped" && reviewState !== "manually_adjudicated") {
    return { ok: false, reason: reviewState === "pending_manual_review" ? "pending_manual_review" : "unknown_state" };
  }
  const lifecycleVersion = Number(review.lifecycle_version);
  if (!Number.isInteger(lifecycleVersion) || lifecycleVersion < 1) return { ok: false, reason: "unknown_state" };
  const amount = String(invoice.amount_ex_gst ?? "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(amount)) return { ok: false, reason: "unverified_amount" };
  return {
    ok: true,
    notionId: invoice.notion_id,
    business: input.business,
    invoiceNumber: input.invoiceNumber.trim(),
    lifecycleVersion,
  };
}
