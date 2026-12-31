import {
  assertNonDestructiveDestinationAdapter,
  createDryRunDestinationAdapter,
  resolveNonOverwriteFilename,
  sha256Bytes,
  type SweepCopySource,
  type SweepDestinationAdapter,
} from "@/lib/platform/sweep/destinations";
import { hexDigestsEqual } from "@/lib/platform/quotes/online/hash";
import {
  sweepExecutionDestinations,
  type SweepClassifiedItem,
  type SweepExecutionDestination,
  type SweepExecutionMode,
  type SweepExecutionRecord,
  type SweepExecutionStatus,
} from "@/lib/platform/sweep/types";

export type { SweepExecutionDestination, SweepExecutionMode, SweepExecutionRecord };

export type SweepExecutionLedger = {
  append(record: SweepExecutionRecord): SweepExecutionRecord;
  findByIdempotencyKey(key: string): SweepExecutionRecord | undefined;
  list(): SweepExecutionRecord[];
  reset(): void;
};

export type SweepExecuteInput = {
  item: SweepClassifiedItem;
  source?: SweepCopySource;
  approvedBy: string;
  approvedDestination?: string;
  approvedFolderPath?: string;
  explicitSensitiveApproval?: boolean;
  idempotencyKey?: string;
  mode?: string;
  destinationAdapter?: SweepDestinationAdapter;
  liveAdapter?: SweepDestinationAdapter;
  liveOptIn?: boolean;
  ledger?: SweepExecutionLedger;
  now?: Date;
};

