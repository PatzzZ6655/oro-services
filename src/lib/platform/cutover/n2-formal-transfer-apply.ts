import "server-only";
import {createHash,randomUUID} from "node:crypto";
import type {Query} from "@/lib/jobs/queries";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {n2FormalSchemaReady,n2WorkingIdentity,n2LoopbackIdentity,readN2DatabaseIdentity,n2RuntimeActivationProved,type N2RuntimeActivationProof} from "./n2-formal-schema";
import {readN2TransferSnapshot,n2FormalTransferTables} from "./n2-transfer-snapshot";
import {n2RequiredDependencies} from "./n2-transfer-proof";
import {prepareN2FormalTransferPair,canonicalN2ContactPayload,n2CanonicalId,type N2FormalTransferItem,type N2VerifiedContactPayload} from "./n2-formal-transfer-proof";

export type N2TransferApproval={approvalRef:string;pairDigest:string;codeSha:string;notBefore:string;notAfter:string;backupVerifiedAt:string;backupCiphertextSha256:string;fenceEvidenceSha256:string;runtimeActivation?:N2RuntimeActivationProof};
type PairInput={items:[N2FormalTransferItem,N2FormalTransferItem];customer:N2VerifiedContactPayload;contact:N2VerifiedContactPayload;observedNow?:string;mode:"working"|"fixture-rehearsal";approval?:N2TransferApproval;observedCodeSha?:string};
const fail=(reason:string):never=>{throw Error("N2 formal transfer refused: "+reason)};
const hex64=(s:string)=>/^[a-f0-9]{64}$/.test(s);
const hash=(parts:unknown[])=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const rowHash=(col:string)=>`encode(sha256(convert_to(to_jsonb(${col})::text,'UTF8')),'hex')`;
const except=(row:Record<string,unknown>,keys:string[])=>Object.fromEntries(Object.entries(row).filter(([k])=>!keys.includes(k)));
const sameId=(a:unknown,b:string)=>typeof a==="string"&&n2CanonicalId(a)===b;
const amount=(v:unknown)=>{
 if(v===null)return null;if(typeof v!=="string"&&typeof v!=="number")fail("invalid_quote_amount");
 const s=String(v),m=/^(-?)([0-9]+)(?:\.([0-9]{1,2}))?$/.exec(s);
 if(!m)fail("invalid_quote_amount");
 return (m![1]||"")+(m![2]!.replace(/^0+(?=\d)/,""))+"."+(m![3]??"").padEnd(2,"0");
};
const windowValid=(a:N2TransferApproval,now:string,pairDigest:string,codeSha?:string)=>{
 const start=Date.parse(a.notBefore),end=Date.parse(a.notAfter),backup=Date.parse(a.backupVerifiedAt),t=Date.parse(now);
 return a.pairDigest===pairDigest&&n2RuntimeActivationProved(a.runtimeActivation,a.codeSha)&&a.codeSha===codeSha&&/^[a-f0-9]{40}$/.test(a.codeSha)&&Boolean(a.approvalRef.trim())&&hex64(a.backupCiphertextSha256)&&hex64(a.fenceEvidenceSha256)&&[start,end,backup,t].every(Number.isFinite)&&start<=t&&t<end&&end-start<=3600000&&backup<=t&&t-backup<=1800000;
};
async function readContact(q:Query,id:string){
 const rows=await q<{data:Record<string,unknown>;digest:string}>(`SELECT to_jsonb(c) data,${rowHash("c")} digest FROM platform.contacts c WHERE lower(replace(c.notion_id,'-',''))=$1`,[id]);
 if(rows.length!==1)fail("contact_missing_or_duplicate");
 return rows[0]!;
}
async function readLinks(q:Query,id:string){return q<{contact_id:string;role:string;note:string|null}>(`SELECT contact_id,role,note FROM platform.job_contacts WHERE lower(replace(job_id,'-',''))=$1 ORDER BY contact_id`,[id])}
function contactProjection(row:Record<string,unknown>){
 const timestamp=typeof row.notion_created_at==="string"?new Date(row.notion_created_at).toISOString():"";
 return {id:n2CanonicalId(String(row.notion_id)),business:row.business,role:row.role,name:row.name,phone:row.phone??null,email:row.email??null,company:row.company??null,officeAddress:row.office_address??null,notionCreatedAt:timestamp};
}
/**
 * Separate formal, maintenance-only transaction. No network/provider calls and
 * no HTTP route or scheduled writer. A user-approved source snapshot, backup,
 * runtime fence and fixed code SHA must first be independently verified.
 * Supplied approval metadata is checked, not treated as self-authorization.
 * The two-job correction and initial authority rows commit together or neither.
 */
