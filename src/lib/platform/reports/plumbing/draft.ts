import { parseReportLocations } from "@/lib/platform/reports/plumbing/locations";
import { isChecklistField, CLOSEOUT_MODULE } from "@/lib/platform/reports/plumbing/checklist";
import { isBusiness, type Business } from "@/lib/jobs-app/types";
import { melbourneDate } from "@/lib/platform/invoices/editor/draft";
import { draftReportNumber } from "@/lib/platform/reports/plumbing/entities";
import { reportAgencyCompanyName } from "@/lib/platform/reports/plumbing/format";
import {
  defaultModuleSections,
  defaultSelectedModules,
  isPlumbingReportModuleId,
  plumbingReportModule,
  plumbingReportModuleIds,
  reportModuleAppliesToTrade,
} from "@/lib/platform/reports/plumbing/modules";
import { isPlumbingReportTrade, resolveReportMode } from "@/lib/platform/reports/plumbing/policy";
import {
  DEFAULT_ORG_ID,
  reportCheckResults,
  reportPriorities,
  type ReportPriority,
  type ReportCheckResult,
  type ReportOutcome,
  SPECIALIST_LEAK_RANGE_LABEL,
  type PlumbingReportDraft,
  type PlumbingReportModuleId,
  type PlumbingReportPhotoSlot,
  type PlumbingReportTrade,
} from "@/lib/platform/reports/plumbing/types";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SPECIALIST_RANGE_IN_TEXT = /\$?\s*550(?:\.00)?\s*[–-]\s*\$?\s*750(?:\.00)?/;

function lockSpecialistReferralNotes(value: string, fallback: string): string {
  if (/\+\s*GST/i.test(value) || !SPECIALIST_RANGE_IN_TEXT.test(value)) return fallback;
  return value.replace(/\$?\s*550(?:\.00)?\s*[–-]\s*\$?\s*750(?:\.00)?\s*(?:inc(?:luding)?\.?\s*GST)?/gi, SPECIALIST_LEAK_RANGE_LABEL);
}

function text(value: unknown, max = 4000): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

export function emptyPlumbingReportDraft(now = new Date()): PlumbingReportDraft {
  const trade: PlumbingReportTrade = "plumbing";
  const sections=defaultModuleSections();
  for(const [moduleId,fields] of Object.entries(sections)){
    if(moduleId==="specialist_partner_referral")continue;
    for(const key of Object.keys(fields))if(!(moduleId==="recommendations_compliance"&&key==="limitations"))fields[key]="";
  }
  return {
    orgId: DEFAULT_ORG_ID,
    billingEntity: "emporo",
    jobId: "",
    reportNumber: draftReportNumber("emporo"),
    trade,
    explicitFormalOverride: false,
    reportMode: resolveReportMode(trade, false),
    status: "draft",
    propertySummary: "",
    agencyCompanyName: "",
    inspectionDate: melbourneDate(now),
    selectedModules: defaultSelectedModules(trade),
    sections,
    photos: [],
    outcome: "not_assessed",
    checkResults: {},
    findingsSummary: "",
    workCompleted: "",
    recommendations: "",
  };
}

/** Staff editing starts from empty evidence fields, not sample findings. */
export function blankPlumbingReportEditorDraft(now = new Date()): PlumbingReportDraft {
  return {...emptyPlumbingReportDraft(now),selectedModules:[CLOSEOUT_MODULE]};
}

export function lockedDraftReportNumber(business: Business): string {
  return draftReportNumber(business);
}

function selectedModules(value: unknown, trade: PlumbingReportTrade): PlumbingReportModuleId[] {
  if (!Array.isArray(value)) return defaultSelectedModules(trade);
  const seen = new Set<PlumbingReportModuleId>();
  const ids: PlumbingReportModuleId[] = [];
  for (const item of value) {
    if (!isPlumbingReportModuleId(item) || !reportModuleAppliesToTrade(item,trade) || seen.has(item)) continue;
    seen.add(item);
    ids.push(item);
  }
  const order = plumbingReportModuleIds();
  return ids.sort((left, right) => order.indexOf(left) - order.indexOf(right));
}

function parseSections(value: unknown): Record<string, Record<string, string>> {
  const defaults = defaultModuleSections();
  const row = asRecord(value);
  const sections: Record<string, Record<string, string>> = {};
  for (const [moduleId, defaultFields] of Object.entries(defaults)) {
    const incoming = asRecord(row[moduleId]);
    const module = plumbingReportModule(moduleId as PlumbingReportModuleId);
    const fields: Record<string, string> = {};
    for (const field of module.fields) {
      const typed = text(incoming[field.key], field.multiline ? 8000 : 400);
      fields[field.key] = typed || (moduleId === "recommendations_compliance" && field.key === "limitations" ? defaultFields[field.key] ?? "" : "");
    }
    if (moduleId === "specialist_partner_referral") {
      fields.indicativeRange = SPECIALIST_LEAK_RANGE_LABEL;
      fields.referralNotes = lockSpecialistReferralNotes(fields.referralNotes, defaultFields.referralNotes ?? SPECIALIST_LEAK_RANGE_LABEL);
    }
    sections[moduleId] = fields;
  }
  return sections;
}

