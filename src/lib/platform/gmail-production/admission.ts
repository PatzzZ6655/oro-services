import type { Query } from "@/lib/jobs/queries";

export const STAGE2CD_DEPLOYMENT_ANCHOR_ENV = "STAGE2CD_DEPLOYMENT_ANCHOR";
export const STAGE2CD_PRODUCTION_ADMISSION_FLAG = "STAGE2CD_PRODUCTION_ADMISSION_ENABLED";

export function productionAdmissionEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env[STAGE2CD_PRODUCTION_ADMISSION_FLAG] ?? "").trim() === "true";
}

export function readDeploymentAnchor(env: Record<string, string | undefined> = process.env): string {
  return (env[STAGE2CD_DEPLOYMENT_ANCHOR_ENV] ?? "").trim();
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
       approval_sha256, kind, run_id, code_sha, deployment_anchor, window_start, window_end, actor
     ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8)`,
    [
      input.approvalSha256,
      input.kind,
      input.runId,
      input.codeSha,
      input.deploymentAnchor,
      input.windowStart,
      input.windowEnd,
      input.actor,
    ],
  );
  return { ok: true };
}
