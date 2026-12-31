import { composeSelectedSections, reportLimitations, specialistReferralView } from "@/lib/platform/reports/plumbing/compose";
import { plumbingReportEntity } from "@/lib/platform/reports/plumbing/entities";
import { HANDYMAN_NO_FORMAL_REPORT_NOTICE } from "@/lib/platform/reports/plumbing/policy";
import { type PlumbingReportDraft, type PlumbingReportPrintable, SPECIALIST_LEAK_RANGE_LABEL } from "@/lib/platform/reports/plumbing/types";

/** Pure browser/server presentation model. It needs no network or cryptography. */
export function buildPrintablePlumbingReport(draft: PlumbingReportDraft): PlumbingReportPrintable {
  const entity = plumbingReportEntity(draft.billingEntity);
  const formal = draft.reportMode === "formal";
  return {
    title: formal ? "Plumbing Inspection Report" : "Handyman attendance summary",
    entity,
    reportNumber: draft.reportNumber,
    jobId: draft.jobId,
    inspectionDate: draft.inspectionDate,
    propertySummary: draft.propertySummary,
    agencyCompanyName: draft.agencyCompanyName,
    trade: draft.trade,
    reportMode: draft.reportMode,
    selectedModules: formal ? [...draft.selectedModules] : [],
    findingsSummary: draft.findingsSummary,
    workCompleted: draft.workCompleted,
    recommendations: draft.recommendations,
    sections: formal ? composeSelectedSections(draft) : [],
    photos: formal ? draft.photos.map((photo) => ({ ...photo })) : [],
    specialistReferral: formal
      ? specialistReferralView(draft)
      : { included: false, rangeLabel: SPECIALIST_LEAK_RANGE_LABEL, wording: "" },
    limitations: formal ? reportLimitations(draft) : HANDYMAN_NO_FORMAL_REPORT_NOTICE,
  };
}

