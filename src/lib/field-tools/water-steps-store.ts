import "server-only";

import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { databaseConnectionString } from "@/lib/jobs/connection";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { isScenario, type WaterJob, type WaterJobSummary } from "@/lib/field-tools/water-steps";

const jobId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let pool: pg.Pool | null = null;
let ready: Promise<void> | null = null;

function getPool(): pg.Pool {
  if (!pool) pool = new pg.Pool({ connectionString: databaseConnectionString(process.env.DATABASE_URL ?? ""), max: 1 });
  return pool;
}

const query: Query = async <T>(text: string, params: unknown[] = []) => {
  const result = await getPool().query(text, params);
  return result.rows as T[];
};

function migrate(): Promise<void> {
  ready ??= (async () => {
    const sql = readFileSync(join(process.cwd(), "db/migrations/005_water_steps.sql"), "utf8");
    for (const statement of sqlStatements(sql)) await getPool().query(statement);
  })();
  return ready;
}

export async function waterStepsQuery(): Promise<Query> {
  if (!process.env.DATABASE_URL?.trim()) throw new Error("Water steps aren't connected.");
  await migrate();
  return query;
}

function clip(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

export function parseWaterJob(value: unknown, id: string): WaterJob | null {
  if (!value || typeof value !== "object") return null;
  const body = value as Partial<WaterJob>;
  if (!jobId.test(id)) return null;
  const authority = body.authority === "yvw" || body.authority === "sew" || body.authority === "other" ? body.authority : null;
  const scenario = typeof body.scenario === "string" && isScenario(body.scenario) ? body.scenario : null;
  if (!authority || !scenario) return null;
  const ticks: Record<string, boolean> = {};
  if (body.ticks && typeof body.ticks === "object") {
    for (const [key, ticked] of Object.entries(body.ticks)) {
      if (/^[a-z0-9-]{1,40}$/.test(key)) ticks[key] = ticked === true;
    }
  }
  const distributor = body.distributor === "ausnet" || body.distributor === "multinet" || body.distributor === "agn" ? body.distributor : "";
  const worksFinished = typeof body.worksFinished === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.worksFinished) ? body.worksFinished : "";
  return {
    id,
    address: clip(body.address, 180),
    authority,
    scenario,
    councilName: clip(body.councilName, 80),
    distributor,
    ticks,
    applicationNumber: clip(body.applicationNumber, 80),
    pic: clip(body.pic, 80),
    approvalRef: clip(body.approvalRef, 80),
    worksFinished,
    notes: typeof body.notes === "string" ? body.notes.replace(/\s+/g, " ").trim().slice(0, 2000) : "",
    updatedAt: "",
  };
}

export function isWaterJobId(value: string): boolean {
  return jobId.test(value);
}

export async function listWaterJobs(db: Query, ownerEmail: string): Promise<WaterJobSummary[]> {
  const rows = await db<{ id: string; address: string; scenario: string; updated_at: Date | string }>(
    `SELECT id, address, scenario, updated_at FROM staff_water_steps WHERE owner_email = $1 ORDER BY updated_at DESC`,
    [ownerEmail],
  );
  return rows.map((row) => ({
    id: row.id,
    address: row.address,
    scenario: row.scenario,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : new Date(row.updated_at).toISOString(),
  }));
}

export async function readWaterJob(db: Query, ownerEmail: string, id: string): Promise<WaterJob | null> {
  if (!isWaterJobId(id)) return null;
  const rows = await db<{ body: string; updated_at: Date | string }>(
    `SELECT body, updated_at FROM staff_water_steps WHERE id = $1 AND owner_email = $2`,
    [id, ownerEmail],
  );
  const row = rows[0];
  if (!row) return null;
  const job = parseWaterJob(JSON.parse(row.body), id);
  if (!job) return null;
  job.updatedAt = row.updated_at instanceof Date ? row.updated_at.toISOString() : new Date(row.updated_at).toISOString();
  return job;
}

export async function saveWaterJob(db: Query, ownerEmail: string, job: WaterJob): Promise<{ updatedAt: string } | { error: string }> {
  if (!job.address) return { error: "Type the job address." };
  const now = new Date().toISOString();
  const body = JSON.stringify({ ...job, updatedAt: now });
  const existing = await db<{ owner_email: string }>(`SELECT owner_email FROM staff_water_steps WHERE id = $1`, [job.id]);
  if (existing[0] && existing[0].owner_email !== ownerEmail) return { error: "That checklist was not found." };
  if (existing[0]) {
    await db(
      `UPDATE staff_water_steps SET address = $2, authority = $3, scenario = $4, body = $5, updated_at = $6 WHERE id = $1 AND owner_email = $7`,
      [job.id, job.address, job.authority, job.scenario, body, now, ownerEmail],
    );
  } else {
    await db(
      `INSERT INTO staff_water_steps (id, owner_email, address, authority, scenario, body, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [job.id, ownerEmail, job.address, job.authority, job.scenario, body, now],
    );
  }
  return { updatedAt: now };
}
