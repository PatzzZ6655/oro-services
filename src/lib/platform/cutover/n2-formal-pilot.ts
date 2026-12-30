import "server-only";
import {createHash} from "node:crypto";
import type {Query} from "@/lib/jobs/queries";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {n2FormalSchemaReady,n2WorkingIdentity,n2LoopbackIdentity,readN2DatabaseIdentity,n2RuntimeActivationProved,type N2RuntimeActivationProof} from "./n2-formal-schema";
import {readN2TransferSnapshot,n2FormalTransferTables} from "./n2-transfer-snapshot";
import {n2PreviewQuery} from "./n2-preview-query";
import {n2CanonicalId} from "./n2-formal-transfer-proof";
import {n2RequiredDependencies,type DocumentPointer} from "./n2-transfer-proof";

export type N2PilotContact={id:string;role:string};
export type N2PilotSource={
 jobId:string;quoteId:string;business:"emporo";propertyId:string;customerId:string;contacts:N2PilotContact[];
 jobStatus:string;quoteStatus:string;quoteNumber:string;calendarId:null;
 documents:DocumentPointer[];sourceEvidenceSha256:string;pdfSha256:string;pdfNumberMatches:true;
};
export type N2PilotEvidence={source:N2PilotSource;observedAt:string;jobRowHash:string;quoteRowHash:string;dependencyDigest:string;contactGraphDigest:string};
export type N2PilotApproval={approvalRef:string;pilotDigest:string;codeSha:string;notBefore:string;notAfter:string;backupVerifiedAt:string;backupCiphertextSha256:string;fenceEvidenceSha256:string;runtimeActivation?:N2RuntimeActivationProof};
const fail=(reason:string):never=>{throw Error("N2 pilot refused: "+reason)};
const sha=(v:string)=>/^[a-f0-9]{64}$/.test(v);
const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const sameId=(a:unknown,b:string)=>typeof a==="string"&&n2CanonicalId(a)===n2CanonicalId(b);
const contacts=(rows:readonly N2PilotContact[])=>rows.map(x=>({id:n2CanonicalId(x.id),role:x.role})).sort((a,b)=>a.id.localeCompare(b.id));
function canonicalSource(source:N2PilotSource){
 const s={...source,jobId:n2CanonicalId(source.jobId),quoteId:n2CanonicalId(source.quoteId),propertyId:n2CanonicalId(source.propertyId),customerId:n2CanonicalId(source.customerId),contacts:contacts(source.contacts),documents:[...source.documents].sort((a,b)=>a.id.localeCompare(b.id))};
 if(s.business!=="emporo"||s.calendarId!==null||s.jobStatus!=="Quoting"||!s.quoteNumber.startsWith("EMP_Q_")||!s.quoteStatus||!s.pdfNumberMatches||!sha(s.sourceEvidenceSha256)||!sha(s.pdfSha256))fail("source_identity_or_scope");
 if(s.contacts.length!==2||new Set(s.contacts.map(c=>c.id)).size!==2||s.contacts.filter(x=>x.role==="customer"&&x.id===s.customerId).length!==1||s.contacts.some(x=>!["customer","tenant","owner","neighbour","other"].includes(x.role)))fail("contact_graph");
 if(s.documents.length!==3||new Set(s.documents.map(d=>d.id)).size!==3||new Set(s.documents.map(d=>d.label)).size!==3||s.documents.some(d=>d.business!==s.business||!["quote_doc","quote_pdf","quote_url"].includes(d.label)||!sha(d.pointerHash)))fail("document_proof");
 return s;
}
export function prepareN2PilotEvidence(input:N2PilotEvidence,now:string){
 const t=Date.parse(now),at=Date.parse(input.observedAt);
 if(!Number.isFinite(t)||!Number.isFinite(at)||at>t||t-at>15*60000)fail("stale_evidence");
 const s=canonicalSource(input.source);
 if(![input.jobRowHash,input.quoteRowHash,input.dependencyDigest,input.contactGraphDigest].every(sha))fail("missing_hash");
 const proof={source:s,observedAt:input.observedAt,jobRowHash:input.jobRowHash,quoteRowHash:input.quoteRowHash,dependencyDigest:input.dependencyDigest,contactGraphDigest:input.contactGraphDigest};
 return{proof,digest:digest(proof),requiresIndependentApproval:true as const};
}
/** Validate the already-correct pilot; no status, contacts, totals, document
 * links or application state may be changed to make it pass. */
