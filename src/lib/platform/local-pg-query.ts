import pg from "pg";
import type { Query } from "@/lib/jobs/queries";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";

const { Pool } = pg;
const pools = new Map<string, pg.Pool>();

function localPool(connectionString: string): pg.Pool {
  const existing = pools.get(connectionString);
  if (existing) return existing;
  const pool = new Pool({ connectionString, max: 4 });
  pool.on("error", () => undefined);
  pools.set(connectionString, pool);
  return pool;
}

/** Local isolated PostgreSQL only. Never used for Neon production hosts. */
export function createLocalPgQuery(connectionString: string): Query {
  const pool = localPool(connectionString);
  const query: Query = async (text, params = []) => (await pool.query(text, params)).rows as never[];
  return attachQueryTransaction(query, async (fn) => {
    const client = await pool.connect();
    try {
      return await withPgClientTransaction(client, fn);
    } finally {
      client.release();
    }
  });
}
