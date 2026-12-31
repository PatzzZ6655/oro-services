"use client";

import { photoLevels,areaGroups } from "@/lib/jobs-app/photo-book";
import { JobsButton } from "@/components/jobs/ui";
import { MAX_REPORT_LOCATIONS, blankReportLocation, locationLabel } from "@/lib/platform/reports/plumbing/locations";
import { measurementFields, normalizeReportMeasurement } from "@/lib/platform/reports/plumbing/measurements";
import { plumbingReportModule } from "@/lib/platform/reports/plumbing/modules";
import { reportCheckResults, reportPriorities, type PlumbingReportPhotoSlot, type ReportLocationDetail, type ReportCheckResult, type ReportPriority, type ReportMeasurementKind, type PlumbingReportModuleId } from "@/lib/platform/reports/plumbing/types";

const field="w-full min-w-0 min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-950 outline-none focus:border-slate-600 focus:ring-2 focus:ring-slate-200";
const labelClass="flex min-w-0 flex-col gap-1.5 text-sm font-medium text-slate-800";
const results:Record<ReportCheckResult,string>={observed:"Recorded / observed",satisfactory:"Satisfactory",issue_noted:"Issue noted",rectified:"Rectified",not_tested:"Not tested",not_accessed:"Not accessed",not_applicable:"Not applicable"};
const kinds:Record<ReportMeasurementKind,string>={none:"No measurement",fence:"Fence dimensions (m)",crack:"Crack dimensions (mm)",opening:"Hole / opening dimensions (mm)",other:"Other dimensions (mm)"};
type Scope=PlumbingReportModuleId|"general";
type PhotoChoice={fileId:string;label:string;level?:string;area?:string};

