import { createHash } from "node:crypto";
import { containsRawIdentifier, isSensitiveDocument } from "@/lib/platform/sweep/redact";

// This is a provider-neutral contract for a single, isolated Drive pilot.
// It is intentionally not wired to an HTTP route or production credentials.
export type ArchiveManifest = Readonly<{
  orgId: string; legalEntityId: string; scopeId: string;
  sourceAccountId: string; sourceObjectId: string; sourceRevision: string;
  sha256: string; sizeBytes: number;
  targetAccountId: string; targetRootId: string; targetFolderId: string;
  filename: string; sensitive: boolean;
}>;
export type ArchiveApproval = Readonly<{
  ref: string; manifestHash: string; approvedBy: string; sensitiveConfirmed: boolean;
}>;
export type ArchiveTarget = Readonly<Pick<ArchiveManifest, "orgId" | "legalEntityId" | "scopeId" | "sourceAccountId" | "targetAccountId" | "targetRootId" | "targetFolderId">>;
export type ArchiveSource = Readonly<Pick<ArchiveManifest, "sourceAccountId" | "sourceObjectId" | "sourceRevision"> & { bytes: Uint8Array }>;
export type ArchiveCopy = Readonly<Pick<ArchiveManifest, "targetAccountId" | "targetRootId" | "targetFolderId" | "filename"> & { objectId: string; marker: string }>;
export type ArchiveEvent =
  | { state: "unknown"; objectId: null; verifiedSha: null }
  | { state: "copied"; objectId: string; verifiedSha: null }
  | { state: "verified" | "registered"; objectId: string; verifiedSha: string };
