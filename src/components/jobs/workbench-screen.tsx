"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { JobsClientError, getJobs, postJobs } from "@/components/jobs/api";
import { WorkspaceFrame } from "@/components/jobs/desk-nav";
import {jobWorkspaceHref} from "@/lib/jobs-app/job-workspace-route";
import { Alert, JobsButton, Spinner } from "@/components/jobs/ui";
import { checkApprovalPreconditions, preconditionLabel } from "@/lib/platform/workbench/intelligence/preconditions";
import { confirmationNeededLabel, type JobIntelligenceSummary, type WorkbenchIntelligenceResult } from "@/lib/platform/workbench/intelligence/types";
import { markReviewExecuted, markReviewFailed, simulateReviewAction } from "@/lib/platform/workbench/review";
import type {
  TrackerJobCard,
  WorkbenchActivityEvent,
  WorkbenchBusinessFilter,
  WorkbenchReviewItem,
  WorkbenchSnapshot,
  WorkbenchSourceChip,
  WorkbenchTab,
} from "@/lib/platform/workbench/types";

type WorkbenchSyncResponse = {
  ok: true;
  snapshot: WorkbenchSnapshot;
  dataStale: boolean;
};

type DraftPayload = {
  kind?: string;
  subject?: string;
  body?: string;
  manualTap?: boolean;
};

const tabs: { id: WorkbenchTab; label: string }[] = [
  { id: "tracker", label: "Tracker" },
  { id: "review", label: "To review" },
  { id: "activity", label: "Activity" },
];

const companies: { id: WorkbenchBusinessFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "emoro", label: "Emoro" },
  { id: "emporo", label: "Emporo" },
];

function companyClass(tone: "ochre" | "blue"): string {
  return tone === "ochre"
    ? "border-[#c4a35a] bg-[#f8f1de] text-[#8a6a22]"
    : "border-brand-blue bg-blue-50 text-brand-blue";
}

function chipClass(chip: WorkbenchSourceChip): string {
  if (chip.status === "live") return "border-emerald-700 bg-emerald-50 text-emerald-950";
  if (chip.status === "sample") return "border-neutral-400 bg-neutral-50 text-neutral-800";
  return "border-amber-700 bg-amber-50 text-amber-950";
}

