import type { Query } from "@/lib/jobs/queries";
import { emailIsMuted, phoneIsMuted, muteJobKey, type ContactMute } from "@/lib/platform/contacts/mute";

type NoteContact = { jobId: string; tenantPhone?: string; tenantEmail?: string; vacant?: boolean };

/** The home page's one-tap call must respect the current per-job wrong-number flag.
 * If mute verification is unavailable, retain the work order but no direct channels. */
export async function verifiedNoteContacts<T extends NoteContact>(jobs: readonly T[], query: Query | null): Promise<T[]> {
  const hidden = () => jobs.map(job => ({...job, tenantPhone:"",tenantEmail:""}));
  if (!query) return hidden();
  const ids=[...new Set(jobs.map(job=>muteJobKey(job.jobId)))];
  if (!ids.length) return [];
  try {
    const rows=await query<{job_id:string;kind:string;value:string}>(`SELECT job_id,kind,value FROM platform.contact_mutes WHERE lower(replace(job_id,'-',''))=ANY($1::text[])`,[ids]);
    const byJob=new Map<string,ContactMute[]>();
    for (const row of rows) {
      if (row.kind!=="phone"&&row.kind!=="email") continue;
      const key=muteJobKey(row.job_id),group=byJob.get(key)??[];
      group.push({kind:row.kind,value:row.value});byJob.set(key,group);
    }
    return jobs.map(job=>{
      const mutes=byJob.get(muteJobKey(job.jobId))??[];
      return {...job,tenantPhone:job.vacant||phoneIsMuted(job.tenantPhone??"",mutes)?"":job.tenantPhone,
        tenantEmail:job.vacant||emailIsMuted(job.tenantEmail??"",mutes)?"":job.tenantEmail};
    });
  } catch { return hidden(); }
}
