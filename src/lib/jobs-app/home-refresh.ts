import {jobWorkspaceHref} from "./job-workspace-route";
import {isBusiness} from "./types";
/** Jobs home fetches must skip the browser HTTP cache so Refresh sees the database. */
export const jobsHomeFetchCache = "no-store" as const;

export function jobsHomeRefreshLabel(refreshing: boolean): string {
  return refreshing ? "Refreshing…" : "Refresh";
}

/**
 * Reload the To do list when the standalone iOS web view shows this page again.
 * The first pageshow is the initial open, so only a persisted restore reloads.
 */
export function jobsHomeShouldReload(input: {
  type: "visibilitychange" | "pageshow" | "focus";
  visibilityState?: string;
  persisted?: boolean;
}): boolean {
  if (input.type === "pageshow") return input.persisted === true;
  if (input.visibilityState === "hidden") return false;
  return input.type === "visibilitychange" || input.type === "focus";
}

/** Prevent only a downward vertical pull at the top of Today. */
export function preventTodayPullGesture(input: {dx:number;dy:number;scrolled:boolean}): boolean {
  return !input.scrolled && input.dy > 8 && input.dy > Math.abs(input.dx);
}


/** Retained list data is useful for orientation, not for direct field actions.
 * After a request failure, both layouts may only reopen the exact work order,
 * where a fresh read and normal server-side guards still apply. */
export function todayActionPolicy(input: {lastFetchFailed:boolean;actionHref:string;jobId:string;business:unknown}): {href:string;allowQuickActions:boolean} {
  if(!input.lastFetchFailed) return {href:input.actionHref,allowQuickActions:true};
  return {href:isBusiness(input.business)?jobWorkspaceHref(input.jobId,input.business,"today")||"/jobs":"/jobs",allowQuickActions:false};
}
