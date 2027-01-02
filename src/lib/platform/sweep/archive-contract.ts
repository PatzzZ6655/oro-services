import { createHash } from "node:crypto";
import { archiveNamesPermitted } from "@/lib/platform/sweep/redact";

// This is a provider-neutral contract for a single, isolated Drive pilot.
// It is intentionally not wired to an HTTP route or production credentials.
export type ArchiveManifest = Readonly<{
  orgId: string; legalEntityId: string; scopeId: string;
  sourceAccountId: string; sourceObjectId: string; sourceRevision: string;
  sha256: string; sizeBytes: number;
  targetAccountId: string; targetRootId: string; targetFolderId: string;
  targetObjectId: string; mimeType: string; sharingSha256: string;
  sourceFilename: string; filename: string; sensitive: boolean;
}>;
export type ArchiveApproval = Readonly<{
  ref: string; manifestHash: string; approvedBy: string; sensitiveConfirmed: boolean;
}>;
export type ArchiveTarget = Readonly<Pick<ArchiveManifest, "orgId" | "legalEntityId" | "scopeId" | "sourceAccountId" | "targetAccountId" | "targetRootId" | "targetFolderId" | "sharingSha256">>;
export type ArchiveSource = Readonly<Pick<ArchiveManifest, "sourceAccountId" | "sourceObjectId" | "sourceRevision" | "mimeType" | "sourceFilename"> & { bytes: Uint8Array }>;
export type ArchiveSourceIdentity = Readonly<Pick<ArchiveManifest, "sourceAccountId" | "sourceObjectId" | "sourceRevision" | "mimeType" | "sourceFilename">>;
export type ArchiveCopy = Readonly<Pick<ArchiveManifest, "targetAccountId" | "targetRootId" | "targetFolderId" | "filename" | "mimeType" | "sharingSha256"> & { objectId: string; marker: string; parents: readonly string[]; trashed: boolean; appProperties: Readonly<Record<string,string>> }>;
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
  // Metadata-only source identity. Must not download bytes.
  inspectSource(m: ArchiveManifest): Promise<ArchiveSourceIdentity>;
  readSource(m: ArchiveManifest): Promise<ArchiveSource>;
  // Inspect the actual target ancestry and sharing boundary before copying.
  // An actual provider must repeat this check before its create-only call.
  inspectTarget(m: ArchiveManifest): Promise<ArchiveTarget>;
  createOnly(m: ArchiveManifest, marker: string, bytes: Uint8Array): Promise<ArchiveCopy>;
  readCopy(m: ArchiveManifest, copy: ArchiveCopy): Promise<ArchiveCopy & { bytes: Uint8Array }>;
}
export type ArchiveResult = "blocked" | "already_reserved" | "unknown" | "held" | "copied" | "verified" | "registered";
const ids = /^[A-Za-z0-9_.:@-]{1,160}$/;
const hash = /^[a-f0-9]{64}$/;
export const shaArchiveBytes = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export function archiveManifestHash(m: ArchiveManifest): string {
  // Fixed field order; no caller-controlled extra properties, whitespace
  // normalization, inferred paths, or mutable fields in the approved hash.
  return createHash("sha256").update(JSON.stringify([
    "a13-drive-v3", m.orgId, m.legalEntityId, m.scopeId, m.sourceAccountId,
    m.sourceObjectId, m.sourceRevision, m.sha256, m.sizeBytes, m.targetAccountId,
    m.targetRootId, m.targetFolderId, m.targetObjectId, m.mimeType, m.sharingSha256, m.sourceFilename, m.filename, m.sensitive,
  ])).digest("hex");
}
function validManifest(m: ArchiveManifest): boolean {
  return [m.orgId, m.legalEntityId, m.scopeId, m.sourceAccountId, m.sourceObjectId,
    m.sourceRevision, m.targetAccountId, m.targetRootId, m.targetFolderId, m.targetObjectId].every(x => typeof x === "string" && ids.test(x))
    && typeof m.sha256 === "string" && hash.test(m.sha256)
    && typeof m.sharingSha256 === "string" && hash.test(m.sharingSha256)
    && m.targetObjectId !== m.sourceObjectId
    && ["application/octet-stream", "application/pdf", "text/plain", "image/jpeg", "image/png"].includes(m.mimeType)
    && Number.isSafeInteger(m.sizeBytes) && m.sizeBytes > 0 && m.sizeBytes <= 25 * 1024 * 1024
    && typeof m.sensitive === "boolean" && archiveNamesPermitted(m.sourceFilename, m.filename, m.sensitive);
}
export function archiveReservationAllowed(m: ArchiveManifest, a: ArchiveApproval): boolean {
  return validManifest(m) && archiveManifestHash(m) === a.manifestHash
    && typeof a.ref === "string" && typeof a.approvedBy === "string" && ids.test(a.ref) && ids.test(a.approvedBy)
    && typeof a.sensitiveConfirmed === "boolean" && (!m.sensitive || a.sensitiveConfirmed === true);
}
function sourceIdentityMatches(m: ArchiveManifest, seen: ArchiveSourceIdentity): boolean {
  return seen.sourceAccountId === m.sourceAccountId && seen.sourceObjectId === m.sourceObjectId && seen.sourceRevision === m.sourceRevision
    && seen.mimeType === m.mimeType && seen.sourceFilename === m.sourceFilename
    && archiveNamesPermitted(seen.sourceFilename, m.filename, m.sensitive);
}
function approvedTarget(m: ArchiveManifest, t: ArchiveTarget): boolean {
  return Boolean(t) && m.orgId === t.orgId && m.legalEntityId === t.legalEntityId && m.scopeId === t.scopeId && m.sourceAccountId === t.sourceAccountId
    && m.targetAccountId === t.targetAccountId && m.targetRootId === t.targetRootId && m.targetFolderId === t.targetFolderId && m.sharingSha256 === t.sharingSha256;
}
function copyMatches(m: ArchiveManifest, marker: string, copy: ArchiveCopy): boolean {
  return typeof copy.objectId === "string" && ids.test(copy.objectId)
    && copy.objectId === m.targetObjectId && copy.objectId !== m.sourceObjectId
    && copy.marker === marker && copy.targetAccountId === m.targetAccountId && copy.targetRootId === m.targetRootId
    && copy.targetFolderId === m.targetFolderId && copy.filename === m.filename
    && Array.isArray(copy.parents) && copy.parents.length === 1 && copy.parents[0] === m.targetFolderId
    && copy.trashed === false && copy.mimeType === m.mimeType && copy.sharingSha256 === m.sharingSha256
    && copy.appProperties?.a13Manifest === marker;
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
  if (!archiveReservationAllowed(m, a) || !approvedTarget(m, args.verifiedTarget)) return "blocked";
  const marker = archiveManifestHash(m);
  let bytes: Uint8Array;
  try {
    if (!sourceIdentityMatches(m, await args.provider.inspectSource(m))) return "blocked";
    const src = await args.provider.readSource(m);
    if (!sourceIdentityMatches(m, src) || !(src.bytes instanceof Uint8Array)) return "blocked";
    bytes = new Uint8Array(src.bytes);
    if (bytes.length !== m.sizeBytes || shaArchiveBytes(bytes) !== m.sha256) return "blocked";
    if (!sourceIdentityMatches(m, await args.provider.inspectSource(m))) return "blocked";
    if (!approvedTarget(m, await args.provider.inspectTarget(m))) return "blocked";
  } catch { return "blocked"; }
  // Reservation commit must be acknowledged before the only copy attempt.
  // A transport failure after reservation is intentionally held, never retried.
  try { if (!await args.ledger.reserve(m, a)) return "already_reserved"; } catch { return "unknown"; }
  let copy: ArchiveCopy;
  try {
    if (!sourceIdentityMatches(m, await args.provider.inspectSource(m))) throw new Error("source-name-changed");
    if (!approvedTarget(m, await args.provider.inspectTarget(m))) throw new Error("target-boundary-changed");
    const result = await args.provider.createOnly(m, marker, new Uint8Array(bytes));
    copy = Object.freeze({ ...result });
    if (!copyMatches(m, marker, copy)) throw new Error("copy-metadata-mismatch");
    if (!sourceIdentityMatches(m, await args.provider.inspectSource(m))) throw new Error("source-name-changed");
  } catch {
    try { await args.ledger.append(marker, { state: "unknown", objectId: null, verifiedSha: null }); } catch { /* durable reservation remains a hold */ }
    return "unknown";
  }
  try { await args.ledger.append(marker, { state: "copied", objectId: copy.objectId, verifiedSha: null }); } catch { return "unknown"; }
  try {
    const verified = await args.provider.readCopy(m, copy);
    if (!copyMatches(m, marker, verified) || verified.objectId !== copy.objectId || !(verified.bytes instanceof Uint8Array)
      || verified.bytes.length !== m.sizeBytes || shaArchiveBytes(verified.bytes) !== m.sha256) return "copied";
    // Copy readback can race with a source rename. Re-check identity before
    // verified or registered; a changed source stays held and is never recopied.
    if (!sourceIdentityMatches(m, await args.provider.inspectSource(m))) return "held";
    await args.ledger.append(marker, { state: "verified", objectId: copy.objectId, verifiedSha: m.sha256 });
  } catch {
    try { if (!sourceIdentityMatches(m, await args.provider.inspectSource(m))) return "held"; } catch { return "held"; }
    return "copied";
  }
  try {
    let sourceStillBound = false;
    try { sourceStillBound = sourceIdentityMatches(m, await args.provider.inspectSource(m)); } catch { return "held"; }
    if (!sourceStillBound) return "held";
    await args.ledger.append(marker, { state: "registered", objectId: copy.objectId, verifiedSha: m.sha256 });
  } catch { return "verified"; }
  return "registered";
}

