import pg from "pg";
import type { Query } from "@/lib/jobs/queries";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";

const { Pool } = pg;

/** Local isolated PostgreSQL only. Never used for Neon production hosts. */
export function createLocalPgQuery(connectionString: string): Query {
  const pool = new Pool({ connectionString });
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
