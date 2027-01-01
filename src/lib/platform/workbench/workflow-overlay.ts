import "server-only";
import {loadWorkflowOverlay,applyWorkflowOverlay,workflowSurfaceKey,protectedWorkflowEvents} from "@/lib/platform/workflow/surface-overlay";
import type {Query} from "@/lib/jobs/queries";
import type {A12State} from "@/lib/platform/workbench/a12/store";
import {a12Snapshot} from "@/lib/platform/workbench/a12/sync";
function visibleWorkflowState(state:A12State,overlay:Awaited<ReturnType<typeof loadWorkflowOverlay>>,events:Set<string>):A12State{
 const held=(business:string,id:string|null|undefined)=>!!id&&overlay.has(workflowSurfaceKey(business,id));
 // Presentation only. Do not reassign protected evidence by address or write
 // this filtered state back into A12. Legacy review rows remain durable.
 return {...state,jobs:applyWorkflowOverlay(state.jobs,overlay),
  evidence:state.evidence.filter(e=>!held(e.business,e.boundJobId)&&!(e.calendarEventId&&events.has(e.calendarEventId))),
  calendar:state.calendar.filter(e=>!events.has(e.eventId)),
  reviews:state.reviews.filter(r=>!held(r.business,r.jobId)),
  matchChoices:state.matchChoices.filter(c=>!held(c.business,c.jobId)),
  activity:state.activity.filter(a=>!held(a.business,a.jobId))};
}
export async function visibleA12Snapshot(state:A12State,query:Query,email:string,business:unknown){
 const overlay=await loadWorkflowOverlay(email,query);
 if(!overlay.size)return a12Snapshot(state,business);
 return a12Snapshot(visibleWorkflowState(state,overlay,await protectedWorkflowEvents(query,overlay)),business);
}
