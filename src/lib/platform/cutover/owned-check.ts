import type { Query } from "@/lib/jobs/queries";
import { neonOnlyOn, neonPrimaryOn, notionExitGuardOn } from "@/lib/platform/cutover/flags";
import { ownDatabaseForCreatedAt } from "@/lib/platform/cutover/cutoff";
import { loadNeonJobMeta } from "@/lib/platform/cutover/neon-jobs";
import { openN2JobRuntime } from "./n2-runtime";
import { N1OwnershipHold, strictPageId, resolveN1Owner } from "./n1-ownership";
import { readNotionCreatedAt } from "@/lib/platform/jobs/created-at";

/** Job creation time for the cutoff. Own-database time wins when present; otherwise Notion created_time. */
export async function cutoffCreatedAtForJob(jobId: string, query?: Query | null, env: object = process.env): Promise<string> {
  const n2=await openN2JobRuntime({jobId,query,env});
  if (notionExitGuardOn(env)||n2) return (await resolveN1Owner({jobId,query:n2??query,env,mode:"read"})).createdAt;
  const meta = await loadNeonJobMeta(jobId, query).catch(() => null);
  const copied = (meta?.createdAt ?? "").trim();
  if (copied) return copied;
  if (neonOnlyOn(env)) return "";
  return readNotionCreatedAt(jobId);
}

/** True when the primary flag is on and this job was created after 7 December 2026 in Melbourne. Neon-only owns every job. */
export async function neonOwnsJobId(jobId: string, query?: Query | null, env: object = process.env): Promise<boolean> {
  const n2=await openN2JobRuntime({jobId,query,env});
  if (notionExitGuardOn(env)||n2) {
    const owner=await resolveN1Owner({jobId,query:n2??query,env,mode:"write"});
    // Most legacy boolean callers still use the supplied id for their next
    // write. Do not let a backup alias authorize writes to a copied row.
    if(owner.source==="neon"&&strictPageId(owner.id)!==strictPageId(jobId))throw new N1OwnershipHold("use_canonical_native_job");
    return owner.source==="neon";
  }
  if (!jobId.trim()) return false;
  if (neonOnlyOn(env)) return true;
  if (!neonPrimaryOn(env)) return false;
  return neonPrimaryOn(env) && ownDatabaseForCreatedAt(await cutoffCreatedAtForJob(jobId, query, env));
}
