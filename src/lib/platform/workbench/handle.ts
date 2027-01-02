import {loadWorkflowOverlay,applyWorkflowOverlay} from "@/lib/platform/workflow/surface-overlay";
import {visibleA12Snapshot} from "./workflow-overlay";
import {a12Enabled} from "@/lib/platform/workbench/a12/schema";
import {openA12Query} from "@/lib/platform/workbench/a12/runtime";
import {loadA12State,emptyA12State} from "@/lib/platform/workbench/a12/store";
import {a12Snapshot} from "@/lib/platform/workbench/a12/sync";
import { buildWorkbenchSnapshot, parseWorkbenchBusiness, sampleWorkbenchSnapshot } from "@/lib/platform/workbench/aggregator";
import { readPlatformWorkbench } from "@/lib/platform/workbench/connectors/platform-reader";
import type { SourceHealthChip } from "@/lib/platform/workbench/connectors/types";
import { listWorkbenchCursors } from "@/lib/platform/workbench/cursor-store";
import { lastWorkbenchSyncState } from "@/lib/platform/workbench/sync";
import type { WorkbenchSnapshot } from "@/lib/platform/workbench/types";

function sampleSources(error: string): SourceHealthChip[] {
  return [
    { source: "platform", status: "sample", label: "Platform", dataStale: false, lastError: error },
    { source: "gmail", status: "sample", label: "Gmail", dataStale: false, lastError: "" },
    { source: "calendar", status: "stale", label: "Calendar", dataStale: true, lastError: "Calendar window is older than 24 hours." },
  ];
}

export async function workbenchBootstrap(url: string,email?:string): Promise<WorkbenchSnapshot> {
  const parsed = new URL(url);
  const business = parseWorkbenchBusiness(parsed.searchParams.get("business"));
  if(a12Enabled()){
    let stage:"open_query"|"load_state"|"workflow_overlay"="open_query";
    try{
      const query=await openA12Query();
      stage="load_state";
      const state=await loadA12State(query);
      if(email===undefined)return a12Snapshot(state,business);
      stage="workflow_overlay";
      return await visibleA12Snapshot(state,query,email,business);
    }catch(e){
      // Only a fixed stage code is logged; never expose exceptions, PII, SQL or credentials.
      if(email!==undefined){console.warn("[a12-workbench] bootstrap failed",{stage});throw e;}
      return a12Snapshot(emptyA12State(),business)
    }
  }
  const platform = await readPlatformWorkbench();
  if(email!==undefined&&platform.mode==="live"){
    const overlay=await loadWorkflowOverlay(email);
    if(overlay.size)platform.jobs=applyWorkflowOverlay(platform.jobs,overlay);
  }
  const last = lastWorkbenchSyncState();

  if (platform.mode !== "live") {
    const snapshot = sampleWorkbenchSnapshot(business);
    snapshot.sourceMode = "sample";
    snapshot.sources = sampleSources(platform.error);
    return snapshot;
  }

  const now = new Date().toISOString();
  if (last) {
    return buildWorkbenchSnapshot({
      jobs: platform.jobs,
      evidence: last.evidence,
      calendarEvents: last.calendarEvents,
      cursors: listWorkbenchCursors(),
      activity: platform.activity,
      business,
      now,
      sourceMode: last.sourceMode,
      sources: last.sources,
    });
  }

  const snapshot = buildWorkbenchSnapshot({
    jobs: platform.jobs,
    evidence: [],
    calendarEvents: [],
    cursors: listWorkbenchCursors(),
    activity: platform.activity,
    business,
    now,
    sourceMode: "live",
    sources: [
      { source: "platform", status: "live", label: "Platform", dataStale: false, lastError: platform.error },
      { source: "gmail", status: "unconfigured", label: "Gmail", dataStale: true, lastError: "Run Refresh Sync to read Gmail." },
      { source: "calendar", status: "unconfigured", label: "Calendar", dataStale: true, lastError: "Run Refresh Sync to read Calendar." },
    ],
  });
  snapshot.dataStale = true;
  snapshot.staleBanner = "Stale Data";
  snapshot.staleBannerZh = "数据过期";
  snapshot.sync = { ...snapshot.sync, dataStale: true, banner: "Stale Data", bannerZh: "数据过期" };
  return snapshot;
}

export function workbenchSampleFallback(url: string): WorkbenchSnapshot {
  const parsed = new URL(url);
  const business = parseWorkbenchBusiness(parsed.searchParams.get("business"));
  return sampleWorkbenchSnapshot(business);
}
