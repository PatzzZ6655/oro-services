import { readJobsSession } from "@/lib/jobs-app/session";
import { readSession } from "@/lib/auth/session";

/** A raw manual SMS contains only caller-supplied information. A linked job
 * reads the company's private records, so either existing staff session is required. */
export async function mayReadLinkedSms(jobId: string, jobsToken?: string, staffToken?: string): Promise<boolean> {
  if (!jobId.trim()) return true;
  try { if (await readJobsSession(jobsToken)) return true; } catch { /* stale or unavailable session */ }
  try { return Boolean(await readSession(staffToken)); } catch { return false; }
}

/** Retry after sign-in without echoing old contact details or an external URL. */
export function linkedSmsRetryHref(jobId: string, business: string): string {
  const trimmed=jobId.trim();
  if (!/^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(trimmed))return "/jobs";
  const params=new URLSearchParams({job:trimmed});
  if(business==="emoro"||business==="emporo")params.set("business",business);
  return `/sms/choose?${params.toString()}`;
}
