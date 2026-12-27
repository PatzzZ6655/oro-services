import type { Query } from "@/lib/jobs/queries";
import type { InvoiceBusiness } from "@/lib/platform/invoices/tokens";

export type InvoiceSendGuardOk = {
  ok: true;
  notionId: string;
  business: InvoiceBusiness;
  reviewState: "auto_mapped" | "manually_adjudicated";
  amountExGst: string;
};

export type InvoiceSendGuardFail = {
  ok: false;
  reason:
    | "query_error"
    | "missing_row"
    | "pending_manual_review"
    | "unknown_state"
    | "unverified_amount"
    | "entity_mismatch";
};

export type InvoiceSendGuardResult = InvoiceSendGuardOk | InvoiceSendGuardFail;

const ALLOWED_REVIEW = new Set(["auto_mapped", "manually_adjudicated"]);

function amountVerified(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  return text;
}

/**
 * Fail-closed send gate. Independent of INVOICE_LIFECYCLE_READ_ENABLED.
 * Query errors, missing rows, pending review, unknown state, null amounts,
 * and entity mismatch all block enqueue and dispatch.
 */
export async function assertInvoiceSendAllowed(
  query: Query,
  input: { notionId: string; business: InvoiceBusiness; lock?: boolean },
): Promise<InvoiceSendGuardResult> {
  const notionId = input.notionId.trim();
  if (!notionId) return { ok: false, reason: "missing_row" };
  let rows: {
    notion_id: string;
    business: string | null;
    amount_ex_gst: string | number | null;
    review_state: string | null;
  }[];
  try {
    rows = await query(
      `SELECT i.notion_id,
              i.business,
              i.amount_ex_gst,
              r.review_state
         FROM platform.invoices i
         INNER JOIN platform.invoice_lifecycle_review r
           ON r.notion_id = i.notion_id
           OR replace(r.notion_id, '-', '') = replace(i.notion_id, '-', '')
        WHERE i.notion_id = $1
           OR replace(i.notion_id, '-', '') = replace($1, '-', '')
        LIMIT 1
        ${input.lock ? "FOR UPDATE OF i, r" : ""}`,
      [notionId],
    );
  } catch {
    return { ok: false, reason: "query_error" };
  }
  const row = rows[0];
  if (!row) return { ok: false, reason: "missing_row" };
  const business = (row.business ?? "").trim();
  if (business !== input.business) return { ok: false, reason: "entity_mismatch" };
  const review = (row.review_state ?? "").trim();
  if (!review) return { ok: false, reason: "missing_row" };
  if (review === "pending_manual_review") return { ok: false, reason: "pending_manual_review" };
  if (!ALLOWED_REVIEW.has(review)) return { ok: false, reason: "unknown_state" };
  const amount = amountVerified(row.amount_ex_gst);
  if (!amount) return { ok: false, reason: "unverified_amount" };
  return {
    ok: true,
    notionId: row.notion_id,
    business: input.business,
    reviewState: review as InvoiceSendGuardOk["reviewState"],
    amountExGst: amount,
  };
}
