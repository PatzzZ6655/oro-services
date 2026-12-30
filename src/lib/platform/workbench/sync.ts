import type { Business } from "@/lib/jobs-app/types";
import { parseWorkbenchBusiness, buildWorkbenchSnapshot } from "@/lib/platform/workbench/aggregator";
import { createCalendarAdapter, type CalendarReadClient } from "@/lib/platform/workbench/connectors/calendar-adapter";
import { createGmailAdapter, type GmailReadClient } from "@/lib/platform/workbench/connectors/gmail-adapter";
import { readPlatformWorkbench } from "@/lib/platform/workbench/connectors/platform-reader";
import {
  chipLabel,
  defaultCursor,
  type ConnectorFetchResult,
  type ConnectorHealthStatus,
  type EvidenceConnectorAdapter,
  type SourceHealthChip,
  type WorkbenchSyncCounts,
} from "@/lib/platform/workbench/connectors/types";
import {
  commitWorkbenchCursor,
  listWorkbenchCursors,
  preserveWorkbenchCursor,
  readSeenIds,
  readWorkbenchCursor,
} from "@/lib/platform/workbench/cursor-store";
import { reconcileWorkbenchEvidence } from "@/lib/platform/workbench/reconcile";
import {
  sampleWorkbenchCalendar,
  sampleWorkbenchEvidence,
  sampleWorkbenchSeedReviews,
} from "@/lib/platform/workbench/sample";
import type {
  JobCoreRecord,
  WorkbenchActivityEvent,
  WorkbenchBusinessFilter,
  WorkbenchCalendarEvent,
  WorkbenchEvidenceEvent,
  WorkbenchSnapshot,
  WorkbenchSource,
  WorkbenchSyncCursor,
} from "@/lib/platform/workbench/types";
import type { Query } from "@/lib/jobs/queries";

const businesses: Business[] = ["emoro", "emporo"];
const defaultWindowMs = 7 * 24 * 60 * 60 * 1000;

export type WorkbenchSyncResult = {
  ok: true;
  dryRun: true;
  liveSend: false;
  writesDatabase: false;
  writesExternal: false;
  dataStale: boolean;
  sourceMode: ConnectorHealthStatus;
  counts: WorkbenchSyncCounts;
  cursors: WorkbenchSyncCursor[];
  sources: SourceHealthChip[];
  snapshot: WorkbenchSnapshot;
};

type LastSyncState = {
  jobs: JobCoreRecord[];
  evidence: WorkbenchEvidenceEvent[];
  calendarEvents: WorkbenchCalendarEvent[];
  activity: Omit<WorkbenchActivityEvent, "occurredLabel">[];
  sourceMode: WorkbenchSnapshot["sourceMode"];
  sources: SourceHealthChip[];
};

let lastSync: LastSyncState | null = null;

export function resetWorkbenchSyncState(): void {
  lastSync = null;
}

export function lastWorkbenchSyncState(): LastSyncState | null {
  return lastSync;
}

function windowFor(now: string, prior?: WorkbenchSyncCursor): { windowStart: string; windowEnd: string } {
  const end = now;
  const startMs = Date.parse(now) - defaultWindowMs;
  const windowStart = prior?.windowStart || new Date(startMs).toISOString();
  return { windowStart, windowEnd: end };
}

async function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out.`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function healthFromResult(result: ConnectorFetchResult): ConnectorHealthStatus {
  if (!result.ok) return result.status === "unconfigured" ? "unconfigured" : "error";
  return result.dataStale ? "stale" : "live";
}

function cursorStatus(result: ConnectorFetchResult): WorkbenchSyncCursor["status"] {
  if (!result.ok) return result.status === "unconfigured" ? "stale" : "error";
  return "healthy";
}

function chip(source: WorkbenchSource, status: ConnectorHealthStatus, lastError: string): SourceHealthChip {
  return {
    source,
    status,
    label: chipLabel(source),
    dataStale: status === "stale" || status === "error" || status === "unconfigured",
    lastError,
  };
}

function mergeEvidence(
  prior: readonly WorkbenchEvidenceEvent[],
  incoming: readonly WorkbenchEvidenceEvent[],
  source: WorkbenchSource,
  business: Business,
): WorkbenchEvidenceEvent[] {
  const kept = prior.filter((event) => !(event.source === source && event.business === business && incoming.some(n=>n.externalId===event.externalId)));
  const seen = new Set<string>();
  const next: WorkbenchEvidenceEvent[] = [];
  for (const event of [...kept, ...incoming]) {
    const key = `${event.source}:${event.business}:${event.externalId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(event);
  }
  return next;
}

