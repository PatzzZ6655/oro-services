import type { Business } from "@/lib/jobs-app/types";
import { cursorKey } from "@/lib/platform/workbench/connectors/types";
import type { WorkbenchSource, WorkbenchSyncCursor } from "@/lib/platform/workbench/types";

export type SeenIdStore = Map<string, string[]>;

const cursors = new Map<string, WorkbenchSyncCursor>();
const seenIds: SeenIdStore = new Map();

export function resetWorkbenchCursorStore(): void {
  cursors.clear();
  seenIds.clear();
}

export function readWorkbenchCursor(source: WorkbenchSource, business: Business): WorkbenchSyncCursor | undefined {
  return cursors.get(cursorKey(source, business));
}

export function listWorkbenchCursors(): WorkbenchSyncCursor[] {
  return [...cursors.values()];
}

export function readSeenIds(source: WorkbenchSource, business: Business): string[] {
  return [...(seenIds.get(cursorKey(source, business)) ?? [])];
}

/** In-memory only. Phase 2-2 never writes cursor rows to Neon. */
export function commitWorkbenchCursor(cursor: WorkbenchSyncCursor, nextSeenIds?: readonly string[]): void {
  cursors.set(cursorKey(cursor.source, cursor.business), { ...cursor });
  if (nextSeenIds) seenIds.set(cursorKey(cursor.source, cursor.business), [...nextSeenIds]);
}

export function preserveWorkbenchCursor(
  prior: WorkbenchSyncCursor,
  error: string,
  status: WorkbenchSyncCursor["status"] = "error",
): WorkbenchSyncCursor {
  const next: WorkbenchSyncCursor = {
    ...prior,
    lastError: error,
    status,
  };
  cursors.set(cursorKey(prior.source, prior.business), next);
  return next;
}
