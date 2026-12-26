import {
  createDriveSweepAdapter,
  createGmailSweepAdapter,
  createSampleSweepAdapter,
  GooglePhotosUnattendedError,
  readSweepAdapter,
  rejectUnattendedGooglePhotosSweep,
} from "@/lib/platform/sweep/adapters";
import { classifySweepItems, countSweepItems } from "@/lib/platform/sweep/classify";
import {
  sweepBanner,
  type SweepSnapshot,
  type SweepSourceHealth,
} from "@/lib/platform/sweep/types";

let lastSnapshot: SweepSnapshot | null = null;

function sourceLabel(source: SweepSourceHealth["source"]): string {
  if (source === "gmail_work") return "Gmail work";
  if (source === "gmail_personal") return "Gmail personal";
  return "Google Drive";
}

function snapshotFrom(
  items: SweepSnapshot["items"],
  sources: SweepSourceHealth[],
  scannedAt: string,
): SweepSnapshot {
  const live = sources.some((source) => source.status === "live");
  const sample = sources.some((source) => source.status === "sample" || source.status === "error");
  return {
    ok: true,
    readOnly: true,
    writesExternal: false,
    writesDatabase: false,
    movesFiles: false,
    uploadsFiles: false,
    deletesFiles: false,
    overwritesFiles: false,
    banner: sweepBanner,
    sourceMode: live && sample ? "mixed" : live ? "live" : "sample",
    scannedAt,
    sources,
    counts: countSweepItems(items),
    items,
  };
}

export function lastSweepSnapshot(): SweepSnapshot | null {
  return lastSnapshot;
}

export function resetSweepSnapshot(): void {
  lastSnapshot = null;
}

export async function sweepBootstrap(): Promise<SweepSnapshot> {
  if (lastSnapshot) return lastSnapshot;
  return runSweepScan({});
}

export async function runSweepScan(input: { source?: unknown }): Promise<SweepSnapshot> {
  if (typeof input.source === "string" && input.source.trim()) {
    rejectUnattendedGooglePhotosSweep(input.source);
  }

  const adapters = [
    { live: createGmailSweepAdapter({ account: "work" }), sample: createSampleSweepAdapter("gmail_work") },
    { live: createGmailSweepAdapter({ account: "personal" }), sample: createSampleSweepAdapter("gmail_personal") },
    { live: createDriveSweepAdapter(), sample: createSampleSweepAdapter("google_drive") },
  ] as const;

  const results = [];
  for (const pair of adapters) {
    results.push(await readSweepAdapter(pair.live, pair.sample));
  }

  const items = classifySweepItems(results.flatMap((result) => result.items));
  const sources: SweepSourceHealth[] = results.map((result) => ({
    source: result.source,
    status: result.status,
    label: sourceLabel(result.source),
    itemCount: result.items.length,
    error: result.error,
  }));
  lastSnapshot = snapshotFrom(items, sources, new Date().toISOString());
  return lastSnapshot;
}

export function sweepErrorBody(caught: unknown): { ok: false; error: string; message: string } {
  if (caught instanceof GooglePhotosUnattendedError) {
    return { ok: false, error: caught.code, message: caught.message };
  }
  return {
    ok: false,
    error: "sweep_failed",
    message: caught instanceof Error ? caught.message : "The read-only sweep could not finish.",
  };
}
