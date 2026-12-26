export {
  assertReadOnlyAdapter,
  createDriveSweepAdapter,
  createGmailSweepAdapter,
  createSampleSweepAdapter,
  GooglePhotosUnattendedError,
  readSweepAdapter,
  rejectUnattendedGooglePhotosSweep,
} from "@/lib/platform/sweep/adapters";
export { classifySweepItems, countSweepItems } from "@/lib/platform/sweep/classify";
export { applyDedupe, classifyDedupe } from "@/lib/platform/sweep/dedupe";
export {
  assertNonDestructiveDestinationAdapter,
  createDryRunDestinationAdapter,
  resolveNonOverwriteFilename,
} from "@/lib/platform/sweep/destinations";
export { runSweepExecute, sweepExecuteErrorBody, sweepExecuteLedgerSnapshot } from "@/lib/platform/sweep/execute-handle";
export {
  executeSweepBatch,
  executeSweepCopy,
  isolationBlockReason,
  resetSweepExecutionState,
  sweepExecutionLedger,
} from "@/lib/platform/sweep/executor";
export { lastSweepSnapshot, resetSweepSnapshot, runSweepScan, sweepBootstrap, sweepErrorBody } from "@/lib/platform/sweep/handle";
export { containsRawIdentifier, isSensitiveDocument, redactSensitiveText } from "@/lib/platform/sweep/redact";
export { businessKeyFor, routeSweepDocument, sourceKeyFor } from "@/lib/platform/sweep/router";
export { sampleSweepBytesFor, sampleSweepItems } from "@/lib/platform/sweep/sample";
export {
  boxPersonalFolders,
  companyFolders,
  googlePhotosUnattendedCode,
  googlePhotosUnattendedMessage,
  sweepBanner,
  sweepDestinations,
  sweepDryRunBanner,
} from "@/lib/platform/sweep/types";
export type {
  SweepClassifiedItem,
  SweepDestination,
  SweepExecutionRecord,
  SweepSnapshot,
  SweepSourceItem,
} from "@/lib/platform/sweep/types";