async function fetchAdapter(
  adapter: EvidenceConnectorAdapter,
  business: Business,
  now: string,
  timeoutMs: number,
): Promise<{ result: ConnectorFetchResult; cursor: WorkbenchSyncCursor }> {
  const prior = readWorkbenchCursor(adapter.source, business) ?? defaultCursor(adapter.source, business, now, windowFor(now).windowStart);
  const window = windowFor(now, prior);
  if(adapter.source==="calendar")window.windowEnd=new Date(Date.parse(now)+45*86400000).toISOString();
  try {
    const result = await withTimeout(adapter.fetchWindow({
      windowStart: window.windowStart,
      windowEnd: window.windowEnd,
      cursorToken: prior.cursorToken,
      seenIds: readSeenIds(adapter.source, business),
      now,
    }), timeoutMs, `${adapter.source} ${business}`);
    if (result.ok) {
      const cursor: WorkbenchSyncCursor = {
        source: adapter.source,
        business,
        windowStart: result.windowStart,
        windowEnd: result.windowEnd,
        cursorToken: result.nextCursorToken,
        lastSuccessAt: now,
        lastError: result.error,
        status: "healthy",
      };
      return { result, cursor };
    }
    return {
      result,
      cursor: {
        ...prior,
        lastError: result.error || `${adapter.source} read failed.`,
        status: cursorStatus(result),
      },
    };
  } catch (caught) {
    const error = caught instanceof Error ? caught.message : `${adapter.source} read failed.`;
    return {
      result: {
        ok: false,
        source: adapter.source,
        business,
        status: "error",
        evidence: [],
        calendarEvents: [],
        seenIds: readSeenIds(adapter.source, business),
        nextCursorToken: prior.cursorToken,
        windowStart: prior.windowStart,
        windowEnd: prior.windowEnd,
        error,
        dataStale: true,
        historyExpired: false,
        usedHistory: false,
        writesExternal: false,
      },
      cursor: {
        ...prior,
        lastError: error,
        status: "error",
      },
    };
  }
}

