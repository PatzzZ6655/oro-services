"use client";
import { useEffect,useState,useRef } from "react";
import { useRouter } from "next/navigation";
import { JobsButton,Alert,Spinner } from "@/components/jobs/ui";
import { postJobs } from "@/components/jobs/api";
import { PlumbingReportBuilder,type ReportPhotoChoice } from "@/components/jobs/plumbing-report-builder";
import { melbourneDate } from "@/lib/platform/invoices/editor/draft";
import type { Business } from "@/lib/jobs-app/types";
import { chooseFieldReportDraft } from "@/lib/platform/reports/plumbing/field-draft-choice";
import type { PlumbingReportDraft,ReportPurpose } from "@/lib/platform/reports/plumbing/types";
import type { FieldDraftSummary,SavedFieldDraft } from "@/lib/platform/reports/plumbing/field-draft-store";

type Loaded={draft:PlumbingReportDraft;revision:number;updatedAt:string;photos:ReportPhotoChoice[];photoGalleryAvailable:boolean};
const endpoint="/jobs/api/reports/plumbing/field-draft";
export function FieldReportDraftScreen({business,jobId}:{business:Business;jobId:string}){
 const router=useRouter(),back=`/jobs/job/${encodeURIComponent(jobId)}?business=${business}`;
 const [dates,setDates]=useState<FieldDraftSummary[]|null>(null),[address,setAddress]=useState(""),[selected,setSelected]=useState(()=>melbourneDate(new Date())),[loaded,setLoaded]=useState<Loaded|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const lock=useRef(false),revision=useRef(0);
 useEffect(()=>{let ignore=false;postJobs<{dates:FieldDraftSummary[];address:string}>(endpoint,{action:"list",business,jobId}).then(data=>{if(ignore)return;setDates(data.dates);setAddress(data.address);if(data.dates.length===1)setSelected(data.dates[0].attendanceDate)}).catch(reason=>{if(!ignore)setError(reason instanceof Error?reason.message:"Report drafts could not be loaded.")});return ()=>{ignore=true}},[business,jobId]);
 async function open(date:string,purpose?:ReportPurpose){if(lock.current)return;lock.current=true;setBusy(true);setError("");try{const result=await postJobs<Loaded>(endpoint,{action:"load",business,jobId,attendanceDate:date});const draft=chooseFieldReportDraft(result.draft,result.revision,purpose);revision.current=result.revision;setLoaded({...result,draft});setSelected(date);}catch(reason){setError(reason instanceof Error?reason.message:"Draft could not be opened.")}finally{lock.current=false;setBusy(false)}}
 async function refreshPhotos(){const result=await postJobs<{photos:ReportPhotoChoice[];photoGalleryAvailable:boolean}>(endpoint,{action:"photos",business,jobId});if(!result.photoGalleryAvailable)throw Error("Photo gallery is unavailable.");setLoaded(current=>current?{...current,photos:result.photos,photoGalleryAvailable:true}:current);}
 async function previewSavedPdf(){
  const expectedRevision=revision.current;
  if(expectedRevision<1)throw Error("Save this attendance first.");
  const response=await fetch(endpoint,{method:"POST",headers:{"content-type":"application/json",accept:"application/pdf"},body:JSON.stringify({action:"pdf-preview",business,jobId,attendanceDate:selected,expectedRevision}),cache:"no-store"});
  if(!response.ok){const data=await response.json().catch(()=>null) as {message?:string}|null;throw Error(data?.message??"The saved report could not be previewed.");}
  if(response.headers.get("content-type")?.split(";")[0]!=="application/pdf"||response.headers.get("x-oro-report-preview")!=="true"||response.headers.get("x-oro-report-revision")!==String(expectedRevision))throw Error("The preview revision could not be verified.");
  const filename=/filename="([^"]+)"/.exec(response.headers.get("content-disposition")??"")?.[1];
  if(!filename||!filename.includes("_RPT_DRAFT_R")||!filename.endsWith(".pdf"))throw Error("The draft PDF filename could not be verified.");
  const bytes=await response.arrayBuffer();
  if(!bytes.byteLength)throw Error("The saved report PDF was empty.");
  return {filename,bytes};
 }
 async function save(draft:PlumbingReportDraft){const saved=await postJobs<SavedFieldDraft>(endpoint,{action:"save",business,jobId,attendanceDate:selected,expectedRevision:revision.current,draft});if(!saved.revision)throw Error("Save receipt missing. Reload to verify before retrying.");revision.current=saved.revision;setLoaded(current=>current?{...current,revision:saved.revision,updatedAt:saved.updatedAt}:current);}
 return <main className="mx-auto max-w-4xl px-4 py-4">
 {loaded?<><p className="mb-2 text-xs text-slate-600">{loaded.updatedAt?`Saved ${new Date(loaded.updatedAt).toLocaleString("en-AU",{timeZone:"Australia/Melbourne"})} · revision ${loaded.revision}`:"New attendance draft"}</p><PlumbingReportBuilder key={`${business}/${jobId}/${selected}`} embedded={{mode:"field",photoCaptureHref:`/jobs/photos?job=${encodeURIComponent(jobId)}&business=${business}`,onRefreshPhotos:refreshPhotos,savedDraftHref:`/jobs/reports/plumbing?business=${business}&jobId=${encodeURIComponent(jobId)}`,initial:loaded.draft,photos:loaded.photos,photoGalleryAvailable:loaded.photoGalleryAvailable,onSaveDraft:save,canPreviewSaved:loaded.revision>0,onPreviewSavedPdf:previewSavedPdf,onCancel:()=>router.push(back)}}/></>:<>
 <a className="text-sm font-semibold underline" href={back}>Back to work order</a>
 <h1 className="mt-3 text-xl font-semibold">Site report & checklist</h1><p className="mt-1 text-sm text-slate-600">{address}</p>
 {error?<div className="mt-3"><Alert>{error}</Alert></div>:null}
 {!dates&&!error?<Spinner label="Loading attendance drafts"/>:null}
 {dates?<section className="mt-4 space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
  {dates.length>0?<><h2 className="font-semibold">Continue a saved attendance</h2>{dates.map(row=><button type="button" className="flex min-h-11 w-full items-center justify-between rounded-xl border border-slate-200 p-3 text-left text-sm" disabled={busy} key={row.attendanceDate} onClick={()=>void open(row.attendanceDate)}><span>{row.attendanceDate}</span><span className="text-xs text-slate-500">Revision {row.revision} · Open ›</span></button>)}</>:null}
  <label className="block text-sm font-semibold">Attendance date<input className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3" type="date" value={selected} onChange={e=>setSelected(e.target.value)}/></label>
  {dates.some(row=>row.attendanceDate===selected)?<JobsButton type="button" disabled={busy||!selected} onClick={()=>void open(selected)}>{busy?"Opening…":"Continue selected attendance"}</JobsButton>:<div className="space-y-2">
   <h2 className="text-sm font-semibold">Does this attendance need a report?</h2>
   <p className="text-xs text-slate-600">Choose the format for the actual work, not the trade. Ordinary small jobs can finish without a report.</p>
   <JobsButton type="button" variant="outline" disabled={busy||!selected} onClick={()=>void open(selected,"service")}>Service Report</JobsButton>
   <p className="text-xs text-slate-600">Completed repairs, work performed and result.</p>
   <JobsButton type="button" variant="outline" disabled={busy||!selected} onClick={()=>void open(selected,"assessment")}>Assessment Report</JobsButton>
   <p className="text-xs text-slate-600">Observed condition, measurements, findings and recommended next steps.</p>
  </div>}
  <JobsButton type="button" variant="text" disabled={busy} onClick={()=>router.push(back)}>No Report for now</JobsButton>
  <p className="text-xs text-slate-600">You can add a report later using the original attendance date. Skipping does not save, delete or change any report.</p>
  <p className="text-xs text-slate-600">A saved draft is tied to this work order and date. A different attendance never overwrites a previous one.</p>
 </section>:null}
 </>}
 </main>;
}
