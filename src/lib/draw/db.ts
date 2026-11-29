import "server-only";

import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { databaseConnectionString } from "@/lib/jobs/connection";
import { sqlStatements, type Query } from "@/lib/jobs/queries";

let pool: pg.Pool | null = null;
let ready: Promise<void> | null = null;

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

function migrate(): Promise<void> {
  ready ??= (async () => {
    for (const file of ["002_drawings.sql", "003_drawing_images.sql"]) {
      const sql = readFileSync(join(process.cwd(), "db/migrations", file), "utf8");
      for (const statement of sqlStatements(sql)) await getPool().query(statement);
    }
  })();
  return ready;
}

export async function drawingQuery(): Promise<Query> {
  if (!process.env.DATABASE_URL?.trim()) throw new Error("Drawings aren't connected.");
  await migrate();
  return query;
}
