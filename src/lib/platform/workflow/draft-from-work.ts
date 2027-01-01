import { checkedCase,sameCase,type CaseFacts,type CaseIdentity,type WorkItem } from "./work-scope";
import { hashReviewedSnapshot,requireReviewedLibraryPrice,requireClassifiedLiveMaterials,type PriceDocumentIdentity } from "@/lib/platform/service-catalogue/library-review";
import type { PriceSelection,PriceSnapshot,ServiceVersion } from "@/lib/platform/service-catalogue/library";

export type VerifiedPriceGroup=CaseIdentity&{
 id:string;payerId:string;itemIds:readonly string[];workRevision:number;
 /** Existing exact review hash for a current catalogue preview, bound by caller to this group and work revision. */
 reviewedPriceHash?:string;
 /** Planned cost estimates can exist before a visit has been created or booked. */
 estimateAttendanceIds?:readonly string[];
 /** Scope-specific allocation already authorised and independently verified by caller. */
 approvedQuote?:{identity:PriceDocumentIdentity;snapshot:PriceSnapshot;reviewHash:string;quoteRevisionRef:string};
};
export type BilledAllocation=CaseIdentity&{id:string;groupId:string;workItemIds:readonly string[];attendanceIds:readonly string[];amountIncGstCents:number;state:"issued"|"reserved"|"voided"|"review"};
export type DraftPlan={
 groupId:string;workItemIds:string[];visitIds:string[];
 narrative:{scope:string[];completed:string[]};kind:"quote"|"invoice";
 snapshot:PriceSnapshot;pricingSource:"catalogue_preview"|"accepted_quote";
 draftOnly:true;numberReserved:false;sends:false;writes:false;
};
const one=(ids:readonly string[])=>ids.length>0&&new Set(ids).size===ids.length&&ids.every(id=>id.trim().length>0);
function groupItems(facts:CaseFacts,scope:CaseIdentity,groups:VerifiedPriceGroup,chosen:readonly string[]):WorkItem[]{
 checkedCase(facts,scope);
 if(!sameCase(groups,scope)||groups.workRevision!==facts.revision||!groups.id.trim()||!groups.payerId.trim()||!one(groups.itemIds)||!one(chosen)||
 chosen.length!==groups.itemIds.length||chosen.some(id=>!groups.itemIds.includes(id)))throw Error("Select one verified billing group. Partial group needs an approved allocation.");
 const selected=chosen.map(id=>facts.items.find(i=>i.id===id));
 if(selected.some(i=>!i||i.payerId!==groups.payerId||i.authority==="withdrawn"||i.authority==="declined"))throw Error("Work or payer does not match the billing group.");
 return selected as WorkItem[];
}
/** Read-only composition uses existing approved price engine, not a second
 * catalogue. The authenticated writer and existing document preflight stay
 * closed; this adapter is intentionally not a formal-invoice entry point. */
export function previewWorkDraft(input:{
 facts:CaseFacts;scope:CaseIdentity;group:VerifiedPriceGroup;chosen:readonly string[];
 kind:"quote"|"invoice";identity:PriceDocumentIdentity;selection:PriceSelection;versions:readonly ServiceVersion[];
 priorAllocations:readonly BilledAllocation[];
}):DraftPlan {
 const items=groupItems(input.facts,input.scope,input.group,input.chosen);
 const {identity}=input;
 if(identity.orgId!==input.scope.orgId||identity.business!==input.scope.legalEntityId||identity.jobId!==input.scope.jobId||
 identity.documentKind!==(input.kind==="quote"?"quote":"general_invoice"))throw Error("Price document identity does not match work case.");
 if(input.priorAllocations.some(a=>!sameCase(a,input.scope)||!one(a.workItemIds)||new Set(a.attendanceIds).size!==a.attendanceIds.length||!Number.isSafeInteger(a.amountIncGstCents)||a.amountIncGstCents<0)||new Set(input.priorAllocations.map(a=>a.id)).size!==input.priorAllocations.length)throw Error("Prior billing records require review.");
 if(input.kind==="invoice"){
  if(items.some(i=>i.authority!=="approved"||i.progress!=="complete"||i.charging!=="chargeable"||i.blockers.some(b=>!b.resolved)))throw Error("Only approved, completed, explicitly chargeable work can enter this general invoice preview.");
  if(input.priorAllocations.some(a=>(a.groupId===input.group.id||a.workItemIds.some(i=>input.chosen.includes(i)))&&a.state!=="voided"))throw Error("Existing invoice or allocation requires review; never bill the group twice.");
 }
 const allVisits=input.facts.visits.filter(v=>v.itemIds.some(id=>input.chosen.includes(id)));
 const selectedVisits=input.kind==="invoice"?allVisits.filter(v=>v.status==="complete"):allVisits.filter(v=>v.status!=="cancelled"&&v.status!=="no_access");
 if(input.kind==="invoice"&&allVisits.some(v=>!["complete","cancelled","no_access"].includes(v.status)))throw Error("This work still has an active visit.");
 const approved=input.group.approvedQuote;
 let snapshot:PriceSnapshot,pricingSource:DraftPlan["pricingSource"];
 if(approved){
  if(input.kind!=="invoice")throw Error("Accepted quote is frozen. Create an explicitly new variation instead.");
  if(approved.identity.orgId!==identity.orgId||approved.identity.business!==identity.business||approved.identity.jobId!==identity.jobId||approved.identity.documentKind!=="quote"||
   !approved.quoteRevisionRef.trim()||items.some(i=>i.approvalRef!==approved.quoteRevisionRef)||hashReviewedSnapshot(approved.identity,approved.snapshot)!==approved.reviewHash||
   approved.snapshot.orgId!==identity.orgId||approved.snapshot.billingEntity!==identity.business)throw Error("Accepted price snapshot does not match this case.");
  // The prior accepted quote is authoritative. No repricing from current rates.
  snapshot=structuredClone(approved.snapshot);pricingSource="accepted_quote";
 }else{
  if(input.selection.attendances.some(a=>!selectedVisits.some(v=>v.id===a.attendanceId)&&!(input.kind==="quote"&&input.group.estimateAttendanceIds?.includes(a.attendanceId))))throw Error("Price attendance is not linked to selected work.");
  requireClassifiedLiveMaterials(identity,input.selection);
  snapshot=requireReviewedLibraryPrice(identity,input.selection,input.versions,input.group.reviewedPriceHash);pricingSource="catalogue_preview";
 }
 if(!snapshot.lines.length)throw Error("No billable price lines selected.");
 if(input.kind==="invoice"){
  if(input.priorAllocations.some(a=>a.state!=="voided"&&a.attendanceIds.some(id=>snapshot.selection.attendances.some(v=>v.attendanceId===id))))throw Error("An attendance has an existing bill. Review charge allocation before billing another group.");
  // For an accepted quote, attendance IDs are planned references, not actual
  // visit IDs. An explicit mapping is needed before supporting timed quotes.
  if(approved&&snapshot.selection.attendances.length&&snapshot.selection.attendances.some(a=>!selectedVisits.some(v=>v.id===a.attendanceId)))throw Error("The accepted price has an unlinked attendance. Review the allocation.");
 }
 return {groupId:input.group.id,workItemIds:[...input.chosen],visitIds:selectedVisits.map(v=>v.id),narrative:{scope:items.map(i=>i.description),completed:items.filter(i=>i.progress==="complete").map(i=>i.description)},kind:input.kind,snapshot,pricingSource,draftOnly:true,numberReserved:false,sends:false,writes:false};
}
