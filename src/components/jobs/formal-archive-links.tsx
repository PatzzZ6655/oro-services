"use client";
import {useState} from "react";
import {postJobs,JobsClientError} from "./api";
type Version={id:string;status:string;publishedAt:string;pdfPath:string};
/** Archived issue copy stays immutable. A user explicitly withdraws an old online
 * link before a revised version is prepared; staff PDFs remain available. */
export function FormalArchiveLinks({versions,onRefresh}:{versions?:Version[];onRefresh:()=>void}){
 const [confirm,setConfirm]=useState("");const [busy,setBusy]=useState(false);const [error,setError]=useState("");
 if(!versions?.length)return null;
 async function revoke(id:string){setBusy(true);setError("");try{await postJobs("/jobs/api/quotes/online/withdraw",{quoteLinkId:id,reason:"Staff withdrew formal quotation before revision"});setConfirm("");onRefresh()}catch(e){setError(e instanceof JobsClientError?e.message:"The link was not withdrawn.")}finally{setBusy(false)}}
 return <details className="text-sm"><summary className="cursor-pointer font-semibold">Issued PDF{versions.length>1?"s":""}</summary>
 {versions.map(v=><div key={v.id} className="py-2"><a className="underline" href={v.pdfPath} download>{new Date(v.publishedAt).toLocaleDateString("en-AU",{timeZone:"Australia/Melbourne"})} · {v.status}</a>
 {v.status==="published"?(confirm===v.id?<div className="mt-1"><p>Withdraw this online link? The issued PDF remains archived.</p><button type="button" disabled={busy} className="underline mr-3" onClick={()=>void revoke(v.id)}>{busy?"Withdrawing…":"Confirm withdrawal"}</button><button type="button" disabled={busy} className="underline" onClick={()=>setConfirm("")}>Cancel</button></div>:<button type="button" className="ml-3 underline" onClick={()=>setConfirm(v.id)}>Withdraw link</button>):null}</div>)}
 {error?<p className="text-red-700">{error}</p>:null}</details>
}
