import type {Query} from "@/lib/jobs/queries";
import {runQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {sameCase,checkedCase,type CaseFacts,type CaseIdentity} from "@/lib/platform/workflow/work-scope";
import type {WorkflowAuthority,WorkflowReceipt,CalendarIntent,WorkflowTransactionStore,LockedWorkflowTransaction} from "@/lib/platform/workflow/authority";
/** Deliberately test-only repository. No production tables used or schema
 * installed here; the SQL proof fixture is loaded separately on loopback PG. */
export function createWorkflowFixtureStore(query:Query):WorkflowTransactionStore{
 return {withLockedCase:async <T>(scope:CaseIdentity,callback:(tx:LockedWorkflowTransaction)=>Promise<T>):Promise<T>=>{
  return runQueryTransaction(query,async tx=>{
   const identity=await tx<{valid:boolean}>(`SELECT ((current_database() ~ '^a2_[a-f0-9]{32}$' AND host(inet_server_addr()) IN ('127.0.0.1','::1') AND coalesce(current_setting('neon.branch_id',true),'')='' AND coalesce(current_setting('neon.project_id',true),'')='' AND coalesce(current_setting('neon.endpoint_id',true),'')='') IS TRUE) AS valid`);
   if(identity.length!==1||identity[0]?.valid!==true)throw Error("Not an isolated workflow proof database.");
   const params=[scope.orgId,scope.legalEntityId,scope.jobId];
   const rows=await tx<{phase:WorkflowAuthority["phase"];authority_revision:number;case_revision:number;facts:CaseFacts}>(`SELECT phase,authority_revision,case_revision,facts FROM workflow_fixture.case_state WHERE org_id=$1 AND entity_id=$2 AND job_id=$3 FOR UPDATE`,params);
   if(rows.length!==1||!rows[0])throw Error("Fixture workflow case unavailable.");
   const row=rows[0];checkedCase(row.facts,scope);
   if(row.case_revision!==row.facts.revision)throw Error("Stored case revision mismatch.");
   let saved=false;
   const result=await callback({
    authority:{kind:"verified",authority:{...scope,phase:row.phase,revision:row.authority_revision}},facts:row.facts,
    receipt:async intentId=>{
      const rec=await tx<{intent_id:string;fingerprint:string;case_revision:number;visit_id:string}>(`SELECT intent_id,fingerprint,case_revision,visit_id FROM workflow_fixture.receipt WHERE org_id=$1 AND entity_id=$2 AND job_id=$3 AND intent_id=$4`,[...params,intentId]);
      if(rec.length>1)throw Error("Receipt identity ambiguous.");
      const r=rec[0];return r?{...scope,intentId:r.intent_id,fingerprint:r.fingerprint,caseRevision:r.case_revision,visitId:r.visit_id}:null;
    },
    calendarIntentsForVisit:async visitId=>{
      const list=await tx<{intent_id:string;visit_id:string;visit_revision:number;action:CalendarIntent["action"];state:CalendarIntent["state"]}>(`SELECT intent_id,visit_id,visit_revision,action,state FROM workflow_fixture.calendar_intent WHERE org_id=$1 AND entity_id=$2 AND job_id=$3 AND visit_id=$4`,[...params,visitId]);
      return list.map(i=>({...scope,intentId:i.intent_id,visitId:i.visit_id,visitRevision:i.visit_revision,action:i.action,state:i.state}));
    },
    claimPendingCalendarIntent:async(intentId,visitId,visitRevision,claimRef)=>{
      const updated=await tx<{intent_id:string}>(`UPDATE workflow_fixture.calendar_intent SET state='claimed' WHERE org_id=$1 AND entity_id=$2 AND job_id=$3 AND intent_id=$4 AND visit_id=$5 AND state='pending' AND visit_revision=$6 RETURNING intent_id`,[...params,intentId,visitId,visitRevision]);
      void claimRef;
      return updated.length;
    },
    save:async (next:CaseFacts,receipt:WorkflowReceipt,calendar:CalendarIntent|null)=>{
      if(saved||!sameCase(receipt,scope)||receipt.caseRevision!==row.case_revision+1||next.revision!==receipt.caseRevision||
       calendar&&(!sameCase(calendar,scope)||calendar.intentId!==receipt.intentId||calendar.visitId!==receipt.visitId||calendar.state!=="pending"))throw Error("Invalid transaction payload.");
      checkedCase(next,scope);
      const updated=await tx(`UPDATE workflow_fixture.case_state SET case_revision=$4,facts=$5::jsonb WHERE org_id=$1 AND entity_id=$2 AND job_id=$3 AND phase='active' AND case_revision=$6 AND authority_revision=$7 RETURNING job_id`,[...params,next.revision,JSON.stringify(next),row.case_revision,row.authority_revision]);
      if(updated.length!==1)throw Error("Workflow case revision changed.");
      await tx(`INSERT INTO workflow_fixture.receipt(org_id,entity_id,job_id,intent_id,fingerprint,case_revision,visit_id) VALUES($1,$2,$3,$4,$5,$6,$7)`,[...params,receipt.intentId,receipt.fingerprint,receipt.caseRevision,receipt.visitId]);
      if(calendar)await tx(`INSERT INTO workflow_fixture.calendar_intent(org_id,entity_id,job_id,intent_id,visit_id,visit_revision,action,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[...params,calendar.intentId,calendar.visitId,calendar.visitRevision,calendar.action,calendar.state]);
      saved=true;
    }
   });
   return result as T;
  });
 }};
}
