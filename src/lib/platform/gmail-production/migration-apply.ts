/**
 * Guarded single-transaction migration apply for 069/070.
 * Reuses production-safe-entry URL/target/identity checks.
 * Staged: 069 apply requires 069 absent; 070 apply requires 069 ready and 070 absent.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "@/lib/jobs/queries";
import { computeMigrationChecksum } from "@/lib/platform/migrations/ledger";
import {
  assertApprovedDatabaseIdentity,
  assertMigrationChecksumIntegrity,
  endpointFromHostname,
  fingerprintProductionTables,
  fingerprintSafeEntrySchema,
  parseSafeEntryDatabaseUrl,
  readLiveDatabaseIdentity,
  type SafeEntryMode,
} from "@/lib/platform/gmail-production/production-safe-entry";
import {
  prepareRecoveryConnect,
  readApprovalFileBytes,
  STAGE2CD_RECOVERY_DATABASE_URL_ENV,
} from "@/lib/platform/gmail-production/recovery-connect";
import { detectStage1SchemaReady, detectStage2cdRecoverySchemaReady, detectStage2cdRecoveryTriggersReady } from "@/lib/platform/gmail-production/schema-ready";
import { assertAdmissionSchemaReady, assertAdmissionWindowOnDbClock, detectAdmissionSchemaStatus } from "@/lib/platform/gmail-production/admission";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";

export const STAGE2CD_APPLY_069_KIND = "stage2cd-apply-069-approval";
export const STAGE2CD_APPLY_070_KIND = "stage2cd-apply-070-approval";

const CREDENTIAL_MARKERS = [/postgres(?:ql)?:\/\//i, /password=/i, /:[^:@/]+@/];

export function sanitizeApplyFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : "apply_failed";
  if (CREDENTIAL_MARKERS.some((marker) => marker.test(message))) return "apply_failed";
  if (/lock timeout|canceling statement due to lock timeout/i.test(message)) return "lock_timeout";
  return message.slice(0, 180);
}

function arg(argv: readonly string[], name: string): string {
  const index = argv.indexOf(name);
  if (index < 0) return "";
  return String(argv[index + 1] ?? "").trim();
}

async function assertLegacyPreconditions(query: Query): Promise<{ ok: true } | { ok: false; reason: string }> {
  const gates = await query<{ business: string; send_enabled: boolean; revoked: boolean }>(
    `SELECT business, send_enabled, revoked FROM platform.invoice_gmail_send_gate
      WHERE org_id = $1 AND business IN ('emoro', 'emporo')
      ORDER BY business
      FOR UPDATE`,
    [DEFAULT_ORG_ID],
  );
  if (gates.length !== 2 || gates.some((row) => row.send_enabled === true || row.revoked !== true)) {
    return { ok: false, reason: "legacy_gate_not_revoked" };
  }
  const inflight = await query<{ n: string | number }>(
    `SELECT count(*)::int AS n FROM platform.email_outbox WHERE status IN ('sending', 'unknown')`,
  );
  if (Number(inflight[0]?.n ?? -1) !== 0) return { ok: false, reason: "inflight_send_present" };
  const s901 = await query<{ status: string }>(
    `SELECT status FROM platform.email_outbox
      WHERE id = '144e4f05-af05-4be6-bf6b-92acbd3621dc'::uuid
      FOR UPDATE`,
  );
  const started = await query<{ http_post_started_at: string | Date | null }>(
    `SELECT http_post_started_at FROM platform.invoice_send_family_barrier
      WHERE outbox_id = '144e4f05-af05-4be6-bf6b-92acbd3621dc'::uuid
      FOR UPDATE`,
  );
  if (s901[0] && (s901[0].status === "sending" || s901[0].status === "unknown" || s901[0].status === "sent" || started[0]?.http_post_started_at)) {
    return { ok: false, reason: "legacy_s901_send_started" };
  }
  return { ok: true };
}

function fingerprintsEqual(left: Record<string, string>, right: Record<string, string>): boolean {
  const keys = Object.keys(left).sort();
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => left[key] === right[key]);
}

async function assert069Objects(query: Query): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!(await detectStage2cdRecoverySchemaReady(query))) return { ok: false, reason: "schema_069_incomplete" };
  if (!(await detectStage2cdRecoveryTriggersReady(query))) return { ok: false, reason: "schema_069_incomplete" };
  const constraint = await query<{ n: string | number }>(
    `SELECT count(*)::int AS n FROM pg_constraint
      WHERE conname = 'invoice_send_family_barrier_state_check'
        AND pg_get_constraintdef(oid) LIKE '%canceled%'`,
  );
  if (Number(constraint[0]?.n ?? 0) !== 1) return { ok: false, reason: "schema_069_incomplete" };
  const indexes = await query<{ n: string | number }>(
    `SELECT count(*)::int AS n FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'platform'
       AND c.relname = ANY($1::text[])`,
    [["invoice_gmail_controlled_session_run_id", "invoice_gmail_session_fixture_invoice", "invoice_gmail_void_audit_outbox"]],
  );
  if (Number(indexes[0]?.n ?? 0) !== 3) return { ok: false, reason: "schema_069_incomplete" };
  return { ok: true };
}

export async function runGuardedMigrationApply(input: {
  migration: "069" | "070";
  argv: readonly string[];
  env: Record<string, string | undefined>;
  connect: (url: string) => Promise<{
    query: Query;
    begin: () => Promise<void>;
    commit: () => Promise<void>;
    rollback: () => Promise<void>;
    end: () => Promise<void>;
  }>;
}): Promise<{ ok: true; migrationId: string; checksum: string } | { ok: false; reason: string }> {
  const migrationId = input.migration === "069"
    ? "069_phase9b2_stage2cd_session_recovery.sql"
    : "070_phase9b2_stage2cd_production_admission.sql";
  const expectedKind = input.migration === "069" ? STAGE2CD_APPLY_069_KIND : STAGE2CD_APPLY_070_KIND;
  const authorize = input.migration === "069" ? "--authorize-stage2cd-apply-069" : "--authorize-stage2cd-apply-070";
  if (!input.argv.includes("--run")) return { ok: false, reason: "default_off" };
  if (input.argv.includes("--database-url")) return { ok: false, reason: "argv_database_url_forbidden" };
  if (!input.argv.includes(authorize)) return { ok: false, reason: "cli_authorization_required" };
  const productionMode = input.argv.includes("--production-mode");
  if (productionMode) return { ok: false, reason: "production_apply_disabled" };
  if (!productionMode && !input.argv.includes("--isolated-test-mode") && !input.argv.includes("--isolated-local")) {
    return { ok: false, reason: "isolated_local_required" };
  }
  const mode: SafeEntryMode = productionMode ? "production" : "isolated";
  const approvalFile = arg(input.argv, "--approval-file");
  const approvalSha256 = arg(input.argv, "--expected-approval-sha256");
  const expectedCodeSha = arg(input.argv, "--code-sha").trim().toLowerCase();
  if (!approvalFile) return { ok: false, reason: "approval_file_required" };
  if (!approvalSha256) return { ok: false, reason: "approval_sha256_required" };
  if (!expectedCodeSha) return { ok: false, reason: "approval_code_sha_required" };
  const approvalBytes = readApprovalFileBytes(approvalFile);
  if (!approvalBytes.ok) return approvalBytes;
  const databaseUrl = (input.env[STAGE2CD_RECOVERY_DATABASE_URL_ENV] ?? "").trim();
  if (!databaseUrl) return { ok: false, reason: "database_url_required" };
  const parsedUrl = parseSafeEntryDatabaseUrl(databaseUrl);
  if (!parsedUrl.ok) return parsedUrl;
  const prepared = prepareRecoveryConnect({
    approvalBytes: approvalBytes.bytes,
    approvalSha256,
    databaseUrl,
    mode,
    expectedCodeSha,
    expectedKind,
  });
  if (!prepared.ok) return { ok: false, reason: prepared.reason };
  const expectedAnchor = (input.env.STAGE2CD_DEPLOYMENT_ANCHOR ?? "").trim();
  if (!expectedAnchor || prepared.approval.deployment_anchor !== expectedAnchor) {
    return { ok: false, reason: "deployment_anchor_mismatch" };
  }
  const sql = readFileSync(join(process.cwd(), "db/migrations", migrationId));
  const checksum = computeMigrationChecksum(sql);
  if (prepared.approval.plan_sha256 !== checksum) return { ok: false, reason: "migration_checksum_mismatch" };

  const client = await input.connect(databaseUrl);
  try {
    await client.begin();
    await client.query(`SET LOCAL lock_timeout = '5s'`);
    await client.query(`SET LOCAL statement_timeout = '60s'`);
    const window = await assertAdmissionWindowOnDbClock({
      query: client.query,
      windowStart: prepared.approval.window_start,
      windowEnd: prepared.approval.window_end,
    }).catch(async () => {
      const rows = await client.query<{ open: boolean }>(
        `SELECT clock_timestamp() >= $1::timestamptz AND clock_timestamp() <= $2::timestamptz AS open`,
        [prepared.approval.window_start, prepared.approval.window_end],
      );
      return rows[0]?.open === true ? { ok: true as const, dbNow: "" } : { ok: false as const, reason: "approval_window_closed" };
    });
    if (!window.ok) {
      await client.rollback();
      return window;
    }
    const live = await readLiveDatabaseIdentity(client.query);
    const identity = assertApprovedDatabaseIdentity({
      live,
      approved: prepared.approval.target,
      mode,
      mappedEndpoint: endpointFromHostname(prepared.url.hostname),
    });
    if (!identity.ok) {
      await client.rollback();
      return identity;
    }
    if (!(await detectStage1SchemaReady(client.query))) {
      await client.rollback();
      return { ok: false, reason: "schema_068_required" };
    }
    const ledger = await assertMigrationChecksumIntegrity({ query: client.query, mode });
    if (!ledger.ok) {
      await client.rollback();
      return ledger;
    }
    const gates = await assertLegacyPreconditions(client.query);
    if (!gates.ok) {
      await client.rollback();
      return gates;
    }
    const beforeTables = await fingerprintProductionTables(client.query);
    const beforeSchema = await fingerprintSafeEntrySchema(client.query);
    if (!beforeSchema) {
      await client.rollback();
      return { ok: false, reason: "schema_fingerprint_missing" };
    }

    if (input.migration === "069") {
      if (await detectStage2cdRecoverySchemaReady(client.query)) {
        await client.rollback();
        return { ok: false, reason: "schema_069_already_present" };
      }
      if ((await detectAdmissionSchemaStatus(client.query)) !== "absent") {
        await client.rollback();
        return { ok: false, reason: "schema_070_ledger_mismatch" };
      }
    } else {
      const recovery = await assert069Objects(client.query);
      if (!recovery.ok) {
        await client.rollback();
        return recovery;
      }
      if ((await detectAdmissionSchemaStatus(client.query)) !== "absent") {
        await client.rollback();
        return { ok: false, reason: "schema_070_already_present" };
      }
    }

    await client.query(sql.toString("utf8"));
    await client.query(
      `SELECT platform.register_schema_migration($1, $2, $3, $4)`,
      [migrationId, checksum, `stage2cd-apply-${input.migration}`, `single-transaction ${input.migration} apply`],
    );
    const recorded = await client.query<{ checksum: string }>(
      `SELECT checksum FROM platform.schema_migrations WHERE migration_id = $1`,
      [migrationId],
    );
    if ((recorded[0]?.checksum ?? "") !== checksum) {
      await client.rollback();
      return { ok: false, reason: "migration_checksum_mismatch" };
    }
    const postLedger = await assertMigrationChecksumIntegrity({ query: client.query, mode });
    if (!postLedger.ok) {
      await client.rollback();
      return postLedger;
    }
    if (input.migration === "069") {
      const objects = await assert069Objects(client.query);
      if (!objects.ok) {
        await client.rollback();
        return objects;
      }
    } else {
      const admission = await assertAdmissionSchemaReady(client.query);
      if (!admission.ok) {
        await client.rollback();
        return admission;
      }
    }
    const postGates = await assertLegacyPreconditions(client.query);
    if (!postGates.ok) {
      await client.rollback();
      return postGates;
    }
    const afterTables = await fingerprintProductionTables(client.query);
    if (!fingerprintsEqual(beforeTables, afterTables)) {
      await client.rollback();
      return { ok: false, reason: "fingerprint_changed" };
    }
    const afterSchema = await fingerprintSafeEntrySchema(client.query);
    if (!afterSchema || afterSchema !== beforeSchema) {
      await client.rollback();
      return { ok: false, reason: "schema_fingerprint_changed" };
    }
    const windowAgain = await assertAdmissionWindowOnDbClock({
      query: client.query,
      windowStart: prepared.approval.window_start,
      windowEnd: prepared.approval.window_end,
    });
    if (!windowAgain.ok) {
      await client.rollback();
      return windowAgain;
    }
    await client.commit();
    return { ok: true, migrationId, checksum };
  } catch (error) {
    await client.rollback().catch(() => undefined);
    return { ok: false, reason: sanitizeApplyFailure(error) };
  } finally {
    await client.end().catch(() => undefined);
  }
}
