import { mapStatus } from "@/lib/job-status/map";
import type { InvoiceProgress,QuoteProgress } from "@/lib/jobs-app/financial-progress";
import type { LegacyVisitLoad, LegacyVisitSnapshot } from "./visit-evidence";

export type VisitFacts = {id:string;state:"schedule_recorded"|"departed"|"left"|"inactive"|"review";scheduled:string|null;outcome:string|null;returnRequested:boolean};
export type AccessFacts =
 | {kind:"unknown"} | {kind:"no_contact_required";accessConfirmed:boolean}
 | {kind:"contact_required";verifiedCandidateIds:readonly string[];agreementRecorded:boolean}
 | {kind:"key_access";keysReady:boolean};
export type ReviewAction = {kind:"review_evidence"|"review_scope"|"review_booking"|"review_access"|"record_return_visit"|"review_work_completion"|"close_visit";visitIds:readonly string[]};
export type WorkflowShadow = {
  work:"active_work"|"historically_complete"|"aftercare_or_remaining_work"|"closed_or_cancelled"|"unknown";
  finance:InvoiceProgress|"unknown";quote:QuoteProgress|"unknown";visits:VisitFacts[];
  action:ReviewAction|null;holds:string[];
  /** Shadow-only, no write or send permission. */
  sends:false;writes:false;
};
function validDay(s:string):boolean {
 if(!/^\d{4}-\d{2}-\d{2}$/.test(s))return false;
 const d=new Date(s+"T00:00:00.000Z");
 return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s;
}
function schedule(day:string|null,time:string|null):string|null {
 if(!day||!validDay(day))return null;
 if(!time)return day;
 return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)?day+"T"+time:null;
}
function actualTime(s:string|null):number|null {
 if(!s||!/^\d{4}-\d{2}-\d{2}T/.test(s)||!validDay(s.slice(0,10))||!/(?:Z|[+-]\d{2}:\d{2})$/.test(s))return null;
 const ms=Date.parse(s);// Legacy failed Depart releases its claim with a year-2000 sentinel;
 // existing open-departure reader treats <=2001-01-01 as no actual departure.
 return Number.isFinite(ms)&&ms>Date.parse("2001-01-01T00:00:00Z")?ms:null;
}
function visitId(id:string):boolean{return typeof id==="string"&&id.trim()===id&&id.length>0&&id.length<=200;}
function unique(ids:readonly string[]):boolean{return ids.every(visitId)&&new Set(ids).size===ids.length;}
function classify(s:LegacyVisitSnapshot):{visits:VisitFacts[];holds:string[]} {
 const holds:string[]=[];
 const ids=s.visits.map(v=>v.id);
 if(!unique(ids))return {visits:[],holds:["visit_identity_ambiguous"]};
 if(s.departures.length>1)holds.push("departure_identity_ambiguous");
 const departure=s.departures.length===1?s.departures[0]:undefined;
 if(departure&&(!departure.notion_visit_id||!ids.includes(departure.notion_visit_id)||actualTime(departure.departed_at)===null))holds.push("departure_not_linked");
 if(s.leaves.some(l=>!ids.includes(l.visit_id)))holds.push("leave_not_linked");
 if(!unique(s.leaves.map(l=>l.visit_id)))holds.push("leave_identity_ambiguous");
 const visits=s.visits.map((v):VisitFacts=>{
  const scheduled=schedule(v.visit_date,v.visit_time);
  const d=departure?.notion_visit_id===v.id?actualTime(departure.departed_at):null;
  const ls=s.leaves.filter(l=>l.visit_id===v.id);
  const l=ls.length===1?ls[0]:undefined;
  const left=l?actualTime(l.left_at):null;
  const outcome=l?.outcome?.trim()||null;
  const base={id:v.id,scheduled,outcome,returnRequested:false};
  if((v.visit_date||v.visit_time)&&!scheduled){holds.push("invalid_schedule");return {...base,state:"review"};}
  if(ls.length>1||l&&left===null||d!==null&&left!==null&&left<d||v.inactive===null){holds.push("attendance_conflict");return {...base,state:"review"};}
  if(left!==null)return {...base,state:"left",returnRequested:/^return visit needed$/i.test(outcome??"")};
  if(v.inactive){if(d!==null)holds.push("inactive_open_departure");return {...base,state:d!==null?"review":"inactive"};}
  if(d!==null)return {...base,state:"departed"};
  if(scheduled)return {...base,state:"schedule_recorded"};
  holds.push("visit_without_schedule_or_attendance");return {...base,state:"review"};
 });
 // A job-level date or calendar event is not proof of a unique confirmed visit.
 if(s.scheduled_at&&!visits.some(v=>v.scheduled===s.scheduled_at))holds.push("legacy_schedule_unlinked");
 // Legacy booking cards have no reliable visit identifier. Timestamp equality,
 // even on the same day, is insufficient to attach a card or conclude consent.
 if(s.bookings.some(b=>!b.revoked_at&&(b.status==="confirmed"||b.status==="reschedule_requested"||b.status==="rescheduled")))holds.push("booking_card_requires_visit_link");
 return {visits,holds:[...new Set(holds)]};
}
/** Only verified existing financial aggregations are accepted; undefined means
 * unavailable, not no invoice. Return after paid never affects the invoice axis.
 * No command execution, no state mutation; shared read-model candidate only. */
