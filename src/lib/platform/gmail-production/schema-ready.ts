import type { Query } from "@/lib/jobs/queries";

const STAGE1_TABLES = [
  "invoice_send_family_barrier",
  "invoice_gmail_send_attempt_ledger",
  "invoice_send_approval",
  "invoice_send_attachment",
  "invoice_gmail_send_gate",
  "invoice_published_pdf",
] as const;

const STAGE1_SCHEMA_SQL = `SELECT count(*) AS present
       FROM unnest($1::text[]) AS expected(name)
      WHERE to_regclass('platform.' || expected.name) IS NOT NULL`;

export type Stage1SchemaStatus = "ready" | "absent" | "partial" | "error";

/** Compatibility no-op. Schema readiness is uncached and always reads live database state. */
export function clearStage1SchemaReadyCache(_query: Query): void {}

function parsePresentCount(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && Number.isInteger(value) ? value : null;
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

/** Distinguishes confirmed pre-068 absence from query errors and partial schema. Uncached and fail-closed. */
export async function detectStage1SchemaStatus(query: Query): Promise<Stage1SchemaStatus> {
  try {
    const rows: unknown = await query<{ present: unknown }>(STAGE1_SCHEMA_SQL, [[...STAGE1_TABLES]]);
    if (!Array.isArray(rows) || rows.length !== 1) return "error";
    const row = rows[0];
    if (row == null || typeof row !== "object") return "error";
    const present = parsePresentCount((row as { present?: unknown }).present);
    if (present === null) return "error";
    if (present === 0) return "absent";
    if (present === STAGE1_TABLES.length) return "ready";
    if (present > 0 && present < STAGE1_TABLES.length) return "partial";
    return "error";
  } catch {
    return "error";
  }
}

export async function detectStage1SchemaReady(query: Query): Promise<boolean> {
  return (await detectStage1SchemaStatus(query)) === "ready";
}

const STAGE2CD_RECOVERY_TABLES = [
  "invoice_gmail_controlled_session",
  "invoice_gmail_session_gate",
  "invoice_gmail_session_fixture",
  "invoice_gmail_void_audit",
] as const;

export async function detectStage2cdRecoverySchemaStatus(query: Query): Promise<Stage1SchemaStatus> {
  try {
    const rows: unknown = await query<{ present: unknown }>(STAGE1_SCHEMA_SQL, [[...STAGE2CD_RECOVERY_TABLES]]);
    if (!Array.isArray(rows) || rows.length !== 1) return "error";
    const row = rows[0];
    if (row == null || typeof row !== "object") return "error";
    const present = parsePresentCount((row as { present?: unknown }).present);
    if (present === null) return "error";
    if (present === 0) return "absent";
    if (present === STAGE2CD_RECOVERY_TABLES.length) return "ready";
    if (present > 0 && present < STAGE2CD_RECOVERY_TABLES.length) return "partial";
    return "error";
  } catch {
    return "error";
  }
}

export async function detectStage2cdRecoverySchemaReady(query: Query): Promise<boolean> {
  return (await detectStage2cdRecoverySchemaStatus(query)) === "ready";
}

const STAGE2CD_RECOVERY_TRIGGERS = [
  "invoice_gmail_void_audit_append_only",
  "invoice_gmail_controlled_session_immutable",
  "invoice_gmail_session_gate_immutable",
  "email_outbox_voided_immutable",
] as const;

export async function detectStage2cdRecoveryTriggersReady(query: Query): Promise<boolean> {
  try {
    const rows = await query<{ present: unknown }>(
      `SELECT count(*) AS present
         FROM unnest($1::text[]) AS expected(name)
        WHERE EXISTS (
          SELECT 1 FROM pg_trigger t
          JOIN pg_class c ON c.oid = t.tgrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'platform' AND t.tgname = expected.name AND NOT t.tgisinternal
        )`,
      [[...STAGE2CD_RECOVERY_TRIGGERS]],
    );
    return parsePresentCount(rows[0]?.present) === STAGE2CD_RECOVERY_TRIGGERS.length;
  } catch {
    return false;
  }
}

export async function recoverySchemaAllowsSessionGates(query: Query): Promise<
  { ok: true; ready: boolean } | { ok: false; reason: string }
> {
  const status = await detectStage2cdRecoverySchemaStatus(query);
  if (status === "ready") {
    if (!(await detectStage2cdRecoveryTriggersReady(query))) return { ok: false, reason: "schema_069_partial" };
    return { ok: true, ready: true };
  }
  if (status === "partial" || status === "error") return { ok: false, reason: "schema_069_partial" };
  try {
    const ledger = await query<{ migration_id: string }>(
      `SELECT migration_id FROM platform.schema_migrations WHERE migration_id = $1`,
      ["069_phase9b2_stage2cd_session_recovery.sql"],
    );
    if (ledger.length > 0) return { ok: false, reason: "schema_069_missing" };
  } catch {
    return { ok: false, reason: "schema_069_unverified" };
  }
  return { ok: true, ready: false };
}
