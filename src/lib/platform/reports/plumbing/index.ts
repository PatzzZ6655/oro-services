export { emptyPlumbingReportDraft, lockedDraftReportNumber, parsePlumbingReportDraft } from "@/lib/platform/reports/plumbing/draft";
export { draftReportNumber, plumbingReportEntity } from "@/lib/platform/reports/plumbing/entities";
export {
  containsNumberedListMarker,
  formatFindingBlock,
  formatReportItems,
  reportAgencyCompanyName,
  splitFindingItems,
} from "@/lib/platform/reports/plumbing/format";
export {
  DUAL_PDF_BUNDLE_CHANNEL,
  DUAL_PDF_BUNDLE_MAX_BYTES,
  bundleSizeGuard,
  inspectBundleAttachment,
  parseDualPdfInvoiceCompanion,
  planDualPdfEmailBundle,
} from "@/lib/platform/reports/plumbing/bundle";
export {
  handlePlumbingPolishPost,
  handlePlumbingReportBundlePost,
  handlePlumbingReportPdfPost,
  handlePlumbingReportPost,
  plumbingReportBootstrap,
} from "@/lib/platform/reports/plumbing/handle";
export {
  FORMAL_REPORT_PDF_REQUIRED,
  isPdfBytes,
  melbourneInspectionDateLabel,
  plumbingReportPdfFilename,
  renderPlumbingReportPdf,
  sanitizePdfFilename,
  sha256PdfBytes,
  taxInvoicePdfFilename,
} from "@/lib/platform/reports/plumbing/pdf";
export {
  defaultModuleSections,
  defaultSelectedModules,
  isPlumbingReportModuleId,
  plumbingReportModule,
  plumbingReportModuleIds,
  plumbingReportModules,
  SPECIALIST_REFERRAL_WORDING,
  STANDARD_INSPECTION_LIMITATIONS,
} from "@/lib/platform/reports/plumbing/modules";
export { buildDualPdfReadyPayload, buildPrintablePlumbingReport, lockedPlumbingReportFields } from "@/lib/platform/reports/plumbing/payload";
export {
  applyPlumbingPolishGuard,
  lockedReportFieldsUnchanged,
  lockSpecialistFiguresInText,
  parsePlumbingPolishModelText,
  parsePlumbingPolishRequest,
  plumbingPolishApiKey,
  polishPlumbingNarratives,
  readPlumbingPolishNarratives,
} from "@/lib/platform/reports/plumbing/polish";
export { HANDYMAN_NO_FORMAL_REPORT_NOTICE, resolveReportMode } from "@/lib/platform/reports/plumbing/policy";
export { plumbingReportSnapshotHash, printableSnapshotHash } from "@/lib/platform/reports/plumbing/snapshot";
export type {
  DualPdfReadyPayload,
  PlumbingPolishNarratives,
  PlumbingReportDraft,
  PlumbingReportLockedFields,
  PlumbingReportModuleDef,
  PlumbingReportModuleId,
  PlumbingReportPhotoSlot,
  PlumbingReportPrintable,
} from "@/lib/platform/reports/plumbing/types";
export {
  DEFAULT_ORG_ID,
  PLUMBING_POLISH_FIELDS,
  SPECIALIST_LEAK_RANGE_LABEL,
} from "@/lib/platform/reports/plumbing/types";
