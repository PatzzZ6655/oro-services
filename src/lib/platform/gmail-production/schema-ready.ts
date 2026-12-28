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
