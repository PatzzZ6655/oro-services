export function variationApprovedStatus(kind: "variation1" | "variation2"): string {
  return kind === "variation1" ? "Approved (variation 1)_Webhook" : "Approved (variation 2)_Webhook";
}

export function variationRejectedStatus(kind: "variation1" | "variation2"): string {
  return kind === "variation1" ? "Rejected (variation 1)_Webhook" : "Rejected (variation 2)_Webhook";
}

/** Blank until that variation is approved or rejected. The other variation is ignored. */
export function variationDecisionMark(kind: "variation1" | "variation2", status: string, moved: boolean): "" | "approve" | "reject" {
  if (moved || status.trim() === variationApprovedStatus(kind)) return "approve";
  if (status.trim() === variationRejectedStatus(kind)) return "reject";
  return "";
}

export const fenceApprovedStatus = "Approved (fence)_Webhook";
export const fenceRejectedStatus = "Rejected (fence)_Webhook";

/** Blank until Fence is approved or rejected. A filed PDF folder wins over a later quote status. */
export function fenceDecisionMark(status: string, filed: "" | "approve" | "reject"): "" | "approve" | "reject" {
  if (filed === "approve" || filed === "reject") return filed;
  if (status.trim() === fenceApprovedStatus) return "approve";
  if (status.trim() === fenceRejectedStatus) return "reject";
  return "";
}
