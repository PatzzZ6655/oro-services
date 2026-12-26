export { createCalendarAdapter, createGoogleCalendarClient, diffCalendarEvents, calendarCredentialsConfigured } from "@/lib/platform/workbench/connectors/calendar-adapter";
export { createGmailAdapter, createImapGmailClient, dedupeGmailMessages, extractWorkOrderNumber, normalizeGmailMessage } from "@/lib/platform/workbench/connectors/gmail-adapter";
export { assertReadOnlySql, readPlatformWorkbench } from "@/lib/platform/workbench/connectors/platform-reader";
export type {
  CalendarDiff,
  ConnectorFetchResult,
  ConnectorHealthStatus,
  ConnectorWindow,
  EvidenceConnectorAdapter,
  KnownCalendarVisit,
  PlatformReadResult,
  SourceHealthChip,
  WorkbenchEvidenceInput,
  WorkbenchSyncCounts,
} from "@/lib/platform/workbench/connectors/types";
