export const quoteApprovedWebhook = "Quote Approved_Webhook";
export const quoteRejectedWebhook = "Quote Rejected_Webhook";

/** Blank until Pat marks the quote. The mark is optional. */
export function quoteDecisionMark(status: string): "" | "approve" | "reject" {
  const text = status.trim();
  if (text === quoteApprovedWebhook) return "approve";
  if (text === quoteRejectedWebhook) return "reject";
  return "";
}
