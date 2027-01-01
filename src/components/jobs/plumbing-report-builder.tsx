"use client";

import { useMemo, useRef, useState } from "react";
import { ReportLocationEditor } from "@/components/jobs/report-location-editor";
import { locationScopes,locationLabel,locationMeasurements,reportLocationProblems } from "@/lib/platform/reports/plumbing/locations";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { DictateButton } from "@/components/jobs/dictate-button";
import { DeskNav } from "@/components/jobs/desk-nav";
import { Alert, JobsButton } from "@/components/jobs/ui";
import { appendDictation } from "@/lib/jobs-app/dictation";
import { businessLabel, type Business } from "@/lib/jobs-app/types";
import { blankPlumbingReportEditorDraft, parsePlumbingReportDraft } from "@/lib/platform/reports/plumbing/draft";
import { plumbingReportEntity } from "@/lib/platform/reports/plumbing/entities";
import { formatFindingBlock } from "@/lib/platform/reports/plumbing/format";
import { plumbingReportModules, reportModuleAppliesToTrade } from "@/lib/platform/reports/plumbing/modules";
import { checklistGuide, isChecklistField, reportChecklist, CLOSEOUT_MODULE } from "@/lib/platform/reports/plumbing/checklist";
import { buildPrintablePlumbingReport } from "@/lib/platform/reports/plumbing/printable";
import { HANDYMAN_NO_FORMAL_REPORT_NOTICE, resolveReportMode } from "@/lib/platform/reports/plumbing/policy";
import type {
  PlumbingReportDraft,
  PlumbingReportModuleId,
  PlumbingReportPhotoSlot,
  PlumbingReportTrade,
  ReportCheckResult,
  ReportOutcome,
  ReportPurpose,
  ReportPriority,
} from "@/lib/platform/reports/plumbing/types";
import { SPECIALIST_LEAK_RANGE_LABEL, reportCheckResults, reportPriorities } from "@/lib/platform/reports/plumbing/types";

type DualPdfAttachmentView = {
  role: string;
  filename: string;
  byteSize: number;
  sha256: string;
};

type DualPdfBundleView = {
  ok: boolean;
  attachmentCount: number;
  attachments: DualPdfAttachmentView[];
  plumbingReportOmittedReason: string;
  totalByteSize: number;
  scheduledSendAt: string;
  undoWindowMs: number;
  message: string;
};

function downloadPdf(filename: string, bytes: ArrayBuffer) {
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  return `${(size / 1024).toFixed(1)} KB`;
}

const field = "w-full min-w-0 min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-950 outline-none transition focus:border-slate-600 focus:ring-2 focus:ring-slate-200 read-only:bg-slate-50 disabled:bg-slate-50 disabled:text-slate-600";
const checkLabels: Record<ReportCheckResult,string> = {observed:"Recorded / observed",satisfactory:"Satisfactory",issue_noted:"Issue noted",rectified:"Rectified",not_tested:"Not tested",not_accessed:"Not accessed",not_applicable:"Not applicable"};
const outcomeLabels: Record<ReportOutcome,string> = {rectified:"Rectified at attendance",further_action:"Further action required",inconclusive:"Investigation inconclusive",not_assessed:"Not recorded"};
const labelClass = "flex min-w-0 flex-col gap-1.5 text-sm font-medium text-slate-800";
const sectionClass = "rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5";

function emptyPhoto(index: number): PlumbingReportPhotoSlot {
  return { id: `photo-${index}`, caption: "", evidenceNote: "", moduleId: "" };
}