function TrackerCard({ job, summary, actionable }: { job: TrackerJobCard; summary?: JobIntelligenceSummary; actionable: boolean }) {
  return (
    <article className={`rounded-2xl border bg-white p-4 ${job.urgent ? "border-red-700" : "border-neutral-200"}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${companyClass(job.companyTone)}`}>
          {job.companyLabel}
        </span>
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${job.statusTone}`}>{job.statusLabel}</span>
        {job.urgent ? <span className="rounded-full bg-red-700 px-2 py-0.5 text-xs font-semibold text-white">Urgent safety</span> : null}
        {job.bookingBadgeLabel ? (
          <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${job.bookingBadge === "unverified" ? "bg-amber-100 text-amber-950" : "bg-emerald-100 text-emerald-950"}`}>
            {job.bookingBadgeLabel}
          </span>
        ) : null}
        {summary?.needsConfirmation ? (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-950">{confirmationNeededLabel}</span>
        ) : null}
      </div>
      <h3 className="mt-3 text-lg font-semibold">
        {job.addressDisplay}
      </h3>
      {job.workOrderNumber?<p className="mt-1 text-xs text-neutral-500">WO {job.workOrderNumber}</p>:null}
      {job.scheduledAt&&Number.isFinite(Date.parse(job.scheduledAt))?<p className="mt-1 text-sm font-medium">Visit: {new Date(job.scheduledAt).toLocaleString("en-AU",{timeZone:"Australia/Melbourne",day:"numeric",month:"short",hour:"numeric",minute:"2-digit"})}{job.bookingBadge==="unverified"?" · verify":""}</p>:null}
      {job.emailDeadlineHint?<p className="mt-1 text-sm text-amber-800">Email deadline: {job.emailDeadlineHint} · confirm</p>:null}
      {job.hideTenant ? (
        <p className="mt-1 text-sm text-neutral-500">Tenant details hidden</p>
      ) : (
        <p className="mt-1 text-sm text-neutral-700">
          {job.tenantFirstName ? `Tenant: ${job.tenantFirstName}` : "Check current contacts in the job"}
        </p>
      )}
      <p className="mt-2 text-sm"><span className="font-semibold">Next step:</span> {job.nextStep}</p>
      {summary ? (
        <div className="mt-2 rounded-xl bg-neutral-50 px-3 py-2 text-sm">
          {!(summary.needsConfirmation && summary.currentBlocker === confirmationNeededLabel) ? <p><span className="font-semibold">Blocker:</span> {summary.currentBlocker}</p> : null}
          <p className="mt-1"><span className="font-semibold">Suggested next step:</span> {summary.suggestedNextStep}</p>
          {summary.evidenceIds.length > 0 ? (
            <details className="mt-2 text-xs text-neutral-600">
              <summary className="cursor-pointer font-semibold">Evidence ({summary.evidenceIds.length})</summary>
              <p className="mt-2">{summary.confidence} confidence</p>
              <ul className="mt-2 space-y-1 break-all">
                {summary.evidenceIds.map(id => <li key={id}>{id.startsWith("gmail:") ? "Email" : id.startsWith("calendar:") ? "Calendar" : "Platform"} · {id}</li>)}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}
      {job.lastUpdatedLabel ? <p className="mt-1 text-xs text-neutral-500">Updated {job.lastUpdatedLabel}</p> : null}
      {actionable ? <div className="mt-4 flex flex-wrap items-center gap-3 text-sm font-semibold">
        <a href={jobWorkspaceHref(job.jobId, job.business, "workbench")} className="inline-flex min-h-11 items-center rounded-xl bg-black px-4 text-white">Open job</a>
        {!job.hideTenant && job.smsHref ? <a href={job.smsHref} className="inline-flex min-h-11 items-center underline">SMS</a> : null}
        {job.mapsHref ? <a href={job.mapsHref} className="inline-flex min-h-11 items-center underline">Map</a> : null}
        <details className="text-sm">
          <summary className="cursor-pointer underline">More</summary>
          <div className="mt-2 flex flex-wrap gap-3"><a href={job.invoiceHref} className="underline">Tax Invoice for this job</a><a href={job.reportHref} className="underline">Site report & checklist</a></div>
        </details>
      </div> : <p className="mt-3 text-sm text-neutral-500">Preview example only. No work-order actions.</p>}
    </article>
  );
}

function draftFromItem(item: WorkbenchReviewItem): DraftPayload | null {
  const draft = item.payload.draft;
  if (!draft || typeof draft !== "object") return null;
  return draft as DraftPayload;
}

function ReviewCard({
  item,
  jobStatus,
  currentHash,
  executedKeys,
  serverLabel,
  onPreview,onChoose,onReopen,
  durable=false,busy=false,stale=false,sampleOnly=false,
}: {
  item: WorkbenchReviewItem;
  jobStatus: string;
  currentHash: string;
  executedKeys: readonly string[];
  serverLabel?: string;
  durable?:boolean;busy?:boolean;stale?:boolean;sampleOnly?:boolean;
  onPreview: (id: string, action: "approve" | "dismiss" | "execute" | "fail") => void;
  onChoose:(id:string,jobId:string|null)=>void;
  onReopen:(id:string)=>void;
}) {
  const draft = draftFromItem(item);
  const hashForCheck = item.evidenceSource === "intelligence" ? (currentHash || item.evidenceSnapshotHash) : item.evidenceSnapshotHash;
  const precondition = checkApprovalPreconditions(
    item,
    item.jobId ? { jobId: item.jobId, status: jobStatus || "In Progress", draftVersion: item.draftVersion } : { jobId: "", status: "In Progress", draftVersion: item.draftVersion },
    hashForCheck,
    executedKeys,
  );
  const label = executedKeys.includes(item.idempotencyKey) || item.status === "executed"
    ? "Blocked: duplicate key"
    : (serverLabel && item.status === "pending" ? serverLabel : preconditionLabel(precondition));
  const ready = label === "Ready for preview approval"&&!stale&&(!durable||!!serverLabel);
  const canChoose=durable&&item.matchChoiceReady===true&&!busy&&!sampleOnly&&item.status==="pending"&&item.evidenceSource==="gmail";
  const choice=item.payload.matchChoice&&typeof item.payload.matchChoice==="object"?item.payload.matchChoice as {jobId?:unknown}:null;

  return (
    <article className="flex h-full flex-col rounded-2xl border border-neutral-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${companyClass(item.business === "emoro" ? "ochre" : "blue")}`}>
          {item.business === "emoro" ? "Emoro" : "Emporo"}
        </span>
        {item.priority === "urgent" ? <span className="rounded-full bg-red-700 px-2 py-0.5 text-xs font-semibold text-white">Urgent</span> : null}
        <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-semibold text-neutral-700">{item.status}</span>
        {item.status === "approved" ? <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-semibold text-sky-950">Approved</span> : null}
        {item.status === "executed" ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-950">Executed</span> : null}
        {item.status === "failed" ? <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-950">Failed</span> : null}
        <span className="rounded-full border border-black px-2 py-0.5 text-xs font-semibold">{choice?"Evidence review":"Dry-run preview"}</span>
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${ready ? "bg-emerald-100 text-emerald-950" : "bg-amber-100 text-amber-950"}`}>
          {choice&&item.status==="approved"?"Choice recorded":label}
        </span>
      </div>
      <h3 className="mt-3 text-lg font-semibold">{item.title}</h3>
      <p className="mt-1 text-sm text-neutral-700">{item.summary}</p>
      {item.kind==="ambiguous_match"&&choice&&item.status==="approved"?<div className="mt-3 space-y-2"><p className="text-sm text-emerald-800">{typeof choice.jobId==="string"?"Matching job recorded for this email.":"No existing job matched — decision recorded."} No official work order was changed.</p>
        {!sampleOnly&&typeof choice.jobId==="string"?<a className="block underline text-sm" href={jobWorkspaceHref(choice.jobId, item.business, "review")}>Open selected job</a>:null}
        {durable&&!sampleOnly?<JobsButton type="button" variant="outline" disabled={busy} onClick={()=>onReopen(item.id)}>Review again</JobsButton>:null}
      </div>:null}
      {item.kind==="ambiguous_match"&&item.status==="pending" ? <section aria-label="Possible matching jobs" className="mt-3 space-y-2">
        <p className="text-sm text-neutral-600">{stale?"Candidates from the last sync. Verify before acting.":"Review the possible jobs; no match has been recorded."}</p>
        {item.matchOptions?.length ? <>
          {item.matchOptions.slice(0,3).map(option=><div key={option.business+":"+option.jobId} className="rounded-xl border border-neutral-200 p-3">
            <p className="text-xs font-semibold">{option.business==="emoro"?"Emoro":"Emporo"}{option.workOrderNumber?" · "+option.workOrderNumber:""} · {option.status}</p>
            <p className="mt-1 text-sm font-semibold">{option.address||"Address not recorded"}</p>
            {option.title&&option.title!==option.address?<p className="text-sm">{option.title}</p>:null}{option.createdLabel?<p className="text-xs text-neutral-500">Created {option.createdLabel}</p>:null}
            <p className="text-xs text-neutral-600">{option.reasons.join(" · ")||"Possible match; evidence needs review"}</p>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              {!sampleOnly?<a className="inline-flex min-h-11 items-center text-sm underline" href={jobWorkspaceHref(option.jobId, option.business, "review")}>Open job</a>:null}
              {canChoose&&option.business===item.business&&option.active?<JobsButton type="button" onClick={()=>onChoose(item.id,option.jobId)}>Match this job</JobsButton>:null}
            </div>
          </div>)}
          {item.matchOptions.length>3?<details className="text-sm"><summary className="cursor-pointer">Other {item.matchOptions.length-3} possible jobs</summary>{item.matchOptions.slice(3).map(option=><div key={option.business+":"+option.jobId} className="py-2"><p>{option.business} · {option.workOrderNumber} · {option.status}</p><p>{option.address}</p><p>{option.title} {option.createdLabel}</p><p>{option.reasons.join(" · ")}</p>{!sampleOnly?<a className="underline" href={jobWorkspaceHref(option.jobId, option.business, "review")}>Open job</a>:null}{canChoose&&option.business===item.business&&option.active?<JobsButton type="button" onClick={()=>onChoose(item.id,option.jobId)}>Match this job</JobsButton>:null}</div>)}</details>:null}
        </>:<p className="text-sm">No reliable existing candidate. Keep this item for review.</p>}
        {canChoose?<JobsButton type="button" variant="outline" onClick={()=>onChoose(item.id,null)}>None of these jobs</JobsButton>:null}
        {!sampleOnly&&item.evidenceSource==="gmail"&&typeof item.payload.threadId==="string"&&item.payload.threadId?<a className="inline-flex min-h-11 items-center text-sm underline" href={"https://mail.google.com/mail/u/0/#all/"+encodeURIComponent(item.payload.threadId)} target="_blank" rel="noopener noreferrer">Open original Gmail thread</a>:null}
      </section>:null}
      {draft?.body || item.kind === "email_draft" || item.kind === "sms_draft" ? (
        <div className="mt-2 rounded-xl bg-neutral-50 px-3 py-2 text-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">
            {item.kind === "sms_draft" || draft?.kind === "sms_draft" ? "Manual-tap SMS draft" : "Email draft"}
          </p>
          {draft?.subject ? <p className="mt-1 font-semibold">{draft.subject}</p> : null}
          <pre className="mt-1 whitespace-pre-wrap font-sans text-sm">{draft?.body || item.summary}</pre>
        </div>
      ) : null}
      <details className="mt-2 text-xs text-neutral-500">
        <summary className="cursor-pointer font-semibold">Evidence and draft details</summary>
        <p className="mt-1">Evidence: {item.evidenceSource} · Draft v{item.draftVersion}</p>
        <p className="mt-1 break-all">Reference: {item.idempotencyKey}</p>
      </details>
      {item.conflictWarnings.length > 0 ? (
        <ul className="mt-2 flex flex-wrap gap-2">
          {item.conflictWarnings.map((warning) => (
            <li key={warning} className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-950">{warning}</li>
          ))}
        </ul>
      ) : null}
      {item.status === "pending" ? (
        <div className="mt-auto grid grid-cols-2 gap-2 pt-3">
          {item.kind!=="ambiguous_match"?<JobsButton type="button" onClick={() => onPreview(item.id, "approve")} disabled={!ready||busy}>{durable?"Record approval":"Preview approve"}</JobsButton>:<span className="self-center text-xs text-neutral-500">No match recorded</span>}
          <JobsButton type="button" variant="outline" onClick={() => onPreview(item.id, "dismiss")} disabled={busy}>{durable?"Dismiss":"Preview dismiss"}</JobsButton>
        </div>
      ) : item.status === "approved"&&durable ? (<p className="mt-auto pt-3 text-sm text-neutral-600">{choice?"Review decision recorded.":"Approval recorded."} No message sent or action executed.</p>) : item.status === "approved" ? (
        <div className="mt-auto grid grid-cols-2 gap-2 pt-3">
          <JobsButton type="button" onClick={() => onPreview(item.id, "execute")}>Preview execute</JobsButton>
          <JobsButton type="button" variant="outline" onClick={() => onPreview(item.id, "fail")}>Preview fail</JobsButton>
        </div>
      ) : (
        <p className="mt-auto pt-3 text-sm text-neutral-600">Preview state is {item.status}. Nothing was sent.</p>
      )}
    </article>
  );
}

function ActivityRow({ event }: { event: WorkbenchActivityEvent }) {
  return (
    <li className="rounded-2xl border border-neutral-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
        <span className={`rounded-full border px-2 py-0.5 ${companyClass(event.business === "emoro" ? "ochre" : "blue")}`}>
          {event.business === "emoro" ? "Emoro" : "Emporo"}
        </span>
        <span className="uppercase tracking-wide text-neutral-500">{event.kind}</span>
      </div>
      <p className="mt-2 text-sm">{event.summary}</p>
      <p className="mt-1 text-xs text-neutral-500">{event.occurredLabel} · {event.sourceTable}</p>
    </li>
  );
}

export function WorkbenchScreen() {
  const requestedTab = useSearchParams().get("tab");
  const [tab, setTab] = useState<WorkbenchTab>(requestedTab === "review" || requestedTab === "activity" ? requestedTab : "tracker");
  useEffect(() => { setTab(requestedTab === "review" || requestedTab === "activity" ? requestedTab : "tracker"); }, [requestedTab]);
  const [business, setBusiness] = useState<WorkbenchBusinessFilter>("all");
  const [snapshot, setSnapshot] = useState<WorkbenchSnapshot | null>(null);
  const [reviews, setReviews] = useState<WorkbenchReviewItem[]>([]);
  const [summaries, setSummaries] = useState<JobIntelligenceSummary[]>([]);
  const [preconditions, setPreconditions] = useState<WorkbenchIntelligenceResult["preconditions"]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [search,setSearch]=useState("");const [statusFilter,setStatusFilter]=useState("all");const [reviewBusy,setReviewBusy]=useState(false);const loadEpoch=useRef(0);

  async function loadIntelligence(nextBusiness: WorkbenchBusinessFilter, reviewItems: WorkbenchReviewItem[],epoch=loadEpoch.current,durable=false) {
    const data = await postJobs<WorkbenchIntelligenceResult>("/jobs/api/workbench/intelligence", {
      business: nextBusiness,
      reviewItems,
    });
    if(epoch!==loadEpoch.current)return;
    setSummaries(data.summaries);
    setPreconditions(data.preconditions);
    if(durable){setReviews(data.reviewItems);return}
    setReviews((current) => {
      const seen = new Set(current.map((item) => item.idempotencyKey));
      const extra = data.reviewItems.filter((item) => !seen.has(item.idempotencyKey));
      return extra.length > 0 ? [...current, ...extra] : current;
    });
  }

  useEffect(() => {
    let cancelled = false;const epoch=++loadEpoch.current;
    setLoading(true);setSummaries([]);setPreconditions([]);
    void getJobs<WorkbenchSnapshot>(`/jobs/api/workbench?business=${encodeURIComponent(business)}`)
      .then(async (data) => {
        if (cancelled) return;
        setSnapshot(data);
        setReviews(data.review.items);
        setError("");
        try {
          await loadIntelligence(business, data.review.items,epoch,data.durable===true);
        } catch {
          if (!cancelled) setSummaries([]);
        }
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setError(caught instanceof JobsClientError ? caught.message : "The workbench could not load.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [business]);

  const allTrackerJobs=snapshot?.tracker.jobs??[];
  const sampleOnly = snapshot?.sourceMode === "sample" || snapshot?.sources.some(chip => chip.source === "platform" && chip.status === "sample") === true;
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Australia/Melbourne",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  const trackerJobs=allTrackerJobs.filter(j=>(!search.trim()||[j.workOrderNumber,j.addressDisplay,j.statusLabel,j.tenantFirstName].join(" ").toLowerCase().includes(search.trim().toLowerCase()))&&(statusFilter==="all"||(statusFilter==="today"?!!j.scheduledAt&&Number.isFinite(Date.parse(j.scheduledAt))&&new Intl.DateTimeFormat("en-CA",{timeZone:"Australia/Melbourne",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(j.scheduledAt))===today:j.statusLabel===statusFilter)));
  const activity = snapshot?.activity.events ?? [];
  const resolvedMatches=reviews.filter(i=>i.kind==="ambiguous_match"&&i.status==="approved"&&i.payload.matchChoice);
  const openReviews=reviews.filter(i=>!resolvedMatches.includes(i));
  const pendingCount = useMemo(() => reviews.filter((item) => item.status === "pending").length+(business==="all"?(snapshot?.unrouted??0):0), [reviews,business,snapshot?.unrouted]);

  async function chooseMatch(id:string,jobId:string|null){
    if(!snapshot?.durable||reviewBusy)return;
    const item=reviews.find(r=>r.id===id);if(!item||item.kind!=="ambiguous_match"||item.matchChoiceReady!==true)return;
    setReviewBusy(true);setError("");const epoch=loadEpoch.current;
    try{const data=await postJobs<{snapshot:WorkbenchSnapshot}>("/jobs/api/workbench/review",{revision:snapshot.revision,business:item.business,idempotencyKey:item.idempotencyKey,evidenceSnapshotHash:item.evidenceSnapshotHash,action:"choose_match",jobId,filter:business});
      if(epoch===loadEpoch.current){setSnapshot(data.snapshot);setReviews(data.snapshot.review.items);await loadIntelligence(business,data.snapshot.review.items,epoch,true)}
    }catch(caught){setError(caught instanceof JobsClientError?caught.message:"Match choice could not be saved. Refresh before retrying.")}finally{setReviewBusy(false)}
  }

  async function reopenMatch(id:string){
    if(!snapshot?.durable||reviewBusy)return;
    const item=reviews.find(r=>r.id===id);if(!item||item.kind!=="ambiguous_match"||item.status!=="approved"||!item.payload.matchChoice)return;
    setReviewBusy(true);setError("");const epoch=loadEpoch.current;
    try{const data=await postJobs<{snapshot:WorkbenchSnapshot}>("/jobs/api/workbench/review",{revision:snapshot.revision,business:item.business,idempotencyKey:item.idempotencyKey,evidenceSnapshotHash:item.evidenceSnapshotHash,action:"reopen_match",filter:business});
      if(epoch===loadEpoch.current){setSnapshot(data.snapshot);setReviews(data.snapshot.review.items);await loadIntelligence(business,data.snapshot.review.items,epoch,true)}
    }catch(caught){setError(caught instanceof JobsClientError?caught.message:"Could not reopen the match. Refresh before retrying.")}finally{setReviewBusy(false)}
  }

  async function previewReview(id: string, action: "approve" | "dismiss" | "execute" | "fail") {
    if(snapshot?.durable){
      if(action!=="approve"&&action!=="dismiss"||reviewBusy)return;
      const item=reviews.find(r=>r.id===id);if(!item)return;
      setReviewBusy(true);setError("");const epoch=loadEpoch.current;
      try{const data=await postJobs<{snapshot:WorkbenchSnapshot}>("/jobs/api/workbench/review",{revision:snapshot.revision,business:item.business,idempotencyKey:item.idempotencyKey,evidenceSnapshotHash:item.evidenceSnapshotHash,action,filter:business});
        if(epoch===loadEpoch.current){setSnapshot(data.snapshot);setReviews(data.snapshot.review.items);await loadIntelligence(business,data.snapshot.review.items,epoch,true)}
      }catch(caught){setError(caught instanceof JobsClientError?caught.message:"Review could not be saved.")}finally{setReviewBusy(false)}return;
    }
    setReviews((current) => current.map((item) => {
      if (item.id !== id) return item;
      if (action === "execute") return markReviewExecuted(item);
      if (action === "fail") return markReviewFailed(item);
      const result = simulateReviewAction(item, action);
      return result.item;
    }));
  }

  async function acknowledgeUnrouted(messageId:string){
    if(!snapshot?.durable||reviewBusy)return;setReviewBusy(true);const epoch=loadEpoch.current;setError("");
    try{const data=await postJobs<{snapshot:WorkbenchSnapshot}>("/jobs/api/workbench/review",{revision:snapshot.revision,action:"ack_unrouted",messageId});if(epoch===loadEpoch.current){setSnapshot(data.snapshot);setReviews(data.snapshot.review.items);await loadIntelligence("all",data.snapshot.review.items,epoch,true)}}catch(caught){setError(caught instanceof JobsClientError?caught.message:"Message review unavailable.")}finally{setReviewBusy(false)}
  }

  async function refreshSync() {
    if(syncing)return;const epoch=loadEpoch.current;
    setSyncing(true);
    try {
      const data = await postJobs<WorkbenchSyncResponse>("/jobs/api/workbench/sync", { business });
      if(epoch!==loadEpoch.current)return;
      setSnapshot(data.snapshot);
      setReviews(data.snapshot.review.items);
      setError("");
      await loadIntelligence(business, data.snapshot.review.items,epoch,data.snapshot.durable===true);
    } catch (caught: unknown) {
      setError(caught instanceof JobsClientError ? caught.message : "The read-only sync could not finish.");
    } finally {
      setSyncing(false);
    }
  }

  const summaryByJob = useMemo(() => {
    const map = new Map<string, JobIntelligenceSummary>();
    for (const summary of summaries) map.set(summary.business+":"+summary.jobId, summary);
    return map;
  }, [summaries]);
  const executedKeys = useMemo(
    () => reviews.filter((item) => item.status === "executed").map((item) => item.idempotencyKey),
    [reviews],
  );
  const preconditionById = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of preconditions) map.set(row.reviewItemId, row.label);
    return map;
  }, [preconditions]);

  function renderReviewCard(item:WorkbenchReviewItem){
    return <ReviewCard key={item.id} item={item}
      jobStatus={snapshot?.tracker.jobs.find(job=>job.jobId===item.jobId&&job.business===item.business)?.status??""}
      currentHash={summaryByJob.get(item.business+":"+(item.jobId??""))?.evidenceSnapshotHash??item.evidenceSnapshotHash}
      executedKeys={executedKeys} serverLabel={preconditionById.get(item.id)} onPreview={previewReview} onChoose={chooseMatch} onReopen={reopenMatch}
      durable={snapshot?.durable} stale={snapshot?.dataStale} busy={reviewBusy} sampleOnly={sampleOnly}/>;
  }

  return (
    <WorkspaceFrame current={tab === "review" ? "review" : "workbench"}>
    <div className="min-h-dvh bg-white text-black">
      <header className="border-b border-black px-4 py-3 min-[1100px]:px-6">
        <div className="mx-auto flex max-w-6xl flex-col gap-2">

          <h1 className="text-xl font-semibold min-[1100px]:text-2xl">Workbench</h1>
          <p className="text-sm text-neutral-600">Tracker, review, and activity for Emoro and Emporo. No messages are sent from review.</p>
        </div>
      </header>

      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-4 min-[1100px]:px-6">
        {snapshot && !snapshot.durable ? <p role="status" className="rounded-xl border border-neutral-300 bg-neutral-50 px-4 py-3 text-sm">{sampleOnly ? "Sample data only. No real work order or review action is available." : "Preview mode: reviews are not saved or sent. Open a job for real work; refresh evidence to check the latest sources."}</p> : null}
        {snapshot?.dataStale ? (
          <p role="alert" className="rounded-2xl border border-amber-700 bg-amber-50 px-4 py-3 text-base text-amber-950">
            {snapshot.staleBanner} · {snapshot.staleBannerZh}. One or more sync sources are stale or failed.
          </p>
        ) : null}
        {snapshot?.unrouted?<p className="text-sm text-amber-800">{snapshot.unrouted} work messages need company/job confirmation. No automatic routing.</p>:null}
        {error ? <Alert>{error}</Alert> : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" className="order-last min-h-11 rounded-xl border border-neutral-300 px-3 text-sm font-semibold active:bg-neutral-100 disabled:opacity-50" onClick={() => void refreshSync()} disabled={syncing} aria-busy={syncing}>
            {syncing ? "Refreshing…" : snapshot?.durable?"Refresh evidence":"Refresh Sync (Read-Only)"}
          </button>
          {snapshot?.sourceMode ? (
            <span className="rounded-full border border-neutral-300 px-3 py-1 text-xs font-semibold uppercase tracking-wide">
              Source: {snapshot.sourceMode}
            </span>
          ) : null}
          {(snapshot?.sources ?? [
            { source: "platform", status: "sample", label: "Platform", dataStale: false, lastError: "" },
            { source: "gmail", status: "sample", label: "Gmail", dataStale: false, lastError: "" },
            { source: "calendar", status: "sample", label: "Calendar", dataStale: false, lastError: "" },
          ]).map((chip) => (
            <span key={chip.source} title={chip.lastError} className={`rounded-full border px-3 py-1 text-xs font-semibold ${chipClass(chip)}`}>
              {chip.label}: {chip.status}
            </span>
          ))}
        </div>

        <div className="flex flex-wrap gap-2" role="group" aria-label="Company filter">
          {companies.map((company) => (
            <button
              key={company.id}
              type="button"
              className={`min-h-11 rounded-full border px-4 text-sm font-semibold ${business === company.id ? "border-black bg-black text-white" : "border-neutral-300 bg-white"}`}
              onClick={() => setBusiness(company.id)}
            >
              {company.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-3 gap-1 rounded-full border border-black p-1" role="tablist" aria-label="Workbench tabs">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`min-h-11 rounded-full px-2 text-sm font-semibold ${tab === item.id ? "bg-black text-white" : "bg-white"}`}
              onClick={() => {
                setTab(item.id);
                const url = new URL(window.location.href);
                if (item.id === "tracker") url.searchParams.delete("tab");
                else url.searchParams.set("tab", item.id);
                window.history.replaceState(null, "", url);
              }}
            >
              {item.label}{item.id === "review" && pendingCount > 0 ? ` (${pendingCount})` : ""}
            </button>
          ))}
        </div>

        {loading ? <Spinner label="Opening workbench" /> : null}

        {!loading&&tab==="tracker"?<div className="flex flex-wrap gap-2"><input className="min-h-11 min-w-0 flex-1 basis-40 rounded-xl border border-neutral-300 px-3" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search jobs or work order"/><select aria-label="Status filter" className="min-h-11 rounded-xl border border-neutral-300 px-2" value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option value="all">All statuses</option><option value="today">Today</option>{[...new Set(allTrackerJobs.map(j=>j.statusLabel))].map(s=><option key={s} value={s}>{s}</option>)}</select></div>:null}
        {!loading && tab === "tracker" ? (
          trackerJobs.length === 0 ? (
            <p className="rounded-2xl border border-neutral-200 px-4 py-8 text-center text-sm text-neutral-600">No active jobs in this filter.</p>
          ) : (
            <div className="grid gap-3 min-[1100px]:grid-cols-2">
              {trackerJobs.map((job) => <TrackerCard key={`${job.business}-${job.jobId}`} job={job} summary={summaryByJob.get(job.business+":"+job.jobId)} actionable={!sampleOnly} />)}
            </div>
          )
        ) : null}

        {!loading&&tab==="review"&&business==="all"&&snapshot?.unroutedEvidence?.length?<section className="rounded-2xl border border-amber-300 p-4 space-y-2"><h2 className="font-semibold">Unassigned work emails</h2><p className="text-sm text-neutral-600">No company was guessed. Check the original email before marking it reviewed.</p>{snapshot.unroutedEvidence.map(m=><div key={m.id} className="border-t pt-2"><p className="text-sm">{m.subject}</p><div className="flex gap-3"><a target="_blank" rel="noopener noreferrer" href={"https://mail.google.com/mail/u/0/#all/"+encodeURIComponent(m.threadId)} className="underline text-sm">Open Gmail</a><button type="button" disabled={reviewBusy} onClick={()=>void acknowledgeUnrouted(m.id)} className="underline text-sm">Mark reviewed</button></div></div>)}</section>:null}
        {!loading && tab === "review" ? (
          <>
          {openReviews.length===0?<p className="rounded-2xl border border-neutral-200 px-4 py-8 text-center text-sm text-neutral-600">Nothing waiting for review.</p>:
            <div className="grid gap-3 min-[1100px]:grid-cols-2">
              {openReviews.map(renderReviewCard)}
            </div>}
          {resolvedMatches.length?<details className="rounded-xl border border-neutral-200 p-3">
            <summary className="cursor-pointer font-semibold text-sm">Reviewed matches ({resolvedMatches.length})</summary>
            <div className="mt-3 grid gap-3 min-[1100px]:grid-cols-2">{resolvedMatches.map(renderReviewCard)}</div>
          </details>:null}
          </>
        ):null}

        {!loading && tab === "activity" ? (
          activity.length === 0 ? (
            <p className="rounded-2xl border border-neutral-200 px-4 py-8 text-center text-sm text-neutral-600">No activity in this filter.</p>
          ) : (
            <ol className="grid gap-3">
              {activity.map((event) => <ActivityRow key={event.id} event={event} />)}
            </ol>
          )
        ) : null}
      </div>
    </div>
    </WorkspaceFrame>
  );
}
