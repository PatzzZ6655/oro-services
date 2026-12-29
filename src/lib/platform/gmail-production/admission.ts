import type { Query } from "@/lib/jobs/queries";
import { computeMigrationChecksum } from "@/lib/platform/migrations/ledger";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { queryTransactionRunner, runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import {
  acquireStage2AdvisoryLock,
  lockControlledSessionRow,
  lockLegacyGatesInBusinessOrder,
  lockSessionGatesInBusinessOrder,
} from "@/lib/platform/gmail-production/lock-order";

export const STAGE2CD_DEPLOYMENT_ANCHOR_ENV = "STAGE2CD_DEPLOYMENT_ANCHOR";
export const STAGE2CD_DEPLOYMENT_ID_ENV = "STAGE2CD_DEPLOYMENT_ID";
export const STAGE2CD_PRODUCTION_ADMISSION_FLAG = "STAGE2CD_PRODUCTION_ADMISSION_ENABLED";
export const STAGE2CD_DEPLOYMENT_BIND_KIND = "stage2cd-deployment-bind-approval";
export const STAGE2CD_CONTROLLED_SEND_KIND = "stage2cd-controlled-send-approval";
export const STAGE2CD_OPERATION_RESERVE_MS = 25 * 60 * 1000;
export const STAGE2CD_SHUTDOWN_RESERVE_MS = 15 * 60 * 1000;
export const STAGE2CD_ADMISSION_MIGRATION_ID = "070_phase9b2_stage2cd_production_admission.sql";
const DEPLOYMENT_ID = /^dpl_[A-Za-z0-9_]+$/;

export type AdmissionSchemaStatus = "absent" | "partial" | "ready" | "error";

const SESSION_COLUMNS = [
  "window_start",
  "window_end",
  "code_sha",
  "deployment_anchor",
  "deployment_id",
  "previous_deployment_id",
] as const;

const ADMISSION_TRIGGERS = [
  "invoice_gmail_admission_receipt_append_only",
  "invoice_gmail_deployment_binding_append_only",
] as const;

const ADMISSION_CONSTRAINTS = [
  "invoice_gmail_admission_receipt_sha_format",
  "invoice_gmail_admission_receipt_window_order",
  "invoice_gmail_deployment_binding_ids_differ",
  "invoice_gmail_deployment_binding_sha_format",
  "invoice_gmail_deployment_binding_evidence_format",
] as const;

export function productionAdmissionEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env[STAGE2CD_PRODUCTION_ADMISSION_FLAG] ?? "").trim() === "true";
}

export function readDeploymentAnchor(env: Record<string, string | undefined> = process.env): string {
  return (env[STAGE2CD_DEPLOYMENT_ANCHOR_ENV] ?? "").trim();
}

export function productionRuntime(env: Record<string, string | undefined> = process.env): boolean {
  return (env.VERCEL_ENV ?? "").trim() === "production";
}

export function readRuntimeDeploymentId(env: Record<string, string | undefined> = process.env): string {
  const platform = (env.VERCEL_DEPLOYMENT_ID ?? "").trim();
  const operator = (env[STAGE2CD_DEPLOYMENT_ID_ENV] ?? "").trim();
  if (productionRuntime(env)) return platform;
  if (platform && operator && platform !== operator) return "";
  return platform || operator;
}

export function readRuntimeCodeSha(env: Record<string, string | undefined> = process.env): string {
  const platform = (env.VERCEL_GIT_COMMIT_SHA ?? "").trim().toLowerCase();
  const operator = (env.STAGE2CD_CODE_SHA ?? "").trim().toLowerCase();
  if (productionRuntime(env)) return platform;
  if (platform && operator && platform !== operator) return "";
  return platform || operator;
}

