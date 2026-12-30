import type { Query } from "@/lib/jobs/queries";
import type { SmsOpenJob } from "@/lib/sms-reply-jobs";
import type { SmsPick } from "@/lib/sms-job-pick";
import { strictPageId } from "@/lib/platform/cutover/n1-ownership";
import { groupOwnedContacts } from "@/lib/platform/cutover/owned-contact-groups";
import { splitSmsContacts } from "@/lib/jobs-app/temporary-contact";
import { tenantWorkDescription } from "@/lib/jobs-app/tenant-text";
import { businessLabel } from "@/lib/jobs-app/types";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { placeholderKind } from "@/lib/platform/fields";
import { hiddenPhone } from "@/lib/platform/jobs/edit";
import { phoneIsMuted, type ContactMute } from "@/lib/platform/contacts/mute";

type Linked = { job_id: string; business: string; id: string; name: string | null; phone: string | null; email: string | null; role?: string | null; note?: string | null };
type Customer = { job_id: string; business: string; name: string | null; phone: string | null };
type Mute = { job_id: string; kind: string; value: string };
const compact = strictPageId;

/** Bulk-read only the canonical roster, from its own brand and job relations.
 * A contact/tenant mirror is grouped using the same rules as the job detail UI.
 * No Notion read, no provider call, no weak property/address matching. */
export async function smsPicksFromNeonRoster(query: Query, roster: readonly SmsOpenJob[]): Promise<SmsPick[]> {
 const map=new Map<string,SmsOpenJob>();
 for(const j of roster){
  const id=compact(j.jobId);
  if(map.has(id))throw Error("Ambiguous SMS job identity.");
  if(j.business!=="emoro"&&j.business!=="emporo")throw Error("Invalid SMS brand.");
  map.set(id,j);
 }
 const ids=[...map.keys()];
 if(!ids.length)return [];
 const [linked,tenants,customers,muteRows]=await Promise.all([
  query<Linked>(`SELECT j.notion_id AS job_id,j.business,c.notion_id id,c.name,c.phone,c.email,jc.role,jc.note
    FROM platform.job_contacts jc JOIN platform.contacts c ON c.notion_id=jc.contact_id
    JOIN platform.jobs j ON lower(replace(j.notion_id,'-',''))=lower(replace(jc.job_id,'-',''))
    WHERE lower(replace(j.notion_id,'-',''))=ANY($1::text[]) AND coalesce(j.inactive,false)=false AND c.business=j.business AND jc.role<>'customer'`,[ids]),
  query<Linked>(`SELECT j.notion_id AS job_id,j.business,t.id,t.name,t.phone,t.email
    FROM platform.job_tenants t JOIN platform.jobs j ON lower(replace(j.notion_id,'-',''))=lower(replace(t.job_id,'-',''))
    WHERE lower(replace(j.notion_id,'-',''))=ANY($1::text[]) AND coalesce(j.inactive,false)=false AND t.business=j.business`,[ids]),
  query<Customer>(`SELECT j.notion_id AS job_id,j.business,c.name,c.phone
    FROM platform.jobs j LEFT JOIN platform.contacts c ON c.notion_id=j.customer_id AND c.business=j.business AND c.role='customer'
    WHERE lower(replace(j.notion_id,'-',''))=ANY($1::text[]) AND coalesce(j.inactive,false)=false`,[ids]),
  query<Mute>(`SELECT job_id,kind,value FROM platform.contact_mutes WHERE lower(replace(job_id,'-',''))=ANY($1::text[])`,[ids]),
 ]);
 const exact=(row:{job_id:string;business:string})=>{const job=map.get(compact(row.job_id));if(!job||row.business!==job.business)throw Error("SMS contact brand mismatch.");return job;};
 for(const row of [...linked,...tenants,...customers])exact(row);
 const picks:SmsPick[]=[];
 for(const [id,job] of map){
  const customer=customers.filter(c=>compact(c.job_id)===id);
  if(customer.length!==1)throw Error("SMS job/customer identity unavailable.");
  const mutes:ContactMute[]=muteRows.filter(m=>compact(m.job_id)===id&&m.kind==="phone").map(m=>({kind:"phone",value:m.value}));
  const phone=(raw:string|null|undefined)=>{const value=normalizePhone(raw??"")??"";return !value||hiddenPhone(value)||phoneIsMuted(value,mutes)?"":value;};
  const groups=groupOwnedContacts(linked.filter(r=>compact(r.job_id)===id),tenants.filter(r=>compact(r.job_id)===id));
  const people=groups.map(g=>g.contact).filter(c=>!placeholderKind(c.name,c.email)).map(c=>({name:c.name,role:c.role,phone:phone(c.phone),note:c.note}));
  const split=splitSmsContacts(people);
  const primary=split.tenants[0];
  const pm=customer[0]!;
  picks.push({id:job.jobId,business:job.business,title:job.title,address:job.address,status:job.status,
    vacant:job.vacant===true,tenantName:primary?.name??"",tenantPhone:primary?.phone??"",tenants:split.tenants,
    temporaryContacts:split.temporaryContacts,pmName:pm.name==="Customer"?"":pm.name??"",pmPhone:phone(pm.phone),
    brand:businessLabel(job.business),description:tenantWorkDescription(job.description??"")});
 }
 return picks;
}