export function projectWorkflowShadow(input:{load:LegacyVisitLoad;finance?:InvoiceProgress;quote?:QuoteProgress;access?:AccessFacts}):WorkflowShadow {
 const finance:WorkflowShadow["finance"]=input.finance||"unknown";
 const quote:WorkflowShadow["quote"]=input.quote||"unknown";
 const empty={finance,quote,sends:false as const,writes:false as const};
 if(input.load.kind!=="available")return {...empty,work:"unknown",visits:[],action:{kind:"review_evidence",visitIds:[]},holds:[input.load.reason]};
 const s=input.load.snapshot;
 const {visits,holds}=classify(s);
 const active=visits.filter(v=>v.state==="departed"||v.state==="schedule_recorded");
 const status=s.status?.trim()??"";
 const known=mapStatus(status);
 if(!known)holds.push("unmapped_job_status");
 const completedEvidence=Boolean(s.completed_at&&(validDay(s.completed_at)||actualTime(s.completed_at)!==null));
 if(s.completed_at&&!completedEvidence)holds.push("invalid_legacy_completion");
 // Invoicing / stage payment is not proof of completed work. The legacy
 // completion label is a historical assertion, not actual attendance proof.
 const aftercareLabel=/^aftercare(?:\b.*)?$/i.test(status);
 const commercialLabel=/^(?:invoicing(?:\b.*)?|overdued)$/i.test(status);
 const historicClosed=/^(?:complete|aftercare(?:\b.*)?|mark as job finish)$/i.test(status)||completedEvidence;
 const terminal=/^(?:cancelled|combined|bad debt|refund)$/i.test(s.status??"");
 const work:WorkflowShadow["work"]=terminal?"closed_or_cancelled":historicClosed?(active.length||/^aftercare/i.test(s.status??"")?"aftercare_or_remaining_work":"historically_complete"):known&&(!commercialLabel||active.length>0)?"active_work":"unknown";
 let action:ReviewAction|null=null;
 const activeDepart=active.filter(v=>v.state==="departed");
 const booked=active.filter(v=>v.state==="schedule_recorded");
 const access=input.access??{kind:"unknown"};
 if(terminal&&active.length)holds.push("closed_job_has_active_visits");
 if(activeDepart.length>1)holds.push("multiple_open_attendances");
 if(holds.length)action={kind:"review_evidence",visitIds:active.map(v=>v.id)};
 else if(terminal)action=null;
 else if(activeDepart.length===1)action={kind:"close_visit",visitIds:[activeDepart[0]!.id]};
 else if(quote==="review"||quote==="variation"||/^variation|awaiting approval/i.test(s.status??""))action={kind:"review_scope",visitIds:[]};
 else if(booked.length) {
  const needsAccess=access.kind==="unknown"||access.kind==="no_contact_required"&&!access.accessConfirmed||access.kind==="key_access"&&!access.keysReady||access.kind==="contact_required"&&(access.verifiedCandidateIds.length!==1||!access.agreementRecorded);
  action={kind:needsAccess?"review_access":"review_booking",visitIds:booked.map(v=>v.id)};
 } else if(visits.some(v=>v.returnRequested)){
  const returns=visits.filter(v=>v.returnRequested);
  // Legacy visit history does not record which later visit resolved a return.
  action={kind:visits.filter(v=>v.state==="left").length===1?"record_return_visit":"review_evidence",visitIds:returns.map(v=>v.id)};
 }
 else if(aftercareLabel)action={kind:"review_scope",visitIds:[]};
 else if(!historicClosed)action={kind:visits.some(v=>v.state==="left")||commercialLabel?"review_work_completion":"review_scope",visitIds:[]};
 if(action?.kind==="record_return_visit"&&(historicClosed||commercialLabel))return {...empty,work:"aftercare_or_remaining_work",visits,action,holds:[...new Set(holds)]};
 return {...empty,work,visits,action,holds:[...new Set(holds)]};
}