export function runtimeIdentityMismatch(env: Record<string, string | undefined> = process.env): string {
  const platformId = (env.VERCEL_DEPLOYMENT_ID ?? "").trim();
  const operatorId = (env[STAGE2CD_DEPLOYMENT_ID_ENV] ?? "").trim();
  const platformSha = (env.VERCEL_GIT_COMMIT_SHA ?? "").trim().toLowerCase();
  const operatorSha = (env.STAGE2CD_CODE_SHA ?? "").trim().toLowerCase();
  if (productionRuntime(env) && operatorId && operatorId !== platformId) return "deployment_id_mismatch";
  if (productionRuntime(env) && operatorSha && operatorSha !== platformSha) return "approval_code_sha_mismatch";
  if (!productionRuntime(env) && platformId && operatorId && platformId !== operatorId) return "deployment_id_mismatch";
  if (!productionRuntime(env) && platformSha && operatorSha && platformSha !== operatorSha) return "approval_code_sha_mismatch";
  return "";
}

export function isDeploymentId(value: string): boolean {
  return DEPLOYMENT_ID.test(value.trim());
}

function instantMs(value: string | Date | null | undefined): number {
  if (!value) return Number.NaN;
  return value instanceof Date ? value.getTime() : Date.parse(String(value));
}

function sameInstant(left: string | Date | null | undefined, right: string | Date | null | undefined): boolean {
  const a = instantMs(left);
  const b = instantMs(right);
  return Number.isFinite(a) && Number.isFinite(b) && a === b;
}

function failTx(reason: string): never {
  throw new Error(reason);
}

export async function detectAdmissionSchemaStatus(query: Query): Promise<AdmissionSchemaStatus> {
  try {
    const tables = await query<{ receipts: boolean; binding: boolean }>(
      `SELECT to_regclass('platform.invoice_gmail_admission_receipt') IS NOT NULL AS receipts,
              to_regclass('platform.invoice_gmail_deployment_binding') IS NOT NULL AS binding`,
    );
    const columns = await query<{ n: string | number }>(
      `SELECT count(*)::int AS n
         FROM information_schema.columns
        WHERE table_schema = 'platform'
          AND table_name = 'invoice_gmail_controlled_session'
          AND column_name = ANY($1::text[])`,
      [[...SESSION_COLUMNS]],
    );
    const triggers = await query<{ n: string | number }>(
      `SELECT count(*)::int AS n
         FROM unnest($1::text[]) AS expected(name)
        WHERE EXISTS (
          SELECT 1 FROM pg_trigger t
          JOIN pg_class c ON c.oid = t.tgrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'platform' AND t.tgname = expected.name
           AND NOT t.tgisinternal AND t.tgenabled <> 'D'
        )`,
      [[...ADMISSION_TRIGGERS]],
    );
    const constraints = await query<{ n: string | number }>(
      `SELECT count(*)::int AS n FROM pg_constraint WHERE conname = ANY($1::text[])`,
      [[...ADMISSION_CONSTRAINTS]],
    );
    const tableCount = Number(tables[0]?.receipts === true) + Number(tables[0]?.binding === true);
    const columnCount = Number(columns[0]?.n ?? 0);
    const triggerCount = Number(triggers[0]?.n ?? 0);
    const constraintCount = Number(constraints[0]?.n ?? 0);
    const any = tableCount + columnCount + triggerCount + constraintCount;
    if (any === 0) return "absent";
    if (
      tableCount === 2
      && columnCount === SESSION_COLUMNS.length
      && triggerCount === ADMISSION_TRIGGERS.length
      && constraintCount === ADMISSION_CONSTRAINTS.length
    ) {
      return "ready";
    }
    return "partial";
  } catch {
    return "error";
  }
}

export async function detectAdmissionSchemaReady(query: Query): Promise<boolean> {
  return (await detectAdmissionSchemaStatus(query)) === "ready";
}

export async function assertAdmissionSchemaReady(query: Query): Promise<{ ok: true } | { ok: false; reason: string }> {
  const status = await detectAdmissionSchemaStatus(query);
  if (status === "ready") return { ok: true };
  if (status === "absent") return { ok: false, reason: "schema_070_required" };
  return { ok: false, reason: "schema_070_partial" };
}

