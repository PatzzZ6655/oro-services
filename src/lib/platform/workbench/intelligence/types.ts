import type { Business } from "@/lib/jobs-app/types";
import type {
  JobCoreRecord,
  WorkbenchCalendarEvent,
  WorkbenchEvidenceEvent,
  WorkbenchReviewItem,
} from "@/lib/platform/workbench/types";

export const INTELLIGENCE_GENERATOR_VERSION = "workbench-intelligence-2.3.0";
export const confirmationNeededLabel = "待确认";

export const intelligenceConfidences = ["high", "medium", "low"] as const;
export type IntelligenceConfidence = (typeof intelligenceConfidences)[number];

export const intelligenceSourceModes = ["rules_only", "rules_plus_llm"] as const;
export type IntelligenceSourceMode = (typeof intelligenceSourceModes)[number];

export const intelligenceDraftKinds = ["email_draft", "sms_draft"] as const;
export type IntelligenceDraftKind = (typeof intelligenceDraftKinds)[number];

export type IntelligenceEvidenceRef = {
  id: string;
  source: "gmail" | "calendar" | "platform";
  externalId: string;
  occurredAt: string;
  summary: string;
  payloadHash: string;
};

export type IntelligenceDraft = {
  kind: IntelligenceDraftKind;
  to: string;
  subject: string;
  body: string;
  workItems: string[];
  sends: false;
  manualTap: boolean;
};

export type JobIntelligenceSummary = {
  jobId: string;
  business: Business;
  currentBlocker: string;
  suggestedNextStep: string;
  needsConfirmation: boolean;
  confidence: IntelligenceConfidence;
  evidenceIds: string[];
  evidenceSnapshotHash: string;
  generatedAt: string;
  generatorVersion: string;
  sourceMode: IntelligenceSourceMode;
  officialStatus: string;
  draft?: IntelligenceDraft;
};

export type RuleEvaluation = {
  jobId: string;
  business: Business;
  officialStatus: string;
  displayedStatus: string;
  currentBlocker: string;
  suggestedNextStep: string;
  needsConfirmation: boolean;
  confidence: IntelligenceConfidence;
  evidenceIds: string[];
  evidence: IntelligenceEvidenceRef[];
  evidenceSnapshotHash: string;
  urgent: boolean;
  bookingUnverified: boolean;
  overdue: boolean;
  chaseDue: boolean;
  quoteState: string;
  missingSteps: string[];
  closed: boolean;
  insufficientEvidence: boolean;
};

export type IntelligenceJobInput = {
  job: JobCoreRecord;
  evidence: readonly WorkbenchEvidenceEvent[];
  /** Server-only verified full-pool matches, not accepted from browser requests. */
  verifiedEvidenceIds?:readonly string[];
  calendarEvents: readonly WorkbenchCalendarEvent[];
  dataStale: boolean;
  now?: string;
  agencyName?: string;
  workItems?: readonly string[];
};

export type ApprovalPreconditionOk = { ok: true };
export type ApprovalPreconditionBlocked = { ok: false; reasons: string[] };
export type ApprovalPreconditionResult = ApprovalPreconditionOk | ApprovalPreconditionBlocked;

export type IntelligenceReviewCheck = {
  reviewItemId: string;
  idempotencyKey: string;
  result: ApprovalPreconditionResult;
  label: string;
};

export type WorkbenchIntelligenceResult = {
  ok: true;
  dryRun: true;
  liveSend: false;
  writesDatabase: false;
  writesExternal: false;
  generatedAt: string;
  dataStale: boolean;
  sourceMode: IntelligenceSourceMode;
  summaries: JobIntelligenceSummary[];
  reviewItems: WorkbenchReviewItem[];
  preconditions: IntelligenceReviewCheck[];
};
