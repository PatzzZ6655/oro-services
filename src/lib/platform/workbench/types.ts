import type { Business } from "@/lib/jobs-app/types";
import type { MainStatus } from "@/lib/job-status/map";

export const DEFAULT_ORG_ID = "oro";

export const workbenchSources = ["gmail", "calendar", "platform"] as const;
export type WorkbenchSource = (typeof workbenchSources)[number];

export const workbenchCursorStatuses = ["healthy", "stale", "error"] as const;
export type WorkbenchCursorStatus = (typeof workbenchCursorStatuses)[number];

export const workbenchMatchStatuses = ["matched", "ambiguous_manual", "unmatched"] as const;
export type WorkbenchMatchStatus = (typeof workbenchMatchStatuses)[number];

export const workbenchReviewKinds = [
  "email_draft",
  "sms_draft",
  "reschedule_request",
  "booking_conflict",
  "ambiguous_match",
  "outbox_pending",
  "financial_change",
] as const;
export type WorkbenchReviewKind = (typeof workbenchReviewKinds)[number];

export const workbenchReviewPriorities = ["urgent", "normal"] as const;
export type WorkbenchReviewPriority = (typeof workbenchReviewPriorities)[number];

export const workbenchReviewStatuses = ["pending", "approved", "executed", "failed", "dismissed"] as const;
export type WorkbenchReviewStatus = (typeof workbenchReviewStatuses)[number];

export const workbenchTabs = ["tracker", "review", "activity"] as const;
export type WorkbenchTab = (typeof workbenchTabs)[number];

export type WorkbenchBusinessFilter = "all" | Business;

export type JobCoreRecord = {
  operationalWorkflow?:import("@/lib/platform/workflow/display").OperationalDisplay;
  jobId: string;
  business: Business;
  status: string;
  address: string;
  title?:string;
  tenantName: string;
  tenantPhone: string;
  tenantEmail?: string;
  priority?: string;
  workOrderNumber?: string;
  emailThreadId?: string;
  scheduled?: string;
  createdAt?: string;
  updatedAt?: string;
  introStatus?: string;
  quoteState?: string;
  invoiceState?: string;
  vacant?: boolean;
  bookingConfirmed?: boolean;
  calendarEventId?: string;
  /** Staff-confirmed platform status. Always wins over email or AI inference. */
  manualStatusConfirmed?: boolean;
};

export type TrackerJobCard = {
  jobId: string;
  business: Business;
  companyLabel: string;
  companyTone: "ochre" | "blue";
  status: string;
  statusLabel: string;
  statusMain: MainStatus | "";
  statusTone: string;
  nextStep: string;
  addressDisplay: string;
  mapsHref: string;
  tenantFirstName: string;
  tenantPhone: string;
  smsHref: string;
  hideTenant: boolean;
  urgent: boolean;
  bookingBadge: "verified" | "unverified" | "none";
  bookingBadgeLabel: string;
  lastUpdatedAt: string;
  lastUpdatedLabel: string;
  invoiceHref: string;
  reportHref: string;
  jobHref: string;
  workOrderNumber?:string;
  scheduledAt?:string;
  emailDeadlineHint?:string;
  emailDeadlineEvidence?:string;
};

export type WorkbenchEvidenceEvent = {
  source: WorkbenchSource;
  externalId: string;
  threadId: string;
  business: Business;
  workOrderNumber?: string;
  address?: string;
  contactName?: string;
  contactPhone?: string;
  summary: string;
  body?: string;
  occurredAt: string;
  claimsBooked?: boolean;
  inferredStatus?: string;
  direction?:"inbound"|"outbound";
  boundJobId?:string;
  calendarEventId?:string;
  calendarStatus?:"confirmed"|"tentative"|"cancelled"|"unverified";
  deadlineHint?:string;
};

export type WorkbenchCalendarEvent = {
  eventId: string;
  business: Business;
  jobId?: string;
  address?: string;
  start: string;
  summary: string;
  verification?:"confirmed"|"tentative"|"unverified";
};

export type WorkbenchSyncCursor = {
  source: WorkbenchSource;
  business: Business;
  windowStart: string;
  windowEnd: string;
  cursorToken: string;
  lastSuccessAt: string;
  lastError: string;
  status: WorkbenchCursorStatus;
};

/** Only a staff-confirmed, per-message workbench choice. Not an official job update. */
export type WorkbenchMatchChoice = {
  source:"gmail";business:Business;externalId:string;sourceHash:string;candidateHash:string;
  jobId:string|null;version:number;confirmedAt:string;reopenedAt?:string;
};

export type EvidenceMatchResult = {
  source: WorkbenchSource;
  externalId: string;
  threadId: string;
  business: Business;
  matchedJobId: string | null;
  matchStatus: WorkbenchMatchStatus;
  candidateJobIds: string[];
  summary: string;
  occurredAt: string;
  payloadHash: string;
  claimsBooked: boolean;
  inferredStatus: string;
  choiceState?:"selected"|"none"|"changed";
  choiceVersion?:number;
};

export type WorkbenchMatchOption = {
  jobId:string;
  business:Business;
  workOrderNumber:string;
  address:string;
  title:string;
  createdLabel:string;
  active:boolean;
  status:string;
  jobHref:string;
  reasons:string[];
};

export type WorkbenchReviewItem = {
  id: string;
  jobId: string | null;
  business: Business;
  kind: WorkbenchReviewKind;
  priority: WorkbenchReviewPriority;
  draftVersion: number;
  evidenceSnapshotHash: string;
  idempotencyKey: string;
  status: WorkbenchReviewStatus;
  title: string;
  summary: string;
  evidenceSource: string;
  conflictWarnings: string[];
  matchOptions?:WorkbenchMatchOption[];
  matchChoiceReady?:boolean;
  dryRun: true;
  payload: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type WorkbenchActivityEvent = {
  id: string;
  kind: "job" | "quote" | "invoice" | "booking" | "report" | "outbox" | "evidence";
  sourceTable: string;
  jobId: string | null;
  business: Business;
  summary: string;
  occurredAt: string;
  occurredLabel: string;
};

export type WorkbenchSyncHealth = {
  dataStale: boolean;
  banner: string;
  bannerZh: string;
  cursors: WorkbenchSyncCursor[];
};

export type WorkbenchTrackerGroup = {
  business: Business;
  companyLabel: string;
  companyTone: "ochre" | "blue";
  statusMain: MainStatus | "";
  statusLabel: string;
  jobs: TrackerJobCard[];
};

export type WorkbenchSourceChip = {
  source: WorkbenchSource;
  status: "live" | "sample" | "stale" | "unconfigured" | "error";
  label: string;
  dataStale: boolean;
  lastError: string;
};

export type WorkbenchSnapshot = {
  ok: true;
  dryRun: true;
  liveSend: false;
  writesDatabase: false;
  generatedAt: string;
  durable?:boolean;
  revision?:number;
  unrouted?:number;
  unroutedEvidence?:{id:string;threadId:string;subject:string;occurredAt:string}[];
  generatedLabel: string;
  business: WorkbenchBusinessFilter;
  dataStale: boolean;
  staleBanner: string;
  staleBannerZh: string;
  sourceMode: "live" | "sample" | "stale";
  sources: WorkbenchSourceChip[];
  sync: WorkbenchSyncHealth;
  tracker: {
    groups: WorkbenchTrackerGroup[];
    jobs: TrackerJobCard[];
    empty: boolean;
  };
  review: {
    items: WorkbenchReviewItem[];
    empty: boolean;
  };
  activity: {
    events: WorkbenchActivityEvent[];
    empty: boolean;
  };
};