const vehiclePlatePattern = /(?<![A-Z0-9])[0-9][A-Z]{2}[0-9][A-Z]{2}(?![A-Z0-9])/i;
const personalIdentityPattern =
  /\b(passport|visa|citizenship|driver'?s?[\s_-]*licen[cs]e|birth\s+certificate|medicare|identity)\b/i;
const companyDocPattern =
  /\b(company\s+registration|asic|company\s+vehicle|rego|emoro|emporo)\b/i;

let memoryLedger = createMemorySweepExecutionLedger();
let memoryDryRunAdapter = createDryRunDestinationAdapter();

function executionConsumesKey(status: SweepExecutionStatus): boolean {
  return status === "registered" || status === "failed" || status === "copied" || status === "verified";
}

export function createMemorySweepExecutionLedger(): SweepExecutionLedger {
  const rows: SweepExecutionRecord[] = [];
  const byKey = new Map<string, SweepExecutionRecord>();
  return {
    append(record) {
      if (executionConsumesKey(record.status) && byKey.has(record.idempotencyKey)) {
        throw new Error(`Execution ledger already has idempotency key ${record.idempotencyKey}.`);
      }
      const frozen = Object.freeze({ ...record });
      rows.push(frozen);
      if (executionConsumesKey(frozen.status)) byKey.set(frozen.idempotencyKey, frozen);
      return frozen;
    },
    findByIdempotencyKey(key) {
      return byKey.get(key);
    },
    list() {
      return rows.map((row) => ({ ...row }));
    },
    reset() {
      rows.length = 0;
      byKey.clear();
    },
  };
}

export function sweepExecutionLedger(): SweepExecutionLedger {
  return memoryLedger;
}

export function sweepDryRunAdapter(): SweepDestinationAdapter {
  return memoryDryRunAdapter;
}

export function resetSweepExecutionState(): void {
  memoryLedger.reset();
  memoryDryRunAdapter = createDryRunDestinationAdapter();
}

export function isSweepExecutionDestination(value: string): value is SweepExecutionDestination {
  return (sweepExecutionDestinations as readonly string[]).includes(value);
}

export function defaultSweepIdempotencyKey(item: SweepClassifiedItem, destination: string, folderPath: string): string {
  return `sweep:${item.sourceKey}:${item.contentSha256}:${destination}:${folderPath}`;
}

function haystack(item: SweepClassifiedItem): string {
  return [item.filename, item.evidenceSummary, item.businessKey, item.suggestedFolderPath, item.sourceProvenance].join(" ");
}

export function isolationBlockReason(item: SweepClassifiedItem, destination: SweepExecutionDestination): string {
  const text = haystack(item);
  const company = item.suggestedDestination === "dropbox_emoro"
    || item.suggestedDestination === "dropbox_emporo"
    || item.businessKey.includes(":vehicle:")
    || vehiclePlatePattern.test(text)
    || companyDocPattern.test(text)
    || item.businessKey.startsWith("emoro:")
    || item.businessKey.startsWith("emporo:");
  const personal = item.suggestedDestination === "box_personal"
    || personalIdentityPattern.test(text)
    || item.businessKey.startsWith("personal:");

  if (company && destination === "box_personal") {
    return "Company files and vehicles cannot be routed to Box personal.";
  }
  if (personal && (destination === "dropbox_emoro" || destination === "dropbox_emporo")) {
    return "Personal identity documents cannot be routed to Dropbox company.";
  }
  if ((item.suggestedDestination === "dropbox_emoro" || item.businessKey.startsWith("emoro:")) && destination === "dropbox_emporo") {
    return "Emoro company files cannot be routed to Dropbox Emporo.";
  }
  if ((item.suggestedDestination === "dropbox_emporo" || item.businessKey.startsWith("emporo:")) && destination === "dropbox_emoro") {
    return "Emporo company files cannot be routed to Dropbox Emoro.";
  }
  return "";
}


function blockedRecord(base: Omit<SweepExecutionRecord, "status" | "blockReason" | "verifiedMatch" | "copiedSha256" | "resolvedFilename" | "errorMessage"> & {
  resolvedFilename?: string;
  blockReason: string;
}): SweepExecutionRecord {
  return {
    ...base,
    resolvedFilename: base.resolvedFilename ?? "",
    copiedSha256: "",
    verifiedMatch: false,
    status: "blocked",
    blockReason: base.blockReason,
    errorMessage: "",
  };
}

function resolveDestination(item: SweepClassifiedItem, input: SweepExecuteInput): {
  destination?: SweepExecutionDestination;
  folderPath: string;
  blockReason: string;
} {
  const requested = (input.approvedDestination ?? "").trim();
  const requestedFolder = (input.approvedFolderPath ?? "").trim();

  if (item.suggestedDestination === "manual_review") {
    if (!requested || !isSweepExecutionDestination(requested) || !requestedFolder) {
      return {
        folderPath: "",
        blockReason: "Manual review items need an explicit approved destination and folder path.",
      };
    }
    return { destination: requested, folderPath: requestedFolder, blockReason: "" };
  }

  const destination = requested && isSweepExecutionDestination(requested)
    ? requested
    : isSweepExecutionDestination(item.suggestedDestination)
      ? item.suggestedDestination
      : undefined;
  if (!destination) {
    return { folderPath: "", blockReason: "This item does not have an executable destination." };
  }
  const folderPath = requestedFolder || item.suggestedFolderPath;
  if (!folderPath) {
    return { folderPath: "", blockReason: "This item does not have an approved folder path." };
  }
  return { destination, folderPath, blockReason: "" };
}

function sourceFor(item: SweepClassifiedItem, source?: SweepCopySource): SweepCopySource {
  if (source) return source;
  return {
    filename: item.filename,
    sha256: item.contentSha256,
  };
}

export async function executeSweepCopy(input: SweepExecuteInput): Promise<SweepExecutionRecord> {
  const ledger = input.ledger ?? memoryLedger;
  const now = input.now ?? new Date();
  const createdAt = now.toISOString();
  const requestedMode = (input.mode ?? "dry_run").trim() || "dry_run";
  const item = input.item;
  const resolved = resolveDestination(item, input);
  const destination = resolved.destination ?? "platform_job";
  const folderPath = resolved.folderPath;
  const idempotencyKey = defaultSweepIdempotencyKey(item, destination, folderPath);
  const source = sourceFor(item, input.source);
  const sourceSha256 = (source.sha256 || item.contentSha256).trim().toLowerCase();

  const base = {
    id: crypto.randomUUID(),
    sweepItemId: item.sourceKey,
    idempotencyKey,
    mode: (requestedMode === "live" ? "live" : "dry_run") as SweepExecutionMode,
    approvedBy: input.approvedBy.trim(),
    approvedAt: createdAt,
    explicitSensitiveApproval: input.explicitSensitiveApproval === true,
    destination,
    destinationFolderPath: folderPath,
    sourceSha256,
    createdAt,
  };

  const existing = ledger.findByIdempotencyKey(idempotencyKey);
  if (existing) {
    return ledger.append({
      ...base,
      id: crypto.randomUUID(),
      resolvedFilename: existing.resolvedFilename,
      copiedSha256: "",
      verifiedMatch: false,
      status: "blocked",
      blockReason: "This idempotency key was already executed. Duplicate uploads are blocked.",
      errorMessage: "",
      createdAt,
    });
  }

  const finishBlocked = (reason: string, extras: { destination?: SweepExecutionDestination; destinationFolderPath?: string } = {}) => {
    const record = blockedRecord({ ...base, ...extras, blockReason: reason });
    return ledger.append(record);
  };

  if (item.dedupeStatus === "exact_duplicate" || item.status === "duplicate") {
    return finishBlocked("Exact duplicates are blocked. Zero duplicate uploads.");
  }

  if (requestedMode !== "dry_run" && requestedMode !== "live") {
    return finishBlocked("Unknown execution mode. Sweep execution fails closed to dry-run.");
  }

  // The old memory ledger cannot safely enable live copy, including via
  // SWEEP_LIVE_EXECUTION or caller-provided opt-in. A13 will use a separate
  // durable and verified service.
  if (requestedMode === "live") {
    return finishBlocked("Live execution is blocked until the durable archive service is ready.");
  }

  if (resolved.blockReason || !resolved.destination) {
    return finishBlocked(resolved.blockReason || "This item does not have an executable destination.");
  }

  const isolation = isolationBlockReason(item, resolved.destination);
  if (isolation) {
    return finishBlocked(isolation, { destination: resolved.destination, destinationFolderPath: folderPath });
  }

  if (item.sensitiveRequiresManual && input.explicitSensitiveApproval !== true) {
    return finishBlocked("Sensitive documents require explicit per-item confirmation before Copy → Verify → Register.");
  }

  if (!source.bytes || source.filename !== item.filename || source.bytes.length !== item.sizeBytes
    || !hexDigestsEqual(sourceSha256, item.contentSha256)
    || !hexDigestsEqual(sha256Bytes(source.bytes), item.contentSha256)) {
    return finishBlocked("Exact source bytes, size and SHA-256 must match before any copy.");
  }
  const mode: SweepExecutionMode = "dry_run";
  const adapter = input.destinationAdapter ?? memoryDryRunAdapter;
  if (!adapter) {
    return finishBlocked("No destination adapter is available. Execution fails closed.");
  }
  assertNonDestructiveDestinationAdapter(adapter);

  try {
    const names = await resolveNonOverwriteFilename(adapter, folderPath, item.filename, sourceSha256);
    await adapter.copyFile({ ...source, sha256: sourceSha256, filename: names.resolvedFilename }, names.targetPath);
    const copiedSha256 = String(await adapter.readSha256(names.targetPath)).trim().toLowerCase();
    const sourceBytesMatch = hexDigestsEqual(sha256Bytes(source.bytes), sourceSha256);
    const verifiedMatch = sourceBytesMatch && hexDigestsEqual(copiedSha256, sourceSha256);

    if (!verifiedMatch) {
      return ledger.append({
        ...base,
        mode,
        destination: resolved.destination,
        destinationFolderPath: folderPath,
        resolvedFilename: names.resolvedFilename,
        copiedSha256,
        verifiedMatch: false,
        status: "failed",
        blockReason: "",
        errorMessage: "Copied SHA-256 did not match the source hash. The file was not registered.",
      });
    }

    return ledger.append({
      ...base,
      mode,
      destination: resolved.destination,
      destinationFolderPath: folderPath,
      resolvedFilename: names.resolvedFilename,
      copiedSha256,
      verifiedMatch: true,
      status: "registered",
      blockReason: "",
      errorMessage: "",
    });
  } catch (caught) {
    return ledger.append({
      ...base,
      mode,
      destination: resolved.destination,
      destinationFolderPath: folderPath,
      resolvedFilename: item.filename,
      copiedSha256: "",
      verifiedMatch: false,
      status: "failed",
      blockReason: "",
      errorMessage: caught instanceof Error ? caught.message : "Copy → Verify → Register failed.",
    });
  }
}

export async function executeSweepBatch(
  items: readonly SweepExecuteInput[],
): Promise<SweepExecutionRecord[]> {
  const results: SweepExecutionRecord[] = [];
  for (const item of items) {
    results.push(await executeSweepCopy(item));
  }
  return results;
}
