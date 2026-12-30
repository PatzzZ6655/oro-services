import "server-only";

import { unstable_cache } from "next/cache";
import { findSmsPick, readSmsPickById, readSmsPicks, type SmsPick } from "@/lib/sms-job-pick";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { openN2AggregateRuntime } from "@/lib/platform/cutover/n2-runtime";
import { loadN2RoutedJobs } from "@/lib/sms-reply-jobs";
import { smsPicksFromNeonRoster } from "@/lib/neon-sms-picks";
import { sameSmsJob } from "@/lib/sms-job-pick";
import type { FetchLike } from "@/lib/platform/notion";

export type SmsPickLoad = { ok: true; jobs: SmsPick[] } | { ok: false; message: string };

async function loadNeonSmsPicks(id?:string):Promise<SmsPickLoad>{
  try {
    const query=await openN2AggregateRuntime();
    if(!query)throw Error("Neon authority unavailable.");
    const jobs=await loadN2RoutedJobs(query);
    const chosen=id?jobs.filter(j=>sameSmsJob(j.jobId,id)):jobs;
    return {ok:true,jobs:await smsPicksFromNeonRoster(query,chosen)};
  } catch {return {ok:false,message:"The job data sources or contact identities could not be verified."};}
}

async function loadSmsPicksLive(): Promise<SmsPickLoad> {
  if(neonOnlyOn())return loadNeonSmsPicks();
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return { ok: false, message: "Jobs database not connected." };
  const fetchImpl: FetchLike = async (input, init) => {
    const first = await fetch(input, { ...init, cache: "no-store" });
    if (first.status !== 429) return first;
    await new Promise((resolve) => setTimeout(resolve, 500));
    return fetch(input, { ...init, cache: "no-store" });
  };
  try {
    return { ok: true, jobs: await readSmsPicks(token, fetchImpl) };
  } catch {
    return { ok: false, message: "The job list could not be loaded." };
  }
}

/** One read of both job databases, reused for a minute. Query only. */
const legacyCachedSmsPicks = unstable_cache(loadSmsPicksLive, ["sms-job-picks"], { revalidate: 60 });
// No stale cached or Notion contacts after authority switches.
export async function loadSmsPicks():Promise<SmsPickLoad>{return neonOnlyOn()?loadNeonSmsPicks():legacyCachedSmsPicks();}

/** The cached list first, then one live page read. A missing row is not a one-tenant draft. */
export async function resolveSmsPick(id: string): Promise<{ job: SmsPick | null; message: string }> {
  const key = id.trim();
  if (!key) return { job: null, message: "" };
  if(neonOnlyOn()){
    const current=await loadNeonSmsPicks(key);
    return current.ok?{job:findSmsPick(current.jobs,key),message:current.jobs.length?"":"That job was not found."}:{job:null,message:current.message};
  }
  const loaded = await loadSmsPicks().catch(() => ({ ok: false as const, message: "The job list could not be loaded." }));
  const listed = loaded.ok ? findSmsPick(loaded.jobs, key) : null;
  if (listed) return { job: listed, message: "" };
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  const live = token ? await readSmsPickById(key, token).catch(() => null) : null;
  if (live) return { job: live, message: "" };
  return { job: null, message: loaded.ok ? "That job was not found." : loaded.message };
}
