import { composeSelectedSections, reportLimitations, specialistReferralView } from "@/lib/platform/reports/plumbing/compose";
import { plumbingReportEntity } from "@/lib/platform/reports/plumbing/entities";
import { HANDYMAN_NO_FORMAL_REPORT_NOTICE } from "@/lib/platform/reports/plumbing/policy";
import { type PlumbingReportDraft, type PlumbingReportPrintable, SPECIALIST_LEAK_RANGE_LABEL } from "@/lib/platform/reports/plumbing/types";

/** Pure browser/server presentation model. It needs no network or cryptography. */
export function buildPrintablePlumbingReport(draft: PlumbingReportDraft): PlumbingReportPrintable {
  const entity = plumbingReportEntity(draft.billingEntity);
  const formal = draft.reportMode === "formal";
  const purpose=draft.reportPurpose??(draft.selectedModules.some(id=>id==="leak_investigation"||id==="blocked_drain_cctv"||id==="stormwater_roof_gutter"||id==="fence_gate_condition"||id==="building_defects")?"assessment":"service");
  const purposeTitle={service:"Service",assessment:"Assessment"}[purpose];
  const assessmentScopes = {
    leak_investigation: "Leak assessment",
    blocked_drain_cctv: "Drain assessment",
    hot_water_service: "Hot water assessment",
    fixtures_tapware_toilet: "Fixtures and tapware assessment",
    stormwater_roof_gutter: "Roof and stormwater assessment",
    fence_gate_condition: "Fence and gate condition assessment",
    building_defects: "Building condition assessment",
  } as const;
  const scopeIds = draft.selectedModules.filter(id=>id!=="specialist_partner_referral"&&id!=="recommendations_compliance");
  const reportSubtitle = formal && purpose==="assessment"
    ? scopeIds.length===1 ? assessmentScopes[scopeIds[0]] : "Recorded observations and tests"
    : undefined;
  return {
    title: formal ? `${draft.trade==="handyman"?"Maintenance":"Plumbing"} ${purposeTitle} Report` : "Handyman attendance summary",
    ...(reportSubtitle ? { reportSubtitle } : {}),
    entity,
    reportNumber: draft.reportNumber,
    jobId: draft.jobId,
    inspectionDate: draft.inspectionDate,
    propertySummary: draft.propertySummary,
    agencyCompanyName: draft.agencyCompanyName,
    trade: draft.trade,
    reportMode: draft.reportMode,
    selectedModules: formal ? [...draft.selectedModules] : [],
    reportPurpose:purpose,
    reportLayout: draft.reportLayout ?? (purpose==="service"?"compact":"detailed"),
    outcome: draft.outcome ?? "not_assessed",
    findingsSummary: draft.findingsSummary,
    workCompleted: draft.workCompleted,
    recommendations: draft.recommendations,
    sections: formal ? composeSelectedSections(draft) : [],
    locationDetails: formal ? draft.locationDetails?.map(detail=>({...detail,measurements:{...detail.measurements}}))??[] : [],
    photos: formal ? draft.photos.map((photo) => ({ ...photo })) : [],
    specialistReferral: formal
      ? specialistReferralView(draft)
      : { included: false, rangeLabel: SPECIALIST_LEAK_RANGE_LABEL, wording: "" },
    limitations: formal ? reportLimitations(draft) : HANDYMAN_NO_FORMAL_REPORT_NOTICE,
  };
}

