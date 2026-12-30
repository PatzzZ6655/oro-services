import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import type { JobContact } from "@/lib/jobs-app/job-record";
import { contactRole, type ContactRole } from "@/lib/jobs-app/contact-groups";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { hiddenEmail, hiddenName, hiddenPhone } from "@/lib/platform/jobs/edit";
import { clipContactNote } from "@/lib/jobs-app/temporary-contact";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";

type ContactRow = { id: string; name: string | null; phone: string | null; email: string | null; role?: string | null; note?: string | null };
export type OwnedContactGroup = { contact: JobContact; linkedId?: string; tenantIds: string[] };
const key = (s: string) => s.replace(/-/g, "").toLowerCase();
const nameKey = (s: string | null) => (s ?? "").trim().toLowerCase().replace(/\s+/g," ");
const emailKey = (s: string | null) => (s ?? "").trim().toLowerCase();
const phoneKey = (s: string | null) => normalizePhone(s ?? "") ?? (s ?? "").trim();
const text = (s: string | null) => (s ?? "").trim();

function exactTenantMirror(linked: ContactRow, tenant: ContactRow): boolean {
  if (contactRole(linked.role ?? "") !== "tenant") return false;
  const ln = nameKey(linked.name), tn = nameKey(tenant.name);
  const lp = phoneKey(linked.phone), tp = phoneKey(tenant.phone);
  const le = emailKey(linked.email), te = emailKey(tenant.email);
  if (!ln || ln !== tn || hiddenName(ln)) return false;
  if (lp && tp && lp !== tp || le && te && le !== te) return false;
  return Boolean((lp && lp === tp && !hiddenPhone(lp) && normalizePhone(lp))
    || (le && le === te && le.includes("@") && !hiddenEmail(le)));
}
function view(row: ContactRow, role: ContactRole): JobContact {
  return { pageId: row.id, name: text(row.name), phone: text(row.phone), email: text(row.email), role, note: row.note ?? "", googleStatus: "" };
}

/** The linked contact is canonical. Identical ID is explicit identity; a
 * distinct legacy mirror needs a unique, reciprocal, nonconflicting match
 * within the same job. Never combine two linked contacts by phone alone. */
export function groupOwnedContacts(linked: readonly ContactRow[], tenants: readonly ContactRow[]): OwnedContactGroup[] {
  const groups = linked.map(row => ({ contact: view(row, contactRole(row.role ?? "")), linkedId: row.id, tenantIds: [] as string[] }));
  const result: OwnedContactGroup[] = [...groups];
  const assigned = new Set<number>();
  for (let i=0; i<tenants.length; i++) {
    const t=tenants[i]!;
    const exact=linked.map((l,j)=>key(l.id)===key(t.id)?j:-1).filter(j=>j>=0);
    if(exact.length===1){groups[exact[0]!]!.tenantIds.push(t.id);assigned.add(i)}
  }
  const candidates = tenants.map((t,i) => assigned.has(i)?[]:linked.map((l,j)=>exactTenantMirror(l,t)?j:-1).filter(j=>j>=0));
  for (let i=0; i<tenants.length; i++) {
    if (assigned.has(i)) continue;
    const t=tenants[i]!;
    const matches=candidates[i]!;
    const j=matches[0];
    if (matches.length===1 && j!==undefined && candidates.filter(c=>c.includes(j)).length===1) {
      const g=groups[j]!;
      g.tenantIds.push(t.id);
      // The canonical contact wins when present; a verified mirror can fill an empty field.
      if (!g.contact.phone) g.contact.phone=text(t.phone);
      if (!g.contact.email) g.contact.email=text(t.email);
    } else {
      result.push({contact:view(t,"tenant"),tenantIds:[t.id]});
    }
  }
  return result;
}

export async function readOwnedContactGroups(query: Query, business: Business, jobId: string): Promise<OwnedContactGroup[]> {
  const job=key(jobId);
  const linked=await query<ContactRow>(
    `SELECT c.notion_id id,c.name,c.phone,c.email,jc.role,jc.note
     FROM platform.job_contacts jc JOIN platform.contacts c ON c.notion_id=jc.contact_id
     JOIN platform.jobs j ON lower(replace(j.notion_id,'-',''))=lower(replace(jc.job_id,'-',''))
     WHERE lower(replace(jc.job_id,'-',''))=$1 AND j.business=$2 AND c.business=$2
       AND coalesce(j.inactive,false)=false AND jc.role<>'customer'`,[job,business]);
  const tenants=await query<ContactRow>(
    `SELECT t.id,t.name,t.phone,t.email FROM platform.job_tenants t
     JOIN platform.jobs j ON lower(replace(j.notion_id,'-',''))=lower(replace(t.job_id,'-',''))
     WHERE lower(replace(t.job_id,'-',''))=$1 AND j.business=$2 AND t.business=$2
       AND coalesce(j.inactive,false)=false`,[job,business]);
  return groupOwnedContacts(linked,tenants);
}
function selectGroup(groups: readonly OwnedContactGroup[], pageId: string): OwnedContactGroup {
  const wanted=key(pageId);
  const found=groups.filter(group=>key(group.contact.pageId)===wanted||group.tenantIds.some(id=>key(id)===wanted));
  if (found.length!==1) throw Error("Contact identity could not be verified on this job");
  return found[0]!;
}

