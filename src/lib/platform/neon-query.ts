import { neon, neonConfig, Pool } from "@neondatabase/serverless";
import type { Query } from "@/lib/jobs/queries";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";

if (typeof WebSocket !== "undefined") {
  neonConfig.webSocketConstructor = WebSocket;
}

/** Stateless Neon HTTP reads/writes, plus a pinned Pool transaction for invoice identity writes. */
export function createNeonQuery(connectionString: string): Query {
  const sql = neon(connectionString);
  const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
  return attachQueryTransaction(query, async (fn) => {
    const pool = new Pool({ connectionString });
    const client = await pool.connect();
    try {
      return await withPgClientTransaction(client, fn);
    } finally {
      client.release();
      await pool.end();
    }
  });
}
