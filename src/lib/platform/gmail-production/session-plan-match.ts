/** Browser-safe session plan comparison. No Node or database imports. */
export type AuthorizedSessionBrand = {
  business: "emoro" | "emporo";
  jobId: string;
  invoiceNumber: string;
  orgId: string;
  sessionId: string;
};

export function planMatchesAuthorizedSet(
  plan: Array<{ business: string; jobId: string; invoiceNumber: string; orgId: string; sessionId: string }>,
  authorized: AuthorizedSessionBrand[],
): boolean {
  if (plan.length !== authorized.length) return false;
  return authorized.every((brand) => plan.some((item) => (
    item.business === brand.business
    && item.jobId === brand.jobId
    && item.invoiceNumber === brand.invoiceNumber
    && item.orgId === brand.orgId
    && item.sessionId === brand.sessionId
  )));
}
