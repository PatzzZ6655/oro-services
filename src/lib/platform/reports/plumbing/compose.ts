import { formatFindingBlock } from "@/lib/platform/reports/plumbing/format";
import { plumbingReportModule, STANDARD_INSPECTION_LIMITATIONS, MAINTENANCE_ASSESSMENT_LIMITATIONS, SPECIALIST_REFERRAL_WORDING } from "@/lib/platform/reports/plumbing/modules";
import {
  SPECIALIST_LEAK_RANGE_LABEL,
  type PlumbingReportDraft,
  type PlumbingReportSectionView,
} from "@/lib/platform/reports/plumbing/types";

export function composeSelectedSections(draft: PlumbingReportDraft): PlumbingReportSectionView[] {
  return draft.selectedModules.map((moduleId) => {
    const module = plumbingReportModule(moduleId);
    const values = draft.sections[moduleId] ?? {};
    return {
      moduleId,
      title: module.title,
      fields: module.fields.map((field) => {
        const raw = values[field.key]?.trim() || "Not recorded";
        const locked = moduleId === "specialist_partner_referral" && field.key === "indicativeRange"
          ? SPECIALIST_LEAK_RANGE_LABEL
          : moduleId==="recommendations_compliance"&&field.key==="limitations"?reportLimitations(draft):raw;
        return {
          key: field.key,
          label: field.label,
          value: locked,
          formatted: formatFindingBlock(locked),
          ...(draft.checkResults?.[moduleId]?.[field.key] ? { result: draft.checkResults[moduleId][field.key] } : {}),
          ...(draft.checkResults?.[moduleId]?.[field.key]==="issue_noted"&&draft.checkPriorities?.[moduleId]?.[field.key]?{priority:draft.checkPriorities[moduleId][field.key]}:{}),
        };
      }),
    };
  });
}

export function specialistReferralView(draft: PlumbingReportDraft): {
  included: boolean;
  rangeLabel: string;
  wording: string;
} {
  const included = draft.selectedModules.includes("specialist_partner_referral");
  const notes = draft.sections.specialist_partner_referral?.referralNotes?.trim() || SPECIALIST_REFERRAL_WORDING;
  return {
    included,
    rangeLabel: SPECIALIST_LEAK_RANGE_LABEL,
    wording: included ? notes : "",
  };
}

export function reportLimitations(draft: PlumbingReportDraft): string {
  const fromModule = draft.sections.recommendations_compliance?.limitations?.trim();
  if(draft.trade==="handyman"){
    if(!fromModule||fromModule===STANDARD_INSPECTION_LIMITATIONS||fromModule===MAINTENANCE_ASSESSMENT_LIMITATIONS)return MAINTENANCE_ASSESSMENT_LIMITATIONS;
    return `${MAINTENANCE_ASSESSMENT_LIMITATIONS} ${fromModule}`;
  }
  return fromModule || STANDARD_INSPECTION_LIMITATIONS;
}
