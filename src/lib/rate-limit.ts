import pg from "pg";
import { publicRuntimeCheck } from "@/lib/jobs/public-schema-ready";
import type { Query } from "@/lib/jobs/queries";
import { databaseConnectionString, publicRuntimeDatabaseUrl } from "@/lib/jobs/connection";

const windowMs = 10 * 60 * 1000;
const maxHits = 5;

const hits = new Map<string, number[]>();
let pool: pg.Pool | null = null;
const ensureSchema = publicRuntimeCheck("enquiryRate");

export type RateQuery = (text: string, params?: unknown[]) => Promise<Array<{ n?: number | string }>>;

/** A missing address must not share one bucket, or one caller could block everyone else. */
export function rateLimitKey(key: string): string | null {
  const ip = key.trim();
  if (!ip || ip === "unknown") return null;
  return ip.slice(0, 80);
}

export function allowFromMemory(ip: string, now = Date.now()): boolean {
  const recent = (hits.get(ip) ?? []).filter((time) => now - time < windowMs);
  if (recent.length >= maxHits) {
    hits.set(ip, recent);
    return false;
  }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 1000) {
    for (const [storedKey, times] of hits) {
      if (times.every((time) => now - time >= windowMs)) hits.delete(storedKey);
    }
  }
  return true;
}

export function resetEnquiryLimits(): void {
  hits.clear();
}

export async function recordSharedHit(query: RateQuery, ip: string): Promise<boolean> {
  await query("DELETE FROM enquiry_rate WHERE at < now() - interval '10 minutes'");
  const rows = await query("SELECT count(*) AS n FROM enquiry_rate WHERE ip = $1", [ip]);
  const count = Number(rows[0]?.n ?? 0);
  if (count >= maxHits) return false;
  await query("INSERT INTO enquiry_rate (ip) VALUES ($1)", [ip]);
  return true;
}

function enquiryPool(): pg.Pool | null {
  const url = publicRuntimeDatabaseUrl("enquiry");
  if (!url) return null;
  pool ??= new pg.Pool({ connectionString: databaseConnectionString(url), max: 1 });
  return pool;
}

async function allowFromDatabase(ip: string, db: pg.Pool): Promise<boolean> {
  const inspect: Query = async <T>(text: string, params: unknown[] = []) => {
    const result = await db.query(text, params);
    return result.rows as T[];
  };
  await ensureSchema(inspect);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const allowed = await recordSharedHit(async (text, params = []) => {
      const result = await client.query(text, params);
      return result.rows as Array<{ n?: number | string }>;
    }, ip);
    await client.query("COMMIT");
    return allowed;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function allowEnquiry(key: string): Promise<boolean> {
  const ip = rateLimitKey(key);
  if (!ip) return true;
  const db = enquiryPool();
  if (!db) return allowFromMemory(ip);
  try {
    return await allowFromDatabase(ip, db);
  } catch {
    // A database failure must not stop every enquiry.
    return allowFromMemory(ip);
  }
}

export function clientAddress(headerStore: Headers): string {
  const forwarded = headerStore.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 80);
  }
  return headerStore.get("x-real-ip")?.slice(0, 80) ?? "";
}
