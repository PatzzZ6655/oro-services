import {normaliseBookTime} from "@/lib/job-status/book-slot";
/**
 * Target work-case facts; not the legacy adapter and not a persistence API.
 * The instant model is deliberately small. Scope authority, operational
 * completion, access and commercial responsibility are independent axes.
 */
export type CaseIdentity={orgId:string;legalEntityId:string;jobId:string};
export type Blocker={id:string;reason:"access"|"approval"|"materials"|"weather"|"safety"|"supplier"|"staff"|"other";ownerId?:string;reviewOn?:string;resolved:boolean};
export type WorkItem=CaseIdentity&{
 id:string;description:string;location?:string;
 authority:"proposed"|"approved"|"declined"|"withdrawn";
 approvalRef?:string;progress:"not_started"|"in_progress"|"complete";
 charging:"undecided"|"no_charge"|"chargeable";payerId?:string;
 blockers:readonly Blocker[];reportRequired:boolean;
};
export type WorkVisit=CaseIdentity&{
 id:string;itemIds:readonly string[];
 status:"needs_booking"|"proposed"|"booked"|"departed"|"on_site"|"complete"|"cancelled"|"no_access";
 access:"unverified"|"verified";accessEvidenceRef?:string;
 revision:number;date?:string;time?:string;appointmentEvidenceRef?:string;history:readonly {revision:number;status:WorkVisit["status"];date?:string;time?:string;appointmentEvidenceRef?:string;reason:string}[];
};
export type CaseFacts={identity:CaseIdentity;revision:number;items:readonly WorkItem[];visits:readonly WorkVisit[]};
export function sameCase(a:CaseIdentity,b:CaseIdentity):boolean {
 return Boolean(a.orgId&&a.legalEntityId&&a.jobId)&&a.orgId===b.orgId&&a.legalEntityId===b.legalEntityId&&a.jobId===b.jobId;
}
function idsUnique(ids:readonly string[]):boolean{return ids.every(id=>typeof id==="string"&&id.trim()===id&&id.length>0)&&ids.length===new Set(ids).size;}
export function checkedCase(facts:CaseFacts,scope:CaseIdentity):void {
 if(!sameCase(facts.identity,scope)||!Number.isSafeInteger(facts.revision)||facts.revision<0)throw Error("Work case identity or revision is invalid.");
 if(!idsUnique(facts.items.map(i=>i.id))||!idsUnique(facts.visits.map(v=>v.id))||
 facts.items.some(i=>!sameCase(i,scope))||facts.visits.some(v=>!sameCase(v,scope)))throw Error("Work item or visit identity is ambiguous.");
 for(const item of facts.items) {
  if(!item.description.trim()||!idsUnique(item.blockers.map(b=>b.id)))throw Error("Work item facts are incomplete.");
  if(item.authority==="approved"&&!item.approvalRef?.trim())throw Error("Work approval evidence is missing.");
 }
 for(const v of facts.visits) {
  if(v.time!==undefined&&normaliseBookTime(v.time)!==v.time)throw Error("Stored visit time is not canonical.");
  if(!idsUnique(v.itemIds)||!v.itemIds.length||v.itemIds.some(id=>!facts.items.some(i=>i.id===id))||!Number.isSafeInteger(v.revision)||v.revision<0)throw Error("Visit work identity is invalid.");
 }
}
const terminal=new Set<WorkVisit["status"]>(["complete","cancelled","no_access"]);
export type WorkCaseView={
 work:"open"|"partially_complete"|"complete"|"no_authorised_work";
 next:"review_scope"|"review_access"|"book_visit"|"choose_visit"|"attend"|"record_outcome"|"review_blockers"|"review_report"|"review_completion"|"none";
 visitIds:string[];itemIds:string[];financeIndependent:true;
};
/** Operational badge and choices. This does not close a job or change any invoice. */
export function projectWorkCase(facts:CaseFacts,scope:CaseIdentity):WorkCaseView{
 checkedCase(facts,scope);
 const agreed=facts.items.filter(i=>i.authority==="approved");
 const proposals=facts.items.filter(i=>i.authority==="proposed");
 const complete=agreed.filter(i=>i.progress==="complete");
 const pending=agreed.filter(i=>i.progress!=="complete");
 const active=facts.visits.filter(v=>!terminal.has(v.status));
 const work:WorkCaseView["work"]=!agreed.length?"no_authorised_work":complete.length===agreed.length&&active.length===0&&!proposals.length?"complete":complete.length?"partially_complete":"open";
 const result=(next:WorkCaseView["next"],visitIds:string[]=[],itemIds:string[]=[]):WorkCaseView=>({work,next,visitIds,itemIds,financeIndependent:true});
 const onsite=active.filter(v=>v.status==="departed"||v.status==="on_site");
 if(onsite.length)return result(onsite.length===1?"record_outcome":"choose_visit",onsite.map(v=>v.id));
 const ready=pending.filter(i=>!i.blockers.some(b=>!b.resolved));
 const visitCandidates=active.filter(v=>v.itemIds.some(id=>ready.some(i=>i.id===id)));
 if(visitCandidates.length>1)return result("choose_visit",visitCandidates.map(v=>v.id));
 if(visitCandidates.length===1){
  const v=visitCandidates[0]!;
  return result(v.access!=="verified"?"review_access":v.status==="booked"?"attend":"book_visit",[v.id],v.itemIds.filter(id=>ready.some(i=>i.id===id)));
 }
 // A pending scope without a visit is a prompt, not an automatically booked date.
 if(ready.length)return result("book_visit",[],ready.map(i=>i.id));
 if(proposals.length)return result("review_scope",[],proposals.map(i=>i.id));
 if(pending.length)return result("review_blockers",[],pending.map(i=>i.id));
 if(active.length)return result("choose_visit",active.map(v=>v.id));
 // Whether a required report is already present must be established from actual
 // report records before this action is replaced by a completion decision.
 const needReport=complete.filter(i=>i.reportRequired);
 if(needReport.length)return result("review_report",[],needReport.map(i=>i.id));
 return result(work==="complete"?"review_completion":"none");
}
/** Typed edits for the isolate only; expected revision, no automatic send. */
export type VisitChange=
 | {kind:"add";visitId:string;itemIds:readonly string[];additionalReason?:string}
 | {kind:"reschedule";visitId:string;expectedVisitRevision:number;date:string;time?:string;agreed:boolean;appointmentEvidenceRef?:string;reason:string}
 | {kind:"cancel";visitId:string;expectedVisitRevision:number;reason:string}
 | {kind:"record_access";visitId:string;expectedVisitRevision:number;reason:string;evidenceRef:string}
 | {kind:"record_no_access";visitId:string;expectedVisitRevision:number;reason:string}
 | {kind:"depart";visitId:string;expectedVisitRevision:number;reason:string}
 | {kind:"arrive";visitId:string;expectedVisitRevision:number;reason:string}
 | {kind:"complete";visitId:string;expectedVisitRevision:number;reason:string};