export async function assertAdmissionLedgerConsistent(query: Query): Promise<{ ok: true } | { ok: false; reason: string }> {
  const status = await detectAdmissionSchemaStatus(query);
  let recorded: Array<{ checksum: string }> = [];
  try {
    recorded = await query<{ checksum: string }>(
      `SELECT checksum FROM platform.schema_migrations WHERE migration_id = $1`,
      [STAGE2CD_ADMISSION_MIGRATION_ID],
    );
  } catch {
    return { ok: false, reason: "migration_ledger_unavailable" };
  }
  if (recorded.length === 0 && status === "absent") return { ok: true };
  if (recorded.length === 0 && status !== "absent") return { ok: false, reason: "schema_070_ledger_mismatch" };
  if (recorded.length > 0 && status !== "ready") return { ok: false, reason: "schema_070_incomplete" };
  if (recorded.length > 0) {
    const fileChecksum = computeMigrationChecksum(
      readFileSync(join(process.cwd(), "db/migrations", STAGE2CD_ADMISSION_MIGRATION_ID)),
    );
    if ((recorded[0]?.checksum ?? "").trim().toLowerCase() !== fileChecksum) {
      return { ok: false, reason: "migration_checksum_mismatch" };
    }
  }
  return { ok: true };
}

export async function assertWindowReserveOnDbClock(input: {
  query: Query;
  windowEnd: string | Date;
  reserveMs: number;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const rows = await input.query<{ enough: boolean }>(
    `SELECT clock_timestamp() + ($2::int * interval '1 millisecond') <= $1::timestamptz AS enough`,
    [input.windowEnd, input.reserveMs],
  );
  if (rows[0]?.enough !== true) return { ok: false, reason: "shutdown_window_reserved" };
  return { ok: true };
}

export async function readBoundDeploymentId(query: Query, sessionId: string): Promise<string> {
  if (!(await detectAdmissionSchemaReady(query))) return "";
  const rows = await query<{ deployment_id: string }>(
    `SELECT deployment_id FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`,
    [sessionId],
  );
  return (rows[0]?.deployment_id ?? "").trim();
}

export async function assertBoundDeploymentMatchesRuntime(input: {
  query: Query;
  sessionId: string;
  env?: Record<string, string | undefined>;
}): Promise<{ ok: true; deploymentId: string } | { ok: false; reason: string }> {
  const bound = await readBoundDeploymentId(input.query, input.sessionId);
  if (!bound) return { ok: false, reason: "deployment_unbound" };
  const runtime = readRuntimeDeploymentId(input.env ?? process.env);
  if (!runtime) return { ok: false, reason: "deployment_id_required" };
  if (runtime !== bound) return { ok: false, reason: "deployment_id_mismatch" };
  return { ok: true, deploymentId: bound };
}

export async function assertSessionSendAdmission(input: {
  query: Query;
  sessionId: string;
  env?: Record<string, string | undefined>;
  requireSendAuthorization?: boolean;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const schema = await assertAdmissionSchemaReady(input.query);
  if (!schema.ok) return schema;
  const ledger = await assertAdmissionLedgerConsistent(input.query);
  if (!ledger.ok) return ledger;
  const session = await input.query<{
    status: string;
    window_start: string | Date | null;
    window_end: string | Date | null;
    code_sha: string;
    deployment_anchor: string;
    open: boolean;
  }>(
    `SELECT status, window_start, window_end, code_sha, deployment_anchor,
            clock_timestamp() >= window_start AND clock_timestamp() <= window_end AS open
       FROM platform.invoice_gmail_controlled_session
      WHERE session_id = $1::uuid`,
    [input.sessionId],
  );
  if (!session[0]) return { ok: false, reason: "session_missing" };
  if (session[0].status !== "seeded" && session[0].status !== "open") {
    return { ok: false, reason: "session_lockback_immutable" };
  }
  if (!session[0].window_start || !session[0].window_end) return { ok: false, reason: "approval_window_required" };
  if (session[0].open !== true) return { ok: false, reason: "approval_window_closed" };
  const reserve = await assertWindowReserveOnDbClock({
    query: input.query,
    windowEnd: session[0].window_end,
    reserveMs: STAGE2CD_SHUTDOWN_RESERVE_MS,
  });
  if (!reserve.ok) return reserve;
  const bound = await assertBoundDeploymentMatchesRuntime({
    query: input.query,
    sessionId: input.sessionId,
    env: input.env,
  });
  if (!bound.ok) return bound;
  const env = input.env ?? process.env;
  const anchor = readDeploymentAnchor(env);
  if (!anchor || anchor !== (session[0].deployment_anchor ?? "").trim()) {
    return { ok: false, reason: "deployment_anchor_mismatch" };
  }
  const identityMismatch = runtimeIdentityMismatch(env);
  if (identityMismatch) return { ok: false, reason: identityMismatch };
  const runtimeSha = readRuntimeCodeSha(env);
  if (!/^[a-f0-9]{40}$/.test(runtimeSha)) return { ok: false, reason: "approval_code_sha_required" };
  if (runtimeSha !== (session[0].code_sha ?? "").trim().toLowerCase()) {
    return { ok: false, reason: "approval_code_sha_mismatch" };
  }
  if (input.requireSendAuthorization) {
    const sendAuth = await input.query<{
      deployment_id: string;
      code_sha: string;
      deployment_anchor: string;
      window_start: string | Date;
      window_end: string | Date;
    }>(
      `SELECT deployment_id, code_sha, deployment_anchor, window_start, window_end
         FROM platform.invoice_gmail_admission_receipt
        WHERE kind = $1 AND run_id = $2`,
      [STAGE2CD_CONTROLLED_SEND_KIND, input.sessionId],
    );
    if (sendAuth.length !== 1 || !sendAuth[0]) return { ok: false, reason: "send_authorization_required" };
    if (sendAuth[0].deployment_id !== bound.deploymentId) return { ok: false, reason: "send_authorization_mismatch" };
    if (sendAuth[0].code_sha.trim().toLowerCase() !== runtimeSha) return { ok: false, reason: "send_authorization_mismatch" };
    if (sendAuth[0].deployment_anchor.trim() !== anchor) return { ok: false, reason: "send_authorization_mismatch" };
    if (!sameInstant(sendAuth[0].window_start, session[0].window_start) || !sameInstant(sendAuth[0].window_end, session[0].window_end)) {
      return { ok: false, reason: "send_authorization_mismatch" };
    }
  }
  return { ok: true };
}

export async function authorizeControlledSend(input: {
  query: Query;
  sessionId: string;
  actor: string;
  approvalBytes: Uint8Array;
  approvalSha256: string;
  env?: Record<string, string | undefined>;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!queryTransactionRunner(input.query)) return { ok: false, reason: "send_authorization_failed" };
  const rawSha = (await import("node:crypto")).createHash("sha256").update(input.approvalBytes).digest("hex");
  if (rawSha !== input.approvalSha256.trim().toLowerCase()) return { ok: false, reason: "approval_sha256_mismatch" };
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(Buffer.from(input.approvalBytes).toString("utf8")) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "approval_manifest_invalid" };
  }
  if (manifest.kind !== STAGE2CD_CONTROLLED_SEND_KIND) return { ok: false, reason: "approval_kind_mismatch" };
  const sessionId = typeof manifest.session_id === "string" ? manifest.session_id.trim() : "";
  const codeSha = typeof manifest.code_sha === "string" ? manifest.code_sha.trim().toLowerCase() : "";
  const deploymentAnchor = typeof manifest.deployment_anchor === "string" ? manifest.deployment_anchor.trim() : "";
  const windowStart = typeof manifest.window_start === "string" ? manifest.window_start : "";
  const windowEnd = typeof manifest.window_end === "string" ? manifest.window_end : "";
  const deploymentId = typeof manifest.deployment_id === "string" ? manifest.deployment_id.trim() : "";
  const recipient = typeof manifest.recipient === "string" ? manifest.recipient.trim().toLowerCase() : "";
  if (sessionId !== input.sessionId.trim()) return { ok: false, reason: "session_id_mismatch" };
  if (recipient !== "zhuyubskl@gmail.com") return { ok: false, reason: "synthetic_recipient_required" };
  if (!codeSha || !deploymentAnchor || !windowStart || !windowEnd || !deploymentId) {
    return { ok: false, reason: "approval_window_required" };
  }
  try {
    return await runQueryTransaction(input.query, async (tx) => {
      await acquireStage2AdvisoryLock(tx);
      await lockControlledSessionRow(tx, input.sessionId);
      await lockLegacyGatesInBusinessOrder(tx);
      await lockSessionGatesInBusinessOrder(tx, input.sessionId);
      const admission = await assertSessionSendAdmission({
        query: tx,
        sessionId: input.sessionId,
        env: input.env,
        requireSendAuthorization: false,
      });
      if (!admission.ok) failTx(admission.reason);
      const session = await tx<{
        code_sha: string;
        deployment_anchor: string;
        deployment_id: string;
        window_start: string | Date | null;
        window_end: string | Date | null;
      }>(
        `SELECT code_sha, deployment_anchor, deployment_id, window_start, window_end
           FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`,
        [input.sessionId],
      );
      if (!session[0]) failTx("session_missing");
      if (session[0].code_sha.trim().toLowerCase() !== codeSha) failTx("approval_code_sha_mismatch");
      if (session[0].deployment_anchor.trim() !== deploymentAnchor) failTx("deployment_anchor_mismatch");
      if (session[0].deployment_id.trim() !== deploymentId) failTx("deployment_id_mismatch");
      if (!sameInstant(session[0].window_start, windowStart) || !sameInstant(session[0].window_end, windowEnd)) {
        failTx("approval_window_mismatch");
      }
      const existing = await tx<{ n: string | number }>(
        `SELECT count(*)::int AS n FROM platform.invoice_gmail_admission_receipt WHERE kind = $1 AND run_id = $2`,
        [STAGE2CD_CONTROLLED_SEND_KIND, input.sessionId],
      );
      if (Number(existing[0]?.n ?? 0) !== 0) failTx("send_authorization_already_consumed");
      const consumed = await consumeAdmissionReceipt({
        query: tx,
        approvalSha256: rawSha,
        kind: STAGE2CD_CONTROLLED_SEND_KIND,
        runId: input.sessionId,
        codeSha,
        deploymentAnchor,
        windowStart,
        windowEnd,
        actor: input.actor,
        deploymentId,
      });
      if (!consumed.ok) failTx(consumed.reason);
      return { ok: true as const };
    });
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "send_authorization_failed" };
  }
}

