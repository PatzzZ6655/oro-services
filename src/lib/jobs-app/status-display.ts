import { quoteStatusChip } from "@/lib/jobs-app/doc-list";

const labels: Record<string, string> = {
  "Quote Pending Approve": "Pending approval",
  "Quote Sent_Webhook": "Quote sent",
  "Quote Rejected_Webhook": "Quote rejected",
  "Quote Accepted_Webhook": "Quote accepted",
  "Invoicing (deposit)": "Invoicing, deposit",
  "Invoicing (deposit)_received": "Deposit received",
  "Invoicing (Stage 1)": "Invoicing, stage 1",
  "Invoicing (Stage 1)_received": "Stage 1 received",
  "Invoicing (Stage 2)": "Invoicing, stage 2",
  "Invoicing (Stage 2)_received": "Stage 2 received",
  "Invoicing (final)": "Invoicing, final",
  Overdued: "Overdue",
  "Mark as Job Finish": "Finished, to invoice",
};

/** Readable label for a stored Notion status. The stored option itself is not renamed. */
export function statusDisplayLabel(status: string): string {
  const raw = status.trim();
  if (!raw) return "";
  if (labels[raw]) return labels[raw];
  return raw.replace(/_Webhook$/i, "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
}

/** Show the detail line only when it adds something the pill does not already say. */
export function statusDetailShown(pill: string, status: string): string {
  const detail = statusDisplayLabel(status);
  if (!detail) return "";
  if (detail.toLowerCase() === pill.trim().toLowerCase()) return "";
  return detail;
}

/** Ordinary quote wording for the same stage. Fence does not get its own status label. */
export function ordinaryQuoteStatusWording(status: string): string {
  const chip = quoteStatusChip(status);
  return statusDisplayLabel(chip) || chip || status.trim();
}

/** Fence quotes keep the stored Variation job status. The desk shows the ordinary quote wording. */
export function fenceQuoteJobStatusShown(status: string, fenceQuote: boolean, quoteStatus = ""): string {
  if (!fenceQuote) return status;
  if (quoteStatus.trim()) return ordinaryQuoteStatusWording(quoteStatus);
  return /^variation [12]$/i.test(status.trim()) ? ordinaryQuoteStatusWording("Quote Pending Approve") : status;
}

/** Fence quotes keep the stored variation quote status. The desk shows the ordinary quote wording. */
export function fenceQuoteStatusShown(status: string, fenceQuote: boolean): string {
  if (!fenceQuote) return status;
  return ordinaryQuoteStatusWording(status);
}

/** A leftover Variation job status on a fence quote is shown in the quoting group. */
export function fenceQuoteMainShown(main: string, status: string, fenceQuote: boolean): string {
  if (!fenceQuote) return main;
  if (/^variation [12]$/i.test(status.trim())) return "quoting";
  return main;
}
