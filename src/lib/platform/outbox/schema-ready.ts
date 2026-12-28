import type { Query } from "@/lib/jobs/queries";

const A9B2_COLUMNS = [
  "logical_send_key",
  "provider_message_id",
  "delivered_rfc_message_id",
  "transport",
  "revision_key",
] as const;

const A9B2_TABLES = [
  "email_send_attempt_ledger",
  "email_send_revision_auth",
] as const;

const cache = new WeakMap<Query, boolean>();

export function clearA9B2SchemaReadyCache(query: Query): void {
  cache.delete(query);
}

/** True only when every 067 column and table is present. Cached per query/pool. */
export async function detectA9B2SchemaReady(query: Query): Promise<boolean> {
  const cached = cache.get(query);
  if (cached !== undefined) return cached;
  try {
    const columns = await query<{ column_name: string }>(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_schema = 'platform'
          AND table_name = 'email_outbox'
          AND column_name = ANY($1::text[])`,
      [A9B2_COLUMNS],
    );
    const tables = await query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'platform'
          AND table_name = ANY($1::text[])`,
      [A9B2_TABLES],
    );
    const ready = columns.length === A9B2_COLUMNS.length && tables.length === A9B2_TABLES.length;
    cache.set(query, ready);
    return ready;
  } catch {
    cache.set(query, false);
    return false;
  }
}
