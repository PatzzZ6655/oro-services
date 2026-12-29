/**
 * Shared recovery CLI connect guards. Mirrors Stage 2C safe-entry:
 * env-only URL, independent approval hash of raw bytes, clean HEAD, production 5-tuple.
 * Never connects until the approval hash matches. Never sends email.
 */
import { readFileSync } from "node:fs";
import type { Query } from "@/lib/jobs/queries";
import {
  assertApprovalWindowOpen,
  assertControlPlaneMapping,
  assertMigrationChecksumIntegrity,
  countRealProductionRows,
  endpointFromHostname,
  fingerprintProductionTables,
  fingerprintSafeEntrySchema,
  inspectExecutingCodeTree,
  parseSafeEntryDatabaseUrl,
  PRODUCTION_SAFE_ENTRY_TARGET,
  readLiveDatabaseIdentity,
  assertApprovedDatabaseIdentity,
  sha256Equal,
  sha256Hex,
  type ProductionSafeEntryTarget,
  type SafeEntryMode,
} from "@/lib/platform/gmail-production/production-safe-entry";
import { detectStage1SchemaReady, detectStage2cdRecoverySchemaReady } from "@/lib/platform/gmail-production/schema-ready";
import { detectAdmissionSchemaReady } from "@/lib/platform/gmail-production/admission";
import { STAGE2C_ORG_ID } from "@/lib/platform/invoices/synthetic-isolation";

export const STAGE2CD_RECOVERY_DATABASE_URL_ENV = "STAGE2CD_RECOVERY_DATABASE_URL";
export const STAGE2CD_SESSION_SEED_KIND = "stage2cd-controlled-session-approval";
export const STAGE2CD_LEGACY_VOID_KIND = "stage2cd-legacy-queued-void-approval";
export const STAGE2CD_ABORTED_SESSION_VOID_KIND = "stage2cd-aborted-session-queued-void-approval";

const SHA256_HEX = /^[a-f0-9]{64}$/;
const FULL_CODE_SHA = /^[a-f0-9]{40}$/;

