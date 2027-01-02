'use client';
import {useRef,useState} from 'react';
import type {Business} from '@/lib/jobs-app/types';
import {JobsButton} from './ui';

export type ManualProviderSelection={lane:'calendar'|'archive';business:Business;selectionId:string};
type Review={review:unknown;display:Record<string,string>;token:string};
const labels:Record<string,string>={company:'Company',address:'Property',visit:'Visit',date:'Date',time:'Time',operation:'Calendar action',source:'Source file',filename:'Archive filename',bytes:'File size (bytes)',sha256:'File integrity (SHA-256)',destination:'Destination'};
const operation=(v:string)=>({insert:'Add appointment',update:'Change appointment',delete:'Remove appointment',none:'No calendar change'}[v]??v);
/** One owner confirmation; no auto-send, storage of credentials or retry. */
export function ManualProviderPanel({selection,onReload}:{selection:ManualProviderSelection;onReload?:()=>Promise<unknown>}){
 const gate=useRef(false),[busy,setBusy]=useState(false),[review,setReview]=useState<Review|null>(null),[message,setMessage]=useState(''),[held,setHeld]=useState(false),[done,setDone]=useState(false);
 const title=selection.lane==='calendar'?'Private calendar':'Private file archive';
 async function submit(action:'preview'|'confirm'){
  if(gate.current||held||done||action==='confirm'&&!review)return;
  gate.current=true;setBusy(true);setMessage('');
  try{
   const res=await fetch('/jobs/api/provider-review',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json'},body:JSON.stringify({...selection,action,...(action==='confirm'?{review:review!.review,token:review!.token}:{})})});
   const value=await res.json();
   if(action==='preview'&&res.ok&&value.ok===true&&typeof value.token==='string'&&value.display&&typeof value.display==='object'){
    setReview({review:value.review,display:value.display,token:value.token});return;
   }
   setReview(null);
   if(action==='confirm'){
    if(res.ok&&value.ok===true&&['confirmed','registered','verified_copy'].includes(value.state)){setDone(true);setMessage(value.state==='verified_copy'?'Existing copy verified. No new copy created.':'Confirmed. No customer message sent.');void onReload?.().catch(()=>{});}
    else{setHeld(true);setMessage('Result requires review. Do not repeat the operation. No customer message was requested.');}
   }else setMessage(typeof value.message==='string'?value.message:'Review unavailable.');
  }catch{
   setReview(null);
   if(action==='confirm'){setHeld(true);setMessage('Confirmation could not be verified. Do not repeat. Check the recorded result.');}
   else setMessage('Preview unavailable. Nothing was submitted.');
  }finally{gate.current=false;setBusy(false);}
 }
 return <section aria-label={title} className="rounded-xl border border-neutral-200 bg-white p-4 flex flex-col gap-3 min-w-0">
  <h3 className="font-semibold">{title}</h3>
  <p className="text-sm text-neutral-600">{selection.lane==='calendar'?'Review the selected appointment before changing the private company calendar. No tenant notifications.':'Review the selected file before making one verified private copy. Original remains unchanged.'}</p>
  {review?<><dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] gap-2 text-sm">{Object.entries(review.display).filter(([k,v])=>labels[k]&&typeof v==='string'&&v).map(([k,v])=><div key={k} className="contents"><dt className="text-neutral-600">{labels[k]}</dt><dd className="break-words font-medium">{k==='operation'?operation(v):k==='company'?(v==='emoro'?'Emoro':v==='emporo'?'Emporo':v):v}</dd></div>)}</dl>
  <p className="text-xs text-neutral-600">Approval expires in five minutes. Any changed item requires a fresh review.</p>
  <div className="flex flex-wrap gap-2"><JobsButton type="button" disabled={busy} onClick={()=>void submit('confirm')}>{busy?'Confirming…':'Confirm once'}</JobsButton><JobsButton type="button" variant="outline" disabled={busy} onClick={()=>setReview(null)}>Back</JobsButton></div></>:!held&&!done?<JobsButton type="button" variant="outline" disabled={busy} onClick={()=>void submit('preview')}>{busy?'Preparing review…':'Preview'}</JobsButton>:null}
  {message?<p role="status" className="text-sm">{message}</p>:null}
 </section>;
}
