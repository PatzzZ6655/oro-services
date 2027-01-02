import { lookup } from "node:dns/promises";
import type { Query } from "@/lib/jobs/queries";
import { n2LoopbackIdentity, readN2DatabaseIdentity } from "@/lib/platform/cutover/n2-formal-schema";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";

const loopbackHosts = new Set(["127.0.0.1", "::1"]);
const a2Name = /^a2_[a-f0-9]{32}$/;

type Env = Record<string, string | undefined>;

/** Production and Vercel runtimes cannot open the isolated local facility. */
export function isolatedLocalRuntimeBlocked(env: Env = process.env): boolean {
  if ((env.NODE_ENV ?? "") === "production") return true;
  if (env.VERCEL || env.VERCEL_ENV || env.VERCEL_URL || env.VERCEL_TARGET_ENV || env.NOW_REGION) return true;
  return false;
}

function neonTainted(value: string): boolean {
  const text = value.toLowerCase();
  return text.includes("neon.tech") || text.includes("neon.branch") || text.includes(testBranchId) || text.includes(productionBranchId);
}

/** URL shape only. Host must be a loopback literal, never the name localhost. */
export function isolatedLocalUrlShape(url: string): { ok: true; host: string; database: string } | { ok: false } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false };
  }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) return { ok: false };
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!loopbackHosts.has(host) || !a2Name.test(database)) return { ok: false };
  if (neonTainted(parsed.hostname) || neonTainted(url) || parsed.searchParams.has("host") || parsed.searchParams.has("branch")) return { ok: false };
  return { ok: true, host, database };
}

async function resolvedLoopback(host: string): Promise<boolean> {
  if (!loopbackHosts.has(host)) return false;
  try {
    const found = await lookup(host, { all: true });
    return found.length > 0 && found.every((row) => loopbackHosts.has(row.address));
  } catch {
    return false;
  }
}

/** Admit only a real loopback a2_* database with no Neon metadata. */
export async function admitIsolatedLocalPg(url: string, query: Query, env: Env = process.env): Promise<boolean> {
  if (isolatedLocalRuntimeBlocked(env)) return false;
  const shape = isolatedLocalUrlShape(url);
  if (!shape.ok) return false;
  if (!(await resolvedLoopback(shape.host))) return false;
  try {
    const identity = await readN2DatabaseIdentity(query);
    if (!n2LoopbackIdentity(identity)) return false;
    if (identity.db !== shape.database) return false;
    if (identity.branch || identity.project || identity.endpoint) return false;
    return true;
  } catch {
    return false;
  }
}

export async function isolatedLoopbackQuery(query: Query): Promise<boolean> {
  try {
    return n2LoopbackIdentity(await readN2DatabaseIdentity(query));
  } catch {
    return false;
  }
}
