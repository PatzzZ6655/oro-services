import "server-only";
import {calendarDispatchDigest,type CalendarDispatchPlan} from "./calendar-dispatch-plan";
import type {Query} from "@/lib/jobs/queries";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {assertN2CalendarJob} from "@/lib/platform/cutover/n2-runtime";
import type {Business} from "@/lib/jobs-app/types";
import {sameCase,checkedCase,type CaseFacts,type CaseIdentity,type WorkItem,type WorkVisit} from "@/lib/platform/workflow/work-scope";
import type {WorkflowAuthority,WorkflowTransactionStore,WorkflowReceipt,CalendarIntent,LockedWorkflowTransaction} from "@/lib/platform/workflow/authority";
type ScopedJob={notion_id:string;business:Business;wf_org:string;wf_phase:WorkflowAuthority["phase"];wf_authority_revision:number;wf_case_revision:number};
type ItemRow={id:string;description:string;location:string|null;authority:WorkItem["authority"];approval_ref:string|null;progress:WorkItem["progress"];charging:WorkItem["charging"];payer_id:string|null;blockers:WorkItem["blockers"];report_required:boolean};
type VisitRow={id:string;wf_org:string|null;wf_business:Business|null;visit_date:string;visit_time:string;wf_status:WorkVisit["status"];wf_revision:number;wf_access:WorkVisit["access"];wf_access_evidence:string|null;wf_appointment_evidence:string|null};
const eq=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const s=(x:string|null)=>x??undefined;
/** Shared data decoder. Read callers must use an authenticated, scoped,
 * connection-bound read-only snapshot; command caller holds canonical lock. */
export async function loadScopedWorkCase(tx:Query,scope:CaseIdentity,lock=false){
  const args=[scope.orgId,scope.legalEntityId,scope.jobId];
  const j=await tx<ScopedJob>(`SELECT notion_id,business,wf_org,wf_phase,wf_authority_revision,wf_case_revision FROM platform.jobs WHERE wf_org=$1 AND business=$2 AND notion_id=$3 ${lock?"FOR UPDATE":""}`,args);
  if(j.length!==1||!j[0])throw Error("Relational job unavailable.");
  const row=j[0];
  const items=(await tx<ItemRow>(`SELECT id,description,location,authority,approval_ref,progress,charging,payer_id,blockers,report_required FROM workflow_rel.work_item WHERE org_id=$1 AND business=$2 AND job_id=$3 ORDER BY id`,args)).map((v):WorkItem=>({...scope,id:v.id,description:v.description,location:s(v.location),authority:v.authority,approvalRef:s(v.approval_ref),progress:v.progress,charging:v.charging,payerId:s(v.payer_id),blockers:v.blockers,reportRequired:v.report_required}));
  const allVisits=await tx<VisitRow>(`SELECT id,wf_org,wf_business,visit_date,visit_time,wf_status,wf_revision,wf_access,wf_access_evidence,wf_appointment_evidence FROM platform.job_visits WHERE job_id=$1 ORDER BY position,id`,[scope.jobId]);
  if(allVisits.some(v=>v.wf_org!==scope.orgId||v.wf_business!==scope.legalEntityId||v.wf_revision===null))throw Error("Historical visit needs explicit classification.");
  const links=await tx<{visit_id:string;item_id:string}>(`SELECT visit_id,item_id FROM workflow_rel.visit_item WHERE org_id=$1 AND business=$2 AND job_id=$3 ORDER BY visit_id,item_id`,args);
  const h=await tx<{visit_id:string;revision:number;status:WorkVisit["status"];date:string|null;time:string|null;appointment_evidence:string|null;reason:string}>(`SELECT visit_id,revision,status,date,time,appointment_evidence,reason FROM workflow_rel.visit_history WHERE org_id=$1 AND business=$2 AND job_id=$3 ORDER BY visit_id,revision`,args);
  const visits=allVisits.map((v):WorkVisit=>({...scope,id:v.id,itemIds:links.filter(l=>l.visit_id===v.id).map(l=>l.item_id),status:v.wf_status,access:v.wf_access,accessEvidenceRef:s(v.wf_access_evidence),appointmentEvidenceRef:s(v.wf_appointment_evidence),revision:v.wf_revision,date:v.visit_date||undefined,time:v.visit_date?v.visit_time:undefined,history:h.filter(x=>x.visit_id===v.id).map(x=>({revision:x.revision,status:x.status,date:s(x.date),time:s(x.time),appointmentEvidenceRef:s(x.appointment_evidence),reason:x.reason}))}));
  const facts:CaseFacts={identity:scope,revision:row.wf_case_revision,items,visits};
  checkedCase(facts,scope);
  return {row,facts,args};
}

