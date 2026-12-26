import type { Business } from "@/lib/jobs-app/types";
import { invoiceEditorEntity } from "@/lib/platform/invoices/editor/entities";
import type { PlumbingReportEntity } from "@/lib/platform/reports/plumbing/types";

/**
 * Locked legal identity for a plumbing report.
 * Licence numbers are not published in this repo, so the locked value stays blank
 * and cannot be rewritten by the client or by AI polish.
 */
export function plumbingReportEntity(business: Business): PlumbingReportEntity {
  const entity = invoiceEditorEntity(business);
  return {
    ...entity,
    licenceLabel: business === "emporo" ? "Plumbing licence" : "Building practitioner",
    licenceNumber: "",
  };
}

export function draftReportNumber(business: Business): string {
  return business === "emporo" ? "EMP_RPT_DRAFT" : "EMB_RPT_DRAFT";
}