export function editVisitFacts(facts:CaseFacts,scope:CaseIdentity,expectedRevision:number,change:VisitChange):CaseFacts {
 checkedCase(facts,scope);
 if(facts.revision!==expectedRevision)throw Error("Work case changed. Review before applying.");
 if(change.kind==="add"){
  if(!idsUnique([change.visitId,...facts.visits.map(v=>v.id)])||!idsUnique(change.itemIds)||!change.itemIds.length||change.itemIds.some(id=>!facts.items.some(i=>i.id===id&&i.authority==="approved"&&i.progress!=="complete")))throw Error("Select authorised remaining work for this visit.");
  if(facts.visits.some(v=>!terminal.has(v.status)&&v.itemIds.some(id=>change.itemIds.includes(id)))&&!change.additionalReason?.trim())throw Error("This work already has an active visit. Choose existing visit or confirm why an additional visit is planned.");
  return {...facts,revision:facts.revision+1,visits:[...facts.visits,{...scope,id:change.visitId,itemIds:[...change.itemIds],status:"needs_booking",access:"unverified",revision:0,history:[]}]};
 }
 const target=facts.visits.find(v=>v.id===change.visitId);
 if(!target||target.revision!==change.expectedVisitRevision||terminal.has(target.status)||!change.reason.trim())throw Error("Review selected visit and current revision.");
 const attendance=change.kind==="depart"||change.kind==="arrive"||change.kind==="complete"||change.kind==="record_no_access";
 if(!attendance&&(target.status==="on_site"||target.status==="departed"))throw Error("Review selected visit and current revision.");
 if(change.kind==="reschedule"){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(change.date)||!Number.isFinite(Date.parse(change.date))||new Date(change.date+"T00:00:00Z").toISOString().slice(0,10)!==change.date)throw Error("Valid proposed visit date required.");
  if(target.time!==undefined&&change.time===undefined||change.time!==undefined&&normaliseBookTime(change.time)!==change.time)throw Error("Valid canonical visit time required.");
  if(change.appointmentEvidenceRef!==undefined&&(!change.agreed||!change.appointmentEvidenceRef.trim()))throw Error("Appointment confirmation evidence is invalid.");
  if(change.agreed&&target.access!=="verified")throw Error("Verify access before confirming.");
 }
 if(change.kind==="record_access"&&!change.evidenceRef.trim())throw Error("Access confirmation requires evidence.");
 if(change.kind==="record_no_access"&&!["needs_booking","proposed","booked","departed","on_site"].includes(target.status))throw Error("No-access can be recorded until the visit is closed.");
 if(change.kind==="depart"&&target.status!=="booked")throw Error("Depart requires a confirmed visit.");
 if(change.kind==="arrive"&&target.status!=="departed"&&target.status!=="booked")throw Error("On-site requires a confirmed or departed visit.");
 if(change.kind==="complete"&&target.status!=="on_site"&&target.status!=="departed")throw Error("Complete requires an attended visit.");
 const status:WorkVisit["status"]=change.kind==="record_access"?target.status:change.kind==="cancel"?"cancelled":change.kind==="record_no_access"?"no_access":change.kind==="depart"?"departed":change.kind==="arrive"?"on_site":change.kind==="complete"?"complete":change.kind==="reschedule"&&change.agreed?"booked":"proposed";
 const next:WorkVisit={...target,revision:target.revision+1,status,
  ...(change.kind==="record_access"?{access:"verified" as const,accessEvidenceRef:change.evidenceRef.trim()}:{}),
  ...(change.kind==="reschedule"?{date:change.date,time:change.time,appointmentEvidenceRef:change.agreed?change.appointmentEvidenceRef:undefined}:{}),
  history:[...target.history,{revision:target.revision,status:target.status,date:target.date,time:target.time,appointmentEvidenceRef:target.appointmentEvidenceRef,reason:change.reason.trim()}]};
 return {...facts,revision:facts.revision+1,visits:facts.visits.map(v=>v.id===next.id?next:v)};
}
