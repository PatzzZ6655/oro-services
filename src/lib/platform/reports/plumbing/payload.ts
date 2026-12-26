import { LEAK_DETECTION_MAX_INC_GST_CENTS, LEAK_DETECTION_MIN_INC_GST_CENTS } from "@/lib/platform/service-catalogue/seed";
import { composeSelectedSections, reportLimitations, specialistReferralView } from "@/lib/platform/reports/plumbing/compose";
import { plumbingReportEntity } from "@/lib/platform/reports/plumbing/entities";
import { HANDYMAN_NO_FORMAL_REPORT_NOTICE } from "@/lib/platform/reports/plumbing/policy";
import { plumbingReportSnapshotHash } from "@/lib/platform/reports/plumbing/snapshot";
import {
  SPECIALIST_LEAK_RANGE_LABEL,
  type DualPdfReadyPayload,
  type PlumbingReportDraft,
  type PlumbingReportLockedFields,
  type PlumbingReportPrintable,
} from "@/lib/platform/reports/plumbing/types";

export function lockedPlumbingReportFields(draft: PlumbingReportDraft): PlumbingReportLockedFields {
  const entity = plumbingReportEntity(draft.billingEntity);
  return {
    orgId: draft.orgId,
    billingEntity: draft.billingEntity,
    legalName: entity.legalName,
    tradingName: entity.tradingName,
    abn: entity.abn,
    licenceLabel: entity.licenceLabel,
    licenceNumber: entity.licenceNumber,
    reportNumber: draft.reportNumber,
    jobId: draft.jobId,
    inspectionDate: draft.inspectionDate,
    agencyCompanyName: draft.agencyCompanyName,
    trade: draft.trade,
    reportMode: draft.reportMode,
    selectedModules: [...draft.selectedModules],
    specialistRangeLabel: SPECIALIST_LEAK_RANGE_LABEL,
    specialistMinIncGstCents: LEAK_DETECTION_MIN_INC_GST_CENTS,
    specialistMaxIncGstCents: LEAK_DETECTION_MAX_INC_GST_CENTS,
  };
}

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

/**
 * Dual-PDF-ready preview payload. Tax Invoice PDFs stay a separate document
 * so Phase 3B can attach both files in one email without merging layouts.
 * Phase 3A never generates a live PDF or sends Gmail.
 */
export function buildDualPdfReadyPayload(draft: PlumbingReportDraft): DualPdfReadyPayload {
  const report = buildPrintablePlumbingReport(draft);
  const locked = lockedPlumbingReportFields(draft);
  const unsigned: Omit<DualPdfReadyPayload, "snapshotHash"> = {
    draftOnly: true,
    livePdf: false,
    liveSend: false,
    writesDatabase: false,
    documentKind: "plumbing_report",
    attachmentRole: "plumbing_report_pdf",
    companionAttachmentRole: "tax_invoice_pdf",
    mergeLayouts: false,
    dualPdfReady: draft.reportMode === "formal",
    report,
    locked,
    handymanNotice: draft.reportMode === "none" ? HANDYMAN_NO_FORMAL_REPORT_NOTICE : "",
  };
  return {
    ...unsigned,
    snapshotHash: plumbingReportSnapshotHash(unsigned),
  };
}
