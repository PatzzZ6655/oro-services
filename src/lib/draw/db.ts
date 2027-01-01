import "server-only";

import pg from "pg";
import { publicRuntimeCheck } from "@/lib/jobs/public-schema-ready";
import { databaseConnectionString } from "@/lib/jobs/connection";
import { type Query } from "@/lib/jobs/queries";

let pool: pg.Pool | null = null;
const ensureSchema = publicRuntimeCheck("drawings");

function getPool(): pg.Pool {
  if (!pool) {
    pool = new pg.Pool({ connectionString: databaseConnectionString(process.env.DATABASE_URL ?? ""), max: 1 });
  }
  return pool;
}

const query: Query = async <T>(text: string, params: unknown[] = []) => {
  const result = await getPool().query(text, params);
  return result.rows as T[];
};

export async function drawingQuery(): Promise<Query> {
  if (!process.env.DATABASE_URL?.trim()) throw new Error("Drawings aren't connected.");
  await ensureSchema(query);
  return query;
}