export type RecoveryApprovalBase = {
  kind: string;
  window_start: string;
  window_end: string;
  org_id: string;
  code_sha: string;
  plan_sha256: string;
  deployment_anchor: string;
  recipient: string;
  target: ProductionSafeEntryTarget;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function requiredText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function readApprovalFileBytes(path: string): { ok: true; bytes: Buffer } | { ok: false; reason: string } {
  try {
    return { ok: true, bytes: readFileSync(path) };
  } catch {
    return { ok: false, reason: "approval_file_unreadable" };
  }
}

export function verifyApprovalRawHash(bytes: Uint8Array, expectedSha256: string): { ok: true; sha256: string } | { ok: false; reason: string; sha256: string } {
  const sha256 = sha256Hex(bytes);
  if (!sha256Equal(sha256, expectedSha256)) return { ok: false, reason: "approval_sha256_mismatch", sha256 };
  return { ok: true, sha256 };
}

export function parseRecoveryApprovalBase(
  raw: unknown,
  expectedKind: string,
  mode: SafeEntryMode,
): { ok: true; approval: RecoveryApprovalBase } | { ok: false; reason: string } {
  const root = asRecord(raw);
  if (!root) return { ok: false, reason: "approval_manifest_invalid" };
  const targetRaw = asRecord(root.target);
  if (!targetRaw) return { ok: false, reason: "approval_target_required" };
  const approval: RecoveryApprovalBase = {
    kind: requiredText(root.kind),
    window_start: requiredText(root.window_start),
    window_end: requiredText(root.window_end),
    org_id: requiredText(root.org_id),
    code_sha: requiredText(root.code_sha).toLowerCase(),
    plan_sha256: requiredText(root.plan_sha256).toLowerCase(),
    deployment_anchor: requiredText(root.deployment_anchor),
    recipient: requiredText(root.recipient).toLowerCase(),
    target: {
      project: requiredText(targetRaw.project),
      branch: requiredText(targetRaw.branch),
      endpoint: requiredText(targetRaw.endpoint),
      database: requiredText(targetRaw.database),
      role: requiredText(targetRaw.role),
    },
  };
  if (approval.kind !== expectedKind) return { ok: false, reason: "approval_kind_mismatch" };
  if (approval.org_id !== STAGE2C_ORG_ID) return { ok: false, reason: "org_mismatch" };
  if (!approval.window_start || !approval.window_end) return { ok: false, reason: "approval_window_required" };
  if (!Number.isFinite(Date.parse(approval.window_start)) || !Number.isFinite(Date.parse(approval.window_end))) {
    return { ok: false, reason: "approval_window_malformed" };
  }
  if (!FULL_CODE_SHA.test(approval.code_sha)) return { ok: false, reason: "approval_code_sha_required" };
  if (!SHA256_HEX.test(approval.plan_sha256)) return { ok: false, reason: "approval_plan_sha256_mismatch" };
  if (!approval.deployment_anchor) return { ok: false, reason: "deployment_anchor_required" };
  if (approval.recipient !== "zhuyubskl@gmail.com") return { ok: false, reason: "synthetic_recipient_required" };
  for (const key of ["project", "branch", "endpoint", "database", "role"] as const) {
    if (!approval.target[key]) return { ok: false, reason: mode === "production" ? "empty_production_metadata_rejected" : "approval_target_incomplete" };
  }
  if (mode === "production") {
    if (
      approval.target.project !== PRODUCTION_SAFE_ENTRY_TARGET.project
      || approval.target.branch !== PRODUCTION_SAFE_ENTRY_TARGET.branch
      || approval.target.endpoint !== PRODUCTION_SAFE_ENTRY_TARGET.endpoint
      || approval.target.database !== PRODUCTION_SAFE_ENTRY_TARGET.database
      || approval.target.role !== PRODUCTION_SAFE_ENTRY_TARGET.role
    ) {
      return { ok: false, reason: "production_target_mismatch" };
    }
  }
  return { ok: true, approval };
}

export function prepareRecoveryConnect(input: {
  approvalBytes: Uint8Array;
  approvalSha256: string;
  databaseUrl: string;
  mode: SafeEntryMode;
  expectedCodeSha: string;
  expectedKind: string;
  now?: Date;
}): { ok: true; sha256: string; approval: RecoveryApprovalBase; url: URL; raw: unknown } | { ok: false; reason: string; sha256: string } {
  const hashed = verifyApprovalRawHash(input.approvalBytes, input.approvalSha256);
  if (!hashed.ok) return hashed;
  const tree = inspectExecutingCodeTree({ mode: input.mode });
  if (!tree.ok) return { ok: false, reason: tree.reason, sha256: hashed.sha256 };
  if (tree.sha !== input.expectedCodeSha.trim().toLowerCase()) {
    return { ok: false, reason: "approval_code_sha_mismatch", sha256: hashed.sha256 };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(input.approvalBytes).toString("utf8"));
  } catch {
    return { ok: false, reason: "approval_manifest_invalid", sha256: hashed.sha256 };
  }
  const approval = parseRecoveryApprovalBase(parsed, input.expectedKind, input.mode);
  if (!approval.ok) return { ok: false, reason: approval.reason, sha256: hashed.sha256 };
  if (approval.approval.code_sha !== tree.sha) {
    return { ok: false, reason: "approval_code_sha_mismatch", sha256: hashed.sha256 };
  }
  const window = assertApprovalWindowOpen({
    now: input.now ?? new Date(),
    windowStart: approval.approval.window_start,
    windowEnd: approval.approval.window_end,
  });
  if (!window.ok) return { ok: false, reason: window.reason, sha256: hashed.sha256 };
  const url = parseSafeEntryDatabaseUrl(input.databaseUrl);
  if (!url.ok) return { ok: false, reason: url.reason, sha256: hashed.sha256 };
  const mapped = assertControlPlaneMapping({ url: url.url, approved: approval.approval.target, mode: input.mode });
  if (!mapped.ok) return { ok: false, reason: mapped.reason, sha256: hashed.sha256 };
  return { ok: true, sha256: hashed.sha256, approval: approval.approval, url: url.url, raw: parsed };
}

export async function assertRecoveryDatabaseReady(input: {
  query: Query;
  approval: RecoveryApprovalBase;
  mode: SafeEntryMode;
  mappedEndpoint: string;
}): Promise<{ ok: true; fingerprints: Record<string, string>; counts: Record<string, number>; schemaFingerprint: string } | { ok: false; reason: string }> {
  const live = await readLiveDatabaseIdentity(input.query);
  const identity = assertApprovedDatabaseIdentity({
    live,
    approved: input.approval.target,
    mode: input.mode,
    mappedEndpoint: input.mappedEndpoint,
  });
  if (!identity.ok) return identity;
  if (!(await detectStage1SchemaReady(input.query))) return { ok: false, reason: "schema_068_required" };
  if (!(await detectStage2cdRecoverySchemaReady(input.query))) return { ok: false, reason: "schema_069_required" };
  if (input.mode === "production" && !(await detectAdmissionSchemaReady(input.query))) {
    return { ok: false, reason: "schema_070_required" };
  }
  const migrations = await assertMigrationChecksumIntegrity({ query: input.query, mode: input.mode });
  if (!migrations.ok) return migrations;
  try {
    const fingerprints = await fingerprintProductionTables(input.query);
    const counts = await countRealProductionRows(input.query);
    const schemaFingerprint = await fingerprintSafeEntrySchema(input.query);
    return { ok: true, fingerprints, counts, schemaFingerprint };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "fingerprint_missing" };
  }
}

export { endpointFromHostname };
