import { createHash } from "node:crypto";
import type { Query } from "@/lib/jobs/queries";
import {
  bindSessionDeployment,
  productionAdmissionEnabled,
  readDeploymentAnchor,
  readRuntimeCodeSha,
  readRuntimeDeploymentId,
  runtimeIdentityMismatch,
  STAGE2CD_CONTROLLED_SEND_KIND,
  STAGE2CD_DEPLOYMENT_BIND_KIND,
} from "@/lib/platform/gmail-production/admission";
import { authorizeControlledSend } from "@/lib/platform/gmail-production/admission";
import { requestHost } from "@/lib/platform/gmail-production/deployment-evidence";
import {
  invoiceGmailProductionApprovalEnabled,
  invoiceGmailProductionLegacyVoidEnabled,
  invoiceGmailProductionReconcileEnabled,
  invoiceGmailProductionSendEnabled,
  invoiceGmailProductionSyntheticProbeEnabled,
  invoiceGmailProductionWatchdogEnabled,
} from "@/lib/platform/gmail-production/flags";
import { planSha256ForSessionFixtures, runControlledSessionSeed, STAGE2CD_SESSION_SEED_KIND } from "@/lib/platform/gmail-production/session-recovery";
import { buildStage2cdSessionFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { parseStage2cdSendMode, readSessionSendMode, strictReconcileGuard } from "@/lib/platform/gmail-production/emporo-only";
import { runScopedSessionFixtureIdentity } from "@/lib/platform/invoices/synthetic-isolation";
import {
  assertApprovedDatabaseIdentity,
  endpointFromHostname,
  PRODUCTION_SAFE_ENTRY_TARGET,
  readLiveDatabaseIdentity,
} from "@/lib/platform/gmail-production/production-safe-entry";

const SUBSTITUTED_FIELDS = new Set(["session_id", "deployment_id"]);
export const STAGE2CD_APPROVED_SHA256S_ENV = "STAGE2CD_APPROVED_SHA256S";
export const SESSION_ID_PLACEHOLDER = "<SESSION_ID_FROM_CARD_C>";
export const DEPLOYMENT_ID_PLACEHOLDER = "<NEW_READY_DEPLOYMENT_ID_FROM_D1>";

export function approvedSha256List(env: Record<string, string | undefined> = process.env): string[] {
  return (env[STAGE2CD_APPROVED_SHA256S_ENV] ?? "")
    .split(/[,\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter((item) => /^[a-f0-9]{64}$/.test(item));
}

export function assertPinnedApproval(raw: string, env: Record<string, string | undefined> = process.env): { ok: true; sha256: string } | { ok: false; reason: string } {
  const sha256 = sha256Text(raw);
  const approved = approvedSha256List(env);
  if (approved.length === 0) return { ok: false, reason: "approved_sha256_list_required" };
  if (!approved.includes(sha256)) return { ok: false, reason: "approval_sha256_not_pinned" };
  return { ok: true, sha256 };
}

export function sha256Text(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function materializeApprovedTemplate(templateRaw: string, sessionId: string, deploymentId: string): { ok: true; raw: string } | { ok: false; reason: string } {
  let template: Record<string, unknown>;
  try {
    template = JSON.parse(templateRaw) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "approval_manifest_invalid" };
  }
  const sessionField = typeof template.session_id === "string" ? template.session_id.trim() : "";
  const deploymentField = typeof template.deployment_id === "string" ? template.deployment_id.trim() : "";
  const sessionOpen = !sessionField || sessionField === SESSION_ID_PLACEHOLDER;
  const deploymentOpen = !deploymentField || deploymentField === DEPLOYMENT_ID_PLACEHOLDER;
  if (!sessionOpen && sessionField !== sessionId) return { ok: false, reason: "template_field_locked" };
  if (!deploymentOpen && deploymentField !== deploymentId) return { ok: false, reason: "template_field_locked" };
  const materialized = { ...template, session_id: sessionId, deployment_id: deploymentId };
  const raw = JSON.stringify(materialized);
  const check = assertOnlySubstitutedFields(templateRaw, raw);
  if (!check.ok) return check;
  return { ok: true, raw };
}

export function assertOnlySubstitutedFields(templateRaw: string, materializedRaw: string): { ok: true } | { ok: false; reason: string } {
  let template: Record<string, unknown>;
  let materialized: Record<string, unknown>;
  try {
    template = JSON.parse(templateRaw) as Record<string, unknown>;
    materialized = JSON.parse(materializedRaw) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "approval_manifest_invalid" };
  }
  const keys = new Set([...Object.keys(template), ...Object.keys(materialized)]);
  for (const key of keys) {
    if (SUBSTITUTED_FIELDS.has(key)) continue;
    if (JSON.stringify(template[key]) !== JSON.stringify(materialized[key])) return { ok: false, reason: "approved_content_changed" };
  }
  return { ok: true };
}

function parseManifest(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

async function assertManifestDatabase(query: Query, manifest: Record<string, unknown>, env: Record<string, string | undefined>): Promise<{ ok: true } | { ok: false; reason: string }> {
  const target = manifest.target && typeof manifest.target === "object" ? manifest.target as Record<string, unknown> : null;
  if (!target) return { ok: false, reason: "approval_target_required" };
  const approved = {
    project: String(target.project ?? "").trim(),
    branch: String(target.branch ?? "").trim(),
    endpoint: String(target.endpoint ?? "").trim(),
    database: String(target.database ?? "").trim(),
    role: String(target.role ?? "").trim(),
  };
  if (!approved.project || !approved.branch || !approved.endpoint || !approved.database || !approved.role) {
    return { ok: false, reason: "approval_target_incomplete" };
  }
  const live = await readLiveDatabaseIdentity(query);
  const productionIdentity = (env.VERCEL_ENV ?? "").trim() === "production" || Boolean(live.project || live.branch || live.endpointId);
  return assertApprovedDatabaseIdentity({
    live,
    approved,
    mode: productionIdentity ? "production" : "isolated",
    mappedEndpoint: productionIdentity ? PRODUCTION_SAFE_ENTRY_TARGET.endpoint : endpointFromHostname(live.endpoint),
  });
}

function runtimeChecks(manifest: Record<string, unknown>, env: Record<string, string | undefined>): { ok: true; codeSha: string; anchor: string } | { ok: false; reason: string } {
  const mismatch = runtimeIdentityMismatch(env);
  if (mismatch) return { ok: false, reason: mismatch };
  const codeSha = readRuntimeCodeSha(env);
  const anchor = readDeploymentAnchor(env);
  if (!/^[a-f0-9]{40}$/.test(codeSha)) return { ok: false, reason: "approval_code_sha_required" };
  if (String(manifest.code_sha ?? "").trim().toLowerCase() !== codeSha) return { ok: false, reason: "approval_code_sha_mismatch" };
  if (!anchor || String(manifest.deployment_anchor ?? "").trim() !== anchor) return { ok: false, reason: "deployment_anchor_mismatch" };
  if (String(manifest.recipient ?? "").trim().toLowerCase() !== "zhuyubskl@gmail.com") return { ok: false, reason: "synthetic_recipient_required" };
  if (String(manifest.org_id ?? "").trim() !== "oro") return { ok: false, reason: "org_mismatch" };
  return { ok: true, codeSha, anchor };
}

export async function readOwnerPreflight(input: {
  query: Query | null;
  env?: Record<string, string | undefined>;
  ownerEmail: string;
}): Promise<Record<string, unknown>> {
  const env = input.env ?? process.env;
  let schema = "unavailable";
  if (input.query) {
    const rows = await input.query<{ present: boolean }>(
      `SELECT to_regclass('platform.invoice_gmail_controlled_session') IS NOT NULL AS present`,
    ).catch(() => []);
    schema = rows[0]?.present ? "recovery_present" : "pre_069";
  }
  return {
    ok: true,
    wrote: false,
    owner: input.ownerEmail,
    deploymentId: readRuntimeDeploymentId(env),
    codeSha: readRuntimeCodeSha(env),
    vercelEnv: (env.VERCEL_ENV ?? "").trim(),
    projectId: (env.VERCEL_PROJECT_ID ?? "").trim(),
    anchorConfigured: Boolean(readDeploymentAnchor(env)),
    approvedShaCount: approvedSha256List(env).length,
    schema,
    session: input.query ? await readLiveOwnerSession(input.query) : null,
    legacyQueued: input.query ? await legacyQueuedPresent(input.query) : null,
    unknownRecovery: input.query ? await readUnknownRecoveryRow(input.query) : null,
    unknownRecoverySent: input.query ? await unknownRecoveryAlreadySent(input.query) : null,
    flags: {
      send: invoiceGmailProductionSendEnabled(env),
      approval: invoiceGmailProductionApprovalEnabled(env),
      probe: invoiceGmailProductionSyntheticProbeEnabled(env),
      reconcile: invoiceGmailProductionReconcileEnabled(env),
      watchdog: invoiceGmailProductionWatchdogEnabled(env),
      legacyVoid: invoiceGmailProductionLegacyVoidEnabled(env),
      productionAdmission: productionAdmissionEnabled(env),
      controlledSendAuth: (env.STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED ?? "").trim() === "true",
    },
    strictReconcile: strictReconcileGuard(env),
  };
}

async function legacyQueuedPresent(query: Query): Promise<boolean | null> {
  const rows = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM platform.email_outbox
      WHERE id = '144e4f05-af05-4be6-bf6b-92acbd3621dc'::uuid AND status = 'queued'`,
  ).catch(() => []);
  if (!rows[0]) return null;
  return Number(rows[0].n) > 0;
}

async function readUnknownRecoveryRow(query: Query): Promise<Record<string, unknown> | null> {
  const rows = await query<{ id: string; business: string; status: string; provider_message_id: string }>(
    `SELECT id::text AS id, business, status, provider_message_id
       FROM platform.email_outbox
      WHERE id = '194f1db9-1402-4542-9061-d72a9362f573'::uuid
        AND status IN ('unknown', 'sending')
      LIMIT 1`,
  ).catch(() => []);
  return rows[0] ? { outboxId: rows[0].id, business: rows[0].business, status: rows[0].status, providerMessageId: rows[0].provider_message_id } : null;
}

async function unknownRecoveryAlreadySent(query: Query): Promise<boolean | null> {
  const rows = await query<{ status: string }>(
    `SELECT status FROM platform.email_outbox WHERE id = '194f1db9-1402-4542-9061-d72a9362f573'::uuid LIMIT 1`,
  ).catch(() => []);
  if (!rows[0]) return null;
  return rows[0].status === "sent";
}

async function readLiveOwnerSession(query: Query): Promise<Record<string, unknown> | null> {
  const present = await query<{ present: boolean }>(
    `SELECT to_regclass('platform.invoice_gmail_controlled_session') IS NOT NULL AS present`,
  ).catch(() => []);
  if (!present[0]?.present) return null;
  const rows = await query<{ session_id: string; run_id: string; status: string; deployment_id: string }>(
    `SELECT session_id::text AS session_id, run_id, status, deployment_id
       FROM platform.invoice_gmail_controlled_session
      WHERE status IN ('seeded', 'open')
      ORDER BY created_at DESC
      LIMIT 1`,
  ).catch(() => []);
  const row = rows[0];
  if (!row) return null;
  const receipts = await query<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM platform.invoice_gmail_admission_receipt
      WHERE kind = 'stage2cd-controlled-send-approval' AND run_id = $1`,
    [row.session_id],
  ).catch(() => []);
  return {
    sessionId: row.session_id,
    runId: row.run_id,
    status: row.status,
    deploymentId: row.deployment_id ?? "",
    bound: Boolean((row.deployment_id ?? "").trim()),
    sendAuthorized: Number(receipts[0]?.n ?? 0) === 1,
    brands: await ownerSessionBrands(query, row.session_id, row.run_id),
  };
}

async function ownerSessionBrands(query: Query, sessionId: string, runId: string) {
  const mode = await readSessionSendMode(query, sessionId);
  const businesses = mode === "emporo_only" ? (["emporo"] as const) : (["emoro", "emporo"] as const);
  return businesses.map((business) => {
    const pin = runScopedSessionFixtureIdentity(runId, business);
    return { business, jobId: pin.jobId, invoiceNumber: pin.invoiceNumber, orgId: "oro", sessionId };
  });
}

export async function seedOwnerSession(input: {
  query: Query;
  actor: string;
  manifestRaw: string;
  approvalSha256: string;
  env?: Record<string, string | undefined>;
}): Promise<{ ok: true; sessionId: string; runId: string; fixtures: unknown; brands: Array<{ business: "emoro" | "emporo"; jobId: string; invoiceNumber: string; orgId: string; sessionId: string }> } | { ok: false; reason: string }> {
  const env = input.env ?? process.env;
  if (!productionAdmissionEnabled(env)) return { ok: false, reason: "disabled" };
  const pinned = assertPinnedApproval(input.manifestRaw, env);
  if (!pinned.ok) return pinned;
  if (sha256Text(input.manifestRaw) !== input.approvalSha256.trim().toLowerCase()) return { ok: false, reason: "approval_sha256_mismatch" };
  const manifest = parseManifest(input.manifestRaw);
  if (!manifest) return { ok: false, reason: "approval_manifest_invalid" };
  if (manifest.kind !== STAGE2CD_SESSION_SEED_KIND) return { ok: false, reason: "approval_kind_mismatch" };
  const runtime = runtimeChecks(manifest, env);
  if (!runtime.ok) return runtime;
  const identity = await assertManifestDatabase(input.query, manifest, env);
  if (!identity.ok) return identity;
  const runId = String(manifest.run_id ?? "").trim();
  if (!runId) return { ok: false, reason: "run_id_required" };
  const sendMode = parseStage2cdSendMode(manifest.send_mode);
  if (!sendMode) return { ok: false, reason: "send_mode_invalid" };
  if (sendMode === "emporo_only" && !strictReconcileGuard(env).ok) return { ok: false, reason: "strict_reconcile_guard_failed" };
  const fixtures = await buildStage2cdSessionFixtures(runId, sendMode);
  const plan = planSha256ForSessionFixtures(fixtures);
  if (String(manifest.plan_sha256 ?? "").trim().toLowerCase() !== plan) return { ok: false, reason: "approval_plan_sha256_mismatch" };
  const pins = Array.isArray(manifest.fixtures) ? manifest.fixtures as Array<Record<string, string>> : [];
  const expectedBrands = sendMode === "emporo_only" ? (["emporo"] as const) : (["emoro", "emporo"] as const);
  if (pins.length !== expectedBrands.length) return { ok: false, reason: "approval_fixtures_required" };
  for (const business of expectedBrands) {
    const pin = runScopedSessionFixtureIdentity(runId, business);
    const row = pins.find((item) => item.invoice_number === pin.invoiceNumber);
    const built = fixtures.find((item) => item.invoiceNumber === pin.invoiceNumber);
    if (!row || !built) return { ok: false, reason: "approval_fixture_not_pinned" };
    if (row.business !== pin.business || row.job_id !== pin.jobId || row.notion_id !== pin.notionId) return { ok: false, reason: "approval_fixture_identity_mismatch" };
    if (row.tax_sha256 !== built.taxSha256 || row.companion_sha256 !== built.companionSha256) return { ok: false, reason: "fixture_hash_mismatch" };
  }
  const seeded = await runControlledSessionSeed({
    query: input.query,
    authorized: true,
    runId,
    actor: input.actor,
    approvalSha256: input.approvalSha256,
    expectedPlanSha256: plan,
    approvalBytes: Buffer.from(input.manifestRaw, "utf8"),
    windowStart: String(manifest.window_start ?? ""),
    windowEnd: String(manifest.window_end ?? ""),
    codeSha: runtime.codeSha,
    deploymentAnchor: runtime.anchor,
    sendMode,
  });
  if (!seeded.ok) return { ok: false, reason: seeded.reason };
  return {
    ok: true,
    sessionId: seeded.sessionId,
    runId,
    fixtures: seeded.fixtures,
    brands: expectedBrands.map((business) => {
      const pin = runScopedSessionFixtureIdentity(runId, business);
      return { business, jobId: pin.jobId, invoiceNumber: pin.invoiceNumber, orgId: "oro", sessionId: seeded.sessionId };
    }),
  };
}

export async function bindOwnerDeployment(input: {
  query: Query;
  actor: string;
  request: Request;
  templateRaw: string;
  approvalSha256: string;
  sessionId: string;
  env?: Record<string, string | undefined>;
}): Promise<{ ok: true; deploymentId: string; evidenceSha256: string } | { ok: false; reason: string }> {
  const env = input.env ?? process.env;
  if (!productionAdmissionEnabled(env)) return { ok: false, reason: "disabled" };
  const pinned = assertPinnedApproval(input.templateRaw, env);
  if (!pinned.ok) return pinned;
  if (sha256Text(input.templateRaw) !== input.approvalSha256.trim().toLowerCase()) return { ok: false, reason: "approval_sha256_mismatch" };
  const deploymentId = readRuntimeDeploymentId(env);
  if (!deploymentId) return { ok: false, reason: "deployment_id_required" };
  const materialized = materializeApprovedTemplate(input.templateRaw, input.sessionId, deploymentId);
  if (!materialized.ok) return materialized;
  const manifest = parseManifest(materialized.raw);
  if (!manifest || manifest.kind !== STAGE2CD_DEPLOYMENT_BIND_KIND) return { ok: false, reason: "approval_kind_mismatch" };
  const bindMode = parseStage2cdSendMode(manifest.send_mode);
  const sessionMode = await readSessionSendMode(input.query, input.sessionId);
  if (!bindMode || !sessionMode || bindMode !== sessionMode) return { ok: false, reason: "send_mode_mismatch" };
  if (sessionMode === "emporo_only" && !strictReconcileGuard(env).ok) return { ok: false, reason: "strict_reconcile_guard_failed" };
  const runtime = runtimeChecks(manifest, env);
  if (!runtime.ok) return runtime;
  const identity = await assertManifestDatabase(input.query, manifest, env);
  if (!identity.ok) return identity;
  const previousDeploymentId = String(manifest.previous_deployment_id ?? "").trim();
  const production = (env.VERCEL_ENV ?? "").trim() === "production";
  const { createTestDeploymentClient, STAGE2CD_VERCEL_PROJECT_ID, STAGE2CD_VERCEL_TEAM_ID } = await import("@/lib/platform/gmail-production/deployment-evidence");
  const { readGmailRouteTestHooks } = await import("@/lib/platform/gmail-production/route-test-hooks");
  const testRecord = (id: string) => ({
    id,
    readyState: "READY",
    sha: runtime.codeSha,
    projectId: STAGE2CD_VERCEL_PROJECT_ID,
    teamId: STAGE2CD_VERCEL_TEAM_ID,
    target: "production",
  });
  const bound = await bindSessionDeployment({
    query: input.query,
    sessionId: input.sessionId,
    runId: String(manifest.run_id ?? ""),
    deploymentId,
    previousDeploymentId,
    actor: input.actor,
    approvalSha256: sha256Text(materialized.raw),
    codeSha: runtime.codeSha,
    deploymentAnchor: runtime.anchor,
    windowStart: String(manifest.window_start ?? ""),
    windowEnd: String(manifest.window_end ?? ""),
    env,
    mode: production ? "production" : "isolated",
    servingHost: requestHost(input.request),
    controlPlane: !production && readGmailRouteTestHooks()
      ? createTestDeploymentClient({
        [deploymentId]: testRecord(deploymentId),
        [previousDeploymentId]: testRecord(previousDeploymentId),
      })
      : undefined,
  });
  if (!bound.ok) return bound;
  return { ok: true, deploymentId, evidenceSha256: bound.evidenceSha256 };
}

export async function authorizeOwnerSend(input: {
  query: Query;
  actor: string;
  templateRaw: string;
  approvalSha256: string;
  sessionId: string;
  env?: Record<string, string | undefined>;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const env = input.env ?? process.env;
  if ((env.STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED ?? "").trim() !== "true") return { ok: false, reason: "disabled" };
  const pinned = assertPinnedApproval(input.templateRaw, env);
  if (!pinned.ok) return pinned;
  if (sha256Text(input.templateRaw) !== input.approvalSha256.trim().toLowerCase()) return { ok: false, reason: "approval_sha256_mismatch" };
  const deploymentId = readRuntimeDeploymentId(env);
  const materialized = materializeApprovedTemplate(input.templateRaw, input.sessionId, deploymentId);
  if (!materialized.ok) return materialized;
  const manifest = parseManifest(materialized.raw);
  if (!manifest || manifest.kind !== STAGE2CD_CONTROLLED_SEND_KIND) return { ok: false, reason: "approval_kind_mismatch" };
  const sendMode = parseStage2cdSendMode(manifest.send_mode);
  if (!sendMode) return { ok: false, reason: "send_mode_invalid" };
  if (sendMode === "emporo_only" && !strictReconcileGuard(env).ok) return { ok: false, reason: "strict_reconcile_guard_failed" };
  return authorizeControlledSend({
    query: input.query,
    sessionId: input.sessionId,
    actor: input.actor,
    approvalBytes: Buffer.from(materialized.raw, "utf8"),
    approvalSha256: sha256Text(materialized.raw),
    env,
  });
}

export async function claimOwnerRunnerStart(input: {
  query: Query;
  sessionId: string;
  env?: Record<string, string | undefined>;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const env = input.env ?? process.env;
  if (!productionAdmissionEnabled(env)) return { ok: false, reason: "disabled" };
  if (!invoiceGmailProductionSendEnabled(env) || !invoiceGmailProductionApprovalEnabled(env)) {
    return { ok: false, reason: "disabled" };
  }
  const { queryTransactionRunner, runQueryTransaction } = await import("@/lib/platform/invoices/query-transaction");
  const { acquireStage2AdvisoryLock, lockControlledSessionRow, lockLegacyGatesInBusinessOrder, lockSessionGatesInBusinessOrder } = await import("@/lib/platform/gmail-production/lock-order");
  const { assertSessionSendAdmission } = await import("@/lib/platform/gmail-production/admission");
  if (!queryTransactionRunner(input.query)) return { ok: false, reason: "runner_start_failed" };
  try {
    return await runQueryTransaction(input.query, async (tx) => {
      await acquireStage2AdvisoryLock(tx);
      await lockControlledSessionRow(tx, input.sessionId);
      await lockLegacyGatesInBusinessOrder(tx);
      await lockSessionGatesInBusinessOrder(tx, input.sessionId);
      const admission = await assertSessionSendAdmission({
        query: tx,
        sessionId: input.sessionId,
        env,
        requireSendAuthorization: true,
      });
      if (!admission.ok) throw new Error(admission.reason);
      const sessionMode = await readSessionSendMode(tx, input.sessionId);
      if (!sessionMode) throw new Error("session_mode_unreadable");
      if (sessionMode === "emporo_only" && !strictReconcileGuard(env).ok) {
        throw new Error("strict_reconcile_guard_failed");
      }
      const rows = await tx<{ session_id: string }>(
        `UPDATE platform.invoice_gmail_controlled_session
            SET status = 'open'
          WHERE session_id = $1::uuid AND status = 'seeded' AND deployment_id <> ''
          RETURNING session_id::text AS session_id`,
        [input.sessionId],
      );
      if (rows.length !== 1) throw new Error("runner_already_started");
      return { ok: true as const };
    });
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "runner_start_failed" };
  }
}
