"use client";

import { useEffect,useRef,useState } from "react";
import type { Business } from "@/lib/jobs-app/types";
import { postJobs } from "./api";
import { ServicePricingPanel } from "./service-pricing-panel";
import type { PriceSelection,PriceSnapshot,ServiceVersion } from "@/lib/platform/service-catalogue/library";
import type { PriceDocumentIdentity } from "@/lib/platform/service-catalogue/library-review";

/** Both editors reuse this same review flow. Isolated display only until the
 * formal document writer and production library migration are approved. */
export function ServicePricingWorkflow({business,jobId,documentKind,onVerified,onInvalidate,onSnapshot}:{business:Business;jobId:string;documentKind:"general_invoice"|"quote";onVerified?:(review:{selection:PriceSelection;reviewHash:string})=>void;onInvalidate?:()=>void;onSnapshot?:(snapshot:PriceSnapshot|null)=>void}){
 const live=process.env.NEXT_PUBLIC_ORO_SERVICE_LIBRARY_LIVE==="1";
 const enabled=live||process.env.NEXT_PUBLIC_ORO_SERVICE_LIBRARY_ISOLATED==="1"||process.env.NEXT_PUBLIC_ORO_SERVICE_LIBRARY_PREVIEW==="1";
 const [context,setContext]=useState<{identity:PriceDocumentIdentity;versions:ServiceVersion[]}|null>(null);
 const [selection,setSelection]=useState<PriceSelection|null>(null);
 const [review,setReview]=useState<{snapshot:PriceSnapshot;reviewHash?:string;previewOnly?:boolean}|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 const generation=useRef(0);
 useEffect(()=>{
   if(!enabled)return;
   let cancelled=false;setError("");setContext(null);setSelection(null);setReview(null);onSnapshot?.(null);generation.current++;
   postJobs<{identity:PriceDocumentIdentity;versions:ServiceVersion[]}>("/jobs/api/service-library",{action:"list",business,jobId,documentKind})
    .then(result=>{if(cancelled)return;setContext(result);setSelection({orgId:result.identity.orgId,billingEntity:business,asOf:result.identity.asOf,attendances:[],items:[],custom:[]});})
    .catch(()=>{if(!cancelled)setError("The service library is not ready.");});
   return()=>{cancelled=true;generation.current++;};
 },[enabled,business,jobId,documentKind,onSnapshot]);
 if(!enabled)return null;
 if(!context||!selection)return <p role="status" className="text-sm text-slate-600">{error||"Loading the service library…"}</p>;
 async function requestReview(next:PriceSelection){
   const request=++generation.current;setBusy(true);setReview(null);setError("");onInvalidate?.();onSnapshot?.(null);
   try{
     const result=await postJobs<{snapshot:PriceSnapshot;reviewHash?:string;previewOnly?:boolean}>("/jobs/api/service-library",{action:"review",business,jobId,documentKind,selection:next});
     if(request===generation.current){setReview(result);onSnapshot?.(result.snapshot);if(live&&!result.previewOnly&&typeof result.reviewHash==="string")onVerified?.({selection:result.snapshot.selection,reviewHash:result.reviewHash});}
   }catch{if(request===generation.current)setError("Price review failed. No document amount was changed.");}
   finally{if(request===generation.current)setBusy(false);}
 }
 return <div className="space-y-2">
  <a href="/jobs/service-library" target="_blank" rel="noopener noreferrer" className="text-sm underline">Open internal service library</a>
  <ServicePricingPanel versions={context.versions} selection={selection} onChange={next=>{generation.current++;setSelection(next);setReview(null);setBusy(false);setError("");onInvalidate?.();onSnapshot?.(null);}} onReview={requestReview} busy={busy} reviewed={review?.snapshot}/>
  {error?<p role="alert" className="text-sm text-red-700">{error}</p>:null}
  {review?<p role="status" className="text-sm text-slate-700">{live&&!review.previewOnly&&review.reviewHash?"Server calculation verified. Create the separately reviewed draft when ready.":"Server calculation verified. This preview does not create or change a formal document."}</p>:null}
 </div>;
}
