/**
 * Production Safe-Entry Seeder library.
 * CLI-only. Zero HTTP write route. Default-OFF. UNAPPROVED — offline ready only.
 * Never infers target identity from a URL substring. Never alters 068.
 */
import { execFileSync } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "@/lib/jobs/queries";
import { publishAuthoritativeInvoicePdfs, sourceStoreKey } from "@/lib/platform/gmail-production/source-record";
import { buildStage2cFixtures, type Stage2cFixture } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { detectStage1SchemaReady } from "@/lib/platform/gmail-production/schema-ready";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { queryTransactionRunner, runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import {
  computeMigrationChecksum,
  defaultMigrationsDirectory,
  isMigrationId,
} from "@/lib/platform/migrations/ledger";
import {
  STAGE2C_ORG_ID,
  STAGE2C_PINNED_FIXTURES,
  STAGE2C_SYNTHETIC_INVOICE_NUMBERS,
  STAGE2_PROBE_RECIPIENT,
  SQL_SESSION_INVOICE_NUMBER,
  SQL_SESSION_JOB_ID,
  SQL_SESSION_NOTION_ID,
} from "@/lib/platform/invoices/synthetic-isolation";

export const FORBIDDEN_NEON_BRANCH_ID = "br-dry-field-a79cq56f";
export const PRODUCTION_SAFE_ENTRY_LOCK = "stage2c-production-safe-entry";
export const PRODUCTION_SAFE_ENTRY_KIND = "stage2c-production-safe-entry-approval";
export const STAGE2_SAFE_ENTRY_DATABASE_URL_ENV = "STAGE2_SAFE_ENTRY_DATABASE_URL";
export const STAGE2_SAFE_ENTRY_CODE_SHA_ENV = "STAGE2_SAFE_ENTRY_CODE_SHA";

export const PRODUCTION_SAFE_ENTRY_TARGET = {
  project: "holy-heart-67062063",
  branch: "br-soft-paper-a7pdzxfd",
  endpoint: "ep-floral-hill-a7fyjkwf",
  database: "neondb",
  role: "neondb_owner",
} as const;

export const PRODUCTION_SAFE_ENTRY_TABLES = [
  "jobs",
  "invoices",
  "billing_docs",
  "invoice_lifecycle_review",
  "invoice_published_pdf",
  "invoice_send_attachment",
  "email_outbox",
  "invoice_send_family_barrier",
  "invoice_gmail_send_attempt_ledger",
  "invoice_send_approval",
  "invoice_gmail_send_gate",
  "billing_events",
] as const;

export const PRODUCTION_SAFE_ENTRY_SCHEMA_OBJECTS = [
  "email_outbox",
  "schema_migrations",
  "invoice_lifecycle_review",
  "invoice_send_family_barrier",
  "invoice_gmail_send_gate",
  "invoice_published_pdf",
  "invoice_send_attachment",
] as const;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const FORBIDDEN_QUERY_KEYS = [
  "host",
  "hostaddr",
  "service",
  "passfile",
  "sslrootcert",
  "sslcert",
  "sslkey",
  "target_session_attrs",
  "options",
  "endpoint",
  "dbname",
  "port",
];
const CLOSED_REASONS = new Set([
  "cli_authorization_required",
  "approval_file_required",
  "approval_sha256_required",
  "approval_file_unreadable",
  "approval_sha256_mismatch",
  "approval_manifest_invalid",
  "approval_kind_mismatch",
  "approval_target_required",
  "approval_target_incomplete",
  "approval_fixtures_required",
  "approval_fixture_not_pinned",
  "approval_fixture_identity_mismatch",
  "approval_fixture_hash_malformed",
  "approval_window_required",
  "approval_window_malformed",
  "approval_window_not_open",
  "approval_window_expired",
  "approval_code_sha_required",
  "approval_code_sha_mismatch",
  "production_tls_required",
  "production_tls_verification_required",
  "production_pooler_host_rejected",
  "production_port_rejected",
  "production_role_rejected",
  "production_protocol_rejected",
  "missing_endpoint_id",
  "dirty_worktree_rejected",
  "git_checkout_unavailable",
  "env_code_sha_spoof_rejected",
  "migration_checksum_mismatch",
  "migration_file_missing",
  "migration_068_unrecorded",
  "migration_ledger_incomplete",
  "migration_ledger_unexpected",
  "migration_ledger_unavailable",
  "schema_074_requires_073",
  "schema_074_incomplete",
  "schema_074_ledger_mismatch",
  "schema_077_requires_076",
  "schema_077_incomplete",
  "schema_077_ledger_mismatch",
  "schema_076_requires_074",
  "schema_076_incomplete",
  "schema_076_ledger_mismatch",
  "approval_plan_sha256_mismatch",
  "org_mismatch",
  "database_url_required",
  "database_url_invalid",
  "database_url_query_override_refused",
  "database_url_host_override_refused",
  "argv_database_url_forbidden",
  "isolated_test_mode_required",
  "production_mode_required",
  "local_postgres_required",
  "production_target_mismatch",
  "forbidden_branch_rejected",
  "forbidden_endpoint_rejected",
  "empty_production_metadata_rejected",
  "database_identity_mismatch",
  "database_identity_unavailable",
  "stage1_schema_absent",
  "jobs_inactive_column_absent",
  "schema_fingerprint_missing",
  "fixture_not_pinned",
  "fixture_hash_mismatch",
  "partial_or_conflicting_record",
  "real_record_collision",
  "pinned_field_mismatch",
  "attachment_bytes_mismatch",
  "lifecycle_mismatch",
  "billing_docs_job_conflict",
  "published_pdf_mismatch",
  "synthetic_isolation_failed",
  "preflight_fingerprint_raced",
  "real_row_fingerprint_drift",
  "real_row_count_drift",
  "fingerprint_missing",
  "injected_seed_fault",
  "billing_doc_insert_failed",
  "published_hash_mismatch",
  "receipt_secret_leak",
  "commit_unknown",
  "db_clock_unavailable",
  "seed_failed",
  "transaction_timeout",
]);

export type SafeEntryMode = "production" | "isolated";

export type ProductionSafeEntryTarget = {
  project: string;
  branch: string;
  endpoint: string;
  database: string;
  role: string;
};

export type ProductionSafeEntryFixturePin = {
  invoice_number: string;
  business: string;
  job_id: string;
  notion_id: string;
  org_id: string;
  tax_sha256: string;
  companion_sha256: string;
};

export type ProductionSafeEntryApproval = {
  kind: string;
  window_start: string;
  window_end: string;
  org_id: string;
  code_sha: string;
  plan_sha256: string;
  target: ProductionSafeEntryTarget;
  fixtures: ProductionSafeEntryFixturePin[];
};

export type LiveDatabaseIdentity = ProductionSafeEntryTarget & {
  serverAddr: string;
  endpointId: string;
};

export const PRODUCTION_NEON_HOST = "ep-floral-hill-a7fyjkwf.ap-southeast-2.aws.neon.tech";
export const PRODUCTION_NEON_POOLER_HOST = "ep-floral-hill-a7fyjkwf-pooler.ap-southeast-2.aws.neon.tech";

export type ProductionSafeEntryReceipt = {
  ok: boolean;
  status: "ok" | "rejected" | "unknown";
  wrote: boolean | null;
  idempotent: boolean;
  reason: string;
  approvalSha256: string;
  window: { start: string; end: string } | null;
  target: ProductionSafeEntryTarget | null;
  fixtures: Array<{
    invoiceNumber: string;
    business: string;
    taxSha256: string;
    companionSha256: string;
    idempotent: boolean;
  }>;
  fingerprints: { before: Record<string, string>; after: Record<string, string> } | null;
  rowCounts: { before: Record<string, number>; after: Record<string, number> } | null;
  schemaFingerprint: string | null;
  note: string;
};

const SECRET_LEAK = /postgres(?:ql)?:\/\/|password|secret|refresh_token|client_secret|Bearer\s+[A-Za-z0-9._-]+/i;
const SHA256_HEX = /^[a-f0-9]{64}$/;
const FULL_CODE_SHA = /^[a-f0-9]{40}$/;
export const STAGE1_PRODUCTION_GMAIL_MIGRATION_ID = "068_phase9b2_stage1_production_gmail.sql";
/**
 * Exact production `platform.schema_migrations` whitelist. Stage 2C isolated
 * rehearsal applies these seven files; production mode fails closed unless the
 * recorded ledger is this set and only this set.
 */
export const STAGE2CD_SESSION_RECOVERY_MIGRATION_ID = "069_phase9b2_stage2cd_session_recovery.sql";
export const PRODUCTION_SCHEMA_MIGRATION_WHITELIST_PRE_069 = [
  "056_email_outbox_invoice_lifecycle.sql",
  "063_schema_migration_ledger.sql",
  "064_invoice_lifecycle_backfill_audit.sql",
  "065_invoice_lifecycle_backfill.sql",
  "066_invoice_lifecycle_atomic_write.sql",
  "067_a9b2_gmail_anti_duplication.sql",
  "068_phase9b2_stage1_production_gmail.sql",
] as const;
export const STAGE2CD_PRODUCTION_ADMISSION_MIGRATION_ID = "070_phase9b2_stage2cd_production_admission.sql";
export const PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_069 = [
  ...PRODUCTION_SCHEMA_MIGRATION_WHITELIST_PRE_069,
  "069_phase9b2_stage2cd_session_recovery.sql",
] as const;
export const PRODUCTION_SCHEMA_MIGRATION_WHITELIST = [
  ...PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_069,
  "070_phase9b2_stage2cd_production_admission.sql",
] as const;
export const PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_071 = [...PRODUCTION_SCHEMA_MIGRATION_WHITELIST, "071_a11_link_persistence.sql"] as const;
export const PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_072 = [...PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_071, "072_a11b_formal_quote_pdf.sql"] as const;
export const PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_073 = [...PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_072, "073_a12_workbench_persistence.sql"] as const;
export const PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_074 = [...PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_073, "074_n2_authority_registry.sql"] as const;
export const PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_076 = [...PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_074, "076_job_report_field_drafts.sql"] as const;
export const PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_077 = [...PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_076, "077_service_price_library.sql"] as const;
const REJECTED_TLS_MODES = new Set(["disable", "allow", "prefer", "require", "verify-ca"]);

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function sha256Equal(left: string, right: string): boolean {
  const a = left.trim().toLowerCase();
  const b = right.trim().toLowerCase();
  if (!SHA256_HEX.test(a) || !SHA256_HEX.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

export function receiptContainsSecrets(receipt: unknown): boolean {
  return SECRET_LEAK.test(JSON.stringify(receipt));
}

export function closedSafeEntryReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : "";
  if (CLOSED_REASONS.has(raw)) return raw;
  if (/timeout|canceling statement/i.test(raw)) return "transaction_timeout";
  return "seed_failed";
}

export function planSha256ForFixtures(fixtures: Array<{ invoiceNumber: string; taxSha256: string; companionSha256: string }>): string {
  return sha256Hex(fixtures.map((fixture) => `${fixture.invoiceNumber}|${fixture.taxSha256}|${fixture.companionSha256}`).sort().join("\n"));
}

function emptyReceipt(reason: string, approvalSha256 = "", status: "rejected" | "unknown" = "rejected"): ProductionSafeEntryReceipt {
  return {
    ok: false,
    status,
    wrote: status === "unknown" ? null : false,
    idempotent: false,
    reason,
    approvalSha256,
    window: null,
    target: null,
    fixtures: [],
    fingerprints: null,
    rowCounts: null,
    schemaFingerprint: null,
    note: "UNAPPROVED — offline ready only",
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function requiredText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function parseProductionSafeEntryApproval(
  raw: unknown,
  mode: SafeEntryMode,
): { ok: true; approval: ProductionSafeEntryApproval } | { ok: false; reason: string } {
  const root = asRecord(raw);
  if (!root) return { ok: false, reason: "approval_manifest_invalid" };
  const targetRaw = asRecord(root.target);
  if (!targetRaw) return { ok: false, reason: "approval_target_required" };
  const fixturesRaw = Array.isArray(root.fixtures) ? root.fixtures : null;
  if (!fixturesRaw || fixturesRaw.length !== 2) return { ok: false, reason: "approval_fixtures_required" };
  const fixtures: ProductionSafeEntryFixturePin[] = [];
  for (const item of fixturesRaw) {
    const row = asRecord(item);
    if (!row) return { ok: false, reason: "approval_fixtures_required" };
    fixtures.push({
      invoice_number: requiredText(row.invoice_number),
      business: requiredText(row.business),
      job_id: requiredText(row.job_id),
      notion_id: requiredText(row.notion_id),
      org_id: requiredText(row.org_id),
      tax_sha256: requiredText(row.tax_sha256).toLowerCase(),
      companion_sha256: requiredText(row.companion_sha256).toLowerCase(),
    });
  }
  const approval: ProductionSafeEntryApproval = {
    kind: requiredText(root.kind),
    window_start: requiredText(root.window_start),
    window_end: requiredText(root.window_end),
    org_id: requiredText(root.org_id),
    code_sha: requiredText(root.code_sha).toLowerCase(),
    plan_sha256: requiredText(root.plan_sha256).toLowerCase(),
    target: {
      project: requiredText(targetRaw.project),
      branch: requiredText(targetRaw.branch),
      endpoint: requiredText(targetRaw.endpoint),
      database: requiredText(targetRaw.database),
      role: requiredText(targetRaw.role),
    },
    fixtures,
  };
  if (approval.kind !== PRODUCTION_SAFE_ENTRY_KIND) return { ok: false, reason: "approval_kind_mismatch" };
  if (approval.org_id !== STAGE2C_ORG_ID) return { ok: false, reason: "org_mismatch" };
  if (!approval.window_start || !approval.window_end) return { ok: false, reason: "approval_window_required" };
  if (!Number.isFinite(Date.parse(approval.window_start)) || !Number.isFinite(Date.parse(approval.window_end))) {
    return { ok: false, reason: "approval_window_malformed" };
  }
  if (Date.parse(approval.window_end) <= Date.parse(approval.window_start)) {
    return { ok: false, reason: "approval_window_malformed" };
  }
  if (!FULL_CODE_SHA.test(approval.code_sha)) return { ok: false, reason: "approval_code_sha_required" };
  if (!SHA256_HEX.test(approval.plan_sha256)) return { ok: false, reason: "approval_plan_sha256_mismatch" };
  for (const key of ["project", "branch", "endpoint", "database", "role"] as const) {
    if (!approval.target[key]) {
      return { ok: false, reason: mode === "production" ? "empty_production_metadata_rejected" : "approval_target_incomplete" };
    }
  }
  if (approval.target.branch === FORBIDDEN_NEON_BRANCH_ID) return { ok: false, reason: "forbidden_branch_rejected" };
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
  const pinned = new Map(STAGE2C_PINNED_FIXTURES.map((fixture) => [fixture.invoiceNumber, fixture]));
  for (const fixture of fixtures) {
    const expected = pinned.get(fixture.invoice_number as typeof STAGE2C_SYNTHETIC_INVOICE_NUMBERS[number]);
    if (!expected) return { ok: false, reason: "approval_fixture_not_pinned" };
    if (fixture.business !== expected.business || fixture.job_id !== expected.jobId || fixture.notion_id !== expected.notionId || fixture.org_id !== expected.orgId) {
      return { ok: false, reason: "approval_fixture_identity_mismatch" };
    }
    if (!SHA256_HEX.test(fixture.tax_sha256) || !SHA256_HEX.test(fixture.companion_sha256)) {
      return { ok: false, reason: "approval_fixture_hash_malformed" };
    }
  }
  if (new Set(fixtures.map((fixture) => fixture.invoice_number)).size !== 2) {
    return { ok: false, reason: "approval_fixtures_required" };
  }
  return { ok: true, approval };
}

export function verifyApprovalManifestBytes(input: {
  bytes: Uint8Array;
  expectedSha256: string;
  mode: SafeEntryMode;
}): { ok: true; sha256: string; approval: ProductionSafeEntryApproval } | { ok: false; reason: string; sha256: string } {
  const sha256 = sha256Hex(input.bytes);
  if (!sha256Equal(sha256, input.expectedSha256)) {
    return { ok: false, reason: "approval_sha256_mismatch", sha256 };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(input.bytes).toString("utf8"));
  } catch {
    return { ok: false, reason: "approval_manifest_invalid", sha256 };
  }
  const approval = parseProductionSafeEntryApproval(parsed, input.mode);
  if (!approval.ok) return { ok: false, reason: approval.reason, sha256 };
  return { ok: true, sha256, approval: approval.approval };
}

export function parseSafeEntryDatabaseUrl(databaseUrl: string): { ok: true; url: URL } | { ok: false; reason: string } {
  const raw = databaseUrl.trim();
  if (!raw) return { ok: false, reason: "database_url_required" };
  if (raw.includes(",") || /hostaddr=/i.test(raw) || /(?:\?|&)host=/i.test(raw) || /(?:\?|&)options=/i.test(raw) || /(?:\?|&)endpoint=/i.test(raw)) {
    return { ok: false, reason: "database_url_query_override_refused" };
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: "database_url_invalid" };
  }
  if (parsed.hostname.includes(",")) return { ok: false, reason: "database_url_host_override_refused" };
  for (const key of parsed.searchParams.keys()) {
    if (FORBIDDEN_QUERY_KEYS.includes(key.trim().toLowerCase())) {
      return { ok: false, reason: "database_url_query_override_refused" };
    }
  }
  const lowered = raw.toLowerCase();
  if (lowered.includes(FORBIDDEN_NEON_BRANCH_ID)) return { ok: false, reason: "forbidden_branch_rejected" };
  return { ok: true, url: parsed };
}

export function endpointFromHostname(hostname: string): string {
  const host = hostname.trim().toLowerCase();
  if (host === PRODUCTION_NEON_HOST) {
    return PRODUCTION_SAFE_ENTRY_TARGET.endpoint;
  }
  return host;
}

export type SafeEntryGitDeps = {
  readHeadSha?: () => string;
  readPorcelain?: () => string;
  env?: Record<string, string | undefined>;
};

function defaultReadHeadSha(): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim().toLowerCase();
}

function defaultReadPorcelain(): string {
  return execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" });
}

export function readGitWorktreePorcelain(deps: SafeEntryGitDeps = {}): string {
  if (typeof deps.readPorcelain === "function") return deps.readPorcelain();
  return defaultReadPorcelain();
}

export function assertCleanGitCheckout(porcelain: string): { ok: true } | { ok: false; reason: string } {
  if (porcelain.trim() !== "") return { ok: false, reason: "dirty_worktree_rejected" };
  return { ok: true };
}

export function readExecutingCodeSha(deps: SafeEntryGitDeps = {}): string {
  try {
    const gitSha = (deps.readHeadSha ? deps.readHeadSha() : defaultReadHeadSha()).trim().toLowerCase();
    if (FULL_CODE_SHA.test(gitSha)) return gitSha;
  } catch {
    return "";
  }
  return "";
}

export function inspectExecutingCodeTree(input: {
  mode: SafeEntryMode;
  deps?: SafeEntryGitDeps;
}): { ok: true; sha: string } | { ok: false; reason: string } {
  const deps = input.deps ?? {};
  let porcelain = "";
  try {
    porcelain = readGitWorktreePorcelain(deps);
  } catch {
    return { ok: false, reason: "git_checkout_unavailable" };
  }
  const clean = assertCleanGitCheckout(porcelain);
  if (!clean.ok) return clean;
  const sha = readExecutingCodeSha(deps);
  if (!sha) return { ok: false, reason: "git_checkout_unavailable" };
  return { ok: true, sha };
}

export function productionTlsModeAllowed(sslmode: string): boolean {
  return sslmode.trim().toLowerCase() === "verify-full";
}

export function productionSafeEntryPgSsl(): { rejectUnauthorized: true } {
  return { rejectUnauthorized: true };
}

export async function assertMigrationChecksumIntegrity(input: {
  query: Query;
  mode: SafeEntryMode;
  migrationsDirectory?: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const directory = input.migrationsDirectory ?? defaultMigrationsDirectory();
  let recorded: Array<{ migration_id: string; checksum: string }>;
  try {
    recorded = await input.query<{ migration_id: string; checksum: string }>(
      `SELECT migration_id, checksum FROM platform.schema_migrations ORDER BY migration_id`,
    );
  } catch {
    return { ok: false, reason: input.mode === "production" ? "migration_ledger_unavailable" : "migration_ledger_unavailable" };
  }
  if (input.mode === "production" && recorded.length === 0) {
    return { ok: false, reason: "migration_068_unrecorded" };
  }
  if (input.mode === "isolated" && recorded.length === 0) {
    return { ok: true };
  }
  const recordedIds = new Set(recorded.map((row) => row.migration_id));
  if (input.mode === "production" && !recordedIds.has(STAGE1_PRODUCTION_GMAIL_MIGRATION_ID)) {
    return { ok: false, reason: "migration_068_unrecorded" };
  }
  for (const row of recorded) {
    const migrationId = (row.migration_id ?? "").trim();
    const recordedChecksum = (row.checksum ?? "").trim().toLowerCase();
    if (!isMigrationId(migrationId)) return { ok: false, reason: "migration_checksum_mismatch" };
    const filePath = join(directory, migrationId);
    if (!existsSync(filePath)) return { ok: false, reason: "migration_file_missing" };
    let fileChecksum = "";
    try {
      fileChecksum = computeMigrationChecksum(readFileSync(filePath));
    } catch {
      return { ok: false, reason: "migration_file_missing" };
    }
    if (recordedChecksum !== fileChecksum) return { ok: false, reason: "migration_checksum_mismatch" };
  }
  if (recordedIds.has(STAGE1_PRODUCTION_GMAIL_MIGRATION_ID)) {
    const filePath = join(directory, STAGE1_PRODUCTION_GMAIL_MIGRATION_ID);
    if (!existsSync(filePath)) return { ok: false, reason: "migration_file_missing" };
  }
  if (input.mode === "production") {
    const post070 = recordedIds.has(STAGE2CD_PRODUCTION_ADMISSION_MIGRATION_ID);
    const post069 = recordedIds.has(STAGE2CD_SESSION_RECOVERY_MIGRATION_ID);
    const post071 = recordedIds.has("071_a11_link_persistence.sql");
    const post072 = recordedIds.has("072_a11b_formal_quote_pdf.sql");
    const post073=recordedIds.has("073_a12_workbench_persistence.sql");
    const post074=recordedIds.has("074_n2_authority_registry.sql");
    const post076=recordedIds.has("076_job_report_field_drafts.sql");
    const post077=recordedIds.has("077_service_price_library.sql");
    const expectedList = post077?PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_077:post076?PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_076:post074?PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_074:post073?PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_073:post072 ? PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_072 : post071
      ? PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_071
      : post070
      ? PRODUCTION_SCHEMA_MIGRATION_WHITELIST
      : post069
        ? PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_069
        : PRODUCTION_SCHEMA_MIGRATION_WHITELIST_PRE_069;
    const expected = new Set<string>(expectedList);
    if (
      PRODUCTION_SCHEMA_MIGRATION_WHITELIST_PRE_069.length !== 7
      || PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_069.length !== 8
      || PRODUCTION_SCHEMA_MIGRATION_WHITELIST.length !== 9
    ) {
      return { ok: false, reason: "migration_ledger_incomplete" };
    }
    if (post070 && !post069) return { ok: false, reason: "schema_070_requires_069" };
    if(post077&&!post076)return {ok:false,reason:"schema_077_requires_076"};
    if(post076&&!post074)return {ok:false,reason:"schema_076_requires_074"};
    if(post074&&!post073)return {ok:false,reason:"schema_074_requires_073"};
    if(post073&&!post072)return {ok:false,reason:"schema_073_requires_072"};
    if (post072 && !post071) return {ok:false,reason:"schema_072_requires_071"};
    if (post071 && !post070) return {ok:false,reason:"schema_071_requires_070"};
    for (const migrationId of expectedList) {
      if (!existsSync(join(directory, migrationId))) return { ok: false, reason: "migration_file_missing" };
      if (!recordedIds.has(migrationId)) return { ok: false, reason: "migration_ledger_incomplete" };
    }
    for (const migrationId of recordedIds) {
      if (!expected.has(migrationId)) return { ok: false, reason: "migration_ledger_unexpected" };
    }
    if (recordedIds.size !== expected.size) return { ok: false, reason: "migration_ledger_incomplete" };
    const { detectStage2cdRecoverySchemaStatus, detectStage2cdRecoveryTriggersReady } = await import("@/lib/platform/gmail-production/schema-ready");
    const schema = await detectStage2cdRecoverySchemaStatus(input.query);
    if (post069) {
      if (schema !== "ready" || !(await detectStage2cdRecoveryTriggersReady(input.query))) {
        return { ok: false, reason: "schema_069_incomplete" };
      }
    } else if (schema !== "absent") {
      return { ok: false, reason: "schema_069_ledger_mismatch" };
    }
    const { detectAdmissionSchemaStatus, assertAdmissionLedgerConsistent } = await import("@/lib/platform/gmail-production/admission");
    const admission = await detectAdmissionSchemaStatus(input.query);
    if (post070 && admission !== "ready") return { ok: false, reason: "schema_070_incomplete" };
    if (!post070 && admission !== "absent") return { ok: false, reason: "schema_070_ledger_mismatch" };
    const consistent = await assertAdmissionLedgerConsistent(input.query);
    if (!consistent.ok) return consistent;
    if (post073) {
      // An additive N2 registry must not disable existing A9 safe-entry/recovery.
      // The exact 074 ledger and formal schema are required together; no broad
      // future-migration whitelist and no dependence on N2 runtime switches.
      try {
        if (post074) {
          const { n2FormalSchemaReady } = await import("@/lib/platform/cutover/n2-formal-schema");
          if (!await n2FormalSchemaReady(input.query)) return {ok:false,reason:"schema_074_incomplete"};
        } else {
          const rows=await input.query<{present:boolean}>(`SELECT EXISTS(SELECT 1 FROM unnest(ARRAY['job_source_authority','job_source_alias','job_source_authority_audit','job_calendar_historical_holds','job_source_automation_holds']) AS t(name) WHERE to_regclass('platform.'||name) IS NOT NULL) AS present`);
          if (rows.length!==1 || typeof rows[0]?.present!=="boolean") return {ok:false,reason:"schema_074_incomplete"};
          if (rows[0].present) return {ok:false,reason:"schema_074_ledger_mismatch"};
        }
      } catch { return {ok:false,reason:"schema_074_incomplete"}; }
    }
    if(post074){const {serviceLibrarySchemaStatus}=await import("@/lib/platform/service-catalogue/library-runtime");const library=await serviceLibrarySchemaStatus(input.query);if(post077&&library!=="ready")return {ok:false,reason:"schema_077_incomplete"};if(!post077&&library!=="absent")return {ok:false,reason:"schema_077_ledger_mismatch"};}
    if(post074){const {fieldDraftSchemaStatus}=await import("@/lib/platform/reports/plumbing/field-draft-schema");const fieldDraft=await fieldDraftSchemaStatus(input.query);if(post076&&fieldDraft!=="ready")return {ok:false,reason:"schema_076_incomplete"};if(!post076&&fieldDraft!=="absent")return {ok:false,reason:"schema_076_ledger_mismatch"};}
    if(post072){const {a12SchemaStatus}=await import("@/lib/platform/workbench/a12/schema");const a12=await a12SchemaStatus(input.query);if(post073&&a12!=="ready")return {ok:false,reason:"schema_073_incomplete"};if(!post073&&a12!=="absent")return {ok:false,reason:"schema_073_ledger_mismatch"};}
    if (post071 && !post072) {
      const [{exists:formalTable}={exists:true}]=await input.query<{exists:boolean}>("SELECT to_regclass('platform.quote_formal_pdfs') IS NOT NULL AS exists");
      if (formalTable) return {ok:false,reason:"schema_072_ledger_mismatch"};
    }
    if (post072) {
      const {formalPdfSchemaReady}=await import("@/lib/platform/quotes/online/formal-pdf/schema");
      if (!await formalPdfSchemaReady(input.query)) return {ok:false,reason:"schema_072_incomplete"};
    }
    if (post071) {
      const {detectA11LinkSchemaStatus}=await import("@/lib/platform/persistent-links/schema");
      if (await detectA11LinkSchemaStatus(input.query)!=="ready") return {ok:false,reason:"schema_071_incomplete"};
    }
  }
  return { ok: true };
}

export function assertControlPlaneMapping(input: {
  url: URL;
  approved: ProductionSafeEntryTarget;
  mode: SafeEntryMode;
}): { ok: true } | { ok: false; reason: string } {
  const host = input.url.hostname.trim().toLowerCase();
  if (host.includes(FORBIDDEN_NEON_BRANCH_ID) || input.approved.endpoint === FORBIDDEN_NEON_BRANCH_ID) {
    return { ok: false, reason: "forbidden_endpoint_rejected" };
  }
  if (input.mode === "isolated") {
    if (!LOCAL_HOSTS.has(host)) return { ok: false, reason: "local_postgres_required" };
    if (host.includes("neon")) return { ok: false, reason: "local_postgres_required" };
    return { ok: true };
  }
  if (input.url.protocol !== "postgres:" && input.url.protocol !== "postgresql:") {
    return { ok: false, reason: "production_protocol_rejected" };
  }
  if (host === PRODUCTION_NEON_POOLER_HOST || host.includes("-pooler.")) {
    return { ok: false, reason: "production_pooler_host_rejected" };
  }
  if (host !== PRODUCTION_NEON_HOST) {
    return { ok: false, reason: "forbidden_endpoint_rejected" };
  }
  if (input.approved.endpoint !== PRODUCTION_SAFE_ENTRY_TARGET.endpoint) return { ok: false, reason: "production_target_mismatch" };
  if (input.url.pathname.replace(/^\//, "") !== PRODUCTION_SAFE_ENTRY_TARGET.database) {
    return { ok: false, reason: "production_target_mismatch" };
  }
  const port = input.url.port || "5432";
  if (port !== "5432") return { ok: false, reason: "production_port_rejected" };
  if (decodeURIComponent(input.url.username) !== PRODUCTION_SAFE_ENTRY_TARGET.role) {
    return { ok: false, reason: "production_role_rejected" };
  }
  const sslmode = (input.url.searchParams.get("sslmode") ?? "").trim().toLowerCase();
  const ssl = (input.url.searchParams.get("ssl") ?? "").trim().toLowerCase();
  const rejectUnauthorized = (input.url.searchParams.get("rejectUnauthorized") ?? input.url.searchParams.get("rejectunauthorized") ?? "").trim().toLowerCase();
  if (!sslmode) return { ok: false, reason: "production_tls_required" };
  if (REJECTED_TLS_MODES.has(sslmode) || sslmode === "no-verify" || ssl === "no-verify") {
    return { ok: false, reason: "production_tls_verification_required" };
  }
  if (rejectUnauthorized === "false" || rejectUnauthorized === "0") {
    return { ok: false, reason: "production_tls_verification_required" };
  }
  if (!productionTlsModeAllowed(sslmode)) {
    return { ok: false, reason: "production_tls_verification_required" };
  }
  return { ok: true };
}

export function prepareSafeEntryConnect(input: {
  approvalBytes: Uint8Array;
  approvalSha256: string;
  databaseUrl: string;
  mode: SafeEntryMode;
  expectedCodeSha: string;
  now?: Date;
  git?: SafeEntryGitDeps;
}): { ok: true; sha256: string; approval: ProductionSafeEntryApproval; url: URL } | { ok: false; reason: string; sha256: string } {
  const sha256 = sha256Hex(input.approvalBytes);
  if (!sha256Equal(sha256, input.approvalSha256)) {
    return { ok: false, reason: "approval_sha256_mismatch", sha256 };
  }
  const tree = inspectExecutingCodeTree({ mode: input.mode, deps: input.git });
  if (!tree.ok) return { ok: false, reason: tree.reason, sha256 };
  const verified = verifyApprovalManifestBytes({
    bytes: input.approvalBytes,
    expectedSha256: input.approvalSha256,
    mode: input.mode,
  });
  if (!verified.ok) return verified;
  const actualSha = tree.sha;
  if (!FULL_CODE_SHA.test(verified.approval.code_sha) || verified.approval.code_sha !== actualSha) {
    return { ok: false, reason: "approval_code_sha_mismatch", sha256: verified.sha256 };
  }
  if (input.expectedCodeSha.trim() && input.expectedCodeSha.trim().toLowerCase() !== actualSha) {
    return { ok: false, reason: "approval_code_sha_mismatch", sha256: verified.sha256 };
  }
  if (input.mode === "production") {
    const env = input.git?.env ?? process.env;
    const envSha = (
      env.VERCEL_GIT_COMMIT_SHA
      || env.STAGE2_SAFE_ENTRY_TREE_SHA
      || env.STAGE2_SAFE_ENTRY_CODE_SHA
      || ""
    ).trim().toLowerCase();
    if (envSha && envSha !== actualSha) {
      return { ok: false, reason: "env_code_sha_spoof_rejected", sha256: verified.sha256 };
    }
  }
  const window = assertApprovalWindowOpen({
    now: input.now ?? new Date(),
    windowStart: verified.approval.window_start,
    windowEnd: verified.approval.window_end,
  });
  if (!window.ok) return { ok: false, reason: window.reason, sha256: verified.sha256 };
  const parsed = parseSafeEntryDatabaseUrl(input.databaseUrl);
  if (!parsed.ok) return { ok: false, reason: parsed.reason, sha256: verified.sha256 };
  const mapped = assertControlPlaneMapping({ url: parsed.url, approved: verified.approval.target, mode: input.mode });
  if (!mapped.ok) return { ok: false, reason: mapped.reason, sha256: verified.sha256 };
  return { ok: true, sha256: verified.sha256, approval: verified.approval, url: parsed.url };
}

export async function readLiveDatabaseIdentity(query: Query): Promise<LiveDatabaseIdentity> {
  const rows = await query<{
    database: string;
    role: string;
    server_addr: string | null;
    project: string | null;
    branch: string | null;
    endpoint_id: string | null;
  }>(
    `SELECT current_database() AS database,
            current_user AS role,
            inet_server_addr()::text AS server_addr,
            current_setting('neon.project_id', true) AS project,
            current_setting('neon.branch_id', true) AS branch,
            current_setting('neon.endpoint_id', true) AS endpoint_id`,
  );
  const row = rows[0];
  if (!row) throw new Error("database_identity_unavailable");
  const serverAddr = (row.server_addr ?? "").trim();
  const endpointId = (row.endpoint_id ?? "").trim();
  return {
    project: (row.project ?? "").trim(),
    branch: (row.branch ?? "").trim(),
    endpoint: endpointId || serverAddr || "local",
    database: (row.database ?? "").trim(),
    role: (row.role ?? "").trim(),
    serverAddr,
    endpointId,
  };
}

export function assertApprovedDatabaseIdentity(input: {
  live: LiveDatabaseIdentity;
  approved: ProductionSafeEntryTarget;
  mode: SafeEntryMode;
  mappedEndpoint: string;
}): { ok: true } | { ok: false; reason: string } {
  if (input.live.branch === FORBIDDEN_NEON_BRANCH_ID || input.approved.branch === FORBIDDEN_NEON_BRANCH_ID) {
    return { ok: false, reason: "forbidden_branch_rejected" };
  }
  if (input.mode === "production") {
    if (!input.live.project || !input.live.branch || !input.live.endpointId) {
      return { ok: false, reason: input.live.endpointId ? "empty_production_metadata_rejected" : "missing_endpoint_id" };
    }
    if (input.mappedEndpoint !== PRODUCTION_SAFE_ENTRY_TARGET.endpoint) {
      return { ok: false, reason: "forbidden_endpoint_rejected" };
    }
  }
  if (input.live.database !== input.approved.database) return { ok: false, reason: "database_identity_mismatch" };
  if (input.live.role !== input.approved.role) return { ok: false, reason: "database_identity_mismatch" };
  if (input.mode === "production") {
    if (input.live.project !== input.approved.project) return { ok: false, reason: "database_identity_mismatch" };
    if (input.live.branch !== input.approved.branch) return { ok: false, reason: "database_identity_mismatch" };
    if (input.live.endpointId !== input.approved.endpoint || input.mappedEndpoint !== input.approved.endpoint) {
      return { ok: false, reason: "database_identity_mismatch" };
    }
  } else {
    if (input.live.project && input.live.project !== input.approved.project) return { ok: false, reason: "database_identity_mismatch" };
    if (input.live.branch && input.live.branch !== input.approved.branch) return { ok: false, reason: "database_identity_mismatch" };
    if (input.approved.project !== (input.live.project || input.approved.project)) return { ok: false, reason: "database_identity_mismatch" };
    if (input.approved.branch !== (input.live.branch || input.approved.branch)) return { ok: false, reason: "database_identity_mismatch" };
    if (input.live.endpoint !== input.approved.endpoint && input.mappedEndpoint !== input.approved.endpoint) {
      return { ok: false, reason: "database_identity_mismatch" };
    }
  }
  return { ok: true };
}

export async function readDbClock(query: Query): Promise<Date> {
  const rows = await query<{ now: string | Date }>(`SELECT clock_timestamp() AS now`);
  const value = rows[0]?.now;
  if (value instanceof Date) return value;
  const parsed = Date.parse(String(value ?? ""));
  if (!Number.isFinite(parsed)) throw new Error("db_clock_unavailable");
  return new Date(parsed);
}

export function assertApprovalWindowOpen(input: {
  now: Date;
  windowStart: string;
  windowEnd: string;
}): { ok: true } | { ok: false; reason: string } {
  const start = Date.parse(input.windowStart);
  const end = Date.parse(input.windowEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return { ok: false, reason: "approval_window_malformed" };
  if (input.now.getTime() < start) return { ok: false, reason: "approval_window_not_open" };
  if (input.now.getTime() > end) return { ok: false, reason: "approval_window_expired" };
  return { ok: true };
}

function tableExcludeSql(table: string): string {
  const pins = STAGE2C_PINNED_FIXTURES;
  if (table === "jobs") {
    return `WHERE ${pins.map((pin) => `notion_id IS DISTINCT FROM '${pin.jobId}'`).join(" AND ")} AND NOT (coalesce(notion_id, '') ~ '${SQL_SESSION_JOB_ID}' AND coalesce(inactive, false) = true)`;
  }
  if (table === "invoices") {
    return `WHERE NOT (${pins.map((pin) => `(invoice_number IS NOT DISTINCT FROM '${pin.invoiceNumber}' AND notion_id IS NOT DISTINCT FROM '${pin.notionId}' AND job_id IS NOT DISTINCT FROM '${pin.jobId}' AND inactive IS TRUE)`).join(" OR ")}) AND NOT (coalesce(invoice_number, '') ~ '${SQL_SESSION_INVOICE_NUMBER}' AND coalesce(job_id, '') ~ '${SQL_SESSION_JOB_ID}' AND inactive IS TRUE)`;
  }
  if (table === "billing_docs") {
    return `WHERE NOT (${pins.map((pin) => `(number IS NOT DISTINCT FROM '${pin.invoiceNumber}' AND job_id IS NOT DISTINCT FROM '${pin.jobId}' AND is_test IS TRUE)`).join(" OR ")}) AND NOT (coalesce(number, '') ~ '${SQL_SESSION_INVOICE_NUMBER}' AND coalesce(job_id, '') ~ '${SQL_SESSION_JOB_ID}' AND is_test IS TRUE)`;
  }
  if (table === "invoice_lifecycle_review") {
    return `WHERE ${pins.map((pin) => `notion_id IS DISTINCT FROM '${pin.notionId}'`).join(" AND ")} AND NOT (coalesce(notion_id, '') ~ '${SQL_SESSION_NOTION_ID}')`;
  }
  if (table === "invoice_published_pdf") {
    return `WHERE NOT (${pins.map((pin) => `(invoice_number IS NOT DISTINCT FROM '${pin.invoiceNumber}')`).join(" OR ")}) AND NOT (coalesce(invoice_number, '') ~ '${SQL_SESSION_INVOICE_NUMBER}')`;
  }
  if (table === "invoice_send_attachment") {
    return `WHERE store_key IS NULL OR store_key NOT IN (
      SELECT 'source:' || id::text FROM platform.billing_docs
       WHERE (number IS NOT DISTINCT FROM 'TEST_INV_S901' AND job_id IS NOT DISTINCT FROM 'stage2c-synthetic-emoro' AND is_test IS TRUE)
          OR (number IS NOT DISTINCT FROM 'TEST_INV_S902' AND job_id IS NOT DISTINCT FROM 'stage2c-synthetic-emporo' AND is_test IS TRUE)
          OR (coalesce(number, '') ~ '${SQL_SESSION_INVOICE_NUMBER}' AND coalesce(job_id, '') ~ '${SQL_SESSION_JOB_ID}' AND is_test IS TRUE)
    )`;
  }
  return "";
}

export async function fingerprintProductionTables(query: Query): Promise<Record<string, string>> {
  const fingerprints: Record<string, string> = {};
  for (const table of PRODUCTION_SAFE_ENTRY_TABLES) {
    const rows = await query<{ fp: string | null }>(
      `SELECT md5(coalesce(string_agg(md5(to_jsonb(t)::text), '' ORDER BY md5(to_jsonb(t)::text)), '')) AS fp
         FROM platform.${table} t ${tableExcludeSql(table)}`,
    );
    const fp = rows[0]?.fp ?? "";
    if (!fp) throw new Error("fingerprint_missing");
    fingerprints[table] = fp;
  }
  return fingerprints;
}

export async function countRealProductionRows(query: Query): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of PRODUCTION_SAFE_ENTRY_TABLES) {
    const rows = await query<{ n: string | number }>(
      `SELECT count(*)::int AS n FROM platform.${table} t ${tableExcludeSql(table)}`,
    );
    counts[table] = Number(rows[0]?.n ?? -1);
    if (!Number.isInteger(counts[table]) || counts[table]! < 0) throw new Error("fingerprint_missing");
  }
  return counts;
}

export async function fingerprintSafeEntrySchema(query: Query): Promise<string> {
  const present = await query<{ n: string | number }>(
    `SELECT count(*)::int AS n
       FROM unnest($1::text[]) AS expected(name)
      WHERE to_regclass('platform.' || expected.name) IS NOT NULL`,
    [[...PRODUCTION_SAFE_ENTRY_SCHEMA_OBJECTS]],
  );
  if (Number(present[0]?.n ?? 0) !== PRODUCTION_SAFE_ENTRY_SCHEMA_OBJECTS.length) {
    throw new Error("schema_fingerprint_missing");
  }
  const rows = await query<{ fp: string | null }>(
    `SELECT md5(coalesce(string_agg(table_name || '.' || column_name || ':' || data_type, ',' ORDER BY table_name, column_name), '')) AS fp
       FROM information_schema.columns
      WHERE table_schema = 'platform'
        AND table_name = ANY($1::text[])`,
    [[...PRODUCTION_SAFE_ENTRY_TABLES, "schema_migrations"]],
  );
  const fp = rows[0]?.fp ?? "";
  if (!fp) throw new Error("schema_fingerprint_missing");
  return fp;
}

export function fingerprintsMatch(before: Record<string, string>, after: Record<string, string>): boolean {
  return PRODUCTION_SAFE_ENTRY_TABLES.every((table) => Boolean(before[table]) && before[table] === after[table]);
}

async function jobsInactiveColumnPresent(query: Query): Promise<boolean> {
  const rows = await query<{ present: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'platform' AND table_name = 'jobs' AND column_name = 'inactive'
     ) AS present`,
  );
  return rows[0]?.present === true;
}

type ExistingFixtureState = {
  complete: boolean;
  conflict: boolean;
  reason: string;
};

function asBuffer(value: Buffer | Uint8Array | string | null | undefined): Buffer {
  if (!value) return Buffer.alloc(0);
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  return Buffer.from(value);
}

async function inspectExistingFixture(query: Query, fixture: Stage2cFixture, pin: ProductionSafeEntryFixturePin): Promise<ExistingFixtureState> {
  const jobs = await query<{ notion_id: string; business: string; inactive: boolean | null; status: string | null }>(
    `SELECT notion_id, business, inactive, status FROM platform.jobs WHERE notion_id = $1`,
    [fixture.jobId],
  );
  const invoices = await query<{ notion_id: string; inactive: boolean | null; business: string; job_id: string; invoice_number: string | null }>(
    `SELECT notion_id, inactive, business, job_id, invoice_number FROM platform.invoices WHERE invoice_number = $1 OR notion_id = $2`,
    [fixture.invoiceNumber, fixture.notionId],
  );
  const docs = await query<{ id: string; is_test: unknown; job_id: string; business: string; revision: number | string | null; number: string | null }>(
    `SELECT id::text AS id, is_test, job_id, business, revision, number FROM platform.billing_docs WHERE job_id = $1 OR number = $2`,
    [fixture.jobId, fixture.invoiceNumber],
  );
  const lifecycle = await query<{ notion_id: string; review_state: string; lifecycle_version: number | string }>(
    `SELECT notion_id, review_state, lifecycle_version FROM platform.invoice_lifecycle_review WHERE notion_id = $1`,
    [fixture.notionId],
  );
  const anyPresent = jobs.length > 0 || invoices.length > 0 || docs.length > 0 || lifecycle.length > 0;
  if (!anyPresent) return { complete: false, conflict: false, reason: "" };

  if (docs.length !== 1) return { complete: false, conflict: true, reason: "billing_docs_job_conflict" };
  const job = jobs[0];
  const invoice = invoices[0];
  const doc = docs[0];
  if (jobs.length !== 1 || invoices.length !== 1 || !invoice || !doc) {
    return { complete: false, conflict: true, reason: "partial_or_conflicting_record" };
  }
  if (invoice.inactive !== true || doc.is_test !== true) {
    return { complete: false, conflict: true, reason: "real_record_collision" };
  }
  if (lifecycle.length !== 1 || lifecycle[0]?.review_state !== "auto_mapped" || Number(lifecycle[0]?.lifecycle_version) !== 1) {
    return { complete: false, conflict: true, reason: "lifecycle_mismatch" };
  }
  const published = await query<{ invoice_id: string; invoice_number: string; live_version: string; tax_pdf_sha256: string; companion_pdf_sha256: string; business: string }>(
    `SELECT invoice_id, invoice_number, live_version, tax_pdf_sha256, companion_pdf_sha256, business
       FROM platform.invoice_published_pdf
      WHERE invoice_id = $1 OR invoice_number = $2`,
    [doc.id, fixture.invoiceNumber],
  );
  if (published.length !== 1 || published[0]?.invoice_id !== doc.id || published[0]?.invoice_number !== fixture.invoiceNumber) {
    return { complete: false, conflict: true, reason: "published_pdf_mismatch" };
  }
  const attachments = await query<{ business: string; kind: string; sha256: string; content: Buffer | Uint8Array }>(
    `SELECT business, kind, sha256, content FROM platform.invoice_send_attachment WHERE store_key = $1`,
    [sourceStoreKey(doc.id)],
  );
  if (attachments.length !== 2) return { complete: false, conflict: true, reason: "pinned_field_mismatch" };
  const tax = attachments.find((row) => row.kind === "tax_invoice");
  const companion = attachments.find((row) => row.kind === "companion");
  if (!tax || !companion || tax.business !== fixture.business || companion.business !== fixture.business) {
    return { complete: false, conflict: true, reason: "pinned_field_mismatch" };
  }
  const taxBytesSha = sha256PdfBytes(asBuffer(tax.content));
  const companionBytesSha = sha256PdfBytes(asBuffer(companion.content));
  if (taxBytesSha !== pin.tax_sha256 || companionBytesSha !== pin.companion_sha256) {
    return { complete: false, conflict: true, reason: "attachment_bytes_mismatch" };
  }
  const sendAs = productionSendAs(fixture.business);
  const revision = Number(doc.revision);
  const matches = job?.business === fixture.business
    && job?.inactive === true
    && job?.status === "Cancelled"
    && invoice.business === fixture.business
    && invoice.job_id === fixture.jobId
    && invoice.notion_id === fixture.notionId
    && invoice.invoice_number === fixture.invoiceNumber
    && doc.business === fixture.business
    && doc.job_id === fixture.jobId
    && doc.number === fixture.invoiceNumber
    && revision === 1
    && published[0]?.business === fixture.business
    && published[0]?.live_version === "1"
    && published[0]?.tax_pdf_sha256 === pin.tax_sha256
    && published[0]?.companion_pdf_sha256 === pin.companion_sha256
    && tax.sha256 === pin.tax_sha256
    && companion.sha256 === pin.companion_sha256
    && fixture.taxSha256 === pin.tax_sha256
    && fixture.companionSha256 === pin.companion_sha256
    && sendAs.orgId === STAGE2C_ORG_ID
    && STAGE2_PROBE_RECIPIENT === "zhuyubskl@gmail.com";
  if (!matches) return { complete: false, conflict: true, reason: "pinned_field_mismatch" };
  return { complete: true, conflict: false, reason: "" };
}

async function assertSyntheticIsolation(query: Query): Promise<{ ok: true } | { ok: false; reason: string }> {
  let attachmentCount = 0;
  for (const fixturePin of STAGE2C_PINNED_FIXTURES) {
    const built = (await buildStage2cFixtures()).find((item) => item.invoiceNumber === fixturePin.invoiceNumber);
    if (!built) return { ok: false, reason: "synthetic_isolation_failed" };
    const inspected = await inspectExistingFixture(query, built, {
      invoice_number: fixturePin.invoiceNumber,
      business: fixturePin.business,
      job_id: fixturePin.jobId,
      notion_id: fixturePin.notionId,
      org_id: fixturePin.orgId,
      tax_sha256: built.taxSha256,
      companion_sha256: built.companionSha256,
    });
    if (!inspected.complete) return { ok: false, reason: inspected.reason || "synthetic_isolation_failed" };
    attachmentCount += 2;
  }
  if (attachmentCount !== 4) return { ok: false, reason: "synthetic_isolation_failed" };
  return { ok: true };
}

async function insertFixture(query: Query, fixture: Stage2cFixture): Promise<void> {
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, inactive)
     VALUES ($1, $2, $3, 'has_contact', 'Cancelled', true)`,
    [fixture.jobId, fixture.business, `STAGE2C SYNTHETIC ${fixture.invoiceNumber}`],
  );
  const inserted = await query<{ id: string }>(
    `INSERT INTO platform.billing_docs (
       kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type,
       make_hook_used, created_by, note, sections
     ) VALUES ('invoice', $1, $2, true, false, $3, '', 1, 'issued', 'general', false, 'stage2c-production-safe-entry', $3, '{}'::jsonb)
     RETURNING id::text AS id`,
    [fixture.business, fixture.jobId, fixture.invoiceNumber],
  );
  const invoiceId = inserted[0]?.id;
  if (!invoiceId) throw new Error("billing_doc_insert_failed");
  await query(
    `INSERT INTO platform.invoices (
       notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive
     ) VALUES ($1, $2, $3, $4, 'Draft', 'general', 100.00, 'draft', 'not_sent', true)`,
    [fixture.notionId, fixture.business, fixture.invoiceNumber, fixture.jobId],
  );
  await query(
    `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen)
     VALUES ($1, 'auto_mapped', 1, 'Draft')`,
    [fixture.notionId],
  );
  const published = await publishAuthoritativeInvoicePdfs({
    query,
    business: fixture.business,
    invoiceId,
    invoiceNumber: fixture.invoiceNumber,
    liveVersion: "1",
    taxPdf: fixture.taxPdf,
    companionPdf: fixture.companionPdf,
  });
  if (!published.ok) throw new Error(published.reason);
  if (published.taxSha256 !== fixture.taxSha256 || published.companionSha256 !== fixture.companionSha256) {
    throw new Error("published_hash_mismatch");
  }
}

async function assertIdentityFirst(query: Query, input: {
  approval: ProductionSafeEntryApproval;
  mode: SafeEntryMode;
  mappedEndpoint: string;
}): Promise<LiveDatabaseIdentity> {
  const live = await readLiveDatabaseIdentity(query);
  const identity = assertApprovedDatabaseIdentity({
    live,
    approved: input.approval.target,
    mode: input.mode,
    mappedEndpoint: input.mappedEndpoint,
  });
  if (!identity.ok) throw new Error(identity.reason);
  return live;
}

export async function runProductionSafeEntrySeed(input: {
  query: Query;
  approvalBytes: Uint8Array;
  approvalSha256: string;
  authorized: boolean;
  mode?: SafeEntryMode;
  expectedCodeSha?: string;
  mappedEndpoint?: string;
  faultAfterFirstWrite?: boolean;
  now?: Date;
  git?: SafeEntryGitDeps;
  migrationsDirectory?: string;
}): Promise<ProductionSafeEntryReceipt> {
  if (input.authorized !== true) return emptyReceipt("cli_authorization_required");
  const mode = input.mode ?? "isolated";
  const rawSha256 = sha256Hex(input.approvalBytes);
  if (!sha256Equal(rawSha256, input.approvalSha256)) return emptyReceipt("approval_sha256_mismatch", rawSha256);
  const tree = inspectExecutingCodeTree({ mode, deps: input.git });
  if (!tree.ok) return emptyReceipt(tree.reason, rawSha256);
  const verified = verifyApprovalManifestBytes({
    bytes: input.approvalBytes,
    expectedSha256: input.approvalSha256,
    mode,
  });
  if (!verified.ok) return emptyReceipt(verified.reason, verified.sha256);
  const actualSha = tree.sha;
  if (!actualSha || verified.approval.code_sha !== actualSha) {
    return emptyReceipt(actualSha ? "approval_code_sha_mismatch" : "approval_code_sha_required", verified.sha256);
  }
  if (input.expectedCodeSha && input.expectedCodeSha.trim().toLowerCase() !== actualSha) {
    return emptyReceipt("approval_code_sha_mismatch", verified.sha256);
  }
  if (mode === "production") {
    const env = input.git?.env ?? process.env;
    const envSha = (
      env.VERCEL_GIT_COMMIT_SHA
      || env.STAGE2_SAFE_ENTRY_TREE_SHA
      || env.STAGE2_SAFE_ENTRY_CODE_SHA
      || ""
    ).trim().toLowerCase();
    if (envSha && envSha !== actualSha) {
      return emptyReceipt("env_code_sha_spoof_rejected", verified.sha256);
    }
  }

  const fixtures = await buildStage2cFixtures();
  const plan = planSha256ForFixtures(fixtures);
  if (verified.approval.plan_sha256 !== plan) return emptyReceipt("approval_plan_sha256_mismatch", verified.sha256);
  for (const pin of verified.approval.fixtures) {
    const built = fixtures.find((fixture) => fixture.invoiceNumber === pin.invoice_number);
    if (!built) return emptyReceipt("fixture_not_pinned", verified.sha256);
    if (built.taxSha256 !== pin.tax_sha256 || built.companionSha256 !== pin.companion_sha256) {
      return emptyReceipt("fixture_hash_mismatch", verified.sha256);
    }
  }

  const mappedEndpoint = input.mappedEndpoint ?? verified.approval.target.endpoint;
  try {
    await assertIdentityFirst(input.query, { approval: verified.approval, mode, mappedEndpoint });
  } catch (error) {
    return emptyReceipt(closedSafeEntryReason(error), verified.sha256);
  }

  if (!(await detectStage1SchemaReady(input.query))) return emptyReceipt("stage1_schema_absent", verified.sha256);
  if (!(await jobsInactiveColumnPresent(input.query))) return emptyReceipt("jobs_inactive_column_absent", verified.sha256);
  const migrations = await assertMigrationChecksumIntegrity({
    query: input.query,
    mode,
    migrationsDirectory: input.migrationsDirectory,
  });
  if (!migrations.ok) return emptyReceipt(migrations.reason, verified.sha256);

  let schemaFingerprint: string;
  try {
    schemaFingerprint = await fingerprintSafeEntrySchema(input.query);
  } catch (error) {
    return emptyReceipt(closedSafeEntryReason(error), verified.sha256);
  }

  let now: Date;
  try {
    now = await readDbClock(input.query);
  } catch {
    return emptyReceipt("db_clock_unavailable", verified.sha256);
  }
  const window = assertApprovalWindowOpen({
    now,
    windowStart: verified.approval.window_start,
    windowEnd: verified.approval.window_end,
  });
  if (!window.ok) return emptyReceipt(window.reason, verified.sha256);

  let beforePreflight: Record<string, string>;
  let countsPreflight: Record<string, number>;
  try {
    beforePreflight = await fingerprintProductionTables(input.query);
    countsPreflight = await countRealProductionRows(input.query);
  } catch (error) {
    return emptyReceipt(closedSafeEntryReason(error), verified.sha256);
  }

  if (!queryTransactionRunner(input.query)) return emptyReceipt("seed_failed", verified.sha256);

  let commitStarted = false;
  try {
    const result = await runQueryTransaction(input.query, async (tx) => {
      await tx(`SELECT pg_advisory_xact_lock(hashtext($1))`, [PRODUCTION_SAFE_ENTRY_LOCK]);
      await assertIdentityFirst(tx, { approval: verified.approval, mode, mappedEndpoint });
      const lockedNow = await readDbClock(tx);
      const lockedWindow = assertApprovalWindowOpen({
        now: lockedNow,
        windowStart: verified.approval.window_start,
        windowEnd: verified.approval.window_end,
      });
      if (!lockedWindow.ok) throw new Error(lockedWindow.reason);

      const before = await fingerprintProductionTables(tx);
      const countsBefore = await countRealProductionRows(tx);
      if (PRODUCTION_SAFE_ENTRY_TABLES.some((table) => beforePreflight[table] !== before[table])) {
        throw new Error("preflight_fingerprint_raced");
      }
      if (PRODUCTION_SAFE_ENTRY_TABLES.some((table) => countsPreflight[table] !== countsBefore[table])) {
        throw new Error("real_row_count_drift");
      }
      const lockedSchema = await fingerprintSafeEntrySchema(tx);
      if (lockedSchema !== schemaFingerprint) throw new Error("schema_fingerprint_missing");
      const lockedMigrations = await assertMigrationChecksumIntegrity({
        query: tx,
        mode,
        migrationsDirectory: input.migrationsDirectory,
      });
      if (!lockedMigrations.ok) throw new Error(lockedMigrations.reason);

      const inspections = [];
      for (const fixture of fixtures) {
        const pin = verified.approval.fixtures.find((item) => item.invoice_number === fixture.invoiceNumber)!;
        inspections.push({ fixture, pin, state: await inspectExistingFixture(tx, fixture, pin) });
      }
      if (inspections.some((item) => item.state.conflict)) {
        throw new Error(inspections.find((item) => item.state.conflict)?.state.reason || "partial_or_conflicting_record");
      }
      const completeCount = inspections.filter((item) => item.state.complete).length;
      if (completeCount === 1) throw new Error("partial_or_conflicting_record");

      const written = [];
      if (completeCount === 2) {
        written.push(...inspections.map((item) => ({
          invoiceNumber: item.fixture.invoiceNumber,
          business: item.fixture.business,
          taxSha256: item.fixture.taxSha256,
          companionSha256: item.fixture.companionSha256,
          idempotent: true,
        })));
      } else {
        let writes = 0;
        for (const item of inspections) {
          await insertFixture(tx, item.fixture);
          writes += 1;
          if (input.faultAfterFirstWrite === true && writes === 1) throw new Error("injected_seed_fault");
          written.push({
            invoiceNumber: item.fixture.invoiceNumber,
            business: item.fixture.business,
            taxSha256: item.fixture.taxSha256,
            companionSha256: item.fixture.companionSha256,
            idempotent: false,
          });
        }
      }

      const isolation = await assertSyntheticIsolation(tx);
      if (!isolation.ok) throw new Error(isolation.reason);
      const after = await fingerprintProductionTables(tx);
      const countsAfter = await countRealProductionRows(tx);
      if (!PRODUCTION_SAFE_ENTRY_TABLES.every((table) => before[table] === after[table])) {
        throw new Error("real_row_fingerprint_drift");
      }
      if (!PRODUCTION_SAFE_ENTRY_TABLES.every((table) => countsBefore[table] === countsAfter[table])) {
        throw new Error("real_row_count_drift");
      }
      const preCommitNow = await readDbClock(tx);
      const preCommitWindow = assertApprovalWindowOpen({
        now: preCommitNow,
        windowStart: verified.approval.window_start,
        windowEnd: verified.approval.window_end,
      });
      if (!preCommitWindow.ok) throw new Error(preCommitWindow.reason);

      const receipt: ProductionSafeEntryReceipt = {
        ok: true,
        status: "ok",
        wrote: completeCount === 2 ? false : true,
        idempotent: completeCount === 2,
        reason: "",
        approvalSha256: verified.sha256,
        window: { start: verified.approval.window_start, end: verified.approval.window_end },
        target: { ...verified.approval.target },
        fixtures: written,
        fingerprints: { before, after },
        rowCounts: { before: countsBefore, after: countsAfter },
        schemaFingerprint,
        note: "UNAPPROVED — offline ready only",
      };
      if (receiptContainsSecrets(receipt)) throw new Error("receipt_secret_leak");
      commitStarted = true;
      return receipt;
    });
    return result;
  } catch (error) {
    if (commitStarted) return emptyReceipt("commit_unknown", verified.sha256, "unknown");
    return emptyReceipt(closedSafeEntryReason(error), verified.sha256);
  }
}
