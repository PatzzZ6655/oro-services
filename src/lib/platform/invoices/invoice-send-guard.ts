import type { Query } from "@/lib/jobs/queries";
import type { InvoiceBusiness } from "@/lib/platform/invoices/tokens";

export type InvoiceSendGuardOk = {
  ok: true;
  notionId: string;
  business: InvoiceBusiness;
  reviewState: "auto_mapped" | "manually_adjudicated";
  amountExGst: string;
  invoiceNumber: string;
  lifecycleVersion: number;
  documentStatus: string;
};

export type InvoiceSendGuardFail = {
  ok: false;
  reason:
    | "query_error"
    | "missing_row"
    | "duplicate_row"
    | "pending_manual_review"
    | "unknown_state"
    | "unverified_amount"
    | "entity_mismatch"
    | "invoice_mismatch"
    | "amount_mismatch"
    | "version_mismatch"
    | "non_sendable_status";
};

export type InvoiceSendGuardResult = InvoiceSendGuardOk | InvoiceSendGuardFail;

const ALLOWED_REVIEW = new Set(["auto_mapped", "manually_adjudicated"]);
const NON_SENDABLE_DOCUMENT = new Set(["void", "superseded", "credited"]);

function amountVerified(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  return `${whole}.${frac.padEnd(2, "0")}`;
}

function statusSendable(row: {
  document_status: string | null;
  voided_at: string | Date | null;
  superseded_by_invoice_id: string | null;
  status: string | null;
}): boolean {
  const documentStatus = (row.document_status ?? "draft").trim().toLowerCase();
  if (NON_SENDABLE_DOCUMENT.has(documentStatus)) return false;
  if (row.voided_at) return false;
  if ((row.superseded_by_invoice_id ?? "").trim()) return false;
  const legacy = (row.status ?? "").trim().toLowerCase();
  if (/\b(inactive|void|superseded)\b/.test(legacy)) return false;
  return true;
}

/**
 * Fail-closed send gate. Independent of INVOICE_LIFECYCLE_READ_ENABLED.
 * Requires an exact unique invoice/review match. Duplicate normalized IDs,
 * query errors, pending review, unknown state, null amounts, entity mismatch,
 * invoice/amount/version drift, and non-sendable legal status all block.
 */
export async function assertInvoiceSendAllowed(
  query: Query,
  input: {
    notionId: string;
    business: InvoiceBusiness;
    lock?: boolean;
    invoiceNumber?: string;
    amountExGst?: string;
    lifecycleVersion?: number;
  },
): Promise<InvoiceSendGuardResult> {
  const notionId = input.notionId.trim();
  if (!notionId) return { ok: false, reason: "missing_row" };
  let rows: {
    notion_id: string;
    business: string | null;
    invoice_number: string | null;
    amount_ex_gst: string | number | null;
    document_status: string | null;
    voided_at: string | Date | null;
    superseded_by_invoice_id: string | null;
    status: string | null;
    review_state: string | null;
    lifecycle_version: number | string | null;
  }[];
  try {
    rows = await query(
      `SELECT i.notion_id,
              i.business,
              i.invoice_number,
              i.amount_ex_gst,
              i.document_status,
              i.voided_at,
              i.superseded_by_invoice_id,
              i.status,
              r.review_state,
              r.lifecycle_version
         FROM platform.invoices i
         INNER JOIN platform.invoice_lifecycle_review r
           ON r.notion_id = i.notion_id
           OR replace(r.notion_id, '-', '') = replace(i.notion_id, '-', '')
        WHERE i.notion_id = $1
           OR replace(i.notion_id, '-', '') = replace($1, '-', '')
        ${input.lock ? "FOR UPDATE OF i, r" : ""}`,
      [notionId],
    );
  } catch {
    return { ok: false, reason: "query_error" };
  }
  if (rows.length === 0) return { ok: false, reason: "missing_row" };
  if (rows.length !== 1) return { ok: false, reason: "duplicate_row" };
  const row = rows[0]!;
  const business = (row.business ?? "").trim();
  if (business !== input.business) return { ok: false, reason: "entity_mismatch" };
  const review = (row.review_state ?? "").trim();
  if (!review) return { ok: false, reason: "missing_row" };
  if (review === "pending_manual_review") return { ok: false, reason: "pending_manual_review" };
  if (!ALLOWED_REVIEW.has(review)) return { ok: false, reason: "unknown_state" };
  if (!statusSendable(row)) return { ok: false, reason: "non_sendable_status" };
  const amount = amountVerified(row.amount_ex_gst);
  if (!amount) return { ok: false, reason: "unverified_amount" };
  const invoiceNumber = (row.invoice_number ?? "").trim();
  if (!invoiceNumber) return { ok: false, reason: "missing_row" };
  const lifecycleVersion = Number(row.lifecycle_version);
  if (!Number.isInteger(lifecycleVersion) || lifecycleVersion < 1) {
    return { ok: false, reason: "unknown_state" };
  }
  if (input.invoiceNumber !== undefined && input.invoiceNumber.trim() !== invoiceNumber) {
    return { ok: false, reason: "invoice_mismatch" };
  }
  if (input.amountExGst !== undefined && amountVerified(input.amountExGst) !== amount) {
    return { ok: false, reason: "amount_mismatch" };
  }
  if (input.lifecycleVersion !== undefined && input.lifecycleVersion !== lifecycleVersion) {
    return { ok: false, reason: "version_mismatch" };
  }
  return {
    ok: true,
    notionId: row.notion_id,
    business: input.business,
    reviewState: review as InvoiceSendGuardOk["reviewState"],
    amountExGst: amount,
    invoiceNumber,
    lifecycleVersion,
    documentStatus: (row.document_status ?? "draft").trim() || "draft",
  };
}
