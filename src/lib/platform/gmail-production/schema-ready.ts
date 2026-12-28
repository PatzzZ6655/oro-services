import type { Query } from "@/lib/jobs/queries";

const STAGE1_TABLES = [
  "invoice_send_family_barrier",
  "invoice_gmail_send_attempt_ledger",
  "invoice_send_approval",
  "invoice_send_attachment",
  "invoice_gmail_send_gate",
] as const;

const cache = new WeakMap<Query, boolean>();

export function clearStage1SchemaReadyCache(query: Query): void {
  cache.delete(query);
}

/** True only when every 068 table is present. Cached per query/pool. */
export async function detectStage1SchemaReady(query: Query): Promise<boolean> {
  const cached = cache.get(query);
  if (cached !== undefined) return cached;
  try {
    const tables = await query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'platform'
          AND table_name = ANY($1::text[])`,
      [STAGE1_TABLES],
    );
    const ready = tables.length === STAGE1_TABLES.length;
    cache.set(query, ready);
    return ready;
  } catch {
    cache.set(query, false);
    return false;
  }
}
