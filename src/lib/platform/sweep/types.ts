export const sweepSourceTypes = ["gmail_attachment", "google_drive_file"] as const;
export type SweepSourceType = (typeof sweepSourceTypes)[number];

export const sweepDestinations = [
  "box_personal",
  "dropbox_emoro",
  "dropbox_emporo",
  "onedrive_study",
  "platform_job",
  "manual_review",
] as const;
export type SweepDestination = (typeof sweepDestinations)[number];

export const sweepConfidences = ["high", "medium", "low"] as const;
export type SweepConfidence = (typeof sweepConfidences)[number];

export const sweepDedupeStatuses = ["new", "exact_duplicate", "candidate_new_version"] as const;
export type SweepDedupeStatus = (typeof sweepDedupeStatuses)[number];

export const sweepItemStatuses = ["suggested", "approved", "skipped", "duplicate"] as const;
export type SweepItemStatus = (typeof sweepItemStatuses)[number];

export const sweepAdapterStatuses = ["live", "sample", "unconfigured", "error"] as const;
export type SweepAdapterStatus = (typeof sweepAdapterStatuses)[number];

export const boxPersonalFolders = [
  "01_Identity_Visa_Citizenship",
  "02_Health_Insurance",
  "03_Tax_Super_SMSF",
  "04_Education_Career",
  "05_Investment_Finance",
  "06_Life_Travel_Warranty",
] as const;
export type BoxPersonalFolder = (typeof boxPersonalFolders)[number];

export const companyFolders = [
  "01_Company_Registration",
  "02_Trademarks_IP",
  "03_Licences_Certificates",
  "04_Insurance",
  "05_Banking_Tax_Super",
  "06_Contracts_Templates",
  "07_Projects_Drawings",
  "07_Trade_References",
] as const;
export type CompanyFolder = (typeof companyFolders)[number];

export type SweepSourceItem = {
  sourceType: SweepSourceType;
  sourceAccount: string;
  externalId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  contentSha256: string;
  subject?: string;
  snippet?: string;
  folderPath?: string;
  from?: string;
  textHint?: string;
};

export type SweepRouteInput = {
  filename: string;
  mimeType?: string;
  sourceAccount?: string;
  subject?: string;
  snippet?: string;
  folderPath?: string;
  from?: string;
  textHint?: string;
};

export type SweepRouteResult = {
  suggestedDestination: SweepDestination;
  suggestedFolderPath: string;
  confidence: SweepConfidence;
  sensitiveRequiresManual: boolean;
  evidenceSummary: string;
  scope: "personal" | "emoro" | "emporo" | "study" | "job" | "unknown";
  docType: string;
  businessRef: string;
  recommendDelete: false;
};

export type SweepRegisterRow = {
  sourceKey: string;
  contentSha256: string;
  businessKey: string;
};

export type SweepClassifiedItem = {
  sourceKey: string;
  sourceType: SweepSourceType;
  sourceAccount: string;
  externalId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  contentSha256: string;
  businessKey: string;
  dedupeStatus: SweepDedupeStatus;
  suggestedDestination: SweepDestination;
  suggestedFolderPath: string;
  confidence: SweepConfidence;
  sensitiveRequiresManual: boolean;
  evidenceSummary: string;
  status: SweepItemStatus;
  sourceProvenance: string;
};

export type SweepCounts = {
  total: number;
  suggested: number;
  exactDuplicate: number;
  candidateNewVersion: number;
  sensitive: number;
  manualReview: number;
  boxPersonal: number;
  dropboxEmoro: number;
  dropboxEmporo: number;
  onedriveStudy: number;
  platformJob: number;
};

export type SweepSourceHealth = {
  source: "gmail_work" | "gmail_personal" | "google_drive";
  status: SweepAdapterStatus;
  label: string;
  itemCount: number;
  error: string;
};

export type SweepSnapshot = {
  ok: true;
  readOnly: true;
  writesExternal: false;
  writesDatabase: false;
  movesFiles: false;
  uploadsFiles: false;
  deletesFiles: false;
  overwritesFiles: false;
  banner: "Read-Only Sweep (Suggestions Only — Zero Moves / Uploads)";
  sourceMode: "sample" | "live" | "mixed" | "unavailable";
  scannedAt: string;
  sources: SweepSourceHealth[];
  counts: SweepCounts;
  items: SweepClassifiedItem[];
};

export const sweepExecutionModes = ["dry_run", "live"] as const;
export type SweepExecutionMode = (typeof sweepExecutionModes)[number];

export const sweepExecutionStatuses = ["approved", "copied", "verified", "registered", "failed", "blocked"] as const;
export type SweepExecutionStatus = (typeof sweepExecutionStatuses)[number];

export const sweepExecutionDestinations = [
  "box_personal",
  "dropbox_emoro",
  "dropbox_emporo",
  "onedrive_study",
  "platform_job",
] as const;
export type SweepExecutionDestination = (typeof sweepExecutionDestinations)[number];

export type SweepExecutionRecord = {
  id: string;
  sweepItemId: string;
  idempotencyKey: string;
  mode: SweepExecutionMode;
  approvedBy: string;
  approvedAt: string;
  explicitSensitiveApproval: boolean;
  destination: SweepExecutionDestination;
  destinationFolderPath: string;
  resolvedFilename: string;
  sourceSha256: string;
  copiedSha256: string;
  verifiedMatch: boolean;
  status: SweepExecutionStatus;
  blockReason: string;
  errorMessage: string;
  createdAt: string;
};

export const sweepBanner = "Read-Only Sweep (Suggestions Only — Zero Moves / Uploads)" as const;

export const sweepDryRunBanner = "Dry-Run Copy → Verify → Register (Zero Live Writes / Deletes / Moves / Overwrites)" as const;

export const googlePhotosUnattendedCode = "google_photos_unattended" as const;

export const googlePhotosUnattendedMessage =
  "Unattended Google Photos sweep is not allowed. Use the official Google Photos Picker or ORO mobile upload.";