async function snapshotPilot(q:Query,source:N2PilotSource){
 const s=canonicalSource(source);
 const data=await readN2TransferSnapshot(q,s.jobId,s.quoteId,true);
 const j=data.job.data,z=data.quote.data;
 if(j.business!==s.business||z.business!==s.business||j.inactive===true||z.inactive===true||!sameId(j.customer_id,s.customerId)||!sameId(z.customer_id,s.customerId)||!sameId(j.property_id,s.propertyId)||!sameId(z.property_id,s.propertyId)||!sameId(z.job_id,s.jobId)||(j.status_raw||j.status)!==s.jobStatus||z.status!==s.quoteStatus||z.quote_number!==s.quoteNumber||Boolean(j.google_calendar_event_id))fail("stored_pilot_ownership");
 if(!same(data.docs,s.documents))fail("original_document_changed");
 // Pilot is deliberately narrow: no other active dependency, no scheduling,
 // no unverified invoice, outbox, or follow-up record. Historical alert and
 // status records may be present but must remain byte-for-byte unchanged.
 const allowed:Record<string,number>={quotes:1,job_contacts:s.contacts.length,status_edits:Number.MAX_SAFE_INTEGER,visit_alerts:Number.MAX_SAFE_INTEGER,missed_step_alerts:Number.MAX_SAFE_INTEGER};
 for(const k of n2RequiredDependencies)if(!data.deps[k]||data.deps[k]!.n>(allowed[k]??0))fail("pilot_dependency:"+k);
 if(data.deps.quotes?.n!==1||data.deps.job_contacts?.n!==s.contacts.length)fail("missing_pilot_graph");
 const p=await q<{notion_id:string;business:string}>(`SELECT notion_id,business FROM platform.properties WHERE lower(replace(notion_id,'-',''))=$1`,[s.propertyId]);
 if(p.length!==1||p[0]!.business!==s.business)fail("property_brand");
 const rows=await q<{id:string;role:string;contact_role:string;business:string;note:string|null;contact_digest:string}>(`SELECT c.notion_id id,l.role,c.role contact_role,c.business,l.note,encode(sha256(convert_to(to_jsonb(c)::text,'UTF8')),'hex') contact_digest
 FROM platform.job_contacts l JOIN platform.contacts c ON c.notion_id=l.contact_id WHERE lower(replace(l.job_id,'-',''))=$1 ORDER BY l.contact_id`,[s.jobId]);
 if(rows.length!==s.contacts.length||rows.some(r=>r.business!==s.business||r.role!==r.contact_role)||!same(contacts(rows),s.contacts))fail("pilot_contact_brand_or_relation");
 const contactGraphDigest=digest(rows);
 return {data,contactGraphDigest};
}
/** Read-only coherent evidence before seeking a pilot-specific approval. */
export async function buildN2PilotEvidence(query:Query,source:N2PilotSource,mode:"working"|"fixture-rehearsal",fixtureNow?:string){
 return runQueryTransaction(query,async tx=>{
  await tx("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const q=n2PreviewQuery(tx),identity=await readN2DatabaseIdentity(q);
  if(mode==="working"?!n2WorkingIdentity(identity):mode!=="fixture-rehearsal"||!n2LoopbackIdentity(identity))fail("target");
  if(!await n2FormalSchemaReady(q))fail("formal_schema");
  const s=canonicalSource(source),snapshot=await snapshotPilot(q,s);
  if(Object.values(snapshot.data.registry).some(r=>r.n!==0))fail("already_registered");
  const [clock]=await q<{now:string|Date}>("SELECT clock_timestamp() now");
  const observedAt=mode==="fixture-rehearsal"&&fixtureNow?fixtureNow:new Date(clock!.now).toISOString();
  return {source:s,observedAt,jobRowHash:snapshot.data.job.digest,quoteRowHash:snapshot.data.quote.digest,dependencyDigest:snapshot.data.dependencyDigest,contactGraphDigest:snapshot.contactGraphDigest};
 });
}
const windowValid=(a:N2PilotApproval,now:string,pilotDigest:string,codeSha?:string)=>{
 const start=Date.parse(a.notBefore),end=Date.parse(a.notAfter),backup=Date.parse(a.backupVerifiedAt),t=Date.parse(now);
 return a.pilotDigest===pilotDigest&&n2RuntimeActivationProved(a.runtimeActivation,a.codeSha)&&a.codeSha===codeSha&&/^[a-f0-9]{40}$/.test(a.codeSha)&&Boolean(a.approvalRef.trim())&&sha(a.backupCiphertextSha256)&&sha(a.fenceEvidenceSha256)&&[start,end,backup,t].every(Number.isFinite)&&start<=t&&t<end&&end-start<=3600000&&backup<=t&&t-backup<=1800000;
};
/** Existing-brand pilot only. A separately approved, drained maintenance
 * transaction writes only the N2 registry and its two immutable audit rows.
 * No route publishes, sends, reschedules, copies, or retags any source data. */
export async function enrollN2Pilot(query:Query,input:{evidence:N2PilotEvidence;mode:"working"|"fixture-rehearsal";approval?:N2PilotApproval;observedCodeSha?:string;fixtureNow?:string}){
 if(input.mode!=="working"&&input.mode!=="fixture-rehearsal")fail("mode");
 const now=input.mode==="working"?new Date().toISOString():input.fixtureNow??new Date().toISOString();
 const plan=prepareN2PilotEvidence(input.evidence,now);
 if(input.mode==="working"&&(!input.approval||!windowValid(input.approval,now,plan.digest,input.observedCodeSha)))fail("approval_window_or_digest");
 return runQueryTransaction(query,async q=>{
  await q("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");await q("SET LOCAL lock_timeout='3s'");await q("SET LOCAL statement_timeout='90s'");
  const identity=await readN2DatabaseIdentity(q);
  if(input.mode==="working"?!n2WorkingIdentity(identity):!n2LoopbackIdentity(identity))fail("target");
  if(!await n2FormalSchemaReady(q))fail("formal_schema");
  if(input.mode==="working"){
   const [clock]=await q<{now:string|Date}>("SELECT clock_timestamp() now");
   if(!clock)fail("clock");
   const liveNow=new Date(clock.now).toISOString();
   if(!input.approval||!windowValid(input.approval,liveNow,plan.digest,input.observedCodeSha)||prepareN2PilotEvidence(input.evidence,liveNow).digest!==plan.digest)fail("database_window");
  }
  const [lock]=await q<{ok:boolean}>("SELECT pg_try_advisory_xact_lock(hashtext('oro-n2-formal-paired-transfer')) ok");
  if(!lock?.ok)fail("maintenance_lock_busy");
  await q(`LOCK TABLE ${n2FormalTransferTables().map(t=>"platform."+t).join(", ")} IN SHARE ROW EXCLUSIVE MODE`);
  const s=plan.proof.source,before=await snapshotPilot(q,s);
  if(before.data.job.digest!==plan.proof.jobRowHash||before.data.quote.digest!==plan.proof.quoteRowHash||before.data.dependencyDigest!==plan.proof.dependencyDigest||before.contactGraphDigest!==plan.proof.contactGraphDigest||Object.values(before.data.registry).some(r=>r.n!==0))fail("evidence_or_registry_changed");
  const ref=input.mode==="working"?input.approval!.approvalRef:"isolated-formal-pilot";
  await q("INSERT INTO platform.job_source_authority(job_id,business,phase,revision,evidence_sha256) VALUES($1,$2,'prepared',1,$3)",[s.jobId,s.business,plan.digest]);
  await q("INSERT INTO platform.job_source_authority_audit(job_id,business,revision,from_phase,to_phase,evidence_sha256,approval_ref) VALUES($1,$2,1,NULL,'prepared',$3,$4)",[s.jobId,s.business,plan.digest,ref]);
  const promoted=await q("UPDATE platform.job_source_authority SET phase='promoted',revision=2,changed_at=clock_timestamp() WHERE job_id=$1 AND business=$2 AND phase='prepared' AND revision=1 RETURNING job_id",[s.jobId,s.business]);
  if(promoted.length!==1)fail("promotion_count");
  await q("INSERT INTO platform.job_source_authority_audit(job_id,business,revision,from_phase,to_phase,evidence_sha256,approval_ref) VALUES($1,$2,2,'prepared','promoted',$3,$4)",[s.jobId,s.business,plan.digest,ref]);
  const after=await snapshotPilot(q,s);
  if(after.data.job.digest!==before.data.job.digest||after.data.quote.digest!==before.data.quote.digest||after.contactGraphDigest!==before.contactGraphDigest||!same(after.data.docs,before.data.docs)||!same(after.data.deps,before.data.deps)||after.data.registry.job_source_authority?.n!==1||after.data.registry.job_source_authority_audit?.n!==2||after.data.registry.job_source_alias?.n!==0||after.data.registry.job_calendar_historical_holds?.n!==0||after.data.registry.job_source_automation_holds?.n!==0)fail("pilot_source_or_registry_changed");
  return {pilotDigest:plan.digest,promoted:1,sourceRowsChanged:0,externalWrites:0,mode:input.mode};
 });
}
