"use client";
import {useState,useRef} from "react";
import type {Business} from "@/lib/jobs-app/types";
import type {ReportDocumentDraft} from "@/lib/platform/reports/plumbing/document-draft";
import {postJobs} from "./api";
import {JobsButton} from "./ui";

type Options={revision:number;issues:{id:string;label:string}[];hasRecommendations:boolean;hasWork:boolean};
/** An explicit read-only import into the existing editor. No price, billable
 * quantity, acceptance or payment inferred from observed conditions. */
export function ReportDocumentImport({business,jobId,kind,onUse}:{business:Business;jobId:string;kind:"invoice"|"quote";onUse:(value:ReportDocumentDraft)=>void}){
 const [dates,setDates]=useState<{attendanceDate:string;revision:number}[]|null>(null),[date,setDate]=useState(""),[options,setOptions]=useState<Options|null>(null),[selected,setSelected]=useState<string[]>([]),[recommend,setRecommend]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const generation=useRef(0);
 if(process.env.NEXT_PUBLIC_ORO_REPORT_DOCUMENT_IMPORT!=="1")return null;
 const endpoint="/jobs/api/reports/plumbing/field-draft";
 async function list(){const gen=++generation.current;setBusy(true);setMessage("");try{const r=await postJobs<{dates:{attendanceDate:string;revision:number}[]}>(endpoint,{action:"list",business,jobId});if(gen===generation.current){setDates(r.dates);setDate("");setOptions(null);setMessage(r.dates.length?"Choose an attendance report.":"No saved attendance report.");}}catch{if(gen===generation.current)setMessage("Saved reports are not available yet.");}finally{if(gen===generation.current)setBusy(false);}}
 async function choose(next:string){const gen=++generation.current;setDate(next);setOptions(null);setSelected([]);setRecommend(false);setMessage("");if(!next)return;setBusy(true);try{const r=await postJobs<Options>(endpoint,{action:"document-options",business,jobId,attendanceDate:next});if(gen===generation.current)setOptions(r);}catch{if(gen===generation.current)setMessage("The selected report could not be read.");}finally{if(gen===generation.current)setBusy(false);}}
 async function use(){if(!options)return;const gen=++generation.current;setBusy(true);setMessage("");try{const result=await postJobs<{document:ReportDocumentDraft}>(endpoint,{action:"document-draft",business,jobId,attendanceDate:date,expectedRevision:options.revision,kind,selectedIssueIds:selected,includeRecommendations:recommend});if(gen===generation.current){onUse(result.document);setMessage(`Imported ${date}, revision ${options.revision}. Review and edit the wording; price separately.`);}}catch{if(gen===generation.current)setMessage("This report changed or lacks verified work/issues. Reload it first.");}finally{if(gen===generation.current)setBusy(false);}}
 return <section className="space-y-2 rounded-lg border p-3"><JobsButton type="button" variant="outline" disabled={busy} onClick={()=>void list()}>Use saved report wording</JobsButton>
 {dates?.length?<label className="block text-sm">Attendance <select className="rounded border p-2" value={date} disabled={busy} onChange={event=>void choose(event.target.value)}><option value="">Choose date</option>{dates.map(x=><option key={x.attendanceDate} value={x.attendanceDate}>{x.attendanceDate}</option>)}</select></label>:null}
 {options?<><p className="text-sm">{kind==="invoice"?"Performed work only. No proposed repairs are charged.":"Choose only the outstanding issues to quote."}</p>{kind==="quote"?options.issues.map(issue=><label key={issue.id} className="block text-sm"><input type="checkbox" checked={selected.includes(issue.id)} onChange={e=>setSelected(old=>e.target.checked?[...old,issue.id]:old.filter(i=>i!==issue.id))}/> {issue.label}</label>):null}
 {options.hasRecommendations?<label className="block text-sm"><input type="checkbox" checked={recommend} onChange={e=>setRecommend(e.target.checked)}/> Include recommendations</label>:null}
 <JobsButton type="button" disabled={busy||(kind==="invoice"?!options.hasWork:!selected.length&&!recommend)} onClick={()=>void use()}>Replace editor wording with selected report</JobsButton></>:null}{message?<p role="status" className="text-sm">{message}</p>:null}</section>;
}