export async function bindSessionDeployment(input: {
  query: Query;
  sessionId: string;
  runId: string;
  deploymentId: string;
  previousDeploymentId: string;
  actor: string;
  approvalSha256: string;
  codeSha: string;
  deploymentAnchor: string;
  windowStart: string;
  windowEnd: string;
  env?: Record<string, string | undefined>;
  mode?: "production" | "isolated";
  controlPlane?: import("@/lib/platform/gmail-production/deployment-evidence").DeploymentControlPlaneClient;
  projectId?: string;
  teamId?: string;
  testFailAfterWrite?: boolean;
}): Promise<{ ok: true; evidenceSha256: string } | { ok: false; reason: string }> {
  if (!queryTransactionRunner(input.query)) return { ok: false, reason: "deployment_bind_failed" };
  const deploymentId = input.deploymentId.trim();
  const previousDeploymentId = input.previousDeploymentId.trim();
  if (!isDeploymentId(deploymentId) || !isDeploymentId(previousDeploymentId)) {
    return { ok: false, reason: "deployment_id_invalid" };
  }
  if (deploymentId === previousDeploymentId) return { ok: false, reason: "stale_deployment_id_rejected" };
  const mode = input.mode ?? "isolated";
  const { assertIndependentDeploymentEvidence, createVercelDeploymentClient, STAGE2CD_VERCEL_PROJECT_ID, STAGE2CD_VERCEL_TEAM_ID } = await import("@/lib/platform/gmail-production/deployment-evidence");
  if (mode === "production" && input.controlPlane) return { ok: false, reason: "fake_control_plane_rejected" };
  const client = mode === "production"
    ? createVercelDeploymentClient(input.env ?? process.env)
    : input.controlPlane;
  if (!client) return { ok: false, reason: "deployment_evidence_required" };
  const evidence = await assertIndependentDeploymentEvidence({
    client,
    mode,
    deploymentId,
    previousDeploymentId,
    codeSha: input.codeSha.trim().toLowerCase(),
    projectId: mode === "production" ? STAGE2CD_VERCEL_PROJECT_ID : (input.projectId ?? STAGE2CD_VERCEL_PROJECT_ID).trim(),
    teamId: mode === "production" ? STAGE2CD_VERCEL_TEAM_ID : (input.teamId ?? STAGE2CD_VERCEL_TEAM_ID).trim(),
  });
  if (!evidence.ok) return evidence;
  try {
    return await runQueryTransaction(input.query, async (tx) => {
      await acquireStage2AdvisoryLock(tx);
      await lockControlledSessionRow(tx, input.sessionId);
      await lockLegacyGatesInBusinessOrder(tx);
      await lockSessionGatesInBusinessOrder(tx, input.sessionId);
      const schema = await assertAdmissionSchemaReady(tx);
      if (!schema.ok) failTx(schema.reason);
      const window = await assertAdmissionWindowOnDbClock({
        query: tx,
        windowStart: input.windowStart,
        windowEnd: input.windowEnd,
      });
      if (!window.ok) failTx(window.reason);
      const reserve = await assertWindowReserveOnDbClock({
        query: tx,
        windowEnd: input.windowEnd,
        reserveMs: STAGE2CD_OPERATION_RESERVE_MS + STAGE2CD_SHUTDOWN_RESERVE_MS,
      });
      if (!reserve.ok) failTx(reserve.reason);
      const session = await tx<{
        status: string;
        run_id: string;
        deployment_id: string;
        code_sha: string;
        deployment_anchor: string;
        window_start: string | Date | null;
        window_end: string | Date | null;
      }>(
        `SELECT status, run_id, deployment_id, code_sha, deployment_anchor, window_start, window_end
           FROM platform.invoice_gmail_controlled_session
          WHERE session_id = $1::uuid`,
        [input.sessionId],
      );
      if (!session[0]) failTx("session_missing");
      if (session[0].status === "closed" || session[0].status === "revoked") failTx("session_lockback_immutable");
      if (session[0].run_id !== input.runId.trim()) failTx("run_id_mismatch");
      if ((session[0].code_sha ?? "").trim().toLowerCase() !== input.codeSha.trim().toLowerCase()) failTx("approval_code_sha_mismatch");
      if ((session[0].deployment_anchor ?? "").trim() !== input.deploymentAnchor.trim()) failTx("deployment_anchor_mismatch");
      if (!sameInstant(session[0].window_start, input.windowStart) || !sameInstant(session[0].window_end, input.windowEnd)) {
        failTx("approval_window_mismatch");
      }
      if ((session[0].deployment_id ?? "").trim() && session[0].deployment_id !== deploymentId) failTx("deployment_already_bound");
      const consumed = await consumeAdmissionReceipt({
        query: tx,
        approvalSha256: input.approvalSha256,
        kind: STAGE2CD_DEPLOYMENT_BIND_KIND,
        runId: input.runId,
        codeSha: input.codeSha,
        deploymentAnchor: input.deploymentAnchor,
        windowStart: input.windowStart,
        windowEnd: input.windowEnd,
        actor: input.actor,
        deploymentId,
      });
      if (!consumed.ok) failTx(consumed.reason);
      const updated = await tx<{ session_id: string }>(
        `UPDATE platform.invoice_gmail_controlled_session
            SET deployment_id = $2, previous_deployment_id = $3
          WHERE session_id = $1::uuid AND status IN ('seeded', 'open')
          RETURNING session_id::text AS session_id`,
        [input.sessionId, deploymentId, previousDeploymentId],
      );
      if (updated.length !== 1) failTx("session_lockback_immutable");
      const inserted = await tx<{ session_id: string }>(
        `INSERT INTO platform.invoice_gmail_deployment_binding (
           session_id, deployment_id, previous_deployment_id, code_sha, approval_sha256, evidence_sha256, actor
         ) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7)
         RETURNING session_id::text AS session_id`,
        [input.sessionId, deploymentId, previousDeploymentId, input.codeSha, input.approvalSha256, evidence.digest, input.actor],
      );
      if (inserted.length !== 1) failTx("deployment_bind_failed");
      if (input.testFailAfterWrite === true && mode !== "production") failTx("injected_bind_failure");
      const binding = await tx<{ deployment_id: string; approval_sha256: string; evidence_sha256: string }>(
        `SELECT deployment_id, approval_sha256, evidence_sha256 FROM platform.invoice_gmail_deployment_binding WHERE session_id = $1::uuid`,
        [input.sessionId],
      );
      if (binding.length !== 1 || binding[0]?.deployment_id !== deploymentId || binding[0]?.approval_sha256 !== input.approvalSha256 || binding[0]?.evidence_sha256 !== evidence.digest) {
        failTx("deployment_bind_inconsistent");
      }
      return { ok: true as const, evidenceSha256: evidence.digest };
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "deployment_bind_failed";
    if (/duplicate key|unique/i.test(message)) return { ok: false, reason: "deployment_already_bound" };
    return { ok: false, reason: message };
  }
}

export async function assertAdmissionWindowOnDbClock(input: {
  query: Query;
  windowStart: string;
  windowEnd: string;
}): Promise<{ ok: true; dbNow: string } | { ok: false; reason: string }> {
  const rows = await input.query<{ now: string | Date; open: boolean }>(
    `SELECT clock_timestamp() AS now,
            clock_timestamp() >= $1::timestamptz AND clock_timestamp() <= $2::timestamptz AS open`,
    [input.windowStart, input.windowEnd],
  );
  const now = rows[0]?.now;
  const dbNow = now instanceof Date ? now.toISOString() : String(now ?? "");
  if (!dbNow) return { ok: false, reason: "db_clock_unavailable" };
  if (rows[0]?.open !== true) return { ok: false, reason: "approval_window_closed" };
  return { ok: true, dbNow };
}

export async function consumeAdmissionReceipt(input: {
  query: Query;
  approvalSha256: string;
  kind: string;
  runId: string;
  codeSha: string;
  deploymentAnchor: string;
  windowStart: string;
  windowEnd: string;
  actor: string;
  deploymentId?: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const schema = await assertAdmissionSchemaReady(input.query);
  if (!schema.ok) return schema;
  const window = await assertAdmissionWindowOnDbClock({
    query: input.query,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
  });
  if (!window.ok) return window;
  const existing = await input.query<{ approval_sha256: string }>(
    `SELECT approval_sha256 FROM platform.invoice_gmail_admission_receipt WHERE approval_sha256 = $1`,
    [input.approvalSha256],
  );
  if (existing[0]) return { ok: false, reason: "approval_sha256_reused" };
  if (input.runId.trim()) {
    const session = await input.query<{ window_start: string | Date | null; window_end: string | Date | null }>(
      `SELECT window_start, window_end FROM platform.invoice_gmail_controlled_session
        WHERE session_id::text = $1 OR run_id = $1
        LIMIT 1`,
      [input.runId.trim()],
    ).catch(() => []);
    if (session[0] && (!sameInstant(session[0].window_start, input.windowStart) || !sameInstant(session[0].window_end, input.windowEnd))) {
      return { ok: false, reason: "approval_window_mismatch" };
    }
  }
  await input.query(
    `INSERT INTO platform.invoice_gmail_admission_receipt (
       approval_sha256, kind, run_id, code_sha, deployment_anchor, window_start, window_end, deployment_id, actor
     ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8, $9)`,
    [
      input.approvalSha256,
      input.kind,
      input.runId,
      input.codeSha,
      input.deploymentAnchor,
      input.windowStart,
      input.windowEnd,
      input.deploymentId ?? "",
      input.actor,
    ],
  );
  return { ok: true };
}