export async function applyN2FormalTransferPair(query:Query,input:PairInput){
 if(input.mode!=="working"&&input.mode!=="fixture-rehearsal")fail("mode");
 const observed=input.mode==="working"?new Date().toISOString():input.observedNow??new Date().toISOString();
 const prepared=prepareN2FormalTransferPair({...input,now:observed});
 if(input.mode==="working"&&(!input.approval||!windowValid(input.approval,observed,prepared.digest,input.observedCodeSha)))fail("approval_window_or_digest");
 const customer=canonicalN2ContactPayload(input.customer),contact=canonicalN2ContactPayload(input.contact);
 return runQueryTransaction(query,async q=>{
   await q("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
   await q("SET LOCAL lock_timeout='3s'");await q("SET LOCAL statement_timeout='90s'");
   const identity=await readN2DatabaseIdentity(q);
   if(input.mode==="working"?!n2WorkingIdentity(identity):!n2LoopbackIdentity(identity))fail("target");
   if(!await n2FormalSchemaReady(q))fail("formal_schema");
   let now=observed;
   if(input.mode==="working"){
     const [clock]=await q<{now:string|Date}>("SELECT clock_timestamp() now");
     if(!clock)fail("database_clock");
     now=new Date(clock.now).toISOString();
     if(!input.approval||!windowValid(input.approval,now,prepared.digest,input.observedCodeSha))fail("database_window");
   }
   if(prepareN2FormalTransferPair({...input,now}).digest!==prepared.digest)fail("evidence_changed");
   const [lock]=await q<{ok:boolean}>("SELECT pg_try_advisory_xact_lock(hashtext('oro-n2-formal-paired-transfer')) ok");
   if(!lock?.ok)fail("maintenance_lock_busy");
   // Prevent concurrent DB writers to the reviewed dependency graph while
   // these fingerprints and two exact rows are checked. This is additional
   // protection, not a replacement for the external producer/callback fence.
   await q(`LOCK TABLE ${n2FormalTransferTables().map(t=>"platform."+t).join(", ")} IN SHARE ROW EXCLUSIVE MODE`);
   const before=[];
   const oldCustomers=new Map<string,string>();
   for(const v of prepared.items){
     const plan=v.plan;
     const item=input.items.find(i=>n2CanonicalId(i.evidence.current.jobId)===plan.jobId)!;
     const ev=item.evidence;
     const snapshot=await readN2TransferSnapshot(q,plan.jobId,plan.quoteId,true);
     if(snapshot.job.digest!==ev.current.jobRowHash||snapshot.quote.digest!==ev.current.quoteRowHash||snapshot.dependencyDigest!==ev.current.dependencyDigest||
        n2RequiredDependencies.some(k=>snapshot.deps[k]?.n!==ev.current.dependencies[k])||
        Object.values(snapshot.registry).some(r=>r.n!==0)||
        !same(snapshot.docs,[...ev.current.documents].sort((a,b)=>a.id.localeCompare(b.id))))fail("snapshot_or_registry_changed");
     const j=snapshot.job.data,z=snapshot.quote.data;
     if(j.business!=="emoro"||z.business!=="emoro"||j.inactive===true||z.inactive===true||
        !sameId(j.customer_id,plan.preserve.oldCustomerId)||!sameId(z.customer_id,plan.preserve.oldCustomerId)||
        !sameId(j.property_id,plan.quoteChanges.propertyId)||!sameId(z.property_id,n2CanonicalId(ev.current.quotePropertyId))||!sameId(z.job_id,plan.jobId)||
        (j.google_calendar_event_id||null)!==plan.preserve.calendarId||
        (j.status_raw||j.status)!==plan.preserve.jobStatus||z.status!==plan.preserve.quoteStatus||
        z.quote_number!==plan.preserve.quoteNumber||amount(z.quoted_amount_ex_gst)!==amount(plan.preserve.quoteAmount)||
        (z.selected_option??null)!==plan.preserve.selectedOption)fail("stored_business_relationship_changed");
     const props=await q<{notion_id:string;business:string}>("SELECT notion_id,business FROM platform.properties WHERE lower(replace(notion_id,'-','')) IN ($1,$2)",[plan.quoteChanges.propertyId,n2CanonicalId(ev.current.quotePropertyId)]);
     if(props.length!==2||!props.some(r=>sameId(r.notion_id,plan.quoteChanges.propertyId)&&r.business==="emporo")||!props.some(r=>sameId(r.notion_id,n2CanonicalId(ev.current.quotePropertyId))&&r.business==="emoro"))fail("property_brand_changed");
     const old=await readContact(q,plan.preserve.oldCustomerId);
     if(old.data.business!=="emoro"||old.data.role!=="customer")fail("original_customer_changed");
     oldCustomers.set(plan.preserve.oldCustomerId,old.digest);
     const links=await readLinks(q,plan.jobId);
     if(links.length!==1||!sameId(links[0]!.contact_id,plan.preserve.oldCustomerId)||links[0]!.role!=="customer"||(links[0]!.note??"").trim())fail("unapproved_contact_relation");
     before.push({v,item,snapshot,note:links[0]!.note});
   }
   for(const c of [customer,contact]){
      const existing=await q("SELECT notion_id FROM platform.contacts WHERE lower(replace(notion_id,'-',''))=$1",[c.id]);
      if(existing.length)fail("new_contact_exists");
      const inserted=await q("INSERT INTO platform.contacts(notion_id,business,name,phone,email,role,company,office_address,notion_created_at) VALUES($1,'emporo',$2,$3,$4,$5,$6,$7,$8::timestamptz) RETURNING notion_id",[c.id,c.name,c.phone,c.email,c.role,c.company,c.officeAddress,c.notionCreatedAt]);
      if(inserted.length!==1||!same(contactProjection((await readContact(q,c.id)).data),c))fail("contact_payload_not_preserved");
   }
   for(const b of before){
     const {plan}=b.v;
     const changedJob=await q("UPDATE platform.jobs SET business='emporo',customer_id=$2 WHERE notion_id=$1 AND business='emoro' RETURNING notion_id",[plan.jobId,customer.id]);
     const changedQuote=await q("UPDATE platform.quotes SET business='emporo',property_id=$2,customer_id=$3 WHERE notion_id=$1 AND business='emoro' RETURNING notion_id",[plan.quoteId,plan.quoteChanges.propertyId,customer.id]);
     const detached=await q("DELETE FROM platform.job_contacts WHERE job_id=$1 AND contact_id=$2 AND role='customer' RETURNING contact_id",[plan.jobId,plan.preserve.oldCustomerId]);
     if(changedJob.length!==1||changedQuote.length!==1||detached.length!==1)fail("exact_mutation_count_changed");
     const added=await q("INSERT INTO platform.job_contacts(job_id,contact_id,role,note) VALUES($1,$2,'customer',$4),($1,$3,$5,NULL) RETURNING contact_id",[plan.jobId,customer.id,contact.id,b.note,contact.role]);
     if(added.length!==2)fail("new_contact_links_failed");
     const after=await readN2TransferSnapshot(q,plan.jobId,plan.quoteId,true);
     if(!same(except(b.snapshot.job.data,["business","customer_id"]),except(after.job.data,["business","customer_id"]))||
        !same(except(b.snapshot.quote.data,["business","property_id","customer_id"]),except(after.quote.data,["business","property_id","customer_id"]))||
        !same(b.snapshot.docs,after.docs))fail("protected_data_changed");
     for(const k of n2RequiredDependencies.filter(k=>k!=="quotes"&&k!=="job_contacts"))if(!same(b.snapshot.deps[k],after.deps[k]))fail("protected_dependency_changed:"+k);
     const links=await readLinks(q,plan.jobId);
     if(links.length!==2||!links.some(r=>sameId(r.contact_id,customer.id)&&r.role==="customer"&&r.note===b.note)||!links.some(r=>sameId(r.contact_id,contact.id)&&r.role===contact.role&&r.note===null))fail("new_link_verification");
     const approvalRef=input.mode==="working"?input.approval!.approvalRef:"isolated-formal-transfer";
     const authorityDigest=hash([prepared.digest,b.v.digest,plan.jobId]);
     await q("INSERT INTO platform.job_source_authority(job_id,business,phase,revision,evidence_sha256) VALUES($1,'emporo','prepared',1,$2)",[plan.jobId,authorityDigest]);
     await q("INSERT INTO platform.job_source_authority_audit(job_id,revision,business,from_phase,to_phase,evidence_sha256,approval_ref) VALUES($1,1,'emporo',NULL,'prepared',$2,$3)",[plan.jobId,authorityDigest,approvalRef]);
     if(b.item.evidence.calendar){
       const event=b.item.evidence.calendar;
       await q("INSERT INTO platform.job_calendar_historical_holds(job_id,original_business,current_business,event_id,ended_at,attendee_count,evidence_sha256) VALUES($1,'emoro','emporo',$2,$3,0,$4)",[plan.jobId,event.id,event.end,authorityDigest]);
     }
     const promoted=await q("UPDATE platform.job_source_authority SET phase='promoted',revision=2,changed_at=clock_timestamp() WHERE job_id=$1 AND business='emporo' AND phase='prepared' AND revision=1 RETURNING job_id",[plan.jobId]);
     if(promoted.length!==1)fail("promotion_count_changed");
     await q("INSERT INTO platform.job_source_authority_audit(job_id,revision,business,from_phase,to_phase,evidence_sha256,approval_ref) VALUES($1,2,'emporo','prepared','promoted',$2,$3)",[plan.jobId,authorityDigest,approvalRef]);
     await q("INSERT INTO platform.job_edits(id,job_id,business,actor,action,reason,before_text,after_text) VALUES($1,$2,'emporo','platform','n2-formal-transfer','approved historical entity correction',$3,$4)",[randomUUID(),plan.jobId,b.snapshot.job.digest,after.job.digest]);
     const final=await readN2TransferSnapshot(q,plan.jobId,plan.quoteId,true);
     if(final.registry.job_source_authority?.n!==1||final.registry.job_source_authority_audit?.n!==2||final.registry.job_calendar_historical_holds?.n!==(b.item.evidence.calendar?1:0)||final.registry.job_source_alias?.n!==0||final.registry.job_source_automation_holds?.n!==0||!same(final.docs,b.snapshot.docs))fail("formal_registry_verification");
   }
   for(const [id,digest] of oldCustomers)if((await readContact(q,id)).digest!==digest)fail("shared_original_customer_changed");
   if(!await n2FormalSchemaReady(q))fail("final_schema");
   return{pairDigest:prepared.digest,jobs:2,quotes:2,contacts:2,mode:input.mode,promoted:2,originalsPreserved:true,externalWrites:0};
 });
}
