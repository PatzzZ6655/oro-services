import type { Query } from "@/lib/jobs/queries";

export const STAGE2CD_DEPLOYMENT_ANCHOR_ENV = "STAGE2CD_DEPLOYMENT_ANCHOR";
export const STAGE2CD_DEPLOYMENT_ID_ENV = "STAGE2CD_DEPLOYMENT_ID";
export const STAGE2CD_PRODUCTION_ADMISSION_FLAG = "STAGE2CD_PRODUCTION_ADMISSION_ENABLED";
export const STAGE2CD_DEPLOYMENT_BIND_KIND = "stage2cd-deployment-bind-approval";
export const STAGE2CD_OPERATION_RESERVE_MS = 25 * 60 * 1000;
export const STAGE2CD_SHUTDOWN_RESERVE_MS = 15 * 60 * 1000;
const DEPLOYMENT_ID = /^dpl_[A-Za-z0-9_]+$/;

export function productionAdmissionEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env[STAGE2CD_PRODUCTION_ADMISSION_FLAG] ?? "").trim() === "true";
}

export function readDeploymentAnchor(env: Record<string, string | undefined> = process.env): string {
  return (env[STAGE2CD_DEPLOYMENT_ANCHOR_ENV] ?? "").trim();
}

export function readRuntimeDeploymentId(env: Record<string, string | undefined> = process.env): string {
  return (env.VERCEL_DEPLOYMENT_ID ?? env[STAGE2CD_DEPLOYMENT_ID_ENV] ?? "").trim();
}

export function isDeploymentId(value: string): boolean {
  return DEPLOYMENT_ID.test(value.trim());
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

export async function bindSessionDeployment(input: {
  query: Query;
  sessionId: string;
  deploymentId: string;
  previousDeploymentId: string;
  actor: string;
  approvalSha256: string;
  codeSha: string;
  deploymentAnchor: string;
  windowStart: string;
  windowEnd: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!(await detectAdmissionSchemaReady(input.query))) return { ok: false, reason: "schema_070_required" };
  const deploymentId = input.deploymentId.trim();
  const previousDeploymentId = input.previousDeploymentId.trim();
  if (!isDeploymentId(deploymentId) || !isDeploymentId(previousDeploymentId)) {
    return { ok: false, reason: "deployment_id_invalid" };
  }
  if (deploymentId === previousDeploymentId) return { ok: false, reason: "stale_deployment_id_rejected" };
  const window = await assertAdmissionWindowOnDbClock({
    query: input.query,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
  });
  if (!window.ok) return window;
  const reserve = await assertWindowReserveOnDbClock({
    query: input.query,
    windowEnd: input.windowEnd,
    reserveMs: STAGE2CD_OPERATION_RESERVE_MS + STAGE2CD_SHUTDOWN_RESERVE_MS,
  });
  if (!reserve.ok) return reserve;
  const session = await input.query<{ status: string; deployment_id: string }>(
    `SELECT status, deployment_id FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`,
    [input.sessionId],
  );
  if (!session[0]) return { ok: false, reason: "session_missing" };
  if (session[0].status === "closed" || session[0].status === "revoked") {
    return { ok: false, reason: "session_lockback_immutable" };
  }
  if ((session[0].deployment_id ?? "").trim() && session[0].deployment_id !== deploymentId) {
    return { ok: false, reason: "deployment_already_bound" };
  }
  const consumed = await consumeAdmissionReceipt({
    query: input.query,
    approvalSha256: input.approvalSha256,
    kind: STAGE2CD_DEPLOYMENT_BIND_KIND,
    runId: "",
    codeSha: input.codeSha,
    deploymentAnchor: input.deploymentAnchor,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
    actor: input.actor,
    deploymentId,
  });
  if (!consumed.ok) return consumed;
  await input.query(
    `UPDATE platform.invoice_gmail_controlled_session
        SET deployment_id = $2, previous_deployment_id = $3
      WHERE session_id = $1::uuid AND status IN ('seeded', 'open')`,
    [input.sessionId, deploymentId, previousDeploymentId],
  );
  await input.query(
    `INSERT INTO platform.invoice_gmail_deployment_binding (
       session_id, deployment_id, previous_deployment_id, code_sha, approval_sha256, actor
     ) VALUES ($1::uuid, $2, $3, $4, $5, $6)
     ON CONFLICT (session_id) DO NOTHING`,
    [input.sessionId, deploymentId, previousDeploymentId, input.codeSha, input.approvalSha256, input.actor],
  );
  return { ok: true };
}

export async function detectAdmissionSchemaReady(query: Query): Promise<boolean> {
  const rows = await query<{ present: boolean }>(
    `SELECT to_regclass('platform.invoice_gmail_admission_receipt') IS NOT NULL AS present`,
  );
  return rows[0]?.present === true;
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
  if (!(await detectAdmissionSchemaReady(input.query))) return { ok: false, reason: "schema_070_required" };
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
