import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import { resolveN1Owner } from "@/lib/platform/cutover/n1-ownership";
import { loadNeonJob } from "@/lib/platform/cutover/neon-jobs";
import { isDepartStyleTestJob } from "@/lib/jobs-app/depart-test-job";
import { reportAgencyCompanyName } from "@/lib/platform/reports/plumbing/format";
import type { FieldDraftIdentity } from "@/lib/platform/reports/plumbing/field-draft-store";
export async function resolveFieldDraftIdentity(query:Query,business:Business,jobId:string,mode:"read"|"write"):Promise<FieldDraftIdentity|null>{
 try{
  const owner=await resolveN1Owner({jobId,business,query,mode});
  if(owner.source!=="neon"||owner.business!==business)return null;
  const job=await loadNeonJob(business,owner.id,query);
  if(!job||!job.address.trim()||isDepartStyleTestJob({title:job.title,address:job.address,phones:job.contacts.map(c=>c.phone)}))return null;
  return {orgId:"oro",business,jobId:owner.id,address:job.address.trim().slice(0,500),agencyCompanyName:reportAgencyCompanyName(job.customer)};
 }catch{return null;}
}
