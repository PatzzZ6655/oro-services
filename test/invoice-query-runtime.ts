import pg from "pg";
import type { Query } from "@/lib/jobs/queries";
import { attachPgPoolTransaction, attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";

const { Client } = pg;

export function attachPgMemInvoiceRuntime(
  db: { public: { registerFunction: (input: never) => unknown } },
  pool: { connect: () => Promise<{ query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }>; release: () => void }> },
  query: Query,
): Query {
  db.public.registerFunction({
    name: "replace",
    args: ["text", "text", "text"],
    returns: "text",
    implementation: (value: string, search: string, replacement: string) => String(value ?? "").split(String(search)).join(String(replacement)),
  } as never);
  db.public.registerFunction({
    name: "hashtext",
    args: ["text"],
    returns: "int",
    implementation: (value: string) => {
      let hash = 0;
      for (const char of String(value ?? "")) hash = Math.imul(hash, 31) + char.charCodeAt(0) | 0;
      return hash;
    },
  } as never);
  db.public.registerFunction({
    name: "pg_advisory_xact_lock",
    args: ["int"],
    returns: "bool",
    implementation: () => true,
  } as never);
  return attachPgPoolTransaction(query, pool);
}

export function pinnedClientQuery(client: pg.PoolClient): Query {
  const query: Query = async (text, params = []) => (await client.query(text, params)).rows as never[];
  return attachQueryTransaction(query, (fn) => withPgClientTransaction(client, fn));
}

export function statelessPgQuery(connectionString: string): Query {
  const query: Query = async (text, params = []) => {
    const client = new Client({ connectionString });
    await client.connect();
    try {
      return (await client.query(text, params)).rows as never[];
    } finally {
      await client.end();
    }
  };
  return attachQueryTransaction(query, async (fn) => {
    const client = new Client({ connectionString });
    await client.connect();
    try {
      return await withPgClientTransaction(client, fn);
    } finally {
      await client.end();
    }
  });
}
