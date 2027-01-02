"use client";

import {useState} from "react";
import type {OperationalDisplay} from "@/lib/platform/workflow/display";
import type {Business} from "@/lib/jobs-app/types";
import {postJobs} from "./api";
import {JobsButton} from "./ui";

/** One explicit visit/work choice, embedded in the existing job workspace.
 * No recipient input or provider dispatch. No automatic retries. */
export function WorkflowVisitPanel({display,business,jobId,onReload}:{display:OperationalDisplay;business:Business;jobId:string;onReload:()=>Promise<unknown>}){
 const [mode,setMode]=useState<"add"|"reschedule"|"record_access"|"cancel"|"record_no_access"|"depart"|"arrive"|"complete"|null>(null);
 const [visitId,setVisitId]=useState("");
 const [itemIds,setItems]=useState<string[]>([]);
 const [reason,setReason]=useState("");
 const [date,setDate]=useState("");
 const [slot,setSlot]=useState<""|"morning"|"afternoon"|"clock">("");
 const [clock,setClock]=useState("");
 const [agreed,setAgreed]=useState(false);
 const [evidence,setEvidence]=useState("");
 const [busy,setBusy]=useState(false);
 const [blocked,setBlocked]=useState(false);
 const [message,setMessage]=useState("");
 const visits=display.editableVisits??[];
 const choices=display.workChoices??[];
 const selected=visits.find(v=>v.id===visitId);
 const ready=display.kind==="verified"&&display.revision!==null&&Number.isSafeInteger(display.authorityRevision);
 function choose(next:typeof mode){setMode(next);setVisitId("");setItems([]);setDate("");setSlot("");setClock("");setAgreed(false);setEvidence("");setReason("");setMessage("");}
 function selectVisit(id:string){setVisitId(id);const v=visits.find(x=>x.id===id);setDate(v?.date??"");const time=v?.time??"";setSlot(time==="morning"||time==="afternoon"?time:time?"clock":"");setClock(/^\d{2}:\d{2}$/.test(time)?time:"");setAgreed(false);setEvidence("");}
 const valid=ready&&mode!==null&&!blocked&&!busy&&(mode==="add"?itemIds.length>0:!!selected&&!!reason.trim()&&(mode==="record_access"?!!evidence.trim():mode==="reschedule"?!!date&&(slot!=="clock"||!!clock)&&(!agreed||(selected.access==="verified"&&!!evidence.trim())):true));
 async function save(){
  if(!valid||!mode)return;
  const change=mode==="add"?{kind:"add",visitId:crypto.randomUUID(),itemIds,...(reason.trim()?{additionalReason:reason.trim()}:{})}:
   mode==="reschedule"&&selected?{kind:"reschedule",visitId:selected.id,expectedVisitRevision:selected.revision,reason:reason.trim(),date,time:slot==="clock"?clock:slot,agreed,...(agreed?{appointmentEvidenceRef:evidence.trim()}:{})}:
   mode==="record_access"&&selected?{kind:"record_access",visitId:selected.id,expectedVisitRevision:selected.revision,reason:reason.trim(),evidenceRef:evidence.trim()}:
   selected&&(mode==="cancel"||mode==="record_no_access"||mode==="depart"||mode==="arrive"||mode==="complete")?{kind:mode,visitId:selected.id,expectedVisitRevision:selected.revision,reason:reason.trim()}:null;
  if(!change)return;
  setBusy(true);setMessage("");
  try{
   const result=await postJobs<{message:string}>("/jobs/api/schedule",{mode:"workflow",business,jobId,intentId:crypto.randomUUID(),expectedAuthorityRevision:display.authorityRevision,expectedCaseRevision:display.revision,notify:false,change});
   setMessage(result.message);setMode(null);await onReload();
  }catch{setMessage("The visit may have changed. Refresh before making another decision. No message was requested.");setBlocked(true);}
  finally{setBusy(false);}
 }
 const field="rounded-lg border border-neutral-300 bg-white p-2 min-h-11 w-full";
 return <section className="rounded-xl border border-neutral-200 p-4 flex flex-col gap-3">
  <div><h3 className="font-semibold">Site visits</h3><p className="text-sm text-neutral-700">{display.nextLabel}</p></div>
  {display.visits.length?<p className="text-sm">{display.visits.map(v=>`${v.date}${v.time?" · "+v.time:""}`).join(" / ")}</p>:null}
  {!ready?<p className="text-sm text-amber-800">Workflow evidence needs review. No actions are available.</p>:null}
  {ready?<div className="flex flex-wrap gap-2">
   {choices.length?<JobsButton type="button" variant="outline" disabled={busy||blocked} onClick={()=>choose("add")}>Add site visit</JobsButton>:null}
   {visits.length?<><JobsButton type="button" variant="outline" disabled={busy||blocked} onClick={()=>choose("reschedule")}>Arrange or change visit</JobsButton><JobsButton type="button" variant="outline" disabled={busy||blocked} onClick={()=>choose("record_access")}>Record access</JobsButton><JobsButton type="button" variant="outline" disabled={busy||blocked} onClick={()=>choose("depart")}>Depart</JobsButton><JobsButton type="button" variant="outline" disabled={busy||blocked} onClick={()=>choose("arrive")}>On site</JobsButton><JobsButton type="button" variant="outline" disabled={busy||blocked} onClick={()=>choose("complete")}>Complete visit</JobsButton><JobsButton type="button" variant="outline" disabled={busy||blocked} onClick={()=>choose("record_no_access")}>No access</JobsButton><JobsButton type="button" variant="outline" disabled={busy||blocked} onClick={()=>choose("cancel")}>Cancel visit</JobsButton></>:null}
  </div>:null}
  {mode==="add"?<fieldset className="flex flex-col gap-2"><legend className="font-medium">Choose authorised work</legend>{choices.map(i=><label className="flex gap-2 items-center min-h-11" key={i.id}><input type="checkbox" checked={itemIds.includes(i.id)} onChange={e=>setItems(old=>e.target.checked?[...old,i.id]:old.filter(x=>x!==i.id))}/>{i.label}</label>)}<label>Reason if work already has a visit<textarea className={field} value={reason} onChange={e=>setReason(e.target.value)}/></label></fieldset>:null}
  {mode&&mode!=="add"?<>
   <label>Choose exact visit<select className={field} value={visitId} onChange={e=>selectVisit(e.target.value)}><option value="">Select visit</option>{visits.map((v,index)=><option value={v.id} key={v.id}>Visit {index+1} · {v.date||"Not booked"} {v.time} · {v.status.replaceAll("_"," ")}</option>)}</select></label>
   <label>Reason<textarea className={field} value={reason} onChange={e=>setReason(e.target.value)}/></label>
   {mode==="reschedule"?<>
    <label>Date<input type="date" value={date} onChange={e=>setDate(e.target.value)} className={field}/></label>
    <label>Time<select className={field} value={slot} onChange={e=>setSlot(e.target.value as typeof slot)}><option value="">Date only</option><option value="morning">Morning</option><option value="afternoon">Afternoon</option><option value="clock">Exact time</option></select></label>
    {slot==="clock"?<input aria-label="Appointment time" className={field} type="time" value={clock} onChange={e=>setClock(e.target.value)}/>:null}
    <label className="flex items-center gap-2"><input type="checkbox" checked={agreed} disabled={selected?.access!=="verified"} onChange={e=>setAgreed(e.target.checked)}/>Confirmed with contact / access arrangement</label>
    {selected?.access!=="verified"?<p className="text-sm text-neutral-600">Record access before confirming a visit. You can save a proposed date now.</p>:null}
   </>:null}
   {mode==="record_access"||mode==="reschedule"&&agreed?<label>Evidence reference / note<input className={field} value={evidence} onChange={e=>setEvidence(e.target.value)}/></label>:null}
  </>:null}
  {mode?<div className="flex gap-2"><JobsButton type="button" disabled={!valid} onClick={()=>void save()}>{busy?"Saving…":"Save visit only"}</JobsButton><JobsButton type="button" variant="outline" disabled={busy} onClick={()=>choose(null)}>Back</JobsButton></div>:null}
  <p className="text-xs text-neutral-600">Saving updates the work order only. No tenant email, SMS or Google Calendar update is sent.</p>
  {message?<p role="status" className="text-sm">{message}</p>:null}
  {blocked?<JobsButton type="button" variant="outline" onClick={()=>void onReload().then(()=>{setBlocked(false);choose(null)}).catch(()=>setMessage("Could not refresh."))}>Refresh before continuing</JobsButton>:null}
 </section>;
}
