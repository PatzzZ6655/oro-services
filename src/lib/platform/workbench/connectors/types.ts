import type { Business } from "@/lib/jobs-app/types";
import type {
  JobCoreRecord,
  WorkbenchActivityEvent,
  WorkbenchCalendarEvent,
  WorkbenchEvidenceEvent,
  WorkbenchSource,
  WorkbenchSyncCursor,
} from "@/lib/platform/workbench/types";

/** Phase 2-1 evidence rows are the connector output. */
export type WorkbenchEvidenceInput = WorkbenchEvidenceEvent;

export const connectorHealthStatuses = ["live", "sample", "stale", "unconfigured", "error"] as const;
export type ConnectorHealthStatus = (typeof connectorHealthStatuses)[number];

export type ConnectorWindow = {
  windowStart: string;
  windowEnd: string;
  cursorToken: string;
  seenIds?: readonly string[];
  now?: string;
};

export type ConnectorFetchResult = {
  ok: boolean;
  source: WorkbenchSource;
  business: Business | "all";
  status: ConnectorHealthStatus;
  evidence: WorkbenchEvidenceInput[];
  calendarEvents: WorkbenchCalendarEvent[];
  seenIds: string[];
  nextCursorToken: string;
  windowStart: string;
  windowEnd: string;
  error: string;
  dataStale: boolean;
  historyExpired: boolean;
  usedHistory: boolean;
  writesExternal: false;
};

export type EvidenceConnectorAdapter = {
  source: WorkbenchSource;
  business: Business | "all";
  fetchWindow(input: ConnectorWindow): Promise<ConnectorFetchResult>;
};

export type SourceHealthChip = {
  source: WorkbenchSource;
  status: ConnectorHealthStatus;
  label: string;
  dataStale: boolean;
  lastError: string;
};

export type KnownCalendarVisit = {
  eventId: string;
  business: Business;
  jobId?: string;
  start?: string;
  address?: string;
};

export type CalendarDiffKind = "added" | "rescheduled" | "cancelled";

export type CalendarDiff = {
  added: WorkbenchCalendarEvent[];
  rescheduled: Array<WorkbenchCalendarEvent & { previousStart: string }>;
  cancelled: KnownCalendarVisit[];
  unverified?:KnownCalendarVisit[];
};

export type PlatformReadResult = {
  mode: ConnectorHealthStatus;
  jobs: JobCoreRecord[];
  activity: Omit<WorkbenchActivityEvent, "occurredLabel">[];
  knownCalendar: KnownCalendarVisit[];
  workbenchTablesReady: boolean;
  error: string;
  dataStale: boolean;
  writesDatabase: false;
};

export type WorkbenchSyncCounts = {
  matched: number;
  ambiguous: number;
  unmatched: number;
  conflict: number;
};

export function emptyConnectorResult(
  source: WorkbenchSource,
  business: Business | "all",
  window: Pick<ConnectorWindow, "windowStart" | "windowEnd">,
  patch: Partial<ConnectorFetchResult> = {},
): ConnectorFetchResult {
  return {
    ok: false,
    source,
    business,
    status: "error",
    evidence: [],
    calendarEvents: [],
    seenIds: [],
    nextCursorToken: "",
    windowStart: window.windowStart,
    windowEnd: window.windowEnd,
    error: "",
    dataStale: true,
    historyExpired: false,
    usedHistory: false,
    writesExternal: false,
    ...patch,
  };
}

export function cursorKey(source: WorkbenchSource, business: Business): string {
  return `${source}:${business}`;
}

export function defaultCursor(source: WorkbenchSource, business: Business, _now: string, windowStart: string): WorkbenchSyncCursor {
  return {
    source,
    business,
    windowStart,
    windowEnd: "",
    cursorToken: "",
    lastSuccessAt: "",
    lastError: "",
    status: "stale",
  };
}

export function chipLabel(source: WorkbenchSource): string {
  if (source === "gmail") return "Gmail";
  if (source === "calendar") return "Calendar";
  return "Platform";
}