// Read-only recovery evidence. A trusted caller must first read the admitted
// reservation and confirm the operator's authority. Never retry create and
// never append a ledger event or promote an unknown intent from this helper.
export async function inspectHeldArchive(args: {
  manifest: ArchiveManifest; reservationHash: string; verifiedTarget: ArchiveTarget;
  provider: Pick<ArchiveProvider,"inspectSource" | "inspectTarget" | "readCopy">;
}): Promise<"verified_copy" | "held"> {
  const m = Object.freeze({ ...args.manifest });
  if (!validManifest(m) || !approvedTarget(m, args.verifiedTarget)) return "held";
  const marker = archiveManifestHash(m);
  if (marker !== args.reservationHash) return "held";
  try {
    if (!sourceIdentityMatches(m, await args.provider.inspectSource(m))) return "held";
    if (!approvedTarget(m, await args.provider.inspectTarget(m))) return "held";
    const expected: ArchiveCopy = {
      objectId: m.targetObjectId, marker,
      targetAccountId: m.targetAccountId, targetRootId: m.targetRootId, targetFolderId: m.targetFolderId,
      filename: m.filename, mimeType: m.mimeType, sharingSha256: m.sharingSha256,
      parents: [m.targetFolderId], trashed: false, appProperties: { a13Manifest: marker },
    };
    // Provider must GET by exact pre-generated ID, not return supplied expected
    // metadata or infer missing permissions. Hash actual readback bytes.
    const actual = await args.provider.readCopy(m, expected);
    if (!sourceIdentityMatches(m, await args.provider.inspectSource(m))) return "held";
    return copyMatches(m, marker, actual) && actual.bytes instanceof Uint8Array
      && actual.bytes.length === m.sizeBytes && shaArchiveBytes(actual.bytes) === m.sha256
      ? "verified_copy" : "held";
  } catch { return "held"; }
}