/** Relational workflow adapter shared by the runtime and the isolated PG harness.
 * The caller MUST supply a pinned role/target attestation inside each transaction.
 * No default credential, fallback, connection, schema creation or provider call. */
export function createRelationalWorkflowStore(query:Query,attest:(tx:Query,scope:CaseIdentity)=>Promise<void>,role:string,authorizeLocked?:(tx:Query,scope:CaseIdentity)=>Promise<void>):WorkflowTransactionStore{
 if(!role||role.length>63)throw Error("A dedicated workflow writer role is required.");
 return {withLockedCase:<T>(scope:CaseIdentity,fn:(tx:LockedWorkflowTransaction)=>Promise<T>)=>runQueryTransaction(query,async tx=>{
  await attest(tx,scope);
  if(scope.legalEntityId!=="emoro"&&scope.legalEntityId!=="emporo"||!scope.orgId||!/^[a-f0-9]{32}$/.test(scope.jobId))throw Error("Invalid canonical scope.");
  const [principal]=await tx<{allowed:boolean;valid:boolean}>(`SELECT workflow_rel.writer_allowed($1,$2,$3) allowed, NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND current_user=$4 AND session_user=current_user valid FROM pg_roles WHERE rolname=current_user`,[scope.orgId,scope.legalEntityId,scope.jobId,role]);
  if(!principal?.allowed||!principal.valid)throw Error("Workflow scope or least-privileged role unavailable.");
  const aliases=await tx<{alias_id:string}>(`SELECT alias_id FROM platform.job_source_alias WHERE job_id=$1 AND business=$2 ORDER BY alias_id`,[scope.jobId,scope.legalEntityId]);
  for(const identity of [scope.jobId,...aliases.map(a=>a.alias_id)].sort())await tx("SELECT pg_advisory_xact_lock(hashtext($1))",["n1-copy:job:"+identity]);
  const recheck=await tx<{alias_id:string}>(`SELECT alias_id FROM platform.job_source_alias WHERE job_id=$1 AND business=$2 ORDER BY alias_id`,[scope.jobId,scope.legalEntityId]);
  if(!eq(aliases,recheck))throw Error("Canonical identity changed.");
  await assertN2CalendarJob(tx,{jobId:scope.jobId,business:scope.legalEntityId});
  if(authorizeLocked)await authorizeLocked(tx,scope);
  const {row,facts,args}=await loadScopedWorkCase(tx,scope,true);
  let saved=false;
  return fn({authority:{kind:"verified",authority:{...scope,phase:row.wf_phase,revision:row.wf_authority_revision}},facts,
   receipt:async id=>{
    const r=await tx<{intent_id:string;fingerprint:string;case_revision:number;visit_id:string}>(`SELECT intent_id,fingerprint,case_revision,visit_id FROM workflow_rel.receipt WHERE org_id=$1 AND business=$2 AND job_id=$3 AND intent_id=$4`,[...args,id]);
    if(r.length>1)throw Error("Duplicate receipt.");
    return r[0]?{...scope,intentId:r[0].intent_id,fingerprint:r[0].fingerprint,caseRevision:r[0].case_revision,visitId:r[0].visit_id}:null;
   },
   calendarIntentsForVisit:async id=>(await tx<{intent_id:string;visit_id:string;visit_revision:number;action:CalendarIntent["action"];state:CalendarIntent["state"]}>(`SELECT intent_id,visit_id,visit_revision,action,state FROM workflow_rel.calendar_intent WHERE org_id=$1 AND business=$2 AND job_id=$3 AND visit_id=$4`,[...args,id])).map(r=>({...scope,intentId:r.intent_id,visitId:r.visit_id,visitRevision:r.visit_revision,action:r.action,state:r.state})),
   claimPendingCalendarIntent:async(intentId,visitId,visitRevision,claimRef)=>{
    if(row.wf_phase!=="active")throw Error("Provider intent cannot be claimed.");
    const updated=await tx<{intent_id:string}>(`UPDATE workflow_rel.calendar_intent SET state='claimed',claimed_by=$6 WHERE org_id=$1 AND business=$2 AND job_id=$3 AND intent_id=$4 AND visit_id=$5 AND state='pending' AND visit_revision=$7 RETURNING intent_id`,[...args,intentId,visitId,claimRef,visitRevision]);
    return updated.length;
   },
   readCalendarEvidence:async(intentId,visitId,visitRevision)=>{
    const r=await tx<{intent_id:string;visit_id:string;visit_revision:number;action:CalendarIntent["action"];state:CalendarIntent["state"];claimed_by:string|null;evidence_ref:string|null;provider_event_id:string|null}>(`SELECT intent_id,visit_id,visit_revision,action,state,claimed_by,evidence_ref,provider_event_id FROM workflow_rel.calendar_intent WHERE org_id=$1 AND business=$2 AND job_id=$3 AND intent_id=$4 AND visit_id=$5 AND visit_revision=$6`,[...args,intentId,visitId,visitRevision]);
    if(r.length>1)throw Error("Duplicate calendar evidence.");
    const v=r[0];return v?{...scope,intentId:v.intent_id,visitId:v.visit_id,visitRevision:v.visit_revision,action:v.action,state:v.state,claimRef:s(v.claimed_by),evidenceRef:s(v.evidence_ref),providerEventId:s(v.provider_event_id)}:null;
   },
   writeCalendarEvidence:async(current,next)=>{
    if(!sameCase(current,scope)||!sameCase(next,scope)||!["active","hold"].includes(row.wf_phase)||
      current.intentId!==next.intentId||current.visitId!==next.visitId||current.visitRevision!==next.visitRevision||
      current.claimRef!==next.claimRef||!current.claimRef||current.action!==next.action||
      !["claimed","uncertain"].includes(current.state)||!["uncertain","confirmed"].includes(next.state))throw Error("Invalid calendar evidence transition.");
    const updated=await tx<{intent_id:string}>(`UPDATE workflow_rel.calendar_intent SET state=$9,evidence_ref=$10,provider_event_id=$11 WHERE org_id=$1 AND business=$2 AND job_id=$3 AND intent_id=$4 AND visit_id=$5 AND visit_revision=$6 AND claimed_by=$7 AND state=$8 AND evidence_ref IS NULL AND provider_event_id IS NULL RETURNING intent_id`,[...args,current.intentId,current.visitId,current.visitRevision,current.claimRef,current.state,next.state,next.evidenceRef??null,next.providerEventId??null]);
    return updated.length;
   },
   readCalendarDispatchRecords:async visitId=>(await tx<{intent_id:string;visit_id:string;visit_revision:number;action:CalendarIntent["action"];state:CalendarIntent["state"];claimed_by:string|null;evidence_ref:string|null;provider_event_id:string|null;dispatch_plan:CalendarDispatchPlan|null;dispatch_sha256:string|null}>(`SELECT intent_id,visit_id,visit_revision,action,state,claimed_by,evidence_ref,provider_event_id,dispatch_plan,dispatch_sha256 FROM workflow_rel.calendar_intent WHERE org_id=$1 AND business=$2 AND job_id=$3 AND visit_id=$4 ORDER BY visit_revision`,[...args,visitId])).map(v=>({intent:{...scope,intentId:v.intent_id,visitId:v.visit_id,visitRevision:v.visit_revision,action:v.action,state:v.state,claimRef:s(v.claimed_by),evidenceRef:s(v.evidence_ref),providerEventId:s(v.provider_event_id)},plan:v.dispatch_plan??undefined,planSha256:s(v.dispatch_sha256)})),
   verifyNewCalendarVisit:async visitId=>{
    // A native visit has an original central add receipt. Until a separate
    // historical-event admission mechanism exists, any inherited provider
    // pointer on the parent or its visits conservatively blocks the pilot.
    const rows=await tx<{native:boolean;clean:boolean}>(`SELECT EXISTS(SELECT 1 FROM workflow_rel.receipt WHERE org_id=$1 AND business=$2 AND job_id=$3 AND visit_id=$4 AND visit_revision=0) native,
      EXISTS(SELECT 1 FROM platform.jobs WHERE wf_org=$1 AND business=$2 AND notion_id=$3 AND coalesce(trim(google_calendar_event_id),'')='') AND NOT EXISTS(SELECT 1 FROM platform.job_visits WHERE job_id=$3 AND coalesce(trim(event_id),'')<>'') clean`,[...args,visitId]);
    return rows.length===1&&rows[0]?.native===true&&rows[0]?.clean===true;
   },
   reserveCalendarDispatch:async(intent,claimRef,plan,sha256)=>{
    if(row.wf_phase!=="active"||!sameCase(intent,scope)||!sameCase(plan,scope)||intent.state!=="pending"||
      intent.intentId!==plan.intentId||intent.visitId!==plan.visitId||intent.visitRevision!==plan.visitRevision||
      !claimRef||calendarDispatchDigest(plan)!==sha256)throw Error("Invalid calendar dispatch reservation.");
    const rows=await tx<{intent_id:string}>(`UPDATE workflow_rel.calendar_intent SET state='claimed',claimed_by=$7,dispatch_plan=$8::jsonb,dispatch_sha256=$9 WHERE org_id=$1 AND business=$2 AND job_id=$3 AND intent_id=$4 AND visit_id=$5 AND visit_revision=$6 AND state='pending' AND dispatch_plan IS NULL AND dispatch_sha256 IS NULL RETURNING intent_id`,[...args,intent.intentId,intent.visitId,intent.visitRevision,claimRef,JSON.stringify(plan),sha256]);
    return rows.length;
   },
   save:async(next,receipt,calendar)=>{
    checkedCase(next,scope);
    if(saved||!sameCase(receipt,scope)||row.wf_phase!=="active"||next.revision!==facts.revision+1||receipt.caseRevision!==next.revision||!eq(next.items,facts.items))throw Error("Invalid relational command.");
    const old=facts.visits.find(v=>v.id===receipt.visitId),visit=next.visits.find(v=>v.id===receipt.visitId);
    if(!visit||!eq(facts.visits.filter(v=>v.id!==receipt.visitId),next.visits.filter(v=>v.id!==receipt.visitId))||old&&!eq(old.itemIds,visit.itemIds))throw Error("Command changes unrelated visit.");
    if(calendar&&(!sameCase(calendar,scope)||calendar.intentId!==receipt.intentId||calendar.visitId!==visit.id||calendar.visitRevision!==visit.revision||calendar.state!=="pending"))throw Error("Invalid calendar intent.");
    if(!old){
     if(visit.revision!==0||visit.history.length||visit.status!=="needs_booking")throw Error("Invalid new visit.");
     await tx(`INSERT INTO platform.job_visits(id,job_id,position,visit_date,visit_time,wf_org,wf_business,wf_status,wf_revision,wf_access,wf_access_evidence,wf_appointment_evidence)
       SELECT $4,$3,coalesce(max(position),0)+1,'','',$1,$2,$5,0,$6,NULL,NULL FROM platform.job_visits WHERE job_id=$3`,[...args,visit.id,visit.status,visit.access]);
     for(const item of visit.itemIds)await tx(`INSERT INTO workflow_rel.visit_item VALUES($1,$2,$3,$4,$5)`,[...args,visit.id,item]);
    }else{
     const hist=visit.history.at(-1);
     if(visit.revision!==old.revision+1||!eq(visit.history.slice(0,-1),old.history)||hist?.revision!==old.revision||hist.status!==old.status||hist.date!==old.date||hist.time!==old.time||hist.appointmentEvidenceRef!==old.appointmentEvidenceRef)throw Error("Missing exact visit history.");
     const changed=await tx(`UPDATE platform.job_visits SET visit_date=$5,visit_time=$6,wf_status=$7,wf_revision=$8,wf_access=$9,wf_access_evidence=$10,wf_appointment_evidence=$11 WHERE wf_org=$1 AND wf_business=$2 AND job_id=$3 AND id=$4 AND wf_revision=$12 RETURNING id`,[...args,visit.id,visit.date??"",visit.time??"",visit.status,visit.revision,visit.access,visit.accessEvidenceRef??null,visit.appointmentEvidenceRef??null,old.revision]);
     if(changed.length!==1)throw Error("Visit revision changed.");
     await tx(`INSERT INTO workflow_rel.visit_history VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[...args,visit.id,hist.revision,hist.status,hist.date??null,hist.time??null,hist.appointmentEvidenceRef??null,hist.reason]);
    }
    const updated=await tx(`UPDATE platform.jobs SET wf_case_revision=$4 WHERE wf_org=$1 AND business=$2 AND notion_id=$3 AND wf_case_revision=$5 AND wf_authority_revision=$6 RETURNING notion_id`,[...args,next.revision,facts.revision,row.wf_authority_revision]);
    if(updated.length!==1)throw Error("Case revision changed.");
    await tx(`INSERT INTO workflow_rel.receipt VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[...args,receipt.intentId,receipt.fingerprint,receipt.caseRevision,receipt.visitId,visit.revision]);
    if(calendar)await tx(`INSERT INTO workflow_rel.calendar_intent(org_id,business,job_id,intent_id,visit_id,visit_revision,action,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[...args,calendar.intentId,calendar.visitId,calendar.visitRevision,calendar.action,calendar.state]);
    saved=true;
   }
  } satisfies LockedWorkflowTransaction);
 })};
}