export type ReportPhotoChoice={fileId:string;label:string;level?:string;area?:string};
type EmbeddedReportOptions={initial:PlumbingReportDraft;photos:ReportPhotoChoice[];photoGalleryAvailable:boolean;lockAttendanceDate?:boolean;onCancel:()=>void}&({mode?:"invoice";onUse:(draft:PlumbingReportDraft)=>void}|{mode:"field";savedDraftHref:string;photoCaptureHref:string;onRefreshPhotos:()=>Promise<void>;onSaveDraft:(draft:PlumbingReportDraft)=>Promise<void>;canPreviewSaved?:boolean;onPreviewSavedPdf?:()=>Promise<{filename:string;bytes:ArrayBuffer}>});
export function PlumbingReportBuilder({embedded}:{embedded?:EmbeddedReportOptions}={}) {
  const [draft, setDraft] = useState<PlumbingReportDraft>(() => {
    const initial=embedded?.initial??blankPlumbingReportEditorDraft();
    return initial.reportMode==="formal"&&!initial.selectedModules.includes(CLOSEOUT_MODULE)?{...initial,selectedModules:[...initial.selectedModules,CLOSEOUT_MODULE]}:initial;
  });
  const [photos, setPhotos] = useState<PlumbingReportPhotoSlot[]>(() => embedded ? embedded.initial.photos : []);
  const [instruction, setInstruction] = useState("");
  const [tab, setTab] = useState<"edit" | "preview">("edit");
  const [busy, setBusy] = useState("");
  const savedFieldDraft=useRef(JSON.stringify({...draft,photos}));
  const fieldMode=embedded?.mode==="field";
  const actionLock = useRef(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [bundle, setBundle] = useState<DualPdfBundleView | null>(null);
  const entity = plumbingReportEntity(draft.billingEntity);
  const accent = draft.billingEntity === "emoro" ? "border-brand-orange" : "border-brand-blue";
  const accentText = draft.billingEntity === "emoro" ? "text-brand-orange" : "text-brand-blue";
  const reportMode = resolveReportMode(draft.trade, draft.explicitFormalOverride);
  const formal = reportMode === "formal";
  // Keep the editor's raw text intact (including spaces/newlines while typing).
  // The shared parser normalizes only the derived preview and explicit requests.
  const normalizedDraft = useMemo(() => parsePlumbingReportDraft({ ...draft, photos }), [draft, photos]);
  const report = useMemo(() => buildPrintablePlumbingReport(normalizedDraft), [normalizedDraft]);

  function patch(partial: Partial<PlumbingReportDraft>) {
    setDraft((current) => ({ ...current, ...partial }));
    setNote("");
    setBundle(null);
  }

  function beginAction(action: string): boolean {
    if (actionLock.current) return false;
    actionLock.current = true;
    setBusy(action);
    setError("");
    return true;
  }

  function endAction() {
    actionLock.current = false;
    setBusy("");
  }

  function toggleModule(moduleId: PlumbingReportModuleId) {
    if(moduleId===CLOSEOUT_MODULE)return;
    const selected = draft.selectedModules.includes(moduleId)
      ? draft.selectedModules.filter((id) => id !== moduleId)
      : [...draft.selectedModules, moduleId];
    patch({ selectedModules: selected, generalScopeConfirmed:false });
  }

  function patchSection(moduleId: PlumbingReportModuleId, key: string, value: string) {
    patch({
      sections: {
        ...draft.sections,
        [moduleId]: {
          ...(draft.sections[moduleId] ?? {}),
          [key]: value,
        },
      },
    });
  }

  function patchPhoto(index: number, partial: Partial<PlumbingReportPhotoSlot>) {
    setPhotos((current) => current.map((photo, photoIndex) => (photoIndex === index ? { ...photo, ...partial } : photo)));
    setNote("");
    setBundle(null);
  }

  async function polish() {
    const text = instruction.trim();
    if (!text) return;
    if (!beginAction("polish")) return;
    try {
      const data = await postJobs<{
        findingsSummary: string;
        workCompleted: string;
        recommendations: string;
      }>("/jobs/api/reports/plumbing/polish", {
        instruction: text,
        findingsSummary: normalizedDraft.findingsSummary,
        workCompleted: normalizedDraft.workCompleted,
        recommendations: normalizedDraft.recommendations,
        draft: normalizedDraft,
      });
      setDraft((current) => ({ ...current, findingsSummary: data.findingsSummary, workCompleted: data.workCompleted, recommendations: data.recommendations }));
      setBundle(null);
      setInstruction("");
      setNote("Narrative polished. Locked report fields were left unchanged.");
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The narrative could not be polished.");
    } finally {
      endAction();
    }
  }

  async function downloadReportPdf() {
    if (!beginAction("pdf")) return;
    try {
      const response = await fetch("/jobs/api/reports/plumbing/pdf", {
        method: "POST",
        headers: { accept: "application/pdf", "content-type": "application/json" },
        body: JSON.stringify({ draft: normalizedDraft }),
        cache: "no-store",
      });
      if (response.status === 401) throw new JobsClientError(401, "unauthorized", "Sign in again.");
      if (!response.ok) {
        const data = await response.json().catch(() => null) as { message?: string } | null;
        throw new JobsClientError(response.status, "pdf", data?.message ?? "The report PDF could not be generated.");
      }
      const filename = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1]
        ?? `${normalizedDraft.reportNumber}_Plumbing_Report.pdf`;
      downloadPdf(filename, await response.arrayBuffer());
      setNote("Plumbing Report PDF downloaded. Tax Invoice layouts were not changed.");
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The report PDF could not be generated.");
    } finally {
      endAction();
    }
  }

  async function saveField(){
    if(embedded?.mode!=="field"||!beginAction("field-save"))return;
    try{
      await embedded.onSaveDraft({...draft,photos});
      savedFieldDraft.current=JSON.stringify({...draft,photos});
      setNote("Attendance draft saved to this work order.");
    }catch(reason){setError(reason instanceof Error?reason.message:"The draft could not be saved. Your edits remain open.");}
    finally{endAction()}
  }
  async function downloadSavedFieldPreview(){
    if(embedded?.mode!=="field"||!embedded.canPreviewSaved||!embedded.onPreviewSavedPdf||savedFieldDraft.current!==JSON.stringify({...draft,photos})||!beginAction("field-pdf-preview"))return;
    try{
      const result=await embedded.onPreviewSavedPdf();
      downloadPdf(result.filename,result.bytes);
      setNote("Saved report draft PDF downloaded. Nothing was issued or sent.");
    }catch(reason){setError(reason instanceof Error?reason.message:"The saved report could not be previewed.");}
    finally{endAction()}
  }
  function leaveEmbedded(){
    if(!embedded)return;
    if(fieldMode&&savedFieldDraft.current!==JSON.stringify({...draft,photos})&&!window.confirm("Leave without saving the changes to this field report?"))return;
    embedded.onCancel();
  }

  async function previewBundle() {
    if (!beginAction("bundle")) return;
    try {
      const data = await postJobs<DualPdfBundleView>("/jobs/api/reports/plumbing/bundle", {
        draft: normalizedDraft,
      });
      setBundle(data);
      setNote(data.message);
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The Dual-PDF bundle preview could not be staged.");
    } finally {
      endAction();
    }
  }

  const checklist=reportChecklist(normalizedDraft);
  const locationProblems=reportLocationProblems(normalizedDraft,draft.locationDetails,photos);
  const locations=draft.locationDetails??[];
  function attachLocationPhoto(recordId:string,fileId:string){
    const choice=embedded?.photos.find(photo=>photo.fileId===fileId);
    const location=locations.find(record=>record.id===recordId);
    if(!choice||!location)return;
    const different=(before:string,after?:string)=>Boolean(before&&after&&before.trim().toLowerCase()!==after.trim().toLowerCase());
    if(different(location.level,choice.level)||different(location.area,choice.area)){
      if(!window.confirm(`This photo is recorded as ${choice.label}. Link it to ${locationLabel(location)} anyway?`))return;
    }
    patch({locationDetails:locations.map(record=>record.id===recordId?{...record,level:record.level||choice.level||"",area:record.area||choice.area||""}:record)});
    setPhotos(current=>{
      if(current.some(photo=>photo.fileId===fileId))return current.map(photo=>photo.fileId===fileId?{...photo,locationRecordId:recordId}:photo);
      if(current.filter(photo=>photo.fileId).length>=8)return current;
      return [...current,{id:`photo-${fileId}`,fileId,locationRecordId:recordId,caption:"",evidenceNote:"",moduleId:""}];
    });
    setBundle(null);setNote("");
  }
  const firstMissing=checklist.missing[0];
  function goToMissing(){
    if(!checklist.scopeReviewed){document.getElementById("report-general-scope")?.focus();return;}
    if(firstMissing)document.getElementById(`report-${firstMissing.needsNote?"notes":"check"}-${firstMissing.moduleId}-${firstMissing.key}`)?.focus();
  }
  const issueCount = report.sections.reduce((n,section)=>n+section.fields.filter(item=>item.result==="issue_noted").length,0);
  const editor = (
    <div className="flex flex-col gap-5">
      <section className={`${sectionClass} border-t-4 ${accent}`}>
        <p className={`text-xs font-semibold uppercase tracking-widest ${accentText}`}>{entity.tradingName}</p>
        <h2 className="mt-2 text-lg font-semibold text-slate-950">01 · Report details</h2>
        <p className="mt-1 text-sm text-neutral-600">Confirm the job, attendance and report type. The billing entity remains independent of trade.</p>
        <div className="mt-3 grid gap-3 min-[1100px]:grid-cols-2">
          <label className={labelClass}>
            Billing entity
            <select
              className={field}
              value={draft.billingEntity}
              disabled={Boolean(embedded)}
              onChange={(event) => patch({ billingEntity: event.target.value as Business })}
            >
              <option value="emporo">Emporo Plumbing</option>
              <option value="emoro">Emoro Building</option>
            </select>
          </label>
          <label className={labelClass}>
            Trade
            <select
              className={field}
              value={draft.trade}
              onChange={(event) => {
                const trade = event.target.value as PlumbingReportTrade;
                patch({
                  trade,
                  explicitFormalOverride: false,
                  generalScopeConfirmed:false,
                  selectedModules: trade==="handyman"?[]:[CLOSEOUT_MODULE],
                });
              }}
            >
              <option value="plumbing">Plumbing</option>
              <option value="handyman">Handyman</option>
            </select>
          </label>
        </div>
        {draft.trade === "handyman" ? (
          <div className="mt-3 rounded-2xl border border-neutral-300 bg-neutral-50 p-3">
            <p className="text-sm font-semibold">No formal report by default</p>
            <p className="mt-1 text-sm text-neutral-700">{HANDYMAN_NO_FORMAL_REPORT_NOTICE}</p>
            <label className="mt-3 flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={draft.explicitFormalOverride}
                onChange={(event) => patch({
                  explicitFormalOverride: event.target.checked,
                  generalScopeConfirmed:false,
                  selectedModules: event.target.checked ? ["recommendations_compliance"] : [],
                })}
              />
              <span>Explicitly opt in to a formal report for this Handyman job</span>
            </label>
          </div>
        ) : (
          <p className="mt-3 text-sm text-neutral-600">Plumbing jobs default to a formal report.</p>
        )}
        <div className="mt-3 grid gap-3 min-[1100px]:grid-cols-2">
          <label className={labelClass}>
            Job id
            <input className={field} value={draft.jobId} readOnly={Boolean(embedded)} onChange={(event) => patch({ jobId: event.target.value })} />
          </label>
          <label className={labelClass}>
            Inspection date
            <input className={field} type="date" readOnly={fieldMode||Boolean(embedded?.lockAttendanceDate)} value={draft.inspectionDate} onChange={(event) => patch({ inspectionDate: event.target.value })} />
          </label>
          <label className={labelClass}>
            Property summary
            <input className={field} value={draft.propertySummary} readOnly={Boolean(embedded)} onChange={(event) => patch({ propertySummary: event.target.value })} />
          </label>
          <label className={labelClass}>
            Agency company
            <input
              className={field}
              placeholder="Barry Plant"
              value={draft.agencyCompanyName}
              readOnly={Boolean(embedded)}
              onChange={(event) => patch({ agencyCompanyName: event.target.value })}
            />
          </label>
        </div>
        {formal ? <div className="mt-5 space-y-4 border-t border-slate-200 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-slate-900" id="report-type-title">Report type</p>
            {draft.reportPurpose?<button type="button" className="min-h-11 text-xs font-medium text-slate-600 underline underline-offset-4" onClick={()=>patch({reportPurpose:undefined,reportLayout:undefined})}>Use suggested type</button>:<span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs text-slate-600">Suggested automatically</span>}
          </div>
          <div className="grid gap-2 sm:grid-cols-2" role="group" aria-labelledby="report-type-title">
            {([{id:"service",title:"Service Report",detail:"Work carried out and results",tag:"Concise"},{id:"assessment",title:"Assessment Report",detail:"Findings, tests and next steps",tag:"Detailed"}] as const).map(option=>{
              const selected=report.reportPurpose===option.id;
              return <button type="button" key={option.id} aria-pressed={selected} className={`min-h-24 rounded-xl border p-3 text-left transition focus-visible:ring-2 focus-visible:ring-slate-500 ${selected?"border-slate-900 bg-slate-50 ring-1 ring-slate-900":"border-slate-200 bg-white hover:bg-slate-50"}`} onClick={()=>patch({reportPurpose:option.id as ReportPurpose,reportLayout:undefined})}>
                <span className="flex items-center justify-between gap-2"><span className="text-xs font-semibold uppercase tracking-wide text-slate-500">{option.tag}</span><span aria-hidden="true" className={`flex size-5 items-center justify-center rounded-full border text-xs font-bold ${selected?"border-slate-900 bg-slate-900 text-white":"border-slate-300"}`}>{selected?"✓":""}</span></span>
                <span className="mt-2 block font-semibold leading-tight text-slate-950">{option.title}</span>
                <span className="mt-1 block text-xs leading-relaxed text-slate-600">{option.detail}</span>
              </button>;
            })}
          </div>
          <label className={labelClass}>Recorded outcome
            <select className={field} value={draft.outcome ?? "not_assessed"} onChange={event=>patch({outcome:event.target.value as ReportOutcome})}>
              {Object.entries(outcomeLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}
            </select>
          </label>
        </div> : null}
        <p className="mt-3 text-sm text-neutral-600">Draft number {normalizedDraft.reportNumber} · ABN {entity.abn} · locked on the server</p>
        {formal&&report.reportPurpose==="service"?<label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={report.reportLayout==="detailed"} onChange={event=>patch({reportLayout:event.target.checked?"detailed":"compact"})}/>Include branded cover</label>:null}
      </section>

      {formal ? (
        <section className={sectionClass}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h2 className="text-lg font-semibold text-slate-950">02 · Checks & observations</h2>
            <div className="flex gap-1.5 text-xs font-medium"><span className="rounded-full bg-slate-100 px-2.5 py-1 text-slate-700">{checklist.reviewed}/{checklist.total} reviewed</span>{issueCount>0?<span className="rounded-full bg-amber-100 px-2.5 py-1 text-amber-900">{issueCount} issues</span>:null}</div>
          </div>
          <p className="mt-1 text-sm text-neutral-600">Choose the areas relevant to this work order. Follow the prompts and record the actual result. Never perform a test outside your licence, scope or safe access. This is not a compliance certificate.</p>
          {!checklist.hasTechnicalScope?<label className="mt-3 flex items-start gap-2 rounded-xl border border-slate-200 bg-white p-3 text-sm font-medium text-slate-800">
            <input id="report-general-scope" type="checkbox" className="mt-0.5 size-5 shrink-0 accent-slate-900" checked={Boolean(draft.generalScopeConfirmed)} onChange={e=>patch({generalScopeConfirmed:e.target.checked})}/>
            <span>None of the listed technical areas apply<span className="mt-1 block text-xs font-normal text-slate-600">General service or other assessment; describe the actual work below. Otherwise select the applicable area.</span></span>
          </label>:null}
          <div className="mt-3 rounded-xl bg-slate-50 p-3" role="status">
            <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-700">
              <span>{checklist.ready?"All selected checks reviewed":!checklist.scopeReviewed?"Choose an area or confirm general scope":`${checklist.missing.length} checks to review`}</span>
              <span>{checklist.limited>0?`${checklist.limited} limited / not applicable`:""}</span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200" aria-hidden="true"><div className="h-full rounded-full bg-slate-800 transition-all" style={{width:`${checklist.total?100*checklist.reviewed/checklist.total:0}%`}}/></div>
            {!checklist.scopeReviewed||firstMissing?<button type="button" className="mt-2 min-h-11 text-left text-sm font-semibold text-slate-800 underline underline-offset-4" onClick={goToMissing}>{!checklist.scopeReviewed?"Review report scope":`Next unreviewed: ${firstMissing?.label}${firstMissing?.needsNote?" · add note":""}`}</button>:null}
            <p className="text-xs text-slate-600">Reviewed does not mean passed. If unsafe, inaccessible or outside scope, record the limitation rather than assuming a result.</p>
          </div>
          <div className="mt-4 flex flex-col gap-3">
            {plumbingReportModules.filter(module=>reportModuleAppliesToTrade(module.id,draft.trade)).map((module) => {
              const on = draft.selectedModules.includes(module.id);
              const moduleChecks=module.fields.filter(item=>isChecklistField(module.id,item.key));
              const moduleReviewed=moduleChecks.length-checklist.missing.filter(item=>item.moduleId===module.id).length;
              return (
                <div key={module.id} className={`overflow-hidden rounded-xl border transition ${on ? "border-slate-400 bg-slate-50/70" : "border-slate-200 bg-white"}`}>
                  <label className="flex cursor-pointer items-start gap-3 p-3 sm:p-4">
                    <input
                      type="checkbox"
                      className="mt-1 size-5 shrink-0 accent-slate-900"
                      checked={on}
                      disabled={module.id===CLOSEOUT_MODULE}
                      onChange={() => toggleModule(module.id)}
                    />
                    <span>
                      <span className="block text-sm font-semibold text-slate-950">{module.title} {module.id===CLOSEOUT_MODULE?<span className="text-xs font-normal text-slate-500">· Required</span>:on&&moduleChecks.length?<span className="text-xs font-normal text-slate-500">· {moduleReviewed}/{moduleChecks.length}</span>:null}</span>
                      <span className="mt-1 block text-xs leading-relaxed text-slate-600">{module.summary}</span>
                    </span>
                  </label>
                  {on ? (
                    <div className="divide-y divide-slate-200 border-t border-slate-200 bg-white px-3 sm:px-4">
                      {module.fields.map((item) => (
                        <div key={item.key} className="space-y-2 py-3">
                          <p className="text-sm font-medium text-slate-900">{item.label}</p>
                          {checklistGuide(module.id,item.key)?<p className="text-xs leading-relaxed text-slate-600">{checklistGuide(module.id,item.key)}</p>:null}
                          {isChecklistField(module.id,item.key) ? <select
                            id={`report-check-${module.id}-${item.key}`}
                            aria-label={`${item.label} result`} className={`${field} ${draft.checkResults?.[module.id]?.[item.key]==="issue_noted"?"!border-amber-400 !bg-amber-50":draft.checkResults?.[module.id]?.[item.key]==="rectified"||draft.checkResults?.[module.id]?.[item.key]==="satisfactory"?"!border-emerald-300 !bg-emerald-50":""}`}
                            value={draft.checkResults?.[module.id]?.[item.key] ?? ""}
                            onChange={event=>{
                              const results={...(draft.checkResults?.[module.id]??{})};
                              if(event.target.value) results[item.key]=event.target.value as ReportCheckResult; else delete results[item.key];
                              const priorities={...(draft.checkPriorities?.[module.id]??{})};
                              if(event.target.value!=="issue_noted")delete priorities[item.key];
                              patch({checkResults:{...draft.checkResults,[module.id]:results},checkPriorities:{...draft.checkPriorities,[module.id]:priorities}});
                            }}>
                            <option value="">Result not recorded</option>
                            {reportCheckResults.map(result=><option key={result} value={result}>{checkLabels[result]}</option>)}
                          </select> : null}
                          {draft.checkResults?.[module.id]?.[item.key]==="issue_noted"?<select aria-label={`${item.label} priority`} className={field} value={draft.checkPriorities?.[module.id]?.[item.key]??""} onChange={event=>{
                            const priorities={...(draft.checkPriorities?.[module.id]??{})};
                            if(event.target.value)priorities[item.key]=event.target.value as ReportPriority;else delete priorities[item.key];
                            patch({checkPriorities:{...draft.checkPriorities,[module.id]:priorities}})
                          }}>
                            <option value="">Priority not assessed</option>{reportPriorities.map(priority=><option key={priority} value={priority}>{priority[0].toUpperCase()+priority.slice(1)}</option>)}
                          </select>:null}
                          {item.multiline ? (
                            <textarea
                              className={`${field} py-2.5`}
                              id={`report-notes-${module.id}-${item.key}`}
                              aria-label={`${item.label} notes`}
                              placeholder={draft.checkResults?.[module.id]?.[item.key]==="issue_noted"||draft.checkResults?.[module.id]?.[item.key]==="observed"?"Describe observation (required)":"Observation or measured result (optional)"}
                              rows={2}
                              value={draft.sections[module.id]?.[item.key] ?? ""}
                              readOnly={module.id === "specialist_partner_referral" && item.key === "indicativeRange"}
                              onChange={(event) => patchSection(module.id, item.key, event.target.value)}
                            />
                          ) : (
                            <input
                              className={field}
                              id={`report-notes-${module.id}-${item.key}`}
                              aria-label={`${item.label} notes`}
                              placeholder={draft.checkResults?.[module.id]?.[item.key]==="issue_noted"||draft.checkResults?.[module.id]?.[item.key]==="observed"?"Describe observation (required)":"Observation or measured result (optional)"}
                              value={draft.sections[module.id]?.[item.key] ?? ""}
                              readOnly={module.id === "specialist_partner_referral" && item.key === "indicativeRange"}
                              onChange={(event) => patchSection(module.id, item.key, event.target.value)}
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {embedded?.mode==="field"?<div className="flex flex-wrap gap-3 rounded-xl border border-slate-200 p-3 text-sm"><a className="inline-flex min-h-11 items-center font-semibold underline" href={embedded.photoCaptureHref} target="_blank" rel="noopener noreferrer">Take / upload job photos</a><button type="button" disabled={Boolean(busy)} className="min-h-11 font-semibold underline" onClick={()=>{if(!beginAction("photo-refresh"))return;void embedded.onRefreshPhotos().then(()=>setNote("Job photos refreshed.")).catch(reason=>setError(reason instanceof Error?reason.message:"Photo gallery could not be refreshed.")).finally(endAction)}}>{busy==="photo-refresh"?"Refreshing…":"Refresh job photos"}</button></div>:null}
      {formal ? <ReportLocationEditor details={locations} scopes={locationScopes(normalizedDraft)} photos={photos} choices={embedded?.photos??[]} problems={locationProblems} onChange={locationDetails=>patch({locationDetails})} onAttach={attachLocationPhoto} onRemove={id=>{patch({locationDetails:locations.filter(record=>record.id!==id)});setPhotos(current=>current.map(photo=>photo.locationRecordId===id?{...photo,locationRecordId:undefined}:photo));}}/>:null}

      {formal ? (
        <section className={sectionClass}>
          <h2 className="text-lg font-semibold">04 · {embedded ? "Site photos" : "Photo notes"}</h2>
          {embedded ? <>
            <p className="mt-1 text-sm text-neutral-600">{embedded.photoGalleryAvailable ? "Select relevant photos from this work order and link them to the corresponding location. The cover does not require a site photo." : "Job photo gallery is unavailable. You can still prepare the report without photos."}</p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {embedded.photos.map(choice=>{
                const selected=photos.some(photo=>photo.fileId===choice.fileId);
                return <button type="button" key={choice.fileId} aria-pressed={selected} disabled={!selected&&photos.filter(photo=>photo.fileId).length>=8} className={`rounded-xl border p-2 text-left text-xs ${selected?"border-black bg-neutral-100":"border-neutral-200"}`} onClick={()=>{
                  setPhotos(current=>selected?current.filter(photo=>photo.fileId!==choice.fileId):[...current,{id:`photo-${choice.fileId}`,fileId:choice.fileId,caption:"",evidenceNote:"",moduleId:""}]);setBundle(null);
                }}><img loading="lazy" alt="" className="mb-1 aspect-video w-full rounded-md object-cover" src={`/jobs/api/photos/file?id=${encodeURIComponent(choice.fileId)}`}/>{selected?"✓ ":""}{choice.label}</button>
              })}
            </div>
          </> : <p className="mt-1 text-sm text-neutral-600">Optional. Add a photo-note slot only when needed; no image files are included in the standalone preview.</p>}
          <div className="mt-3 flex flex-col gap-3">
            {photos.map((photo, index) => (
              <div key={photo.id} className="rounded-2xl border border-neutral-300 p-3">
                <p className="text-sm font-semibold">Photo {index + 1}</p>
                {locations.length>0?<label className={`${labelClass} mt-2`}>Linked location<select className={field} value={photo.locationRecordId??""} onChange={event=>{const id=event.target.value;if(id&&photo.fileId)attachLocationPhoto(id,photo.fileId);else patchPhoto(index,{locationRecordId:id||undefined});}}><option value="">General evidence (unlinked)</option>{locations.map((record,i)=><option key={record.id} value={record.id}>{i+1}. {locationLabel(record)}</option>)}</select></label>:null}
                <label className={`${labelClass} mt-2`}>
                  Caption
                  <input className={field} value={photo.caption} onChange={(event) => patchPhoto(index, { caption: event.target.value })} />
                </label>
                <label className={`${labelClass} mt-2`}>
                  Evidence note
                  <textarea className={`${field} py-3`} rows={2} value={photo.evidenceNote} onChange={(event) => patchPhoto(index, { evidenceNote: event.target.value })} />
                </label>
              </div>
            ))}
          </div>
          {!embedded ? <div className="mt-3">
            <JobsButton type="button" variant="outline" onClick={() => { setPhotos((current) => [...current, emptyPhoto(current.length + 1)]); setBundle(null); setNote(""); }}>
              Add photo slot
            </JobsButton>
          </div> : null}
        </section>
      ) : null}

      <section className={sectionClass}>
        <h2 className="text-lg font-semibold text-slate-950">05 · Findings & next steps</h2>
        <p className="mt-1 text-sm text-slate-600">Keep it factual. Short notes are fine; the report formats them professionally.</p>
        <label className={`${labelClass} mt-3`}>
          Findings summary
          <textarea className={`${field} py-3`} rows={4} value={draft.findingsSummary} onChange={(event) => patch({ findingsSummary: event.target.value })} />
        </label>
        <label className={`${labelClass} mt-3`}>
          Work completed
          {!draft.workCompleted?<button type="button" className="w-fit text-sm underline" onClick={()=>patch({workCompleted:"No repair performed during this attendance."})}>No repair performed</button>:null}
          <textarea className={`${field} py-3`} rows={4} value={draft.workCompleted} onChange={(event) => patch({ workCompleted: event.target.value })} />
        </label>
        <label className={`${labelClass} mt-3`}>
          Recommendations
          <textarea className={`${field} py-3`} rows={4} value={draft.recommendations} onChange={(event) => patch({ recommendations: event.target.value })} />
        </label>
        <details className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <summary className="cursor-pointer text-sm font-semibold text-slate-800">AI polish (optional)</summary>
          <p className="mt-1 text-sm text-neutral-600">Only narrative prose can change. Entity, ABN, licence details, report number, job id, inspection date, agency, trade, modules, and specialist figures stay locked.</p>
          <label className={`${labelClass} mt-3`}>
            Revision instruction
            <textarea
              className={`${field} py-3`}
              rows={3}
              placeholder="Make the findings shorter and clearer for the agency"
              value={instruction}
              onChange={(event) => setInstruction(event.target.value)}
            />
          </label>
          <div className="mt-3 flex flex-col gap-2">
            <DictateButton disabled={busy === "polish"} onText={(said) => setInstruction((current) => appendDictation(current, said))} />
            <JobsButton type="button" disabled={Boolean(busy) || !instruction.trim()} onClick={() => void polish()}>
              {busy === "polish" ? "Polishing" : "Polish narrative"}
            </JobsButton>
          </div>
        </details>
      </section>
    </div>
  );

  const previewPane = (
    <div className="flex flex-col gap-4">
      <article className={`rounded-2xl border-2 ${accent} bg-white p-4`}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className={`text-sm font-semibold ${accentText}`}>{report.entity.legalName}</p>
            <p className="text-sm">ABN {report.entity.abn}</p>
            <p className="text-sm">{report.entity.email}</p>
          </div>
          <div className="min-w-0 text-right"><p className="text-lg font-semibold">{report.title}</p>
          {report.reportSubtitle?<p className="mt-1 text-sm text-slate-600">{report.reportSubtitle}</p>:null}</div>
        </div>
        <div className="mt-4 grid gap-3 text-sm min-[1100px]:grid-cols-2">
          <div>
            <p className="font-semibold">Property</p>
            <p>{report.propertySummary || "Property summary"}</p>
            <p>Agency: {report.agencyCompanyName || "—"}</p>
          </div>
          <div>
            <p>Report No: {report.reportNumber}</p>
            <p>Job: {report.jobId || "—"}</p>
            <p>Inspection date: {report.inspectionDate}</p>
            <p>Trade: {report.trade === "handyman" ? "Handyman" : "Plumbing"}</p>
            <p>Mode: {report.reportMode === "formal" ? "Formal report" : "No formal report"}</p>
          </div>
        </div>
        {report.reportMode === "none" ? (
          <p className="mt-4 rounded-xl bg-neutral-100 px-3 py-2 text-sm">{HANDYMAN_NO_FORMAL_REPORT_NOTICE}</p>
        ) : null}
        {formal ? <p className="mt-4 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm font-semibold">{outcomeLabels[report.outcome??"not_assessed"]}</p> : null}
        {report.findingsSummary ? (
          <div className="mt-4">
            <p className="font-semibold">Findings summary</p>
            <p className="mt-1 whitespace-pre-wrap text-sm">{formatFindingBlock(report.findingsSummary)}</p>
          </div>
        ) : null}
        {report.sections.map((section) => (
          <div key={section.moduleId} className="mt-4">
            <p className="font-semibold">{section.title}</p>
            {section.fields.map((item) => (
              <div key={item.key} className="mt-2">
                <p className="text-sm font-medium">{item.label}{item.result ? ` · ${checkLabels[item.result]}` : ""}{item.priority?` · ${item.priority}`:""}</p>
                <p className="whitespace-pre-wrap text-sm">{item.formatted || "—"}</p>
              </div>
            ))}
          </div>
        ))}
        {report.locationDetails?.length?<div className="mt-4">
          <p className="font-semibold">Location-specific findings</p>
          {report.locationDetails.map((detail,index)=><div className="mt-2 rounded-xl border border-slate-200 p-3 text-sm" key={detail.id}><p className="font-semibold">Record {index+1} · {locationLabel(detail)}</p><p className="mt-1">{detail.result?checkLabels[detail.result]:"Not recorded"}{detail.priority?` · ${detail.priority}`:""}</p><p className="mt-1 whitespace-pre-wrap">{detail.observation||"Not recorded"}</p>{locationMeasurements(detail).map(line=><p className="mt-1 text-xs" key={line}>{line}</p>)}<p className="mt-1 text-xs text-slate-600">{report.photos.filter(photo=>photo.fileId&&photo.locationRecordId===detail.id).length} selected photos{detail.noPhotoReason&&!report.photos.some(photo=>photo.fileId&&photo.locationRecordId===detail.id)?` · ${detail.noPhotoReason}`:""}</p></div>)}
        </div>:null}
        {report.workCompleted ? (
          <div className="mt-4">
            <p className="font-semibold">Work completed</p>
            <p className="mt-1 whitespace-pre-wrap text-sm">{formatFindingBlock(report.workCompleted)}</p>
          </div>
        ) : null}
        {report.recommendations ? (
          <div className="mt-3">
            <p className="font-semibold">Recommendations</p>
            <p className="mt-1 whitespace-pre-wrap text-sm">{formatFindingBlock(report.recommendations)}</p>
          </div>
        ) : null}
        {report.photos.length > 0 ? (
          <div className="mt-4">
            <p className="font-semibold">Photo notes (images not attached)</p>
            {report.photos.map((photo) => (
              <p key={photo.id} className="mt-1 text-sm">{photo.caption || photo.id}{photo.evidenceNote ? ` — ${photo.evidenceNote}` : ""}</p>
            ))}
          </div>
        ) : null}
        {report.reportMode === "formal" && !report.selectedModules.includes("recommendations_compliance") ? (
          <div className="mt-4">
            <p className="font-semibold">Limitations</p>
            <p className="mt-1 text-sm">{report.limitations}</p>
          </div>
        ) : null}
      </article>

      <section className={sectionClass}>
        <h2 className="text-lg font-semibold">{draft.trade==="handyman"?"Maintenance Report PDF":"Plumbing Report PDF"}</h2>
        <p className="mt-1 text-sm text-neutral-600">Download a branded A4 draft for review. Handyman jobs without a formal-report opt-in stay invoice-only.</p>
        <div className="mt-3">
          <JobsButton type="button" disabled={Boolean(busy) || !formal} onClick={() => void downloadReportPdf()}>
            {busy === "pdf" ? "Preparing PDF" : "Download Report PDF (draft)"}
          </JobsButton>
        </div>
        {!formal ? <p className="mt-2 text-sm text-neutral-600">{HANDYMAN_NO_FORMAL_REPORT_NOTICE}</p> : null}
      </section>

      <section className={sectionClass}>
        <h2 className="text-lg font-semibold">Preview Dual-PDF Email Bundle (Dry-Run)</h2>
        <p className="mt-1 text-sm text-neutral-600">Stages a 10-minute undo-send preview. Nothing is emailed. Tax Invoice PDF and Plumbing Report PDF stay separate attachments.</p>
        <div className="mt-3">
          <JobsButton type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void previewBundle()}>
            {busy === "bundle" ? "Staging preview" : "Preview Dual-PDF Email Bundle (Dry-Run)"}
          </JobsButton>
        </div>
        {bundle ? (
          <div className="mt-4 grid gap-3 min-[1100px]:grid-cols-2">
            {bundle.attachments.map((attachment) => (
              <article key={attachment.role} className="rounded-2xl border border-neutral-300 p-3">
                <p className="text-sm font-semibold">{attachment.role === "tax_invoice_pdf" ? "Tax Invoice PDF" : "Plumbing Report PDF"}</p>
                <p className="mt-1 break-all text-sm">{attachment.filename}</p>
                <p className="text-sm text-neutral-600">{formatBytes(attachment.byteSize)}</p>
                <p className="mt-1 break-all text-xs text-neutral-600">SHA-256 {attachment.sha256}</p>
              </article>
            ))}
            {bundle.attachmentCount === 1 ? (
              <article className="rounded-2xl border border-neutral-300 bg-neutral-50 p-3">
                <p className="text-sm font-semibold">Plumbing Report PDF omitted</p>
                <p className="mt-1 text-sm text-neutral-700">{bundle.plumbingReportOmittedReason || HANDYMAN_NO_FORMAL_REPORT_NOTICE}</p>
              </article>
            ) : null}
          </div>
        ) : (
          <p className="mt-3 text-sm text-neutral-600">
            {formal ? "Formal reports attach Tax Invoice PDF and Plumbing Report PDF side by side." : "Handyman default attaches the Tax Invoice PDF only."}
          </p>
        )}
        {bundle ? (
          <p className="mt-3 text-sm">
            {bundle.attachmentCount} PDF{bundle.attachmentCount === 1 ? "" : "s"} · undo window until {new Date(bundle.scheduledSendAt).toLocaleString("en-AU", { timeZone: "Australia/Melbourne" })}
          </p>
        ) : null}

      </section>
    </div>
  );

  if(embedded)return <div className="flex flex-col gap-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-xl font-semibold">{fieldMode?"Site report & checklist":"Prepare report"}</h2><JobsButton type="button" variant="outline" disabled={Boolean(busy)} onClick={leaveEmbedded}>{fieldMode?"Back to work order":"Back to email"}</JobsButton></div>
    <p className="text-sm text-neutral-600">{fieldMode?"Job, billing entity and attendance date are locked. Save the incomplete draft at any time; it will not issue a report or change job status.":"Job and billing entity are locked. Record only observed results; photos and AI are optional. Keep this editor open until you review the draft."}</p>
    {error?<div><Alert>{error}</Alert>{embedded.mode==="field"?<a className="inline-flex min-h-11 items-center text-sm font-semibold underline" href={embedded.savedDraftHref} target="_blank" rel="noopener noreferrer">Open saved version in another tab to compare</a>:null}</div>:null}{note?<p role="status" className="text-sm">{note}</p>:null}
    <fieldset disabled={Boolean(busy)}>{editor}</fieldset>

    {!fieldMode&&formal&&!checklist.ready?<div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950"><p className="font-semibold">Before attaching a report, confirm the scope and review all selected checks and the closeout.</p>{!checklist.scopeReviewed||firstMissing?<button type="button" className="min-h-11 text-left font-semibold underline underline-offset-4" onClick={goToMissing}>Go to next unreviewed check</button>:null}</div>:null}
    {!fieldMode&&formal&&locationProblems.length>0?<p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">Review location records and evidence before attaching the report. <a className="underline" href="#report-locations">Go to location records</a></p>:null}
    {embedded.mode==="field"?<div className="sticky bottom-0 z-10 border-t border-slate-200 bg-white p-3 pb-[max(.75rem,env(safe-area-inset-bottom))]"><JobsButton type="button" disabled={Boolean(busy)} onClick={()=>void saveField()}> {busy==="field-save"?"Saving…":"Save attendance draft"}</JobsButton>{embedded.onPreviewSavedPdf?<div className="mt-2"><JobsButton type="button" variant="outline" disabled={Boolean(busy)||!embedded.canPreviewSaved||savedFieldDraft.current!==JSON.stringify({...draft,photos})||!formal||!checklist.ready||locationProblems.length>0||!normalizedDraft.findingsSummary||!normalizedDraft.workCompleted} onClick={()=>void downloadSavedFieldPreview()}>{busy==="field-pdf-preview"?"Preparing preview…":"Preview saved Report PDF (draft)"}</JobsButton><p className="mt-1 text-center text-xs text-slate-600">Save and complete the report first; preview does not issue or send the file.</p></div>:null}<p role="status" className="mt-1 text-center text-xs text-slate-600">{note||"Incomplete checks are allowed while saving."}</p></div>:<JobsButton type="button" disabled={Boolean(busy)||!formal||!checklist.ready||locationProblems.length>0||!normalizedDraft.findingsSummary||!normalizedDraft.workCompleted} onClick={()=>embedded.onUse(normalizedDraft)}>Use report and review both PDFs</JobsButton>}
  </div>;
  return (
    <div className="min-h-dvh bg-slate-50 text-slate-950">
      <header className="border-b border-slate-200 bg-white px-4 py-3 min-[1100px]:px-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <a href="/jobs/list" className="text-sm font-semibold underline">Jobs</a>
            <span className="hidden min-[1100px]:flex"><DeskNav current="reports" /></span>
          </div>
          <h1 className="text-xl font-semibold min-[1100px]:text-2xl">Report Builder</h1>
          <p className="text-sm text-neutral-600">Draft workspace for {businessLabel(draft.billingEntity)}. Report PDFs can be downloaded here. Gmail sending stays dry-run only.</p>
        </div>
      </header>
      <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 min-[1100px]:px-6">
        {error ? <Alert>{error}</Alert> : null}
        {note ? <p className="rounded-2xl border border-neutral-300 px-4 py-3 text-sm">{note}</p> : null}
        <div className="flex gap-2 min-[1100px]:hidden" role="tablist" aria-label="Report panes">
          <button type="button" role="tab" aria-selected={tab === "edit"} className={`min-h-11 flex-1 rounded-full border border-black px-3 text-sm font-semibold ${tab === "edit" ? "bg-black text-white" : "bg-white"}`} onClick={() => setTab("edit")}>Edit</button>
          <button type="button" role="tab" aria-selected={tab === "preview"} className={`min-h-11 flex-1 rounded-full border border-black px-3 text-sm font-semibold ${tab === "preview" ? "bg-black text-white" : "bg-white"}`} onClick={() => setTab("preview")}>Preview</button>
        </div>
        <div className="grid gap-6 min-[1100px]:grid-cols-2">
          <fieldset disabled={Boolean(busy)} className={tab === "edit" ? "min-w-0 block" : "min-w-0 hidden min-[1100px]:block"}>{editor}</fieldset>
          <div className={tab === "preview" ? "block" : "hidden min-[1100px]:block"}>{previewPane}</div>
        </div>
      </div>
    </div>
  );
}