export function ReportLocationEditor({details,scopes,photos,choices,problems,onChange,onAttach,onRemove}:{details:ReportLocationDetail[];scopes:Scope[];photos:PlumbingReportPhotoSlot[];choices:PhotoChoice[];problems:string[];onChange:(next:ReportLocationDetail[])=>void;onAttach:(recordId:string,fileId:string)=>void;onRemove:(recordId:string)=>void}){
 function patch(index:number,partial:Partial<ReportLocationDetail>){onChange(details.map((row,i)=>i===index?{...row,...partial}:row))}
 return <section id="report-locations" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
  <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold text-slate-950">03 · Locations & measurements</h2><span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">{details.length} records</span></div>
  <p className="mt-1 text-sm text-slate-600">One card for each affected location or defect. Enter measurements only if safely obtained. Link the relevant work-order photos. If none are available, record why.</p>
  {details.map((record,index)=>{
   const linked=photos.filter(photo=>photo.locationRecordId===record.id&&photo.fileId);
   const areas=[...new Set([...areaGroups(record.level).flatMap(group=>group.areas),...choices.filter(choice=>!record.level||choice.level?.toLowerCase()===record.level.toLowerCase()).flatMap(choice=>choice.area?[choice.area]:[])])];
   const available=choices.filter(choice=>!photos.some(photo=>photo.fileId===choice.fileId&&photo.locationRecordId&&photo.locationRecordId!==record.id)&&!linked.some(photo=>photo.fileId===choice.fileId));
   return <article className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:p-4" key={record.id}>
    <div className="flex items-center justify-between gap-2"><h3 className="min-w-0 break-words text-sm font-semibold text-slate-950">Record {index+1} · {locationLabel(record)}</h3><button type="button" className="min-h-11 shrink-0 text-xs text-slate-600 underline underline-offset-4" onClick={()=>onRemove(record.id)}>Remove</button></div>
    <div className="grid gap-3 sm:grid-cols-2">
     <label className={labelClass}>Scope<select className={field} value={record.moduleId} onChange={e=>patch(index,{moduleId:e.target.value as ReportLocationDetail["moduleId"]})}><option value="">Select scope</option>{record.moduleId&&!scopes.includes(record.moduleId as Scope)?<option value={record.moduleId}>(Scope no longer selected)</option>:null}{scopes.map(id=><option key={id} value={id}>{id==="general"?"General maintenance":plumbingReportModule(id).title}</option>)}</select></label>
     <label className={labelClass}>Level (if known)<input className={field} list="report-location-levels" placeholder="Ground floor, First floor, External" value={record.level} onChange={e=>patch(index,{level:e.target.value})}/></label>
     <label className={labelClass}>Room / area<input className={field} list={`report-location-areas-${record.id}`} placeholder="Master bedroom, rear boundary" value={record.area} onChange={e=>patch(index,{area:e.target.value})}/></label><datalist id={`report-location-areas-${record.id}`}>{areas.map(area=><option key={area} value={area}/>)}</datalist>
     <label className={labelClass}>Element / item<input className={field} placeholder="Beam, wall, fence panel, vanity" value={record.element} onChange={e=>patch(index,{element:e.target.value})}/></label>
     <label className={labelClass}>Recorded result<select className={field} value={record.result??""} onChange={e=>patch(index,{result:e.target.value as ReportCheckResult||undefined,priority:undefined})}><option value="">Select result</option>{reportCheckResults.map(result=><option key={result} value={result}>{results[result]}</option>)}</select></label>
     {record.result==="issue_noted"?<label className={labelClass}>Priority (optional)<select className={field} value={record.priority??""} onChange={e=>patch(index,{priority:e.target.value as ReportPriority||undefined})}><option value="">Not assessed</option>{reportPriorities.map(priority=><option key={priority} value={priority}>{priority[0].toUpperCase()+priority.slice(1)}</option>)}</select></label>:null}
    </div>
    <label className={`${labelClass} mt-3`}>Actual observation / limitation<textarea className={`${field} py-2`} rows={3} placeholder="Describe the condition, visible extent and any access limitations." value={record.observation} onChange={e=>patch(index,{observation:e.target.value})}/></label>
    <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3"><label className={labelClass}>Measurement type<select className={field} value={record.measurementKind} onChange={e=>patch(index,{measurementKind:e.target.value as ReportMeasurementKind,measurements:{}})}>{Object.entries(kinds).map(([id,title])=><option key={id} value={id}>{title}</option>)}</select></label>
     {measurementFields[record.measurementKind].length?<div className="mt-3 grid grid-cols-2 gap-2">{measurementFields[record.measurementKind].map(item=>{const raw=record.measurements[item.key]??"",invalid=normalizeReportMeasurement(raw)===null;return <label className={labelClass} key={item.key}>{item.label}<span className="flex items-center gap-2"><input className={field} inputMode="decimal" aria-invalid={invalid} placeholder="Optional" value={raw} onChange={e=>patch(index,{measurements:{...record.measurements,[item.key]:e.target.value}})}/><span className="text-xs text-slate-600">{item.unit}</span></span>{invalid?<span className="text-xs text-red-700">Enter a positive number.</span>:null}</label>})}</div>:null}
     <p className="mt-2 text-xs text-slate-600">Approximate dimensions only; leave blank if not measured. Use a separate record for another defect.</p>
    </div>
    <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3">
     <p className="text-sm font-semibold text-slate-900">Evidence photos · {linked.length} linked</p>
     {linked.map(photo=><div key={photo.id} className="mt-2 flex items-center gap-2"><img className="size-14 rounded-lg object-cover" alt="Linked job photo" src={`/jobs/api/photos/file?id=${encodeURIComponent(photo.fileId!)}`}/><span className="min-w-0 break-words text-xs text-slate-700">{choices.find(choice=>choice.fileId===photo.fileId)?.label||photo.caption||"Selected work-order photo"}</span></div>)}
     {available.length>0&&photos.filter(photo=>photo.fileId).length<8?<label className={`${labelClass} mt-2`}>Link an existing job photo<select className={field} value="" onChange={e=>{if(e.target.value)onAttach(record.id,e.target.value)}}><option value="">Choose photo</option>{available.map(choice=><option key={choice.fileId} value={choice.fileId}>{choice.label}</option>)}</select></label>:null}
     {!linked.length?<label className={`${labelClass} mt-2`}>If no photo, record why<input className={field} placeholder="Not captured, unsafe access, not available…" value={record.noPhotoReason} onChange={e=>patch(index,{noPhotoReason:e.target.value})}/></label>:<p className="mt-2 text-xs text-slate-600">Manage captions and remove or reassign selected photos below.</p>}
    </div>
   </article>
  })}
  <datalist id="report-location-levels">{photoLevels.map(level=><option key={level} value={level}/>)}</datalist>
  <div className="mt-3"><JobsButton variant="outline" type="button" disabled={!scopes.length||details.length>=MAX_REPORT_LOCATIONS} onClick={()=>onChange([...details,blankReportLocation(crypto.randomUUID(),scopes.length===1?scopes[0]:"")])}>+ Add location / defect</JobsButton></div>
  {!scopes.length?<p className="mt-2 text-xs text-slate-600">Choose an inspection scope first.</p>:null}
  {problems.length?<ul className="mt-3 space-y-1 rounded-xl bg-amber-50 p-3 text-xs text-amber-950" role="status">{problems.map((problem,i)=><li key={i}>{problem}</li>)}</ul>:null}
 </section>;
}
