import {checkedCase,sameCase,type CaseFacts,type CaseIdentity} from "./work-scope";
import {hashReviewedSnapshot,type PriceDocumentIdentity} from "@/lib/platform/service-catalogue/library-review";
import type {PriceSnapshot} from "@/lib/platform/service-catalogue/library";
export type PaymentStage={id:string;purpose:"deposit"|"progress"|"final";amountIncGstCents:number;authorizationRef:string};
export type AuthorizedBillingSchedule=CaseIdentity&{
 groupId:string;payerId:string;workItemIds:readonly string[];workRevision:number;
 quoteIdentity:PriceDocumentIdentity;quoteRevisionRef:string;quoteSnapshot:PriceSnapshot;quoteReviewHash:string;
 stages:readonly PaymentStage[];
};
export type PriorStageAllocation=CaseIdentity&{groupId:string;stageId:string;invoiceRef:string;amountIncGstCents:number;state:"issued"|"reserved"|"voided"|"review"};
/** Planning contract only. No invoice, tax breakdown, payment or ledger mutation.
 * Partial/changed schedules, unknown prior records, credits and refunds must
 * be reviewed by the existing financial lifecycle, not inferred here. */
export function previewProgressAllocation(input:{facts:CaseFacts;scope:CaseIdentity;schedule:AuthorizedBillingSchedule;stageId:string;prior:readonly PriorStageAllocation[]}){
 const {facts,scope,schedule,prior}=input;checkedCase(facts,scope);
 const qi=schedule.quoteIdentity,qs=schedule.quoteSnapshot;
 if(!sameCase(scope,schedule)||schedule.workRevision!==facts.revision||qi.orgId!==scope.orgId||qi.jobId!==scope.jobId||qi.business!==scope.legalEntityId||qi.documentKind!=="quote"||
 qs.orgId!==scope.orgId||qs.billingEntity!==scope.legalEntityId||!schedule.groupId.trim()||!schedule.payerId.trim()||
 !schedule.quoteRevisionRef.trim()||hashReviewedSnapshot(qi,qs)!==schedule.quoteReviewHash)throw Error("Accepted quote or billing identity requires review.");
 const work=schedule.workItemIds.map(id=>facts.items.find(i=>i.id===id));
 if(!work.length||new Set(schedule.workItemIds).size!==work.length||work.some(i=>!i||i.payerId!==schedule.payerId||i.authority!=="approved"||i.approvalRef!==schedule.quoteRevisionRef||i.charging!=="chargeable"))throw Error("Approved billing scope is not verified.");
 const stages=schedule.stages;
 const validMoney=(n:number)=>Number.isSafeInteger(n)&&n>0;
 if(!stages.length||new Set(stages.map(s=>s.id)).size!==stages.length||stages.some(s=>!s.id.trim()||!s.authorizationRef.trim()||!validMoney(s.amountIncGstCents))||
 stages.filter(s=>s.purpose==="final").length!==1||stages.at(-1)?.purpose!=="final"||
 stages.filter(s=>s.purpose==="deposit").length>1||stages.slice(1).some(s=>s.purpose==="deposit")||stages.reduce((n,s)=>n+s.amountIncGstCents,0)!==qs.totalIncGstCents)
 throw Error("Approved payment stages do not reconcile to the accepted quote.");
 if(prior.some(a=>!sameCase(scope,a)||a.groupId!==schedule.groupId||!a.invoiceRef.trim()||!stages.some(s=>s.id===a.stageId)||!validMoney(a.amountIncGstCents)||a.state==="review"))throw Error("Prior stage invoices require review.");
 const active=prior.filter(a=>a.state!=="voided");
 if(new Set(active.map(a=>a.stageId)).size!==active.length||new Set(active.map(a=>a.invoiceRef)).size!==active.length||active.some(a=>a.amountIncGstCents!==stages.find(s=>s.id===a.stageId)!.amountIncGstCents))throw Error("Prior billing allocations conflict with the approved schedule.");
 const stage=stages.find(s=>s.id===input.stageId);
 if(!stage||active.some(a=>a.stageId===stage.id))throw Error("Stage is unavailable or already allocated.");
 if(stages.slice(0,stages.indexOf(stage)).some(s=>!active.some(a=>a.stageId===s.id&&a.state==="issued")))throw Error("Earlier stages need reconciliation before this stage.");
 if(stage.purpose==="final"&&(work.some(i=>i?.progress!=="complete"||i.blockers.some(b=>!b.resolved))||facts.visits.some(v=>v.itemIds.some(id=>schedule.workItemIds.includes(id))&&!["complete","cancelled","no_access"].includes(v.status))))throw Error("Final claim requires confirmed completed scope and no open visits.");
 const allocated=active.reduce((n,a)=>n+a.amountIncGstCents,0);
 const unallocated=qs.totalIncGstCents-allocated-stage.amountIncGstCents;
 if(unallocated<0)throw Error("Proposed stage exceeds authorised contract balance.");
 return {stageId:stage.id,groupId:schedule.groupId,proposedAmountIncGstCents:stage.amountIncGstCents,unallocatedAfterProposalIncGstCents:unallocated,
  /** An allocated invoice may be unpaid. This is NOT a receivable balance. */
  amountIsContractAllocationOnly:true as const,draftOnly:true as const,writes:false as const,sends:false as const};
}
