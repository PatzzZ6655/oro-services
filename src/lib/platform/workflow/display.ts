import type {WorkCaseView,CaseFacts,CaseIdentity} from "./work-scope";
import {projectWorkCase} from "./work-scope";

const labels:Record<WorkCaseView["next"],string>={
 review_scope:"Review authorised work",
 review_access:"Review access",
 book_visit:"Arrange site visit",
 choose_visit:"Choose site visit",
 attend:"Attend confirmed visit",
 record_outcome:"Record visit outcome",
 review_blockers:"Review remaining work",
 review_report:"Review required report",
 review_completion:"Review completion",
 none:"No pending operational action",
};
export type OperationalDisplay={
 kind:"verified"|"review";
 work:WorkCaseView["work"]|"unverified";
 nextLabel:string;
 needsAction:boolean;
 revision:number|null;
 authorityRevision?:number;
 workChoices?:{id:string;label:string}[];
 editableVisits?:{id:string;revision:number;status:string;date:string;time:string;access:"verified"|"unverified";itemIds:readonly string[]}[];
 visits:{id:string;revision:number;date:string;time:string;status:"booked"|"departed"|"on_site"}[];
 /** Financial and quotation statuses are deliberately not changed here. */
};
export function workflowDisplay(facts:CaseFacts,scope:CaseIdentity,authorityRevision?:number):OperationalDisplay{
 const view=projectWorkCase(facts,scope);
 return {kind:"verified",work:view.work,nextLabel:labels[view.next],needsAction:view.next!=="none",revision:facts.revision,authorityRevision,
  workChoices:facts.items.filter(i=>i.authority==="approved"&&i.progress!=="complete").map(i=>({id:i.id,label:[i.description,i.location].filter(Boolean).join(" · ")})),
  editableVisits:facts.visits.filter(v=>["needs_booking","proposed","booked","departed","on_site"].includes(v.status)).map(v=>({id:v.id,revision:v.revision,status:v.status,date:v.date??"",time:v.time??"",access:v.access,itemIds:v.itemIds})),
  visits:facts.visits.flatMap(v=>v.date&&["booked","departed","on_site"].includes(v.status)?[{id:v.id,revision:v.revision,date:v.date,time:v.time??"",status:v.status as "booked"|"departed"|"on_site"}]:[])};
}
export const heldWorkflowDisplay=():OperationalDisplay=>({kind:"review",work:"unverified",nextLabel:"Review workflow evidence",needsAction:true,revision:null,visits:[]});

export function operationalWorkLabel(display:OperationalDisplay):string{
 return display.work==="unverified"?"Review workflow":display.work==="complete"?"Work complete":display.work==="partially_complete"?"Work partially complete":display.work==="no_authorised_work"?"Pending work approval":"Work open";
}
