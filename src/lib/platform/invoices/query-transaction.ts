import type { Query } from "@/lib/jobs/queries";

export type QueryTransactionRunner = <T>(fn: (query: Query) => Promise<T>) => Promise<T>;

const runners = new WeakMap<Query, QueryTransactionRunner>();

export function attachQueryTransaction(query: Query, run: QueryTransactionRunner): Query {
  runners.set(query, run);
  return query;
}

export function queryTransactionRunner(query: Query): QueryTransactionRunner | undefined {
  return runners.get(query);
}

export async function runQueryTransaction<T>(query: Query, fn: (query: Query) => Promise<T>): Promise<T> {
  const run = runners.get(query);
  if (!run) {
    throw Object.assign(new Error("invoice write requires a connection-bound transaction"), { code: "A2_TX_REQUIRED" });
  }
  return run(fn);
}

export function attachPgPoolTransaction(query: Query, pool: { connect: () => Promise<{ query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }>; release: () => void }> }): Query {
  return attachQueryTransaction(query, async (fn) => {
    const client = await pool.connect();
    try {
      return await withPgClientTransaction(client, fn);
    } finally {
      client.release();
    }
  });
}

export async function withPgClientTransaction<T>(
  client: { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> },
  fn: (query: Query) => Promise<T>,
): Promise<T> {
  await client.query("BEGIN");
  const tx: Query = async (text, params = []) => (await client.query(text, params)).rows as never[];
  attachQueryTransaction(tx, async (fn) => fn(tx));
  try {
    const result = await fn(tx);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      throw rollbackError;
    }
    throw error;
  }
}
