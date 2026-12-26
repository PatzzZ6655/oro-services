import type { Business } from "@/lib/jobs-app/types";
import type { InvoiceEditorEntity } from "@/lib/platform/invoices/editor/entities";

export const DEFAULT_ORG_ID = "oro";

export const plumbingReportTrades = ["plumbing", "handyman"] as const;
export type PlumbingReportTrade = (typeof plumbingReportTrades)[number];

export const plumbingReportModes = ["formal", "none"] as const;
export type PlumbingReportMode = (typeof plumbingReportModes)[number];

export const plumbingReportStatuses = ["draft", "finalized", "voided"] as const;
export type PlumbingReportStatus = (typeof plumbingReportStatuses)[number];

export const plumbingReportModuleIds = [
  "leak_investigation",
  "blocked_drain_cctv",
  "hot_water_service",
  "fixtures_tapware_toilet",
  "stormwater_roof_gutter",
  "specialist_partner_referral",
  "recommendations_compliance",
] as const;
export type PlumbingReportModuleId = (typeof plumbingReportModuleIds)[number];

export const PLUMBING_POLISH_FIELDS = ["findingsSummary", "workCompleted", "recommendations"] as const;
export type PlumbingPolishField = (typeof PLUMBING_POLISH_FIELDS)[number];

export const SPECIALIST_LEAK_RANGE_LABEL = "$550–$750 inc GST";

export type PlumbingReportFieldDef = {
  key: string;
  label: string;
  defaultValue: string;
  multiline: boolean;
};

export type PlumbingReportModuleDef = {
  id: PlumbingReportModuleId;
  title: string;
  summary: string;
  optional: boolean;
  defaultEnabledForPlumbing: boolean;
  fields: readonly PlumbingReportFieldDef[];
};

export type PlumbingReportPhotoSlot = {
  id: string;
  caption: string;
  evidenceNote: string;
  moduleId: PlumbingReportModuleId | "";
};

export type PlumbingReportDraft = {
  orgId: string;
  billingEntity: Business;
  jobId: string;
  reportNumber: string;
  trade: PlumbingReportTrade;
  explicitFormalOverride: boolean;
  reportMode: PlumbingReportMode;
  status: PlumbingReportStatus;
  propertySummary: string;
  agencyCompanyName: string;
  inspectionDate: string;
  selectedModules: PlumbingReportModuleId[];
  sections: Record<string, Record<string, string>>;
  photos: PlumbingReportPhotoSlot[];
  findingsSummary: string;
  workCompleted: string;
  recommendations: string;
};

export type PlumbingReportEntity = InvoiceEditorEntity & {
  licenceLabel: string;
  licenceNumber: string;
};

export type PlumbingReportLockedFields = {
  orgId: string;
  billingEntity: Business;
  legalName: string;
  tradingName: string;
  abn: string;
  licenceLabel: string;
  licenceNumber: string;
  reportNumber: string;
  jobId: string;
  inspectionDate: string;
  agencyCompanyName: string;
  trade: PlumbingReportTrade;
  reportMode: PlumbingReportMode;
  selectedModules: PlumbingReportModuleId[];
  specialistRangeLabel: string;
  specialistMinIncGstCents: number;
  specialistMaxIncGstCents: number;
};

export type PlumbingReportSectionView = {
  moduleId: PlumbingReportModuleId;
  title: string;
  fields: { key: string; label: string; value: string; formatted: string }[];
};

export type PlumbingReportPrintable = {
  title: string;
  entity: PlumbingReportEntity;
  reportNumber: string;
  jobId: string;
  inspectionDate: string;
  propertySummary: string;
  agencyCompanyName: string;
  trade: PlumbingReportTrade;
  reportMode: PlumbingReportMode;
  selectedModules: PlumbingReportModuleId[];
  findingsSummary: string;
  workCompleted: string;
  recommendations: string;
  sections: PlumbingReportSectionView[];
  photos: PlumbingReportPhotoSlot[];
  specialistReferral: {
    included: boolean;
    rangeLabel: string;
    wording: string;
  };
  limitations: string;
};

export type DualPdfReadyPayload = {
  draftOnly: true;
  livePdf: false;
  liveSend: false;
  writesDatabase: false;
  documentKind: "plumbing_report";
  attachmentRole: "plumbing_report_pdf";
  companionAttachmentRole: "tax_invoice_pdf";
  mergeLayouts: false;
  dualPdfReady: boolean;
  snapshotHash: string;
  report: PlumbingReportPrintable;
  locked: PlumbingReportLockedFields;
  handymanNotice: string;
};

export type PlumbingPolishNarratives = {
  findingsSummary: string;
  workCompleted: string;
  recommendations: string;
};
