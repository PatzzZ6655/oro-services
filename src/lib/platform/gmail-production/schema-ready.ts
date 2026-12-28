import type { Query } from "@/lib/jobs/queries";

const STAGE1_TABLES = [
  "invoice_send_family_barrier",
  "invoice_gmail_send_attempt_ledger",
  "invoice_send_approval",
  "invoice_send_attachment",
  "invoice_gmail_send_gate",
  "invoice_published_pdf",
] as const;

export type Stage1SchemaStatus = "ready" | "absent" | "partial" | "error";

const cache = new WeakMap<Query, Stage1SchemaStatus>();

export function clearStage1SchemaReadyCache(query: Query): void {
  cache.delete(query);
}

function isUndefinedTable(error: unknown): boolean {
  const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const message = error instanceof Error ? error.message : String(error ?? "");
  return code === "42P01" || /relation .* does not exist/i.test(message);
}

/** Distinguishes confirmed pre-068 absence from query errors and partial schema. */
export async function detectStage1SchemaStatus(query: Query): Promise<Stage1SchemaStatus> {
  const cached = cache.get(query);
  if (cached !== undefined) return cached;
  try {
    const present = await query<{ name: string | null }>(
      `SELECT to_regclass('platform.invoice_send_family_barrier')::text AS name`,
    );
    if (!present[0]?.name) {
      cache.set(query, "absent");
      return "absent";
    }
    const tables = await query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'platform'
          AND table_name = ANY($1::text[])`,
      [STAGE1_TABLES],
    );
    const status: Stage1SchemaStatus = tables.length === STAGE1_TABLES.length ? "ready" : "partial";
    cache.set(query, status);
    return status;
  } catch (error) {
    if (isUndefinedTable(error)) {
      cache.set(query, "absent");
      return "absent";
    }
    return "error";
  }
}

export async function detectStage1SchemaReady(query: Query): Promise<boolean> {
  return (await detectStage1SchemaStatus(query)) === "ready";
}