export async function runWorkbenchSync(input: {
  business?: WorkbenchBusinessFilter | string | null;
  now?: string;
  timeoutMs?: number;
  query?: Query | null;
  gmailClient?: GmailReadClient;
  calendarClient?: CalendarReadClient;
  gmailAdapter?: EvidenceConnectorAdapter;
  calendarAdapter?: EvidenceConnectorAdapter;
} = {}): Promise<WorkbenchSyncResult> {
  const now = input.now ?? new Date().toISOString();
  const timeoutMs = input.timeoutMs ?? 12_000;
  const business = parseWorkbenchBusiness(input.business);
  const platform = await readPlatformWorkbench({ query: input.query });
  const platformCursorBase = defaultCursor("platform", "emoro", now, windowFor(now).windowStart);

  const previewFallback = platform.mode !== "live";
  let evidence: WorkbenchEvidenceEvent[] = lastSync?.evidence ?? (previewFallback ? sampleWorkbenchEvidence() : []);
  let calendarEvents: WorkbenchCalendarEvent[] = lastSync?.calendarEvents ?? (previewFallback ? sampleWorkbenchCalendar() : []);
  const chips: SourceHealthChip[] = [];

  const pendingCommits: Array<{ cursor: WorkbenchSyncCursor; seenIds?: string[] }> = [];
  const pendingPreserve: Array<{ prior: WorkbenchSyncCursor; error: string; status: WorkbenchSyncCursor["status"] }> = [];
  for (const company of businesses) {
    const prior = readWorkbenchCursor("platform", company) ?? { ...platformCursorBase, business: company };
    if (platform.mode === "live") {
      pendingCommits.push({
        cursor: {
          source: "platform",
          business: company,
          windowStart: windowFor(now, prior).windowStart,
          windowEnd: now,
          cursorToken: "",
          lastSuccessAt: now,
          lastError: platform.error,
          status: "healthy",
        },
      });
    } else {
      pendingPreserve.push({
        prior,
        error: platform.error || "Platform source is not live.",
        status: platform.mode === "sample" ? "stale" : "error",
      });
    }
  }
  chips.push(chip("platform", platform.mode === "live" ? "live" : platform.mode, platform.error));

  const gmailAdapters = input.gmailAdapter
    ? [input.gmailAdapter]
    : businesses.map((company) => createGmailAdapter({ business: company, client: input.gmailClient }));
  const calendarAdapters = input.calendarAdapter
    ? [input.calendarAdapter]
    : businesses.map((company) => createCalendarAdapter({
      business: company,
      client: input.calendarClient,
      knownVisits: platform.knownCalendar,
    }));

  let gmailFailed = false;
  let calendarFailed = false;
  let gmailError = "";
  let calendarError = "";
  let gmailStatus: ConnectorHealthStatus = "live";
  let calendarStatus: ConnectorHealthStatus = "live";

  for (const adapter of gmailAdapters) {
    const targets = adapter.business === "all" ? businesses : [adapter.business];
    for (const company of targets) {
      const prior = readWorkbenchCursor("gmail", company) ?? defaultCursor("gmail", company, now, windowFor(now).windowStart);
      const fetched = await fetchAdapter(
        adapter.business === "all" ? { ...adapter, business: company, fetchWindow: (window) => adapter.fetchWindow(window) } : adapter,
        company,
        now,
        timeoutMs,
      );
      if (fetched.result.ok) {
        evidence = mergeEvidence(evidence, fetched.result.evidence.filter((event) => event.business === company), "gmail", company);
        pendingCommits.push({ cursor: fetched.cursor, seenIds: fetched.result.seenIds });
      } else {
        gmailFailed = true;
        gmailError = fetched.result.error;
        gmailStatus = healthFromResult(fetched.result);
        pendingPreserve.push({ prior, error: fetched.cursor.lastError, status: fetched.cursor.status });
      }
    }
  }

  for (const adapter of calendarAdapters) {
    const targets = adapter.business === "all" ? businesses : [adapter.business];
    for (const company of targets) {
      const prior = readWorkbenchCursor("calendar", company) ?? defaultCursor("calendar", company, now, windowFor(now).windowStart);
      const fetched = await fetchAdapter(adapter, company, now, timeoutMs);
      if (fetched.result.ok) {
        evidence = mergeEvidence(evidence, fetched.result.evidence.filter((event) => event.business === company), "calendar", company);
        const confirmed=fetched.result.calendarEvents.filter(event=>event.business===company);
        const explicitCancelled=new Set(fetched.result.evidence.filter(e=>e.business===company&&e.calendarStatus==="cancelled").map(e=>e.calendarEventId));
        const kept=calendarEvents.filter(event=>event.business!==company||(!explicitCancelled.has(event.eventId)&&!confirmed.some(v=>v.eventId===event.eventId)));
        calendarEvents=[...kept,...confirmed];
        pendingCommits.push({ cursor: fetched.cursor, seenIds: fetched.result.seenIds });
      } else {
        calendarFailed = true;
        calendarError = fetched.result.error;
        calendarStatus = healthFromResult(fetched.result);
        pendingPreserve.push({ prior, error: fetched.cursor.lastError, status: fetched.cursor.status });
      }
    }
  }

  chips.push(chip("gmail", gmailFailed ? gmailStatus : "live", gmailError));
  chips.push(chip("calendar", calendarFailed ? calendarStatus : "live", calendarError));

  let reconciled: ReturnType<typeof reconcileWorkbenchEvidence>;
  try {
    reconciled = reconcileWorkbenchEvidence({
      jobs: platform.jobs,
      evidence,
      calendarEvents,
      cursors: [
        ...pendingCommits.map((item) => item.cursor),
        ...pendingPreserve.map((item) => ({ ...item.prior, lastError: item.error, status: item.status })),
      ],
      now,
    });
  } catch (caught) {
    const error = caught instanceof Error ? caught.message : "Reconciliation failed.";
    for (const item of pendingCommits) {
      const prior = readWorkbenchCursor(item.cursor.source, item.cursor.business)
        ?? defaultCursor(item.cursor.source, item.cursor.business, now, item.cursor.windowStart);
      preserveWorkbenchCursor(prior, error, "error");
    }
    for (const item of pendingPreserve) preserveWorkbenchCursor(item.prior, item.error || error, item.status);
    throw caught;
  }

  for (const item of pendingPreserve) preserveWorkbenchCursor(item.prior, item.error, item.status);
  for (const item of pendingCommits) commitWorkbenchCursor(item.cursor, item.seenIds);

  const cursors = listWorkbenchCursors();
  const counts: WorkbenchSyncCounts = {
    matched: reconciled.matches.filter((match) => match.matchStatus === "matched").length,
    ambiguous: reconciled.matches.filter((match) => match.matchStatus === "ambiguous_manual").length,
    unmatched: reconciled.matches.filter((match) => match.matchStatus === "unmatched").length,
    conflict: reconciled.reviewItems.filter((item) => item.kind === "booking_conflict" || item.kind === "ambiguous_match").length,
  };

  const dataStale = reconciled.sync.dataStale || gmailFailed || calendarFailed || platform.dataStale || platform.mode !== "live";
  const snapshot = buildWorkbenchSnapshot({
    jobs: platform.jobs,
    evidence,
    calendarEvents,
    cursors,
    activity: platform.activity,
    seedReviews: previewFallback ? sampleWorkbenchSeedReviews(now) : [],
    business,
    now,
  });
  snapshot.dataStale = dataStale;
  if (dataStale) {
    snapshot.staleBanner = snapshot.staleBanner || "Stale Data";
    snapshot.staleBannerZh = snapshot.staleBannerZh || "数据过期";
    snapshot.sync = { ...snapshot.sync, dataStale: true, banner: snapshot.staleBanner, bannerZh: snapshot.staleBannerZh };
  }
  snapshot.sourceMode = platform.mode === "live" && !gmailFailed && !calendarFailed ? "live" : platform.mode === "sample" ? "sample" : "stale";
  snapshot.sources = chips;

  lastSync = {
    jobs: platform.jobs,
    evidence,
    calendarEvents,
    activity: platform.activity,
    sourceMode: snapshot.sourceMode,
    sources: chips,
  };

  return {
    ok: true,
    dryRun: true,
    liveSend: false,
    writesDatabase: false,
    writesExternal: false,
    dataStale,
    sourceMode: snapshot.sourceMode,
    counts,
    cursors,
    sources: chips,
    snapshot,
  };
}

export { reconcileWorkbenchEvidence as reconcileEvidence };