function parsePhotos(value: unknown): PlumbingReportPhotoSlot[] {
  if (!Array.isArray(value)) return [];
  const photos: PlumbingReportPhotoSlot[] = [];
  for (const [index, item] of value.entries()) {
    const row = asRecord(item);
    const caption = text(row.caption, 240);
    const evidenceNote = text(row.evidenceNote, 500);
    const moduleId = isPlumbingReportModuleId(row.moduleId) ? row.moduleId : "";
    const fileId = typeof row.fileId === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(row.fileId) ? row.fileId : undefined;
    if (!caption && !evidenceNote && !moduleId && !fileId) continue;
    photos.push({
      id: text(row.id, 80) || `photo-${index + 1}`,
      ...(fileId ? {fileId} : {}),
      ...(typeof row.locationRecordId==="string"&&/^[A-Za-z0-9_-]{1,80}$/.test(row.locationRecordId)?{locationRecordId:row.locationRecordId}:{}),
      caption,
      evidenceNote,
      moduleId,
    });
  }
  return photos.slice(0, 24);
}

function parseCheckResults(value: unknown): Record<string, Record<string, ReportCheckResult>> {
  const source = asRecord(value), result: Record<string, Record<string, ReportCheckResult>> = {};
  for (const id of plumbingReportModuleIds()) {
    const section = asRecord(source[id]);
    for (const field of plumbingReportModule(id).fields) {
      if (isChecklistField(id,field.key) && (reportCheckResults as readonly unknown[]).includes(section[field.key])) {
        (result[id] ??= {})[field.key] = section[field.key] as ReportCheckResult;
      }
    }
  }
  return result;
}

function parseCheckPriorities(value: unknown, checks: Record<string,Record<string,ReportCheckResult>>):Record<string,Record<string,ReportPriority>>{
  const source=asRecord(value),result:Record<string,Record<string,ReportPriority>>={};
  for(const [moduleId,fields] of Object.entries(checks)){
    const incoming=asRecord(source[moduleId]);
    for(const [key,check] of Object.entries(fields)){
      if(check==="issue_noted"&&(reportPriorities as readonly unknown[]).includes(incoming[key]))(result[moduleId]??={})[key]=incoming[key] as ReportPriority;
    }
  }
  return result;
}

/**
 * Report number, trade policy, agency company name, and specialist figures
 * are derived on the server. Client or AI values for those fields are ignored.
 */
export function parsePlumbingReportDraft(input: unknown, now = new Date()): PlumbingReportDraft {
  const row = asRecord(input);
  const billingEntity: Business = isBusiness(row.billingEntity) ? row.billingEntity : "emporo";
  const trade: PlumbingReportTrade = isPlumbingReportTrade(row.trade) ? row.trade : "plumbing";
  const explicitFormalOverride = row.explicitFormalOverride === true;
  const checkResults=parseCheckResults(row.checkResults);
  const inspectionDate = DATE.test(text(row.inspectionDate, 10)) ? text(row.inspectionDate, 10) : melbourneDate(now);
  return {
    orgId: text(row.orgId, 80) || DEFAULT_ORG_ID,
    billingEntity,
    jobId: text(row.jobId, 80),
    reportNumber: lockedDraftReportNumber(billingEntity),
    trade,
    explicitFormalOverride,
    reportMode: resolveReportMode(trade, explicitFormalOverride),
    status: "draft",
    propertySummary: text(row.propertySummary, 500),
    agencyCompanyName: reportAgencyCompanyName(text(row.agencyCompanyName, 200)),
    inspectionDate,
    selectedModules: selectedModules(row.selectedModules, trade),
    sections: parseSections(row.sections),
    photos: parsePhotos(row.photos),
    locationDetails: parseReportLocations(row.locationDetails),
    reportPurpose: row.reportPurpose==="service"?"service":row.reportPurpose==="assessment"||row.reportPurpose==="inspection"||row.reportPurpose==="investigation"||row.reportPurpose==="diagnostic"||row.reportPurpose==="condition"?"assessment":undefined,
    generalScopeConfirmed: row.generalScopeConfirmed === true,
    reportLayout: row.reportLayout === "compact" || row.reportLayout === "detailed" ? row.reportLayout : undefined,
    outcome: (["rectified", "further_action", "inconclusive"] as readonly unknown[]).includes(row.outcome) ? row.outcome as ReportOutcome : "not_assessed",
    checkResults,
    checkPriorities:parseCheckPriorities(row.checkPriorities,checkResults),
    findingsSummary: text(row.findingsSummary, 8000),
    workCompleted: text(row.workCompleted, 8000),
    recommendations: text(row.recommendations, 4000),
  };
}