/** Removing a contact detaches only this job. It never deletes a shared
 * customer/contact master or another job's tenant mirror. */
export async function detachOwnedContactGroup(query: Query, business: Business, jobId: string, pageId: string): Promise<void> {
  const job=key(jobId);
  await runQueryTransaction(query,async tx=>{
    await tx("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
    const g=selectGroup(await readOwnedContactGroups(tx,business,jobId),pageId);
    if(g.tenantIds.length)await tx(`DELETE FROM platform.job_tenants
      WHERE lower(replace(job_id,'-',''))=$1 AND business=$2 AND id=ANY($3::text[])`,[job,business,g.tenantIds]);
    if(g.linkedId)await tx(`DELETE FROM platform.job_contacts WHERE lower(replace(job_id,'-',''))=$1
      AND contact_id=$2 AND role<>'customer'`,[job,g.linkedId]);
  });
}

/** Apply one requested edit to the canonical contact and verified mirrors.
 * A shared canonical master retains its existing global identity semantics;
 * only exact mirrors attached to that same master on other jobs are updated.
 * Role/note changes and attachment changes are scoped to the selected job. */
export async function editOwnedContactGroup(query: Query, business: Business, jobId: string, input: {
  pageId:string; name:string; phone:string; email:string; role:ContactRole; note?:string;
}): Promise<void> {
  const job=key(jobId);
  await runQueryTransaction(query,async tx=>{
    await tx("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
    const g=selectGroup(await readOwnedContactGroups(tx,business,jobId),input.pageId);
    const values=[input.name,input.phone,input.email];
    if(!g.linkedId){
      if(input.role!=="tenant") throw Error("A legacy tenant must be linked before changing its role");
      await tx(`UPDATE platform.job_tenants SET name=$3,phone=$4,email=$5
        WHERE lower(replace(job_id,'-',''))=$1 AND business=$2 AND id=ANY($6::text[])`,[job,business,...values,g.tenantIds]);
      return;
    }
    const related=await tx<{job_id:string}>(`SELECT DISTINCT jc.job_id
      FROM platform.job_contacts jc JOIN platform.jobs j ON lower(replace(j.notion_id,'-',''))=lower(replace(jc.job_id,'-',''))
      WHERE jc.contact_id=$1 AND jc.role='tenant' AND j.business=$2 AND coalesce(j.inactive,false)=false`,[g.linkedId,business]);
    const mirrors: {job:string;ids:string[]}[]=[];
    for(const relation of related){
      if(key(relation.job_id)===job) continue;
      const groups=await readOwnedContactGroups(tx,business,relation.job_id);
      const match=groups.find(item=>item.linkedId===g.linkedId);
      if(match?.tenantIds.length)mirrors.push({job:key(relation.job_id),ids:match.tenantIds});
    }
    await tx(`UPDATE platform.contacts SET name=$3,phone=$4,email=$5
       WHERE notion_id=$1 AND business=$2`,[g.linkedId,business,...values]);
    for(const mirror of mirrors)await tx(`UPDATE platform.job_tenants SET name=$3,phone=$4,email=$5
       WHERE lower(replace(job_id,'-',''))=$1 AND business=$2 AND id=ANY($6::text[])`,[mirror.job,business,...values,mirror.ids]);
    await tx(`UPDATE platform.job_contacts SET role=$3,note=$4
       WHERE lower(replace(job_id,'-',''))=$1 AND contact_id=$2 AND role<>'customer'`,[job,g.linkedId,input.role,clipContactNote(input.note??"")]);
    if(input.role==="tenant"){
      if(g.tenantIds.length)await tx(`UPDATE platform.job_tenants SET name=$3,phone=$4,email=$5
        WHERE lower(replace(job_id,'-',''))=$1 AND business=$2 AND id=ANY($6::text[])`,[job,business,...values,g.tenantIds]);
      else {
        const stored=await tx<{notion_id:string}>(`SELECT notion_id FROM platform.jobs WHERE lower(replace(notion_id,'-',''))=$1 AND business=$2 AND coalesce(inactive,false)=false`,[job,business]);
        if(stored.length!==1)throw Error("Contact job identity could not be verified");
        await tx(`INSERT INTO platform.job_tenants(id,job_id,business,name,phone,email) VALUES($1,$2,$3,$4,$5,$6)`,[g.linkedId,stored[0]!.notion_id,business,...values]);
      }
    }else if(g.tenantIds.length)await tx(`DELETE FROM platform.job_tenants WHERE lower(replace(job_id,'-',''))=$1 AND business=$2 AND id=ANY($3::text[])`,[job,business,g.tenantIds]);
  });
}
