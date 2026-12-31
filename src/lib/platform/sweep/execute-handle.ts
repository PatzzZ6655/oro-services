import { lastSweepSnapshot, sweepBootstrap } from "@/lib/platform/sweep/handle";
import {
  executeSweepCopy,
  sweepExecutionLedger,
  type SweepExecutionRecord,
} from "@/lib/platform/sweep/executor";
import { sampleSweepBytesFor } from "@/lib/platform/sweep/sample";
import type { SweepClassifiedItem } from "@/lib/platform/sweep/types";

export type SweepExecuteRequest = {
  sourceKey?: unknown;
  approvedDestination?: unknown;
  approvedFolderPath?: unknown;
  explicitSensitiveApproval?: unknown;
  idempotencyKey?: unknown;
  mode?: unknown;
};

export type SweepExecuteResponse = {
  ok: true;
  dryRun: true;
  writesExternal: false;
  writesDatabase: false;
  deletesFiles: false;
  movesFiles: false;
  overwritesFiles: false;
  execution: SweepExecutionRecord;
  ledger: SweepExecutionRecord[];
};

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

async function findSweepItem(sourceKey: string): Promise<SweepClassifiedItem | undefined> {
  const snapshot = lastSweepSnapshot() ?? await sweepBootstrap();
  return snapshot.items.find((item) => item.sourceKey === sourceKey);
}

export async function runSweepExecute(input: SweepExecuteRequest, approvedBy: string): Promise<SweepExecuteResponse> {
  if (input.mode !== undefined && input.mode !== "dry_run") {
    throw new Error("This endpoint only accepts dry-run previews.");
  }
  const sourceKey = textOf(input.sourceKey);
  if (!sourceKey) {
    throw new Error("Choose a sweep item before Copy → Verify → Register.");
  }
  const item = await findSweepItem(sourceKey);
  if (!item) {
    throw new Error("That sweep item is not in the current read-only scan.");
  }

  if (lastSweepSnapshot()?.sourceMode !== "sample") {
    throw new Error("Real files are suggestions only until the verified archive service is enabled.");
  }
  const bytes = sampleSweepBytesFor(item.sourceKey);
  if (!bytes) throw new Error("Sample bytes unavailable; no verification was performed.");
  const execution = await executeSweepCopy({
    item,
    source: {
      filename: item.filename,
      sha256: item.contentSha256,
      bytes,
    },
    approvedBy,
    approvedDestination: textOf(input.approvedDestination) || undefined,
    approvedFolderPath: textOf(input.approvedFolderPath) || undefined,
    explicitSensitiveApproval: input.explicitSensitiveApproval === true,
    mode: "dry_run",
    liveOptIn: false,
  });

  return {
    ok: true,
    dryRun: true,
    writesExternal: false,
    writesDatabase: false,
    deletesFiles: false,
    movesFiles: false,
    overwritesFiles: false,
    execution,
    ledger: sweepExecutionLedger().list(),
  };
}

export function sweepExecuteLedgerSnapshot(): {
  ok: true;
  dryRun: true;
  writesExternal: false;
  writesDatabase: false;
  ledger: SweepExecutionRecord[];
} {
  return {
    ok: true,
    dryRun: true,
    writesExternal: false,
    writesDatabase: false,
    ledger: sweepExecutionLedger().list(),
  };
}

export function sweepExecuteErrorBody(caught: unknown): { ok: false; error: string; message: string } {
  return {
    ok: false,
    error: "sweep_execute_failed",
    message: caught instanceof Error ? caught.message : "The dry-run Copy → Verify → Register pipeline could not finish.",
  };
}