export interface ArchiveLedger {
  // Durable implementation must atomically reserve both source revision and
  // scope/content. A false result never authorizes a second provider call.
  reserve(manifest: ArchiveManifest, approval: ArchiveApproval): Promise<boolean>;
  append(manifestHash: string, event: ArchiveEvent): Promise<void>;
}
export interface ArchiveProvider {
  // Implementations must read exact bytes/revision and use native atomic
  // create-only semantics, never exists→overwrite or implicit version change.
  readSource(m: ArchiveManifest): Promise<ArchiveSource>;
  createOnly(m: ArchiveManifest, marker: string, bytes: Uint8Array): Promise<ArchiveCopy>;
  readCopy(m: ArchiveManifest, copy: ArchiveCopy): Promise<ArchiveCopy & { bytes: Uint8Array }>;
}
export type ArchiveResult = "blocked" | "already_reserved" | "unknown" | "copied" | "verified" | "registered";
const ids = /^[A-Za-z0-9_.:@-]{1,160}$/;
const hash = /^[a-f0-9]{64}$/;
export const shaArchiveBytes = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export function archiveManifestHash(m: ArchiveManifest): string {
  // Fixed field order; no caller-controlled extra properties, whitespace
  // normalization, inferred paths, or mutable fields in the approved hash.
  return createHash("sha256").update(JSON.stringify([
    "a13-drive-v1", m.orgId, m.legalEntityId, m.scopeId, m.sourceAccountId,
    m.sourceObjectId, m.sourceRevision, m.sha256, m.sizeBytes, m.targetAccountId,
    m.targetRootId, m.targetFolderId, m.filename, m.sensitive,
  ])).digest("hex");
}
function validManifest(m: ArchiveManifest): boolean {
  return [m.orgId, m.legalEntityId, m.scopeId, m.sourceAccountId, m.sourceObjectId,
    m.sourceRevision, m.targetAccountId, m.targetRootId, m.targetFolderId].every(x => typeof x === "string" && ids.test(x))
    && hash.test(m.sha256) && Number.isSafeInteger(m.sizeBytes) && m.sizeBytes > 0 && m.sizeBytes <= 25 * 1024 * 1024
    && typeof m.sensitive === "boolean" && typeof m.filename === "string" && m.filename.length > 0 && m.filename.length <= 180
    && m.filename === m.filename.trim() && !/[\\/\u0000-\u001f\u007f]/.test(m.filename) && !/^\.{1,2}$/.test(m.filename)
    && !containsRawIdentifier(m.filename) && (!isSensitiveDocument(m.filename) || m.sensitive);
}
function approvedTarget(m: ArchiveManifest, t: ArchiveTarget): boolean {
  return m.orgId === t.orgId && m.legalEntityId === t.legalEntityId && m.scopeId === t.scopeId && m.sourceAccountId === t.sourceAccountId
    && m.targetAccountId === t.targetAccountId && m.targetRootId === t.targetRootId && m.targetFolderId === t.targetFolderId;
}
function copyMatches(m: ArchiveManifest, marker: string, copy: ArchiveCopy): boolean {
  return typeof copy.objectId === "string" && ids.test(copy.objectId)
    && !(m.sourceAccountId === m.targetAccountId && m.sourceObjectId === copy.objectId)
    && copy.marker === marker && copy.targetAccountId === m.targetAccountId && copy.targetRootId === m.targetRootId
    && copy.targetFolderId === m.targetFolderId && copy.filename === m.filename;
}
export async function archiveOnce(args: {
  manifest: ArchiveManifest;
  // Both approval and target allowlist come from trusted, server-side sources.
  // A future route must authenticate its operator and look up these records;
  // never construct them from the raw request or use AI classification as approval.
  approval: ArchiveApproval; verifiedTarget: ArchiveTarget;
  ledger: ArchiveLedger; provider: ArchiveProvider;
}): Promise<ArchiveResult> {
  const m = Object.freeze({ ...args.manifest });
  const a = Object.freeze({ ...args.approval });
  const marker = archiveManifestHash(m);
  if (!validManifest(m) || !approvedTarget(m, args.verifiedTarget)
    || a.manifestHash !== marker || !ids.test(a.ref) || !ids.test(a.approvedBy)
    || (m.sensitive && a.sensitiveConfirmed !== true)) return "blocked";
  let bytes: Uint8Array;
  try {
    const src = await args.provider.readSource(m);
    if (src.sourceAccountId !== m.sourceAccountId || src.sourceObjectId !== m.sourceObjectId || src.sourceRevision !== m.sourceRevision
      || !(src.bytes instanceof Uint8Array)) return "blocked";
    bytes = new Uint8Array(src.bytes);
    if (bytes.length !== m.sizeBytes || shaArchiveBytes(bytes) !== m.sha256) return "blocked";
  } catch { return "blocked"; }
  // Reservation commit must be acknowledged before the only copy attempt.
  // A transport failure after reservation is intentionally held, never retried.
  try { if (!await args.ledger.reserve(m, a)) return "already_reserved"; } catch { return "unknown"; }
  let copy: ArchiveCopy;
  try {
    const result = await args.provider.createOnly(m, marker, new Uint8Array(bytes));
    copy = Object.freeze({ ...result });
    if (!copyMatches(m, marker, copy)) throw new Error("copy-metadata-mismatch");
  } catch {
    try { await args.ledger.append(marker, { state: "unknown", objectId: null, verifiedSha: null }); } catch { /* durable reservation remains a hold */ }
    return "unknown";
  }
  try { await args.ledger.append(marker, { state: "copied", objectId: copy.objectId, verifiedSha: null }); } catch { return "unknown"; }
  try {
    const verified = await args.provider.readCopy(m, copy);
    if (!copyMatches(m, marker, verified) || verified.objectId !== copy.objectId || !(verified.bytes instanceof Uint8Array)
      || verified.bytes.length !== m.sizeBytes || shaArchiveBytes(verified.bytes) !== m.sha256) return "copied";
    await args.ledger.append(marker, { state: "verified", objectId: copy.objectId, verifiedSha: m.sha256 });
  } catch { return "copied"; }
  try { await args.ledger.append(marker, { state: "registered", objectId: copy.objectId, verifiedSha: m.sha256 }); } catch { return "verified"; }
  return "registered";
}
